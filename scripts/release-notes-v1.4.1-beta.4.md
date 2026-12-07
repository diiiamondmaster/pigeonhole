# Pigeonhole v1.4.1-beta.4 — an overflowed tab strip stays sane

Fourth beta cut of the 1.4.1 line (carries the lazy wake from beta.1,
the drag-engine pass from beta.2, the reopen/move pinned-block fixes
from beta.3 and the v1.4.0 CJK font kit).

## The overflowed strip keeps its place

The tab strip rebuilds itself on every render — favicons, page titles
and loading spinners all repaint it — and every rebuild reset its
scroll position to the far left. With more tabs than fit, the strip
kept snapping back to the start while you were reading tabs further
right. Three fixes, one theme:

- **The scroll position survives every render.** A plain repaint (a
  background title update, a favicon landing) restores the exact scroll
  you had; nothing yanks the strip to its start anymore.
- **Switching to a tab scrolls it into view.** Ctrl+Tab cycles,
  closed-tab reopens, close-shifts and workspace switches could all
  land on an active tab scrolled out of sight — the active tab is now
  always revealed when it changes, so the keyboard paths are never
  invisible.
- **The mouse wheel scrolls the strip.** The scrollbar is hidden by
  design and tabs shrink only to a 52px floor, so a mouse user had no
  way at all to reach the overflowed tabs. A vertical wheel notch now
  scrolls the tabs horizontally (Edge parity). Guests never see this:
  the handler lives in the app UI document, and the injected
  ctrl+wheel zoom script is guest-only.

Verified against the running app: the wssync suite grew to 45 checks
(a 30-tab lazy-mounted workspace overflows the strip; scroll survival,
into-view activation, wheel scrolling and the three source tripwires),
inside the full gate — sixteen suites, 404 checks, green.

## Also in this build

- **The lazy wake (beta.1):** only the tab you return to re-attaches
  when a slept workspace wakes; the rest attach on first activation.
- **The drag-engine pass (beta.2):** drop-at-end works, pins reorder
  only among themselves, middle-click no longer closes a pin, a release
  outside the strip ends the drag cleanly.
- **The reopen/move pass (beta.3):** a closed pin reopens pinned, in
  its old spot; menu moves clamp at the pinned-block boundary.
- **The v1.4.0 stable work:** the CJK font kit (Noto Sans SC + a hangul
  slice, served from `phfont://`) — Chinese, Japanese and Korean text
  renders even on fontless Windows images.

---

Beta channel: prerelease builds of the next line. The stable release
(v1.4.0) is separate and stays put — beta builds are for trying changes
early; they reload pages like any browser and never touch your
identities or settings.
