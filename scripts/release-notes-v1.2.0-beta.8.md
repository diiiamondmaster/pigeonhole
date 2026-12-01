Pigeonhole v1.2.0-beta.8 — the "two identities should not share one IP" release

Second autonomous maintenance pass on the beta channel. This one ships the roadmap's duplicate-exit warning, fixes a real lock-screen bug, and brings the LAN-sync E2E suite up to the protocol that actually shipped.

New

- Duplicate-exit warning. Two workspaces exiting through the same address share one public IP — which defeats identity separation. The pool already avoided handing out doubles (it shares an exit only as a last resort), but nothing told you when it happened. Now:
  - workspace settings shows a warning pill naming the other workspace and the shared address, live — it updates when an auto exit lands or rotates;
  - typing a custom proxy whose address another workspace already exits through (pool-routed ones included) flags it while you type;
  - the sidebar marks shared-exit tiles with a small amber dot, and the tooltip says who shares the exit;
  - nothing rotates automatically — you may have a reason, and swapping an exit under a logged-in account would break it. The warning just says it.

Fixed

- The lock screen said "Wrong PIN" for your correct PIN. After one wrong attempt, the brute-force backoff refuses every entry for a wait (1s, 2s, 4s...) — including the right PIN — but the lock screen only ever printed "Wrong PIN". It now shows "Too many attempts — wait Ns" while the backoff runs.

Tests

- Six E2E suites green on this tree: beta.6 (44), extensions (31), beta.10 (22), inject (8), beta.7 features (37), duplicate-exit (14) — 156 checks. The beta.7 suite now honors the PIN backoff and its LAN-sync section tests the decision-driven protocol (an unsolicited bundle changes nothing; a sync-request returns the full bundle) instead of the retired auto-merge model.

Windows x64: unzip and run Pigeonhole.exe — no installer, no dependencies. Your data stays in %APPDATA%/Pigeonhole.
