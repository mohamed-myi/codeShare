# Design and test notes: Section lines and light mode

Part of the spec for `live-test-fixes`. Read it with `SPEC.md` before a task whose id starts with `g`.

## Design

No socket event, payload, room state field, route or data migration changes. No shared package change, so R-1 and R-2 don't apply. Everything is in `apps/client`, `e2e`, and 1 server unit test.

### Theme mechanism (AC-G6 to AC-G9, AC-G12)

- The theme is the attribute `data-theme="light" | "dark"` on `<html>`. It's always set. The `@theme` block keeps the dark values, so dark stays the look when no script runs. The light block comes right after `@theme`. It's unlayered, so it beats Tailwind's `@layer theme` variables, and it sets `color-scheme: light` and every color token. The `html` rule gets `color-scheme: dark`.
- First paint without an inline script: `script-src 'self'` (`securityHeaders.ts:31`) blocks inline scripts, so `index.html` loads a classic, blocking script from the site's own origin. It's `<script src="/theme-init-v1.js"></script>` in `<head>`, with no `type="module"`, `async` or `defer`, and it comes after a new `<meta name="theme-color" content="#09090b">`. The file lives in `apps/client/public/`. It reads the stored choice inside a `try`, falls back to `matchMedia("(prefers-color-scheme: light)")`, sets `data-theme` and sets the meta's content. A head script blocks rendering, and the built CSS is a blocking `<link>` in the head, so the first frame has both.
- File name: `staticAssets.ts:106` serves every file outside the HTML fallback with `public, max-age=31536000, immutable`. So the script's name carries a version. A later change to it must use a new name (`theme-init-v2.js`) and update `index.html`. A comment at the top of the file says so, and a unit test enforces it: it stores the file's name and the hash of its content, and fails when the content changes under the same name.
- When the script doesn't load (a 404 during a rollout, a blocker extension), the first frame is dark from the `@theme` defaults, and `startTheme()` corrects it when the main module runs. A light-device user then sees a short dark flash and no error.
- `apps/client/src/lib/theme.ts` (new) is the theme store:
  - Types `Theme = "light" | "dark"`.
  - `THEME_STORAGE_KEY = "codeshare:theme"`.
  - `THEME_COLORS = { light: "#ffffff", dark: "#09090b" }`, the meta values.
  - `getTheme()`, `setTheme(theme)` and `subscribe(listener)` for `useSyncExternalStore`.
  - `startTheme()`, which `main.tsx` calls before `createRoot`. It applies the resolved theme, in case the init script didn't run, and listens to the device query.
  - `setTheme` writes storage inside a `try`. On failure it keeps the choice in memory for this page view. Then it sets the attribute and the meta and notifies the listeners.
  - The device listener acts only while there's no stored or in-memory choice. It reads storage when the event fires, so a tab that was open before another tab stored a choice stops following the device on its next device change.
  - Every `matchMedia` and storage call is guarded. A missing `matchMedia` or a throw gives dark and no listener. Without `MediaQueryList.addEventListener` (Safari 13), the first theme still comes from `.matches`, and the listener uses `addListener` when it exists, or there's no listener.
  - There's no logging: the client logger can send to the server, and nothing about the theme goes there.
- `apps/client/src/hooks/useTheme.ts` (new) returns `{ theme, toggleTheme }` through `useSyncExternalStore`.

### Light tokens (AC-G10, AC-G11)

Dark values stay as they are at 134e5f3. "New" marks the 3 new tokens. The light values pass every AC-G11 check: text is at least 5.1:1 on bg-tertiary, presence colors are at least 5.0:1 on bg-secondary, and the focus ring is 5.9:1.

