# Troubleshooting

## An update did not apply

The updater only replaces the program folder and logs to
`%TEMP%\pigeonhole-update.log` - check it first. Common causes: no write
access to the folder the app lives in (move the app somewhere user-writable,
or extract the release zip over it by hand), antivirus locking files while
they are unpacked (the helper retries five times), or the download never
finished (quit and start the app again - it re-checks and re-downloads on
its own). Your data is never at risk in any of these: workspaces, vault and
settings live in `%APPDATA%/Pigeonhole`, which updates never touch.

## First launch shows a SmartScreen warning

The build is unsigned, so Windows shows "Windows protected your PC". Click
*More info* -> *Run anyway*. To avoid the warning entirely, build from source:
`npm install && npm run dist` on a Windows machine signs nothing either, but
locally built binaries are not flagged the same way.

## The app misbehaved - where are the error details?

Since 1.3.0-beta.7 the app no longer pops "A JavaScript error occurred in
the main process" dialogs for background failures (proxy probes, updater
checks, exit tests) - those are logged and life goes on. The log lives at
`%APPDATA%\Pigeonhole\pigeonhole-main-errors.log` (Settings -> Data &
privacy -> *Open data folder* takes you there). It is bounded at 64 KB and
starts a fresh file when the next entry would not fit, so it can never grow
on you. Each line is a timestamp, the error kind and a stack trace.

If the app ever does something you cannot explain, open that log and attach
its tail to the issue - it usually names the exact subsystem. Skim it before
posting: it is meant for diagnostics, and stack traces can mention file
paths you may prefer to trim. Real startup failures (the app window never
appears at all) still crash the ordinary way; that log is for background
noise, so an entry in it is rarely the reason the app refused to start.

## A page shows "This page could not be loaded"

The error page names the reason (name not resolved, timed out, certificate
problem, ...). The address bar keeps the failed URL - Try again reloads the
URL that actually failed. If it happens for every site, check the machine's
network/DNS.

## The wizard filled the form but the provider rejected the address

Usernames can be taken, and providers reserve some words. In the wizard,
click *Change identity*, adjust the address (or press *Next number*) and the
signup page refreshes with the new values; the domain choice stays yours.

## Autofill missed a field on a signup form

The engine matches fields by label text, name/ID, autocomplete and ARIA
attributes; some frameworks name fields nothing at all. Everything is still
editable by hand - the fill is a head start, not a lock-in. If a real-world
form fills wrong, an issue with the page URL (no credentials, please) helps
tune the heuristics.

## The offer bar ("Sign-in form detected") is annoying

Click **Ignore** once per page, or turn detection-driven offers off entirely
in Settings -> Onboarding. The *Fill identity* button in the toolbar always
stays available.

## I forgot a workspace password

Open the vault (key icon, top right), *Show password* on the identity card.
The vault export (Settings -> Data & privacy) writes everything to a
plain-text JSON file you can keep as a backup.

## Where is my data?

Settings -> Data & privacy -> *Open data folder* opens the app data directory
in Explorer. Deleting a workspace in its settings removes that workspace's
profile and vault entries from disk.

## Web pages are blank / GPU warnings in the console

Pigeonhole runs on the GPU stack Chromium picks; on very old graphics
drivers Chromium falls back to software rendering automatically. If pages
stay blank, start the app once with `Pigeonhole.exe --disable-gpu` to force
the fallback.

## Chinese, Japanese or Korean text shows as empty boxes (tofu)

That machine's OS has no CJK fonts at all - stripped-down Windows images,
LTSC and Server SKUs, clean VMs and old English installs without the East
Asian language pack all ship without them, and on such a system every han
character, kana and hangul syllable renders as an empty box in *any*
Chromium-based browser. Since v1.4.0 Pigeonhole carries its own font kit
(Noto Sans SC plus a hangul-only Noto Sans KR slice, bundled under
`app/fonts/`) and paints it in as the last resort, so the app UI, the new
tab page, the error page, reader view and any page whose font stack names
a CJK font ("Microsoft YaHei", "MS Gothic", "Malgun Gothic", "PingFang SC",
"Hiragino...", ...) render fine with zero fonts from the OS. Systems that
already have CJK fonts keep using them - the kit is only reached when
nothing before it in the stack has the glyph.

