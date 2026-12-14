# Changelog

## 1.5.1-beta.2 - 2026-12-14 (beta channel)

**Tailscale sign-in fixed for real.**

The log line `client disconnected ... disconnecting` was the cause. On Windows, Tailscale throws away a pending sign-in - and takes the device offline (`NoState`) - the moment the program that started the sign-in closes, unless the device runs in *unattended* mode. Pigeonhole's private device didn't, so by the time you approved the link in your browser, the link was already dead and nothing happened.

- Pigeonhole's Tailscale device now runs **unattended**: the sign-in link stays valid while you approve it, and the device stays connected without a window or client attached. Checked in the VM: with the sign-in client force-closed, the device keeps waiting on the same link (before: link gone).
- The pending link is read back from Tailscale itself, so it survives an app restart too.
- A device signed in by an older build is switched to unattended automatically.

If you tried with beta.11 or 1.5.1-beta.1: click *Start over with a new link* once (the old link is dead), approve it, and the panel moves on by itself.

## 1.5.1-beta.1 - 2026-12-14 (beta channel)

**Fixes the updater skipping beta.10 and beta.11, and makes Tailscale exits manageable.**

### Updater
GitHub lists releases with their tags sorted as text, so `v1.5.0-beta.11` and `beta.10` landed *below* `beta.9` - and the beta updater simply took the first release in the list. Every install stayed on beta.9 even though beta.10 and beta.11 were published. The updater now picks the **highest version** across the last 50 releases. (This release is numbered 1.5.1 so that installs with the old updater find it too.) Includes everything from beta.10 (tracking-tag removal, HTTPS-only on pool exits, third-party cookie blocking) and beta.11 (Tailscale sign-in fixes).

### Tailscale exits
- The panel now lists **every device in your tailnet** with online/offline state, not only the ones offered as exit nodes - a phone that is connected but not set up as an exit node shows up with the exact steps: on the device *Run as exit node*, then in the admin console *Edit route settings -> Use as exit node*. It appears in the list within seconds.
- **Stop using <exit>** returns Tailscale-routed workspaces to Direct.
- A signed-in device that stopped (e.g. after an app update) reconnects by itself.

## 1.5.0-beta.11 - 2026-12-14 (beta channel)

**Tailscale exits: the sign-in actually completes now.**

Two bugs in beta.8-10 broke the Tailscale sign-in:
- **The panel wiped itself every 4 seconds.** The sign-in link, QR code and "waiting" message were repainted away right after the browser opened, so it looked as if nothing had happened.
- **Every click started a brand-new sign-in** (with a reset), which invalidated the link you were approving in the browser at that moment. Clicking again after signing in also waited silently instead of opening anything.

Now:
- The panel shows **"Waiting for you to approve the sign-in..."** with the QR code and link, and moves on by itself once Tailscale confirms - no second click needed.
- Clicking again **reuses the pending link**; *Start over with a new link* is a separate, explicit button.
- Every Tailscale state is handled: **waiting for admin approval** (tailnets that approve new devices - with a button to the admin console), **signed in but disconnected** (*Connect*), connecting, and errors - with a **Details** section showing Tailscale's own health messages and last error.
- Signed in but no exit nodes listed? The panel explains how to enable "Run as exit node" and approve it in the admin console.

## 1.5.0-beta.10 - 2026-12-14 (beta channel)

**Privacy, round two: tracking tags, plain HTTP on free exits, third-party cookies.**

- **Tracking tags removed from links** (on by default). `utm_*`, `fbclid`, `gclid`, `msclkid`, `ttclid`, `igshid`, `srsltid`, Mailchimp/HubSpot/Marketo/Olytics ids and ~30 more are dropped from page addresses before the request is sent - the page loads the same. Checked: `?utm_source=..&fbclid=..&keep=1` arrives at the site as `?keep=1`.
- **HTTPS only on free-pool exits** (on by default). In a workspace on the free community pool, `http://` is upgraded to `https://` - a volunteer exit operator could read and rewrite unencrypted pages. Direct, Tailscale and custom routes are unchanged; local addresses are never touched. A site with no HTTPS won't load on a pool exit: **Workspace settings -> Device profile -> Allow plain HTTP for <site>**, or use Direct.
- **Block third-party cookies** (per workspace, off by default). Embedded trackers and ad frames get no cookie jar to follow you with inside that workspace. Checked: a cookie set by a third-party frame never reached the jar. Some "Sign in with..." pop-ins need third-party cookies - that's why it's opt-in.
- **Settings -> Data & privacy -> Privacy protections** - global switches for device profiles, tracking-tag removal and HTTPS-only.
- The exit-timezone lookup now goes over HTTPS.
- "What Pigeonhole stores" now lists every service the app itself talks to (GitHub, the proxy lists and their test targets, ip-api.com for proxy locations, Tailscale).

Network audit, measured on Windows 11: the page saw the proxy's IP; DNS resolution through SOCKS5/HTTP exits happens on the proxy side by design (Chromium sends host names to the proxy), and WebRTC is held to the proxy route (since 1.2). The DNS-leak test site could not tell the routes apart on this test network (both resolved via Google Public DNS), so that part is by design rather than by measurement.

## 1.5.0-beta.9 - 2026-12-14 (beta channel)

**Every workspace looks like its own computer - the same computer on every visit.**

### Device profiles (fingerprint protection), on by default
Sites can recognise a computer by *how* it draws and plays things, not just by cookies. Measured before this release with two workspaces on one PC: the canvas drawing, WebGL output, audio output and graphics card were **byte-identical in every workspace** - a site could link "different" identities through different proxies at a glance.

- Each workspace now gets a small, **stable** device profile, created once and kept: tiny invisible per-workspace differences in canvas, WebGL and audio output, and a graphics-card model swapped within the same vendor (an NVIDIA stays an NVIDIA). Measured: different fingerprints per workspace, **unchanged across reloads and app restarts**.
- Deliberately *not* scrambled per visit - a fingerprint that changes all the time looks like a bot and breaks remembered-device sign-ins.
- Also applied inside iframes (including script-created ones), where trackers go to read the real values.
- **Undetected by the lie tests we ran:** CreepJS gives Pigeonhole exactly the same headless / stealth / resistance verdicts as Microsoft Edge on the same machine (0% headless, 0% stealth); bot.sannysoft.com 31/31 (beta.8: 30/31).
- Workspace settings -> **Device profile**: on/off, **Turn off for <this site>** if a site misbehaves, and **New device profile**.

### Fewer giveaways
- **Fixed: the Chrome identity script only reached the first page of each tab** (Chromium 156 needs the page domain enabled). Every page gets it now - and scripts no longer pile up on every navigation, a small long-session drag.
- Permissions read like a fresh Chrome profile (`default` / `prompt`) instead of Electron's `denied` - a classic headless-browser tell.
- `navigator.share` exists, as on Chrome for Windows.
- Ad Shield's cosmetic rules are now invisible to pages (no `<style id="ph-adshield">` element anymore).
- The CJK font kit is injected only on systems that actually lack CJK fonts - it used to add "Noto Sans SC/KR" to every page, the same marker for every Pigeonhole user.
- Errors thrown through patched functions carry no extra stack frames.

## 1.5.0-beta.8 - 2026-12-14 (beta channel)

**Route a workspace through your own Tailscale exit - without routing your PC.**

### Tailscale exits (Workspace settings -> Network -> Tailscale exit)
- Pigeonhole runs its **own private Tailscale device** ("pigeonhole-<pc name>"): proxy-only (userspace networking + a local SOCKS5 port), its own state, "shields up" so nothing can connect in. Only the workspaces you route here use it - **your PC's own connection and its Tailscale stay exactly as they are**.
- First time: **Sign in Pigeonhole's Tailscale device** opens the Tailscale sign-in page in your normal browser (a QR code is shown too). Approve it once.
- Then pick any **exit node** in your tailnet (phone on mobile data, home server, ...) - online/offline shown live. The top bar shows `Tailscale <exit name>`, and pages get the exit's timezone automatically.
- Needs the free Tailscale app installed (Pigeonhole uses its program files only). One exit at a time is shared by all Tailscale-routed workspaces. Windows only.
- Exit nodes must be enabled on the device ("Run as exit node") and approved in the Tailscale admin console.

### Sign-up pages that add the domain themselves (Proton)
- **Copy box in the email wizard** - Username, full address, password and name, one click each. Proton keeps its username box inside a protected frame that no autofill can reach: copy the username, paste it there.
- **Vault -> Username** copies just the part before the @.
- When a username box already shows the provider's domain, Identity fill now enters only the username (it used to type the full address, e.g. `fox@proton.me@proton.me`).
- A linked email reuses the primary identity's name instead of a random one.

## 1.5.0-beta.7 - 2026-12-14 (beta channel)

**Dual identities and Mobile mode.**

### Dual identities - a trusted face, a private backbone
Some sites refuse a provider outright (AWS refuses Atomic Mail). A workspace identity can now carry a **second, linked mailbox**:

