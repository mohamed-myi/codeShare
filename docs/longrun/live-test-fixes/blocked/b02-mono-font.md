# b02-mono-font blocked: locked Playwright check reads a hidden element

## What fails

`e2e/tests/80-css-foundations.spec.ts`, test "font-mono text on the Status page uses the app's
monospace stack" (line 212). After the Status tile check passes, it does:

```ts
const circuitName = page.getByLabel("Dependency circuits").locator("dt").first();
await expect(circuitName).toBeVisible();
```

The "Dependency circuits" `<dl>` sits inside the "Server details" `<details>` in
`apps/client/src/pages/StatusPage.tsx` (lines 187-233). That `<details>` is closed when the page
loads, so the `dt` is hidden and `toBeVisible()` times out:

```
Locator:  getByLabel('Dependency circuits').locator('dt').first()
Expected: visible
Received: hidden
  9 x locator resolved to <dt class="font-mono text-[var(--color-text-primary)]">judge0</dt>
  - unexpected value "hidden"
```

The font fix itself works. The spec doesn't ask for "Server details" to open by default (AC-L20
and AC-M2b treat it as a toggle), so changing the page to make the check pass would be out of scope.

## Fix needed in the locked file

Open the section before the circuit check, for example:

```ts
await page.getByText("Server details", { exact: true }).click();
const circuitName = page.getByLabel("Dependency circuits").locator("dt").first();
```

## State of the branch

- Commit 966ed9d: every `font-[var(--font-family-mono)]` replaced with `font-mono`, and
  `--font-mono: var(--font-family-mono);` added to `@theme`. `--font-family-mono` is unchanged.
- Before the change: 5 of the 6 AC-XB2 Playwright checks failed (only the token check passed).
- After the change: 7 of the 8 tests in 80-css-foundations.spec.ts pass. The only failure is the
  hidden `dt` above, and the Status tile check in that test now passes.
- I ran a temporary spec (not committed) that clicks "Server details" first. The circuit `dt` then
  computes `font-family: "JetBrains Mono", ui-monospace, monospace`, and the test passes.
- `pnpm typecheck`, `pnpm lint` and `pnpm test` pass (client 1471 tests, server 2090).
