# Pigeonhole v1.3.0-beta.6

A mouse-input parity pass, and it found a dead gesture: **ctrl+wheel
zoom**. The keyboard path (`Ctrl+=` / `Ctrl+-` / `Ctrl+0`) worked, but
rolling the wheel with ctrl held inside a web page did nothing at all -
the wheel event just scrolled the page.

The gesture is now captured where it can be cancelled: a tiny injected
script stops the scroll and skips events a page widget already handles
(a map keeps its own zoom instead of double-zooming), then the zoom
routes through the same per-tab pipeline as the keyboard path, so the
factor, its persistence and the UI stay in sync. Wheel-up zooms in,
wheel-down out (Chrome parity), and a smooth wheel burst counts as one
step, not thirty.

Wheel and click activity also feed the idle lock the same way guest key
presses do, so in environments without an OS idle clock, scrolling a
long article no longer counts as being away.

The 1.3.0 line so far (all shipped on the beta channel):
- `Ctrl+P` workspace quick switcher + sidebar paging hint (beta.10)
- Per-workspace user-agent override (beta.1)
- Per-workspace history manager — search, per-entry delete, range clears (beta.2)
- Light theme — System / Dark / Light, follows your OS live (beta.3)
- Guest-page keyboard parity for every advertised shortcut (beta.4)
- Light-theme completeness sweep (beta.5)
- Ctrl+wheel page zoom + guest mouse activity feed (beta.6)

**Quality:** twelve E2E suites green — 292 checks (quick-switcher suite
23 -> 30, driving real wheel input through the guest contents).

**Install:** extract the zip and run `Pigeonhole.exe`. The 1.3.0 line is
feature-complete and stabilizing; the stable promotion follows once the
beta has soaked.
