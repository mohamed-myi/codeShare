/// <reference types="node" />

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Scorecard } from "@codeshare/shared";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode, useState } from "react";
import { describe, expect, it, vi } from "vitest";

const mockBrowserLogger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("../lib/logger.ts", () => ({
  getBrowserLogger: () => mockBrowserLogger,
}));

import { ConfirmDialog } from "../components/ConfirmDialog.tsx";
import { ImportDialog } from "../components/ImportDialog.tsx";
import { RoomCodeModal } from "../components/RoomCodeModal.tsx";
import { ScorecardModal } from "../components/ScorecardModal.tsx";

const scorecard: Scorecard = {
  correctness: {
    score: 4,
    passed: 10,
    total: 10,
    runAttempts: 3,
    submitAttempts: 1,
    customTestsAdded: 2,
  },
  complexity: { score: 3, evidence: ["Identified O(n) after prompting"] },
  codeQuality: { score: 4, evidence: ["Clear naming"] },
  edgeCases: { score: 2, evidence: ["Missed empty input"] },
  communication: { score: 3, evidence: ["Explained approach up front"] },
  summary: "Solid solve with room to grow on edge cases.",
  strengths: ["Clean code"],
  improvements: ["Enumerate edge cases first"],
  problemTitle: "Two Sum",
  durationMs: 900_000,
  generatedAt: new Date().toISOString(),
};

/**
 * Each case renders one dialog with an opening control and focusable
 * controls outside it. `renderDialog(isOpen, onClose)` returns the dialog
 * element tree; `onClose` is whatever the dialog calls to dismiss itself.
 */
interface DialogCase {
  name: string;
  file: string;
  renderDialog: (isOpen: boolean, onClose: () => void) => ReactNode;
}

const cases: DialogCase[] = [
  {
    name: "ImportDialog",
    file: "ImportDialog.tsx",
    renderDialog: (isOpen, onClose) => (
      <ImportDialog
        isOpen={isOpen}
        onClose={onClose}
        onSubmit={vi.fn()}
        importStatus={null}
        disabledReason={null}
      />
    ),
  },
  {
    name: "ConfirmDialog",
    file: "ConfirmDialog.tsx",
    renderDialog: (isOpen, onClose) => (
      <ConfirmDialog
        isOpen={isOpen}
        title="Switch problem?"
        message="This resets the shared code."
        onConfirm={vi.fn()}
        onCancel={onClose}
      />
    ),
  },
  {
    name: "RoomCodeModal",
    file: "RoomCodeModal.tsx",
    renderDialog: (isOpen, onClose) => (
      <RoomCodeModal isOpen={isOpen} onClose={onClose} roomCode="abc-xyz" />
    ),
  },
  {
    name: "ScorecardModal",
    file: "ScorecardModal.tsx",
    renderDialog: (isOpen, onClose) =>
      isOpen ? <ScorecardModal scorecard={scorecard} onClose={onClose} /> : null,
  },
];

function Harness({ dialogCase, onClose }: { dialogCase: DialogCase; onClose: () => void }) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <div>
      <button type="button">Before</button>
      <button type="button" onClick={() => setIsOpen(true)}>
        Open dialog
      </button>
      {dialogCase.renderDialog(isOpen, () => {
        onClose();
        setIsOpen(false);
      })}
      <button type="button">After</button>
    </div>
  );
}

async function openThroughHarness(dialogCase: DialogCase) {
  const user = userEvent.setup();
  const onClose = vi.fn();
  const { unmount } = render(<Harness dialogCase={dialogCase} onClose={onClose} />);
  const opener = screen.getByRole("button", { name: "Open dialog" });
  await user.click(opener);
  const dialog = await screen.findByRole("dialog");
  return { user, onClose, opener, dialog, unmount };
}

describe.each(cases)("$name on the shared dialog", (dialogCase) => {
  it("AC-F29: moves focus inside the dialog when it opens", async () => {
    const { dialog } = await openThroughHarness(dialogCase);
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("AC-F30: keeps Tab and Shift+Tab inside the dialog", async () => {
    const { user, dialog } = await openThroughHarness(dialogCase);
    const focusableCount = within(dialog).queryAllByRole("button").length + 4;

    for (let i = 0; i < focusableCount * 2; i++) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    for (let i = 0; i < focusableCount * 2; i++) {
      await user.tab({ shift: true });
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
  });

  it("AC-F31: closes on Escape", async () => {
    const { user, onClose } = await openThroughHarness(dialogCase);
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("AC-F31: Escape does nothing while the dialog is closed", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<div>{dialogCase.renderDialog(false, onClose)}</div>);
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("AC-F32: returns focus to the opening control after Escape", async () => {
    const { user, opener } = await openThroughHarness(dialogCase);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("AC-F32: uses its heading as its accessible name, and every button has a name (R-8)", async () => {
    const { dialog } = await openThroughHarness(dialogCase);
    expect(dialog.getAttribute("aria-modal")).toBe("true");

    const heading = within(dialog).getByRole("heading");
    const labelledBy = dialog.getAttribute("aria-labelledby");
    expect(labelledBy).toBeTruthy();
    expect(heading.id).toBe(labelledBy);
    expect(dialog).toHaveAccessibleName(heading.textContent ?? "");
    expect(dialog.hasAttribute("aria-label")).toBe(false);

    for (const button of within(dialog).getAllByRole("button")) {
      expect(button).toHaveAccessibleName();
    }
  });
});

describe("Closing from the dialog's own control", () => {
  it("AC-F32: focus returns to the opener when the dialog closes from its own close control", async () => {
    // RoomCodeModal's close button, ConfirmDialog's Cancel, ScorecardModal's Done,
    // ImportDialog's Cancel: closing by mouse also returns focus to the opener.
    const closers: Record<string, RegExp> = {
      ImportDialog: /^Cancel$/,
      ConfirmDialog: /^Cancel$/,
      RoomCodeModal: /^Close$/,
      ScorecardModal: /^Done$/,
    };
    for (const dialogCase of cases) {
      const { user, opener, dialog, onClose, unmount } = await openThroughHarness(dialogCase);
      await user.click(within(dialog).getByRole("button", { name: closers[dialogCase.name] }));
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(opener);
      unmount();
    }
  });
});

describe("R-7: every dialog uses the shared dialog component", () => {
  const componentsDir = path.resolve(__dirname, "../components");

  it("components/Dialog.tsx exists and renders the dialog role", () => {
    const dialogPath = path.join(componentsDir, "Dialog.tsx");
    expect(existsSync(dialogPath)).toBe(true);
    const source = readFileSync(dialogPath, "utf8");
    expect(source).toMatch(/role=["{]["']?dialog/);
  });

  it.each(
    cases.map((c) => c.file),
  )("%s renders inside the shared Dialog and has no hand-rolled dialog role", (file) => {
    const source = readFileSync(path.join(componentsDir, file), "utf8");
    expect(source).toMatch(/from\s+["']\.\/Dialog(\.tsx|\.js)?["']/);
    expect(source).not.toMatch(/role=["']dialog["']/);
    expect(source).not.toMatch(/aria-modal/);
  });
});
