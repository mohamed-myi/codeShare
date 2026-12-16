export type Theme = "light" | "dark";
export const THEME_STORAGE_KEY = "codeshare:theme";
export const THEME_COLORS = { light: "#ffffff", dark: "#09090b" };

let theme: Theme = "dark";
let transientChoice: Theme | undefined;
const listeners = new Set<() => void>();

function readChoice(): Theme | undefined {
  if (transientChoice) return transientChoice;
  try {
    const value = localStorage.getItem(THEME_STORAGE_KEY);
    if (value === "light" || value === "dark") return value;
  } catch {
    // A blocked store is equivalent to no saved preference.
  }
}

function apply(next: Theme) {
  document.documentElement.dataset.theme = next;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = THEME_COLORS[next];
  if (theme === next) return;
  theme = next;
  for (const listener of listeners) listener();
}

export function getTheme() {
  return theme;
}

export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setTheme(next: Theme) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, next);
    // A privacy policy can allow the write but prevent subsequent reads.
    transientChoice = localStorage.getItem(THEME_STORAGE_KEY) === next ? undefined : next;
  } catch {
    transientChoice = next;
  }
  apply(next);
}

// Reapply the preference here so a missing bootstrap script cannot lock the page in dark mode.
export function startTheme() {
  const update = ({ matches }: MediaQueryList | MediaQueryListEvent) => {
    apply(readChoice() ?? (matches ? "light" : "dark"));
  };
  let query: MediaQueryList;
  try {
    query = window.matchMedia("(prefers-color-scheme: light)");
    update(query);
  } catch {
    apply(readChoice() ?? "dark");
    return;
  }
  try {
    if (query.addEventListener) query.addEventListener("change", update);
    else query.addListener?.(update);
  } catch {
    // Some browsers support reading the preference but not subscribing to changes.
  }
}
