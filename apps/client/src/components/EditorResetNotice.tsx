import { RotateCcw } from "lucide-react";

interface EditorResetNoticeProps {
  canReset: boolean;
  resetDisabled: boolean;
  onReset: () => void;
}

/** Shown while the room's editor still holds the previous problem's code. */
export function EditorResetNotice({ canReset, resetDisabled, onReset }: EditorResetNoticeProps) {
  return (
    <div
      data-testid="editor-reset-notice"
      className="flex shrink-0 items-center gap-3 border-b border-[var(--color-border-subtle)] px-4 py-2 text-xs text-[var(--color-warning-text)]"
      role="status"
    >
      <span className="flex-1">
        The editor still shows the previous problem's code, so Run and Submit are off.
        {canReset ? "" : " Waiting for the interviewer to reset the editor."}
      </span>
      {canReset && (
        <button
          type="button"
          className="ui-flat-button px-3 py-1 text-xs"
          onClick={onReset}
          disabled={resetDisabled}
        >
          <RotateCcw size={12} />
          Reset editor
        </button>
      )}
    </div>
  );
}
