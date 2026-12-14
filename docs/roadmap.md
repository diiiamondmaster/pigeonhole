# Roadmap

## Shipped in the 1.2 line (stable since v1.2.0)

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
- sidebar status dots (1.2.0-beta.9): every tile quietly shows the state
  of its route - green = verified healthy exit, gray = direct, red
  (pulsing) = the exit died and the pool is finding a replacement; the
  amber shared-exit dot wins when both apply, tooltips explain everything
- vault import (1.2.0-beta.9): a vault-export JSON merges back into the
  workspaces it names - identities are only filled when empty, accounts
  upsert per origin + email, password-less entries are skipped

The 1.2 line is feature-complete and promoted to stable as v1.2.0 (the
v1.1.0 release was retired with it); the beta channel moves on to the
1.3.0 line.

## Shipped in the 1.3.0 line (stable since v1.3.0)

- Workspaces > 9 (shipped first, v1.2.0-beta.10): a `Ctrl+P` quick
  switcher - a type-to-filter palette of every workspace with numbered
  hue chips, the active tab as context and Enter to switch - plus a
  quiet sidebar paging hint that appears only when the tiles outgrow
  the number keys. Guest pages can open both palettes now (Ctrl+K
  never fired inside pages before this)

- Per-workspace user-agent override (shipped, v1.3.0-beta.1): an optional
  browser identity string per workspace - sites see it instead of
  Pigeonhole's Chromium signature. Applies live (the open tab reloads and
  the next navigation carries it), resets to the default with one click,
  and touches nothing else about the isolation model.

- Per-workspace history management (shipped, v1.3.0-beta.2): a history
  manager per workspace - topbar clock button, `Ctrl+H`, or the workspace
  context menu - with live search over titles and addresses, per-entry
  delete, "Delete shown" for filtered sets, and confirmed range clears
  (Last hour / 24 hours / 7 days / Everything). Clicking an entry reopens
  the page in its workspace; the address-bar suggestions stay in sync.

- Light theme (shipped, v1.3.0-beta.3): Settings > Appearance > Color
  scheme picks System / Dark / Light. System follows the OS and flips
  live; Dark stays the default so existing users see no change until they
  opt in. The whole chrome follows - sidebar, modals, dock panels, the
  new tab page and error pages included - while web pages themselves are
  never recolored.

- Keyboard parity + input fixes (v1.3.0-beta.4 / beta.6): every
  README-advertised shortcut reaches the app from inside pages
  (Ctrl+H, Ctrl+Shift+T/N/L, Ctrl+PageUp/PageDown), and Ctrl+wheel
  zoom works in guest pages - one notch is one step, routed through
  the same pipeline as the keyboard zoom.

- Reliability sweep (v1.3.0-beta.7): the random error dialogs are
  gone (every network stream has an error listener + a bounded
  main-process error log in the app data folder), blocked-exit
  blacklisting is enforced at every pool door, reload gives visible
  feedback with a proper Ctrl+Shift+R hard reload, and pool rotations
  toast for background workspaces too.

- The beta.8 fixes: the tab strip always shows the workspace you are
  actually in (background pages can no longer repaint it), and hidden
  workspaces sleep after five idle minutes - webviews torn down, tab
  list intact, first switch back restores like an app restart - so
  long sessions stop slowing the machine down.

The 1.3.0 line is feature-complete and promoted to stable as v1.3.0
(the v1.2.0 release was retired with it); the beta channel moves on.

## Shipped in v1.4.0 (stable)

- CJK text renders even when the operating system has no Chinese,
  Japanese or Korean fonts at all: stripped-down Windows images, LTSC and
  Server SKUs, clean VMs - machines where every han character, kana and
  hangul syllable would otherwise be tofu boxes. The app carries its own
  font kit (Noto Sans SC + a hangul-only Noto Sans KR slice, SIL OFL,
  `app/fonts/`), serves it from the internal `phfont://` scheme (registered
  with `bypassCSP`, so strict-CSP pages load it too), and paints it in as
  the LAST family of every app stack plus an injection into every guest
  page - so healthy systems keep their own fonts and never change by a
  pixel. System-font-name aliases ("Microsoft YaHei", "MS Gothic",
  "Malgun Gothic", ...) are gated behind a canvas tofu probe, so nothing
  shadows the real fonts of a healthy machine. Known limit, documented:
  a page whose font stack is generic-only (plain `sans-serif`) still
  needs the OS language pack - Chromium resolves generic families against
  the OS font set.

