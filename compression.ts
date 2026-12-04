/**
 * Adaptive compression: measure how random a file looks (Shannon entropy) and only
 * compress when it will actually pay off.
 */

export type CompressionMode = "auto" | "compress" | "raw";

/** Entropy is measured on the first 64 KB of the file. */
export const ENTROPY_SAMPLE_BYTES = 64 * 1024;

/** At or above this many bits/byte the data is already dense (mp4, jpg, zip...) - skip compression. */
export const ENTROPY_THRESHOLD = 7.2;

/**
 * Shannon entropy in bits per byte: H = -sum(p_i * log2(p_i)) over the 256 possible byte values.
 * 0.0  = every byte identical (maximally compressible)
 * 8.0  = perfectly random bytes (incompressible)
 */
export function calculateShannonEntropy(buffer: Uint8Array): number {
  const n = buffer.length;
  if (n === 0) return 0;
  const counts = new Uint32Array(256);
  for (let i = 0; i < n; i++) counts[buffer[i]]++;
  let h = 0;
  for (let b = 0; b < 256; b++) {
    if (counts[b] === 0) continue;
    const p = counts[b] / n;
    h -= p * Math.log2(p);
  }
  return h;
}

/** Read the sample header of a file/blob and return its entropy. */
export async function sampleEntropy(file: Blob): Promise<number> {
  const sample = new Uint8Array(await file.slice(0, ENTROPY_SAMPLE_BYTES).arrayBuffer());
  return calculateShannonEntropy(sample);
}

/** Streaming compression needs the Compression Streams API (Chrome 80+, Safari 16.4+, Firefox 113+). */
export function isCompressionSupported(): boolean {
  return typeof CompressionStream !== "undefined" && typeof DecompressionStream !== "undefined";
}

export interface CompressionDecision {
  compress: boolean;
  /** Short label, e.g. "Auto: compress" */
  label: string;
  /** One-sentence explanation shown in the UI */
  reason: string;
}

/** The adaptive decision engine: Auto picks by entropy, the other two modes override it. */
export function decideCompression(
  entropy: number,
  mode: CompressionMode,
  supported: boolean = isCompressionSupported()
): CompressionDecision {
  if (!supported) {
    return {
      compress: false,
      label: "Raw (unsupported)",
      reason: "This browser has no Compression Streams API, so the file is sent raw.",
    };
  }
  if (mode === "compress") {
    return { compress: true, label: "Forced compress", reason: "Compression forced by you." };
  }
  if (mode === "raw") {
    return { compress: false, label: "Forced raw", reason: "Compression disabled by you." };
  }
  if (entropy < ENTROPY_THRESHOLD) {
    return {
      compress: true,
      label: "Auto: compress",
      reason: `Entropy is below ${ENTROPY_THRESHOLD} bits/byte, so Deflate will shrink it.`,
    };
  }
  return {
    compress: false,
    label: "Auto: bypass",
    reason: `Entropy is ${ENTROPY_THRESHOLD}+ bits/byte: already dense, so compressing would waste CPU.`,
  };
}

/** Human-readable entropy line, e.g. "4.12 bits/byte (Compressible)". `compressed` = what was/will be done. */
export function describeEntropy(entropy: number, compressed: boolean): string {
  const bits = `${entropy.toFixed(2)} bits/byte`;
  const high = entropy >= ENTROPY_THRESHOLD;
  if (high) return compressed ? `${bits} (High Entropy — Compressed anyway)` : `${bits} (High Entropy — Bypassed)`;
  return compressed ? `${bits} (Compressible)` : `${bits} (Compressible — Sent Raw)`;
}

/**
 * Compress a byte stream with Deflate (LZ77 + Huffman coding).
 * "deflate" in the Compression Streams API means the zlib wrapper around raw DEFLATE.
 * Because it is a stream, memory stays flat no matter how big the file is.
 */
export function compressStream(source: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  return source.pipeThrough(new CompressionStream("deflate") as unknown as TransformStream<Uint8Array, Uint8Array>);
}

/** The matching decompressor as a TransformStream (write compressed bytes in, read original bytes out). */
export function createDecompressor(): TransformStream<Uint8Array, Uint8Array> {
  return new DecompressionStream("deflate") as unknown as TransformStream<Uint8Array, Uint8Array>;
}
