# Pigeonhole v1.4.1-beta.2 — the tab strip drag engine gets it right

Second beta cut of the 1.4.1 line (carries the lazy wake from beta.1 and
the v1.4.0 CJK font kit).

## Tab dragging: two real bugs fixed, one protection added

A triage pass over the tab strip found that drag reorder - the gesture
you use every day - had two genuine bugs and one sharp edge:

- **Dragging a tab to the end of the strip never worked.** The
  drop-at-end logic compared the dragged tab against the strip's last
  element child - which is the new-tab *button*, so the check could
  never match. The right half of the last tab was a dead drop zone.
  A pinned tab could not move right within its block at all.
- **Dragging ignored pinned tabs.** A pinned tab (the compact
  favicon-only kind) could be dragged out of the pinned block and
  scattered mid-strip, an unpinned tab could drop inside the block, and
  the stored order kept whatever mess resulted - so the pins-first
  layout broke across restarts. Pins now reorder only among themselves,
  unpinned tabs park after the last pin (Chrome parity), and the model
  always stores pins first.
- **Middle-click no longer closes a pinned tab.** A pin means keep:
  unpin first, or use the tab's context menu. Middle-click still closes
  unpinned tabs exactly as before.
- **A release outside the strip ends the drag cleanly.** The
  move/release listeners live on the window now, so dropping over the
  sidebar or the page area finishes the drag instead of leaving text
  selection frozen.

Verified with real CDP mouse drags against the live strip: the wssync
suite grew to 31 checks (drop-at-end, pin-block integrity, clamp,
middle-click protection, off-strip release), inside the full gate -
sixteen suites, 390 checks, green.

## Also in this build

- **The lazy wake (beta.1):** only the tab you return to re-attaches
  when a slept workspace wakes; the rest attach on first activation.
- **The v1.4.0 stable work:** the CJK font kit (Noto Sans SC + a hangul
  slice, served from `phfont://`) - Chinese, Japanese and Korean text
  renders even on fontless Windows images.

---

Beta channel: prerelease builds of the next line. The stable release
(v1.4.0) is separate and stays put - beta builds are for trying changes
early; they reload pages like any browser and never touch your
identities or settings.
