# Pigeonhole dev state — BACKLOG + regression-gate GATE STATE

Maintained by the autonomous dev runs. **Recycle-proof since run 39**: the
sandbox periodically wipes `/home/z/my-project/scripts/` back to its seed;
this in-repo copy is the recovery source (the maintainer-side
`scripts/BACKLOG.md` mirrors it). If you are an autonomous run recovering
from a recycle: trust this file + GitHub truth (releases, tags, CHANGELOG),
rebuild the local state files, force-sync the repo, and re-create
`scripts/run-gate.sh` from the GATE STATE below.

## GATE STATE (authoritative — rebuild run-gate.sh from this)

Baseline: **19 suites / 500 checks**, rebuilt run 39 after recycle #12 (run
38's rebuilt gate state was wiped with the rest of the sandbox scripts; this
list is the re-baseline from a full triage, stricter than the old 18-suite
one). `test-autofill` stays excluded (sandbox segfault, under diagnosis
since run 38).

Suites and per-suite checks (all green @ v1.4.2-beta.4):

| suite | checks | | suite | checks |
|---|---|---|---|---|
| e2e-suite.mjs | 43 | | test-history.mjs | 26 |
| e2e-v105.mjs | 20 | | test-extensions.mjs | 31 |
| test-lansync.mjs | 45 | | test-cjkfonts.mjs | 29 |
| test-wsswitch.mjs | 57 | | test-dots.mjs | 20 |
| test-wssync.mjs | 51 | | test-pool.mjs | 27 |
| test-vault.mjs | 15 | | test-pool2.mjs | 21 |
| test-updater.mjs | 28 | | test-rupool.mjs | 15 |
| test-ua.mjs | 21 | | test-inject.mjs | 8 |
| test-theme.mjs | 24 | | test-proxy-e2e.mjs | 5 |
| test-dupes.mjs | 14 | | | |

Excluded, with reasons: `test-autofill` (segfault), `pool-fakes-standalone`
(hangs headless — lab harness), `test-protocol.js` + `final-state-check`
(broken legacy), `check-modal-scroll` (no check counters), `test-beta6/7/8/9/10`
(historical), boot probes (BOOT-PERF closed run 34).

Gate runner: `/home/z/my-project/scripts/run-gate.sh` — Xvfb on :96/:98/:99
(e2e-suite pins :99, e2e-v105 :98, the rest :96), flock-guarded, per-suite
timeout 240s, `PH_EXPECT_CHECKS=500`. When a suite grows, bump EXPECT and
update this table in the same commit.

## BACKLOG

- [done] run 39: duplicate tab — Chrome-parity menu action, W21 (v1.4.2-beta.4)
- [done] run 39: e2e C2 right-click stabilization (was flaky under load)
- [done] run 39: gate re-baselined 19 suites / 500 checks + this file committed in-repo
- [todo] "Mute other tabs" in the tab menu — the Chrome-parity complement to
  W19's per-tab mute
- [todo] diagnose the test-autofill sandbox segfault, bring it back to the gate
- [todo] double-click on empty tab-strip space opens a new tab (Chrome parity, minor)
- [idea] address-bar Ctrl+Enter .com completion; guest context-menu "Open
  image in workspace" to mirror the link send
