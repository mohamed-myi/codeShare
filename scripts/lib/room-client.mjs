// @ts-check
import { createRequire } from "node:module";
import { SocketEvents } from "../../packages/shared/dist/index.js";
import { pause, waitUntil } from "./wait.mjs";
import { openYjsEditor } from "./yjs-editor.mjs";

const requireClient = createRequire(new URL("../../load-tests/package.json", import.meta.url));
const { io } = requireClient("socket.io-client");

/**
 * @typedef {import("../../packages/shared/dist/index.js").RoomState} RoomState
 * @typedef {import("../../packages/shared/dist/index.js").UserJoinedPayload} UserJoinedPayload
 * @typedef {import("./yjs-editor.mjs").YjsEditor} YjsEditor
 * Payloads are `any`: each event has its own shape, and each reader checks the fields it uses.
 * @typedef {{name: string, payload: any, atMs: number}} RecordedEvent
 * @typedef {{since?: number, accept?: (payload: any) => boolean}} EventFilter
 * @typedef {EventFilter & {timeoutMs?: number, failOn?: string[]}} WaitOptions
 */

const JOIN_TIMEOUT_MS = 10_000;

/** One user: a Socket.io connection, an optional editor, and every event it received. */
export class RoomClient {
  /** @param {{name: string, roomCode: string, origin: string, signal: AbortSignal}} options */
  constructor({ name, roomCode, origin, signal }) {
    this.name = name;
    this.roomCode = roomCode;
    this.origin = origin;
    this.signal = signal;
    /** @type {RecordedEvent[]} */
    this.events = [];
    // `any`: socket.io-client loads through createRequire, so it has no types here.
    /** @type {any} */
    this.socket = null;
    /** @type {YjsEditor | null} */
    this.editor = null;
    this.serverUrl = "";
    this.userId = "";
    this.reconnectToken = "";
    this.yjsToken = "";
    /** @type {RoomState | null} */
    this.sync = null;
  }

  /** Index of the next event, for waits that must only see later events. */
  mark() {
    return this.events.length;
  }

  /**
   * @param {string} name
   * @param {EventFilter} [filter]
   */
  find(name, { since = 0, accept } = {}) {
    return this.events
      .slice(since)
      .find((event) => event.name === name && (!accept || accept(event.payload)));
  }

  /**
   * @param {string} name
   * @param {EventFilter} [filter]
   */
  count(name, { since = 0, accept } = {}) {
    return this.events
      .slice(since)
      .filter((event) => event.name === name && (!accept || accept(event.payload))).length;
  }

  /**
   * Resolves the payload of the first matching event since the mark.
   * An event named in `failOn` ends the wait with its payload in the error.
   * @param {string} name
   * @param {WaitOptions} [options]
   */
  async waitFor(name, { timeoutMs = 10_000, failOn = [], ...filter } = {}) {
    const event = await waitUntil(
      () => {
        for (const failure of failOn) {
          const found = this.find(failure, { since: filter.since });
          if (found) {
            throw new Error(`${this.name} got ${failure}: ${JSON.stringify(found.payload)}`);
          }
        }
        return this.find(name, filter);
      },
      { timeoutMs, what: `${this.name} to receive ${name}`, signal: this.signal },
    );
    return event.payload;
  }

  /** @param {string} serverUrl */
  async connect(serverUrl) {
    this.close();
    this.serverUrl = serverUrl;
    const socket = io(serverUrl, {
      path: "/ws/socket",
      transports: ["websocket"],
      // The runner picks the instance, as a load balancer would.
      reconnection: false,
      query: { roomCode: this.roomCode },
      extraHeaders: { origin: this.origin },
    });
    this.socket = socket;
    socket.onAny((/** @type {string} */ name, /** @type {unknown} */ payload) =>
      this.record(name, payload),
    );
    socket.on("disconnect", (/** @type {string} */ reason) => this.record("disconnect", reason));
    socket.on("connect_error", (/** @type {Error} */ error) =>
      this.record("connect_error", error.message),
    );
    const since = this.mark();
    await waitUntil(
      () => {
        const failed = this.find("connect_error", { since });
        if (failed) throw new Error(`${this.name} could not connect: ${failed.payload}`);
        return socket.connected;
      },
      { timeoutMs: JOIN_TIMEOUT_MS, what: `${this.name} to connect`, signal: this.signal },
    );
  }