## Shipped in v1.4.1 (stable)

- Waking a slept workspace is lazy now. The five-minute sweep (1.3.0)
  put hidden workspaces to sleep, but the first switch back rebuilt EVERY
  tab's webview in one go - a ten-tab workspace spawned ten guest
  renderers and ten page loads at once, a wake-up spike right after the
  machine had just been un-burdened. Only the tab you return to
  re-attaches now; the rest attach on their first activation, the same
  on-demand path background tab creation already used. Background tab
  creation keeps its eager attach (browser parity).
- Tab drag engine correctness pass (beta.2). Dragging a tab to the end
  of the strip never worked (the drop-at-end check compared the tab to
  the strip's lastElementChild - the new-tab BUTTON - and could never
  match), and drag ignored pinned tabs entirely: pins could scatter
  mid-strip, unpinned tabs could drop into the pinned block, and the
  stored order broke the pins-first layout across restarts. Pins now
  reorder only among themselves, unpinned tabs park after the last pin,
  middle-click no longer closes a pinned tab, and a release outside the
  strip ends the drag cleanly (move/release listeners on window).
- Closed-tab reopen and menu moves respect the pinned block (beta.3).
  Reopening a closed pin used to lose the pin - the recently-closed
  stack stored it and never read it - and the context menu's Move
  left/right could walk tabs across the block boundary. Reopens now
  restore the pin and the tab's original position, menu moves clamp at
  the boundary, and all reorder paths funnel through one pins-first
  partition.
- An overflowed tab strip stays sane (beta.4). The strip rebuilds on
  every render (favicons, titles, loading spinners) and every rebuild
  reset its scroll position to the far left - with more tabs than fit,
  the strip kept snapping back while you were reading tabs further
  right. The scroll position now survives every render, switching (or
  reopening) a tab scrolls it into view, and the mouse wheel scrolls
  the strip horizontally (the scrollbar is hidden, so the wheel is the
  affordance).
- Opening a tab keeps the lazy wake intact (beta.5). createTab called a
  bare ensureWebviews(), which attached EVERY suspended tab of the
  workspace - the first Ctrl+T (or a guest _blank open) in a freshly
  restored workspace spawned all of its guest renderers at once, right
  after the machine had just been un-burdened. The new tab gets its
  guest and keeps loading (background opens too, browser parity); the
  suspended ones stay asleep until first opened.

## Shipped in v1.4.2 (stable)

The whole promoted line: the keyboard parity fixes (beta.7/beta.8),
the self-updater download verification (beta.7), the frame-independent
reload feedback and sidebar width settle (beta.6), first paint first
with the boot-probe toolbox (beta.9), and the leaner import graph with
the closed boot-attribution work (post-beta.9).

- v1.4.1-beta.8 - the keyboard means the same thing everywhere. The
  guest key table (the one that answers while focus is inside a web
  page) now delivers every shortcut the README promises: `Ctrl+Tab`
  cycles workspaces in MRU order instead of the old tab semantics,
  Reader view and picture-in-picture answer from inside pages, and
  `Ctrl+1..9` / `Ctrl+Shift+E` reach pages too. The chrome table stopped
  contradicting the README: the zoom keys work there and `Ctrl+0` resets
  zoom instead of jumping to a nonexistent workspace 10. `Ctrl+B` stays
  deliberately unbound inside pages - the one documented exception.
