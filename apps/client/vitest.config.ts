import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    unstubGlobals: true,
    unstubEnvs: true,
    environment: "jsdom",
    setupFiles: ["./src/__tests__/setup.ts"],
    css: false,
  },
});
