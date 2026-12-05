# Pigeonhole v1.3.0-beta.3

The fourth and last planned 1.3.0 item: **a light theme**. Settings →
Appearance → Color scheme picks **System**, **Dark** or **Light** — System
follows your OS and flips live, mid-session. Dark stays the default, so
nothing changes for existing users until they opt in.

The light mode re-tunes the whole design system: warm paper surfaces, a
darkened amber accent for contrast, lighter shadows, and per-workspace
tiles that keep their hue on light backgrounds. Every previously hardcoded
color moved into custom properties, so the sidebar, modals, dock panels,
scrollbars, the new tab page and even the offline error page all follow
the setting. Pages on the web are never recolored.

Also in the 1.3.0 line so far (all shipped on the beta channel):
- `Ctrl+P` workspace quick switcher + sidebar paging hint (beta.10)
- Per-workspace user-agent override (beta.1)
- Per-workspace history manager — search, per-entry delete, range clears (beta.2)

**Quality:** twelve E2E suites green — 277 checks (a new 20-check theme
suite included).

**Install:** extract the zip and run `Pigeonhole.exe`. The 1.3.0 line is
feature-complete; the stable promotion follows after the beta soaks.
