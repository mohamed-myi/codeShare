import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, loadEnv } from "vite";

function normalizeProxyTarget(value: string | undefined): string {
  const trimmed = value?.trim();
  return (trimmed && trimmed.length > 0 ? trimmed : "http://127.0.0.1:3001").replace(/\/$/, "");
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const realtimeTarget = normalizeProxyTarget(env.VITE_REALTIME_URL);

  return {
    plugins: [react(), tailwindcss()],
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                // No maxSize: size-based splitting breaks monaco's circular
                // module graph (TDZ "not a constructor" in static initializers).
                name: "monaco",
                test: /node_modules[\\/]monaco-editor[\\/]/,
                priority: 20,
              },
              {
                name: "collaboration",
                test: /node_modules[\\/](socket\.io-client|y-websocket|yjs)[\\/]/,
                priority: 15,
              },
            ],
          },
        },
      },
    },
    server: {
      port: 5173,
      proxy: {
        "/api": {
          target: realtimeTarget,
          changeOrigin: true,
        },
        "/ws/yjs": {
          target: realtimeTarget,
          ws: true,
        },
        "/ws/socket": {
          target: realtimeTarget,
          ws: true,
        },
      },
    },
  };
});
