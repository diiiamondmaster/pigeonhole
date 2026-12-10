# Privacy & security

## What is stored, and where

Everything Pigeonhole knows lives on this computer, inside the app data
folder (`%APPDATA%/Pigeonhole` on Windows):

| Data | Location | Notes |
| --- | --- | --- |
| Workspaces, tabs, history, settings | `pigeonhole-store.json` | one JSON document, atomic writes |
| Browsing profiles (cookies, cache, storage) | `Partitions/ws-*` | one directory per workspace; deleted with it |
| Vault secrets (mailbox + site passwords) | inside the state file | encrypted with the OS credential store (DPAPI on Windows) via Electron `safeStorage` |

If the OS credential store is unavailable, the vault falls back to plain text
and the app tells you so in the vault panel and in Settings.

## What Pigeonhole does not do

- **No telemetry, no analytics, no crash reporting.** None of the
  app-level traffic below carries an identifier, usage data or anything
  about your workspaces - the only traffic you generate while browsing
  is the pages you visit. The complete list of what else the app asks
  for: the built-in updater calls `api.github.com` once per launch to
  look for a newer release (and, when one exists, downloads it from
  GitHub's CDN); the free proxy pool, when you use it, fetches public
  proxy lists and verification targets (Cloudflare's `cdn-cgi/trace`)
  and makes one direct, unproxied country-detection call a day to rank
  nearby exits; device sync, when you turn it on, announces devices on
  your LAN so they can find each other. Each of these is opt-in by
  feature and only runs while that feature is on.
- **No account, no cloud sync.** Nothing leaves the machine unless you
  use device sync: transfers go straight to another device on your own
  network (or tailnet), sealed with your shared secret, and only after
  you click a Sync button. There is no server in between - the two
  devices talk to each other directly.
- **No fingerprint spoofing.** Canvas, WebGL and font stacks are left
  untouched - this is an account organizer, not an anti-detect toolkit
  (see [roadmap.md](roadmap.md), *Not planned*).

## What runs inside pages

Otherwise, pages render with stock Chromium behaviour - but the app does
inject a small, deliberate set of code into guest pages, and a privacy
page should say exactly what:

- **The built-in extensions** (each off by default, toggled individually
  in the puzzle panel or Settings -> Extensions; injected as page-world
  scripts at dom-ready): Spell Check, Tracker Shield, Video Speed, Ad
  Shield (ad blocking with Basic/Standard/Strict levels and per-site
  pause) and Google Consent Helper. An extension that is switched off
  injects nothing.
- **The CJK font kit** (v1.4.0): CSS + bundled Noto font-faces, added as
  the LAST family of every stack so a healthy system never changes by a
  pixel - see [how-it-works.md](how-it-works.md), the internal protocol
  section.
- **The identity autofill** you trigger or approve during onboarding and
  login detection (never CAPTCHAs).

Every injected script is plain source in the repo (`main/extensions.js`,
`main/cjk.js`) - no minified blobs.

## The vault

- Passwords are fetched from the main process only on demand (reveal/copy),
  never shipped with the rendering state.
- The vault can be exported to plain-text JSON (Settings -> Data & privacy)
  for backup or migration - the export warns loudly, because it contains
  passwords in the clear.
- Deleting a workspace deletes its vault entries and its browsing profile.

## The updater, exactly

- **What it touches:** the program folder (where `Pigeonhole.exe` lives)
  only. An update downloads into the OS temp folder and extracts over the
  program folder after the app exits.
- **What it never touches:** `%APPDATA%/Pigeonhole` - the state file with
  workspaces, tabs, settings and the vault, and the per-workspace `Partitions`
  profiles. The new build picks all of it up as-is.
- **What it reports:** the check is a plain `GET` to
  `api.github.com/repos/diiiamondmaster/pigeonhole/releases/latest` with a
  `pigeonhole-updater` user agent. If you would rather block it, firewall
  the app or point `PH_UPDATE_API` nowhere - the app runs fine offline and
  never treats a failed check as an error you must see (manual checks do
  surface it).

## Reporting a security issue

Please open a GitHub issue marked *security* (or contact the maintainer
directly if you prefer); include reproduction steps. Reports are appreciated
and credited.
