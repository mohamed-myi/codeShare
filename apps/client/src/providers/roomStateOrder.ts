import type {
  CustomTestCase,
  ProblemLoadedPayload,
  RoomState,
  TestCaseAddedPayload,
} from "@codeshare/shared";
import { roomStateOrderSchema, stateVersionSchema } from "@codeshare/shared";
import { SYNC_FIELDS, type SyncField } from "../reducers/roomSyncFields.ts";

/** Fields a problem switch resets or the server derives from the problem, in sync field order. */
export const LOAD_FIELDS: readonly SyncField[] = [
  "problemId",
  "hintsUsed",
  "hintLimit",
  "hintTexts",
  "pendingHintRequest",
  "hintRequestExpiresInMs",
  "hintStreamActive",
  "customTestCases",
  "executionInProgress",
  "executionStaleInMs",
  "executionStartedBy",
  "isSolutionShown",
  "isInterviewerSessionEnded",
];

/** What of a full state or problem load to apply. */
export interface ApplyPlan {
  /** Fields a newer event already set, so they keep their value. */
  skipped: SyncField[];
  /** The test case list to show: the event's own plus newer additions already shown. */
  customTestCases: CustomTestCase[];
}

interface ChangeOptions {
  /** The state at the event's own version already holds its change, such as a count. */
  isSameVersionStale?: boolean;
}

/** The store version each field was last set from, for 1 room incarnation. */
export interface RoomStateOrder {
  acceptSync: (sync: RoomState) => ApplyPlan;
  acceptLoad: (payload: ProblemLoadedPayload) => ApplyPlan;
  /** Records an event that sets `fields`. Returns true when one holds a newer version. */
  recordChange: (
    payload: unknown,
    fields: readonly SyncField[],
    options?: ChangeOptions,
  ) => boolean;
  /** Checks an event without recording it. */
  isStale: (payload: unknown, fields: readonly SyncField[]) => boolean;
  /** Records the AI's on or off value from an applied versioned event. */
  recordAiEnabled: (payload: unknown, enabled: boolean) => void;
  /** Returns true when the AI was turned on or off after the event's version (AC-M5d). */
  isBeforeAiToggle: (payload: unknown) => boolean;
  /** Returns true when the problem shown changed after the event's version. */
  isBeforeProblemChange: (payload: unknown) => boolean;
  /** Returns true when a full list that already holds the case was applied. */
  recordTestCaseAdded: (payload: TestCaseAddedPayload) => boolean;
  /** The problem shown now. Null when no versioned state or load was applied yet. */
  shownProblemId: () => string | null;
}

interface Incarnation {
  roomCode: string;
  createdAt: string;
}

interface AddedCase {
  version: number;
  testCase: CustomTestCase;
}

/** A payload's valid version. Undefined means the event applies unordered. */
export function stateVersionOf(payload: unknown): number | undefined {
  if (typeof payload !== "object" || payload === null || !("stateVersion" in payload)) {
    return undefined;
  }
  return stateVersionSchema.safeParse(payload.stateVersion).data;
}

export function createRoomStateOrder(): RoomStateOrder {
  let incarnation: Incarnation | null = null;
  let setAt: Partial<Record<SyncField, number>> = {};
  // Additions newer than the last full list, so an older list doesn't drop them.
  let added: AddedCase[] = [];
  // The first problem seen has no known change version.
  let shownProblem: { id: string | null; changedAt: number } | null = null;
  // Not the last sync that held the field: only one that changed it turned the AI on or off.
  let ai: { enabled: boolean; toggledAt?: number } = { enabled: false };

  const isOlder = (version: number, fields: readonly SyncField[], isSameVersionStale = false) =>
    fields.some((field) => {
      const last = setAt[field];
      if (last === undefined) return false;
      return isSameVersionStale ? version <= last : version < last;
    });
  const markSet = (version: number, fields: readonly SyncField[]) => {
    for (const field of fields) setAt[field] = Math.max(setAt[field] ?? version, version);
    if (fields.includes("customTestCases")) added = added.filter((c) => c.version > version);
  };
  const addedAfter = (version: number) =>
    added.filter((c) => c.version > version).map((c) => c.testCase);
  const showProblem = (version: number, id: string | null) => {
    if (shownProblem?.id === id) return;
    shownProblem = { id, changedAt: shownProblem === null ? -1 : version };
  };
  const noteAiEnabled = (version: number, enabled: boolean) => {
    if (enabled !== ai.enabled) ai = { enabled, toggledAt: version };
  };
  const plan = (
    version: number,
    fields: readonly SyncField[],
    options: { isSameVersionStale: boolean; problemId: string | null },
  ) => {
    const skipped = fields.filter((field) => isOlder(version, [field], options.isSameVersionStale));
    const customTestCases = addedAfter(version);
    markSet(
      version,
      fields.filter((field) => !skipped.includes(field)),
    );
    if (!skipped.includes("problemId")) showProblem(version, options.problemId);
    return { skipped, customTestCases };
  };

  return {
    acceptSync: (sync) => {
      const order = roomStateOrderSchema.safeParse(sync).data;
      // A room created again with the same code starts its versions over.
      if (order && incarnation && !isSameIncarnation(incarnation, order)) {
        setAt = {};
        added = [];
        shownProblem = null;
        ai = { enabled: false };
      }
      if (order) incarnation = { roomCode: order.roomCode, createdAt: order.createdAt };
      const version = order?.stateVersion;
      if (version === undefined) return { skipped: [], customTestCases: sync.customTestCases };
      const { skipped, customTestCases } = plan(version, SYNC_FIELDS, {
        isSameVersionStale: false,
        problemId: sync.problemId,
      });
      if (!skipped.includes("interviewerEnabled")) noteAiEnabled(version, sync.interviewerEnabled);
      return { skipped, customTestCases: [...sync.customTestCases, ...customTestCases] };
    },
    acceptLoad: (payload) => {
      const version = stateVersionOf(payload);
      if (version === undefined) return { skipped: [], customTestCases: [] };
      // A load at an applied version is that state's own problem, not a switch.
      return plan(version, LOAD_FIELDS, {
        isSameVersionStale: true,
        problemId: payload.problem.id,
      });
    },
    recordChange: (payload, fields, options = {}) => {
      const version = stateVersionOf(payload);
      if (version === undefined) return false;
      if (isOlder(version, fields, options.isSameVersionStale)) return true;
      markSet(version, fields);
      return false;
    },
    isStale: (payload, fields) => {
      const version = stateVersionOf(payload);
      return version !== undefined && isOlder(version, fields);
    },
    recordAiEnabled: (payload, enabled) => {
      const version = stateVersionOf(payload);
      if (version !== undefined) noteAiEnabled(version, enabled);
    },
    isBeforeAiToggle: (payload) => {
      const version = stateVersionOf(payload);
      return version !== undefined && ai.toggledAt !== undefined && version < ai.toggledAt;
    },
    isBeforeProblemChange: (payload) => {
      const version = stateVersionOf(payload);
      return version !== undefined && shownProblem !== null && version < shownProblem.changedAt;
    },
    recordTestCaseAdded: (payload) => {
      const version = stateVersionOf(payload);
      if (version === undefined) return false;
      if (isOlder(version, ["customTestCases"], true)) return true;
      added.push({ version, testCase: payload.testCase });
      return false;
    },
    shownProblemId: () => shownProblem?.id ?? null,
  };
}

function isSameIncarnation(a: Incarnation, b: Incarnation): boolean {
  return a.roomCode === b.roomCode && a.createdAt === b.createdAt;
}
