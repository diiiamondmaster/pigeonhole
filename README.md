# Pigeonhole

# [Download the latest release](https://github.com/diiiamondmaster/pigeonhole/releases)

Grab **`Pigeonhole-X.X.X-win-x64.zip`** from the Releases page - just the
runnable files, no git and no install needed. Extract it anywhere and
double-click **`Pigeonhole.exe`**.

---

One browser. Many clean rooms.

Pigeonhole is a lightweight desktop browser for Windows built around one idea:
**every account gets its own workspace**, and every workspace is a fully
separated browser profile. If you use several accounts on the same site - for
testing, for separating parts of your life, or for keeping each account away
from the others - each one lives in its own numbered tile, in its own clean
room, under one roof.

It is built on Electron, so pages render exactly as they do in Chrome. What it
adds on top:

- **Isolated workspaces.** Each workspace has its own cookies, cache,
  localStorage, IndexedDB and service workers. Nothing crosses over - you can
  be signed in to the same site in five workspaces at the same time. Tabs of
  workspaces you have not looked at for a few minutes are put to sleep (they
  reload when you come back), so a long day of open workspaces stays fast.
- **Per-workspace proxy routing, automatic.** Workspaces can exit
  through the built-in **free proxy pool**: Pigeonhole fetches public
  community proxy lists, verifies each candidate with a real content fetch
  (not just a ping - "answers a ping but can't carry a page" proxies are
  filtered out), and hands every workspace its own best exit - ranked by
  measured latency, reliability, throughput and distance from you. Russian
  exits are banned outright (blocked by most sites, useless in practice).
  Auto-assigned on workspace creation, watched continuously by a supervisor
  that swaps dead or degraded exits **in the background, without reloading
  your pages**. Prefer your own SOCKS5/HTTP proxy instead? The same Network
  section takes manual configs, credentials stored encrypted. A clickable
  *Direct/Auto/Proxy* chip, **Test exit IP** command and routing dots prove
  the exit. Community exits: HTTPS stays end-to-end encrypted, but the
  volunteer operator sees plain-HTTP and the exit IP is theirs. Turn on
  *Beta updates* (Settings → About) to ride pre-release builds of
  the next line instead of waiting for stable.
- **Built-in extensions.** Small features that ship inside the app,
  each switched on or off individually - from the puzzle button in the top
  bar or Settings → Extensions: a spell checker with right-click corrections,
  a tracker/ad-beacon shield, **Video Speed** (a Video Speed Controller for
  any video: S/D/R/V keys, per-site remembered speeds), **Ad Shield**
  (ad blocking with Basic/Standard/Strict levels, per-site pause, and a
  visible blocked count), and **Google Consent Helper** (auto-dismisses the
  "Before you continue" cookie wall on Google and YouTube pages).
- **CJK-safe rendering.** Chinese, Japanese and Korean text renders even
  when the host OS has no CJK fonts installed at all (stripped-down
  Windows images, LTSC/Server SKUs, clean VMs - machines where every han
  character would otherwise be tofu boxes). Pigeonhole carries its own
  Noto Sans SC + hangul font kit, serves it from an internal scheme into
  every page, and uses it strictly as the last fallback: systems that
  already have CJK fonts keep their own, and pages keep whatever font
  they ask for.
- **Appearance settings.** Interface scale and workspace tile
  size are adjustable in Settings → Appearance; the active workspace is
  called out with a hue line under the top bar, and each tile carries a
  recency trail - a bar that shrinks and fades the further back in your
  switching history it is. The trail's length follows your workspace count:
  few workspaces, short trails.
- **Cross-device sync you control, over your own network.** Devices
  running Pigeonhole on the same network find each other on their own and
  appear in Settings → Sync as device cards - nothing transfers by
  itself. Type the shared secret on a device's card to link it; then
  **Sync FROM** or **Sync TO** moves *everything* in the direction you
  choose after an "are you sure - this overwrites" confirmation:
  workspaces, identities, vault passwords, tabs, history, mail backups,
  settings, AND the website logins themselves - pages come back on the
  other device already signed in. Every transfer is sealed end to end
  (scrypt + AES-256-GCM); a device without the secret cannot even
  handshake. No folder, no files to carry around, no cloud, no server.
  On Tailscale or any VPN with direct addressing, add the other device by
  address once and it behaves like a local one. A **VPN/Tailscale fix**
  also rides in this build: the app watches its network interfaces and,
  when one changes (VPN up/down, laptop wake), re-applies every workspace
  proxy and holds proxy rotation while the network settles.
