# Pigeonhole v1.3.0-beta.7 — the owner-reported-bug release

Four fixes for problems you reported directly, each verified end-to-end against a live fake proxy pool (two new E2E suites, 38 checks):

## The error dialogs are dead

The boot-time and random **"A JavaScript error occurred in the main process"** popups (net::ERR_TUNNEL_CONNECTION_FAILED) came from response streams without `error` listeners — Node re-throws unlistened stream errors into the main process and Electron answered with a modal. The updater's GitHub checks, the pool's proxy probes and the exit-IP test now settle their promises cleanly, and a last-resort `uncaughtException`/`unhandledRejection` net logs to a bounded `pigeonhole-main-errors.log` beside your data instead of interrupting you. A dead tunnel is a failed probe, not a dialog.

## The reload system is complete

- The button always worked — but a fast or cached reload changed nothing on screen, so it read as dead. **The click now feeds back**: the icon spins and the tab shows its loading state from the very click.
- Lazily-suspended tabs are attached before reloading, so the button never silently does nothing.
- **Hard reload (bypass cache)** arrives: `Ctrl+Shift+R`, `Shift+F5`, the menu's "Reload (ignore cache)", or shift-click the reload button.

## The exit-status notifier reports every swap

Background workspace rotations were silent before — only the active workspace's swaps spoke. Every automatic replacement, upgrade or retirement now reports, naming the workspace when it is not the one on screen.

## Russian exits are banned from the free pool

Blacklisted candidates are never probed, never verified, never restored from the pool cache, and an exit already assigned from an earlier build is retired by the supervisor's first sweep and swapped for a clean one — without reloading your pages. (The list defaults to `RU` and is extensible via `PH_POOL_BLOCK_COUNTRIES`.)

---

**Upgrade**: unzip over your Pigeonhole folder (or let the built-in updater pull it — Settings → About with *Beta updates* on). Your workspaces, vault and settings live in the OS app-data folder and are never touched by an update.

Fourteen E2E suites green — 330 checks.
