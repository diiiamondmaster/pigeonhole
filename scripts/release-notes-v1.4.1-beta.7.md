# Pigeonhole 1.4.1-beta.7

Two trust-and-feedback fixes: the sidebar now expands to the width it
actually needs, and the self-updater refuses junk before it can install it.

## Sidebar: expand no longer pins a stale width

Expanding the sidebar from collapsed animates the width over 0.16 s while
the workspace tiles re-wrap DURING that animation. The fit routine measured
that mid-flight layout and could pin a wrong inline width (observed 239 px
where the settled tiles need 184 px) - the sidebar then stayed too wide
until the next resize. A settle re-fit now runs once the width transition
has finished, so expand always lands on the exact width the tiles need.

Caught by the rebuilt e2e-v105 gate run going red on the shipped beta.6
tree ("expand restores the exact width", 239 vs 184).

## Self-updater: verify downloads before arming them

Captive portals and broken proxies answer HTTP 200 with an HTML page, and
a truncated download can still end with a clean stream close. Both used to
be saved, marked pending-update and handed to the quit-time installer,
which then failed silently after five extract attempts.

The download is now refused when:

- the body is shorter than the announced content-length (truncation),
- it lacks the zip magic `PK\x03\x04` (captive portal / proxy junk),
- its size does not match what the release API reported.

Pending markers from earlier sessions get the same zip-magic and size
checks on boot (reconcile) and at install time, so a rejected download can
never be resurrected on the next launch. Rejected files are removed from
temp immediately and surface as an update-error toast instead of a silent
failure.

## Verification

- Updater E2E grows U6 (truncation + captive-portal mock endpoints): both
  must end in update-error with no pending marker and no zip left in temp.
  Updater suite: 18 -> 28 checks.
- The full gate - sixteen suites, 407 checks - is green before and after.

Extract and run `Pigeonhole.exe`. Your workspaces, vault, tabs and settings
live in the OS app-data folder and are untouched by the swap.
