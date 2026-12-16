/** Include the count in the control's accessible name only once. */
export function unreadName(count: number) {
  return count > 0 ? `AI interviewer, ${count} unread message${count === 1 ? "" : "s"}` : undefined;
}
