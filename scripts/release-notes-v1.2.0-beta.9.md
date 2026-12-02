Pigeonhole 1.2.0-beta.9 - the "sidebar can tell you how your routes are doing" release.

Third autonomous maintenance pass on the 1.2 line. Two features, zero regressions: all eight E2E suites green (191 checks).

ADDED

- Sidebar proxy-health status dots. Every workspace tile quietly shows the state of its route:
    green  = verified healthy exit (tooltip names country + measured latency)
    gray   = direct connection (traffic leaves under your real IP)
    red    = the exit stopped answering; the pool is already finding a replacement
  The amber shared-exit dot from beta.8 wins when both would apply (one dot per tile); the tooltip always carries both lines. Custom proxies outside the pool stay green with an honest "not monitored" tooltip, and a still-booting pool claims nothing. Dots refresh on renders, on the pool's own sweep/rotation events, and on a slow fallback interval - a route can die and heal without any UI action.

- Vault import (JSON). The counterpart to the vault export: pick a vault-export file and it merges into the workspaces it names, with the guards plain-text secrets deserve:
    - identities are only filled when EMPTY - a live identity is never overwritten
    - accounts upsert per origin + email (re-import rotates the password, no duplicates)
    - password-less entries are skipped - an empty string can never clobber a stored secret
    - unknown workspace names are counted in the report, not guessed at
  Find it next to Export in the vault header.

TESTS

- New test-dots suite (20 checks): census verdicts, dot classes + honest tooltips, the amber-wins rule, and the full kill-then-revive lifecycle (all exits dead = red with no lying swap while the pool is empty; revived = green again).
- New test-vault suite (15 checks): match-and-fill, skip-live-identity, upsert-rotates, unknown names, the empty-password guard, rejection of non-vault JSON, secret round-trip, and the Import button living next to Export.

FILES

Pigeonhole-1.2.0-beta.9-win-x64.zip - unzip anywhere and run Pigeonhole.exe. Portable; nothing installs, no admin rights needed. Existing workspaces carry over automatically.

Beta channel note: this prerelease replaces 1.2.0-beta.8 (deleted, one live beta at a time). The stable channel stays v1.1.0 until the 1.2 line finishes its soak.
