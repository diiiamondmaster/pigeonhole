# Pigeonhole v1.4.1-beta.1 — the wake is lazy now

The first beta cut of the 1.4.1 line, on top of the v1.4.0 stable work
(the CJK font kit, which this build carries too).

## Waking a slept workspace is no longer a spike

v1.3.0-beta.8 taught hidden workspaces to sleep: after five idle minutes
their webviews are torn down so the machine stops carrying pages you are
not looking at. But the first switch back rebuilt **every** tab's webview
in one go - a ten-tab workspace spawned ten guest renderers and started
ten page loads simultaneously. The machine that had just been un-burdened
took a wake-up spike, and the workspace took seconds to become
interactive.

The wake is lazy now:

- **Only the tab you return to re-attaches.** Every other tab stays
  suspended with its strip entry and attaches on its first activation -
  the same on-demand path background tab creation already used.
- **Nothing else changed about suspension.** Tab lists (urls, titles,
  favicons, pins) still survive untouched; pages still reload on
  re-attach; per-tab zoom is still preserved. A workspace you are
  actively using is never swept.
- **Background tab creation keeps its eager attach** (browser parity: a
  middle-click or Ctrl+click tab is meant to load ready).

Verified by the 24-check wssync suite (active-only wake asserted,
on-demand attach verified end-to-end) inside the full gate: sixteen
suites, 383 checks, green.

## Also in this build

- The v1.4.0 stable work: the CJK font kit (Noto Sans SC + a hangul
  slice, served from `phfont://`, tofu-probe-gated aliases) - Chinese,
  Japanese and Korean text renders even on fontless Windows images.

---

Beta channel: prerelease builds of the next line. The stable release
(v1.4.0) is separate and stays put - beta builds are for trying changes
early; they reload pages like any browser and never touch your
identities or settings.