- **Keyboard-first switching.** `Ctrl+K` searches open tabs across every
  workspace and jumps straight there; `Ctrl+P` opens the same style of
  palette for the workspaces themselves (type a name or number, Enter
  switches - the only way to reach tiles past 9 from the keyboard);
  `Ctrl+Tab` cycles workspaces in most-recently-used order (the same
  order the tile trails encode), and `Ctrl+1..9` jumps to a tile.
  `Ctrl+Shift+T` reopens a closed tab.
- **Pinned tabs and undo-close.** Pin a tab (right-click → Pin) for a
  compact, close-others-proof staple - your mailbox page, for instance.
  Pins live in their own block at the strip's left and dragging respects
  it: pins reorder only among themselves, unpinned tabs can't land inside
  the block, and a stray middle-click never closes a pinned tab. Tabs
  reorder by drag anywhere else. Closed tabs are remembered per workspace
  (last 10) for instant reopen - a closed pin comes back pinned, in its
  old spot.
- **An overflowed strip stays sane.** Tabs shrink before the strip ever
  scrolls; when it does, the strip keeps your scroll position while pages
  load in the background instead of snapping back to the start, switching
  (or reopening) a tab scrolls it into view, and the mouse wheel scrolls
  the strip horizontally - the scrollbar is hidden, so the wheel is the
  affordance.
- **New tabs never wake the sleeping ones.** Hidden workspaces sleep to
  save memory; opening a tab - Ctrl+T, a link, or a background open -
  attaches just that tab's renderer while the suspended ones stay asleep
  until you actually click them.
- **Workspace groups and duplication.** File tiles into named, collapsible
  sidebar groups by drag or right-click; duplicate a workspace to clone its
  tabs, route and group with a fresh identity pre-armed in the wizard -
  one click from "one account here" to "a second one".
- **Send a link to another identity.** Right-click any link and pick
  "Open link in workspace": a submenu of your other workspaces, labeled
  like the quick switcher (number + name). The link opens there - under
  that identity's cookies, storage and proxy route - and Pigeonhole
  switches you to it. The current workspace keeps its plain
  "Open link in new tab".
- **App lock.** `Ctrl+Shift+L` (or the Workspaces menu) locks everything
  behind a PIN: names, tab titles and pages covered until it is entered.
  Optional auto-lock after idle and lock-on-minimize; the PIN is stored as
  a scrypt hash. Unlock is in place - nothing restarts.
- **Page tools.** Reader view (`Ctrl+Alt+R`) extracts the article into a
  clean, paper-toned overlay; picture-in-picture (`Ctrl+Alt+P`, or the page
  right-click) pops the video into an always-on-top mini window that
  follows you across workspaces.
- **Traffic meter.** Approximate per-worksession byte counters (from
  request/response headers) in the status bar and network menu - useful
  when your exit is a metered VPS.
- **Guided email setup, Atomic Mail by default.** Creating the Nth mailbox is
  a wizard: Atomic Mail is preselected (no phone, nothing personal, works
  well from shared exits), or pick another no-phone provider, generate a
  numbered address (`yourhandle001`, `yourhandle002`, ...), and let
  Pigeonhole fill the signup form. You solve the CAPTCHA and press Create -
  the account is born inside the very workspace it will live in.
