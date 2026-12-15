import { HINT_LIMIT_BY_DIFFICULTY } from "@codeshare/shared";
import { useRef } from "react";
import { getShortcutLabels } from "../lib/shortcuts.ts";
import { Dialog, DialogTitle } from "./Dialog.tsx";

interface HelpDialogProps {
  isOpen: boolean;
  onClose: () => void;
  hintConsentSeconds?: number;
}

const SECTION_HEADING_CLASS =
  "mb-1 text-xs uppercase tracking-[0.08em] text-[var(--color-text-tertiary)]";
const BODY_CLASS = "text-sm leading-6 text-[var(--color-text-secondary)]";

/** AC-F47: a short guide to the room, opened from the header's "?" button. */
export function HelpDialog({ isOpen, onClose, hintConsentSeconds = 30 }: HelpDialogProps) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const shortcuts = getShortcutLabels();
  const { easy, medium, hard } = HINT_LIMIT_BY_DIFFICULTY;

  return (
    <Dialog
      isOpen={isOpen}
      initialFocusRef={titleRef}
      onClose={onClose}
      className="ui-dialog max-h-[90vh] w-full max-w-md overflow-y-auto p-6"
      closeOnBackdropClick
      testId="help-dialog"
    >
      <DialogTitle
        ref={titleRef}
        tabIndex={-1}
        className="mb-4 text-lg tracking-[-0.03em] text-[var(--color-text-primary)]"
      >
        How this room works
      </DialogTitle>

      <div className="flex flex-col gap-4">
        <section>
          <h3 className={SECTION_HEADING_CLASS}>Modes and roles</h3>
          <p className={BODY_CLASS}>
            In Collaboration, 2 peers share the editor with equal rights. In Interview, the
            interviewer picks the problem, can show the solution and runs the AI interviewer, and
            the candidate solves.
          </p>
          <p className={BODY_CLASS}>
            Browser Back counts as a short disconnect. Your seat is held for a few minutes, and
            Forward in the same tab takes you back.
          </p>
        </section>

        <section>
          <h3 className={SECTION_HEADING_CLASS}>Hints</h3>
          <p className={BODY_CLASS}>
            In Collaboration, when your partner is in the room, a hint needs both of you: one asks
            and the other has {hintConsentSeconds} {hintConsentSeconds === 1 ? "second" : "seconds"}{" "}
            to approve. Alone, you get the hint at once. Easy problems allow {easy}, medium {medium}{" "}
            and hard {hard}. Interview rooms have no hints.
          </p>
        </section>

        <section>
          <h3 className={SECTION_HEADING_CLASS}>AI interviewer</h3>
          <p className={BODY_CLASS}>
            Every room has an AI interviewer. It watches the code, asks questions and gives a
            scorecard when you end it. In Collaboration either of you can start or end it. In
            Interview only the interviewer can.
          </p>
        </section>

        <section>
          <h3 className={SECTION_HEADING_CLASS}>Run and Submit</h3>
          <p className={BODY_CLASS}>
            Run checks your code against the visible tests and your own test cases. Submit checks it
            against every test, including the hidden ones.
          </p>
        </section>

        <section>
          <h3 className={SECTION_HEADING_CLASS}>Shortcuts</h3>
          <dl className={`grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 ${BODY_CLASS}`}>
            <dt>
              <kbd>{shortcuts.run}</kbd>
            </dt>
            <dd>Run</dd>
            <dt>
              <kbd>{shortcuts.submit}</kbd>
            </dt>
            <dd>Submit</dd>
            <dt>
              <kbd>{shortcuts.tabFocus}</kbd>
            </dt>
            <dd>In the editor, switch Tab between indenting and moving focus</dd>
          </dl>
        </section>
      </div>

      <div className="mt-6 flex justify-end">
        <button type="button" onClick={onClose} className="ui-flat-button px-3 py-1.5 text-xs">
          Got it
        </button>
      </div>
    </Dialog>
  );
}
