# Minor findings

## t04-routes-shell (#38)
- `apps/client/src/components/SkipLink.tsx:5`: call `event.preventDefault()` before the main check, so the link never adds `#main` to the URL on screens without a main element.
- `apps/client/src/__tests__/skipLink.test.tsx:12`: start the first main with `tabIndex={0}` and assert it's still "0" after the click, so the keep-existing check can fail.
