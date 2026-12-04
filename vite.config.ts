import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// host: true  -> listen on all network interfaces so a phone on the same Wi-Fi can open the page.
// proxy /ws   -> forwards the browser's WebSocket to the Node signaling server on :8080, so the phone
//                only needs ONE address (http://<laptop-ip>:5173).
export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
    proxy: {
      "/ws": { target: "ws://localhost:8080", ws: true },
    },
  },
});
