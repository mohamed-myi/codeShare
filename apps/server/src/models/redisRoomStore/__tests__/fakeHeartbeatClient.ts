import { EventEmitter } from "node:events";

export type Reply = (command: string[]) => Promise<unknown>;
export type FakeClient = ReturnType<typeof fakeClient>;

/** A command client that also emits "ready", like node-redis. */
export function fakeClient(initialReply: Reply) {
  const commands: string[][] = [];
  let reply = initialReply;
  return Object.assign(new EventEmitter(), {
    commands,
    setReply(next: Reply) {
      reply = next;
    },
    sendCommand: (command: string[]) => {
      commands.push(command);
      return reply(command);
    },
  });
}

export const healthy: Reply = async (command) => (command[0] === "SET" ? "OK" : 0);
export const failing: Reply = async () => {
  throw new Error("connection reset");
};
