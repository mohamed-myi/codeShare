import { Moon, Sun } from "lucide-react";
import { useTheme } from "../hooks/useTheme.ts";
import { ICON_BUTTON_CLASS } from "../lib/iconButton.ts";

export function ThemeToggle({ className = "" }: { className?: string }) {
  const { theme, toggleTheme } = useTheme();
  const Icon = theme === "dark" ? Moon : Sun;
  return (
    <button
      type="button"
      onClick={toggleTheme}
      className={`${ICON_BUTTON_CLASS} text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] ${className}`}
      aria-label="Dark mode"
      title="Dark mode"
      aria-pressed={theme === "dark"}
    >
      <Icon aria-hidden="true" size={14} />
    </button>
  );
}
