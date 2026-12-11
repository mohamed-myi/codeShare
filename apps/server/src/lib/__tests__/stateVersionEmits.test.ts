import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { SocketEvents } from "@codeshare/shared";
import { describe, expect, it } from "vitest";
import { VERSIONED_EVENTS } from "../stateVersion.js";

const SRC = fileURLToPath(new URL("../..", import.meta.url));
const HELPER = join("lib", "stateVersion.ts");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

const constantNames = VERSIONED_EVENTS.map(
  (event) => Object.entries(SocketEvents).find(([, value]) => value === event)?.[0] ?? event,
);

/** Uses of a versioned event that aren't the event argument of `emitVersioned`. */
function looseUses(source: string): number {
  const names = constantNames.join("|");
  const values = VERSIONED_EVENTS.join("|");
  const all = source.match(new RegExp(`SocketEvents\\.(${names})\\b|["'\`](${values})["'\`]`, "g"));
  const sent = source.match(
    new RegExp(`emitVersioned\\(([^;]*?),\\s*SocketEvents\\.(${names})\\b`, "g"),
  );
  return (all?.length ?? 0) - (sent?.length ?? 0);
}

describe("versioned events", () => {
  it("names every versioned event by its SocketEvents constant", () => {
    expect(constantNames).not.toContain(undefined);
    expect(constantNames).toContain("USER_LEFT");
  });

  it("are sent only through emitVersioned, so none goes out without a version", () => {
    const offenders = sourceFiles(SRC)
      .map((file) => relative(SRC, file))
      .filter((file) => file !== HELPER)
      .filter((file) => looseUses(readFileSync(join(SRC, file), "utf8")) > 0);

    expect(offenders).toEqual([]);
  });

  it("catches a plain emit and a string event name", () => {
    expect(looseUses("io.to(code).emit(SocketEvents.USER_LEFT, { userId });")).toBe(1);
    expect(looseUses('socket.emit("hint:denied", {});')).toBe(1);
    expect(
      looseUses("emitVersioned(io.to(code), SocketEvents.USER_LEFT, { userId, stateVersion });"),
    ).toBe(0);
  });
});
