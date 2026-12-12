# Pigeonhole v1.4.1-beta.6 — the reload feedback is frame-independent

Sixth beta cut of the 1.4.1 line (carries the lazy wake from beta.1,
the drag-engine pass from beta.2, the reopen/move pinned-block fixes
from beta.3, the overflowed-strip fixes from beta.4, the
create-vs-wake fix from beta.5 and the v1.4.0 CJK font kit).

## The reload feedback is frame-independent

The reload button always reports a click — the icon spins for a beat —
so the button never FEELS dead on a fast or cached reload. But the spin
class was applied on the next rendered frame (`requestAnimationFrame`),
and Chromium pauses rAF on occluded and backgrounded windows: on
exactly the slow/hidden windows the feedback exists for, the click
could stay invisible — "the reload button does not work" again, the
very complaint the spin was built to answer.

- **The spin class is applied synchronously** and the animation
  restarts with a forced reflow (the canonical restart pattern):
  click feedback no longer depends on frame timing at all.
- **Caught by the gate:** the uifix suite's click-feedback check (U4)
  reads the button state in the same tick as the click — exactly the
  no-frame condition — and went red on this build before the fix.

Verified against the running app: the full gate — sixteen suites, 397
checks, green — before and after the fix.

## Also in this build

- **The lazy wake (beta.1):** only the tab you return to re-attaches
  when a slept workspace wakes; the rest attach on first activation.
- **The drag-engine pass (beta.2):** drop-at-end works, pins reorder
  only among themselves, middle-click no longer closes a pin, a release
  outside the strip ends the drag cleanly.
- **The reopen/move pass (beta.3):** a closed pin reopens pinned, in
  its old spot; menu moves clamp at the pinned-block boundary.
- **The overflowed-strip pass (beta.4):** the strip keeps its scroll
  position across renders, switching scrolls the new active tab into
  view, and the wheel scrolls the strip horizontally.
- **Create keeps the lazy wake (beta.5):** opening a tab attaches only
  the new tab's renderer; suspended siblings stay asleep.
- **The v1.4.0 stable work:** the CJK font kit (Noto Sans SC + a hangul
  slice, served from `phfont://`) — Chinese, Japanese and Korean text
  renders even on fontless Windows images.

---

Beta channel: prerelease builds of the next line. The stable release
(v1.4.1) is separate and stays put — beta builds are for trying changes
early; they reload pages like any browser and never touch your
identities or settings.