- v1.4.1-beta.9 - first paint first. The window is created before the
  network bring-up runs, so first paint no longer waits behind serial
  per-workspace proxy application on slow networks; the network stack
  (proxy pass, netwatch, wake recovery, socket-pool warm-up, traffic
  meters) comes up behind the paint. A boot-performance probe ships
  with the repo (`PH_BOOT_TRACE=1` timeline +
  `node scripts/boot-perf.mjs` median time-to-paint), and five U10
  tripwires in the uifix suite pin the ordering permanently. Fresh-config
  time-to-paint is unchanged (~320ms median, within run noise) - the
  change removes the paint-vs-network dependency, not the typical-case
  cost. The timeline now carries renderer-side marks too (the preload
  emits `renderer:preload-enter/exit` over IPC when tracing), and the
  probe reports the split: on the dev sandbox the gap between
  window-created and first paint is mostly renderer-process spawn
  (~185ms), with preload execution ~1ms and page fetch+parse+eval
  ~56ms - so the next boot-time lever is spawn-related, not parsing.
  The LAN sync stack has its own end-to-end suite now
  (`scripts/test-lansync.mjs`, 45 checks, in the standing regression
  gate): one live app and two headless peers running the real
  `main/lansync.js` against stub stores - multicast beacon discovery,
  explicit + symmetric linking, the sealed directional whole-state push
  and pull (full replace, not merge), deletion tombstones, and the
  wrong-passphrase peer that must never pair. The run-33 extensions
  exercise the positive add-peer path (a dialed address becomes a card
  and the shared secret auto-links both sides through the hello), a
  REAL session round-trip - canned cookies (host-only, dotted-domain,
  httpOnly) restored into a live electron partition and captured back
  through the actual captureSession/restoreSession code - device
  name/port propagation, and disable() teardown.
- Boot timeline attribution completed and the spawn-overlap hypothesis
  closed (post-beta.9 work, on the beta branch). The whenReady timeline
  now carries fine-grained marks (store, proxy-auth, extensions, cjk,
  protocol, ipc, downloads, backups, menu, sessions, lansync - all
  silent unless `PH_BOOT_TRACE=1`), and the numbers killed the last
  boot-perf idea: moving window creation ahead of the protocol/ipc
  registration so the ~20ms of setup rides inside the renderer spawn
  window buys nothing (paired, interleaved boots, ten rounds of two:
  medians within noise of each other, every delta far short of a 25ms
  win). The mechanism is structural: `protocol.handle` merely triggers
  the default session's lazy creation (~11ms), which simply moves
  inside `new BrowserWindow` when the window comes first, and the
  deferred main-process registration then competes with the very spawn
  it was supposed to hide behind. The measured floor is BrowserWindow
  construction (~50ms) + renderer spawn (~190ms) + page fetch+parse+eval
  (~56ms) ≈ 300ms median - Chromium-internal costs with no user-space
  lever, so fresh-config time-to-paint stays where beta.9 left it and
  no beta.10 ships for perf.

## The 1.4.2 line, continued (beta channel)

- v1.4.2-beta.1 - the guest context menu can hand a link to another
  identity: "Open link in workspace" switches to the chosen workspace and
  opens the link under that identity's cookies, storage and proxy route,
  plus "Open image in new tab" (Chrome parity) in the image menu.
- v1.4.2-beta.2 - tabs show what they sound like: a speaker marker on the
  strip tile while the guest plays audio, click-to-mute (per-tab, real
  webview mute, survives idle suspension), and a Mute tab / Unmute tab
  entry in the tab menu for any tab.
- v1.4.2-beta.3 - mouse parity: middle-click on a link in a guest page
  opens a BACKGROUND tab of the same workspace (plain middle-clicks keep
  autoscroll), and the guest menu's "Open link/image in new tab" plus the
  selection search open in the background instead of stealing focus.
- v1.4.2-beta.4 - duplicate tab: right-click a strip tile and Duplicate
  tab opens a second live copy of the page under the same identity, landed
  right of the source, focused, pin-aware (a duplicated pin stays pinned).

## Later

- Nothing currently queued - the next line opens on the beta channel.

## Not planned

- CAPTCHA solving or bypassing - never
- Automated bulk account creation - the wizard stays a guided, human-paced
  flow
- Fingerprint spoofing (canvas, WebGL, fonts) - this is an account
  organizer, not an anti-detect toolkit
