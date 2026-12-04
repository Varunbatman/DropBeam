/**
 * The transfer engine: sends and receives files over an open RTCDataChannel.
 *
 * Wire protocol (all on one channel):
 *   text frame   {type:"meta", ...}    sender -> receiver   file name, sizes, entropy, sha256 ...
 *   binary frame (64 KB each)          sender -> receiver   the (maybe compressed) file bytes
 *   text frame   {type:"done", ...}    sender -> receiver   final wire size + chunk count
 *   text frame   {type:"result", ...}  receiver -> sender   "I verified the SHA-256: ok / not ok"
 *   text frame   {type:"cancel", ...}  either direction     abort the current transfer
 *
 * Memory stays flat for any file size because everything is a stream:
 *   file.stream() -> [CompressionStream] -> re-chunk to 64 KB -> wait for backpressure -> dc.send()
 */
import {
  CompressionMode,
  compressStream,
  createDecompressor,
  decideCompression,
  isCompressionSupported,
  sampleEntropy,
} from "./compression";
import { sha256Blob } from "./sha256";

export const CHUNK_SIZE = 64 * 1024; // 65536 bytes per data-channel message
export const HIGH_WATER_MARK = 4 * 1024 * 1024; // pause sending above 4 MB queued in the channel
export const LOW_WATER_MARK = 1024 * 1024; // "bufferedamountlow" fires when the queue drains to 1 MB
const BLOB_FLUSH_BYTES = 8 * 1024 * 1024; // receiver moves buffered chunks into a Blob this often
const DECOMPRESS_ERROR = "Decompression failed: the compressed data was corrupted in transit";
const PROGRESS_INTERVAL_MS = 100; // UI updates at most 10x per second
const MB = 1024 * 1024;

/* ----------------------------- message types ----------------------------- */

export interface TransferMeta {
  type: "meta";
  transferId: string;
  fileName: string;
  originalSize: number;
  /** Exact wire size for raw files; null for compressed ones (unknown until the stream ends - see "done"). */
  compressedSize: number | null;
  mimeType: string;
  isCompressed: boolean;
  entropy: number;
  sha256: string;
  chunkSize: number;
}
interface DoneMessage { type: "done"; transferId: string; compressedSize: number; chunks: number }
interface ResultMessage { type: "result"; transferId: string; ok: boolean; sha256: string; reason?: string }
interface CancelMessage { type: "cancel"; transferId: string }
type ControlMessage = TransferMeta | DoneMessage | ResultMessage | CancelMessage;

/* ----------------------------- telemetry types ----------------------------- */

export type TransferStage =
  | "analyzing" | "hashing" | "sending" | "awaiting-verification"
  | "receiving" | "verifying"
  | "complete" | "failed" | "cancelled";

export interface TransferStats {
  transferId: string;
  direction: "send" | "receive";
  stage: TransferStage;
  fileName: string;
  mimeType: string;
  originalSize: number;
  /** Original-size bytes processed so far (sender: read from the file, receiver: decompressed output). */
  bytesDone: number;
  /** Bytes that actually crossed the data channel. */
  wireBytes: number;
  isCompressed: boolean;
  entropy: number;
  decisionLabel: string;
  sha256: string;
  hashEngine: string;
  integrity: "pending" | "verified" | "failed";
  elapsedMs: number;
  wireMBps: number;
  effectiveMBps: number;
  ratio: number;
  savedPercent: number;
  peakBufferedBytes: number;
  error?: string;
}

export interface ReceivedFile {
  blob: Blob;
  fileName: string;
  mimeType: string;
  stats: TransferStats;
}

export interface TransferEvents {
  onStats(stats: TransferStats): void;
  onReceived(file: ReceivedFile): void;
}

/* ----------------------------- helpers ----------------------------- */

