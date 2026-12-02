Pigeonhole 1.2.0 - the 1.2 line promoted to stable.

WHAT THIS IS

A lightweight multi-identity workspace browser: isolated Chromium
workspaces, per-workspace proxy routing, a shared credential vault, and
built-in extensions. The 1.2 line spent nine beta releases (beta.4
through beta.9) hardening the proxy system and polishing the everyday
flows; this build is that exact line, promoted to stable after its
release soak. The beta channel moves on to the 1.3.0 line.

WHAT THE 1.2 LINE ADDS

- Per-workspace SOCKS5/HTTP proxy routing: every workspace leaves
  through its own exit; dead exits heal the failed page automatically,
  rotation is probe-gated, and recovery never touches live pages.
- Exit-IP connection test: "Test exit IP" in the proxy menus proves
  what each workspace actually got.
- Sidebar status dots: green = verified healthy exit (tooltip names
  country + measured latency), gray = direct connection, red pulsing =
  the exit died and the pool is already finding a replacement; an amber
  dot warns when two workspaces share one exit.
- Built-in extension system: Spell Check, Tracker Shield, Video Speed
  and Ad Shield (levels + per-site pause).
- Security hardening: WebRTC leak closed, site-capability prompts,
  LAN-sync rate limits, app-lock throttling, updater helper
  randomization.
- Vault export + import: move identities and accounts between machines;
  import only fills empty identities and never overwrites a live
  secret.
- Duplicate-exit warning while you type, and an app-lock fix: the lock
  screen names the brute-force backoff wait instead of a lying "Wrong
  PIN".

FILES

Pigeonhole-1.2.0-win-x64.zip - unzip anywhere and run Pigeonhole.exe.
Portable; nothing installs, no admin rights needed. Existing workspaces
carry over automatically.

Channel note: this stable release replaces v1.1.0 (deleted, one live
stable at a time). The beta channel stays on v1.2.0-beta.9 while the
1.3.0 line is built.
