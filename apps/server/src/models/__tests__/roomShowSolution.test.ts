import { describe, expect, it } from "vitest";
import { Room } from "../Room.js";

// d02-solution-reveal-state: the outcomes of Room.showSolution, which the reveal commits.

const FIRST_ID = "11111111-1111-4111-8111-111111111111";
const SECOND_ID = "22222222-2222-4222-8222-222222222222";

function pickedRoom(): Room {
  const room = new Room("abc-xyz", "interview");
  room.switchProblem(FIRST_ID, 0);
  return room;
}

describe("Room.showSolution", () => {
  it("records the first reveal for the current problem", () => {
    const room = pickedRoom();

    expect(room.showSolution(FIRST_ID)).toBe("shown");
    expect(room.solutionShownProblemId).toBe(FIRST_ID);
    expect(room.isSolutionShown()).toBe(true);
  });

  it("says already for a repeat and changes nothing", () => {
    const room = pickedRoom();
    room.showSolution(FIRST_ID);

    expect(room.showSolution(FIRST_ID)).toBe("already");
    expect(room.solutionShownProblemId).toBe(FIRST_ID);
  });

  it("says changed for a problem that is no longer current and records nothing", () => {
    const room = pickedRoom();

    expect(room.showSolution(SECOND_ID)).toBe("changed");
    expect(room.solutionShownProblemId).toBeNull();
    expect(room.isSolutionShown()).toBe(false);
  });

  it("says changed when no problem is picked", () => {
    const room = new Room("abc-xyz", "interview");

    expect(room.showSolution(FIRST_ID)).toBe("changed");
    expect(room.solutionShownProblemId).toBeNull();
  });
});