- **Mail backups, captured per workspace.** No-phone providers
  hand out backup and recovery files (Tuta's container, key exports).
  Pigeonhole recognizes those downloads, keeps them out of your Downloads
  folder and stores them with the workspace that owns the mailbox - and can
  sweep the Downloads folder for old ones, importing only files that match a
  current workspace's address.
- **One identity per workspace.** After setup, Pigeonhole detects login and
  signup forms and offers to fill them with the workspace's email and
  password. Site logins can be saved to a per-workspace vault, encrypted with
  the operating system's credential store when available.
- **Local-first.** No account, no telemetry, no analytics. All state lives on
  your machine. See [docs/privacy-security.md](docs/privacy-security.md).
- **Self-updating.** On its own, the app checks GitHub Releases in the
  background, downloads the new build and applies it when you quit - your
  workspaces, vault and settings are never touched. A manual *Check for
  updates* lives in Settings → About and in the Help menu. A *Beta updates*
  toggle sits next to it for riding pre-release builds.

| Browsing with several workspaces | The email setup wizard |
| --- | --- |
| ![Browsing](assets/screenshots/browsing.png) | ![Wizard](assets/screenshots/wizard.png) |

| Per-workspace new tab page | The vault |
| --- | --- |
| ![New tab](assets/screenshots/newtab.png) | ![Vault](assets/screenshots/vault.png) |

## Quick start

1. **Download** `Pigeonhole-X.X.X-win-x64.zip` from the
   [Releases page](https://github.com/diiiamondmaster/pigeonhole/releases)
   (the big link at the top of this README goes there too) - just the runnable
   files, no git needed. Prefer the whole codebase instead? Green `<> Code`
   -> `Download ZIP`.
2. Extract the ZIP anywhere (right-click -> Extract All).
3. Double-click **`Pigeonhole.exe`**. Windows SmartScreen may ask on first
   launch - choose *More info* -> *Run anyway* (the build is unsigned).
4. Click the **+** tile in the sidebar. The email wizard opens and walks you
   through the first workspace.
5. Switch workspaces by clicking their tiles (`Alt+1`, `Alt+2`, ...), and
   hide the whole sidebar with `Ctrl+B` when you want the space.

That is it. There is no installer, no registration and no cloud service.

## What the wizard does

1. **Pick a path.** *Create a new email account* walks a real provider
   signup with you (Atomic Mail preselected). *Use an email I already have*
   connects a mailbox you own.
2. **Choose a provider.** The wizard shows a comparison table every time -
   providers that currently do not require a phone number come first
   (Atomic Mail, Proton Mail, then Mailfence and Tuta with their caveats).
   Facts drift, so the table is honest about what each provider asks for;
   full notes live in [docs/email-providers.md](docs/email-providers.md).
3. **Generate an identity.** By default a numbered address:
   your base handle plus an auto-incrementing number with adjustable
   zero-padding (`fox001@proton.me`, `fox002@proton.me`, ...). Human-name and
   word-pair styles are one click away. The password can be generated, typed,
   or taken from an optional shared password you configure once in Settings.
4. **Create the account.** The signup page opens inside the workspace and
   Pigeonhole fills it - username, name, date of birth, gender, password,
   confirm, security answer, terms box. CAPTCHAs are never touched; that part
   stays yours. When the signup completes, the wizard notices (or you click
   one button) and the identity is saved to the workspace vault.

## How workspaces stay separate

Each workspace is a separate Chromium **partition** - an isolated browser
profile directory with its own cookie jar, cache and storage. Deleting a
workspace wipes its profile from disk. The technical walk-through (sessions,
the internal `pigeonhole://` pages, the IPC surface, the security model) is in
[docs/how-it-works.md](docs/how-it-works.md).

## How updates work

Pigeonhole updates itself, and the update never risks your data. On startup
(and from Settings → About, or Help → *Check for updates…*) it asks GitHub
for the latest release. If one is newer, the zip is downloaded quietly in the
background and installs itself when you quit the app - or immediately via
*Restart & update*. The program folder is the only thing replaced: every
workspace, vault entry, tab and setting lives in the separate app-data folder
(`%APPDATA%/Pigeonhole`) and is picked up as-is by the new build. If an
update is interrupted, the next launch notices the half-finished state and
re-downloads.

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| `Ctrl+T` / `Ctrl+W` | New tab / close tab |
| `Ctrl+L` | Focus the address bar |
| `Ctrl+R` / `F5` | Reload |
| `Ctrl+Shift+R` / `Shift+F5` | Hard reload (bypass the cache) |
| `Alt+Left` / `Alt+Right` | Back / forward |
| `Alt+Home` | New tab page |
| `Ctrl+F` | Find in page |
| `Alt+1` ... `Alt+9` | Switch to workspace 1-9 |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous workspace (MRU order) |
| `Ctrl+1`..`Ctrl+9` (or `Alt+1`..`9`) | Jump to that workspace tile |
| `Ctrl+P` | Workspace quick switcher - filter + switch, covers tiles past 9 |
| `Ctrl+K` | Search open tabs across all workspaces |
| `Ctrl+H` | Browsing history for this workspace (search, per-entry delete, clear ranges) |
| `Ctrl+Shift+T` | Reopen closed tab |
| `Ctrl+PageUp` / `Ctrl+PageDown` | Next / previous tab (in this workspace) |
| `Ctrl+Alt+R` / `Ctrl+Alt+P` | Reader view / pop video out |
| `Ctrl+Shift+L` | Lock the app (once a PIN is set) |
| `Ctrl+B` | Show or hide the workspace sidebar |
| `Ctrl+Shift+N` | New workspace |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0` (or `Ctrl+wheel`) | Zoom in / out / reset |
| `Ctrl+Shift+I` | Developer tools |

Every shortcut above also works while focus is inside a web page - the
one exception is `Ctrl+B`, which pages keep for text-editor bold (it
hides or shows the sidebar while the shell around the page has focus).

## Roadmap

- **v1.1 shipped - per-workspace proxy routing.** Every workspace can
  route through its own SOCKS5/HTTP proxy so accounts never share an IP
  address (Workspace settings -> Network).
- **v1.2 shipped - the hardened proxy line.** Dead exits heal the failed
  page automatically, the sidebar shows per-workspace route status dots,
  the vault can export and import, and workspaces sharing one exit are
  flagged. See [CHANGELOG.md](CHANGELOG.md).
- **v1.3.0 shipped - the 1.3.0 line promoted to stable.** The
  `Ctrl+P` workspace quick switcher, per-workspace user-agent override
  (Workspace settings -> User agent), per-workspace history management
  (`Ctrl+H`: search, per-entry delete, confirmed range clears) and the
  light theme (Settings -> Appearance -> Color scheme: System / Dark /
  Light, live OS following) - plus the beta-line reliability work:
  honest tab strip across workspaces, hidden workspaces sleeping after
  five idle minutes so long sessions stay fast, every README-advertised
  shortcut working from inside pages, Ctrl+wheel zoom, and no more
  random error dialogs (a bounded error log records what really
  happened). See [CHANGELOG.md](CHANGELOG.md) and
  [docs/roadmap.md](docs/roadmap.md). The beta channel moves on to the
  next line.

- **v1.4.0 shipped - CJK-safe rendering.** Chinese, Japanese and Korean
  text renders even when the OS has no CJK fonts at all (LTSC/Server
  images, clean VMs): a bundled Noto font kit served from the internal
  `phfont://` scheme into every guest page and the last family of every
  app stack - aliases for the common system CJK font names are gated
  behind a tofu probe, so healthy systems never change by a pixel.
  See [CHANGELOG.md](CHANGELOG.md) and
  [docs/how-it-works.md](docs/how-it-works.md).
- **v1.4.1 shipped - a quieter tab strip and honest memory use.** Waking
  a sleeping workspace re-attaches only the tab you return to (the rest
  attach on first click, so a ten-tab wake no longer spawns ten
  renderers at once), dragging a tab to the end of an overflowed strip
  finally lands, pins reorder only among themselves and a closed pinned
  tab reopens pinned in its original position, and the overflowed strip
  keeps its scroll position across rebuilds - the wheel scrolls it.
  See [CHANGELOG.md](CHANGELOG.md) and [docs/roadmap.md](docs/roadmap.md).

- **v1.4.2 shipped - the beta line promoted to stable.** The keyboard
  now means the same thing everywhere (every README-advertised shortcut
  works from inside pages; `Ctrl+0` resets zoom instead of inventing a
  workspace 10), the self-updater verifies what it downloads before
  arming it, the reload spin and sidebar expand no longer depend on
  frame timing, the window paints before the network bring-up, and the
  chrome's eager import graph is ~45% lighter. See
  [CHANGELOG.md](CHANGELOG.md) and [docs/roadmap.md](docs/roadmap.md).

## For developers

```bash
npm install        # electron + playwright (no runtime dependencies)
npm start          # run the app
npm test           # autofill regression suite
npm run shots      # capture every UI state to dev-shots/
```

The chrome is dependency-free HTML/CSS/ES modules under `app/`; the main
process (state store, IPC, sessions, menus, downloads, internal protocol,
self-updater) lives under `main/`. Two dozen standalone E2E suites live
in `scripts/` (`test-*.mjs` - wizard/form flows, extensions, theme,
history, tab-strip integrity, idle suspension, the CJK font kit, proxy
pool, LAN device sync and more; each runs standalone with
`node scripts/test-<name>.mjs` against a real Electron window -
seventeen of them form the standing regression gate). Start with
[docs/how-it-works.md](docs/how-it-works.md).

## License

[MIT](LICENSE). Pigeonhole ships Chromium and Electron; their licenses are
included with every build (`LICENSES.chromium.html`). The bundled CJK font
kit is Google Noto (Noto Sans SC + a Noto Sans KR slice), SIL Open Font
License 1.1 - the license file rides along in `app/fonts/OFL.txt`.
