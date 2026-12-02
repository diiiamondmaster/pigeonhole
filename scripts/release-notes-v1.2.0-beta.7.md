# Pigeonhole v1.2.0-beta.7

**The "no silent failures in settings" release.** First autonomous
maintenance pass: a validation bug fixed, tooling cleaned up, docs synced
with what actually shipped. All shipped E2E suites re-verified green on
this exact tree (44 + 31 + 22 + 8 checks).

## Fixed

- **Per-site Ad Shield rules no longer fail silently.** A site rule whose
  origin did not parse was quietly discarded - the UI acted like it saved,
  nothing was stored. Malformed origins now get a clear rejection, and
  accepted origins are normalized (path/query stripped, host punycoded)
  before they reach the store.
- `scripts/boot-probe.mjs` finds the repo from its own location instead of
  a hardcoded machine path.
- Removed the committed-but-empty `scripts/quick-ipc-check.mjs` stub.

## Docs

- Roadmap synced with the shipped 1.2 line: exit-IP connection test marked
  shipped, extension lineup corrected (Ad Shield in, History Guard out),
  genuinely planned items (duplicate-IP warning, sidebar status dots) listed.

## Download

Grab **`Pigeonhole-1.2.0-beta.7-win-x64.zip`** below - just the runnable
files (stock Electron runtime with the app packed as `resources/app.asar`,
`Pigeonhole.exe` carrying the amber mark). Extract anywhere user-writable
and run **`Pigeonhole.exe`**. No installer, no git, no admin rights; your
data lives in `%APPDATA%/Pigeonhole` and is never touched by updates.

The build is unsigned, so Windows SmartScreen may ask: *More info* ->
*Run anyway*.
