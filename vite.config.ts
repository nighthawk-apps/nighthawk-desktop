import { defineConfig } from "vite";

const host = process.env.TAURI_DEV_HOST;

// Tauri loads the production frontend over a custom asset protocol.
// Absolute `/assets/...` URLs break there and yield a blank white window.
export default defineConfig(async () => ({
  clearScreen: false,
  base: "./",
  build: {
    // The macOS webview is the installed Safari. Vite 8 would raise the minimum from
    // Safari 16.0 to 16.4, so keep the targets Vite 7 used.
    target: ["chrome107", "edge107", "firefox104", "safari16"],
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? { protocol: "ws", host, port: 1421 }
      : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
}));