- **Vault -> Add a linked email** opens the email wizard in *linked* mode, Proton Mail preselected. The address is named after the primary one with a provider tag, so it is far less likely to be taken: `fox001@atomicmail.io` -> **`fox-atomic001@proton.me`** (each provider's own separator - providers without "-" get `fox.atomic001`). Edit it freely before signing up.
- **The dual badge** - two stacked provider cards in the top bar: the mailbox in use sits in front, the linked one peeks out behind. **Click it to switch.** The vault shows both mailboxes side by side with *In use* / *Use this*, copy/show password and *Unlink*.
- **Everything follows the active mailbox** - autofill, the "Sign in as ..." offer, the offer bar, the top bar and the status bar.
- Linked mailboxes ride along in LAN sync and the vault export.

### Mobile mode (Workspace settings -> Device)
The opposite of Chrome's "Desktop site" switch: the workspace presents itself as **Android Chrome on a phone** - mobile user agent, mobile client hints (`Sec-CH-UA-Mobile: ?1`, platform Android), touch input, a 412 px phone screen at phone pixel density. Pages show in a centred phone-width frame. Per workspace; applies immediately.

### Also
- The browser identity is re-asserted on every new page, so it can never silently fall back.

## 1.5.0-beta.6 - 2026-12-14 (beta channel)

**The free pool, overhauled: bigger, longer-lived, and you choose.**

### Scale - exits stop running out
- **No more early retirement.** The pool used to forget a working exit after 15 minutes without a fresh probe and after every refresh. Now an exit that misses a check only *cools* (greyed out, re-tested in parallel every sweep) and comes back when it answers; it is forgotten only after 4 failed checks in a row and hours of silence. Swapping away from a slow exit no longer retires it either.
- **Always topping up.** Instead of one batch every 12 minutes, the pool screens the next slice of the source lists every 3 minutes until it holds 150 fresh exits. Measured on Windows 11: **120 verified exits after ~7 minutes** (beta.4: 61-72, beta.3: 22).
- **Exit type.** Every exit is labelled **Home** (residential ISP), **Mobile** (carrier) or **Datacenter**; home and mobile exits rank higher, and so do exits that have stayed up for hours.

### Per-site results - not one trust score
- Each exit keeps a ✓/✗ table per site: **AWS sign-up**, **AWS sign-in** (refused separately and more often than sign-up), **Google**, and up to 4 sites of your own (type one into the exit browser). Results expire and get re-tested.

### Picking and filtering (Workspace settings -> Network -> Auto)
- **Browse exits** - a ranked table: country, type, speed, uptime, a ✓/✗ column per tested site, which workspace uses it, and a **Use** button.
- **Filters, saved per workspace** - works for a site, home / mobile only, max latency, only-these / never-these countries. Automatic picks and swaps follow the filter too.
- **Find an exit for this site** - tests exits against the page open in the workspace *in the background* and switches only when one is accepted; the winner is remembered for that site. No more rerolling and burning exits.
- **Lock this exit** - no automatic swaps at all while locked (sign-ups, logins). A hostile exit is still replaced.

## 1.5.0-beta.5 - 2026-12-14 (beta channel)

**Autofill is fast again, and stops breaking logins.**

beta.2 typed every fill key by key, on every site, and clicked into each field with a real mouse event. That was slow, and when a page shifted between measuring a field and clicking it, the click landed on whatever was there instead - on Atomic Mail's login that was the recovery link.

- **Instant fill everywhere by default** - the way it worked before beta.2.
- **Real keystrokes only on strict sign-in / sign-up pages** (AWS, Google accounts, Microsoft, Apple ID, Proton account, Amazon), where risk engines check how text arrived. About 3x faster than beta.2 (~20-45 ms per key).
- **No more mouse clicks during a fill.** Fields are focused directly; only keystrokes go through real input, so nothing can be clicked by accident.
- **Keystrokes never land in the wrong field.** Focus is re-checked every few keys; if the page moves focus away and it can't be taken back, the value is set directly instead.
- Consent boxes on strict pages are ticked with a real Space key on the box.

Checked on Windows 11: Atomic Mail login fills instantly and stays on the sign-in page; the AWS sign-up email field receives only trusted key events (31 keys in ~1.5 s).

## 1.5.0-beta.4 - 2026-12-14 (beta channel)

**The free pool finds far more working exits, and ranks them by whether strict sites accept them.**

- **3x the working exits.** Candidates are pre-screened with a raw SOCKS5/HTTP handshake - thousands per refresh in about 40 seconds - before the expensive browser probes. The old pipeline tried the first 300 entries in list order (mostly dead) and ended up with ~20 exits; measured on Windows 11: 2,600 screened, 330 answered, **61-72 verified** exits per refresh.
- **More and better sources.** Eight new lists (hookzof, zloi, dpangestuw, ErcinDedeoglu, databay, vakhov, ...), lists are now sampled at random instead of reading only their stalest first lines, and each source's yield is tracked so productive lists are sampled first. Five dead lists were dropped (they answered 0-3% of the time). Two lists in `ip:port:Country` / `socks5://` format were being silently ignored - fixed.
- **Reputation check.** The best exits are tested against strict sites through the browser itself: does the AWS sign-up page load or answer 403, does Google search answer or redirect to its captcha wall? Accepted exits score far higher and are assigned first; refused exits are swapped out when the workspace is idle. The Network panel shows the verdict ("trusted by AWS & Google" / "refused by AWS") and how many trusted exits the pool holds.
- **Hostile exits are banned.** An exit caught intercepting HTTPS (presenting its own certificate - seen live during testing on the AWS sign-up) is banned for the session and the workspace is moved off it immediately. Chromium had already refused the page; nothing was sent through it.
- **Rotate really rotates.** Lists carry the same machine on many ports; rotating away from a dead exit could land on another port of the same dead machine. Rotation now skips the whole host.

Honest numbers: of ~70 verified free exits, typically 3-5 pass both AWS and Google, and free exits live minutes to hours. For strict sign-ups (AWS) a free trusted route such as Cloudflare WARP in proxy mode (`socks5 127.0.0.1:40000` as a custom proxy) is still the more reliable choice.

## 1.5.0-beta.3 - 2026-12-14 (beta channel)

**A sign-up keeps one identity from first step to last.** Three routing bugs could make a site see the same sign-up come from different places - the other half of "We couldn't verify your sign up session".

- **No more exit swaps mid-session.** The pool supervisor used to replace a "degraded" exit with a better one in the background, without reloading - so a sign-up could start on one IP and finish on another. Quality upgrades now wait until the workspace has been idle for 20 minutes; only a dead exit is replaced at once.
- **A route change drops the old connections.** Switching a workspace's route (a pool swap, a different proxy, or Proxy -> Direct) left live connections on the old route, so one page talked to a site through two IPs at once - including "Direct" pages still going out through the previous proxy. Every route change now closes the old connections first.
- **The clock matches the exit.** Pages in a proxied workspace now see the exit's timezone (a German exit shows a Berlin clock), measured through the workspace's own route. A New York clock behind a European IP is a classic proxy tell. Direct workspaces keep your own clock.
- **Hong Kong, mainland China and Macau exits are gone from the pool** (no more being steered into China editions of sites), together with sanctioned countries (BY, KP, IR, SY, CU) that US/EU services refuse. Russia stays banned. Already assigned exits from these countries are replaced on the next sweep.

Strict sites (AWS among them) still refuse many free pool IPs outright with a 403 - that is the exit's reputation and no browser fix changes it.

## 1.5.0-beta.2 - 2026-12-14 (beta channel)

**Autofill types like a person.** This is the fix for "Something doesn't compute - We couldn't verify your sign up session" on the AWS / Amazon Quick sign-up (and the same family of failures on other strict sign-ups).

Autofill used to write field values with a script and fire fake `input`/`keyup` events. Every one of those events is flagged `isTrusted: false`, and the field receives text without a single real key press or click - which risk engines score as a bot, so the sign-up session was rejected right after the email + name step.

- **Real input, every fill.** Identity fill, the offer bar and the email wizard now click the field and type each character through Chromium's real input pipeline, with human timing. Pages see trusted pointer, focus, keydown, keypress, input and keyup events - the same as you typing.
- **Consent boxes** are ticked with a real click too.
- **Single "Name" fields** (AWS style: label *Name*, an example name as placeholder) are now recognised and filled from the identity.
- A fill now takes a few seconds instead of an instant - that is the typing.

Measured on Windows 11, Direct route, AWS Quick sign-up with Fill identity for email and name: every event the page saw was trusted (34/34 keys for the email, 10/10 for the name) and the flow reached *Verify your email*.

## 1.5.0-beta.1 - 2026-12-14 (beta channel)

**Sites trust Pigeonhole like they trust Chrome.** Sign-up and sign-in risk checks (AWS, Google, Microsoft, banks, Cloudflare) were rejecting the browser before they ever looked at the person - on a direct connection too.

- **New engine: Electron 45.7 / Chrome 156** (was Chrome 140, unpatched since March).
- **Pages see a plain Google Chrome.** The user agent no longer names Electron or Pigeonhole; client hints (`navigator.userAgentData`, `Sec-CH-UA`) list Google Chrome in Chrome's own order - in pages, iframes and workers; `window.chrome` looks like Chrome's.
- **No more fingerprints of our own.** Zoom, middle-click, Ad Shield, Video Speed, the consent helper, autofill detection and the CJK probe run in an isolated world - pages can no longer see `window.__ph*` markers.
- **Honest permissions.** A fresh workspace used to report notifications as already *granted*; prompted permissions now read as denied until you allow them.

Measured on Windows 11: bot.sannysoft.com 30/31 (was failing on UA, brands and permissions); the Amazon Quick sign-up loads cleanly on a Direct route. Free pool exits can still be refused outright by strict sites (403) - that is the exit IP's reputation, not the browser; use Direct for those sign-ups.

Back up `%APPDATA%\Pigeonhole` before trying a beta - the engine upgrade migrates the profile.

## 1.4.2-beta.4 - 2026-12-14 (beta channel)

**Duplicate tab - the one Chrome tab action identity workspaces actually need.**

- Right-clicking a strip tile now offers **Duplicate tab**: a second live
  copy of the same page under the SAME identity - its cookies, storage and
  proxy route apply - as a fresh webview, so the isolation model stays
  per-tab. The duplicate carries the source's URL and pin state, lands
  immediately to its right, takes focus, and starts unmuted. The pinned
  path keeps the pin parked next to the source with the pins-first
  partition intact.
- The wsswitch suite grew a W21 block (7 checks): a real right-click drives
  the menu end-to-end (the duplicate lands right of the source and takes
  focus), a duplicated PIN stays pinned next to its source, and the wiring
  is pinned at source level. Gate baseline 470 -> 500 checks - the gate was
  rebuilt again after a full sandbox recycle (recycle #12): full triage,
  19 suites (test-autofill stays excluded while its sandbox segfault is
  diagnosed), and the GATE STATE now lives in-repo (docs/BACKLOG.md) so a
  recycle can no longer erase it.
- test(e2e): the C2 right-click is stabilized - the strip repaints on every
  render and a toast can overlay it, so the blind coordinate click landed
  on the wrong element under full-suite load; the click now waits for the
  cursor to sit on a tab (was clean solo, red in the gate).

## 1.4.2-beta.3 - 2026-12-13 (beta channel)

**Middle-click opens a background tab - the mouse habit, finally.**

- Middle-clicking a link inside any guest page now opens it in a new
  BACKGROUND tab of the same workspace, exactly like Chrome and Edge: the
  page you are reading stays in front, the new tab just appears loading
  in the strip. Only real links are intercepted - a middle-click on the
  page body keeps Chromium's autoscroll - and the gesture ignores
  modifiers (a middle click already IS the background gesture). It rides
  the same console-message channel as Ctrl+wheel zoom (guests have no
  IPC by design); links inside nested iframes stay uncovered, the same
  documented top-frame limit as the zoom capture.
- Chrome parity in the guest context menu too: "Open link in new tab",
  "Open image in new tab" and the selection search now open in the
  background instead of stealing focus. "Open link in workspace" (the
  identity send) keeps switching to the target workspace - that is the
  whole point of it.
- The wsswitch suite grew a W20 block (7 checks): a real CDP middle-click
  drives the gesture end-to-end - the new tab lands in the same
  workspace, stays in the background, points at the target page, and a
  plain middle-click on the page body opens nothing. The wiring is pinned
  at source level. The regression gate baseline moves 463 -> 470 (18
  suites - the gate was rebuilt this run after a sandbox recycle;
  test-autofill is temporarily excluded while its sandbox segfault is
  diagnosed).

## 1.4.2-beta.2 - 2026-12-13 (beta channel)

**Tabs show what they sound like - and hand you the mute.**

- A tab whose guest is playing audio carries a small speaker marker in
  the strip (accent-colored while sounding). Clicking it mutes the guest
  for real - the same per-tab mute other browsers offer - and the marker
  switches to the slashed, dimmed style. Click again to unmute, and the
  tab menu's new **Mute tab / Unmute tab** entry does the same for any
  tab, playing or silent.
- The mute is per-tab and survives the five-minute idle suspension: a
  slept tab wakes up still muted (the flag is re-applied to the fresh
  guest at dom-ready). It lives in the tab model, so background
  workspaces keep it too and the strip repaints on switch-in.
- The wsswitch suite grew a W19 block (9 checks): real guest media drives
  the marker (a generated-WAV loop page, real clicks through CDP), the
  mute is verified through the webview's own isAudioMuted readback, the
  paused-media path clears the marker, and the menu + wiring are pinned
  at source level. The regression gate baseline moves to 457 (17 suites).

## 1.4.2-beta.1 - 2026-12-13 (beta channel)

**The guest context menu can hand a link to another identity.**

- Right-clicking a link now offers **Open link in workspace** - a submenu
  of every other workspace, labeled like the quick switcher (number +
  name). Picking one switches there and opens the link under that
  identity: its cookies, storage and proxy route apply, and nothing
  touches the workspace you right-clicked in. The current workspace
  keeps its plain "Open link in new tab".
- Right-clicking an image offers **Open image in new tab** (Chrome
  parity) alongside save/copy.
- The wsswitch suite grew a W18 block (4 checks): the real renderer path
  (a foreign open-tab payload switches there and the landing tab takes
  focus) plus source tripwires on both ends of the wire. The regression
  gate baseline moves 469 -> 473.

## 1.4.2 - 2026-12-12 (stable channel)

**The keyboard means the same thing everywhere, the self-updater refuses
junk, and first paint comes first.** The 1.4.2 line is the beta-channel
work since v1.4.1 (beta.6 through beta.9, plus the post-beta.9 boot and
suite hardening), promoted after a quiet soak - the v1.4.1-beta.9
prerelease rode the Releases page from 2026-12-10 with no issues filed.

### Keyboard parity (beta.7 / beta.8)

- The guest key table - the one that answers while focus is inside a
  web page - now delivers every shortcut the README promises:
  `Ctrl+Tab` cycles workspaces in MRU order (in-workspace tab cycling
  stays on `Ctrl+PageUp/PageDown`), Reader view (`Ctrl+Alt+R`) and
  picture-in-picture (`Ctrl+Alt+P`) answer from inside pages, and
  `Ctrl+1..9` / `Ctrl+Shift+E` reach pages too. One key, one meaning,
  regardless of where focus happens to sit.
- The chrome table stopped contradicting the README: `Ctrl+0` resets
  zoom instead of jumping to a nonexistent workspace 10, and the zoom
  keys answer while the chrome has focus. `Alt+0` keeps jumping to
  workspace 10. `Ctrl+B` stays deliberately unbound inside pages - the
  one documented exception (pages keep it for bold).
- The uifix suite grew a shortcut-parity block (12 checks) that drives
  the extracted mapShortcut with real input objects, pinning the
  contract including the `Ctrl+B` exception and the `Ctrl+0` fix.

### The updater verifies what it downloads (beta.7)

Captive portals and broken proxies answer HTTP 200 with an HTML page,
and a truncated download can still end with a clean stream close - both
used to be saved, marked pending-update and handed to the quit-time
installer, which then failed silently after five extract attempts. The
download is now refused when the body is shorter than the announced
content-length, when it lacks the zip magic, or when its size does not
match what the release API reported; pending markers from earlier
sessions get the same checks on boot and at install time. Rejected
files are removed from temp and surface as an update-error toast
instead of a silent failure. The updater E2E suite grew mock endpoints
for both failure modes (truncation + captive portal) - both must end in
update-error with no pending marker and no zip left in temp.

### Frame-independent feedback (beta.6 / beta.7)

The reload button's spin was applied on the next rendered frame
(requestAnimationFrame): Chromium pauses rAF on occluded and
backgrounded windows, so on exactly the slow/hidden windows the
feedback exists for, the click could stay invisible. The spin class is
applied synchronously with a forced-reflow animation restart - click
feedback no longer depends on frame timing at all. The sidebar's expand
fit was frame-dependent in the same way: the width re-fit now runs once
the expand transition has settled, so the sidebar no longer pins a
stale inline width (239 px measured where the settled tiles need
184 px).

### First paint first (beta.9)

App boot used to run the whole network bring-up BEFORE creating the
window: per-workspace proxy application awaited serially, then the
interface watcher, the socket-pool warm-up and the traffic meters. With
real proxy workspaces on a real network that is a serial hazard - first
paint = proxy I/O + renderer load, growing with every workspace routed
through the pool. The chrome shell never routes through a workspace
exit and guests only navigate once the user interacts, so
createWindow() now runs right after the cheap local wiring and the
network stack comes up behind the paint. A `PH_BOOT_TRACE=1` boot
timeline (silent in production) and `node scripts/boot-perf.mjs` ship
with the repo, and U10 tripwires in the uifix suite pin the ordering
permanently.

### Leaner boot, measured floor (post-beta.9)

The chrome's eager import graph is ~45% smaller, and the whenReady boot
timeline carries fine-grained per-subsystem marks (store, proxy-auth,
extensions, cjk, protocol, ipc, downloads, backups, menu, sessions,
lansync - all silent unless `PH_BOOT_TRACE=1`). The attribution work
also closed the last boot-perf idea: the measured floor (~300ms median
time-to-paint) is BrowserWindow construction + renderer spawn + page
fetch/parse/eval - Chromium-internal costs with no user-space lever.

### Suite

The LAN sync stack has its own end-to-end suite (45 checks: real
partitions, a real session round-trip through capture/restore, the
positive add-peer pairing path, device name/port propagation and
disable() teardown), and the standing regression gate stands at
seventeen suites / 469 checks, green at the promotion commit.

## 1.4.1-beta.9 - 2026-12-10 (beta channel)

**First paint first: the window now comes up before the network bring-up,
and a boot-performance probe ships with the repo.**

- **The window paints while the network stack comes up.** App boot used
  to run the whole network bring-up BEFORE creating the window:
  per-workspace proxy application awaited serially, then the interface
  watcher, the socket-pool warm-up and the traffic meters. With real
  proxy workspaces on a real network that is a serial hazard - first
  paint = proxy I/O + renderer load, growing with every workspace
  routed through the pool. The chrome shell never routes through a
  workspace exit and guests only navigate once the user interacts, so
  createWindow() now runs right after the cheap local wiring and the
  network stack comes up behind the paint.
- **Measured, not guessed.** A new env-gated boot timeline
  (PH_BOOT_TRACE=1 - silent in production) prints a per-phase trace,
  and scripts/boot-perf.mjs boots the app with it and reports a median
  time-to-paint. Fresh-config numbers: main-process boot complete at
  ~60ms, median time-to-paint ~320ms before and after the reorder
  (within run noise) - the change removes the paint-vs-network
  dependency, not the typical-case cost. The trace writes synchronously
  to fd 2 so a hard kill cannot lose it.
- **U10 tripwires** in the uifix suite pin the ordering permanently:
  createWindow() must precede the proxy bring-up, the trace must be
  env-gated, fd-2 synchronous, and the ready-to-show mark must exist.
  uifix: 35 -> 40 checks; the full gate - sixteen suites, 424 checks -
  is green before and after.

## 1.4.1-beta.8 - 2026-12-09 (beta channel)

**The keyboard now means the same thing everywhere: the guest key table
answers every shortcut the README promises, and the chrome table stops
contradicting it.**

- **Ctrl+Tab cycles workspaces inside pages too.** beta.7 moved the
  chrome's Ctrl+Tab to workspace cycling (MRU), but the guest table -
  the one that answers while focus is inside a web page - kept the old
  tab-cycling semantics. The same key cycled tabs or workspaces
  depending on where focus happened to sit. One key, one meaning:
  workspaces on both sides; in-workspace tab cycling stays on
  Ctrl+PageUp/PageDown.
- **Reader view and picture-in-picture now work inside pages.** The
  README lists Ctrl+Alt+R / Ctrl+Alt+P under page tools and promises
  "every shortcut above also works while focus is inside a web page" -
  both only answered while the chrome had focus.
- **Ctrl+1..9 jumps to workspace tiles from inside pages.** Only Alt+N
  answered there before; the chrome side answered Ctrl too.
- **Ctrl+Shift+E (extensions panel) reaches pages** alongside its
  chrome-side twin. Ctrl+B stays deliberately unbound inside pages -
  the one documented exception (pages keep it for bold).
- **The chrome table answers the zoom keys, and Ctrl+0 stops inventing
  a workspace.** Ctrl+0 was routed to "workspace 10" by a [0-9] digit
  rule - a tile that does not exist, contradicting the README's zoom
  row. Ctrl+0 now resets zoom; Ctrl+= / Ctrl+- work while the chrome
  has focus; Alt+0 keeps jumping to workspace 10.
- **U9 shortcut-parity block in the uifix suite**: mapShortcut is
  extracted from main/main.js and driven with real input objects - 12
  checks pin the parity contract (including the Ctrl+B exception and
  the Ctrl+0 fix). uifix suite: 23 -> 35 checks; the full gate - sixteen
  suites, 419 checks - is green before and after.

## 1.4.1-beta.7 - 2026-12-09 (beta channel)

**Two trust-and-feedback fixes: the sidebar now expands to the width it
actually needs, and the self-updater refuses junk before it can install
it.**

- **Sidebar expand no longer pins a stale width.** Expanding from
  collapsed animates the width over 0.16 s while the workspace tiles
  re-wrap DURING the animation; the fit routine measured that mid-flight
  layout and could pin a wrong inline width (observed 239 px where the
  settled tiles need 184 px). The sidebar then stayed too wide until the
  next resize. A settle re-fit now runs once the width transition has
  finished. Caught by the rebuilt e2e-v105 gate run going red on the
  shipped beta.6 tree.
- **The updater verifies downloads before arming them.** Captive portals
  and broken proxies answer HTTP 200 with an HTML page, and a truncated
  download can still end with a clean stream close - both used to be
  saved, marked pending-update and handed to the quit-time installer,
  which then failed silently after five extract attempts. The download
  is now refused (a) when the body is shorter than the announced
  content-length, (b) when it lacks the zip magic, (c) when its size
  does not match what the release API reported; pending markers from
  earlier sessions get the same checks on boot and at install time.
  Rejected files are removed from temp and surface as an update-error
  toast instead of a silent failure.
- **Updater E2E grows U6** (truncation + captive-portal mock endpoints):
  both must end in update-error with no pending marker and no zip left
  in temp. Updater suite: 18 -> 28 checks; the full gate - sixteen
  suites, 407 checks - is green before and after.

## 1.4.1-beta.6 - 2026-12-09 (beta channel)

**The reload feedback is frame-independent.** The reload button's spin
was applied on the next rendered frame (requestAnimationFrame): Chromium
pauses rAF on occluded and backgrounded windows, so on exactly the
slow/hidden windows the feedback exists for, the click could stay
invisible - "the reload button does not work" again, the very complaint
the spin was built to answer.

- **The spin class is applied synchronously** and the animation
  restarts with a forced reflow: click feedback no longer depends on
  frame timing at all.
- **Caught by the gate:** the uifix suite's click-feedback check (U4)
  reads the button state in the same tick as the click - exactly the
  no-frame condition - and went red on this build before the fix.

Verified against the running app: the full gate - sixteen suites, 397
checks, green - before and after the fix. The README roadmap now also
carries the v1.4.1 stable milestone.

## 1.4.1 - 2026-12-08 (stable channel)

**A quieter tab strip and honest memory use.** The 1.4.1 line is five
beta cuts of tab-strip and resource-integrity work, each one shipped to
the beta channel and soak-verified before this promotion.

### The lazy wake

Hidden workspaces sleep after five idle minutes. Waking one used to
rebuild EVERY guest renderer in one go - a ten-tab workspace spawned
ten renderers and ten page loads at once, a memory spike right after
the machine had just been un-burdened. Only the tab you return to
re-attaches now; the rest attach when you first click them, the same
on-demand path background tab creation already used (beta.1).

### The drag engine

Dragging a tab to the end of an overflowed strip never worked (the
drop-at-end check compared the tab against the strip's new-tab button
and could never match), and drag ignored pinned tabs entirely: pins
could scatter mid-strip and unpinned tabs could drop into the pinned
block. Pins now reorder only among themselves, unpinned tabs park
after the last pin, middle-click no longer closes a pinned tab, and
releasing the drag outside the strip ends it cleanly (beta.2).

### Pins keep their spot

A closed pinned tab reopens pinned, in its original position - the
recently-closed stack stored the pin and never read it. The context
menu's move actions clamp at the pinned-block boundary instead of
mixing pins into the unpinned tabs (beta.3).

### The overflowed strip stays put

The strip rebuilds on every render - favicons, titles, loading
spinners - and every rebuild used to reset its scroll to the far
left: with more tabs than fit, the strip kept snapping back while you
were reading tabs further right. The scroll position now survives
every render, switching (or reopening) a tab scrolls it into view,
and the mouse wheel scrolls the strip horizontally (the scrollbar is
hidden by design, so the wheel is the affordance) (beta.4).

### Opening a tab keeps the lazy wake intact

createTab called a bare ensureWebviews(), which attached EVERY
suspended tab of the workspace: the first Ctrl+T (or a guest _blank
open) in a freshly restored workspace spawned all of its guest
renderers at once, right after the machine had just been un-burdened.
The new tab gets its guest and keeps loading (background opens too -
browser parity); the suspended ones stay asleep until first opened
(beta.5).

Verified against the running app: the gate runs sixteen end-to-end
suites - 410 checks after this line's additions (the tab-strip suite
grew from 24 to 51 checks across the line) - and each beta cut shipped
only after the full gate was green on the exact shipped tree, with the
final beta riding the beta channel through its soak before this
promotion.


## 1.4.1-beta.5 - 2026-12-07 (beta channel)

**Opening a tab no longer breaks the lazy wake.** Hidden workspaces sleep
to save memory, and waking one rebuilds only the tab you return to - but
creating a tab defeated that: the very first Ctrl+T in a freshly restored
workspace spawned EVERY suspended tab's guest renderer at once, a memory
spike right after the machine had just been un-burdened.

- **The new tab gets its renderer, nothing else does.** Suspended
  siblings stay asleep until you actually click them; the new tab keeps
  loading immediately (a background open too - browser parity).
- Every create path is covered: Ctrl+T / the new-tab button, the quick
  switcher, the wizard's "open inbox" background button, and guest
  `_blank` link opens.

Verified against the running app: the wssync suite grew to 51 checks
(13 model-only records, one guest baseline; active and background
creates attach exactly one guest each; suspended siblings still wake on
demand; two source tripwires), inside the full gate - sixteen suites,
410 checks, green.

## 1.4.1-beta.4 - 2026-12-07 (beta channel)

**An overflowed tab strip stays sane.** The strip rebuilds on every
render - favicons, titles and loading spinners all repaint it - and
every rebuild reset its scroll position to the far left. With more
tabs than fit, the strip kept snapping back while you were reading
tabs further right:

- **The scroll position now survives every render.** A plain repaint
  (a background title update, a favicon landing) restores the exact
  scroll you had; nothing yanks the strip to its start anymore.
- **Switching to a tab scrolls it into view.** Ctrl+Tab cycles,
  closed-tab reopens, close-shifts and workspace switches could all
  land on an active tab that was scrolled out of sight - the active
  tab is now always revealed when it changes.
- **The mouse wheel scrolls the strip.** The scrollbar is hidden by
  design and tabs shrink only to a 52px floor, so a mouse user had no
  way to reach the overflowed tabs at all; a vertical wheel notch now
  scrolls the tabs horizontally (Edge parity). Guests never see this -
  the handler lives in the app UI document.

Verified against the running app: the wssync suite grew to 45 checks
(a 30-tab lazy-mounted workspace overflows the strip; scroll survival,
into-view activation, wheel scrolling and the three source tripwires),
inside the full gate - sixteen suites, 404 checks, green.

## 1.4.1-beta.3 - 2026-12-07 (beta channel)

**Closed tabs come back as they were, and the pinned block holds on
every reorder path.** Run 17 fixed the drag engine; the two remaining
reorder paths that could still break the pinned-tabs layout get the
same treatment:

- **Reopening a closed pinned tab lost the pin.** The recently-closed
  stack stored `pinned` on every entry and never read it: Ctrl+Shift+T
  (and the tab menu's Reopen entries) brought a closed pin back as a
  plain unpinned tab at the strip's end. Reopens now restore the pin
  AND the tab's original position - the untouched tabs keep theirs.
- **The context menu's Move left/right could walk a tab across the
  pinned-block boundary** - a pin into the unpinned tabs, an unpinned
  tab into the pin block - the same layout break the drag fixes
  protected. Moves now clamp at the boundary, and every reorder path
  (drag finish, menu move, reopen) funnels through one shared
  pins-first partition that heals the stored order.
- A legal move inside the unpinned group still swaps, of course.

Gate coverage moved with the behavior: the wssync suite grew to 38
checks (live reopen + move checks against the running app), gate now
sixteen suites / 397 checks, green.

## 1.4.1-beta.2 - 2026-12-06 (beta channel)

**The tab strip drag engine got a correctness pass.** Two real bugs from
triage, plus a hardening:

- **Dragging a tab to the end of the strip never worked.** The
  drop-at-end branch compared the dragged tab against the strip's last
  element child - which is the new-tab BUTTON, so the condition could
  never match. The right half of the last tab was a dead drop zone (and
  a pinned tab could not move right within its block at all).
- **Dragging ignored pinned tabs.** A pinned tab (compact, favicon-only)
  could be dragged out of the pinned block and scattered mid-strip; an
  unpinned tab could drop inside the block; the stored order kept
  whatever mess resulted, so the pins-first layout broke across
  restarts. Pins now reorder only among themselves, unpinned tabs park
  after the last pin, and the model always stores pins first.
- **Middle-click no longer closes a pinned tab.** A pin means keep:
  unpin first, or use the context menu. Middle-click still closes
  unpinned tabs.
- **A release outside the strip can no longer strand a drag.** The
  move/release listeners live on the window now - a drop over the
  sidebar or the page area ends the drag cleanly instead of leaving
  text selection frozen.

Gate coverage moved with the behavior: the wssync suite grew to 31
checks (real CDP mouse drags against the live strip), gate now sixteen
suites / 390 checks, green.

## 1.4.1-beta.1 - 2026-12-06 (beta channel)

**Waking a slept workspace stops being a spike.** The 1.3.0 suspension
work (beta.8) tore hidden workspaces' webviews down after five idle
minutes - but the first switch back rebuilt EVERY tab's webview in one
go: a ten-tab workspace spawned ten guest renderers and started ten
page loads simultaneously, so the machine that was just un-burdened
took a wake-up spike and the workspace took seconds to become
interactive. The wake is lazy now:

- **Only the tab you return to re-attaches.** switchWorkspace (and the
  first-open-after-boot and navigate/reload attach fallbacks) attach the
  active tab's webview only; every other tab stays suspended with its
  strip entry and attaches on its first activation - the same on-demand
  path background tab creation already used. activateTab's on-demand
  attach is hardened to self-heal any missing view, so suspended ==
  no-webview everywhere.
- **Background tab creation keeps its eager attach** (browser parity:
  a middle-click or Ctrl+click tab is meant to load ready).
- Gate coverage moved with the behavior: the wssync suite grew to 24
  checks (active-only wake asserted, on-demand attach verified), and a
  uifix tripwire was re-pinned to the new call form.

The beta line also carries the v1.4.0 stable work from main (merged:
the CJK font kit - Noto SC + hangul fallbacks for fontless systems).
Gate: SIXTEEN suites, 383 checks green.

## 1.4.0 - 2026-12-06 (stable channel)

**Chinese, Japanese and Korean text now renders even when the operating
system has no CJK fonts at all.** Stripped-down Windows images (LTSC and
Server SKUs, clean VMs, old English installs without the East Asian
language pack) render every han character, kana and hangul syllable as
tofu boxes in every Chromium-based browser. Pigeonhole now carries its
own font kit and paints it in as the LAST resort - the OS's own fonts
are always preferred whenever they exist, so healthy systems never
change by a pixel.

### The kit

- **Bundled fonts, SIL OFL**: Noto Sans SC (variable weight, ~30k
  glyphs: han, kana, bopomofo, CJK punctuation and radicals) plus a
  hangul-only slice of Noto Sans KR - together ~8.7 MB under
  `app/fonts/`, license riding along.
- **Served from `phfont://`**, a dedicated internal scheme registered
  with `bypassCSP`, so even pages with strict Content-Security-Policies
  (`font-src 'self'`) load the kit. Deliberately its own scheme, NOT
  `pigeonhole://`, so the internal pages keep their own CSP enforcement.
- **Guest pages** get the kit injected at dom-ready - the same wiring as
  the built-in extensions - re-applied per navigation and after
  idle-suspension re-attach.
- **System-name aliases, gated by a tofu probe**: pages that NAME a
  system CJK font ("Microsoft YaHei", "MS Gothic", "Malgun Gothic",
  "PingFang SC", "Hiragino Kaku Gothic", ~60 names) get the kit on
  blind machines - but only after a canvas probe proves that machine
  really cannot render CJK (two different CJK strings drawing identical
  .notdef ink; `document.fonts.check()` cannot be used for this - it
  answers true for any family name in this Chromium). Healthy systems
  never get the aliases, so nothing shadows their real fonts.
- **The chrome, new tab page, error page and reader view** append the
  kit families last in every font stack; the chrome window itself loads
  the font bytes as in-memory FontFaces over a one-shot IPC at boot
  (its `file://` origin cannot fetch the scheme).

### Known limit (the honest one)

A page whose font stack is generic-only (plain `sans-serif`, no CJK
family named anywhere) still shows tofu on a CJK-blind OS: Chromium
resolves generic families against the OS font set, and a webfont cannot
claim generic family names (verified in the v1.4.0 dev spikes). CJK-
facing sites overwhelmingly name their CJK fonts - those are covered;
the generic-only tail is closed by installing the OS language pack.

Verified end-to-end by the new 29-check cjkfonts suite: a fontconfig
harness hides every CJK font from the whole app (a faithful stand-in for
the stripped-down OS), then zh/ja/ko named stacks, the kit by name, the
strict-CSP twin page, the new tab page and the chrome itself must all
render real glyphs on the blind leg - while the healthy leg proves the
system keeps its own fonts and the aliases stay out. Regression suites
green on the same tree: inject 8/8, theme 24/24, wsswitch 30/30,
history 26/26, extensions 31/31.

## 1.3.0 - 2026-12-05 (stable channel)

**The 1.3.0 line promoted to stable.** Everything that shipped across
v1.2.0-beta.10 through v1.3.0-beta.8 is now the stable release (v1.2.0
retired); the beta channel moves on to the next line. Fifteen E2E suites
green on this tree (44 + 31 + 22 + 8 + 37 + 14 + 20 + 15 + 30 + 21 + 26
+ 24 + 23 + 15 + 22 = 352 checks).

### Highlights of the 1.3.0 line

- **Workspace quick switcher (v1.2.0-beta.10)**: Ctrl+P type-to-filter
  palette over every workspace with numbered hue chips and the active
  tab as context; guest pages can open both palettes (Ctrl+K never
  fired inside pages before this).
- **Per-workspace user-agent override (beta.1)**: sites see the
  identity string you set instead of Pigeonhole's Chromium signature;
  applies live to already-open tabs, one-click reset to the default.
- **Per-workspace history manager (beta.2)**: live search over titles
  and addresses, per-entry delete, "Delete shown" for filtered sets,
  confirmed range clears (hour / 24h / 7 days / everything); clicking
  an entry reopens the page in its workspace.
- **Light theme (beta.3)**: System / Dark / Light color scheme that
  follows the OS live; the whole chrome follows (sidebar, modals, dock
  panels, new tab page, error pages) while web pages stay untouched.
- **Keyboard parity (beta.4)**: every README-advertised shortcut now
  reaches the app from inside pages (Ctrl+H, Ctrl+Shift+T/N/L,
  Ctrl+PageUp/PageDown) with Chrome-parity reserved keys.
- **Ctrl+wheel zoom (beta.6)**: Chromium's disabled wheel-zoom is
  captured in guest pages and routed through the same pipeline as the
  keyboard zoom (per-tab factor, persistence, UI in sync).
- **Reliability sweep (beta.7)**: the random error dialogs are gone
  (every network stream has an error listener; a bounded
  main-process error log records what really happened), blocked exits
  are enforced at every pool door, reload gives real feedback
  including a proper hard reload, and pool rotations report for
  background workspaces too.
- **The tab strip tells the truth (beta.8)**: background workspaces
  can no longer repaint the visible strip with their tabs; the strip
  always shows the workspace you are actually in.
- **Hidden workspaces sleep (beta.8)**: a workspace idle for five
  minutes has its webviews torn down while its tab list survives
  untouched - long sessions stop slowing the machine down, and the
  first switch back re-attaches exactly like an app-restart restore.

## 1.3.0-beta.8 - 2026-12-04 (beta channel)

**The second owner-reported-bug release: the tab strip lies between
workspaces no more, and long sessions stop slowing down.** Two fixes:

- **The tab strip now always shows the workspace you are actually in.**
  Background workspaces' pages stay alive and keep firing events (navigations,
  title and favicon updates, loading states) - and each of those events
  repainted the one global tab strip with *that background workspace's*
  tabs. Depending on timing you could switch into a workspace and see
  another one's tabs sitting in the strip; sometimes they even swapped back
  on their own. The strip now repaints for the active workspace only
  (model updates in the background still land; the strip re-renders the
  moment you switch in).
- **Hidden workspaces sleep after five minutes.** Nothing ever tore a
  hidden workspace's webviews down: every tab of every workspace you ever
  opened kept a live Chromium guest renderer process - heap, cache, timers -
  for the whole session, so the machine steadily slowed down the longer the
  day went. Now a workspace idle for five minutes has its webviews torn
  down while its tab list (urls, titles, favicons, pins) survives untouched;
  the first switch back re-attaches exactly like an app-restart restore
  (pages reload; per-tab zoom is preserved). The resident cost is now
  bounded by what you are actually looking at.

Verified end-to-end by the new 22-check wssync suite: a chatty background
page never repaints the visible strip across switch cycles, background tab
creation leaves the strip alone, idle sweeps tear hidden webviews down and
never touch the active workspace, suspend/resume re-attaches with reload
and zoom survival, plus source tripwires. Gate: FIFTEEN suites, 352 checks
green.

## 1.3.0-beta.7 - 2026-12-04 (beta channel)

**The owner-reported-bug release: error dialogs, the reload system, the
exit-status notifier, and Russian exits are gone.** Four fixes, each
verified end-to-end against a live fake proxy pool:

- **The boot-time / random "A JavaScript error occurred in the main
  process" dialogs are dead.** The trigger was `net::ERR_TUNNEL_CONNECTION
  _FAILED` (and friends) from `net.request` response streams that carried
  no `error` listener - Node re-throws unlistened stream errors into the
  main process, and Electron answered with a modal complaint. The updater's
  GitHub checks, the pool's proxy probes and the exit-IP test now settle
  their promises cleanly, and a last-resort `uncaughtException` /
  `unhandledRejection` net logs to a bounded `pigeonhole-main-errors.log`
  beside your data instead of interrupting you. A dead tunnel is a failed
  probe, not a dialog.
- **The reload system finally feels (and is) complete.** The button always
  worked - but a fast or cached reload changed nothing on screen, so it
  read as dead, and a lazily-suspended tab silently no-opped, and there was
  no cache-bypassing reload at all. Now the click feeds back (the icon
  spins, the tab shows its loading state from the very click), suspended
  tabs are attached before reloading, and **hard reload** arrives:
  `Ctrl+Shift+R` / `Shift+F5` / the menu's "Reload (ignore cache)" /
  shift-clicking the button all bypass the cache.
- **The exit-status notifier reports every swap.** Background workspace
  rotations were silent before - only the active workspace's swaps spoke.
  Every automatic replacement, upgrade or retirement now reports, naming
  the workspace when it is not the one on screen.
- **Russian exits are banned from the free pool** (owner policy: blocked
  by most sites, useless in practice). Blacklisted candidates are never
  probed, never verified, never restored from the pool cache, and an exit
  already assigned from an earlier build is retired by the supervisor's
  first sweep and swapped for a clean one - without reloading your pages.

Fourteen E2E suites green - 330 checks (two new suites: the uifix suite
23 checks - reload button/feedback/hard-reload/trail ladder - and the
rupool suite 15 checks, driving a live fake pool through the RU ban, the
tunnel-killer survival and the rotation toasts end-to-end).

## 1.3.0-beta.6 - 2026-12-04 (beta channel)

**A mouse-input parity pass, and it found a dead gesture: ctrl+wheel
zoom.** The keyboard path (`Ctrl+=` / `Ctrl+-` / `Ctrl+0`) worked, but
rolling the wheel with ctrl held inside a web page did nothing at all -
Electron ships Chromium's browser-level wheel-zoom gesture disabled, and
the wheel event just scrolled the page. The gesture is now captured where
it can be cancelled: a tiny injected script stops the scroll and skips
events a page widget already handles (a map keeps its own zoom instead of
double-zooming), then the zoom routes through the same per-tab pipeline
as the keyboard path, so the factor, its persistence and the UI stay in
sync. Wheel-up zooms in, wheel-down out (Chrome parity), and a smooth
wheel burst counts as one step, not thirty. Wheel and click activity also
feed the idle lock the same way guest key presses do, so in environments
without an OS idle clock, scrolling a long article no longer counts as
being away. Twelve E2E suites green - 292 checks (quick-switcher suite
23 -> 30, driving real wheel input through the guest contents).

## 1.3.0-beta.5 - 2026-12-04 (beta channel)

**A light-theme completeness sweep.** Beta.3's var-ification was audited
surface by surface and a handful of dark-palette literals survived: the
drag-to-reorder ghost tile carried a duplicate box-shadow that overrode
the themed shadow, and the danger button border plus the health/status
dot glows were hardcoded to the dark-theme hues, so light mode rendered
slightly off colors. New `--danger-line` / `--success-line` custom
properties in both theme blocks; every chrome surface now follows the
theme in both directions (verified by computed-style probes in the
suite). Deliberately kept as designed: the dark modal scrims, the
near-black lock screen and the webview's white loading background.
Twelve E2E suites green - 285 checks (theme suite 20 -> 24).


## 1.3.0-beta.4 - 2026-12-03 (beta channel)

**A stabilization pass over the 1.3.0 line, and it found one real gap:
the keyboard.** The shortcuts table promised `Ctrl+H`, `Ctrl+Shift+T`,
`Ctrl+Shift+N`, `Ctrl+Shift+L` and `Ctrl+PageUp`/`Ctrl+PageDown`, but
inside a web page those keys fell through to the guest - only `Ctrl+K`
and `Ctrl+P` were mapped on the guest side, so the history manager's own
shortcut was dead exactly where you spend your time. Guest pages now
honor the full advertised keyboard surface, matching the keys Chrome
itself reserves at the browser level; shifted combos are matched before
their plain counterparts, so `Ctrl+Shift+T` reopens a closed tab instead
of opening a new one. `Ctrl+B` stays chrome-only on purpose - pages keep
it for editor bold. The README shortcuts table gains the missing
`Ctrl+H` row and an honest note about that one shell-only key. Twelve
E2E suites green - 281 checks (keyboard tripwires added to the history
and quick-switcher suites).

## 1.3.0-beta.3 - 2026-12-03 (beta channel)

**The fourth and last planned 1.3.0 item: a light theme.** Settings →
Appearance → Color scheme picks System, Dark or Light. System follows
your OS and flips live, mid-session. Dark stays the default, so nothing
changes for existing users until they opt in. The light mode re-tunes
the whole design system - warm paper surfaces, a darkened amber accent
for contrast, lighter shadows, and per-workspace tiles that keep their
hue on light backgrounds. Every previously hardcoded color moved into
custom properties, so modals, dock panels, the sidebar, scrollbars, the
new tab page and even the offline error page all follow the setting (the
chrome appends the theme to error-page URLs and the new tab page gets it
injected at serve time). Pages on the web are never recolored. Twelve
E2E suites green - 277 checks (the new 20-check theme suite included).

## 1.3.0-beta.2 - 2026-12-03 (beta channel)

**The third 1.3.0 item: per-workspace history management.** The clock
button in the top bar (or `Ctrl+H`, or the workspace context menu) opens
a history manager for the active workspace: every page it visited,
newest first, with a live search over titles and addresses, a per-entry
remove on hover, and one-click range clears - Last hour, Last 24 hours,
Last 7 days, Everything - each behind a confirmation. Clicking an entry
reopens that page in its workspace. Search-filtered lists can be deleted
as a set ("Delete shown"), which makes "remove everything from this
site" a two-click operation. The address-bar suggestions stay in sync
with every change. Eleven E2E suites green - 257 checks (the new
25-check history suite included).

## 1.3.0-beta.1 - 2026-12-03 (beta channel)

**The second 1.3.0 item: per-workspace user-agent override.** Workspace
settings gains a User agent section - paste a different browser identity
string and every page in that workspace sends it instead of Pigeonhole's
Chromium signature (handy when a provider distrusts unusual browsers);
clear it, or hit Reset to default, to return to the stock identity. The
override applies live: the open tab reloads and the new identity is sent
from the very next navigation, while cookies, storage and every other
isolation layer stay untouched. Values are capped at 500 characters,
control characters stripped, and non-strings are rejected loudly. Ten E2E
suites green - 232 checks (the new 21-check user-agent suite included).

## 1.2.0-beta.10 - 2026-12-02 (beta channel)

**The "past 9, from the keyboard" release - the 1.3.0 line opens.** First
item of the 1.3.0 roadmap: a workspace quick switcher. `Ctrl+P` opens a
type-to-filter palette of every workspace - numbered hue chips like the
sidebar tiles, the active tab as context, honest keyboard hints (Ctrl+1..9
for the first nine, Ctrl+P beyond) - Enter switches, Esc closes, and a
quiet sidebar paging hint appears only when there are more than nine
workspaces (it disappears again when the count fits the keys). Guest pages
can now open both palettes: `Ctrl+K` never fired inside pages before this.
Also on this build: the stable line's docs and hygiene fixes (README
verification pass, .gitignore) synced back into the beta branch. Nine E2E
suites green - 211 checks (the new 20-check quick-switcher suite included).

## 1.2.0 - 2026-12-02 (stable channel)

**The 1.2 line promoted to stable.** Everything that shipped across
v1.2.0-beta.4 through v1.2.0-beta.9 is now the stable release (v1.1.0
retired); the beta channel moves on to the 1.3.0 line. Eight E2E suites
green on this tree (44 + 31 + 22 + 8 + 37 + 14 + 20 + 15 = 191 checks).

### Highlights of the 1.2 line

- **Per-workspace proxy routing**, hardened through nine beta releases:
  dead exits heal the failed page automatically, rotation is
  probe-gated, and recovery never touches live pages.
- **Exit-IP connection test**: "Test exit IP" in the proxy menus proves
  what each workspace actually got.
- **Built-in extension system**: Spell Check, Tracker Shield, Video
  Speed, Ad Shield (levels + per-site pause); History Guard retired.
- **Security hardening (beta.6)**: WebRTC leak closed, site-capability
  prompts, LAN-sync rate limits, app-lock throttling, updater helper
  randomization.
- **Duplicate-exit warning (beta.8)**: live + typed warnings in
  workspace settings and amber sidebar dots when two workspaces share
  an exit address.
- **Sidebar status dots (beta.9)**: green = verified healthy exit, gray
  = direct, red pulsing = dead exit healing; the amber dot wins when
  both apply, tooltips carry country + measured latency.
- **Vault import (beta.9)**: a vault-export JSON merges back into the
  workspaces it names - identities only when empty, accounts upsert per
  origin + email, password-less entries skipped.
- **App-lock fix (beta.8)**: the lock screen names the brute-force
  backoff wait instead of a lying "Wrong PIN".

See the 1.2.0-beta.* entries below for the full per-release history.

## 1.2.0-beta.9 - 2026-12-01 (beta channel)

**The "the sidebar can tell you how your routes are doing" release.** Third
autonomous maintenance pass: the last planned 1.2-line QoL item (per-tile
status dots) shipped, and the vault learned to import what the export writes.
Eight E2E suites green on this tree (44 + 31 + 22 + 8 + 37 + 14 + 20 + 15 =
191 checks).

### Added

- **Sidebar proxy-health status dots (last planned 1.2-line item).** Every
  tile now quietly carries the state of its route, on the corner opposite
  the amber shared-exit dot:
  - green = the exit is verified healthy (the tooltip names the country and
    the measured latency);
  - gray = the workspace is direct - traffic leaves under your real IP;
  - red, pulsing = the exit stopped answering and the pool is already
    finding a replacement;
  - a custom proxy outside the pool stays green with an honest tooltip
    ("outside the pool, not monitored"); while the pool is still booting
    nothing is claimed at all.
  One dot per tile: the amber shared-exit dot wins when both would apply,
  and the composed tooltip always carries both lines. The dots refresh on
  every sidebar render, on the pool's own sweep/rotation events, and on a
  slow fallback interval - a route can die and heal with no UI action.
  Backed by a new `ph:pool-health` census in the main process that mirrors
  the supervisor's dead/churn semantics (failures are forgiven during an
  interface-churn window, so a VPN hop never flashes red).

- **Vault import (JSON).** The counterpart to the existing export: pick a
  vault-export file and it merges into the workspaces it names. The guards
  that matter for a file full of plain-text secrets:
  - an identity only ever fills an EMPTY identity - a live one is never
    overwritten silently;
  - accounts upsert per origin + email, so re-importing rotates the stored
    password instead of duplicating the row;
  - password-less entries are skipped - an empty string can never clobber
    a stored secret;
  - workspace names the file mentions but the store does not have are
    counted in the report, not guessed at;
  - the vault header gains an Import button next to Export and the toast
    reports exactly what was set, updated and skipped.

### Tests

- New `test-dots` suite (20 checks): census verdicts, gray/green/red dots
  with honest tooltips, the amber-wins rule with a composed tooltip, and
  the full lifecycle - every fake exit killed turns the tile red with no
  lying swap while the pool is empty, reviving them heals it back to
  green. The shared fake-pool harness gained `restart(name)` (rebuild a
  killed fake on the same port) and the HTTP fakes learned `kill()`.
- New `test-vault` suite (15 checks): match-and-fill, skip-live-identity,
  upsert-rotates, unknown names, the empty-password guard, rejection of
  non-vault JSON, and the imported secret decrypting back exactly.

## 1.2.0-beta.8 - 2026-12-01 (beta channel)

**The "two identities should not share one IP" release.** Second autonomous
maintenance pass: the roadmap's duplicate-exit warning shipped end to end, a
real lock-screen bug fixed, and the LAN-sync suite updated to the protocol
that actually exists. Six E2E suites green on this tree (44 + 31 + 22 + 8 +
37 + 14 checks).

### Added

- **Duplicate-exit warning (roadmap item).** Two workspaces exiting through
  the same address share one public IP - which defeats identity separation.
  The pool already avoided handing out doubles (it shares an exit only as a
  last resort), but nothing told you when it happened. Now:
  - the pool keeps a live census of every exit address and who uses it
    (`ph:pool-dupes` IPC), covering pool-assigned and custom proxies alike;
  - workspace settings shows a warning pill naming the other workspace and
    the shared address, live - it updates when an auto exit lands or rotates;
  - typing a custom proxy whose address another workspace already exits
    through (pool-routed ones included - previously only custom-vs-custom was
    compared) flags it while you type, not just when you open the modal;
  - the sidebar marks shared-exit tiles with a small amber dot; the hover
    tooltip and the tile title say who shares the exit;
  - nothing rotates automatically - you may have a reason, and swapping an
    exit under a logged-in account would break it. The warning just says it.

### Fixed

- **The lock screen said "Wrong PIN" for your correct PIN.** After one wrong
  attempt the brute-force backoff refuses every entry for a wait (1s, 2s,
  4s...) - including the right PIN - but the lock screen only ever printed
  "Wrong PIN", so an honest user retyping correctly saw the lie. It now shows
  "Too many attempts - wait Ns" while the backoff runs.

### Tests

- The beta.7 feature suite was lagging behind two shipped changes: S7 now
  honors the PIN backoff (and asserts the wait is reported), and S8 was
  rewritten for the decision-driven LAN sync protocol - an unsolicited peer
  bundle changes nothing, and a `sync-request` over the wire returns the full
  bundle. The old checks tested the retired auto-merge model (37 checks now).
- New duplicate-exit suite (`scripts/test-dupes.mjs`): the census starts
  clean, reports both members of a shared exit, the modal warns live, a
  direct workspace stays quiet, the typed warning catches pool collisions,
  the sidebar dots appear and clear (14 checks).

## 1.2.0-beta.7 - 2026-12-01 (beta channel)

**The "no silent failures in settings" release.** First autonomous
maintenance pass: a validation bug fixed, tooling cleaned up, docs synced
with what actually shipped. Both E2E suites re-verified green on this tree
(44 + 31 + 22 + 8 checks).

### Fixed

- **A per-site Ad Shield rule with a malformed address saved nothing and
  said nothing.** The settings handler silently threw away site rules whose
  origin did not parse - you toggled "pause blocking on this site", it
  looked saved, and nothing was stored. Malformed origins are now rejected
  with a clear error, and accepted ones are normalized before they reach
  the store (path/query stripped, host punycoded), so the rule you see is
  the rule you get.
- `scripts/boot-probe.mjs` no longer hardcodes a machine-specific absolute
  path; it finds the repo from its own location, so it runs from any clone.
- The committed-but-empty `scripts/quick-ipc-check.mjs` stub is gone.

### Docs

- The roadmap now matches reality: the exit-IP connection test shipped in
  the 1.2 line, the extension lineup is current (Spell Check, Tracker
  Shield, Video Speed, Ad Shield - History Guard retired), and what is
  genuinely still planned (duplicate-IP warning, sidebar status dots) is
  listed as such.

## 1.2.0-beta.6 - 2026-12-01 (beta channel)

**The hardening release: same experience, smaller attack surface, less
background hum.** A full audit pass over security and performance with a
strict rule - nothing a user can see may regress. Every fix below either
closes a concrete vulnerability, removes background waste, or repairs a
feature that was silently broken.

### Security

- **WebRTC can no longer leak your real IP through a proxy exit.** The
  classic WebRTC leak (non-proxied UDP candidates broadcasting the
  machine's actual addresses while pages ride a proxy) is closed: WebRTC
  traffic follows the same route the pages use. Calls keep working; the
  direct-UDP shortcut is gone.
- **Site capabilities now prompt - nothing is silently granted.** Camera,
  microphone, location, notifications, clipboard reading, screen sharing
  and friends each get a single prompt with *Allow / Always / Block*, the
  decision remembered per site. Harmless capabilities (fullscreen, pointer
  lock, DRM) pass silently; hardware access no web page needs (Bluetooth,
  USB, serial, HID, MIDI, font enumeration, file-system, window
  management, idle detection) is denied outright. A stock Chromium
  auto-grants a long tail of these - Pigeonhole now fails closed by
  default, which is the whole point of an isolation browser.
- **LAN sync cannot be used as a CPU drainer.** Every sealed frame costs a
  scrypt derivation, and an attacker on the network could buy unlimited
  derivations by spamming discovery beacons or reconnecting to the TCP
  port. Beacons are now rate-limited per source address, oversize
  datagrams are dropped unread, and reconnect floods are refused for a
  minute after ten connections in ten seconds. Real devices beacon every
  few seconds and never notice.
- **The app lock throttles brute force.** Each wrong PIN doubles the wait
  before the next attempt is even evaluated (1 s up to 30 s). A correct
  PIN always works immediately; a 4-digit brute force goes from minutes
  to months.
- **The updater helper can no longer be pre-planted.** The detached
  PowerShell helper no longer lives at a predictable path in the shared
  temp directory (a code-execution vector on multi-user machines); each
  run uses a random exclusive file.

### Fixed (silent breakage from the audit)

- **`target=_blank` from a background workspace opened in the wrong
  workspace.** Three code paths read a `session.partition` property that
  does not exist in Electron - it has been `undefined` forever, silently.
  Window-opens now land in the workspace that spawned them, right-click
  "open in new tab" targets the right workspace, and per-workspace
  blocked-ad counters finally count per workspace.
- Ad Shield per-site override keys are validated as origins.

### Performance

- **The internal error page is no longer re-read from disk on every
  failure** - it is cached like the new-tab page.
- An idle Pigeonhole with pages open does essentially nothing: form
  detection bursts after page events then goes quiet, sync status pushes
  only reach an open panel, and the idle, wake and sweep timers are all
  event-driven or slow-cadence. No polling storms, no periodic IPC, no
  disk churn - viable on old office hardware.

# Changelog

## 1.2.0-beta.5 - 2026-12-01 (beta channel)

**The "why do I have to keep hitting reload" release.** Free-pool exits die
without warning - that is their nature. Making YOU notice is not: every
failure path in this beta heals itself, and every recovery path runs under
your feet instead of under your pages. The new beta10 E2E suite proves it by
killing exits under live pages and watching the pages come back on their own.

- **A dead exit now heals the page that failed, not just the route.** When a
  page fails through a pool exit - a timeout, a reset, a refused or
  unresolvable connection, not just the explicit proxy errors - Pigeonhole
  first runs a quick liveness probe on the exit itself: dead means rotate and
  retry the exact page you were loading, automatically, with no error-page
  flash; alive means the site is having a bad day, and you get the honest
  error page immediately. Blindly rotating healthy exits for dead sites is
  gone.
- **Tabs parked on the error page retry themselves after a background swap.**
  The supervisor still swaps dead exits without touching rendered pages -
  and now the tab that already failed goes back to its real target through
  the new exit on its own, instead of sitting on the error page until you
  reloaded it by hand.
- **The reload button always works, and relaunches never open on stale
  errors.** A tab parked on the error page reloads its REAL target (the
  error URL always carries it), and a relaunch restores such tabs to their
  target page instead of booting straight into yesterday's error screen.
- **Locking the screen no longer touches anything.** Screen unlock is not a
  wake: the full network recovery now runs only after the machine actually
  slept (on resume, or on the unlock that follows a real suspend) - once,
  never twice in a row - and it heals by closing the stale connections so
  new requests re-dial through the current routes. VPN/Tailscale flaps get
  the same treatment. Rendered pages never reload for any of it.
- **Duplicated workspaces with several tabs are actually usable.** A one-line
  id bug made every cloned tab share a single id - and therefore a single
  webview: tabs two and up showed the first tab's page and every navigation
  fought over it. Each cloned tab now gets its own webview, verified end to
  end.
- **Sync FROM rebuilds the visible chrome.** After a full sync replaced the
  store, the replaced workspaces' hidden containers kept running under the
  sidebar forever. The chrome now reconciles to exactly the synced set.
- **Workspaces adopted by a sync get working new-tab and error pages.** The
  fallback that attaches the internal `pigeonhole://` protocol to
  webview-created sessions checked a `session.partition` property that does
  not exist in Electron - it has silently matched nothing, ever. Every
  workspace created by a full sync (which never passes through the
  workspace-creation IPC) ended up in a partition with no protocol handler:
  its new-tab page and its error pages could not load at all, which looked
  exactly like "the browser is broken after syncing". Adoption now attaches
  a full session, and the fallback identifies workspaces by session identity.
- **A Sync click can no longer silently do nothing.** The first connection
  between two freshly linked devices can lose the tie-break moments after the
  handshake - a Sync button that wrote into that dying socket just... sent
  nothing, forever, with a cheerful toast claiming it was on its way. Sync
  frames are now written with delivery verification, the pull waits for the
  bundle to actually arrive, the push waits for the receiver's confirmation,
  and a dropped transfer re-requests itself once on a fresh line before
  failing visibly. A cookie-flush that stays silent could no longer wedge the
  whole apply.
- **The idle lock no longer locks you out while you read.** Focus inside a
  page produced no activity ticks, so reading or watching in a workspace
  for your idle limit locked the app on you. Idle now follows the OS-wide
  clock (input anywhere counts, including inside pages), and key presses in
  pages feed it too.
- **Lighter pages.** Form detection no longer runs a full DOM scan every
  1.6 seconds forever: a burst of scans right after each page event, then a
  slow background cadence - the same time-to-offer for real forms at a
  fraction of the cost. LAN sync also stops serializing the device list
  over IPC every three seconds when nobody is listening.
- The Atomic Mail Inbox tile on the new-tab page opens the app
  (atomicmail.io/app) instead of the site root. A pool refresh that throws
  unexpectedly can no longer wedge the single-flight guard. Deleted
  workspaces drop their traffic-meter bookkeeping. The beta.9 suite no
  longer hardcodes a machine-specific path.

## 1.2.0-beta.4 - 2026-11-30 (beta channel)

**The sync system, rebuilt around how you actually use it.** The old
model (any device that knew the passphrase could quietly merge into
yours, IP boxes, file bundles) is gone. In its place: devices first,
consent second, direction third.

- **Devices on your network appear on their own.** A discovery list in
  Settings → Sync shows every Pigeonhole on the same LAN (and on
  Tailscale/VPN when added by address). Nothing syncs just because two
  devices can see each other.
- **Link with the shared secret.** A device's Sync buttons stay greyed
  out until you type the secret on its card. The secret seals every
  transfer; an unlinked device can never push anything to you.
- **Sync FROM / Sync TO, with an overwrite warning.** Each direction is
  an explicit click behind an "are you sure - this overwrites" confirm.
  The sync is TOTAL and directional: workspaces, identities, vault
  passwords, tabs, history, settings AND per-workspace cookies - so
  pages open already signed in on the receiving device.
- **The IP box that cleared itself is dead.** The sync panel no longer
  re-renders its inputs; only the device rows refresh, so typing is
  never clobbered mid-word.
- **Wake from sleep no longer kills every proxy.** `powerMonitor`
  resume/unlock forces a proxy revalidation and rotation sweep instead
  of trusting stale connections.
- **Restart keeps you signed in.** Tab URLs persist on every navigation
  (not just app-level ones), and pending tab saves flush on close - no
  more logging into everything again after a relaunch.
- **No more loading-bar pulse.** Re-applying an unchanged proxy config
  is now a no-op; pool sweeps show a quiet "checking exits…" chip in
  the bottom-left instead of reloading your pages.
- File-transfer sync (Export/Import bundle) is fully removed - the
  network sync covers it.

## 1.2.0-beta.3 - 2026-11-29 (beta channel)

**The fix for "the sync buttons do nothing".** The passphrase dialog had a
one-line bug: it closed itself *before* resolving its promise, and a
promise only settles once - so every passphrase prompt in the app
resolved to nothing and the callers silently gave up. That is why
"Start network sync...", "Export full bundle...", "Import from a bundle
file..." and the per-workspace move all appeared dead in beta.2 - and,
almost certainly, why the old folder sync never set up for you back in
beta.1 either. The engine was fine; the door was just jammed.

- `promptForPassphrase` now settles first and lets the modal framework
  close it (the same pattern `confirmModal` already used).
- The beta.8 suite now CLICKS the real DOM path - start, passphrase,
  Seal, enabled panel, Sync now, Stop syncing - so a dead button can
  never ship silently again. 233 E2E checks green.
- Everything else from beta.2 stands: LAN sync (Tailscale pairing by
  address), the VPN/Tailscale proxy fix, and the beta-off downgrade to
  v1.1.0.

## 1.2.0-beta.2 - 2026-11-29 (beta channel)

The folder-based sync from beta.1 is gone - replaced by sync over the
network you are already on, plus the Tailscale fixes.

- **LAN sync replaces folder sync.** Devices on the same network discover
  each other (multicast beacons) and speak a sealed TCP protocol:
  manifest → want → per-workspace bundles. The monotonic merge engine
  (per-workspace last-writer-wins + tombstones) is unchanged and still
  guarantees an older peer can never roll anything back. Wrong-passphrase
  peers are refused at the handshake.
- **Tailscale / virtual networks:** pairing by address (100.x.y.z:port
  works; the sync UI shows each device's addresses, Tailscale ones
  labelled). Multicast does not traverse tailnets, which is exactly why
  manual pairing exists.
- **VPN/Tailscale proxy fix.** Running a VPN used to break every
  workspace exit: the app now watches the interface list, and on any
  change re-applies all workspace proxies (resetting Chromium's stale
  proxy resolution) and puts the free pool in a churn window - no swap
  thrash, failure streaks forgiven, one re-verification sweep after the
  dust settles.
- **Leaving the beta works.** Turning Beta updates off now offers the
  step DOWN to the current stable release (v1.1.0): a consent toast, then
  the same download-and-apply-on-quit path as updates. Downgrades never
  auto-download.
- The one-off bundle file export/import (full or single workspace)
  remains for moves without a shared network; the beta.1 folder-sync
  passphrase migrates over automatically.
- 227 E2E checks green, including a new beta.8 suite: two app instances
  pair and exchange workspaces/tabs/deletions over the wire, a raw-socket
  peer proves the never-backwards rule at protocol level, and the
  downgrade path is checked against a mock release feed.

## 1.2.0-beta.1 - 2026-11-27 (beta channel)

The beta.7 build, from the user-picked feature list - plus the sync engine
that was the custom request.

- **Cross-device sync, never backwards.** A sealed bundle (workspaces,
  identities, vault passwords, tabs, history, mail backups, settings) is
  written to a folder of your choosing and merged from it on every device.
  Per-workspace last-writer-wins + deletion tombstones mean older snapshots
  can never roll back newer data - importing a stale bundle is a no-op by
  construction. One-off export/import (full or single-workspace) rides the
  same machinery. Settings → Sync.
- **Ctrl+K tab switcher** across every workspace, jump straight to the hit.
- **Ctrl+Tab workspace cycler** (MRU order, commit-after-pause) and
  **Ctrl+1..9** tile jumps. In-workspace tab cycling moved to
  Ctrl+PageUp/PageDown.
- **Undo close tab** (Ctrl+Shift+T) with a per-workspace recently-closed
  list in the tab menu.
- **Pinned tabs**: compact, persisted, exempt from "close others".
- **Duplicate workspace**: tabs, route and group carry over; a fresh
  identity is pre-armed in the wizard on the same provider.
- **Workspace groups** in the sidebar: named, collapsible sections; file
  tiles by drag or right-click.
- **App lock**: Ctrl+Shift+L PIN lock (scrypt-hashed), idle auto-lock and
  lock-on-minimize options, unlock in place.
- **Reader view** (Ctrl+Alt+R) and **picture-in-picture** (Ctrl+Alt+P) via
  the page right-click menu.
- **Traffic meter**: approximate per-workspace byte counters in the status
  bar and network menu.
- Fixed a latent tab-persistence bug: a change in workspace B could cancel
  workspace A's still-pending tab save (shared debounce timer) - saves are
  now per-workspace.
- 207 E2E checks green (new beta.7 suite: 35 checks covering every feature
  above, including a live peer-bundle merge proving older data never wins).

## 1.1.0 - 2026-11-27 (stable)

The whole 1.1.0 line, promoted from six beta rounds to the main update
channel. From 1.0.6, in one update:

- **Per-workspace proxy routing, automatic.** Free community proxy pool with
  verification, scoring and proactive failover; or bring your own
  SOCKS5/HTTP proxy per workspace. Browsing never silently degrades.
- **Built-in extensions.** Video Speed Control, Ad Shield with levels and
  per-site pause, spell check, quick panel.
- **Email that asks for nothing personal.** The wizard walks a no-phone
  provider signup (Atomic Mail by default), generates the identity, fills
  the form; Google consent walls and unusual-traffic walls are handled
  automatically. The beta.5 disposable-address experiment was removed again
  in beta.6 - real providers only.
- **Mail backups, captured per workspace.** Backup/recovery files from your
  mail providers are recognized on download, kept out of the Downloads
  folder and stored with the workspace that owns the mailbox, including a
  legacy sweep of existing Downloads files.
- **The chrome polished.** Fullscreen that actually fills the window; the
  statusbar flush with the bottom at every zoom; a reload button that
  retries the page you wanted, not the error page; workspace trails that
  shrink and fade with your switching history - and whose length follows
  the workspace count (short trails for few workspaces, since you cannot
  be far "back" anyway); drag-to-reorder tiles with self-healing numbers.
- **The exe has its icon back.** Every zip since the build moved to the
  manual reproducible script shipped with Electron's generic icon - the
  amber pigeonhole mark and a proper version stamp are embedded into
  Pigeonhole.exe again.
- Plus: live-applied settings, page-result feedback for seamless proxy
  rotation, update self-service with staged downloads, and a 172-check
  E2E battery over the whole stack.

## 1.1.0-beta.6 - 2026-11-27 (beta channel)

Fixes for the beta feedback that piled up: the disposable-email experiment is
gone (real providers only, Atomic Mail by default), fullscreen actually
works, the bottom of the window sits where it should, the reload button
reloads the page you wanted, workspace trails shrink as well as fade, and
mail backup files now file themselves.

- **Instant addresses removed.** The mail.tm / mail.gw disposable-mailbox
  system is gone entirely (client, IPC, wizard flow, store records). Its
  domains are on the disposable-address blocklists the big sites use, so
  accounts built on them got refused exactly when it mattered - a
  disposable mailbox defeats the point of having one. The wizard is back to
  real providers only, with **Atomic Mail preselected** as the default:
  no phone, nothing personal, seed-phrase recovery, tolerant of shared
  exits. (The provider registry keeps Proton, Mailfence and Tuta; the
  disposable record on existing workspaces is dropped on load and the
  identity email/password you saved stay.)
- **Fullscreen fixed.** A page going fullscreen (video, slides, games) used
  to stay boxed inside the content area - Chromium only sizes the guest to
  the webview element, and the chrome-hiding rules for the page-fullscreen
  state never existed. They do now: entering page fullscreen steps the whole
  chrome aside and the page takes the entire window; leaving restores the
  exact layout. F11 / the toolbar button / the View menu all still toggle
  window fullscreen.
- **The window bottom is flush again.** With Settings -> Appearance set to
  Compact or Large, the chrome is CSS-zoomed 90%/110% - but `100vh` does not
  scale with zoom, so the statusbar floated 10% above the window bottom (or
  was clipped off-screen). The app height is now compensated for the zoom
  factor, and appearance changes apply live (the settings IPC now notifies
  the chrome).
- **The reload button works after an error.** A failed load parks the tab on
  the internal error page, and the reload button was reloading that error
  page - endlessly. It now parses the failed URL back out of the error page
  and reloads the page you actually wanted.
- **Recency trails, Opera-GX style.** The bar on each workspace tile still
  marks where you have been, but now it SHRINKS as well as fades: the
  workspace you used last carries a tall bright bar in its hue, and every
  workspace you switch through after that makes it one step shorter and more
  transparent until it disappears.
- **Mail backup files, captured per workspace.** No-phone providers hand out
  backup and recovery files (Tuta's export container, key/seed exports).
  Pigeonhole now recognizes a backup-looking download in a workspace with a
  mail identity, keeps it out of the Downloads folder, and stores it with
  that workspace (workspace settings -> *Mail backup files*, with show-in-
  folder and a manual rescan). On boot the Downloads folder is swept for
  legacy backups: files whose name ties them to exactly one current
  workspace identity are imported (marked "from Downloads"); anything that
  matches nothing - or several - is left untouched. Deleting a workspace
  removes its backups with it.
- **Bug fixes found along the way:** settings changes now apply immediately
  instead of silently waiting for a restart (settings IPC sends state
  changes); externally created workspaces render their sidebar tile right
  away; the wizard's provider step preselects cleanly.
- E2E: new `scripts/test-beta6.mjs` (42 checks) covering the Atomic default,
  the removal, the reload-after-error retry (flaky server), window-bottom
  geometry at every zoom, the trail shrink/fade ladders, both fullscreen
  modes, live backup capture (by provider host and by address), the legacy
  Downloads sweep with left-behind files, backup lifecycle, renumber/
  reorder/drag, gconsent and the guided-flow regression. The beta.5 suite
  (built around the removed instant flow) is retired; all other suites pass
  unchanged: pool 27+21, UI 43, v1.0.5 20, updater 17.

## 1.1.0-beta.5 - 2026-11-27 (beta channel)

Email that just works, workspaces that stay tidy, and Google that stops
getting in the way. The headline: you no longer have to fight any provider's
signup form - the wizard can create a real mailbox for you, automatically.

- **Instant addresses (mail.tm / mail.gw).** A new first choice in the email
  wizard: *Get an instant address (automatic)*. One API call creates a real
  working mailbox - no CAPTCHA, no forms, no phone, no personal data - and
  saves it as the workspace identity. The wizard then shows a **live inbox**:
  verification mails appear as they arrive, each one expands to its text and
  links, and links open in the workspace with one click. A new mail pops a
  toast. The API traffic goes out on Pigeonhole's own connection - never
  through the workspace proxy - so the mailbox keeps working exactly when
  proxied browsing is having a bad day. Powered by the free mail.tm service
  (mail.gw fallback), with attribution shown in the wizard and the docs.
- **Email providers re-researched and fixed (November 2026).** mail.com and
  GMX are out: both gate signup behind a phone number, and both are hostile
  to shared/proxy IPs. **Atomic Mail** is in: nothing personal at signup
  (name, address, password), seed-phrase recovery, unlimited free storage.
  Tuta is demoted with an honest warning - VPN/proxy signups sit in a 48h+
  approval queue and unused free accounts get deleted - and Mailfence carries
  the shared-IP warning. Proton stays the recommended real provider. All
  provider links re-verified.
- **Workspace numbering that heals itself.** Deleting a workspace renumbers
  the rest (1..N) immediately - no more "Workspace 7" when there are three.
  Creating after a delete continues from N+1.
- **Drag to reorder workspaces.** Grab any tile and drop it where you want
  it - numbers update automatically, as do Alt+N shortcuts and the sidebar
  order. Right-click a tile for *Move up / Move down* if dragging is not
  your thing.
- **New switch tracker.** The old glow-trail and status dots are gone. Every
  tile now carries a small bar on its right edge: full and bright on the
  active workspace (its own hue), fading one step for every workspace you
  switch through after leaving it - recency at a glance, quiet by design.
  Toggle in Settings -> Appearance (*Recency switch bars*).
- **Fullscreen, properly reachable.** F11 works everywhere now - chrome
  focused or page focused - plus a fullscreen button on the top bar and the
  classic View-menu entry. One keystroke, one click, same action.
- **Google stops shouting at shared exits (best effort).** A new built-in
  *Google Consent Helper* extension auto-dismisses the "Before you continue"
  cookie wall on Google and YouTube pages (clicking *Reject all* - the search
  results work either way). When Google serves the "unusual traffic" wall
  anyway, a pool-routed workspace rotates its exit and retries once,
  automatically, and tells you what it did; non-pool routes get the honest
  explanation with a pointer to the rotate control. No wall-dodging magic is
  claimed - this is the ergonomic version of what you would do by hand.

## 1.1.0-beta.4 - 2026-11-27 (beta channel)

The proxy pool grows up: exits are now chosen for real-world quality, watched
continuously, and swapped in the background without reloading your pages.
This is the answer to the beta feedback that exits were far away, slow, and
unreliable in actual browsing.

- **Two-tier verification.** A 204 ping only proves a proxy can answer one
  empty request. Candidates that pass it now face a *real-content check*: a
  genuine page fetch through the candidate (Cloudflare's trace endpoint by
  default), status 200 with real body bytes and working TLS. Exits that can
  only ping - the classic "fast but useless" open proxies - are marked
  **weak**, ranked last, and never assigned while a content-verified exit
  exists.
- **Quality scoring.** Every exit carries a living score (0-100+): EWMA
  latency across repeated checks, probe success history, how many refresh
  cycles it survived, measured throughput on assigned exits, and a
  real-content bonus. Assignments and rotations order by score, not by a
  single ping.
- **Geographic proximity.** Your own country is detected once a day (direct
  connection, never through a proxy) and same-country exits score +18,
  same-region +8 - so a nearby exit wins over a far one unless the far one
  is dramatically faster. The region selector gains *Smart pick (fastest +
  nearby)* and *Nearby region only*; an exact country still pins the exit.
- **The supervisor (continuous monitoring).** Every ~45s the pool re-probes
  every ASSIGNED exit plus the top standbys: latency, real-content,
  throughput, and - new - your actual page loads feed the score (every
  workspace reports load success/failure). Two consecutive failed probes, a
  broken content check, sustained page failures, or a bandwidth-starved exit
  trigger a swap.
- **Seamless transitions.** Supervisor swaps apply the new route to the
  session *without reloading any page*: already-rendered pages keep working,
  new requests leave through the better exit. A dead exit is replaced
  proactively - typically before any tab notices. When a swap happens on the
  active workspace you get a quiet toast (*Exit replaced automatically* /
  *Exit upgraded*); nothing else disturbs browsing. The reactive
  page-error watchdog stays as the last line of defence.
- **No churn without a payoff.** Quality upgrades need a free standby that
  beats the current exit by a clear margin plus an anti-flap cooldown; dead
  exits swap immediately (sharing an exit beats none). If the network itself
  is down - or a check target is - the supervisor skips the sweep rather
  than blaming the exits.
- **Wider, faster pool.** Three more public sources (Proxifly, mmpx12,
  roosterkid - free, key-less) join monosans/Geonode/ProxyScrape/TheSpeedX
  for better odds of a nearby fast exit; checks run 12-wide with tighter
  timeouts. Pool state (scores, history, your detected country) persists to
  the existing disk cache, and restored entries must re-probe alive before
  they are assignable again.
- **Settings reflect all of it.** Settings -> Network and the workspace
  Network panel now show ready/weak counts, monitoring cadence and this
  session's auto-swap count, and your detected country.
- E2E: new 21-check suite (`scripts/test-pool2.mjs`) against engineered
  fakes - a "ghost" proxy that only answers pings (never assigned, reported
  weak), a "liar" that answers every check but breaks real pages (page
  feedback degrades it, no churn without a better exit, upgrade when one
  appears), proximity ranking (nearby beats far-faster), and a proactive
  failover that provably does not reload the open page (frozen hit counter)
  while new pages work through the replacement. The original 27-check pool
  suite, the 43-check UI suite, the 20-check v1.0.5 suite and the 17-check
  updater suite all still pass.

## 1.1.0-beta.3 - 2026-11-26 (beta channel)

The free proxy pool: workspaces can exit through community proxies without
you owning one, automatically.

- **New: free proxy pool.** Pigeonhole fetches public community proxy lists
  (monosans, Geonode, ProxyScrape, TheSpeedX - free, no accounts), then
  health-checks every candidate by actually routing a probe through it. Only
  verified exits - proven TLS-capable - enter the pool, ranked by measured
  latency, with country enrichment. The pool refreshes itself in the
  background and caches to disk.
- **Automatic exits.** New workspaces get a pool exit the moment they are
  created (one click to turn off in Settings -> Network). On upgrading to
  this beta, workspaces that never had a proxy at all are routed once,
  automatically, with a notice. *Settings -> Network* can also route every
  workspace at once and shows live pool status.
- **Workspace modes.** The Network section of workspace settings becomes
  *Direct / Auto (free pool) / Custom*: Auto shows the live exit (country,
  address, latency), a *New exit* button, region preference, and the exit-IP
  test. The top bar chip reads *Auto* with the exit's country; the status
  bar spells out the auto-exit route.
- **Self-healing.** A pool exit that dies mid-session (proxy errors on a
  page) is rotated automatically and the page reloads - reliability comes
  from rotation, not from any single open proxy. Refresh drops dead exits
  from the verified pool.
- **Credentialed community proxies work**: the health check counts a 407
  challenge as "alive", and page traffic then authenticates through the
  encrypted store via Electron's login flow (E2E-proven). Chromium refuses
  credentialed SOCKS5 (it never offers the auth method), so those entries
  are skipped at parse time.
- **Honest limits.** Community exits are run by volunteers: HTTPS stays
  end-to-end encrypted, but the operator sees plain-HTTP traffic and the
  exit IP is theirs. Speed varies; the pool always prefers the fastest
  verified exits and *Test exit IP* proves what you actually got.
- E2E: 27-check pool suite against local fake SOCKS5/HTTP proxies (boot
  auto-enable, distinct exits, dead-candidate filtering, transit proofs,
  credentialed auth, rotation, auto-heal, mode switching, bulk); live smoke
  test against the real public sources (260 candidates fetched, 36 verified,
  17 countries, real exit-IP change confirmed).

## 1.1.0-beta.2 - 2026-11-26 (beta channel)

The beta that makes the 1.1 line visible: proxies are now impossible to
miss, the extension panel lives one click away, two more extensions ship
(Video Speed and Ad Shield), and the chrome itself gets Appearance settings.

- **Proxy routing, discoverable at last.** The top-bar *Direct/Proxy* chip
  and the status-bar route are now clickable menus with **Test exit IP** -
  it fetches an IP service through the workspace's own connection and shows
  the answer with the route it took, so you can prove the exit without
  guesswork. The top-bar workspace chip opens its settings, workspace tiles
  get a small dot when routed, the sidebar tooltip names the exit, and
  saving a proxy that another workspace already uses raises a
  duplicate-exit warning (they would share an IP). The workspace-settings
  Network section carries a *Test exit IP* button too. Every proxy entry
  point - the workspace chip, the net menu, and the tile right-click menu's
  new *Route through a proxy…* item - opens the settings already scrolled to
  the Network section with a short highlight, so the toggle is in view
  immediately.
- **Extensions, one click away.** A puzzle button in the top bar (or
  Ctrl+Shift+E) opens a quick panel: live toggles for every extension, the
  Ad Shield level presets, a per-site pause for the page you are on, and
  the session's blocked-ads count. Settings → Extensions keeps the full
  cards.
- **New extension: Video Speed.** A built-in Video Speed Controller:
  hover any video for the speed badge and controller (S slower, D faster,
  R reset, V show/hide, Z/X seek ±10s, G remembers a speed for that site).
  Works in every workspace, remembers per-site speeds inside each
  workspace's own profile.
- **New extension: Ad Shield.** Ad blocking with levels and a visible
  counter. *Basic* blocks tracking beacons; *Standard* removes common ad
  networks and (best effort) YouTube ad slots; *Strict* adds aggressive
  URL-pattern blocking plus cosmetic hiding. Per-page control from the
  right-click menu or the shield button; the toolbar shield shows the
  blocked count and the status bar surfaces it when non-zero.
- **History Guard removed.** The 1.1.0-beta.1 experiment is gone - history
  just works as it did before.
- **Appearance settings.** Settings → Appearance: interface scale
  (compact/normal/large), workspace tile size (small/normal/large), and the
  workspace-switch animation toggle.
- **Clearer active workspace.** A hue line under the top bar in the active
  workspace's colour, brighter active tile, and a fading switch trail on
  the tile you leave (Opera GX style; can be turned off in Appearance).
- E2E coverage: proxy routing proofs against a real local proxy (including
  the exit-IP channel), the injection suite for Video Speed / Ad Shield,
  and the extension config surface.

## 1.1.0-beta.1 - 2026-11-26 (beta channel)

The 1.1 line opens: proxy routing, the extension system, and spell check. This
is a beta: install it by turning on *Beta updates* in Settings → About.

- **Per-workspace proxy routing.** Every workspace can now exit through its
  own SOCKS5 or HTTP proxy: workspace settings → Network → *Route this
  workspace through a proxy*. Credentials are optional and stored encrypted
  like the vault; a bypass list is supported. Routing applies the moment you
  save (the open tab reloads through the new path) and survives restarts. The
  top bar and status bar show each workspace's route — a proxy-routed
  workspace gets its own exit IP, so accounts no longer share one.
- **Built-in extensions.** A new Settings → Extensions panel lists the
  features that ship inside the app; each has its own on/off switch, takes
  effect immediately and applies to every workspace. Three ship in this beta:
  - **Spell Check** (on by default): misspelled words are underlined in text
    boxes, and the right-click menu offers corrections plus *Add to
    dictionary* — in web pages and in Pigeonhole's own inputs.
  - **Tracker Shield** (on by default): blocks a conservative built-in list
    of analytics/ad beacons in every workspace. Login SDKs are never blocked.
  - **History Guard** (off by default): stops recording page visits into
    per-workspace history; the address bar and new-tab page stop suggesting
    them. Nothing already stored is deleted.
- Everything from 1.0.6 is included: the beta-updates toggle and prerelease
  semver ordering in the updater.

## 1.0.6 - 2026-11-26

The beta channel.

- **Beta updates toggle.** Settings → About now carries a "Beta updates"
  switch right next to "Check for updates". With it on, the updater includes
  releases marked as pre-release on GitHub (versions like `v1.1.0-beta.1`),
  so you can ride the 1.1 line before it goes stable. Turn it off any time
  and the next check settles back on stable releases.
- **Version comparison now understands pre-release tags.** The updater's
  version check was plain `1.2.3` numeric ordering; it now follows full
  semver ordering (`1.1.0-beta.1 > 1.0.6`, `1.1.0-beta.2 > 1.1.0-beta.1`,
  `1.1.0 > 1.1.0-beta.1`), and release assets like
  `Pigeonhole-1.1.0-beta.1-win-x64.zip` are recognized. Toasts say which
  channel an update came from.
- Everything from 1.0.5 is included unchanged.

## 1.0.5 - 2026-11-26

Wizard ergonomics and a sign-in offer.

- **The setup wizard no longer covers the signup form.** The wizard / vault
  panel used to float over the right edge of the page, hiding whatever the
  site put there (plan pickers, dropdowns, password fields) until you
  dismissed it. An open panel now reserves space: the page squeezes to the
  panel's left, so every select and input stays visible the whole way
  through a signup. Nothing to dismiss.
- **A sign-in popup.** When a site (or Google) shows a sign-in form and the
  workspace has an identity, a small pill floats over the page — "Sign in as
  <email>?" — with one-click *Fill & sign in*. No more hunting the toolbar
  button on every page. Dismissing it only sticks for that page: a fresh
  page always gets a fresh offer.
- **The workspace sidebar is exactly as wide as its tiles.** It used to
  carry ~27px of slack on every wrap column and never shrank back after
  workspaces were removed. It is now measured to the pixel from the tiles
  themselves. Collapsing the sidebar also works with a fitted width again
  (an inline-width bug let it linger open).

## 1.0.4 - 2026-11-25

The "1.0.3 does not start" fix.

- **Fixed the launch failure.** The 1.0.3 zip shipped a malformed `app.asar`
  archive container: the header was written by a hand-rolled packer instead
  of the official asar tool, and Electron rejects it on load - the exe
  double-clicks to nothing, with no window and no error. (Not a code bug:
  the 1.0.3 app code never even started.) The archive is now packed with
  the official `@electron/asar` tool, and every build must boot the archive
  under a real Electron runtime before it can ship.
- Everything from 1.0.3 is included unchanged: self-update, the autofill
  fixes, tab reordering.

## 1.0.3 - 2026-11-25

The update that updates itself. Pigeonhole now pulls new versions from GitHub
Releases on its own and applies them without touching user data.

- **Self-update.** On startup the app checks the GitHub Releases feed in the
  background; a newer build is downloaded silently into the temp folder and
  installs itself when you quit (or immediately via *Restart & update* -
  tabs and workspaces come back exactly as they were). Manual checks: Settings
  → About and Help → *Check for updates…*.
- **Data safety by design.** Only the program folder is replaced; workspaces,
  vault, tabs and settings live in the separate app-data folder and are
  picked up untouched. Interrupted updates are noticed and re-downloaded on
  the next launch.
- The one background network call (api.github.com) is now disclosed in the
  privacy notes; everything else stays local-first.
- Updater E2E suite added (`scripts/test-updater.mjs`, 11 checks against a
  mock GitHub API).

## 1.0.2 - 2026-11-24

The autofill and usability release.

- **Autofill now actually works on real providers.** Plan-picker screens
  (Tuta, Proton) no longer stall the engine; each step is filled as it
  appears; attempts that filled nothing no longer burn the budget.
- **Harder signup forms read correctly.** Shadow DOM and same-origin iframes
  are scanned; aria-label-only username boxes, plain-text consent checkboxes
  and set+repeat password pairs (Tuta's exact structure) are handled.
- **Tuta's domain list corrected** to the live signup page (six domains,
  `@tutamail.com` back on the menu) and the custom domain dropdown is now
  operated automatically.
- **Tab reordering:** drag tabs, or right-click for Move left / Move right;
  order persists across restarts.
- Offer-bar null button and stale-snapshot wizard no-ops fixed; E2E suite
  rebuilt to 43 checks.

## 1.0.1 - 2026-11-24

- Fixed the new-workspace wizard getting stuck at the email provider step.
- Fill-again always runs and reports what it did.

## 1.0.0 - 2026-11-24

First public release.

- Numbered, color-coded workspace tiles in a collapsible sidebar that wraps
  into new columns; every workspace is a fully isolated Chromium profile
  (cookies, cache, localStorage, IndexedDB, service workers).
- Tabs per workspace, address bar with search + history suggestions,
  find-in-page, downloads, custom right-click menus, styled network error
  pages, per-workspace new tab pages.
- Email onboarding wizard: provider comparison table (no-phone providers
  first), numbered identity generator (base handle + auto-increment with
  zero padding; human-name and word-pair styles), shared / generated /
  custom passwords, guided signup with live form autofill and signup
  completion detection.
- Form engine: heuristic field discovery with framework-safe value setting;
  provider mode splits addresses into local part + domain select; never
  touches CAPTCHAs.
- Per-workspace identity fill on detected login/signup forms; save-on-submit
  capture into a per-workspace vault; vault export (plain text, warned).
- Secrets encrypted at rest with the OS credential store (safeStorage);
  graceful plain-text fallback with a visible warning.
- Local-first: no telemetry, no accounts, no background network requests.
- Windows portable build (extract and run); per-workspace proxy routing is
  previewed in settings and arrives in v1.1.
