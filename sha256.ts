/**
 * SHA-256 integrity checking.
 *
 * Why two code paths?
 *  - window.crypto.subtle.digest() is fast and hardware-accelerated, BUT it needs the whole file in
 *    memory at once and only exists in secure contexts (https or localhost). A phone opening
 *    http://192.168.x.x would have no crypto.subtle at all.
 *  - So for big files (or when WebCrypto is missing) we use a small incremental SHA-256 written in
 *    plain TypeScript that reads the file in 4 MB slices - constant memory for any file size.
 * Both paths produce the exact same hash.
 */

/** Files up to this size are hashed in one shot with WebCrypto; larger ones are streamed. */
export const SUBTLE_MAX_BYTES = 64 * 1024 * 1024;
const SLICE_BYTES = 4 * 1024 * 1024;

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));

/** Incremental SHA-256: call update() any number of times, then digest(). */
export class Sha256 {
  private h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  private block = new Uint8Array(64); // holds a partial 64-byte block between update() calls
  private blockLen = 0;
  private totalBytes = 0;
  private w = new Uint32Array(64);

  update(data: Uint8Array): this {
    this.totalBytes += data.length;
    let pos = 0;
    if (this.blockLen > 0) {
      const take = Math.min(64 - this.blockLen, data.length);
      this.block.set(data.subarray(0, take), this.blockLen);
      this.blockLen += take;
      pos = take;
      if (this.blockLen === 64) {
        this.compress(this.block, 0);
        this.blockLen = 0;
      }
    }
    while (pos + 64 <= data.length) {
      this.compress(data, pos);
      pos += 64;
    }
    if (pos < data.length) {
      this.block.set(data.subarray(pos), 0);
      this.blockLen = data.length - pos;
    }
    return this;
  }

  digest(): Uint8Array {
    const bitLen = this.totalBytes * 8;
    const padLen = this.blockLen < 56 ? 56 - this.blockLen : 120 - this.blockLen;
    const tail = new Uint8Array(padLen + 8);
    tail[0] = 0x80; // a single 1 bit, then zeros
    const view = new DataView(tail.buffer);
    view.setUint32(padLen, Math.floor(bitLen / 0x100000000)); // 64-bit big-endian length
    view.setUint32(padLen + 4, bitLen >>> 0);
    const savedTotal = this.totalBytes;
    this.update(tail);
    this.totalBytes = savedTotal;
    const out = new Uint8Array(32);
    const outView = new DataView(out.buffer);
    for (let i = 0; i < 8; i++) outView.setUint32(i * 4, this.h[i]);
    return out;
  }

  /** Process one 64-byte block starting at data[offset]. */
  private compress(data: Uint8Array, offset: number): void {
    const w = this.w;
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4;
      w[i] = (data[j] << 24) | (data[j + 1] << 16) | (data[j + 2] << 8) | data[j + 3];
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let a = this.h[0], b = this.h[1], c = this.h[2], d = this.h[3];
    let e = this.h[4], f = this.h[5], g = this.h[6], h = this.h[7];
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    this.h[0] += a; this.h[1] += b; this.h[2] += c; this.h[3] += d;
    this.h[4] += e; this.h[5] += f; this.h[6] += g; this.h[7] += h;
  }
}

export function toHex(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, "0");
  return s;
}

export interface HashResult {
  hex: string;
  engine: "webcrypto" | "js-streaming";
}

/** Hash a File/Blob. onProgress(bytesHashed, total) is called as the streaming path advances. */
export async function sha256Blob(
  blob: Blob,
  onProgress?: (done: number, total: number) => void
): Promise<HashResult> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle && blob.size <= SUBTLE_MAX_BYTES) {
    const digest = await subtle.digest("SHA-256", await blob.arrayBuffer());
    onProgress?.(blob.size, blob.size);
    return { hex: toHex(new Uint8Array(digest)), engine: "webcrypto" };
  }
  const hasher = new Sha256();
  for (let off = 0; off < blob.size; off += SLICE_BYTES) {
    const slice = new Uint8Array(await blob.slice(off, off + SLICE_BYTES).arrayBuffer());
    hasher.update(slice);
    onProgress?.(Math.min(off + SLICE_BYTES, blob.size), blob.size);
    await new Promise<void>((resolve) => setTimeout(resolve, 0)); // let the UI breathe between slices
  }
  return { hex: toHex(hasher.digest()), engine: "js-streaming" };
}
