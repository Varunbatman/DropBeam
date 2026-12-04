import { useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import type { ConnStatus, PeerApi } from "../hooks/usePeer";

const STEPS = ["Signaling", "ICE Connecting", "P2P Direct Connected"];

const STATUS_TEXT: Record<ConnStatus, string> = {
  connecting: "Connecting to signaling server…",
  signaling: "Signaling: waiting for a peer",
  "ice-connecting": "ICE Connecting…",
  connected: "P2P Direct Connected",
  failed: "Connection failed",
  closed: "Disconnected",
};

const STEP_INDEX: Record<ConnStatus, number> = {
  connecting: 0, signaling: 0, "ice-connecting": 1, connected: 2, failed: 1, closed: -1,
};

function isLocalhost(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

export default function ConnectionCard({ peer }: { peer: PeerApi }) {
  const [joinInput, setJoinInput] = useState("");
  const [ipIndex, setIpIndex] = useState(0);
  const { status, role, roomCode, lanIps } = peer;

  // The QR must contain an address a PHONE can reach. "localhost" would point at the phone itself,
  // so when the page was opened via localhost we swap in the laptop's LAN IP reported by the server.
  const loc = window.location;
  const lanIp = lanIps[Math.min(ipIndex, Math.max(lanIps.length - 1, 0))];
  const base = isLocalhost(loc.hostname) && lanIp ? `${loc.protocol}//${lanIp}${loc.port ? ":" + loc.port : ""}` : loc.origin;
  const shareUrl = roomCode ? `${base}/?room=${roomCode}` : "";

  const stepIdx = STEP_INDEX[status];
  const bad = status === "failed" || status === "closed";
  const canJoin = /^\d{4}$/.test(joinInput) && status !== "connected";

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-400">Connection</h2>
        <span
          data-testid="status"
          className={`rounded-full border px-3 py-1 text-xs font-medium ${
            status === "connected" ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
            : bad ? "border-red-500/40 bg-red-500/10 text-red-300"
            : "border-cyan-500/40 bg-cyan-500/10 text-cyan-300"
          }`}
        >
          {STATUS_TEXT[status]}
        </span>
      </div>

      {/* Progress stepper: Signaling -> ICE Connecting -> P2P Direct Connected */}
      <ol className="mb-5 flex items-center gap-2 text-[11px]">
        {STEPS.map((label, i) => {
          const done = i < stepIdx || (status === "connected" && i === 2);
          const active = i === stepIdx && !done && !bad;
          return (
            <li key={label} className="flex flex-1 items-center gap-2">
              <span
                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                  done ? "bg-emerald-500 text-slate-950" : active ? "animate-pulse bg-cyan-500 text-slate-950" : "bg-slate-800 text-slate-500"
                }`}
              >
                {done ? "✓" : i + 1}
              </span>
              <span className={done ? "text-emerald-300" : active ? "text-cyan-300" : "text-slate-500"}>{label}</span>
              {i < STEPS.length - 1 && <span className="h-px flex-1 bg-slate-800" />}
            </li>
          );
        })}
      </ol>

      {peer.error && (
        <div data-testid="error" className="mb-4 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
          {peer.error}
        </div>
      )}

      <div className="grid gap-5 md:grid-cols-2">
        {/* ---- Your room ---- */}
        <div className="rounded-lg bg-slate-950/60 p-4">
          <div className="text-[11px] uppercase tracking-wide text-slate-500">
            {role === "guest" ? "You joined room" : "Your room code"}
          </div>
          <div data-testid="room-code" className="my-2 font-mono text-5xl font-bold tracking-[0.3em] text-cyan-300">
            {roomCode ?? "····"}
          </div>
          {status === "signaling" && roomCode && (
            <div className="flex items-start gap-4">
              <div className="rounded-md bg-white p-2">
                <QRCodeSVG value={shareUrl} size={112} />
              </div>
              <div className="min-w-0 text-xs text-slate-400">
                <p>Scan with your phone, or type the code on the other device.</p>
                <p data-testid="share-url" className="mt-2 break-all font-mono text-[11px] text-slate-500">{shareUrl}</p>
                {lanIps.length > 1 && isLocalhost(loc.hostname) && (
                  <select
                    value={ipIndex}
                    onChange={(e) => setIpIndex(Number(e.target.value))}
                    className="mt-2 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300"
                  >
                    {lanIps.map((ip, i) => (<option key={ip} value={i}>{ip}</option>))}
                  </select>
                )}
                {isLocalhost(loc.hostname) && !lanIp && (
                  <p className="mt-2 text-amber-400">No LAN IP found. Open this page via your laptop's IP address so a phone can reach it.</p>
                )}
              </div>
            </div>
          )}
          {status === "connected" && (
            <p className="text-xs text-slate-400">
              Connected as <b className="text-slate-200">{role}</b>
              {peer.linkInfo && <> · link: <span data-testid="link-info" className="font-mono text-slate-300">{peer.linkInfo}</span></>}
            </p>
          )}
        </div>

        {/* ---- Join a peer ---- */}
        <div className="rounded-lg bg-slate-950/60 p-4">
          <div className="text-[11px] uppercase tracking-wide text-slate-500">Join a peer</div>
          <div className="mt-2 flex gap-2">
            <input
              data-testid="join-input"
              value={joinInput}
              onChange={(e) => setJoinInput(e.target.value.replace(/\D/g, "").slice(0, 4))}
              onKeyDown={(e) => { if (e.key === "Enter" && canJoin) peer.join(joinInput); }}
              inputMode="numeric"
              placeholder="1234"
              maxLength={4}
              className="w-32 rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-center font-mono text-2xl tracking-[0.3em] text-slate-100 outline-none focus:border-cyan-500"
            />
            <button
              data-testid="join-button"
              disabled={!canJoin}
              onClick={() => peer.join(joinInput)}
              className="rounded-md bg-cyan-600 px-4 text-sm font-medium text-white hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Join
            </button>
          </div>
          <p className="mt-2 text-xs text-slate-500">Enter the 4-digit code shown on the other device.</p>
          <button
            data-testid="new-session"
            onClick={peer.restart}
            className="mt-3 rounded-md border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            {status === "connected" ? "Disconnect & start new session" : "New room code"}
          </button>
        </div>
      </div>

      <details className="mt-4 text-xs text-slate-500">
        <summary className="cursor-pointer select-none">Connection log</summary>
        <pre data-testid="log" className="mt-2 max-h-36 overflow-auto rounded bg-slate-950/70 p-2 font-mono text-[11px] leading-relaxed text-slate-400">
          {peer.log.join("\n") || "—"}
        </pre>
      </details>
    </section>
  );
}
