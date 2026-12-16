import { Check, Menu } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { ICON_BUTTON_CLASS } from "../lib/iconButton.ts";

const ITEM_SELECTOR = "[role='menuitem'], [role='menuitemcheckbox']";

export interface HeaderMenuItem {
  label: string;
  checked?: boolean;
  onSelect: () => void;
  testId?: string;
}

interface HeaderMenuProps {
  items: HeaderMenuItem[];
  /** The menu button, so a caller can move focus back to it. */
  ref?: Ref<HTMLButtonElement>;
  className?: string;
  /** A plain first line in the open popup, outside the menu items, such as the room mode. */
  label?: string;
  /**
   * Lines between the label and the menu items, such as the people in the room. They aren't
   * menu items, so the arrow keys, Home and End skip them.
   */
  people?: ReactNode;
}

/**
 * The phone header's menu: a button that opens a list of actions. Escape or a
 * click outside closes it, the arrow keys move between the items, and Home and End move to the
 * first and last item.
 */
export function HeaderMenu({ items, ref, className = "", label, people }: HeaderMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const menuId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    listRef.current?.querySelector<HTMLElement>(ITEM_SELECTOR)?.focus();

    function handlePointerDown(event: PointerEvent) {
      const target = event.target;
      if (target instanceof Node && containerRef.current?.contains(target)) return;
      setIsOpen(false);
    }
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [isOpen]);

  function setButtonRef(element: HTMLButtonElement | null) {
    buttonRef.current = element;
    if (typeof ref === "function") ref(element);
    else if (ref) ref.current = element;
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const menuItems = Array.from(
      listRef.current?.querySelectorAll<HTMLElement>(ITEM_SELECTOR) ?? [],
    );
    const index = menuItems.indexOf(document.activeElement as HTMLElement);
    if (event.key === "Escape") {
      event.preventDefault();
      setIsOpen(false);
      buttonRef.current?.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      menuItems[(index + step + menuItems.length) % menuItems.length]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      menuItems[event.key === "Home" ? 0 : menuItems.length - 1]?.focus();
    } else if (event.key === "Tab") {
      setIsOpen(false);
    }
  }

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <button
        ref={setButtonRef}
        type="button"
        aria-label="Room menu"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        onClick={() => setIsOpen((open) => !open)}
        data-testid="header-menu-button"
        className={`ui-ghost-button ${ICON_BUTTON_CLASS}`}
      >
        <Menu size={16} aria-hidden="true" />
      </button>
      {isOpen && (
        <div className="ui-select-menu absolute right-0 z-30 mt-1 flex max-w-[calc(100vw-2rem)] min-w-40 flex-col py-1">
          {label && (
            <p
              data-testid="header-menu-label"
              className="px-3 py-2 text-xs text-[var(--color-text-tertiary)]"
            >
              {label}
            </p>
          )}
          {people}
          <div
            ref={listRef}
            id={menuId}
            role="menu"
            aria-label="Room menu"
            onKeyDown={handleMenuKeyDown}
            className="flex flex-col"
          >
            {items.map((item) => (
              <button
                key={item.label}
                type="button"
                {...(item.checked === undefined
                  ? { role: "menuitem" }
                  : { role: "menuitemcheckbox", "aria-checked": item.checked })}
                tabIndex={-1}
                data-testid={item.testId}
                onClick={() => {
                  if (item.checked !== undefined) {
                    item.onSelect();
                    return;
                  }
                  // The item unmounts with the menu, so focus goes back to the menu button first.
                  buttonRef.current?.focus();
                  setIsOpen(false);
                  item.onSelect();
                }}
                className="shrink-0 px-3 py-2 text-left text-sm text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-tertiary)] hover:text-[var(--color-text-primary)] focus:bg-[var(--color-bg-tertiary)] focus:text-[var(--color-text-primary)]"
              >
                {item.label}
                {item.checked && <Check size={14} aria-hidden="true" className="ml-2 inline" />}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
