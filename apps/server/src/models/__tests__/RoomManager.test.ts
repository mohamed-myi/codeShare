import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Room } from "../Room.js";
import { roomManager } from "../RoomManager.js";

describe("RoomManager", () => {
  const createdRoomCodes: string[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    for (const code of createdRoomCodes) {
      roomManager.destroyRoom(code);
    }
    createdRoomCodes.length = 0;
    roomManager.resetDefaults();
    vi.useRealTimers();
  });

  function trackRoom(code: string): void {
    createdRoomCodes.push(code);
  }

  describe("createRoom", () => {
    it("returns a Room with a valid room code in abc-xyz format", () => {
      const room = roomManager.createRoom("collaboration");
      trackRoom(room.roomCode);
      expect(room.roomCode).toMatch(/^[a-z2-7]{3}-[a-z2-7]{3}$/);
      expect(room.mode).toBe("collaboration");
    });

    it("makes the room retrievable by getRoom", () => {
      const room = roomManager.createRoom("interview");
      trackRoom(room.roomCode);
      expect(roomManager.getRoom(room.roomCode)).toBe(room);
    });

    it("generates unique codes for consecutive rooms", () => {
      const room1 = roomManager.createRoom("collaboration");
      const room2 = roomManager.createRoom("collaboration");
      trackRoom(room1.roomCode);
      trackRoom(room2.roomCode);
      expect(room1.roomCode).not.toBe(room2.roomCode);
    });

    it("increments room count", () => {
      const before = roomManager.getRoomCount();
      const room = roomManager.createRoom("collaboration");
      trackRoom(room.roomCode);
      expect(roomManager.getRoomCount()).toBe(before + 1);
    });

    it("applies configured defaults to newly created rooms", () => {
      roomManager.configureDefaults({
        submissionLimit: 4,
        importLimit: 2,
        customTestCaseLimit: 3,
        gracePeriodMs: 1_500,
      });

      const room = roomManager.createRoom("collaboration");
      trackRoom(room.roomCode);

      expect(room.submissionLimit).toBe(4);
      expect(room.importLimit).toBe(2);
      expect(room.customTestCaseLimit).toBe(3);
      expect(room.gracePeriodMs).toBe(1_500);
    });
  });

  describe("getRoom", () => {
    it("returns undefined for nonexistent room code", () => {
      expect(roomManager.getRoom("zzzz-zzzz")).toBeUndefined();
    });

    it("normalizes room code (case insensitive, trims whitespace)", () => {
      const room = roomManager.createRoom("collaboration");
      trackRoom(room.roomCode);
      expect(roomManager.getRoom(room.roomCode.toUpperCase())).toBe(room);
      expect(roomManager.getRoom(`  ${room.roomCode}  `)).toBe(room);
    });
  });

  describe("destroyRoom", () => {
    it("removes room from storage", () => {
      const room = roomManager.createRoom("collaboration");
      roomManager.destroyRoom(room.roomCode);
      expect(roomManager.getRoom(room.roomCode)).toBeUndefined();
    });

    it("clears active grace period timers on the destroyed room", () => {
      const room = roomManager.createRoom("collaboration");
      const user = room.addUser("Alice", "peer", "s1");
      const onExpire = vi.fn();
      room.startGracePeriod(user.id, onExpire);

      roomManager.destroyRoom(room.roomCode);
      vi.advanceTimersByTime(5 * 60 * 1000);
      expect(onExpire).not.toHaveBeenCalled();
    });

    it("is a no-op for nonexistent room code", () => {
      expect(() => roomManager.destroyRoom("zzzz-zzzz")).not.toThrow();
    });

    it("decrements room count", () => {
      const room = roomManager.createRoom("collaboration");
      const countBefore = roomManager.getRoomCount();
      roomManager.destroyRoom(room.roomCode);
      expect(roomManager.getRoomCount()).toBe(countBefore - 1);
    });
  });

  describe("replaceRoom", () => {
    it("stores the new object under the same code", () => {
      const room = roomManager.createRoom("collaboration");
      trackRoom(room.roomCode);
      const copy = Room.fromJSON(room.toJSON());
      const countBefore = roomManager.getRoomCount();

      roomManager.replaceRoom(copy);

      expect(roomManager.getRoom(room.roomCode)).toBe(copy);
      expect(roomManager.getRoomCount()).toBe(countBefore);
    });

    it("does not add a room that isn't stored", () => {
      const room = roomManager.createRoom("collaboration");
      roomManager.destroyRoom(room.roomCode);

      roomManager.replaceRoom(room);

      expect(roomManager.getRoom(room.roomCode)).toBeUndefined();
    });
  });

  describe("onDestroy", () => {
    it("fires listener with room code when room is destroyed", () => {
      const listener = vi.fn();
      const unsubscribe = roomManager.onDestroy(listener);
      const room = roomManager.createRoom("collaboration");
      roomManager.destroyRoom(room.roomCode);
      expect(listener).toHaveBeenCalledWith(room.roomCode);
      unsubscribe();
    });

    it("unsubscribe prevents future callbacks", () => {
      const listener = vi.fn();
      const unsubscribe = roomManager.onDestroy(listener);
      unsubscribe();
      const room = roomManager.createRoom("collaboration");
      trackRoom(room.roomCode);
      roomManager.destroyRoom(room.roomCode);
      createdRoomCodes.pop();
      expect(listener).not.toHaveBeenCalled();
    });

    it("supports multiple concurrent listeners", () => {
      const listener1 = vi.fn();
      const listener2 = vi.fn();
      const unsub1 = roomManager.onDestroy(listener1);
      const unsub2 = roomManager.onDestroy(listener2);
      const room = roomManager.createRoom("collaboration");
      roomManager.destroyRoom(room.roomCode);
      expect(listener1).toHaveBeenCalledOnce();
      expect(listener2).toHaveBeenCalledOnce();
      unsub1();
      unsub2();
    });
  });

  describe("destroyIdleRooms", () => {
    it("destroys rooms with no connected users after the idle ttl", () => {
      vi.setSystemTime(new Date("2099-01-01T00:00:00Z"));
      const listener = vi.fn();
      const unsubscribe = roomManager.onDestroy(listener);
      const room = roomManager.createRoom("collaboration");
      trackRoom(room.roomCode);
      room.lastActivityAt = new Date("2098-12-31T23:50:00Z");

      const destroyed = roomManager.destroyIdleRooms(5 * 60 * 1000, Date.now());

      expect(destroyed).toBe(1);
      expect(roomManager.getRoom(room.roomCode)).toBeUndefined();
      expect(listener).toHaveBeenCalledWith(room.roomCode);
      unsubscribe();
    });

    it("keeps active rooms and recently active empty rooms", () => {
      vi.setSystemTime(new Date("2099-01-01T00:00:00Z"));
      const activeRoom = roomManager.createRoom("collaboration");
      const recentRoom = roomManager.createRoom("collaboration");
      trackRoom(activeRoom.roomCode);
      trackRoom(recentRoom.roomCode);
      activeRoom.lastActivityAt = new Date("2098-12-31T23:00:00Z");
      activeRoom.addUser("Alice", "peer", "socket-1");
      recentRoom.lastActivityAt = new Date("2098-12-31T23:59:00Z");

      const destroyed = roomManager.destroyIdleRooms(5 * 60 * 1000, Date.now());

      expect(destroyed).toBe(0);
      expect(roomManager.getRoom(activeRoom.roomCode)).toBe(activeRoom);
      expect(roomManager.getRoom(recentRoom.roomCode)).toBe(recentRoom);
    });
  });
});