/** Browsers throw errors with an EMPTY message for corrupt Deflate data, so always fall back to readable text. */
function errorText(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

const makeId = (): string => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

function blankStats(direction: "send" | "receive", transferId: string): TransferStats {
  return {
    transferId, direction, stage: direction === "send" ? "analyzing" : "receiving",
    fileName: "", mimeType: "", originalSize: 0, bytesDone: 0, wireBytes: 0,
    isCompressed: false, entropy: 0, decisionLabel: "", sha256: "", hashEngine: "",
    integrity: "pending", elapsedMs: 0, wireMBps: 0, effectiveMBps: 0, ratio: 1,
    savedPercent: 0, peakBufferedBytes: 0,
  };
}

/** Recompute the derived numbers (speed, ratio, savings) from the raw counters. */
function updateRates(s: TransferStats, startedAt: number, endedAt?: number): void {
  const elapsed = Math.max((endedAt ?? performance.now()) - startedAt, 1);
  s.elapsedMs = elapsed;
  s.wireMBps = s.wireBytes / MB / (elapsed / 1000);
  s.effectiveMBps = s.bytesDone / MB / (elapsed / 1000);
  s.ratio = s.wireBytes > 0 && s.bytesDone > 0 ? s.bytesDone / s.wireBytes : 1;
  s.savedPercent = s.bytesDone > 0 ? Math.max(0, (1 - s.wireBytes / s.bytesDone) * 100) : 0;
}

interface ActiveSend {
  id: string;
  cancelled: boolean;
  reader: ReadableStreamDefaultReader<Uint8Array> | null;
}

interface ActiveReceive {
  meta: TransferMeta;
  stats: TransferStats;
  startedAt: number;
  writer: WritableStreamDefaultWriter<Uint8Array> | null; // feeds the DecompressionStream
  consumer: Promise<void> | null; // drains the DecompressionStream
  parts: Blob[]; // finished 8 MB-ish Blobs (the browser can keep these on disk)
  pending: BlobPart[]; // recent chunks not yet wrapped in a Blob
  pendingBytes: number;
  chunks: number;
  failure: string | null;
  lastEmit: number;
}

/* ----------------------------- the session ----------------------------- */

export class TransferSession {
  private readonly dc: RTCDataChannel;
  private readonly events: TransferEvents;
  private sending: ActiveSend | null = null;
  private receiving: ActiveReceive | null = null;
  private resultWaiters = new Map<string, (r: ResultMessage | null) => void>();

  constructor(dc: RTCDataChannel, events: TransferEvents) {
    this.dc = dc;
    this.events = events;
    dc.binaryType = "arraybuffer";
    dc.bufferedAmountLowThreshold = LOW_WATER_MARK;
    dc.addEventListener("message", this.onMessage);
    dc.addEventListener("close", this.onClose);
  }

  /**
   * For when the owner KNOWS the connection is dead but the browser will not tell us
   * (pc.close() fires no events, and a vanished peer never acknowledges dc.close()).
   * Fails any running transfer immediately.
   */
  handleConnectionLost(): void {
    this.onClose();
  }

  /** True while a send or receive is running. */
  get busy(): boolean {
    return this.sending !== null || this.receiving !== null;
  }

  /* ============================ SENDING ============================ */

  async sendFile(file: File, mode: CompressionMode): Promise<TransferStats> {
    if (this.busy) throw new Error("A transfer is already in progress");
    if (this.dc.readyState !== "open") throw new Error("Data channel is not open");

    const st: ActiveSend = { id: makeId(), cancelled: false, reader: null };
    this.sending = st;
    const stats = blankStats("send", st.id);
    stats.fileName = file.name;
    stats.mimeType = file.type || "application/octet-stream";
    stats.originalSize = file.size;
    let startedAt = performance.now();
    let lastEmit = 0;
    const emit = (force = false) => {
      const now = performance.now();
      if (!force && now - lastEmit < PROGRESS_INTERVAL_MS) return;
      lastEmit = now;
      this.events.onStats({ ...stats });
    };

    try {
      // 1) Entropy of the first 64 KB decides whether to compress.
      stats.stage = "analyzing";
      emit(true);
      const entropy = await sampleEntropy(file);
      const decision = decideCompression(entropy, mode);
      stats.entropy = entropy;
      stats.isCompressed = decision.compress;
      stats.decisionLabel = decision.label;

      // 2) SHA-256 of the ORIGINAL bytes, so the receiver can verify after decompressing.
      stats.stage = "hashing";
      emit(true);
      const hash = await sha256Blob(file, (done) => {
        stats.bytesDone = done;
        emit();
      });
      stats.sha256 = hash.hex;
      stats.hashEngine = hash.engine;
      stats.bytesDone = 0;
      if (st.cancelled) return this.finishSend(stats, "cancelled", emit);

      // 3) Metadata header first.
      const meta: TransferMeta = {
        type: "meta", transferId: st.id, fileName: file.name, originalSize: file.size,
        compressedSize: decision.compress ? null : file.size,
        mimeType: stats.mimeType, isCompressed: decision.compress, entropy,
        sha256: hash.hex, chunkSize: CHUNK_SIZE,
      };
      this.dc.send(JSON.stringify(meta));

      // 4) Build the byte pipeline: file -> counter -> [deflate] -> 64 KB chunks.
      stats.stage = "sending";
      startedAt = performance.now();
      let bytesRead = 0;
      const counter = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          bytesRead += chunk.byteLength;
          controller.enqueue(chunk);
        },
      });
      let source: ReadableStream<Uint8Array> = file.stream().pipeThrough(counter);
      if (decision.compress) source = compressStream(source);
      const reader = source.getReader();
      st.reader = reader;

      let chunk = new Uint8Array(CHUNK_SIZE);
      let filled = 0;
      let chunkCount = 0;
      const sendChunk = async (length: number) => {
        await this.waitForDrain(); // BACKPRESSURE: wait here while the channel queue is above 4 MB
        if (st.cancelled) return;
        this.dc.send(length === CHUNK_SIZE ? chunk : chunk.slice(0, length));
        chunk = new Uint8Array(CHUNK_SIZE);
        stats.wireBytes += length;
        chunkCount++;
        stats.peakBufferedBytes = Math.max(stats.peakBufferedBytes, this.dc.bufferedAmount);
      };

      while (!st.cancelled) {
        const { done, value } = await reader.read();
        if (done) break;
        let off = 0;
        while (off < value.byteLength && !st.cancelled) {
          const n = Math.min(CHUNK_SIZE - filled, value.byteLength - off);
          chunk.set(value.subarray(off, off + n), filled);
          filled += n;
          off += n;
          if (filled === CHUNK_SIZE) {
            await sendChunk(CHUNK_SIZE);
            filled = 0;
          }
        }
        stats.bytesDone = bytesRead;
        updateRates(stats, startedAt);
        emit();
      }
      if (!st.cancelled && filled > 0) await sendChunk(filled);
      if (st.cancelled) return this.finishSend(stats, "cancelled", emit);

      // 5) Trailer: now we know the true wire size, so the receiver can cross-check it.
      stats.bytesDone = file.size;
      updateRates(stats, startedAt, performance.now());
      this.dc.send(JSON.stringify({ type: "done", transferId: st.id, compressedSize: stats.wireBytes, chunks: chunkCount } satisfies DoneMessage));

      // 6) Wait for the receiver's verdict on the SHA-256 check.
      stats.stage = "awaiting-verification";
      emit(true);
      const result = await new Promise<ResultMessage | null>((resolve) => this.resultWaiters.set(st.id, resolve));
      this.resultWaiters.delete(st.id);
      if (st.cancelled) return this.finishSend(stats, "cancelled", emit);
      if (!result) throw new Error("Connection closed before the receiver confirmed the file");
      if (result.ok && result.sha256 === hash.hex) {
        stats.integrity = "verified";
        return this.finishSend(stats, "complete", emit);
      }
      stats.integrity = "failed";
      stats.error = result.reason ?? "Receiver reported a checksum mismatch";
      return this.finishSend(stats, "failed", emit);
    } catch (err) {
      if (st.cancelled) return this.finishSend(stats, "cancelled", emit);
      stats.error = errorText(err, "Transfer failed");
      return this.finishSend(stats, "failed", emit);
    }
  }

  private finishSend(stats: TransferStats, stage: TransferStage, emit: (force?: boolean) => void): TransferStats {
    stats.stage = stage;
    this.sending = null;
    emit(true);
    return { ...stats };
  }

  /** Wait until the channel's queue is below the high-water mark (event-driven, with a safety poll). */
  private async waitForDrain(): Promise<void> {
    const dc = this.dc;
    while (dc.bufferedAmount > HIGH_WATER_MARK) {
      if (dc.readyState !== "open") throw new Error("Data channel closed during transfer");
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(done, 500); // safety net in case an event is ever missed
        const onLow = () => done();
        const onClose = () => {
          cleanup();
          reject(new Error("Data channel closed during transfer"));
        };
        const cleanup = () => {
          clearTimeout(timer);
          dc.removeEventListener("bufferedamountlow", onLow);
          dc.removeEventListener("close", onClose);
        };
        function done() {
          cleanup();
          resolve();
        }
        dc.addEventListener("bufferedamountlow", onLow);
        dc.addEventListener("close", onClose);
      });
    }
  }

  /** Cancel whatever is running (send or receive) and tell the other side. */
  cancel(): void {
    if (this.sending) {
      const st = this.sending;
      st.cancelled = true;
      void st.reader?.cancel().catch(() => undefined);
      this.safeSend({ type: "cancel", transferId: st.id });
      this.resultWaiters.get(st.id)?.(null);
    }
    if (this.receiving) {
      const id = this.receiving.meta.transferId;
      this.safeSend({ type: "cancel", transferId: id });
      this.abortReceive("cancelled");
    }
  }

  /* ============================ RECEIVING ============================ */

  private startReceive(meta: TransferMeta): void {
    if (this.busy) {
      this.safeSend({ type: "result", transferId: meta.transferId, ok: false, sha256: "", reason: "Receiver is busy with another transfer" });
      return;
    }
    const stats = blankStats("receive", meta.transferId);
    stats.fileName = meta.fileName;
    stats.mimeType = meta.mimeType;
    stats.originalSize = meta.originalSize;
    stats.isCompressed = meta.isCompressed;
    stats.entropy = meta.entropy;
    stats.decisionLabel = meta.isCompressed ? "Compressed (Deflate)" : "Raw";
    stats.sha256 = meta.sha256;
    stats.stage = "receiving";

    const r: ActiveReceive = {
      meta, stats, startedAt: performance.now(), writer: null, consumer: null,
      parts: [], pending: [], pendingBytes: 0, chunks: 0, failure: null, lastEmit: 0,
    };
    this.receiving = r;

    if (meta.isCompressed) {
      if (!isCompressionSupported()) {
        r.failure = "This browser cannot decompress (no DecompressionStream)";
      } else {
        // bytes in -> DecompressionStream -> original bytes out, collected as they appear.
        const ds = createDecompressor();
        r.writer = ds.writable.getWriter();
        const reader = ds.readable.getReader();
        r.consumer = (async () => {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            this.collect(r, value);
          }
        })().catch((err) => {
          r.failure ??= errorText(err, DECOMPRESS_ERROR);
        });
      }
    }
    this.emitReceive(r, true);
  }

  private onChunk(buffer: ArrayBuffer): void {
    const r = this.receiving;
    if (!r) return;
    const bytes = new Uint8Array(buffer);
    r.chunks++;
    r.stats.wireBytes += bytes.byteLength;
    if (r.writer) {
      // write() calls are queued and processed in order by the stream.
      r.writer.write(bytes).catch((err) => {
        r.failure ??= errorText(err, DECOMPRESS_ERROR);
      });
    } else {
      this.collect(r, bytes);
    }
    this.emitReceive(r);
  }

  /** Store finished (decompressed) bytes; every ~8 MB wrap them in a Blob so the JS heap stays small. */
  private collect(r: ActiveReceive, bytes: Uint8Array): void {
    r.stats.bytesDone += bytes.byteLength;
    r.pending.push(bytes as BlobPart);
    r.pendingBytes += bytes.byteLength;
    if (r.pendingBytes >= BLOB_FLUSH_BYTES) {
      r.parts.push(new Blob(r.pending));
      r.pending = [];
      r.pendingBytes = 0;
    }
  }

  private async finishReceive(done: DoneMessage): Promise<void> {
    const r = this.receiving;
    if (!r || r.meta.transferId !== done.transferId) return;
    r.stats.stage = "verifying";
    this.emitReceive(r, true);

    let ok = false;
    let reason: string | undefined;
    let computed = "";
    let blob: Blob | null = null;
    try {
      if (r.writer) {
        try {
          await r.writer.close(); // flush the decompressor...
          await r.consumer; // ...and wait for the last output
        } catch (err) {
          throw new Error(errorText(err, DECOMPRESS_ERROR));
        }
      }
      if (r.pending.length) r.parts.push(new Blob(r.pending));
      r.pending = [];
      if (this.receiving !== r) return; // cancelled while finishing
      if (r.failure) throw new Error(r.failure);
      if (r.stats.wireBytes !== done.compressedSize) {
        throw new Error(`Wire size mismatch: got ${r.stats.wireBytes} bytes, sender sent ${done.compressedSize}`);
      }
      if (r.stats.bytesDone !== r.meta.originalSize) {
        throw new Error(`Size mismatch: rebuilt ${r.stats.bytesDone} bytes, expected ${r.meta.originalSize}`);
      }
      blob = new Blob(r.parts, { type: r.meta.mimeType });
      const hash = await sha256Blob(blob);
      computed = hash.hex;
      r.stats.hashEngine = hash.engine;
      ok = hash.hex === r.meta.sha256;
      if (!ok) reason = "SHA-256 mismatch: the file was corrupted in transit";
    } catch (err) {
      reason = errorText(err, "Verification failed");
    }
    if (this.receiving !== r) return;

    updateRates(r.stats, r.startedAt, performance.now());
    r.stats.integrity = ok ? "verified" : "failed";
    r.stats.stage = ok ? "complete" : "failed";
    if (!ok) r.stats.error = reason;
    this.receiving = null;
    this.safeSend({ type: "result", transferId: r.meta.transferId, ok, sha256: computed, reason });
    this.events.onStats({ ...r.stats });
    if (ok && blob) {
      this.events.onReceived({ blob, fileName: r.meta.fileName, mimeType: r.meta.mimeType, stats: { ...r.stats } });
    }
  }

  private abortReceive(stage: "cancelled" | "failed", error?: string): void {
    const r = this.receiving;
    if (!r) return;
    this.receiving = null;
    void r.writer?.abort().catch(() => undefined);
    r.stats.stage = stage;
    if (error) r.stats.error = error;
    updateRates(r.stats, r.startedAt, performance.now());
    this.events.onStats({ ...r.stats });
  }

  private emitReceive(r: ActiveReceive, force = false): void {
    const now = performance.now();
    if (!force && now - r.lastEmit < PROGRESS_INTERVAL_MS) return;
    r.lastEmit = now;
    updateRates(r.stats, r.startedAt);
    this.events.onStats({ ...r.stats });
  }

  /* ============================ plumbing ============================ */

  private onMessage = (ev: MessageEvent): void => {
    const data = ev.data;
    if (typeof data === "string") {
      let msg: ControlMessage;
      try {
        msg = JSON.parse(data) as ControlMessage;
      } catch {
        return;
      }
      switch (msg.type) {
        case "meta": this.startReceive(msg); break;
        case "done": void this.finishReceive(msg); break;
        case "result": this.resultWaiters.get(msg.transferId)?.(msg); break;
        case "cancel": this.onRemoteCancel(msg.transferId); break;
      }
    } else if (data instanceof ArrayBuffer) {
      this.onChunk(data);
    }
  };

  private onRemoteCancel(transferId: string): void {
    if (this.sending && this.sending.id === transferId) {
      this.sending.cancelled = true;
      void this.sending.reader?.cancel().catch(() => undefined);
      this.resultWaiters.get(transferId)?.(null);
    }
    if (this.receiving && this.receiving.meta.transferId === transferId) this.abortReceive("cancelled");
  }

  private onClose = (): void => {
    if (this.sending) this.resultWaiters.get(this.sending.id)?.(null);
    if (this.receiving) this.abortReceive("failed", "Connection lost during transfer");
  };

  private safeSend(msg: ControlMessage): void {
    if (this.dc.readyState === "open") this.dc.send(JSON.stringify(msg));
  }
}
