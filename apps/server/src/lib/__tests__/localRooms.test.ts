import { describe, expect, it } from "vitest";
import { LocalRooms } from "../localRooms.js";

function localRooms(sockets: string[], editors: string[] = []) {
  return new LocalRooms({
    socketRooms: () => new Map(sockets.map((name) => [name, new Set<string>()])),
    editorRooms: () => editors,
  });
}

describe("LocalRooms", () => {
  it("holds the rooms its sockets joined and skips each socket's own room", () => {
    const rooms = localRooms(["abc-def", "Kx9_socket-id-1234567", "ghi-jkm"]);

    expect(rooms.held().sort()).toEqual(["abc-def", "ghi-jkm"]);
  });

  it("holds a room with only an editor connection", () => {
    expect(localRooms([], ["abc-def"]).held()).toEqual(["abc-def"]);
  });

  it("ignores editor rooms that aren't room codes", () => {
    expect(localRooms([], ["default"]).held()).toEqual([]);
  });

  it("lists a room once when both a socket and an editor hold it", () => {
    expect(localRooms(["abc-def"], ["abc-def"]).held()).toEqual(["abc-def"]);
  });
});
