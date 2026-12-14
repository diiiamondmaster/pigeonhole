Pigeonhole v1.4.2-beta.4 (beta channel)

Duplicate tab - the one Chrome tab action identity workspaces actually need.

- Right-click a tab in the strip and pick Duplicate tab: a second live copy
  of the same page opens under the SAME identity - its cookies, storage and
  proxy route apply - as a fresh webview, so isolation stays per-tab. The
  duplicate carries the source's URL and pin state, lands immediately to
  its right, takes focus, and starts unmuted. Duplicating a pin keeps the
  pin next to the source with the pins-first order intact.
- The regression gate moves 470 -> 500 checks: rebuilt after a full sandbox
  recycle with a full triage (19 suites; test-autofill stays excluded while
  its sandbox segfault is diagnosed) plus the new W21 block (7 checks) that
  drives the duplicate through a real right-click end-to-end. The gate
  state now lives in-repo (docs/BACKLOG.md) so recycles stop erasing it.
- Test hardening: the e2e suite's C2 right-click no longer races the strip
  repaint / toasts under load.

Runnable build: Pigeonhole-1.4.2-beta.4-win-x64.zip - extract and run, no
installer, no git required. The stable channel (v1.4.2) is untouched.
