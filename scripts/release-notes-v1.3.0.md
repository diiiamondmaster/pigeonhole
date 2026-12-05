Pigeonhole 1.3.0 - the 1.3.0 line promoted to stable.

WHAT THIS IS

A lightweight multi-identity workspace browser: isolated Chromium
workspaces, per-workspace proxy routing, a shared credential vault, and
built-in extensions. The 1.3.0 line shipped through nine beta releases
(v1.2.0-beta.10 through v1.3.0-beta.8); this build is that exact line,
promoted to stable after its soak. The beta channel moves on to the
next line.

WHAT THE 1.3.0 LINE ADDS

- Workspace quick switcher: Ctrl+P opens a type-to-filter palette of
  every workspace (numbered hue chips, the active tab as context,
  Enter to switch); guest pages can open both palettes now (Ctrl+K
  works inside pages).
- Per-workspace user-agent override: sites see the identity string you
  set instead of Pigeonhole's Chromium signature; applies live to
  already-open tabs, resets with one click, and touches nothing else
  about the isolation model.
- Per-workspace history manager: topbar clock button / Ctrl+H /
  workspace context menu; live search over titles and addresses,
  per-entry delete, "Delete shown" for filtered sets, and confirmed
  range clears (Last hour / 24 hours / 7 days / Everything). Clicking
  an entry reopens the page in its workspace.
- Light theme: Settings > Appearance > Color scheme picks System /
  Dark / Light; System follows the OS and flips live; the whole chrome
  follows (sidebar, modals, dock panels, new tab page, error pages)
  while web pages themselves are never recolored.
- Keyboard parity: every README-advertised shortcut works from inside
  pages (Ctrl+H, Ctrl+Shift+T/N/L, Ctrl+PageUp/PageDown) with
  Chrome-parity reserved keys, and Ctrl+wheel zoom works in guest
  pages (one notch = one step, same pipeline as the keyboard zoom).
- Reliability: the random error dialogs are gone (every network stream
  has an error listener; a bounded main-process error log in the app
  data folder records what really happened), blocked-exit blacklisting
  is enforced at every pool door, reloads give visible feedback with a
  proper Ctrl+Shift+R hard reload, and pool rotations report for
  background workspaces too.
- Honest tab strip + sleeping workspaces: the strip always shows the
  workspace you are actually in, and a workspace hidden for five
  minutes tears its webviews down (tab list intact; switching back
  restores exactly like an app restart) so long sessions stay fast.

FILES

Pigeonhole-1.3.0-win-x64.zip - unzip anywhere and run Pigeonhole.exe.
Portable; nothing installs, no admin rights needed. Existing workspaces
carry over automatically.

THE BETA CHANNEL

One beta prerelease stays live alongside this stable release for users
who want the newest work first. Unzip each build into its own folder;
the two channels can run side by side.
