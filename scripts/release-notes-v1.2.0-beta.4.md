# Pigeonhole 1.2.0-beta.4 — the sync system, rebuilt

**Devices first, consent second, direction third.** The old sync model
(any device that knew the passphrase could quietly merge into yours, IP
boxes that cleared themselves, file bundles) is gone.

## What's new

- **Devices on your network appear on their own.** Settings → Sync shows
  every Pigeonhole on the same LAN — and on Tailscale/VPN when added by
  address. Nothing syncs just because two devices can see each other.
- **Link with the shared secret.** A device's Sync buttons stay greyed
  out until you type the secret on its card. The secret seals every
  transfer; an unlinked device can never push anything to you.
- **Sync FROM / Sync TO, with an overwrite warning.** Each direction is
  an explicit click behind an *"are you sure — this overwrites your old
  data"* confirm. The sync is TOTAL and directional: workspaces,
  identities, vault passwords, tabs, history, settings AND per-workspace
  cookies — so pages open already signed in on the receiving device.

## Fixes you asked for

- **The IP box that cleared itself every 1–2 seconds is dead.** The sync
  panel no longer re-renders its inputs; only the device rows refresh,
  so typing is never clobbered mid-word.
- **Wake from sleep no longer kills every proxy.** Resume/unlock forces
  a proxy revalidation and rotation sweep instead of trusting stale
  connections that "think they should work".
- **Restart keeps you signed in.** Tab URLs persist on every navigation,
  and pending tab saves flush on close — no more logging into everything
  again after a relaunch.
- **No more loading-bar pulse.** Re-applying an unchanged proxy config is
  now a no-op; pool sweeps show a quiet "checking exits…" chip in the
  bottom-left instead of reloading your pages.
- **Tailscale coexistence.** Tailscale addresses are detected and shown
  in the sync panel; add a device by its 100.x address when broadcast
  doesn't cross the tailnet. Workspace proxies and Tailscale no longer
  fight over the same session.
- File-transfer sync (Export/Import bundle) is fully removed — the
  network sync covers it. Leaving the beta channel still downgrades
  cleanly to the stable v1.1.0.

## QA

Closed-loop E2E: 26/26 checks green (discovery → link → directional
sync with cookies → restart persistence → input stability → pulse
no-op), plus the regression battery: beta6 44/44, beta7 34/35 (the one
fail is the intentionally removed old auto-merge wire frame), proxy-e2e
5/5, pool 27/27 + 21/21, extensions 31/31, updater 18/18, and a
packaged click-smoke of the exact shipped zip 6/6.
