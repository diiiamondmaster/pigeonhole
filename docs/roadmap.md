# Roadmap

## Shipped in the 1.2 line (beta channel)

- per-workspace SOCKS5/HTTP proxy routing, hardened through the 1.2.0
  betas: dead exits heal the failed page automatically, rotation is
  probe-gated, and recovery never touches live pages
- the exit-IP connection test is shipped: **Test exit IP** in the proxy
  menus proves what each workspace actually got
- the built-in extension system with Spell Check, Tracker Shield, Video
  Speed and Ad Shield (levels + per-site pause); History Guard retired
- security hardening (1.2.0-beta.6): WebRTC leak closed, site-capability
  prompts, LAN-sync rate limits, app-lock throttling, updater helper
  randomization
- the duplicate-IP warning (1.2.0-beta.8): when two workspaces share an
  exit address, workspace settings shows a live warning naming the other
  workspace, the custom fields flag a taken address while you type, and
  the sidebar marks the tiles with an amber dot

**Still planned for the 1.2 line:**

- status dots on the sidebar tiles

## Later

- Vault import (JSON) to pair with the existing export
- Per-workspace history management (search + clear ranges)
- Light theme
- Workspaces > 9: quick switcher (Ctrl+X style) and sidebar paging hints
- Optional per-workspace user-agent override

## Not planned

- CAPTCHA solving or bypassing - never
- Automated bulk account creation - the wizard stays a guided, human-paced
  flow
- Fingerprint spoofing (canvas, WebGL, fonts) - this is an account
  organizer, not an anti-detect toolkit
