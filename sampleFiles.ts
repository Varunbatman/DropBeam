/** One-click test files so you can see adaptive compression work without hunting for real files. */

export const SAMPLE_BYTES = 5 * 1024 * 1024;

/** Small seeded random generator: the "random" log is identical every time. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SERVICES = ["auth-api", "billing", "gateway", "search", "notifier", "inventory"];
const ROUTES = ["GET /v1/items", "POST /v1/login", "GET /v1/cart", "PUT /v1/profile", "GET /v1/search", "POST /v1/checkout"];
const MESSAGES = ["request completed", "cache hit", "cache miss, loading from db", "token refreshed", "slow query detected", "retrying upstream call"];
const LEVELS = ["INFO", "INFO", "INFO", "INFO", "WARN", "ERROR", "DEBUG"];

/** ~5 MB of JSON-lines application log: realistic, repetitive text that Deflate squeezes roughly 5x. */
export function generateSampleLog(bytes: number = SAMPLE_BYTES): File {
  const rand = mulberry32(42);
  const pick = <T,>(arr: T[]): T => arr[Math.floor(rand() * arr.length)];
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join("");

  const parts: string[] = [];
  let length = 0;
  let time = Date.UTC(2025, 0, 15, 9, 0, 0);
  while (true) {
    time += Math.floor(rand() * 40) + 1;
    const line =
      JSON.stringify({
        ts: new Date(time).toISOString(),
        level: pick(LEVELS),
        service: pick(SERVICES),
        requestId: `${hex(8)}-${hex(4)}`,
        traceId: hex(16),
        clientIp: `${10 + Math.floor(rand() * 200)}.${Math.floor(rand() * 256)}.${Math.floor(rand() * 256)}.${Math.floor(rand() * 256)}`,
        userId: 10000 + Math.floor(rand() * 90000),
        bytesOut: Math.floor(rand() * 250000),
        route: pick(ROUTES),
        status: pick([200, 200, 200, 201, 204, 304, 400, 404, 500]),
        latencyMs: Math.floor(rand() * 900) + 3,
        msg: pick(MESSAGES),
      }) + "\n";
    if (length + line.length > bytes) break;
    parts.push(line);
    length += line.length;
  }
  parts.push("\n".repeat(bytes - length)); // pad so the file is exactly `bytes` long (all ASCII)
  return new File(parts, "sample-app-log.json", { type: "application/json" });
}

/** ~5 MB of cryptographically random bytes: entropy ~7.99 bits/byte, behaves like an mp4/zip. */
export function generateRandomBinary(bytes: number = SAMPLE_BYTES): File {
  const parts: BlobPart[] = [];
  for (let off = 0; off < bytes; off += 65536) {
    const block = new Uint8Array(Math.min(65536, bytes - off)); // getRandomValues allows max 65536 per call
    crypto.getRandomValues(block);
    parts.push(block);
  }
  return new File(parts, "sample-random.bin", { type: "application/octet-stream" });
}