| Token | Dark (`@theme`) | Light (light block) |
|---|---|---|
| `--color-bg-primary` | `#09090b` | `#ffffff` |
| `--color-bg-secondary` | `#0d0d10` | `#fafafa` |
| `--color-bg-tertiary` | `#111114` | `#f4f4f5` |
| `--color-bg-elevated` | `rgba(255, 255, 255, 0.03)` | `rgba(9, 9, 11, 0.03)` |
| `--color-border-subtle` | `rgba(255, 255, 255, 0.06)` | `rgba(9, 9, 11, 0.06)` |
| `--color-border-strong` | `rgba(255, 255, 255, 0.12)` | `rgba(9, 9, 11, 0.12)` |
| `--color-border-section` (new) | `rgba(255, 255, 255, 0.18)` | `rgba(9, 9, 11, 0.18)` |
| `--color-text-primary` | `#fafafa` | `#18181b` |
| `--color-text-secondary` | `rgba(255, 255, 255, 0.72)` | `rgba(9, 9, 11, 0.72)` |
| `--color-text-tertiary` | `rgba(255, 255, 255, 0.58)` | `rgba(9, 9, 11, 0.6)` |
| `--color-accent` | `#ffffff` | `#09090b` |
| `--color-accent-hover` | `rgba(255, 255, 255, 0.92)` | `rgba(9, 9, 11, 0.92)` |
| `--color-accent-subtle` | `rgba(255, 255, 255, 0.03)` | `rgba(9, 9, 11, 0.04)` |
| `--color-accent-text` | `#fafafa` | `#18181b` |
| `--color-success` | `#b7f2c4` | `#18703f` |
| `--color-success-subtle` | `rgba(183, 242, 196, 0.08)` | `rgba(24, 112, 63, 0.08)` |
| `--color-success-text` | `#b7f2c4` | `#18703f` |
| `--color-warning` | `#f3d8a7` | `#8a5a00` |
| `--color-warning-subtle` | `rgba(243, 216, 167, 0.08)` | `rgba(138, 90, 0, 0.08)` |
| `--color-warning-text` | `#f3d8a7` | `#8a5a00` |
| `--color-error` | `#efb4b4` | `#b42318` |
| `--color-error-subtle` | `rgba(239, 180, 180, 0.08)` | `rgba(180, 35, 24, 0.08)` |
| `--color-error-text` | `#efb4b4` | `#b42318` |
| `--color-info` | `#b8d8f8` | `#1d5fa8` |
| `--color-info-subtle` | `rgba(184, 216, 248, 0.08)` | `rgba(29, 95, 168, 0.08)` |
| `--color-info-text` | `#b8d8f8` | `#1d5fa8` |
| `--color-difficulty-easy` | `rgba(143, 217, 168, 1)` | `rgba(22, 112, 60, 1)` |
| `--color-difficulty-medium` | `rgba(232, 195, 122, 1)` | `rgba(135, 88, 8, 1)` |
| `--color-difficulty-hard` | `rgba(239, 154, 154, 1)` | `rgba(185, 40, 40, 1)` |
| `--color-hover-overlay` | `rgba(255, 255, 255, 0.03)` | `rgba(9, 9, 11, 0.04)` |
| `--color-focus-ring` | `rgba(255, 255, 255, 0.64)` | `rgba(9, 9, 11, 0.64)` |
| `--color-presence-1` | `#f4a6a6` | `#c03a3a` |
| `--color-presence-2` | `#f6c58f` | `#a84b0c` |
| `--color-presence-3` | `#e8e08a` | `#806b00` |
| `--color-presence-4` | `#a8e6a1` | `#2a7330` |
| `--color-presence-5` | `#8fdcd0` | `#0f766e` |
| `--color-presence-6` | `#9cc4f5` | `#2563b8` |
| `--color-presence-7` | `#c3a8f2` | `#7044c4` |
| `--color-presence-8` | `#f0a8d8` | `#b0307f` |
| `--color-overlay` (new) | `rgba(6, 6, 7, 0.8)` | `rgba(9, 9, 11, 0.32)` |
| `--color-shadow` (new) | `rgba(0, 0, 0, 0.4)` | `rgba(9, 9, 11, 0.12)` |

