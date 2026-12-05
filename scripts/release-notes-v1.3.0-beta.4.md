# Pigeonhole v1.3.0-beta.4

A stabilization pass over the 1.3.0 line — and it found one real gap:
**the keyboard**. The shortcuts table promised `Ctrl+H`, `Ctrl+Shift+T`,
`Ctrl+Shift+N`, `Ctrl+Shift+L` and `Ctrl+PageUp`/`Ctrl+PageDown`, but
inside a web page those keys fell through to the guest. Only `Ctrl+K` and
`Ctrl+P` were mapped on the guest side, so the history manager's own
shortcut was dead exactly where you spend your time.

Guest pages now honor the full advertised keyboard surface, matching the
keys Chrome itself reserves at the browser level. Shifted combos are
matched before their plain counterparts, so `Ctrl+Shift+T` reopens a
closed tab instead of opening a new one. `Ctrl+B` stays shell-only on
purpose — pages keep it for text-editor bold.

The 1.3.0 line so far (all shipped on the beta channel):
- `Ctrl+P` workspace quick switcher + sidebar paging hint (beta.10)
- Per-workspace user-agent override (beta.1)
- Per-workspace history manager — search, per-entry delete, range clears (beta.2)
- Light theme — System / Dark / Light, follows your OS live (beta.3)
- Guest-page keyboard parity for every advertised shortcut (beta.4)

**Quality:** twelve E2E suites green — 281 checks (keyboard tripwires
added to the history and quick-switcher suites).

**Install:** extract the zip and run `Pigeonhole.exe`. The 1.3.0 line is
feature-complete and stabilizing; the stable promotion follows once the
beta has soaked.
