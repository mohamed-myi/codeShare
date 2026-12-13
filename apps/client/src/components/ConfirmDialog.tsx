import { Dialog, DialogTitle } from "./Dialog.tsx";

interface ConfirmDialogProps {
  isOpen: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  isOpen,
  title,
  message,
  confirmLabel = "Confirm",
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Dialog isOpen={isOpen} onClose={onCancel} className="ui-dialog p-6" testId="confirm-dialog">
      <DialogTitle className="text-lg tracking-[-0.03em] text-[var(--color-text-primary)]">
        {title}
      </DialogTitle>
      <p className="mt-3 text-sm leading-7 text-[var(--color-text-secondary)]">{message}</p>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="ui-ghost-button px-4 py-2 text-sm">
          Cancel
        </button>
        <button type="button" onClick={onConfirm} className="ui-flat-button text-sm">
          {confirmLabel}
        </button>
      </div>
    </Dialog>
  );
}