- Dark values use only 6-digit hex and `rgba(r, g, b, a)`. That's because `themeContrast`, `difficultyTag`, `baseStyles` and `presenceColor` tests read the first declaration of each token and parse only those 2 forms. For the same reason, `light-dark()` and `@theme inline` aren't used.
- Presence colors: `lib/presenceColor.ts` names the tokens, not their values. Its list, the class names and the hash stay as they are, so a person keeps the same palette slot in both themes. The light block overrides all 8 tokens. Remote cursors, labels (text in bg-primary) and avatars (AC-H3c) read them through `--presence-color`.
- Tailwind 4 emits only the theme variables it sees used. `--color-accent-hover` is unused at 134e5f3, and `--color-overlay` and `--color-shadow` are used only from plain CSS rules. So the block becomes `@theme static { … }`, which emits every token in it (Tailwind 4.2 supports `static`). Utilities still read the tokens through `var()`. No test matches the text `@theme {`. The dark half of the AC-G10 browser test catches a token that's missing.

### Hard-coded colors (AC-G13, AC-G14)

In `index.css`, after the other areas' tasks are merged (find the rules by selector, not by line):

| Rule | Today | Becomes |
|---|---|---|
| `.ui-line-control:hover` border | `rgba(255, 255, 255, 0.18)` | `color-mix(in srgb, var(--color-accent) 18%, transparent)` |
| `.ui-line-control:focus` border | `rgba(255, 255, 255, 0.32)` | `color-mix(in srgb, var(--color-accent) 32%, transparent)` |
| `.ui-flat-button` color | `#09090b` | `var(--color-bg-primary)`. Without it, a light accent makes Submit black on black. |
| `.ui-overlay` background | `rgba(6, 6, 7, 0.8)` | `var(--color-overlay)` |
| `.ui-dialog` background | `linear-gradient(180deg, rgba(255,255,255,0.03), transparent), rgba(10,10,12,0.96)` | `linear-gradient(180deg, var(--color-bg-elevated), transparent), color-mix(in srgb, var(--color-bg-primary) 96%, transparent)` |
| `.ui-select-menu` shadow | `0 4px 16px rgba(0, 0, 0, 0.4)` | `0 4px 16px var(--color-shadow)` |
| `::-webkit-scrollbar-thumb` and its hover | `rgba(255, 255, 255, 0.1)`, `0.18` | `color-mix(in srgb, var(--color-accent) 10%, transparent)`, `18%` |
| `.solver-resize-handle::before`, after e01 | already `color-mix` of `--color-accent` | no change in g01. g02 sets the resting line (AC-G3). |
| `.interviewer-line-highlight` | `rgba(184, 216, 248, 0.12)` | `color-mix(in srgb, var(--color-info) 12%, transparent)` |

- The dark accent is `#ffffff` and the dark info is `rgb(184, 216, 248)`. So every `color-mix` above draws exactly today's dark color. `color-mix` with `transparent` keeps the color and sets the alpha. Chrome reports these computed values as `color(srgb …)`, so browser tests parse colors and don't compare strings.
- `.remote-selection`, `.remote-cursor` and `.remote-cursor-label` already use tokens. `body::before` stays the same.
- `pages/HomePage.tsx`: the Create and Join tab underlines `border-white/80` and `border-white/10` (lines 244, 245, 265 and 266 at 134e5f3) become `border-[var(--color-accent)]/80` and `border-[var(--color-accent)]/10`.
- The Status chart needs no change. Its series are `var(--color-info)` and `var(--color-warning)` (`StatusPage.tsx:16-17`), and its gridlines are border tokens. The light info and warning colors are 5.9:1 and 5.4:1 on bg-tertiary, the chart's background.
- `components/CodeEditor.tsx` keeps hex colors in its 2 editor themes (g03).

### Section lines (AC-G1 to AC-G5)

