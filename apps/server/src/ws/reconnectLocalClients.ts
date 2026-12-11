import type { Logger } from "pino";
import type { Server } from "socket.io";
import type { WebSocketServer } from "ws";

// Service Restart: the editor's provider reconnects on its own.
const EDITOR_RECONNECT_CODE = 1012;

export interface LocalClients {
  io: Server;
  /** The Yjs editor server. */
  wss: WebSocketServer;
  logger: Logger;
}

/**
 * After a heartbeat lapse, peers may have released this instance's users. Closing only
 * the transports makes each client reconnect and take its seat back with its token.
 */
export function reconnectLocalClients(clients: LocalClients, gapMs: number): void {
  const sockets = [...clients.io.of("/").sockets.values()];
  for (const socket of sockets) socket.conn.close();
  const editors = [...clients.wss.clients];
  for (const editor of editors) editor.close(EDITOR_RECONNECT_CODE);
  clients.logger.warn(
    {
      event: "instance_heartbeat_lapsed",
      gap_ms: gapMs,
      closed_sockets: sockets.length,
      closed_editors: editors.length,
    },
    "Heartbeat lapsed; closing local connections so clients take their seats back",
  );
}
