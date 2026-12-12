# Minor findings

## t04-routes-shell (#38)
- `apps/client/src/components/SkipLink.tsx:5`: call `event.preventDefault()` before the main check, so the link never adds `#main` to the URL on screens without a main element.
- `apps/client/src/__tests__/skipLink.test.tsx:12`: start the first main with `tabIndex={0}` and assert it's still "0" after the click, so the keep-existing check can fail.

## t03-forms (#40)
- `apps/client/src/pages/HomePage.tsx:114`: the error says "Enter the 6-letter room code.", but codes include digits. Change it to "Enter the 6-character room code." and update the 2 assertions in `homePageFormEdgeCases.test.tsx`.
- `apps/client/src/pages/HomePage.tsx:79` and `JoinPage.tsx:59-60`: a repeated submit with the same error isn't announced again. Remount the alert on each failed submit, for example with a submit counter as its key.

## t05-base-styles (#41)
- `apps/client/src/index.css:71`: the focus rule is now in the base layer, so a Tailwind `outline-none` on an input would hide the focus ring. Add a test that scans the client `.tsx` sources for `outline-none`, `outline-hidden` and `focus:outline-*`, or keep the rule unlayered.
- `apps/client/src/index.css:78`: `min-height` doesn't apply to inline links. Say in the rule's comment that links inside a sentence are exempt and that standalone links need a block, flex or inline-flex display.
