import { useEffect, useMemo, useRef, useState } from "react";
import ConnectionCard from "./components/ConnectionCard";
import FileDropzone from "./components/FileDropzone";
import TelemetryPanel from "./components/TelemetryPanel";
import { usePeer } from "./hooks/usePeer";
import { CompressionMode, decideCompression, sampleEntropy } from "./utils/compression";
import { triggerDownload } from "./utils/download";
import { generateRandomBinary, generateSampleLog } from "./utils/sampleFiles";
import type { TransferEvents, TransferStats } from "./utils/webrtcTransfer";

const ACTIVE_STAGES = ["analyzing", "hashing", "sending", "awaiting-verification", "receiving", "verifying"];

/** Opening the page as /?room=1234 (e.g. from the QR code) joins that room automatically. */
function roomFromUrl(): string | null {
  const code = new URLSearchParams(window.location.search).get("room");
  return code && /^\d{4}$/.test(code) ? code : null;
}

export default function App() {
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<CompressionMode>("auto");
  const [entropy, setEntropy] = useState<number | null>(null);
  const [stats, setStats] = useState<TransferStats | null>(null);
  const received = useRef<{ blob: Blob; fileName: string } | null>(null);
  const [hasReceived, setHasReceived] = useState(false);

  // Stable callbacks that the TransferSession calls as a transfer progresses.
  const events = useMemo<TransferEvents>(
    () => ({
      onStats: (s) => setStats(s),
      onReceived: ({ blob, fileName }) => {
        received.current = { blob, fileName };
        setHasReceived(true);
        triggerDownload(blob, fileName); // clean browser download as soon as the checksum passes
      },
    }),
    []
  );

  const peer = usePeer(events, roomFromUrl());
  const connected = peer.status === "connected" && peer.session !== null;
  const transferring = stats !== null && ACTIVE_STAGES.includes(stats.stage);

  // Measure the entropy of the chosen file right away so the plan is visible before sending.
  useEffect(() => {
    setEntropy(null);
    if (!file) return;
    let cancelled = false;
    sampleEntropy(file).then((h) => {
      if (!cancelled) setEntropy(h);
    });
    return () => {
      cancelled = true;
    };
  }, [file]);

  const preview = useMemo(
    () => (file && entropy !== null ? { fileName: file.name, size: file.size, entropy, plan: decideCompression(entropy, mode) } : null),
    [file, entropy, mode]
  );

  const send = () => {
    if (!file || !peer.session) return;
    received.current = null;
    setHasReceived(false);
    void peer.session.sendFile(file, mode);
  };

  return (
    <div className="min-h-full bg-slate-950 px-4 py-6 text-slate-200 sm:px-8">
      <div className="mx-auto max-w-6xl space-y-5">
        <header>
          <h1 className="text-2xl font-bold text-slate-100">
            Drop<span className="text-cyan-400">Beam</span>
          </h1>
          <p className="text-sm text-slate-500">
            Adaptive P2P file transfer: end-to-end encrypted, entropy-aware compression, SHA-256 verified. Files never touch a server.
          </p>
        </header>

        <ConnectionCard peer={peer} />

        <div className="grid gap-5 lg:grid-cols-2">
          <FileDropzone
            file={file}
            entropy={entropy}
            mode={mode}
            onMode={setMode}
            onFile={setFile}
            onSample={(kind) => setFile(kind === "log" ? generateSampleLog() : generateRandomBinary())}
            connected={connected}
            transferring={transferring}
            onSend={send}
            onCancel={() => peer.session?.cancel()}
          />
          <TelemetryPanel
            stats={stats}
            preview={transferring ? null : preview}
            canSaveAgain={hasReceived}
            onSaveAgain={() => received.current && triggerDownload(received.current.blob, received.current.fileName)}
          />
        </div>
      </div>
    </div>
  );
}
