# Pigeonhole v1.3.0-beta.5

A light-theme completeness sweep over beta.3's var-ification.

Every chrome color was audited surface by surface, and a handful of
dark-palette literals had survived: the drag-to-reorder ghost tile carried
a duplicate box-shadow that overrode the themed one, the danger button's
border and the workspace health / status dot glows were hardcoded to the
dark hues. In light mode those spots rendered slightly off colors.

They all read themed custom properties now (`--danger-line`,
`--success-line`), verified in both directions by computed-style probes
in the theme suite.

Kept as designed: dark modal scrims, the near-black lock screen, and the
white loading background behind pages.

The 1.3.0 line so far (all shipped on the beta channel):
- `Ctrl+P` workspace quick switcher + sidebar paging hint (beta.10)
- Per-workspace user-agent override (beta.1)
- Per-workspace history manager — search, per-entry delete, range clears (beta.2)
- Light theme — System / Dark / Light, follows your OS live (beta.3)
- Guest-page keyboard parity for every advertised shortcut (beta.4)
- Light-theme completeness sweep (beta.5)

**Quality:** twelve E2E suites green — 285 checks (theme suite 20 -> 24).

**Install:** extract the zip and run `Pigeonhole.exe`. The 1.3.0 line is
feature-complete and stabilizing; the stable promotion follows once the
beta has soaked.
