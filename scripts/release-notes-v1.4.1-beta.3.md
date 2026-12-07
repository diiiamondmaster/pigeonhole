# Pigeonhole v1.4.1-beta.3 — closed tabs come back as they were

Third beta cut of the 1.4.1 line (carries the lazy wake from beta.1, the
drag-engine pass from beta.2 and the v1.4.0 CJK font kit).

## Reopen + menu moves respect the pinned block

The drag engine got its correctness pass in beta.2. Two reorder paths
could still break the pinned-tabs layout, and both are fixed here:

- **Reopening a closed pinned tab lost the pin.** The recently-closed
  stack stored `pinned` on every entry - and never read it.
  Ctrl+Shift+T (and the tab menu's Reopen entries) brought a closed pin
  back as a plain unpinned tab parked at the strip's end. Reopens now
  restore the pin AND the tab's original position; the untouched tabs
  keep theirs.
- **The tab menu's Move left/right could walk a tab across the pinned
  block boundary** - a pin into the unpinned tabs, an unpinned tab into
  the pin block - the same layout break the drag fixes protected. Moves
  now clamp at the boundary; a legal move inside the unpinned group
  still swaps, of course.
- **One invariant, enforced everywhere.** Drag finish, menu move and
  reopen all funnel through a single pins-first partition that keeps the
  stored order clean, so a restart always restores pins as a block at
  the strip's left.

Verified against the running app: the wssync suite grew to 38 checks
(pin reopens pinned inside the block, position parity for unpinned
reopens, boundary clamps in both directions, a legal in-group swap),
inside the full gate - sixteen suites, 397 checks, green.

## Also in this build

- **The lazy wake (beta.1):** only the tab you return to re-attaches
  when a slept workspace wakes; the rest attach on first activation.
- **The drag-engine pass (beta.2):** drop-at-end works, pins reorder
  only among themselves, middle-click no longer closes a pin, a release
  outside the strip ends the drag cleanly.
- **The v1.4.0 stable work:** the CJK font kit (Noto Sans SC + a hangul
  slice, served from `phfont://`) - Chinese, Japanese and Korean text
  renders even on fontless Windows images.

---

Beta channel: prerelease builds of the next line. The stable release
(v1.4.0) is separate and stays put - beta builds are for trying changes
early; they reload pages like any browser and never touch your
identities or settings.
