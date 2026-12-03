# Pigeonhole v1.3.0-beta.2

**Per-workspace history management - the third 1.3.0 item.**

Every workspace now has a real history manager. Open it from the **clock
button** in the top bar, with **Ctrl+H**, or from the workspace context
menu: every page that workspace visited, newest first.

- **Search** filters live over titles and addresses, with an honest
  n-of-m count.
- **Range clears** - Last hour, Last 24 hours, Last 7 days, Everything -
  each behind a confirmation, each removing exactly its slice.
- **Per-entry delete** (the small X on hover) and **Delete shown** for a
  filtered set - "remove everything from this site" is now a two-click
  operation.
- **Click an entry** to reopen that page in its workspace; the modal
  closes and the tab lands on the page.
- The address-bar suggestions stay in sync with every change.

Isolation is untouched: each workspace manages only its own history, and
the manager says so honestly (the empty state names the workspace).

Eleven E2E suites green - 257 checks (the new 25-check history suite
included). Stable v1.2.0 is untouched; this prerelease replaces
v1.3.0-beta.1 on the beta channel.
