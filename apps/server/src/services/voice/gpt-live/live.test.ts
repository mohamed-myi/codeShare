import { once } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { attach, config } from "./live.js";

afterEach(() => vi.restoreAllMocks());
function setup() {
  const abort = new AbortController();
  const fault = vi.fn(() => abort.abort());
  const post = vi.fn(async () =>
    Response.json(
      { session: { id: "live_opaque" }, transport: { type: "webrtc", sdp: "v=0" } },
      { status: 201 },
    ),
  );
  const options = { sdp: "v=0", signal: abort.signal, event: vi.fn(), fault };
  const boundary = {
    post,
    read: async () => "fixture",
    connect: vi.fn((_url: string) => {
      throw Error("Unexpected connection");
    }),
  };
  return { abort, options, boundary };
}
it("brokers the exact model, binds the opaque ID and fails on sideband loss", async () => {
  const { options, boundary, abort } = setup();
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error();
    const connect = vi.fn((_url: string) => new WebSocket(`ws://127.0.0.1:${address.port}`));
    const accepted = once(server, "connection");
    const peer = await attach(options, { ...boundary, connect });
    const [remote] = await accepted;
    expect(config).toMatchObject({
      model: "gpt-live-1.1",
      store: false,
      delegation: { type: "client" },
    });
    expect(peer.sdp).toBe("v=0");
    expect(connect.mock.calls[0][0]).toBe(
      "wss://api.openai.com/v1/live/sessions/live_opaque/attach",
    );
    remote.send(JSON.stringify({ type: "session.started" }));
    await vi.waitFor(() => expect(options.event).toHaveBeenCalledOnce());
    remote.close();
    await vi.waitFor(() => expect(options.fault).toHaveBeenCalledOnce());
  } finally {
    abort.abort();
    server.close();
  }
});
it("denial and malformed broker replies never attach", async () => {
  for (const response of [
    new Response(null, { status: 403 }),
    Response.json(
      { session: { id: "../another" }, transport: { type: "webrtc", sdp: "v=0" } },
      { status: 201 },
    ),
  ]) {
    const { options, boundary } = setup();
    boundary.post.mockResolvedValue(response);
    await expect(attach(options, boundary)).rejects.toThrow();
    expect(boundary.connect).not.toHaveBeenCalled();
  }
});
it("abort during open prevents late attachment", async () => {
  const { options, boundary, abort } = setup();
  const opening = attach(options, boundary);
  abort.abort();
  await expect(opening).rejects.toThrow();
  expect(boundary.connect).not.toHaveBeenCalled();
});
