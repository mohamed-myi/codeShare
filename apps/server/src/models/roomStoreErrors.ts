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
