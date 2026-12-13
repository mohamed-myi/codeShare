import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll } from "vitest";
import { server } from "./mocks/server.js";

// RTL auto-cleanup after each test. sessionStorage is cleared too, so state kept per room
// code for the tab's session (the Problems page filters) doesn't leak into the next test.
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

// ResizeObserver polyfill (jsdom lacks it)
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// MSW lifecycle
beforeAll(() => {
  server.listen({ onUnhandledRequest: "error" });
});

afterEach(() => {
  server.resetHandlers();
});

afterAll(() => {
  server.close();
});
