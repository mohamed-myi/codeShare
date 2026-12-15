import { Check, Copy, X } from "lucide-react";
import { useEffect } from "react";
import { inviteUrlFor, useCopyText } from "../hooks/useCopyText.ts";
import { ICON_BUTTON_CLASS } from "../lib/iconButton.ts";
import { CopiedAnnouncement } from "./CopiedAnnouncement.tsx";
import { Dialog, DialogTitle } from "./Dialog.tsx";

interface RoomCodeModalProps {
  isOpen: boolean;
  onClose: () => void;
  roomCode: string;
}

type CopiedField = "code" | "url";

export function RoomCodeModal({ isOpen, onClose, roomCode }: RoomCodeModalProps) {
  const { copiedField, copyCount, copy, reset } = useCopyText<CopiedField>(roomCode);

  useEffect(() => {
    if (!isOpen) reset();
  }, [isOpen, reset]);

  const shareUrl = inviteUrlFor(roomCode);

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      className="ui-dialog relative w-full max-w-sm p-6"
      closeOnBackdropClick
      testId="room-code-modal"
      backdropTestId="room-code-modal-backdrop"
    >
      <button
        type="button"
        onClick={onClose}
        data-testid="modal-close-button"
        className={`${ICON_BUTTON_CLASS} absolute right-4 top-4 text-[var(--color-text-tertiary)] transition-colors duration-[140ms] ease-in-out hover:text-[var(--color-text-primary)]`}
        aria-label="Close"
      >
        <X size={18} />
      </button>

      <DialogTitle className="mb-5 text-lg tracking-[-0.03em] text-[var(--color-text-primary)]">
        Share room
      </DialogTitle>

      <div className="flex flex-col gap-4">
        <div>
          <p className="mb-1 text-xs text-[var(--color-text-tertiary)]">Room code</p>
          <div className="flex items-center gap-2">
            <span
              className="flex-1 border-b border-[var(--color-border-strong)] pb-3 font-mono text-lg tracking-[0.2em] text-[var(--color-text-primary)]"
              data-testid="modal-room-code"
            >
              {roomCode}
            </span>
            <button
              type="button"
              onClick={() => copy(roomCode, "code")}
              data-testid="copy-code-button"
              className={`${ICON_BUTTON_CLASS} gap-1 text-xs text-[var(--color-text-secondary)] transition-colors duration-[140ms] ease-in-out hover:text-[var(--color-text-primary)]`}
              aria-label={copiedField === "code" ? "Copied" : "Copy room code"}
            >
              {copiedField === "code" ? (
                <>
                  <Check size={16} aria-hidden="true" className="text-[var(--color-success)]" />
                  Copied
                </>
              ) : (
                <Copy size={16} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        <div>
          <p className="mb-1 text-xs text-[var(--color-text-tertiary)]">Shareable link</p>
          <div className="flex items-center gap-2">
            <span
              className="flex-1 truncate border-b border-[var(--color-border-strong)] pb-3 text-sm text-[var(--color-text-secondary)]"
              data-testid="modal-share-url"
            >
              {shareUrl}
            </span>
            <button
              type="button"
              onClick={() => copy(shareUrl, "url")}
              data-testid="copy-url-button"
              className={`${ICON_BUTTON_CLASS} gap-1 text-xs text-[var(--color-text-secondary)] transition-colors duration-[140ms] ease-in-out hover:text-[var(--color-text-primary)]`}
              aria-label={copiedField === "url" ? "Copied" : "Copy shareable link"}
            >
              {copiedField === "url" ? (
                <>
                  <Check size={16} aria-hidden="true" className="text-[var(--color-success)]" />
                  Copied
                </>
              ) : (
                <Copy size={16} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      </div>
      <CopiedAnnouncement isCopied={copiedField !== null} copyCount={copyCount} />
    </Dialog>
  );
}
