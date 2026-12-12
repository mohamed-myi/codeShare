import { CLIENT_LOG_EVENTS } from "@codeshare/shared";
import { useCallback, useEffect, useState } from "react";
import { getBrowserLogger } from "../lib/logger.ts";

const COPIED_RESET_MS = 2000;

/**
 * Copies text to the clipboard and remembers which field was copied for a short time,
 * so the button can show "Copied". A failed copy is logged and shows nothing.
 */
export function useCopyText<Field extends string>(roomCode: string) {
  const [copiedField, setCopiedField] = useState<Field | null>(null);

  useEffect(() => {
    if (!copiedField) return;
    const timer = setTimeout(() => setCopiedField(null), COPIED_RESET_MS);
    return () => clearTimeout(timer);
  }, [copiedField]);

  const copy = useCallback(
    async (text: string, field: Field) => {
      try {
        await navigator.clipboard.writeText(text);
        setCopiedField(field);
      } catch (error) {
        setCopiedField(null);
        await getBrowserLogger(window.location.pathname).warn({
          event: CLIENT_LOG_EVENTS.CLIENT_CLIPBOARD_COPY_FAILED,
          roomCode,
          error: error instanceof Error ? error : new Error("Clipboard copy failed."),
          context: { copied_field: field },
        });
      }
    },
    [roomCode],
  );

  const reset = useCallback(() => setCopiedField(null), []);

  return { copiedField, copy, reset };
}

/** The link that opens the room's Join page. */
export function inviteUrlFor(roomCode: string): string {
  return `${window.location.origin}/room/${roomCode}`;
}
