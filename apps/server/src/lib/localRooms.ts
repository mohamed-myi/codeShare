import { roomCodeSchema } from "@codeshare/shared";

export interface LocalRoomSources {
  /** The Socket.io adapter's local rooms: room name to socket ids. */
  socketRooms: () => ReadonlyMap<string, ReadonlySet<string>>;
  /** Rooms with a Yjs editor connected to this instance. */
  editorRooms: () => Iterable<string>;
}

/** Rooms this instance holds connections for: Socket.io sockets or Yjs editor connections. */
export class LocalRooms {
  private readonly sources: LocalRoomSources;

  constructor(sources: LocalRoomSources) {
    this.sources = sources;
  }

  held(): string[] {
    const codes = new Set<string>();
    // Each socket also sits in a room named by its id, which isn't a room code.
    for (const name of [...this.sources.socketRooms().keys(), ...this.sources.editorRooms()]) {
      const code = roomCodeOf(name);
      if (code) codes.add(code);
    }
    return [...codes];
  }
}

function roomCodeOf(name: string): string | undefined {
  const parsed = roomCodeSchema.safeParse(name);
  return parsed.success ? parsed.data : undefined;
}