- Today every line in the app is `--color-border-subtle` (white at 6%, a 1.12:1 ratio). The resize handles draw 18% white at opacity 0.78, and at 134e5f3 they're 0 px wide (AC-XE3). So the sections run into each other.
- g01 adds `--color-border-section` to both blocks with the rest of the token set (AC-G1). g02 swaps `border-[var(--color-border-subtle)]` for `border-[var(--color-border-section)]` at each section line. No new class.
  - `Header.tsx`: the `<header>` (`border-b`, line 153 at 134e5f3).
  - `RoomSessionPage.tsx`: the room closed, reconnecting and waiting banners (153, 170, 204).
  - `ProblemsPage.tsx`: the sticky filter bar (243). Today its `border-b` is only at 640 px and wider; it gets the section line at every width. The block under it (284) keeps `--color-border-subtle`.
  - `SolverPage.tsx`: the AI chat column (`border-l`, 475) and the phone action bar (`border-t`, 551).
  - `SolverPanelTabs.tsx`: the tab bar (39).
  - `HomePage.tsx`: the top bar (212).
  - `AccessGate.tsx`: the top bar (141).
  - `JoinPage.tsx`: the message rules (130, 159, 182) and the form column (223).
  - `Footer.tsx`: the link list (14).
  - `JoinFailurePage.tsx`, from a07, uses the Join page's layout. If it draws the Join page's rule above its message, that rule gets the section token too.
- Lines that stay inner (subtle or strong): the Solver toolbar, the Results tab bar, the AI panel's header and input row, the problem panel's Constraints, hint and Solution rules, the test case rules, the problem row dividers, the phone block under the Problems filter bar, dialog rows, Status cards, menus and notices.
- Resize handles: e01 makes each handle 4 px with a 1 px `::before` line. That line gets stronger on `:hover`, `:focus-visible` and `[data-separator="active"]`, and the handle has its focus outline. e01 draws every handle color as `color-mix` of `--color-accent` and keeps today's resting line, the accent at 18% at opacity 0.78, about 14% in effect. This task sets the resting line to `background: var(--color-border-section); opacity: 1`. If the resting line kept 0.78, the computed color would read 14% while the line showed about 11%. Keep e01's sizes, selectors and states.

### Editor (AC-G15 to AC-G17)

- `CodeEditor.tsx`: `handleBeforeMount` defines both themes. The `theme` prop is `theme === "light" ? "codeshare-light" : "codeshare-dark"`, from `useTheme()`. `@monaco-editor/react` calls `monaco.editor.setTheme` when the prop changes. `setTheme` is global, and there is only 1 editor. The same store sets the root attribute, so the remote cursor CSS and the editor background switch together.
- Export both color maps next to e02's export. Keep e02's hex rule.
- `codeshare-light`: `base: "vs"`, `inherit: true`.
  - Rules: keyword `7A4F0E`, string `2F6B4F`, function `1F5A96`, comment `6E6E78` (italic), number `8A4B1F`, operator `52525B`, type `1F5A96`, variable `18181B`. These are 5.0:1 to 17.7:1 on white.
  - The 3 translucent colors follow e02's rule (AC-L31), derived with e02's helper from `editor.foreground`: `#18181B` plus alpha `1F` for the selection and the input border, and plus `0F` for the widget border.
  - Colors: `editor.background` `#FFFFFF`, `editor.foreground` `#18181B`, `editorCursor.foreground` `#18181B`, `editor.selectionBackground` `#18181B1F`, `editor.lineHighlightBackground` `#FAFAFA`, `editorLineNumber.foreground` `#8A8A93` (3.4:1), `editorLineNumber.activeForeground` `#52525B`, `editorGutter.background` `#FFFFFF`, `editorWidget.background` `#FAFAFA`, `editorWidget.border` `#18181B0F`, `input.background` `#FAFAFA`, `input.border` `#18181B1F`, `scrollbar.shadow` `#00000000`, `editorScrollbar.background` `#FFFFFF00`.
  - The keys are the same as in `codeshare-dark`.

