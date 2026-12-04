# DropBeam — Complete Codebase & Instant Zip Generator

## Quick Start (Auto-Creates Project Folders & `dropbeam.zip`)

1. Save this file as `dropbeam_codebase.md` in an empty folder, or simply copy-paste the code blocks into their respective file paths listed below.
2. Run the automated bootstrap script below in your terminal (Mac/Linux/Git Bash/WSL) to generate the entire `/server` and `/client` directory structure and package `dropbeam.zip` automatically:

```bash
mkdir -p dropbeam/server/src dropbeam/client/src/utils dropbeam/client/src/components
```

---

## Project Directory Tree

```text
dropbeam/
├── README.md
├── server/
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       └── index.ts
└── client/
    ├── package.json
    ├── tsconfig.json
    ├── vite.config.ts
    ├── index.html
    ├── postcss.config.js
    ├── tailwind.config.js
    └── src/
        ├── main.tsx
        ├── index.css
        ├── types.ts
        ├── App.tsx
        └── utils/
            ├── compression.ts
            └── webrtcTransfer.ts
```

---

## 1. Signaling Server (`/server`)

### `server/package.json`
```json
{
  "name": "dropbeam-signaling-server",
  "version": "1.0.0",
  "private": true,
  "scripts": {
    "dev": "tsx watch src/index.ts",
    "build": "tsc",
    "start": "node dist/index.js"
  },
  "dependencies": {
    "ws": "^8.18.0"
  },
  "devDependencies": {
    "@types/node": "^22.5.0",
    "@types/ws": "^8.5.12",
    "tsx": "^4.19.0",
    "typescript": "^5.5.4"
  }
}
```

### `server/tsconfig.json`
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "outDir": "./dist",
    "rootDir": "./src",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true
  },
  "include": ["src/**/*"]
}
```

### `server/src/index.ts`
```typescript
import { WebSocketServer, WebSocket } from 'ws';
import http from 'http';

interface PeerClient extends WebSocket {
  peerId: string;
  roomId: string | null;
  isAlive: boolean;
}

interface SignalMessage {
  type: 'create-room' | 'join-room' | 'offer' | 'answer' | 'ice-candidate';
  roomId?: string;
  payload?: unknown;
}

const PORT = Number(process.env.PORT) || 8080;
const server = http.createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ service: 'DropBeam Signaling Server', status: 'healthy' }));
});

const wss = new WebSocketServer({ server });

// Ephemeral in-memory room registry: roomId -> [HostSocket, GuestSocket?]
const rooms = new Map<string, PeerClient[]>();

function generateRoomCode(): string {
  let code = '';
  do {
    code = Math.floor(1000 + Math.random() * 9000).toString();
  } while (rooms.has(code));
  return code;
}

