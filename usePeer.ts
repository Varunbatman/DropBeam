/**
 * usePeer: everything needed to go from "page loaded" to "direct browser-to-browser data channel open".
 *
 *   1. Open a WebSocket to the signaling server and either CREATE a room (we show its 4-digit code)
 *      or JOIN a room (someone typed/scanned a code).
 *   2. The room creator ("host") makes the RTCPeerConnection + data channel + SDP offer.
 *      The joiner ("guest") answers. Both trickle ICE candidates through the signaling server.
 *   3. When the data channel opens we create a TransferSession. From then on the signaling
 *      server is no longer involved: files travel peer-to-peer, encrypted by DTLS.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ICE_SERVERS, signalingUrl } from "../config";
import { TransferEvents, TransferSession } from "../utils/webrtcTransfer";

export type ConnStatus = "connecting" | "signaling" | "ice-connecting" | "connected" | "failed" | "closed";
export type Role = "host" | "guest";

interface ServerMessage {
  type: string;
  code?: string;
  lanIps?: string[];
  message?: string;
  payload?: any;
}

interface Connection {
  ws: WebSocket;
  pc: RTCPeerConnection | null;
  dc: RTCDataChannel | null;
  pendingCandidates: RTCIceCandidateInit[];
  role: Role | null;
  creating: boolean;
  wasConnected: boolean;
  session: TransferSession | null;
}

export interface PeerApi {
  status: ConnStatus;
  role: Role | null;
  roomCode: string | null;
  lanIps: string[];
  session: TransferSession | null;
  error: string | null;
  linkInfo: string | null;
  log: string[];
  /** Join someone else's room by its 4-digit code. */
  join(code: string): void;
  /** Throw everything away and open a fresh room. */
  restart(): void;
}

/** Turn WebRTC's selected candidate pair into text like "LAN (host) ↔ LAN (host)". */
async function describeLink(pc: RTCPeerConnection): Promise<string | null> {
  try {
    const report = await pc.getStats();
    const byId = new Map<string, any>();
    report.forEach((r: any) => byId.set(r.id, r));
    let pair: any = null;
    report.forEach((r: any) => {
      if (r.type === "transport" && r.selectedCandidatePairId) pair = byId.get(r.selectedCandidatePairId);
    });
    if (!pair) {
      report.forEach((r: any) => {
        if (r.type === "candidate-pair" && r.nominated && r.state === "succeeded") pair = r;
      });
    }
    if (!pair) return null;
    const kind = (t?: string) =>
      t === "host" ? "LAN (host)" : t === "srflx" || t === "prflx" ? "STUN (public IP)" : t === "relay" ? "TURN relay" : (t ?? "?");
    return `${kind(byId.get(pair.localCandidateId)?.candidateType)} ↔ ${kind(byId.get(pair.remoteCandidateId)?.candidateType)}`;
  } catch {
    return null;
  }
}

