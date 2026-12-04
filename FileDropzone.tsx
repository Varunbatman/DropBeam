import { useRef, useState } from "react";
import { CompressionMode, decideCompression, describeEntropy } from "../utils/compression";
import { formatBytes } from "../utils/format";

interface Props {
  file: File | null;
  entropy: number | null;
  mode: CompressionMode;
  onMode: (m: CompressionMode) => void;
  onFile: (f: File | null) => void;
  onSample: (kind: "log" | "random") => void;
  connected: boolean;
  transferring: boolean;
  onSend: () => void;
  onCancel: () => void;
}

const MODES: { id: CompressionMode; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "compress", label: "Force Compress" },
  { id: "raw", label: "Raw" },
];

export default function FileDropzone(p: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const plan = p.entropy !== null ? decideCompression(p.entropy, p.mode) : null;

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
      <h2 className="mb-4 text-sm font-semibold uppercase tracking-wider text-slate-400">File to send</h2>

      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const f = e.dataTransfer.files?.[0];
          if (f) p.onFile(f);
        }}
        onClick={() => inputRef.current?.click()}
        className={`flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed px-4 py-8 text-center transition ${
          dragging ? "border-cyan-400 bg-cyan-500/10" : "border-slate-700 hover:border-slate-500"
        }`}
      >
        <input
          ref={inputRef}
          data-testid="file-input"
          type="file"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) p.onFile(f);
            e.target.value = "";
          }}
        />
        {p.file ? (
          <>
            <div data-testid="file-name" className="max-w-full truncate font-medium text-slate-100">{p.file.name}</div>
            <div className="mt-1 text-sm text-slate-400">{formatBytes(p.file.size)}</div>
          </>
        ) : (
          <>
            <div className="text-slate-300">Drag &amp; drop any file here</div>
            <div className="mt-1 text-xs text-slate-500">or click to browse</div>
          </>
        )}
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2">
        <button
          data-testid="sample-log"
          onClick={() => p.onSample("log")}
          className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
        >
          Generate 5MB Sample Log/JSON File
        </button>
        <button
          data-testid="sample-random"
          onClick={() => p.onSample("random")}
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-300 hover:bg-amber-500/20"
        >
          Generate 5MB Random Binary File
        </button>
      </div>

      <div className="mt-4">
        <div className="mb-1 text-[11px] uppercase tracking-wide text-slate-500">Compression</div>
        <div className="grid grid-cols-3 gap-1 rounded-md bg-slate-950/70 p-1">
          {MODES.map((m) => (
            <button
              key={m.id}
              data-testid={`mode-${m.id}`}
              onClick={() => p.onMode(m.id)}
              className={`rounded px-2 py-1.5 text-xs font-medium transition ${
                p.mode === m.id ? "bg-cyan-600 text-white" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
        {p.file && p.entropy !== null && plan && (
          <div data-testid="plan" className="mt-2 rounded-md bg-slate-950/70 px-3 py-2 text-xs text-slate-400">
            <div className="font-mono text-slate-300">{describeEntropy(p.entropy, plan.compress)}</div>
            <div className="mt-0.5">
              Plan: <b className="text-slate-200">{plan.compress ? "Deflate compression" : "send raw"}</b>. {plan.reason}
            </div>
          </div>
        )}
      </div>

      <div className="mt-4 flex gap-2">
        <button
          data-testid="send-button"
          disabled={!p.file || !p.connected || p.transferring}
          onClick={p.onSend}
          className="flex-1 rounded-md bg-cyan-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {p.transferring ? "Transferring…" : "Send to peer"}
        </button>
        {p.transferring && (
          <button
            data-testid="cancel-button"
            onClick={p.onCancel}
            className="rounded-md border border-red-500/50 px-4 text-sm text-red-300 hover:bg-red-500/10"
          >
            Cancel
          </button>
        )}
      </div>
      {!p.connected && <p className="mt-2 text-xs text-slate-500">Connect to a peer first (room code or QR).</p>}
    </section>
  );
}
