import {
  createContext,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useId,
  useRef,
} from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

const DialogTitleIdContext = createContext<string | null>(null);

/** Open dialogs, newest last. Only the top one handles Escape, Tab and focus moves. */
const openDialogStack: object[] = [];

/** Key events a dialog already handled, so a dialog that becomes the top during it skips them. */
const handledKeyEvents = new WeakSet<Event>();

function isTopDialog(token: object): boolean {
  return openDialogStack[openDialogStack.length - 1] === token;
}

interface DialogProps {
  isOpen: boolean;
  onClose: () => void;
  children: ReactNode;
  /** Classes for the dialog panel (the element with `role="dialog"`). */
  className?: string;
  /** Classes for the backdrop around the panel. */
  overlayClassName?: string;
  /** Close when the backdrop itself (not the panel) is clicked. */
  closeOnBackdropClick?: boolean;
  /** Element to focus on open. Defaults to the first focusable element in the panel. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** A dialog opened by a server event can have a different return target from its opener. */
  returnFocusRef?: RefObject<HTMLElement | null>;
  testId?: string;
  backdropTestId?: string;
}

function getFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
}

function trapTab(event: KeyboardEvent, panel: HTMLElement) {
  const focusable = getFocusable(panel);
  if (focusable.length === 0) {
    event.preventDefault();
    panel.focus();
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  const isInside = active instanceof Node && panel.contains(active);
  if (event.shiftKey && (active === first || active === panel || !isInside)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !isInside)) {
    event.preventDefault();
    first.focus();
  }
}

/**
 * The one dialog shell every dialog renders inside. It moves focus inside on
 * open, keeps Tab inside, closes on Escape, returns focus to the control that
 * was focused before it opened, and takes its accessible name from the
 * `DialogTitle` rendered inside it.
 */
export function Dialog({
  isOpen,
  onClose,
  children,
  className = "ui-dialog w-full p-6",
  overlayClassName = "ui-overlay p-4",
  closeOnBackdropClick = false,
  initialFocusRef,
  returnFocusRef,
  testId,
  backdropTestId,
}: DialogProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const token = {};
    openDialogStack.push(token);
    const panel = panelRef.current;
    if (panel) {
      const target = initialFocusRef?.current ?? getFocusable(panel)[0] ?? panel;
      target.focus();
    }

    // Both listeners sit on the document so the trap still holds after focus
    // has left the panel, for example to body after a backdrop click or when
    // the focused control becomes disabled.
    function handleKeyDown(event: KeyboardEvent) {
      if (handledKeyEvents.has(event) || !isTopDialog(token)) return;
      handledKeyEvents.add(event);
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
      } else if (event.key === "Tab" && panelRef.current) {
        trapTab(event, panelRef.current);
      }
    }
    function handleFocusIn(event: FocusEvent) {
      if (!isTopDialog(token)) return;
      const current = panelRef.current;
      const target = event.target;
      if (!current || !(target instanceof HTMLElement) || current.contains(target)) return;
      // Leave focus alone when it moves into another dialog stacked on top.
      if (target.closest("[role='dialog']")) return;
      (getFocusable(current)[0] ?? current).focus();
    }
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("focusin", handleFocusIn);

    return () => {
      const index = openDialogStack.indexOf(token);
      if (index !== -1) openDialogStack.splice(index, 1);
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("focusin", handleFocusIn);
      const target = returnFocusRef ? returnFocusRef.current : opener;
      if (target?.isConnected && target !== document.body) {
        target.focus();
        if (document.activeElement === target) return;
      }
      const main = document.querySelector("main");
      if (main) {
        if (!main.hasAttribute("tabindex")) main.tabIndex = -1;
        main.focus();
      }
    };
  }, [isOpen, initialFocusRef, returnFocusRef]);

  if (!isOpen) return null;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: backdrop dismiss supplements the dialog's own close control and Escape
    <div
      className={overlayClassName}
      role="presentation"
      data-testid={backdropTestId}
      onClick={
        closeOnBackdropClick
          ? (event) => {
              if (event.target === event.currentTarget) onCloseRef.current();
            }
          : undefined
      }
    >
      <div
        ref={panelRef}
        className={className}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-testid={testId}
      >
        <DialogTitleIdContext.Provider value={titleId}>{children}</DialogTitleIdContext.Provider>
      </div>
    </div>
  );
}

/** The dialog's heading. Its text is the dialog's accessible name. */
export function DialogTitle({ children, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  const titleId = useContext(DialogTitleIdContext);
  return (
    <h2 {...props} id={titleId ?? undefined}>
      {children}
    </h2>
  );
}
