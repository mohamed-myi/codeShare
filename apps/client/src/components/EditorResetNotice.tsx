import { RotateCcw } from "lucide-react";
import { Notice } from "../providers/NoticeProvider.tsx";

interface EditorResetNoticeProps {
  canReset: boolean;
  resetDisabled: boolean;
  onReset: () => void;
}

/**
 * Shown while the room's editor still holds the previous problem's code.
 * It follows room state, so it stays until the reset happens.
 */
export function EditorResetNotice({ canReset, resetDisabled, onReset }: EditorResetNoticeProps) {
  const text = canReset
    ? "The editor still shows the previous problem's code, so Run and Submit are off."
    : "The editor still shows the previous problem's code, so Run and Submit are off. Waiting for the interviewer to reset the editor.";
  return (
    <Notice
      kind="info"
      testId="editor-reset-notice"
      text={text}
      action={
        canReset
          ? {
              label: "Reset editor",
              onClick: onReset,
              isDisabled: resetDisabled,
              icon: <RotateCcw size={12} />,
            }
          : undefined
      }
    />
  );
}