export function usePeer(events: TransferEvents, initialRoom: string | null): PeerApi {
  const [status, setStatus] = useState<ConnStatus>("connecting");
  const [role, setRole] = useState<Role | null>(null);
  const [roomCode, setRoomCode] = useState<string | null>(null);
  const [lanIps, setLanIps] = useState<string[]>([]);
  const [session, setSession] = useState<TransferSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [linkInfo, setLinkInfo] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);

  const generation = useRef(0); // bumped on every restart so callbacks from old connections can be ignored
  const connRef = useRef<Connection | null>(null);
  const eventsRef = useRef(events);
  eventsRef.current = events;

  const addLog = useCallback((text: string) => {
    const t = new Date().toLocaleTimeString([], { hour12: false });
    setLog((l) => [...l.slice(-59), `${t}  ${text}`]);
  }, []);

  const teardown = useCallback(() => {
    generation.current++;
    const c = connRef.current;
    connRef.current = null;
    if (c) {
      const { dc, pc, ws } = c;
      const closeAll = () => {
        try { dc?.close(); } catch { /* already closed */ }
        try { pc?.close(); } catch { /* already closed */ }
        try { ws.close(); } catch { /* already closed */ }
      };
      if (dc && dc.readyState === "open") {
        // Say goodbye first so the peer notices instantly, instead of waiting ~30 s for an ICE timeout.
        try { dc.send(JSON.stringify({ type: "bye" })); } catch { /* ignore */ }
        setTimeout(closeAll, 200);
      } else {
        closeAll();
      }
    }
    setSession(null);
  }, []);

  const start = useCallback(
    (joinCode: string | null) => {
      teardown();
      const gen = generation.current;
      const alive = () => gen === generation.current;

      setStatus("connecting");
      setRole(null);
      setRoomCode(null);
      setError(null);
      setLinkInfo(null);

      const ws = new WebSocket(signalingUrl());
      const c: Connection = { ws, pc: null, dc: null, pendingCandidates: [], role: null, creating: false, wasConnected: false, session: null };
      connRef.current = c;
      const sendWs = (m: object) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
      };

      /** The peer is gone and the browser will not tell us (see TransferSession.handleConnectionLost). */
      const peerGone = (reason: string) => {
        c.session?.handleConnectionLost();
        c.session = null;
        try { c.pc?.close(); } catch { /* already closed */ }
        setSession(null);
        setStatus("closed");
        setError(reason);
      };

      const createPeerConnection = (): RTCPeerConnection => {
        const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
        c.pc = pc;
        pc.onicecandidate = (e) => {
          if (e.candidate) sendWs({ type: "ice-candidate", payload: e.candidate.toJSON() });
        };
        pc.oniceconnectionstatechange = () => {
          if (!alive()) return;
          addLog(`ICE: ${pc.iceConnectionState}`);
          if (pc.iceConnectionState === "failed") {
            if (c.wasConnected) {
              peerGone("The peer disconnected.");
            } else {
              setStatus("failed");
              setError("Could not establish a direct connection. Are both devices on the same network?");
            }
          }
        };
        return pc;
      };

      const attachChannel = (dc: RTCDataChannel, pc: RTCPeerConnection) => {
        dc.binaryType = "arraybuffer";
        dc.onopen = () => {
          if (!alive()) return;
          c.dc = dc;
          c.wasConnected = true;
          addLog("Data channel open: P2P direct connection ready");
          c.session = new TransferSession(dc, {
            onStats: (s) => eventsRef.current.onStats(s),
            onReceived: (f) => eventsRef.current.onReceived(f),
          });
          setSession(c.session);
          setStatus("connected");
          setError(null);
          void describeLink(pc).then((info) => {
            if (alive() && info) {
              setLinkInfo(info);
              addLog(`Link: ${info}`);
            }
          });
        };
        dc.addEventListener("message", (ev: MessageEvent) => {
          if (typeof ev.data !== "string") return;
          try {
            if (JSON.parse(ev.data).type === "bye") {
              addLog("Peer disconnected");
              dc.close(); // fires dc.onclose below, which updates the UI and fails any running transfer
            }
          } catch { /* not JSON: ignore */ }
        });
        dc.onclose = () => {
          if (!alive()) return;
          addLog("Data channel closed");
          setSession(null);
          setStatus("closed");
        };
      };

      const flushCandidates = async (pc: RTCPeerConnection) => {
        for (const cand of c.pendingCandidates.splice(0)) await pc.addIceCandidate(cand).catch(() => undefined);
      };

      ws.onopen = () => {
        if (!alive()) return;
        addLog("Connected to signaling server");
        sendWs(joinCode ? { type: "join", code: joinCode } : { type: "create" });
        if (!joinCode) c.creating = true;
      };

      ws.onmessage = async (ev) => {
        if (!alive()) return;
        let msg: ServerMessage;
        try {
          msg = JSON.parse(ev.data as string) as ServerMessage;
        } catch {
          return;
        }
        try {
          switch (msg.type) {
            case "hello":
              setLanIps(msg.lanIps ?? []);
              break;
            case "created":
              c.role = "host";
              setRole("host");
              setRoomCode(msg.code ?? null);
              setStatus("signaling");
              addLog(`Room ${msg.code} created, waiting for a peer`);
              break;
            case "joined":
              c.role = "guest";
              setRole("guest");
              setRoomCode(msg.code ?? null);
              setStatus("ice-connecting");
              addLog(`Joined room ${msg.code}`);
              break;
            case "peer-joined": {
              // We are the host: build the connection and send the offer.
              setStatus("ice-connecting");
              addLog("Peer joined, creating offer");
              const pc = createPeerConnection();
              attachChannel(pc.createDataChannel("dropbeam", { ordered: true }), pc);
              const offer = await pc.createOffer();
              await pc.setLocalDescription(offer);
              sendWs({ type: "offer", payload: { type: offer.type, sdp: offer.sdp } });
              break;
            }
            case "offer": {
              // We are the guest: answer the host's offer.
              const pc = createPeerConnection();
              pc.ondatachannel = (e) => attachChannel(e.channel, pc);
              await pc.setRemoteDescription(msg.payload);
              await flushCandidates(pc);
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              sendWs({ type: "answer", payload: { type: answer.type, sdp: answer.sdp } });
              addLog("Answer sent");
              break;
            }
            case "answer":
              if (c.pc) {
                await c.pc.setRemoteDescription(msg.payload);
                await flushCandidates(c.pc);
                addLog("Answer received");
              }
              break;
            case "ice-candidate":
              // Candidates can arrive before the remote description is set; queue them until it is.
              if (c.pc && c.pc.remoteDescription) await c.pc.addIceCandidate(msg.payload).catch(() => undefined);
              else c.pendingCandidates.push(msg.payload);
              break;
            case "peer-left":
              addLog("Peer left the room");
              if (c.wasConnected) peerGone("The peer left."); // their tab closed: the P2P link is dead too
              else start(null); // not connected yet: open a fresh room
              break;
            case "error":
              setError(msg.message ?? "Signaling error");
              addLog(`Server: ${msg.message}`);
              if (!c.role && !c.creating) {
                // A failed join still leaves the user with a usable room of their own.
                c.creating = true;
                sendWs({ type: "create" });
              }
              break;
          }
        } catch (err) {
          addLog(`Handshake error: ${err instanceof Error ? err.message : String(err)}`);
          setError("Connection setup failed. Try again.");
        }
      };

      ws.onerror = () => {
        if (!alive()) return;
        setError("Cannot reach the signaling server. Is it running? (cd server && npm run dev)");
      };
      ws.onclose = () => {
        if (!alive()) return;
        addLog("Signaling connection closed");
        // Once the P2P channel is up we no longer need signaling, so stay "connected".
        setStatus((s) => (s === "connected" ? s : "closed"));
      };
    },
    [teardown, addLog]
  );

  useEffect(() => {
    start(initialRoom);
    return teardown;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const join = useCallback((code: string) => start(code), [start]);
  const restart = useCallback(() => start(null), [start]);

  return { status, role, roomCode, lanIps, session, error, linkInfo, log, join, restart };
}
