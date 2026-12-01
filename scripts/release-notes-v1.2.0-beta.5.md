# Pigeonhole 1.2.0-beta.5 — seamless by default

**The "why do I have to keep hitting reload" release.** Free-pool exits die
without warning - that is their nature. Making you notice is not: every
failure path in this beta heals itself, and every recovery path runs under
your feet instead of under your pages.

## Reload-killing fixes

- **A dead exit heals the page that failed.** Any network-flavoured failure
  through a pool exit - a timeout, a reset, a refused or unresolvable
  connection, not just the explicit proxy errors - triggers one quick
  liveness probe on the exit itself. Dead: rotate and retry the exact page
  you were loading, automatically, no error-page flash. Alive: the site is
  having a bad day, and the honest error page shows immediately - no more
  blind rotations for sites that are simply down.
- **Error-parked tabs retry themselves after a background swap.** The
  supervisor still swaps dead exits without touching rendered pages - and the
  tab that already failed now goes back to its real target through the new
  exit on its own.
- **The reload button always works after an error**, and a relaunch restores
  error-parked tabs to their real pages instead of opening straight into
  yesterday's error screen.
- **Locking the screen no longer touches anything.** Unlock is not a wake:
  network recovery runs only after a real sleep, once - and it closes stale
  connections instead of re-forcing proxy config. VPN/Tailscale flaps get the
  same treatment. Rendered pages never reload for any of it.

## Other fixes from the code sweep

- **Workspaces adopted by a sync get working new-tab and error pages**: the
  webview-session fallback checked a `session.partition` property that does
  not exist in Electron (it matched nothing, ever), so sync-adopted
  workspaces landed in partitions without the internal protocol - their
  new-tab and error pages could not load at all.
- **Duplicated workspaces with several tabs are actually usable**: a
  one-line id bug made every cloned tab share a single webview. Each cloned
  tab now gets its own.
- **Sync FROM rebuilds the visible chrome** - no stale hidden workspaces
  keep running under the sidebar after a full sync.
- **A Sync click can no longer silently do nothing**: sync frames are
  written with delivery verification, pulls wait for the bundle to arrive,
  pushes wait for the receiver's confirmation, and a dropped transfer
  re-requests itself once on a fresh line before failing visibly.
- **The idle lock no longer locks you out while you read** - idle follows
  the OS-wide clock now, so input inside pages counts.
- **Lighter pages**: form detection scans in a burst after each page event
  instead of every 1.6 s forever, and LAN sync stops pushing device lists
  nobody is reading.
- The Atomic Mail Inbox tile opens the app (atomicmail.io/app), not the
  site root. Pool refreshes can no longer wedge if something unexpected
  throws. Deleted workspaces drop their traffic-meter bookkeeping.

## Verification

The new beta10 E2E suite kills exits under live pages and asserts the
pages recover on their own, that healthy exits never rotate for dead sites,
that proxy re-applies never reload pages, that cloned tabs are independent,
that full syncs reconcile the chrome, and that relaunches restore
error-parked tabs. 16 checks green, alongside the existing beta.9, pool and
extension suites.