### The toggle (AC-G18 to AC-G22)

- `components/ThemeToggle.tsx` (new) is a `<button type="button">`:
  - It uses `ICON_BUTTON_CLASS` from `lib/iconButton.ts` (R-18), plus the header's nav text colors.
  - It has `aria-label="Dark mode"`, `title="Dark mode"` and `aria-pressed={theme === "dark"}`.
  - Its icon is lucide's `Moon` or `Sun` at size 14, with `aria-hidden`.
  - `onClick` calls `toggleTheme`.
- `Header.tsx`, full header: the toggle sits in the nav group, right before the "?" Help button.
  - The investigation measured what the full header needs with names at 0 px and the badges whole: 715 px in Collaboration rooms and 1095 px for the interviewer with the AI off. A 24 px button and a 20 px gap add 44 px, which leaves the menu header widths of 840 and 1280 px in place.
  - Names get about 44 px shorter. AC-H3e's ellipsis covers that.
- `Header.tsx`, menu header: the menu items get `{ label: "Dark mode", checked: theme === "dark", onSelect: toggleTheme, testId: "theme-menu-item" }` as the last entry.
- `HeaderMenu.tsx`:
  - `HeaderMenuItem` gets an optional `checked?: boolean`.
  - An item with `checked` renders `role="menuitemcheckbox"` and `aria-checked`, with lucide's `Check` (`aria-hidden`) while checked. It has the same classes as the other items, `shrink-0` included.
  - Its click calls `onSelect` and doesn't close the menu.
  - The item query for the first focus, the arrow keys, and b03's Home and End becomes `[role='menuitem'], [role='menuitemcheckbox']`.
- `HomePage.tsx`: the toggle sits at the end of the top bar's flex row (`ml-auto`).
- No toggle elsewhere (AC-G20). Pages without a toggle still switch live, because `startTheme()` listens from `main.tsx`.

## Test notes

R-12 applies to every existing assertion named here. R-17 applies to every color, size and computed style criterion.

### Theme tokens and mechanism (g01)

- Unit tests:
  - `themeContrast.test.ts` gets a parser for the `@theme { … }` block and the `:root[data-theme="light"] { … }` block, and runs its checks with `describe.each` over the 2 (AC-G11). Its 4 existing checks keep their assertions.
  - `presenceColor.test.ts`, `difficultyTag.test.tsx` and `baseStyles.test.ts` keep reading the first declaration, the dark one, and need no change.
  - A new test for the theme module: the stored choice, an invalid value, no `matchMedia`, a `matchMedia` that throws, storage that throws on get and on set, a device change with and without a choice, and the meta and attribute.
  - A test that runs the text of `public/theme-init-v1.js` in jsdom for each case. It checks that the script uses the same key, query and 2 meta colors as `lib/theme.ts`.
  - The section line token's values and ratios (AC-G1), next to the contrast test.
  - The hard-coded color guard (AC-G13). For Tailwind palette classes, reuse `NAMED_COLOR` from `difficultyTag.test.tsx:221`. Match CSS color names in declaration values only (`.remote-cursor-label` has `white-space: nowrap`). Read the rules inside `@layer components` too (b01).
  - The theme script's name and content hash (Design, File name).
  - The `index.html` inline script and CSP check (AC-G9), in the AC-XC11 guard test from c01.
