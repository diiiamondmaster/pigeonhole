# Pigeonhole 1.2.0-beta.6 - hardened, same feel

A full security and performance audit pass with one strict rule: nothing a
user can see may regress. Same features, smaller attack surface, less
background hum.

## Security

- **WebRTC IP leak closed**: WebRTC follows the same route the pages use -
  proxy exits can no longer be bypassed by UDP candidates broadcasting
  your real address. Calls keep working.
- **Site permissions now prompt** (camera, mic, location, notifications,
  clipboard, screen share): *Allow / Always / Block*, remembered per site.
  Hardware access no web page needs (Bluetooth, USB, serial, HID, MIDI,
  font enumeration, file system) is denied outright; a stock Chromium
  auto-grants a long tail of those - Pigeonhole fails closed by default.
- **LAN sync hardened against CPU-drain attacks**: beacons rate-limited per
  source, oversize datagrams dropped unread, reconnect floods refused.
- **App lock throttles brute force**: wrong PINs double the wait (up to
  30 s); the right one always works instantly.
- **The updater helper uses a random exclusive temp path** (no
  pre-plantable script in the shared temp dir).

## Fixed silently-broken things the audit found

- `target=_blank` from a background workspace now opens in the workspace
  that spawned it (three code paths read a `session.partition` property
  that does not exist in Electron and silently matched nothing).
- Per-workspace blocked-ad counters finally count per workspace.
- Ad Shield per-site override keys are validated as origins.

## Performance

- The error page is cached like the new-tab page (no disk read per
  failure), and an idle Pigeonhole runs effectively silent - no polling
  storms, no periodic IPC. Built to sit unnoticed on old office hardware.

Verified by the beta10 E2E suite (22 checks) plus the beta.9 suite.
