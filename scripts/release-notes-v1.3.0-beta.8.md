# Pigeonhole v1.3.0-beta.8 — the second owner-reported-bug release

Two fixes for problems you reported directly (new 22-check E2E suite on top):

## The tab strip shows the workspace you are actually in

Background workspaces' pages stay alive and keep firing events — navigations, title and favicon updates, loading states — and each of those events repainted the one global tab strip with **that background workspace's tabs**. Depending on timing you could switch into a workspace and see another one's tabs sitting in the strip; sometimes they even swapped back on their own while you watched. The strip now repaints for the active workspace only (background pages' own updates still land in their workspace's tab list; the strip re-renders the moment you switch in).

## Long sessions stop slowing down

Nothing ever tore a hidden workspace's webviews down: every tab of every workspace you ever opened kept a live Chromium guest renderer process — heap, cache, timers, network — for the whole session. The resident cost grew with everything you had ever opened and the machine steadily slowed down as the day went on. Now a workspace you have not looked at for **five minutes goes to sleep**: its webviews are torn down while its tab list (urls, titles, favicons, pins) survives untouched, and the first switch back re-attaches exactly like an app-restart restore — pages reload, per-tab zoom is preserved. The resident cost is now bounded by what you are actually looking at.

---

**Upgrade**: unzip over your Pigeonhole folder (or let the built-in updater pull it — Settings → About with *Beta updates* on). Your workspaces, vault and settings live in the OS app-data folder and are never touched by an update.

Fifteen E2E suites green — 352 checks.
