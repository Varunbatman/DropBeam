/** STUN servers help two devices on DIFFERENT networks find each other. On one LAN they are not needed. */
export const ICE_SERVERS: RTCIceServer[] = [{ urls: "stun:stun.l.google.com:19302" }];

/**
 * Where the signaling WebSocket lives.
 * By default the page talks to its own origin at /ws, and the Vite dev server proxies that to the
 * Node signaling server on :8080. That keeps phones working with a single address (http://<laptop-ip>:5173).
 * Override with VITE_SIGNALING_URL=ws://host:8080 if you host the pieces separately.
 */
export function signalingUrl(): string {
  const override = import.meta.env?.VITE_SIGNALING_URL as string | undefined;
  if (override) return override;
  const proto = window.location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${window.location.host}/ws`;
}
