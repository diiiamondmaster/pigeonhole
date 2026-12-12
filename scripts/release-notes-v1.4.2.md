# Pigeonhole 1.4.2 (stable)

The beta-channel work since v1.4.1, promoted after a quiet soak -
v1.4.1-beta.9 rode the prerelease channel from 2026-12-10 with no
issues filed. Grab **`Pigeonhole-1.4.2-win-x64.zip`**, extract and run
**`Pigeonhole.exe`** (Windows x64; no installer, no dependencies).

## The keyboard means the same thing everywhere

- Every shortcut the README promises now answers from inside web pages
  too: `Ctrl+Tab` cycles workspaces (MRU) instead of tabs, Reader view
  and picture-in-picture work in pages, `Ctrl+1..9` jump to workspace
  tiles, `Ctrl+Shift+E` opens the extensions panel.
- The chrome's own table stopped contradicting the README: `Ctrl+0`
  resets zoom instead of inventing a workspace 10, and the zoom keys
  answer chrome-wide. In-workspace tab cycling stays on
  `Ctrl+PageUp/PageDown`; `Ctrl+B` stays unbound inside pages (pages
  keep it for bold).

## The self-updater refuses junk before it can install it

Captive portals and broken proxies serve HTML with an HTTP 200, and
truncated downloads can end with a clean stream close - both used to be
armed for the quit-time installer, which then failed silently. Downloads
are now verified (announced content-length, zip magic, release-API
size), stale pending markers are re-checked on boot and at install
time, and a rejected file surfaces as an update-error toast.

## First paint first, leaner boot

The window is created before the network bring-up runs, so first paint
no longer waits behind serial per-workspace proxy application on slow
networks. The chrome's eager import graph is ~45% lighter. A boot
timeline (`PH_BOOT_TRACE=1`) and a median time-to-paint probe
(`node scripts/boot-perf.mjs`) ship with the repo; the attribution work
puts the remaining floor (~300ms) inside Chromium itself.

## Feedback that does not depend on frame timing

The reload button's spin is applied synchronously - Chromium pauses
requestAnimationFrame on occluded/backgrounded windows, which is
exactly where the "reload does nothing" complaints came from. The
sidebar re-fits its width after the expand transition settles instead
of pinning a stale mid-animation width.

## Under the hood

- The LAN sync stack gained a 45-check end-to-end suite: real
  partitions, a real session round-trip through the actual
  capture/restore code, positive add-peer pairing, device name/port
  propagation, disable() teardown.
- The standing regression gate is seventeen suites / 469 checks, green
  at the promotion commit.

See [CHANGELOG.md](https://github.com/diiiamondmaster/pigeonhole/blob/main/CHANGELOG.md)
for the full details of every cut in the line.