- `matchMedia` mocks: 16 client test files mock `matchMedia`. Most return false for `(prefers-color-scheme: light)`. The mocks in `problemFiltersEdgeCases.test.tsx` and `cleanupC1Problems.test.tsx` return `isPhone` for every query, so those tests resolve to light in phone mode. No assertion there depends on the theme, so leave the mocks as they are.
- Browser tests, in a new `e2e/tests/140-theme.spec.ts`:
  - First paint (AC-G6): route `**/src/main.tsx` and hold it, `goto` with `waitUntil: "commit"`, and poll for `data-theme` and the meta content while `#root` is still empty, because `commit` returns before the head is parsed. Don't use `waitUntil: "domcontentloaded"`: the held module script blocks that event. Then release the route. The suite runs on the Vite dev server, which injects CSS from JavaScript, so the computed background can only be read after the load.
  - Device changes (AC-G7), storage that throws through `addInitScript` on Home (AC-G8; on the Solver, `useLayoutState.ts:41-49` logs a storage warning by design), dark computed colors (AC-G13), token values through `getComputedStyle(document.documentElement).getPropertyValue` (AC-G10), `color-scheme` and the meta (AC-G12), and light surfaces (AC-G14).
  - Seed the stored choice with `addInitScript` before navigation, because there's no toggle yet.
  - Add 1 shared helper to `e2e/support/app.ts` that opens a page in a given theme (for example `openThemedPage(browser, theme)`). g02, g03 and g04 use it and don't edit `app.ts`.
- `e2e/playwright.config.ts`: `colorScheme: "dark"` in the project's `use` (R-28). Some specs open pages with `browser.newPage()` or `browser.newContext()`, for example `00-room-lifecycle.spec.ts` and `openSessionPage` in `e2e/support/app.ts`. Confirm with 1 assertion that those pages also get the dark scheme. If they don't, pass `colorScheme: "dark"` where the helper creates them.
- Before and after the change, compare screenshots locally in dark at 375 and 1280 px: Home, Join, Problems, the Solver in both room types, and the Leave, Share, Help and Import dialogs. Keep the screenshots out of the repository. The only expected change is the dialog background (AC-G13).

### Section lines (g02)

- Component tests for the class of the reconnecting and room closed banners (AC-G2).
- A new `e2e/tests/141-section-lines.spec.ts` for both themes, seeded through storage with g01's helper:
  - Create 1 Collaboration room and 1 interview room, and resize each through 1280 by 800 and 375 by 800.
  - Read the borders listed in AC-G2, AC-G4 and AC-G5, and the handle `::before` lines through `getComputedStyle(element, "::before")` (AC-G3).
  - For AC-G3, focus each handle by keyboard to read the bright state.
  - Show the invite code page by routing `/api/access/session`.
  - Show the Join page's room not found screen with an unknown room code.

### Editor (g03)

- Unit: the AC-L31 hex test covers both exported maps and their keys, plus the light contrast check.
- `utils/mockMonacoEditor.tsx` needs to record the `theme` prop it gets. Then a component test checks the theme name at mount and after `setTheme`.
- A new `e2e/tests/142-editor-theme.spec.ts` for AC-G15 to AC-G17, with g01's helper. AC-G17 needs 2 browser contexts in light mode, with the partner typing and selecting text.

### The toggle (g04)

- Component tests:
  - The full header and the menu header with the `matchMedia` mocks of `roomNav.test.tsx`: name, `aria-pressed`, `aria-checked`, the menu staying open, the arrow keys, Home and End.
  - Home.
  - No socket emit on a toggle, with the mock socket.
  - `iconButtonLabels.test.tsx`: add `[role="menuitemcheckbox"]` to its control selector. That's a helper change.
- Browser tests, in a new `e2e/tests/143-theme-toggle.spec.ts`: AC-G18 to AC-G20 and AC-G22, with the reload, the 2 contexts and g01's helper.
- b03's header spec: add the theme toggle to the AC-H3f item list (AC-G21), and run the AC-H3d, AC-H3e and AC-H3f checks with the toggle in every state they check, the disconnected state included. AC-H3d's item query includes `[role='menuitemcheckbox']`. Run f02's ended-state checks (AC-M16e) with the toggle too. Add it to the AC-L22a size checks from b04 (AC-G18).
- If any of these checks fails at any width with the toggle, stop: write the measured width of each header item at that width to `docs/longrun/live-test-fixes/blocked/g04-theme-toggle.md` for the owner, and don't move the widths, change the gaps or font sizes, hide more text, or move the toggle.
