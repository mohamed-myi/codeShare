// Messages carry no room codes or room state, so callers can log these errors as they are.

/** The global room cap is reached. */
export class RoomCapacityError extends Error {
  override readonly name = "RoomCapacityError";
  readonly maxRooms: number;

  constructor(maxRooms: number) {
    super(`The room cap of ${maxRooms} is reached`);
    this.maxRooms = maxRooms;
  }
}

/** Every create attempt hit a room code that was already taken. */
export class RoomCodeCollisionError extends Error {
  override readonly name = "RoomCodeCollisionError";
  readonly attempts: number;

  constructor(attempts: number) {
    super(`No free room code after ${attempts} attempts`);
    this.attempts = attempts;
  }
}

/** Other writers kept changing the room, so the update gave up. Nothing was written. */
export class RoomUpdateConflictError extends Error {
  override readonly name = "RoomUpdateConflictError";
  readonly attempts: number;

  constructor(attempts: number) {
    super(`Room update lost the compare-and-set ${attempts} times`);
    this.attempts = attempts;
  }
}

/**
 * Room state fails the room schema: a stored room this release can't accept, which is
 * kept for its TTL, or a mutator's result, which isn't written.
 */
export class RoomStateInvalidError extends Error {
  override readonly name = "RoomStateInvalidError";
  readonly issuePaths: string[];

  constructor(issuePaths: string[]) {
    super(`Room state is invalid at: ${issuePaths.join(", ")}`);
    this.issuePaths = issuePaths;
  }
}

/** The stored room uses a newer format than this release, which won't read or overwrite it. */
export class RoomSchemaTooNewError extends Error {
  override readonly name = "RoomSchemaTooNewError";
  readonly readerSchemaVersion: number;

  constructor(readerSchemaVersion: number) {
    super(`Stored room format is newer than ${readerSchemaVersion}`);
    this.readerSchemaVersion = readerSchemaVersion;
  }
}

/**
 * A Redis call failed, timed out or gave an unexpected reply. After a timeout the
 * outcome is unknown: the write may still land.
 */
export class RoomStoreUnavailableError extends Error {
  override readonly name = "RoomStoreUnavailableError";
  readonly operation: string;

  constructor(operation: string, options?: { cause?: unknown }) {
    super(`Room store ${operation} failed`, options);
    this.operation = operation;
  }
}
