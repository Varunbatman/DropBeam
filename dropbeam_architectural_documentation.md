# DropBeam — Entropy-Aware P2P File Transfer & Stream Compression Engine

DropBeam is a zero-cloud, browser-to-browser file transfer utility built with **TypeScript, React, WebRTC DataChannels, and Node.js WebSockets**. It pairs devices via a 4-digit room code or QR code and dynamically decides whether to apply lossless stream compression based on each file's **Shannon entropy**.

---

## 1. Architectural Overview

```text
+-------------------+         WebSocket Signaling (SDP / ICE)         +-------------------+
|   Sender Browser  | <---------------------------------------------> |  Node.js Server   |
|  (React + WebRTC) |                                                 |  (ws ~120 lines)  |
+-------------------+                                                 +-------------------+
         |                                                                      ^
         | 1. Sample 64 KB -> Compute Shannon Entropy H(X)                      |
         | 2. If H < 7.2 bits/B -> Deflate Stream (LZ77 + Huffman)              |
         | 3. Slice into 64 KB Chunks + Backpressure Control                    |
         v                                                                      |
+-------------------------------------------------------------------------------+
|               Direct Encrypted WebRTC SCTP DataChannel (LAN / P2P)            |
+-------------------------------------------------------------------------------+
         |
         v
+-------------------+
| Receiver Browser  | -> Reassemble -> Decompress -> Verify SHA-256 -> Download
+-------------------+
```

### Why There Is No Database or File Storage Server
Traditional file-sharing tools upload files to a central server before the recipient downloads them—doubling transfer time, imposing file-size caps, and creating server bandwidth bottlenecks. DropBeam's Node.js server **never touches file payloads**; it solely relays lightweight JSON signaling messages (`offer`, `answer`, `ice-candidate`) so two browsers can establish a direct DTLS-encrypted peer-to-peer connection.

---

## 2. Core Engineering & Algorithms

### A. Shannon Entropy Estimation ($O(N)$ Single-Pass)
Compressing already-compressed media (`.mp4`, `.jpg`, `.zip`, `.pdf`) wastes CPU cycles and can actually *increase* payload size due to framing overhead. Before transmitting, DropBeam samples the first 64 KB of the file into a 256-bucket byte frequency table (`Uint32Array`) and computes byte-level Shannon entropy:

$$H(X) = -\sum_{i=0}^{255} p(x_i) \log_2 p(x_i)$$

* **Low Entropy ($H < 7.2\text{ bits/byte}$):** Indicates repetitive structure (JSON, server logs, CSV, HTML, source code). DropBeam routes the payload through the browser's native **`CompressionStream('deflate')`** (combining **LZ77** sliding-window dictionary matching with **Huffman prefix coding**).
* **High Entropy ($H \ge 7.2\text{ bits/byte}$):** Indicates near-uniform byte distribution (encrypted archives, video, compressed images). DropBeam bypasses compression completely (`0%` wasted CPU).

### B. Binary Chunking & SCTP Backpressure Flow Control
WebRTC `RTCDataChannel` messages have practical MTU/message-size limits (~64 KB–256 KB depending on browser SCTP implementations), and reading or queuing an entire multi-gigabyte file at once risks crashing mobile browser tabs.
* **64 KB Chunking:** Outgoing `ArrayBuffer` payloads are sliced into deterministic `65,536`-byte frames.
* **Water-Mark Flow Control:** The sender monitors `channel.bufferedAmount`. Whenever the outbound SCTP queue exceeds **4 MB**, the async read loop pauses and awaits the native `bufferedamountlow` event (**1 MB** threshold) before resuming—preventing packet drops and bounding memory usage.

### C. End-to-End Cryptographic Integrity (`SHA-256`)
Prior to transmission, the sender computes a `SHA-256` digest of the original uncompressed buffer via `window.crypto.subtle.digest` and transmits it inside the initial `FILE_META` control packet. Upon receiving `FILE_EOF` and decompressing the stream, the receiver hashes the reconstructed buffer and verifies bit-for-bit equality before enabling download.

---

## 3. Local & Multi-Device Setup

### Step 1: Start the Signaling Server
```bash
cd server
npm install
npm run dev
# Listening on ws://0.0.0.0:8080
```

### Step 2: Start the React Client
```bash
cd client
npm install
npm run dev
# Accessible at http://localhost:5173 and over your local Wi-Fi LAN IP
```

### Step 3: Test Transfers (2 Ways)
1. **Same Machine:** Open `http://localhost:5173` in two browser tabs, copy the 4-digit room code from Tab 1 into Tab 2, and click **"Send 5MB JSON Logs (Low Entropy)"** vs. **"Send 5MB Random Binary (High Entropy)"** to compare compression ratios live.
2. **Laptop to Phone (Over Wi-Fi):** Open the Vite `Network` URL (e.g., `http://192.168.1.x:5173`) on your laptop and scan the displayed QR code with your phone camera to beam files directly over local Wi-Fi.

### Step 4: Create a `.zip` Package Locally
```bash
zip -r dropbeam.zip dropbeam/ -x "*/node_modules/*" "*/dist/*"
```