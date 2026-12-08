# Pigeonhole v1.4.1-beta.5 — opening a tab never breaks the lazy wake

Fifth beta cut of the 1.4.1 line (carries the lazy wake from beta.1,
the drag-engine pass from beta.2, the reopen/move pinned-block fixes
from beta.3, the overflowed-strip fixes from beta.4 and the v1.4.0 CJK
font kit).

## New tabs keep the sleeping ones asleep

Hidden workspaces sleep to save memory, and waking one rebuilds only
the tab you return to. Creating a tab defeated that: `createTab` asked
for "attach everything missing", so the very first Ctrl+T in a freshly
restored workspace spawned EVERY suspended tab's guest renderer at once
— a memory spike right after the machine had just been un-burdened.

- **The new tab gets its renderer, nothing else does.** Suspended
  siblings stay asleep until you actually click them; the new tab keeps
  loading immediately (a background open too — browser parity).
- **Every create path is covered:** Ctrl+T / the new-tab button, the
  quick switcher, the wizard's "open inbox" background button, and
  guest `_blank` link opens.

Verified against the running app: the wssync suite grew to 51 checks
(13 model-only records, one guest baseline; active and background
creates attach exactly one guest each; suspended siblings still wake on
demand; two source tripwires), inside the full gate — sixteen suites,
410 checks, green.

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
- **The v1.4.0 stable work:** the CJK font kit (Noto Sans SC + a hangul
  slice, served from `phfont://`) — Chinese, Japanese and Korean text
  renders even on fontless Windows images.

---

Beta channel: prerelease builds of the next line. The stable release
(v1.4.0) is separate and stays put — beta builds are for trying changes
early; they reload pages like any browser and never touch your
identities or settings.
