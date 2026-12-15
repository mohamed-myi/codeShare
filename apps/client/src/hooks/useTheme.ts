import { useSyncExternalStore } from "react";
import { getTheme, setTheme, subscribe } from "../lib/theme.ts";

export function useTheme() {
  const theme = useSyncExternalStore(subscribe, getTheme);
  return { theme, toggleTheme: () => setTheme(theme === "light" ? "dark" : "light") };
}