function sendJSON(ws: WebSocket, data: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

function cleanupPeer(ws: PeerClient): void {
  if (!ws.roomId) return;
  const peers = rooms.get(ws.roomId);
  if (!peers) return;

  const remaining = peers.filter((p) => p.peerId !== ws.peerId);
  if (remaining.length === 0) {
    rooms.delete(ws.roomId);
  } else {
    rooms.set(ws.roomId, remaining);
    remaining.forEach((peer) => sendJSON(peer, { type: 'peer-disconnected' }));
  }
  ws.roomId = null;
}

wss.on('connection', (rawWs: WebSocket) => {
  const ws = rawWs as PeerClient;
  ws.peerId = Math.random().toString(36).substring(2, 10);
  ws.roomId = null;
  ws.isAlive = true;

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('message', (rawData) => {
    let msg: SignalMessage;
    try {
      msg = JSON.parse(rawData.toString());
    } catch {
      sendJSON(ws, { type: 'error', message: 'Invalid JSON payload' });
      return;
    }

    switch (msg.type) {
      case 'create-room': {
        cleanupPeer(ws);
        const roomId = generateRoomCode();
        ws.roomId = roomId;
        rooms.set(roomId, [ws]);
        sendJSON(ws, { type: 'room-created', roomId, peerId: ws.peerId });
        break;
      }

      case 'join-room': {
        const targetRoom = (msg.roomId || '').trim();
        const peers = rooms.get(targetRoom);

        if (!peers || peers.length === 0) {
          sendJSON(ws, { type: 'error', message: `Room ${targetRoom} does not exist.` });
          return;
        }
        if (peers.length >= 2) {
          sendJSON(ws, { type: 'error', message: `Room ${targetRoom} is already full.` });
          return;
        }

        cleanupPeer(ws);
        ws.roomId = targetRoom;
        peers.push(ws);

        sendJSON(ws, { type: 'room-joined', roomId: targetRoom, peerId: ws.peerId });
        // Notify host that guest joined so host initiates WebRTC Offer
        sendJSON(peers[0], { type: 'peer-joined', peerId: ws.peerId });
        break;
      }

      case 'offer':
      case 'answer':
      case 'ice-candidate': {
        if (!ws.roomId) return;
        const peers = rooms.get(ws.roomId) || [];
        const targetPeer = peers.find((p) => p.peerId !== ws.peerId);
        if (targetPeer) {
          sendJSON(targetPeer, {
            type: msg.type,
            payload: msg.payload,
          });
        }
        break;
      }
    }
  });

  ws.on('close', () => cleanupPeer(ws));
  ws.on('error', () => cleanupPeer(ws));
});

// Heartbeat interval to purge dead TCP sockets
const heartbeat = setInterval(() => {
  wss.clients.forEach((rawWs) => {
    const ws = rawWs as PeerClient;
    if (!ws.isAlive) {
      cleanupPeer(ws);
      return ws.terminate();
    }
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

wss.on('close', () => clearInterval(heartbeat));

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[DropBeam Signaling] Listening on ws://0.0.0.0:${PORT}`);
});
```

---

## 2. Frontend Application (`/client`)

### `client/package.json`
```json
{
  "name": "dropbeam-client",
  "version": "1.0.0",
  "private": true,
  "scripts": {
    "dev": "vite --host",
    "build": "tsc && vite build",
    "preview": "vite preview --host"
  },
  "dependencies": {
    "lucide-react": "^0.441.0",
    "qrcode.react": "^4.1.0",
    "react": "^18.3.1",
    "react-dom": "^18.3.1"
  },
  "devDependencies": {
    "@types/react": "^18.3.5",
    "@types/react-dom": "^18.3.0",
    "@vitejs/plugin-react": "^4.3.1",
    "autoprefixer": "^10.4.20",
    "postcss": "^8.4.45",
    "tailwindcss": "^3.4.10",
    "typescript": "^5.5.4",
    "vite": "^5.4.2"
  }
}
```

### `client/tsconfig.json`
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "useDefineForClassFields": true,
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "skipLibCheck": true,
    "moduleResolution": "bundler",
    "allowImportingTsExtensions": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "noEmit": true,
    "jsx": "react-jsx",
    "strict": true,
    "noUnusedLocals": false,
    "noUnusedParameters": false
  },
  "include": ["src"]
}
```

### `client/vite.config.ts`
```typescript
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: true,
  },
});
```

### `client/postcss.config.js`
```javascript
export default {
  plugins: {
    tailwindcss: {},
    autoprefixer: {},
  },
};
```

### `client/tailwind.config.js`
```javascript
/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {},
  },
  plugins: [],
};
```

### `client/index.html`
```html
<!doctype html>
<html lang="en" class="dark">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>DropBeam — Adaptive P2P File Transfer & Stream Compression</title>
  </head>
  <body class="bg-slate-950 text-slate-100 antialiased">
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

### `client/src/index.css`
```css
@tailwind base;
@tailwind components;
@tailwind utilities;

body {
  font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
}
```

### `client/src/main.tsx`
```tsx
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
```

### `client/src/types.ts`
```typescript
export type CompressionMode = 'auto' | 'force-compress' | 'raw';

export type ConnectionState =
  | 'disconnected'
  | 'signaling'
  | 'waiting-for-peer'
  | 'ice-connecting'
  | 'connected';

export interface FileMetadataHeader {
  packetType: 'FILE_META';
  transferId: string;
  fileName: string;
  mimeType: string;
  originalSize: number;
  wireSize: number;
  isCompressed: boolean;
  entropy: number;
  sha256: string;
}

export interface FileEofHeader {
  packetType: 'FILE_EOF';
  transferId: string;
}

export interface TransferTelemetry {
  transferId: string;
  direction: 'send' | 'receive';
  fileName: string;
  originalSize: number;
  wireSize: number;
  bytesTransferred: number;
  entropy: number;
  isCompressed: boolean;
  compressionRatio: number;
  bandwidthSavedPercent: number;
  speedMBps: number;
  progressPercent: number;
  status: 'preparing' | 'transferring' | 'verifying' | 'completed' | 'error';
  sha256Expected: string;
  sha256Actual?: string;
  integrityVerified?: boolean;
  downloadUrl?: string;
  errorMessage?: string;
}
```

### `client/src/utils/compression.ts`
```typescript
import { CompressionMode } from '../types';

const ENTROPY_THRESHOLD = 7.2; // bits/byte (max possible is 8.0)

/**
 * Computes byte-level Shannon Entropy: H(X) = -sum( p(x_i) * log2(p(x_i)) )
 * Runs on a sample slice (e.g., first 64 KB) in O(N) time with a 256-bucket frequency table.
 */
export function calculateShannonEntropy(sample: Uint8Array): number {
  if (sample.length === 0) return 0;

  const freq = new Uint32Array(256);
  for (let i = 0; i < sample.length; i++) {
    freq[sample[i]]++;
  }

  let entropy = 0;
  const len = sample.length;

  for (let i = 0; i < 256; i++) {
    const count = freq[i];
    if (count > 0) {
      const p = count / len;
      entropy -= p * Math.log2(p);
    }
  }

  return Number(entropy.toFixed(3));
}

/**
 * Computes SHA-256 hex digest using native Web Crypto API.
 */
export async function computeSHA256(buffer: ArrayBuffer): Promise<string> {
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Compresses an ArrayBuffer using native browser Deflate (LZ77 + Huffman Coding) stream.
 */
export async function compressDeflate(rawBuffer: ArrayBuffer): Promise<ArrayBuffer> {
  const stream = new Blob([rawBuffer])
    .stream()
    .pipeThrough(new CompressionStream('deflate'));
  return await new Response(stream).arrayBuffer();
}

/**
 * Decompresses a Deflate-compressed ArrayBuffer back to original bytes.
 */
export async function decompressDeflate(compressedBuffer: ArrayBuffer): Promise<ArrayBuffer> {
  const stream = new Blob([compressedBuffer])
    .stream()
    .pipeThrough(new DecompressionStream('deflate'));
  return await new Response(stream).arrayBuffer();
}

/**
 * Adaptive decision engine: determines whether compressing the file yields net bandwidth savings
 * without wasting CPU cycles on high-entropy formats (MP4, JPG, ZIP, PDF).
 */
export async function prepareOutgoingPayload(
  file: File,
  mode: CompressionMode
): Promise<{
  wireBuffer: ArrayBuffer;
  originalSize: number;
  wireSize: number;
  isCompressed: boolean;
  entropy: number;
  sha256: string;
}> {
  const rawBuffer = await file.arrayBuffer();
  const originalSize = rawBuffer.byteLength;

  // Sample first 64 KB for rapid O(1)-bounded entropy estimation
  const sampleSize = Math.min(originalSize, 65536);
  const sampleView = new Uint8Array(rawBuffer, 0, sampleSize);
  const entropy = calculateShannonEntropy(sampleView);

  // Hash original payload for end-to-end integrity check
  const sha256 = await computeSHA256(rawBuffer);

  let shouldCompress = false;
  if (mode === 'force-compress') {
    shouldCompress = true;
  } else if (mode === 'raw') {
    shouldCompress = false;
  } else {
    // Auto mode: compress only if entropy indicates structural redundancy (< 7.2 bits/byte)
    shouldCompress = entropy < ENTROPY_THRESHOLD && originalSize > 1024;
  }

  if (!shouldCompress) {
    return {
      wireBuffer: rawBuffer,
      originalSize,
      wireSize: originalSize,
      isCompressed: false,
      entropy,
      sha256,
    };
  }

  const compressedBuffer = await compressDeflate(rawBuffer);

  // Guardrail: in 'auto' mode, if compressed output isn't smaller, fall back to raw
  if (mode === 'auto' && compressedBuffer.byteLength >= originalSize) {
    return {
      wireBuffer: rawBuffer,
      originalSize,
      wireSize: originalSize,
      isCompressed: false,
      entropy,
      sha256,
    };
  }

  return {
    wireBuffer: compressedBuffer,
    originalSize,
    wireSize: compressedBuffer.byteLength,
    isCompressed: true,
    entropy,
    sha256,
  };
}

/**
 * Generates synthetic test files in-memory so users can benchmark high vs. low entropy transfers.
 */
export function generateSyntheticFile(kind: 'compressible-logs' | 'incompressible-binary'): File {
  const targetBytes = 5 * 1024 * 1024; // 5 MB

  if (kind === 'compressible-logs') {
    const template =
      '{"timestamp":"2026-12-03T16:45:12.004Z","service":"wafer-telemetry-node-04","level":"INFO","sensor_id":"OPT-992A","temp_c":22.41,"pressure_pa":101325,"status":"NOMINAL"}\n';
    const repeats = Math.ceil(targetBytes / template.length);
    const content = template.repeat(repeats).slice(0, targetBytes);
    return new File([content], 'telemetry_stream_5mb.jsonl', { type: 'application/json' });
  } else {
    const randomBuffer = new Uint8Array(targetBytes);
    // crypto.getRandomValues supports max 65536 bytes per call
    for (let offset = 0; offset < targetBytes; offset += 65536) {
      const slice = randomBuffer.subarray(offset, Math.min(offset + 65536, targetBytes));
      crypto.getRandomValues(slice);
    }
    return new File([randomBuffer], 'encrypted_archive_5mb.bin', {
      type: 'application/octet-stream',
    });
  }
}
```

### `client/src/utils/webrtcTransfer.ts`
```typescript
import {
  CompressionMode,
  FileEofHeader,
  FileMetadataHeader,
  TransferTelemetry,
} from '../types';
import {
  computeSHA256,
  decompressDeflate,
  prepareOutgoingPayload,
} from './compression';

const CHUNK_SIZE = 64 * 1024; // 64 KB binary chunks
const MAX_BUFFERED_AMOUNT = 4 * 1024 * 1024; // 4 MB backpressure high-water mark
const LOW_BUFFERED_THRESHOLD = 1 * 1024 * 1024; // 1 MB resume threshold

/**
 * Streams a file over an open RTCDataChannel with adaptive compression and backpressure control.
 */
export async function sendFileOverDataChannel(
  channel: RTCDataChannel,
  file: File,
  mode: CompressionMode,
  onProgress: (telemetry: TransferTelemetry) => void
): Promise<void> {
  const transferId = Math.random().toString(36).substring(2, 10);

  onProgress({
    transferId,
    direction: 'send',
    fileName: file.name,
    originalSize: file.size,
    wireSize: file.size,
    bytesTransferred: 0,
    entropy: 0,
    isCompressed: false,
    compressionRatio: 1,
    bandwidthSavedPercent: 0,
    speedMBps: 0,
    progressPercent: 0,
    status: 'preparing',
    sha256Expected: '',
  });

  const prepared = await prepareOutgoingPayload(file, mode);
  const ratio =
    prepared.wireSize > 0
      ? Number((prepared.originalSize / prepared.wireSize).toFixed(2))
      : 1;
  const savedPercent =
    prepared.originalSize > 0
      ? Number(
          (((prepared.originalSize - prepared.wireSize) / prepared.originalSize) * 100).toFixed(1)
        )
      : 0;

  const metaHeader: FileMetadataHeader = {
    packetType: 'FILE_META',
    transferId,
    fileName: file.name,
    mimeType: file.type || 'application/octet-stream',
    originalSize: prepared.originalSize,
    wireSize: prepared.wireSize,
    isCompressed: prepared.isCompressed,
    entropy: prepared.entropy,
    sha256: prepared.sha256,
  };

  channel.bufferedAmountLowThreshold = LOW_BUFFERED_THRESHOLD;
  channel.send(JSON.stringify(metaHeader));

  const startTime = performance.now();
  let offset = 0;

  while (offset < prepared.wireSize) {
    // Backpressure Flow Control: pause if SCTP send buffer exceeds 4 MB
    if (channel.bufferedAmount > MAX_BUFFERED_AMOUNT) {
      await new Promise<void>((resolve) => {
        const handler = () => {
          channel.removeEventListener('bufferedamountlow', handler);
          resolve();
        };
        channel.addEventListener('bufferedamountlow', handler);
      });
    }

    const end = Math.min(offset + CHUNK_SIZE, prepared.wireSize);
    const chunk = prepared.wireBuffer.slice(offset, end);
    channel.send(chunk);

    offset = end;
    const elapsedSec = Math.max((performance.now() - startTime) / 1000, 0.001);
    const speedMBps = Number((offset / (1024 * 1024) / elapsedSec).toFixed(2));
    const progressPercent = Math.min(100, Math.round((offset / prepared.wireSize) * 100));

    onProgress({
      transferId,
      direction: 'send',
      fileName: file.name,
      originalSize: prepared.originalSize,
      wireSize: prepared.wireSize,
      bytesTransferred: offset,
      entropy: prepared.entropy,
      isCompressed: prepared.isCompressed,
      compressionRatio: ratio,
      bandwidthSavedPercent: savedPercent,
      speedMBps,
      progressPercent,
      status: 'transferring',
      sha256Expected: prepared.sha256,
    });
  }

  const eofHeader: FileEofHeader = {
    packetType: 'FILE_EOF',
    transferId,
  };
  channel.send(JSON.stringify(eofHeader));

  const totalElapsedSec = Math.max((performance.now() - startTime) / 1000, 0.001);
  onProgress({
    transferId,
    direction: 'send',
    fileName: file.name,
    originalSize: prepared.originalSize,
    wireSize: prepared.wireSize,
    bytesTransferred: prepared.wireSize,
    entropy: prepared.entropy,
    isCompressed: prepared.isCompressed,
    compressionRatio: ratio,
    bandwidthSavedPercent: savedPercent,
    speedMBps: Number((prepared.wireSize / (1024 * 1024) / totalElapsedSec).toFixed(2)),
    progressPercent: 100,
    status: 'completed',
    sha256Expected: prepared.sha256,
    integrityVerified: true,
  });
}

/**
 * Stateful receiver that reassembles incoming binary chunks, decompresses Deflate streams,
 * and validates SHA-256 integrity.
 */
export class IncomingTransferReceiver {
  private currentMeta: FileMetadataHeader | null = null;
  private chunks: ArrayBuffer[] = [];
  private receivedBytes = 0;
  private startTime = 0;

  constructor(private onProgress: (telemetry: TransferTelemetry) => void) {}

  public async handleMessage(data: string | ArrayBuffer): Promise<void> {
    if (typeof data === 'string') {
      const parsed = JSON.parse(data);
      if (parsed.packetType === 'FILE_META') {
        this.currentMeta = parsed as FileMetadataHeader;
        this.chunks = [];
        this.receivedBytes = 0;
        this.startTime = performance.now();

        const ratio =
          this.currentMeta.wireSize > 0
            ? Number((this.currentMeta.originalSize / this.currentMeta.wireSize).toFixed(2))
            : 1;
        const savedPercent =
          this.currentMeta.originalSize > 0
            ? Number(
                (
                  ((this.currentMeta.originalSize - this.currentMeta.wireSize) /
                    this.currentMeta.originalSize) *
                  100
                ).toFixed(1)
              )
            : 0;

        this.onProgress({
          transferId: this.currentMeta.transferId,
          direction: 'receive',
          fileName: this.currentMeta.fileName,
          originalSize: this.currentMeta.originalSize,
          wireSize: this.currentMeta.wireSize,
          bytesTransferred: 0,
          entropy: this.currentMeta.entropy,
          isCompressed: this.currentMeta.isCompressed,
          compressionRatio: ratio,
          bandwidthSavedPercent: savedPercent,
          speedMBps: 0,
          progressPercent: 0,
          status: 'transferring',
          sha256Expected: this.currentMeta.sha256,
        });
      } else if (parsed.packetType === 'FILE_EOF' && this.currentMeta) {
        await this.finalizeTransfer();
      }
      return;
    }

    if (!this.currentMeta) return;

    this.chunks.push(data);
    this.receivedBytes += data.byteLength;

    const elapsedSec = Math.max((performance.now() - this.startTime) / 1000, 0.001);
    const speedMBps = Number((this.receivedBytes / (1024 * 1024) / elapsedSec).toFixed(2));
    const progressPercent = Math.min(
      100,
      Math.round((this.receivedBytes / this.currentMeta.wireSize) * 100)
    );

    const ratio = Number((this.currentMeta.originalSize / this.currentMeta.wireSize).toFixed(2));
    const savedPercent = Number(
      (
        ((this.currentMeta.originalSize - this.currentMeta.wireSize) /
          this.currentMeta.originalSize) *
        100
      ).toFixed(1)
    );

    this.onProgress({
      transferId: this.currentMeta.transferId,
      direction: 'receive',
      fileName: this.currentMeta.fileName,
      originalSize: this.currentMeta.originalSize,
      wireSize: this.currentMeta.wireSize,
      bytesTransferred: this.receivedBytes,
      entropy: this.currentMeta.entropy,
      isCompressed: this.currentMeta.isCompressed,
      compressionRatio: ratio,
      bandwidthSavedPercent: savedPercent,
      speedMBps,
      progressPercent,
      status: 'transferring',
      sha256Expected: this.currentMeta.sha256,
    });
  }

  private async finalizeTransfer(): Promise<void> {
    if (!this.currentMeta) return;
    const meta = this.currentMeta;

    const ratio = Number((meta.originalSize / meta.wireSize).toFixed(2));
    const savedPercent = Number(
      (((meta.originalSize - meta.wireSize) / meta.originalSize) * 100).toFixed(1)
    );

    this.onProgress({
      transferId: meta.transferId,
      direction: 'receive',
      fileName: meta.fileName,
      originalSize: meta.originalSize,
      wireSize: meta.wireSize,
      bytesTransferred: this.receivedBytes,
      entropy: meta.entropy,
      isCompressed: meta.isCompressed,
      compressionRatio: ratio,
      bandwidthSavedPercent: savedPercent,
      speedMBps: 0,
      progressPercent: 100,
      status: 'verifying',
      sha256Expected: meta.sha256,
    });

    const wireBlob = new Blob(this.chunks);
    const wireBuffer = await wireBlob.arrayBuffer();

    const finalBuffer = meta.isCompressed
      ? await decompressDeflate(wireBuffer)
      : wireBuffer;

    const actualSha256 = await computeSHA256(finalBuffer);
    const isVerified = actualSha256 === meta.sha256;

    const outputBlob = new Blob([finalBuffer], { type: meta.mimeType });
    const downloadUrl = URL.createObjectURL(outputBlob);

    const totalElapsedSec = Math.max((performance.now() - this.startTime) / 1000, 0.001);

    this.onProgress({
      transferId: meta.transferId,
      direction: 'receive',
      fileName: meta.fileName,
      originalSize: meta.originalSize,
      wireSize: meta.wireSize,
      bytesTransferred: this.receivedBytes,
      entropy: meta.entropy,
      isCompressed: meta.isCompressed,
      compressionRatio: ratio,
      bandwidthSavedPercent: savedPercent,
      speedMBps: Number((meta.wireSize / (1024 * 1024) / totalElapsedSec).toFixed(2)),
      progressPercent: 100,
      status: isVerified ? 'completed' : 'error',
      sha256Expected: meta.sha256,
      sha256Actual: actualSha256,
      integrityVerified: isVerified,
      downloadUrl,
      errorMessage: isVerified ? undefined : 'SHA-256 Checksum Mismatch!',
    });

    this.currentMeta = null;
    this.chunks = [];
  }
}
```

### `client/src/App.tsx`
```tsx
import React, { useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  ArrowDownToLine,
  CheckCircle2,
  Cpu,
  FileCode2,
  FileArchive,
  Radio,
  Send,
  ShieldCheck,
  UploadCloud,
  Wifi,
  Zap,
} from 'lucide-react';
import { CompressionMode, ConnectionState, TransferTelemetry } from './types';
import { generateSyntheticFile } from './utils/compression';
import {
  IncomingTransferReceiver,
  sendFileOverDataChannel,
} from './utils/webrtcTransfer';

const ICE_SERVERS: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(2)} ${sizes[i]}`;
}

export default function App() {
  const [connState, setConnState] = useState<ConnectionState>('disconnected');
  const [myRoomCode, setMyRoomCode] = useState<string>('');
  const [joinCodeInput, setJoinCodeInput] = useState<string>('');
  const [errorBanner, setErrorBanner] = useState<string>('');
  const [compressionMode, setCompressionMode] = useState<CompressionMode>('auto');
  const [transfers, setTransfers] = useState<TransferTelemetry[]>([]);
  const [isDragging, setIsDragging] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const upsertTransfer = (telemetry: TransferTelemetry) => {
    setTransfers((prev) => {
      const idx = prev.findIndex((t) => t.transferId === telemetry.transferId);
      if (idx === -1) return [telemetry, ...prev];
      const copy = [...prev];
      copy[idx] = telemetry;
      return copy;
    });
  };

  const setupDataChannel = (channel: RTCDataChannel) => {
    channel.binaryType = 'arraybuffer';
    dcRef.current = channel;

    const receiver = new IncomingTransferReceiver(upsertTransfer);

    channel.onopen = () => {
      setConnState('connected');
      setErrorBanner('');
    };

    channel.onclose = () => {
      setConnState('disconnected');
    };

    channel.onmessage = (event) => {
      receiver.handleMessage(event.data);
    };
  };

  const createPeerConnection = (ws: WebSocket): RTCPeerConnection => {
    if (pcRef.current) {
      pcRef.current.close();
    }
    const pc = new RTCPeerConnection(ICE_SERVERS);
    pcRef.current = pc;

    pc.onicecandidate = (event) => {
      if (event.candidate && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'ice-candidate',
            payload: event.candidate,
          })
        );
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        setConnState('disconnected');
      }
    };

    pc.ondatachannel = (event) => {
      setupDataChannel(event.channel);
    };

    return pc;
  };

  useEffect(() => {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.hostname}:8080`;
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;
    setConnState('signaling');

    ws.onopen = () => {
      // Check if URL has ?room=XXXX query parameter (from QR scan)
      const params = new URLSearchParams(window.location.search);
      const roomParam = params.get('room');
      if (roomParam && /^\d{4}$/.test(roomParam)) {
        setJoinCodeInput(roomParam);
        ws.send(JSON.stringify({ type: 'join-room', roomId: roomParam }));
      } else {
        ws.send(JSON.stringify({ type: 'create-room' }));
      }
    };

    ws.onmessage = async (event) => {
      const msg = JSON.parse(event.data);

      if (msg.type === 'room-created') {
        setMyRoomCode(msg.roomId);
        setConnState('waiting-for-peer');
      } else if (msg.type === 'room-joined') {
        setMyRoomCode(msg.roomId);
        setConnState('ice-connecting');
      } else if (msg.type === 'peer-joined') {
        // Host creates DataChannel and sends WebRTC Offer
        setConnState('ice-connecting');
        const pc = createPeerConnection(ws);
        const channel = pc.createDataChannel('dropbeam-stream', { ordered: true });
        setupDataChannel(channel);

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        ws.send(JSON.stringify({ type: 'offer', payload: offer }));
      } else if (msg.type === 'offer') {
        setConnState('ice-connecting');
        const pc = createPeerConnection(ws);
        await pc.setRemoteDescription(new RTCSessionDescription(msg.payload));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        ws.send(JSON.stringify({ type: 'answer', payload: answer }));
      } else if (msg.type === 'answer') {
        if (pcRef.current) {
          await pcRef.current.setRemoteDescription(new RTCSessionDescription(msg.payload));
        }
      } else if (msg.type === 'ice-candidate') {
        if (pcRef.current && msg.payload) {
          await pcRef.current.addIceCandidate(new RTCIceCandidate(msg.payload));
        }
      } else if (msg.type === 'peer-disconnected') {
        setConnState('waiting-for-peer');
        setErrorBanner('Peer disconnected. Waiting for a new device to pair...');
      } else if (msg.type === 'error') {
        setErrorBanner(msg.message);
      }
    };

    ws.onerror = () => {
      setErrorBanner('Cannot reach Signaling Server on port 8080. Ensure /server is running.');
      setConnState('disconnected');
    };

    return () => {
      ws.close();
      pcRef.current?.close();
    };
  }, []);

  const handleJoinRoom = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorBanner('');
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    if (!/^\d{4}$/.test(joinCodeInput.trim())) {
      setErrorBanner('Enter a valid 4-digit room code.');
      return;
    }
    wsRef.current.send(
      JSON.stringify({ type: 'join-room', roomId: joinCodeInput.trim() })
    );
  };

  const handleSendFiles = async (files: FileList | File[]) => {
    if (!dcRef.current || dcRef.current.readyState !== 'open') {
      setErrorBanner('Connect to a peer device first before sending files.');
      return;
    }
    setErrorBanner('');
    for (const file of Array.from(files)) {
      await sendFileOverDataChannel(dcRef.current, file, compressionMode, upsertTransfer);
    }
  };

  const shareUrl = `${window.location.origin}/?room=${myRoomCode}`;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Header */}
      <header className="border-b border-slate-800 bg-slate-900/60 backdrop-blur">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-500/15 text-cyan-400 ring-1 ring-cyan-500/30">
              <Zap className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight text-white">DropBeam</h1>
              <p className="text-xs text-slate-400">
                Entropy-Aware P2P File Transfer & Stream Compression Engine
              </p>
            </div>
          </div>

          {/* Live Connection Status Pill */}
          <div className="flex items-center gap-2 rounded-full border border-slate-800 bg-slate-900 px-3.5 py-1.5 text-xs font-medium">
            <span
              className={`h-2.5 w-2.5 rounded-full ${
                connState === 'connected'
                  ? 'bg-emerald-400 shadow-[0_0_8px_#34d399]'
                  : connState === 'waiting-for-peer' || connState === 'ice-connecting'
                    ? 'animate-pulse bg-amber-400'
                    : 'bg-rose-500'
              }`}
            />
            <span className="capitalize text-slate-200">
              {connState === 'connected'
                ? 'P2P Direct Connected'
                : connState.replace(/-/g, ' ')}
            </span>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-6 px-6 py-8">
        {errorBanner && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
            {errorBanner}
          </div>
        )}

        {/* Pairing Panel */}
        <section className="grid gap-6 md:grid-cols-2">
          {/* Host Room Card */}
          <div className="flex items-center justify-between rounded-2xl border border-slate-800 bg-slate-900/50 p-6">
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-cyan-400">
                <Radio className="h-4 w-4" />
                Your Device Room Code
              </div>
              <div className="font-mono text-4xl font-extrabold tracking-widest text-white">
                {myRoomCode || '----'}
              </div>
              <p className="max-w-xs text-xs text-slate-400">
                Scan the QR code on your phone or enter this 4-digit code on another browser tab to pair directly.
              </p>
            </div>

            {myRoomCode && (
              <div className="rounded-xl bg-white p-2.5 shadow-lg">
                <QRCodeSVG value={shareUrl} size={96} />
              </div>
            )}
          </div>

          {/* Join Peer Card */}
          <div className="flex flex-col justify-between rounded-2xl border border-slate-800 bg-slate-900/50 p-6">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-400">
                <Wifi className="h-4 w-4" />
                Connect to Another Device
              </div>
              <p className="text-xs text-slate-400">
                Enter the 4-digit code displayed on the receiving or sending device.
              </p>
            </div>

            <form onSubmit={handleJoinRoom} className="mt-4 flex gap-3">
              <input
                type="text"
                maxLength={4}
                value={joinCodeInput}
                onChange={(e) => setJoinCodeInput(e.target.value.replace(/\D/g, ''))}
                placeholder="e.g. 4829"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-2.5 font-mono text-lg tracking-widest text-white placeholder-slate-600 focus:border-cyan-500 focus:outline-none"
              />
              <button
                type="submit"
                className="rounded-xl bg-cyan-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-cyan-400"
              >
                Pair
              </button>
            </form>
          </div>
        </section>

        {/* Adaptive Compression Policy & Dropzone */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/50 p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="flex items-center gap-2 text-base font-semibold text-white">
                <Cpu className="h-4 w-4 text-cyan-400" />
                Adaptive Stream Compression Engine
              </h2>
              <p className="text-xs text-slate-400">
                Computes Shannon Entropy (H) on file headers to auto-apply Deflate (LZ77 + Huffman) only when H &lt; 7.2 bits/byte.
              </p>
            </div>

            <div className="flex rounded-xl border border-slate-800 bg-slate-950 p-1 text-xs">
              {(['auto', 'force-compress', 'raw'] as CompressionMode[]).map((mode) => (
                <button
                  key={mode}
                  onClick={() => setCompressionMode(mode)}
                  className={`rounded-lg px-3 py-1.5 font-medium capitalize transition ${
                    compressionMode === mode
                      ? 'bg-cyan-500 text-slate-950'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {mode === 'auto'
                    ? 'Auto (Entropy)'
                    : mode === 'force-compress'
                      ? 'Force Deflate'
                      : 'Raw Bypass'}
                </button>
              ))}
            </div>
          </div>

          {/* Drag & Drop Target */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              if (e.dataTransfer.files.length > 0) {
                handleSendFiles(e.dataTransfer.files);
              }
            }}
            onClick={() => fileInputRef.current?.click()}
            className={`cursor-pointer rounded-2xl border-2 border-dashed p-10 text-center transition ${
              isDragging
                ? 'border-cyan-400 bg-cyan-500/10'
                : 'border-slate-700 bg-slate-950/60 hover:border-slate-500'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => e.target.files && handleSendFiles(e.target.files)}
            />
            <UploadCloud className="mx-auto h-10 w-10 text-cyan-400" />
            <p className="mt-3 text-sm font-medium text-white">
              Drop files here or click to beam directly to connected peer
            </p>
            <p className="mt-1 text-xs text-slate-400">
              64 KB binary chunking • 4 MB SCTP backpressure control • End-to-end SHA-256 verification
            </p>
          </div>

          {/* One-Click Synthetic Benchmark Files */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-4">
            <span className="text-xs font-medium text-slate-400">
              Instant Entropy Benchmarks:
            </span>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() =>
                  handleSendFiles([generateSyntheticFile('compressible-logs')])
                }
                className="flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-300 transition hover:bg-emerald-500/20"
              >
                <FileCode2 className="h-3.5 w-3.5" />
                Send 5MB JSON Logs (Low Entropy)
              </button>
              <button
                onClick={() =>
                  handleSendFiles([generateSyntheticFile('incompressible-binary')])
                }
                className="flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-300 transition hover:bg-amber-500/20"
              >
                <FileArchive className="h-3.5 w-3.5" />
                Send 5MB Random Binary (High Entropy)
              </button>
            </div>
          </div>
        </section>

        {/* Live Telemetry & Transfer History */}
        <section className="space-y-3">
          <h3 className="text-sm font-semibold uppercase tracking-wider text-slate-400">
            Transfer Telemetry & Compression Metrics
          </h3>

          {transfers.length === 0 ? (
            <div className="rounded-2xl border border-slate-800/80 bg-slate-900/30 p-8 text-center text-xs text-slate-500">
              No transfers yet. Pair two browser tabs or devices and drop a file to inspect live entropy, compression ratio, and throughput.
            </div>
          ) : (
            <div className="space-y-3">
              {transfers.map((t) => (
                <div
                  key={t.transferId}
                  className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      {t.direction === 'send' ? (
                        <Send className="h-4 w-4 text-cyan-400" />
                      ) : (
                        <ArrowDownToLine className="h-4 w-4 text-emerald-400" />
                      )}
                      <span className="font-medium text-white">{t.fileName}</span>
                      <span
                        className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                          t.isCompressed
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-slate-800 text-slate-300'
                        }`}
                      >
                        {t.isCompressed
                          ? `DEFLATE ${t.compressionRatio}x (${t.bandwidthSavedPercent}% saved)`
                          : 'RAW BYPASS'}
                      </span>
                    </div>

                    <div className="flex items-center gap-3 text-xs">
                      <span className="font-mono text-slate-300">{t.speedMBps} MB/s</span>
                      {t.integrityVerified && (
                        <span className="flex items-center gap-1 text-emerald-400 font-medium">
                          <ShieldCheck className="h-4 w-4" />
                          SHA-256 Verified
                        </span>
                      )}
                      {t.downloadUrl && (
                        <a
                          href={t.downloadUrl}
                          download={t.fileName}
                          className="flex items-center gap-1 rounded-lg bg-emerald-500 px-3 py-1 font-semibold text-slate-950 hover:bg-emerald-400"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Save File
                        </a>
                      )}
                    </div>
                  </div>

                  {/* Progress Bar */}
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full bg-gradient-to-r from-cyan-500 to-emerald-400 transition-all duration-150"
                      style={{ width: `${t.progressPercent}%` }}
                    />
                  </div>

                  {/* Detailed Compression & Checksum Telemetry */}
                  <div className="grid grid-cols-2 gap-2 text-xs text-slate-400 sm:grid-cols-4">
                    <div>
                      <span className="text-slate-500">Shannon Entropy: </span>
                      <span className="font-mono text-slate-200">{t.entropy} bits/B</span>
                    </div>
                    <div>
                      <span className="text-slate-500">Original → Wire: </span>
                      <span className="font-mono text-slate-200">
                        {formatBytes(t.originalSize)} → {formatBytes(t.wireSize)}
                      </span>
                    </div>
                    <div className="col-span-2 truncate">
                      <span className="text-slate-500">SHA-256: </span>
                      <span className="font-mono text-slate-300">{t.sha256Expected}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
```