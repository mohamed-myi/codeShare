import { describe, expect, it } from "vitest";
import { FixedWindowTable } from "../fixedWindowTable.js";

const BUCKET = "http:POST:/api/rooms";

function consume(table: FixedWindowTable, key: string, now: number) {
  return table.consume({ bucket: BUCKET, key, limit: 1, windowMs: 1_000 }, now);
}

describe("FixedWindowTable scans of a full bucket", () => {
  it("doesn't rescan a full bucket of live windows for repeated overflow requests", () => {
    const table = new FixedWindowTable({ maxWindowsPerBucket: 2 });
    consume(table, "198.51.100.1", 1_000);
    consume(table, "198.51.100.2", 1_000);

    for (let index = 0; index < 10; index += 1) {
      consume(table, `203.0.113.${index}`, 1_100 + index * 10);
    }

    expect(table.scanCount()).toBe(0);
    expect(table.size()).toBe(2);
  });

  it("frees capacity once the earliest window expires, then skips scans until the next expiry", () => {
    const table = new FixedWindowTable({ maxWindowsPerBucket: 2 });
    consume(table, "198.51.100.1", 1_000);
    consume(table, "198.51.100.2", 1_500);

    const ownWindow = consume(table, "198.51.100.3", 2_100);
    const repeat = consume(table, "198.51.100.3", 2_150);
    const overflow = consume(table, "198.51.100.4", 2_200);

    expect(ownWindow.allowed).toBe(true);
    expect(repeat.allowed).toBe(false);
    expect(overflow.allowed).toBe(true);
    expect(table.size()).toBe(2);
    expect(table.scanCount()).toBe(1);
  });
});
