/** Each tab can return to multiple rooms without presenting another room's credentials. */
export function roomTokenKey(name: "reconnectToken" | "yjsToken", roomCode: string | undefined) {
  return `${name}:${roomCode?.toLowerCase() ?? ""}`;
}
export function clearRoomTokens(roomCode: string | undefined) {
  try {
    sessionStorage.removeItem(roomTokenKey("reconnectToken", roomCode));
    sessionStorage.removeItem(roomTokenKey("yjsToken", roomCode));
  } catch {
    // A storage policy change must not keep a departed user in the room.
  }
}