  /**
   * Sends user:join once. Resolves "joined", or the rejection reason.
   * @param {{useToken?: boolean}} [options]
   */
  async join({ useToken = false } = {}) {
    const since = this.mark();
    const reconnectToken = useToken ? this.reconnectToken : undefined;
    this.socket.emit(SocketEvents.USER_JOIN, { displayName: this.name, reconnectToken });
    const outcome = await waitUntil(
      () =>
        this.find(SocketEvents.USER_JOINED, { since, accept: isOwnJoin }) ??
        this.find(SocketEvents.EVENT_REJECTED, {
          since,
          accept: (payload) => payload.event === SocketEvents.USER_JOIN,
        }) ??
        this.find(SocketEvents.ROOM_FULL, { since }) ??
        this.find("disconnect", { since }),
      { timeoutMs: JOIN_TIMEOUT_MS, what: `${this.name} to be seated`, signal: this.signal },
    );
    if (outcome.name !== SocketEvents.USER_JOINED) {
      return outcome.payload?.code ?? outcome.payload?.reason ?? outcome.name;
    }
    /** @type {UserJoinedPayload} */
    const joined = outcome.payload;
    this.userId = joined.userId;
    this.reconnectToken = joined.reconnectToken;
    this.yjsToken = joined.yjsToken;
    this.sync = await this.waitFor(SocketEvents.ROOM_SYNC, { since });
    return "joined";
  }

  /**
   * Connects and joins, retrying a refused reconnect until the deadline.
   * Returns the no. of joins and each refusal's code or reason.
   * @param {string} serverUrl
   * @param {{useToken?: boolean, timeoutMs?: number}} [options]
   */
  async enter(serverUrl, { useToken = false, timeoutMs = JOIN_TIMEOUT_MS } = {}) {
    const deadline = Date.now() + timeoutMs;
    /** @type {string[]} */
    const refusals = [];
    let attempts = 0;
    for (;;) {
      if (!this.socket?.connected) await this.connect(serverUrl);
      attempts += 1;
      const outcome = await this.join({ useToken });
      if (outcome === "joined") return { attempts, refusals };
      refusals.push(outcome);
      if (Date.now() >= deadline) {
        throw new Error(`${this.name} was not seated after ${attempts} attempts: ${outcome}`);
      }
      await pause(250, this.signal);
    }
  }

  async openEditor() {
    this.editor?.close();
    this.editor = await openYjsEditor({
      serverUrl: this.serverUrl,
      roomCode: this.roomCode,
      token: this.yjsToken,
      origin: this.origin,
      signal: this.signal,
    });
  }

  /**
   * @param {string} event
   * @param {unknown} [payload]
   */
  emit(event, payload) {
    this.socket.emit(event, payload);
  }

  /** Closes for good: no reconnect follows. */
  close() {
    this.editor?.close();
    this.editor = null;
    this.socket?.disconnect();
    this.socket = null;
  }

  /**
   * @param {string} name
   * @param {unknown} payload
   */
  record(name, payload) {
    this.events.push({ name, payload, atMs: Date.now() });
    if (name === SocketEvents.YJS_TOKEN_ROTATED) {
      this.yjsToken = /** @type {{yjsToken: string}} */ (payload).yjsToken;
    }
    if (name === SocketEvents.ROOM_SYNC) this.sync = /** @type {RoomState} */ (payload);
  }
}

/** @param {UserJoinedPayload} payload */
function isOwnJoin(payload) {
  return payload.reconnectToken !== "";
}
