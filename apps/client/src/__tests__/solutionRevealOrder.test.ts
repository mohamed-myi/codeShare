import { describe, expect, it, vi } from "vitest";
import { problemLoadedAt, setupOrderedRoom, syncAt } from "./utils/roomOrderFixtures.ts";

// d02-solution-reveal-state: ordering edge cases of the shown solution (AC-M4a, AC-M4c, R-1).

vi.mock("../lib/testControls.ts", () => ({ getJoinAckDelayMs: () => 0 }));

const SOLUTION = "return sorted(nums)";

function revealedAt(stateVersion: number, problemId = "p1") {
  return { solution: SOLUTION, problemId, stateVersion };
}

describe("shown solution ordering", () => {
  it("treats room state from an older server, without the field, as not shown", () => {
    const room = setupOrderedRoom();
    room.handlers.onRoomSync(syncAt(1));

    expect(room.state().isSolutionShown).toBe(false);
  });

  it("keeps the shown flag when an older room state arrives after the reveal", () => {
    const room = setupOrderedRoom();
    room.handlers.onRoomSync(syncAt(1, { isSolutionShown: false }));
    room.handlers.onSolutionRevealed(revealedAt(3));
    room.handlers.onRoomSync(syncAt(2, { isSolutionShown: false }));

    expect(room.state().isSolutionShown).toBe(true);
    expect(room.state().solution).toBe(SOLUTION);
  });

  it("shows the text of a reveal older than a room state that already says shown", () => {
    const room = setupOrderedRoom();
    room.handlers.onRoomSync(syncAt(4, { isSolutionShown: true }));
    room.handlers.onSolutionRevealed(revealedAt(3));

    expect(room.state().isSolutionShown).toBe(true);
    expect(room.state().solution).toBe(SOLUTION);
  });

  it("ignores earlier solution text when a newer sync hides it on the same problem", () => {
    const room = setupOrderedRoom();
    room.handlers.onRoomSync(syncAt(1));
    room.handlers.onRoomSync(syncAt(4, { isSolutionShown: false }));
    room.handlers.onSolutionRevealed(revealedAt(3));
    expect(room.state().solution).toBeNull();
  });

  it("removes existing text when the same problem was picked again during a disconnect", () => {
    const room = setupOrderedRoom();
    room.handlers.onRoomSync(syncAt(1));
    room.handlers.onSolutionRevealed(revealedAt(2));
    expect(room.state().solution).toBe(SOLUTION);
    room.handlers.onRoomSync(syncAt(5, { isSolutionShown: false }));
    expect(room.state().solution).toBeNull();
  });

  it("drops a reveal for a problem a switch replaced", () => {
    const room = setupOrderedRoom();
    room.handlers.onRoomSync(syncAt(1, { problemId: "p1" }));
    room.handlers.onRoomSync(syncAt(3, { problemId: "p2", isSolutionShown: false }));
    room.handlers.onSolutionRevealed(revealedAt(2, "p1"));

    expect(room.state().solution).toBeNull();
    expect(room.state().isSolutionShown).toBe(false);
  });

  it("ignores a solution in a load for a problem that isn't shown", () => {
    const room = setupOrderedRoom();
    room.handlers.onRoomSync(syncAt(3, { isSolutionShown: false }));
    room.handlers.onProblemLoaded({ ...problemLoadedAt(3, "p1"), solution: SOLUTION });

    expect(room.state().solution).toBeNull();
  });

  it("clears the shown flag and text on a real pick of another problem", () => {
    const room = setupOrderedRoom();
    room.handlers.onRoomSync(syncAt(3, { isSolutionShown: true }));
    room.handlers.onProblemLoaded({ ...problemLoadedAt(3, "p1"), solution: SOLUTION });
    expect(room.state().solution).toBe(SOLUTION);

    room.handlers.onProblemLoaded(problemLoadedAt(4, "p2"));

    expect(room.state().solution).toBeNull();
    expect(room.state().isSolutionShown).toBe(false);
  });
});
