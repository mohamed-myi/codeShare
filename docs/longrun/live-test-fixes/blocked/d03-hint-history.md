# d03-hint-history: blocked on a locked browser test

PR #98's CI `Browser tests` job fails on `e2e/tests/52-hint-history.spec.ts` (locked). I reproduced it locally with PostgreSQL 16.

## What fails

The first stored hint passes every check: the tab moves, the hint is announced once from a visible polite region, and it shows as "Hint 1". The second `requestFromCodeTab` (line 204) then fails at line 158: `hint-consent-card` never shows for Bob.

The failure screenshot of Alice's page shows the server's rejection toast: "Please wait a few seconds before requesting another hint." (`cooldown_active`).

## Why

- `ROOM_HINT_COOLDOWN_MS` is 1000 in `e2e/playwright.config.ts`, and the cooldown runs from the previous *request* (`models/hintRequests.ts`).
- The test clicks Request Hint again as soon as the button is enabled. The client never disables the button for the cooldown (no spec criterion asks it to, and room state doesn't carry the cooldown). On a fast machine the first approve, delivery and assertions finish in under 1 s, so the second request is rejected.
- The comment "Second stored hint, after the cooldown" says the test meant to wait, but nothing in it waits for the cooldown.

## Needs one of

1. A change to the locked test: wait past the cooldown before the second request, e.g. `await page.waitForTimeout(1_100)`, or poll `request-hint-button` clicks until the consent card shows. This is the smallest fix.
2. A spec change: a new criterion that Request Hint stays disabled during the requester's cooldown, with the cooldown end sent to the client. That is new scope beyond d03.

## Unrelated failure in the same job

`e2e/tests/83-problems-list-layout.spec.ts` AC-L14 ("opening Filters at 375 px after a scroll keeps the list in place") fails with `Expected: <= 55.390625, Received: 56`. It fails the same way on `origin/longrun/live-test-fixes/main` locally (reproduced 3 of 3), and this PR doesn't touch the problems page.
