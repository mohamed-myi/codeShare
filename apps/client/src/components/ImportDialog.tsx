import type { ImportStatusPayload } from "@codeshare/shared";
import { normalizeLeetCodeUrl } from "@codeshare/shared";
import { Info, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { ICON_BUTTON_CLASS } from "../lib/iconButton.ts";
import { Dialog, DialogTitle } from "./Dialog.tsx";

interface ImportDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (leetcodeUrl: string) => void;
  importStatus: ImportStatusPayload | null;
  disabledReason: string | null;
}

export function ImportDialog({
  isOpen,
  onClose,
  onSubmit,
  importStatus,
  disabledReason,
}: ImportDialogProps) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [leetcodeUrl, setLeetCodeUrl] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [normalizedPreview, setNormalizedPreview] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setLeetCodeUrl("");
      setValidationError(null);
      setNormalizedPreview(null);
    }
  }, [isOpen]);

  const isSubmitting = importStatus?.status === "scraping";
  const disabled = isSubmitting || disabledReason !== null;
  const isImportFailed = importStatus?.status === "failed";
  const statusMessage =
    importStatus?.status === "scraping"
      ? "Importing from LeetCode..."
      : importStatus?.status === "saved"
        ? "Problem imported and loaded."
        : importStatus?.status === "failed"
          ? (importStatus.message ?? "Import failed.")
          : null;

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const trimmedUrl = leetcodeUrl.trim();
    if (disabledReason) {
      setValidationError(disabledReason);
      return;
    }

    const result = normalizeLeetCodeUrl(trimmedUrl);
    if (!result) {
      setValidationError("Paste a valid LeetCode problem URL.");
      return;
    }

    setValidationError(null);
    onSubmit(result.canonicalUrl);
  }

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      className="ui-dialog w-full max-w-lg p-6"
      initialFocusRef={inputRef}
      testId="import-dialog"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <DialogTitle className="text-lg tracking-[-0.03em] text-[var(--color-text-primary)]">
            Import Problem
          </DialogTitle>
          <p className="mt-2 text-sm leading-7 text-[var(--color-text-tertiary)]">
            Paste a LeetCode problem URL. Only `leetcode.com/problems/*` is supported.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close import dialog"
          className={`${ICON_BUTTON_CLASS} text-[var(--color-text-tertiary)] transition-colors duration-[140ms] ease-in-out hover:text-[var(--color-text-primary)]`}
        >
          <X size={18} />
        </button>
      </div>

      <form className="mt-4 space-y-4" onSubmit={handleSubmit}>
        <div>
          <label
            htmlFor={inputId}
            className="block text-sm font-medium text-[var(--color-text-secondary)]"
          >
            LeetCode URL
          </label>
          <input
            ref={inputRef}
            id={inputId}
            type="text"
            aria-label="LeetCode URL"
            data-testid="import-url-input"
            value={leetcodeUrl}
            onChange={(event) => {
              const value = event.target.value;
              setLeetCodeUrl(value);
              if (validationError) setValidationError(null);
              const normalized = normalizeLeetCodeUrl(value);
              setNormalizedPreview(normalized ? normalized.canonicalUrl : null);
            }}
            placeholder="https://leetcode.com/problems/two-sum/"
            className="ui-line-control mt-1 text-sm"
          />
        </div>

        {normalizedPreview && leetcodeUrl.trim() !== normalizedPreview && (
          <p data-testid="import-url-preview" className="text-xs text-[var(--color-text-tertiary)]">
            Will import: {normalizedPreview}
          </p>
        )}

        <div className="flex items-start gap-2 border-l border-dashed border-[var(--color-border-strong)] pl-4 text-xs leading-6 text-[var(--color-text-tertiary)]">
          <Info size={14} className="mt-0.5 shrink-0" />3 imports per room session. Imported
          problems keep visible attribution and only include visible sample cases.
        </div>

        {disabledReason && !validationError && (
          <p role="alert" className="text-sm text-[var(--color-error-text)]">
            {disabledReason}
          </p>
        )}
        {validationError && (
          <p role="alert" className="text-sm text-[var(--color-error-text)]">
            {validationError}
          </p>
        )}
        {/* The status region stays mounted while the dialog is open, so its text is announced. */}
        <div role="status" data-testid="import-status-region">
          {statusMessage && !isImportFailed && (
            <p
              data-testid="import-status-message"
              className="text-sm text-[var(--color-text-secondary)]"
            >
              {statusMessage}
            </p>
          )}
        </div>
        {statusMessage && isImportFailed && (
          <p
            data-testid="import-status-message"
            role="alert"
            className="text-sm text-[var(--color-error-text)]"
          >
            {statusMessage}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            data-testid="cancel-import-button"
            className="ui-ghost-button px-4 py-2 text-sm"
          >
            Cancel
          </button>
          <button
            type="submit"
            data-testid="submit-import-button"
            className="ui-flat-button text-sm"
            disabled={disabled}
          >
            {isSubmitting ? "Importing..." : "Import Problem"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
