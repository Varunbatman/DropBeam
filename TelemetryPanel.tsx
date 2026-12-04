import type { ReactNode } from "react";
import { CompressionDecision, describeEntropy } from "../utils/compression";
import { formatBytes, formatPercent, formatRate } from "../utils/format";
import { HIGH_WATER_MARK, TransferStage, TransferStats } from "../utils/webrtcTransfer";

interface Preview {
  fileName: string;
  size: number;
  entropy: number;
  plan: CompressionDecision;
}

interface Props {
  stats: TransferStats | null;
  preview: Preview | null;
  canSaveAgain: boolean;
  onSaveAgain: () => void;
}

const STAGE_TEXT: Record<TransferStage, string> = {
  analyzing: "Analyzing entropy…",
  hashing: "Computing SHA-256…",
  sending: "Sending",
  "awaiting-verification": "Waiting for receiver to verify…",
  receiving: "Receiving",
  verifying: "Verifying SHA-256…",
  complete: "Complete",
  failed: "Failed",
  cancelled: "Cancelled",
};

function Row({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-slate-800/70 py-2.5 last:border-0">
      <span className="text-xs text-slate-500">{label}</span>
      <span data-testid={testId} className="text-right font-mono text-sm text-slate-200">{children}</span>
    </div>
  );
}

export default function TelemetryPanel({ stats, preview, canSaveAgain, onSaveAgain }: Props) {
  const active = stats && !["complete", "failed", "cancelled"].includes(stats.stage);

  // Progress: hashing/sending/receiving all use bytesDone out of the original size.
  const frac = stats ? (stats.originalSize === 0 ? (stats.stage === "complete" ? 1 : 0) : Math.min(stats.bytesDone / stats.originalSize, 1)) : 0;
  const pct = stats?.stage === "complete" ? 100 : Math.round(frac * 100);

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-400">Live telemetry</h2>
        {stats && (
          <span
            data-testid="stage"
            className={`rounded-full border px-3 py-1 text-xs font-medium ${
              stats.stage === "complete" ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
              : stats.stage === "failed" || stats.stage === "cancelled" ? "border-red-500/40 bg-red-500/10 text-red-300"
              : "border-cyan-500/40 bg-cyan-500/10 text-cyan-300"
            }`}
          >
            {stats.direction === "send" ? "↑ Sending" : "↓ Receiving"} · {STAGE_TEXT[stats.stage]}
          </span>
        )}
      </div>

      {!stats && !preview && (
        <p className="py-6 text-center text-sm text-slate-500">Pick or generate a file to see its entropy and compression plan.</p>
      )}

      {(stats || preview) && (
        <>
          {stats && <div className="mb-1 truncate text-sm text-slate-300">{stats.fileName}</div>}
          <div>
            <Row label="Shannon Entropy" testId="entropy">
              {stats
                ? stats.entropy > 0 || stats.stage !== "analyzing"
                  ? describeEntropy(stats.entropy, stats.isCompressed)
                  : "…"
                : describeEntropy(preview!.entropy, preview!.plan.compress)}
            </Row>
            <Row label="Original → Wire size" testId="sizes">
              {stats
                ? `${formatBytes(stats.originalSize)} → ${formatBytes(stats.wireBytes)} (${stats.ratio.toFixed(2)}x)`
                : `${formatBytes(preview!.size)} → ? (${preview!.plan.compress ? "will compress" : "raw"})`}
            </Row>
            <Row label="Bandwidth saved" testId="saved">{stats ? formatPercent(stats.savedPercent) : "—"}</Row>
            <Row label="Transfer speed" testId="speed">
              {stats ? (
                <>
                  {formatRate(stats.wireMBps)} <span className="text-slate-500">wire</span>
                  <br />
                  {formatRate(stats.effectiveMBps)} <span className="text-slate-500">effective</span>
                </>
              ) : "—"}
            </Row>
            {stats?.direction === "send" && (
              <Row label="Send-queue peak" testId="peak">
                {formatBytes(stats.peakBufferedBytes)} <span className="text-slate-500">/ {formatBytes(HIGH_WATER_MARK)} limit</span>
              </Row>
            )}
          </div>

          {stats && (
            <div className="mt-3">
              <div className="mb-1 flex justify-between text-xs text-slate-500">
                <span>{STAGE_TEXT[stats.stage]}</span>
                <span data-testid="progress-text">{pct}%</span>
              </div>
              <div className="h-2.5 overflow-hidden rounded-full bg-slate-800">
                <div
                  data-testid="progress-bar"
                  className={`h-full rounded-full transition-[width] duration-150 ${
                    stats.stage === "failed" || stats.stage === "cancelled" ? "bg-red-500" : stats.stage === "complete" ? "bg-emerald-500" : "bg-cyan-500"
                  }`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          )}

          {stats && (
            <div className="mt-4">
              {stats.integrity === "verified" && (
                <div data-testid="integrity" className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-300">
                  ✓ SHA-256 Integrity Verified
                </div>
              )}
              {stats.integrity === "failed" && (
                <div data-testid="integrity" className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-300">
                  ✗ Integrity check failed{stats.error ? `: ${stats.error}` : ""}
                </div>
              )}
              {stats.integrity === "pending" && (
                <div data-testid="integrity" className="rounded-md border border-slate-700 bg-slate-950/60 px-3 py-2 text-sm text-slate-400">
                  SHA-256 {stats.stage === "cancelled" ? "not verified" : stats.sha256 ? "pending verification" : "not computed yet"}
                </div>
              )}
              {stats.sha256 && (
                <div className="mt-1.5 break-all font-mono text-[10px] text-slate-600" title={stats.sha256}>
                  {stats.sha256} {stats.hashEngine && `(${stats.hashEngine})`}
                </div>
              )}
              {stats.stage === "failed" && stats.integrity !== "failed" && stats.error && (
                <p className="mt-2 text-xs text-red-300">{stats.error}</p>
              )}
            </div>
          )}

          {canSaveAgain && !active && (
            <button
              data-testid="save-again"
              onClick={onSaveAgain}
              className="mt-3 w-full rounded-md border border-cyan-500/40 px-3 py-2 text-sm font-medium text-cyan-300 hover:bg-cyan-500/10"
            >
              Save received file again
            </button>
          )}
        </>
      )}
    </section>
  );
}