If a page still shows boxes: its font stack is generic-only (plain
`sans-serif`, no CJK family named anywhere). Chromium resolves generic
families against the OS font set, and a bundled webfont cannot claim
generic names - that one case is the kit's known limit. Installing the
missing language pack on the OS (Windows Settings -> Time & language ->
Add a language) closes it; everything else was already covered.

## My mail backup file did not land in the Downloads folder

That is the intended behaviour: downloads that look like mail backups
(Tuta containers, key/backup/restore/recovery exports) from a workspace
with a mailbox identity are stored with that workspace instead - see
workspace settings -> *Mail backup files*, where you can also open the
folder or rescan Downloads for older files. A file is only claimed when
its name ties it to a workspace (the mailbox address, or a
provider-specific extension with a single matching provider); anything
else stays in Downloads untouched.

## Pages are slow or a workspace keeps rotating exits

Auto (free pool) exits are community proxies, and their quality varies by
the hour. Pigeonhole continuously measures each exit (latency, a real
content check, throughput and your own page results) and swaps bad ones in
the background - if you see frequent *Exit replaced / Exit upgraded*
toasts, the pool around you is genuinely thin at the moment. Things to try:

- *Refresh the pool now* in Settings -> Network re-verifies everything and
  widens the candidate set.
- Pick a specific country in the workspace's Network section if a nearby
  region is thin (or *Nearby region only* if you never want far exits).
- Switch the workspace to *Direct* (your own IP) or *Custom* (your own
  proxy) when a workspace must stay reliably fast - the free pool is a
  convenience, not a service-level agreement.
- Check *usable / weak* counts in Settings -> Network: a large *weak* number
  means many candidates can ping but not carry pages right now; the app
  already refuses to assign those while real exits exist.

## My other device does not show up in Settings -> Sync

Both devices need sync turned on with the SAME shared secret (the secret is
also the encryption key - devices with different secrets cannot see each
other). Same-network discovery takes a few seconds. On Tailscale, ZeroTier
or a VPN there is no broadcast: use "Add a device manually" with the
address shown on the other device (the Tailscale 100.x.y.z one is the
stable choice). Locked-down hotel/cafe Wi-Fi sometimes blocks device-to-
device traffic entirely - a VPN like Tailscale is the workaround.

## I synced, but a website asked me to log in again

The sync carries cookies, but some sites bind their session to the device
(IP, fingerprint) and ask again - nothing can be done about those. Also
note the direction you picked: "Sync FROM" replaces THIS device with the
other one's state, including its logins; anything that only existed here
is gone after the overwrite confirmation. There is no merge in between -
a sync is always one device's truth, on purpose.

## Coming back to a workspace, its tabs reload - did I lose anything?

No. Since 1.3.0-beta.8 a workspace you have not looked at for five
minutes goes to sleep to save memory: its pages are torn down, but the
tab list (urls, titles, favicons, pins), the cookies and every login are
kept - sleeping never logs you out. The first switch back re-attaches
the tab you were on right away; the other tabs attach as you open them,
each loading fresh like an app-restart restore (so coming back to a
heavy workspace is instant instead of loading every page at once). If
you need
a page to stay exactly where it was, keep that workspace in the
foreground (only hidden ones sleep) or reopen it from history.

## Pigeonhole gets slow after hours of use

Before 1.3.0-beta.8 every tab of every workspace you ever opened kept a
live Chromium renderer process for the whole session - heap, cache and
timers piled up even for workspaces you left hours ago, so the machine
slowed down as the day went on. From 1.3.0-beta.8 on, hidden workspaces
sleep after five idle minutes (see "Workspaces sleep when hidden" in
docs/how-it-works.md) and resident memory stays bounded by what you are
actually looking at. If it still grows: check the version you run in
Settings -> About, grab the latest zip from the Releases page if it is
older, and if growth continues with a single visible workspace, capture
the main-process error log (see the error-details section above) and
open an issue.
