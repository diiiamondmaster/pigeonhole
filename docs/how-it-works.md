# How Pigeonhole works

A short technical walk-through of the moving parts, for contributors and the
curious.

## The stack

- **Electron 38 / Chromium 140** - the engine. Pages render exactly as in
  Chrome, including media codecs and Web APIs.
- **Zero runtime npm dependencies.** The chrome (the browser UI) is plain
  HTML/CSS/ES-module JavaScript; the main process is plain Node. `npm ls --prod`
  comes back empty.

## Workspaces are Chromium partitions

Every workspace is created as:

```
<webview partition="persist:ws-<id>" ...>
```

A `persist:` partition maps to an isolated profile directory under
`%APPDATA%/Pigeonhole/Partitions/ws-<id>` with its own cookie jar, disk cache,
localStorage, IndexedDB, service workers and HSTS list. Two workspaces can be
signed in to the same site simultaneously because they are, from the site's
point of view, two unrelated browsers on the same screen.

- **Deleting a workspace** clears the partition's storage through the session
  API and removes the profile directory from disk.
- **Tabs of inactive workspaces stay alive** (hidden webview elements keep
  running), but after an app restart webviews re-attach lazily - only when a
  workspace is first opened - so startup stays fast with many workspaces.
  The same lazy re-attach now also happens at runtime: a workspace you have
  not looked at for five minutes has its webviews torn down (the tab list -
  urls, titles, favicons, pins - survives untouched) and its pages reload
  when you switch back to it. A long session of opening workspaces and tabs
  used to keep every guest renderer process alive for the whole day, which
  steadily slowed the machine down; now the resident cost is bounded by what
  you are actually looking at. Creating a tab keeps the same rule: the new
  tab gets its renderer immediately (a background open starts loading too),
  and the suspended ones stay asleep until you open them - the first
  Ctrl+T in a freshly restored workspace no longer spawns every guest at
  once.

## The chrome renderer

`app/index.html` + `app/js/*.js` build the whole browser UI:

| Module | Responsibility |
| --- | --- |
| `tabs.js` | tab strip + webview lifecycle (partitions, nav events, error pages); pointer-based drag reorder with pinned-block integrity - pins reorder only inside their own block, unpinned tabs park after it, and move/up/cancel live on `window` so a release outside the strip can't strand a half-drag; closed-tab reopens restore the pin and the original position; an overflowed strip keeps its scroll position across renders, scrolls the newly-active tab into view on activation, and the wheel scrolls it horizontally (the scrollbar is hidden); createTab attaches only the new tab's webview, so opening a tab never breaks the lazy wake |
| `sidebar.js` | numbered workspace tiles, column wrapping, collapse |
| `toolbar.js` | address bar, suggestions, find-in-page |
| `wizard.js` | the email onboarding state machine |
| `autofill.js` | the form detection / fill engine (page-world scripts) |
| `identity.js` | login/signup detection polling, offer bar, credential capture |
| `vault.js`, `modals.js` | vault drawer, settings and workspace dialogs |
| `updates.js` | toast/notification side of the self-updater |
| `state.js` | snapshot of the main-process state + a small event bus |
| `switcher.js` | `Ctrl+K` / `Ctrl+P` switcher palettes: open-tab search across all workspaces, and the type-to-filter workspace quick switcher (the keyboard route to tiles past 9) |
| `cycler.js` | the `Ctrl+Tab` workspace cycler: each press moves the selection over an MRU overlay, the switch commits a beat after you stop (Alt+Tab style) |
| `history.js` | the per-workspace history manager (`Ctrl+H`): live search, per-entry delete, confirmed range clears |
| `lock.js` | the PIN lock screen (chrome side) - an opaque cover over names, titles and pages; the main process owns the lock state and the accelerator |
| `extpanel.js` | the extensions quick panel (`Ctrl+Shift+E` / puzzle button) and the Ad Shield level + per-site menu |
| `pagefx.js` | page tools: reader view and picture-in-picture, both inject-and-run inside the page being viewed |
| `providers.js` | the email provider registry the wizard's comparison table renders |
| `ctxmenu.js`, `toasts.js`, `icons.js`, `fonts.js`, `util.js`, `main.js` | support: the chrome context menu, the toast stack, the SVG icon set, the CJK font kit's chrome side, shared DOM helpers, and the chrome bootstrap that wires the shortcut tables |

The renderer has **no Node access** (`contextIsolation` on, `nodeIntegration`
off). Everything it does goes through `preload.js`, which exposes a narrow
`window.pigeonhole` API over `ipcRenderer.invoke`.

## Workspaces sleep when hidden (v1.3.0-beta.8+)

A workspace nobody looks at still costs real memory: every tab of every
workspace kept a live Chromium guest renderer - heap, cache, timers - for
as long as the app ran, which is why long days used to slow the machine
down. Since 1.3.0-beta.8 a hidden workspace goes to sleep after five idle
minutes: a sweep runs once a minute and tears its webviews down, leaving
only the workspace's session (cookies, logins, identity) and its tab list
(urls, titles, favicons, pins) in memory.

The first switch back to a sleeping workspace re-attaches the tab you
were on right away - one guest renderer, not one per tab - while the
other tabs keep their strip entries (urls, titles, favicons, pins) and
attach the moment you open them, exactly like an app-restart restore:
the tab strip comes back intact, pages load fresh, per-tab zoom is
preserved. Sessions are never part of
the teardown - a sleeping workspace does not get logged out, and its
identity / user-agent / network settings are untouched. If you return to
a workspace and see its tabs reloading, that is the sleep doing its job,
not data loss. Memory now tracks what you are actually looking at instead
of everything you have ever opened - on both sides of the cycle: hidden
workspaces sleep, and waking one costs only the page you return to.

## The form engine

`autofill.js` builds two page-world scripts as strings and runs them inside
the active webview with `webview.executeJavaScript` (which is not subject to
the page's CSP):

- **DETECT** walks all visible `input`/`select`/`textarea` elements, scores
  them into semantic slots (email, username, new/current password, confirm,
  first/last name, date-of-birth day/month/year, gender, security answer,
  terms checkbox) using label text, `name`/`id`, `autocomplete`, placeholder
  and ARIA attributes, and classifies the page as login or signup from the
  form's own text.
- **FILL** sets values the framework-safe way (the native `value` setter from
  the prototype + `input`/`change` events), picks date-of-birth and gender
  options in selects, splits an address into local part + domain select when
  the provider's form works that way, ticks terms boxes, and **never touches
  CAPTCHA fields**.

Provider mode (signup on an email provider) versus site mode (using the
workspace identity on any other site) differ only in which values go into
which slots.

## The built-in extensions

`main/extensions.js` owns the opt-in features that ship inside the app:
Spell Check, Tracker Shield, Video Speed, Ad Shield (levels + per-site
pause, visible blocked count) and Google Consent Helper. Each is a page-
world script injected into guest pages at dom-ready via
`executeJavaScript` (the same page-world pattern the form engine uses);
a disabled extension injects
nothing. Toggles, Ad Shield levels and per-site overrides live in the
puzzle panel (`Ctrl+Shift+E`, `app/js/extpanel.js`).

## The internal protocol

`pigeonhole://newtab?ws=<id>` and `pigeonhole://error?...` are served by a
handler in the main process (`main/protocol.js`). The handler is registered on
the default session *and* on every workspace partition session - webviews do
not inherit the default session's protocol handlers. The new tab page is a
self-contained HTML file with the workspace's (non-secret) data injected at
serve time; page actions (navigate, open wizard, ...) travel back through a
small polled action queue instead of any privileged bridge.

Since v1.4.0 a second internal scheme `phfont://fonts/<file>` serves the
bundled CJK font kit (`main/cjk.js`): Noto Sans SC plus a hangul-only slice of
Noto Sans KR, both SIL OFL (`app/fonts/`). The scheme is registered with
`bypassCSP` so even pages with strict Content-Security-Policies
(`font-src 'self'`) can load the fonts - and it is deliberately its OWN scheme,
because adding `bypassCSP` to `pigeonhole://` itself would weaken the internal
pages' CSP. Every guest webContents gets the kit injected at dom-ready (same
wiring as the built-in extensions); system-font-name aliases ("Microsoft
YaHei", "MS Gothic", "Malgun Gothic", ...) are only injected after a canvas
tofu probe proves the machine cannot render CJK, so healthy systems are never
shadowed. The chrome window (a `file://` document, which cannot fetch the
scheme) loads the font bytes as in-memory FontFaces over a one-shot IPC at
boot. In every stack the kit families sit LAST, so systems that already have
CJK fonts never change by a pixel.

## State and secrets

- One JSON document at `%APPDATA%/Pigeonhole/pigeonhole-store.json` holds
  workspaces, tabs, history, settings and the vault. Writes are debounced and
  atomic (write to `.tmp`, rename).
- Secrets (identity passwords, saved site passwords, the optional shared
  password) are encrypted at rest with Electron `safeStorage` - DPAPI on
  Windows. Where no OS keyring exists the values fall back to plain text and
  the UI says so plainly.
- The renderer only receives secrets through the explicit
  `ph:vault-secret` channel (reveal/copy); the state snapshot it gets for
  rendering never contains them.

## The free proxy pool (v2)

`main/proxypool.js` gives workspaces exits through public community proxies
without the user owning one. The v2 line is built around one lesson: a
single 204 ping says nothing about whether an exit can carry real browsing,
so every decision below is made on measured, real-world quality.

- **Fetch.** Public proxy lists (monosans, Geonode, ProxyScrape, TheSpeedX,
  Proxifly, mmpx12, roosterkid - all free and key-less) are downloaded with
  Node's http stack, never through a workspace proxy, and parsed into
  candidates.
- **Verify, two tiers.** Tier 1 is the classic 204 probe through a scratch
  in-memory session: can the tunnel answer at all (a 407 from a credentialed
  HTTP exit counts as alive). Tier 2 fetches real content through the
  candidate (Cloudflare's `cdn-cgi/trace` by default): status 200, real body
  bytes, TLS end-to-end, and the answer even improves the exit's country
  data. Candidates that pass only tier 1 are marked **weak** - last resort,
  never preferred. If the tier-2 target itself is unreachable directly, the
  gate fails open instead of punishing every exit.
- **Score.** Each verified exit carries a living 0-100+ score: EWMA latency
  (100ms maps to 100 points, ~1.2s to 0), reliability from probe and
  real-page success history (failures weigh double), a stability bonus for
  surviving checks, +12 for passing the content gate (weak exits are capped
  at 35), +18 / +8 for same country / same region as you, and -10 when
  measured throughput falls below ~30 KB/s. Assignments, rotations and
  standbys all order by score.
- **Country blacklist.** Russian exits are banned (owner policy,
  2026-12-04: they are blocked by most sites and useless in practice). The
  blacklist is enforced at every door - admission (a candidate whose geo
  resolves onto the blacklist is never even probed), the pool cache (old
  entries never come back), assignment, and the supervisor (an exit that was
  already assigned from an earlier build is retired on the first sweep and
  swapped for a clean one, without reloading pages). The list defaults to
  `RU` and is extensible via `PH_POOL_BLOCK_COUNTRIES`.
- **Proximity.** Your country is detected once a day by a direct,
  unproxied call (Cloudflare trace or ip-api) and cached to disk - it feeds
  the score and the *Nearby region only* preference; it is never sent
  anywhere.
- **The supervisor.** A background sweep (every ~45s) re-probes every
  ASSIGNED exit (tier 1 always; the content check and a ~12 KB throughput
  sample periodically) plus the six best free standbys, so a failover
  target is always pre-warmed. Page outcomes feed the score too: each
  webview reports load success/failure for its workspace's exit
  (`ph:pool-note-page`), and failures accumulate with decay.
- **Seamless swaps.** A dead exit (two consecutive failed sweeps) is
  replaced immediately; a degraded one (broken content check, sustained
  page failures, starved bandwidth, or high latency) is upgraded only when
  a free standby beats it by a clear margin and an anti-flap cooldown has
  passed. Swaps go through the normal per-workspace proxy machinery but
  with `reload: false`: the new route covers new requests while
  already-rendered pages keep working. Only a page-error-triggered heal
  (the last line of defence) reloads the failing tab.
- **Robustness.** If the machine is offline (every direct control fails)
  the sweep is skipped rather than blaming exits; the pool cache persists
  scores, history and your detected country, but restored entries must
  re-probe alive before they are assignable again.

## The self-updater

`main/updater.js` owns the whole flow; the renderer (`app/js/updates.js`)
only reacts to events and offers the two manual entry points.

- **Check:** a `GET` to `/releases/latest` on the GitHub API (Electron's
  `net` module, so the browser's proxy and certificate stack applies). The
  tag is semver-compared against `app.getVersion()`; a matching
  `Pigeonhole-x.y.z-win-x64.zip` release asset must exist.
- **Download:** streamed to `%TEMP%` with progress events - never buffered
  in memory. On completion a marker file
  (`%APPDATA%/Pigeonhole/pending-update.json`) records the zip and version,
  so a crash cannot lose the "an update is staged" fact. On the next boot the
  marker is reconciled: applied versions are cleaned up, stale-but-valid ones
  re-arm themselves.
- **Apply on quit:** `before-quit` hands the staged zip to a detached
  `cmd`/PowerShell helper that waits for the app's PID to exit, extracts the
  zip over the program folder with `Expand-Archive -Force` (five retries for
  antivirus locks), deletes the zip and - in the explicit *Restart & update*
  mode - relaunches `Pigeonhole.exe`. It logs to
  `%TEMP%\pigeonhole-update.log`.
- User data is untouched by construction: the program folder and
  `%APPDATA%/Pigeonhole` are disjoint, so an update is a pure file swap of
  the executable tree.

## The release build

`scripts/build-release.mjs` puts the shipped zip together, and nothing
else makes a release: the stock Electron win32-x64 distribution with
`electron.exe` renamed **`Pigeonhole.exe`**, the app packed as
`resources/app.asar`, and the Electron dist's `default_app.asar` +
`version` file removed. The exe keeps Electron's icon otherwise, so the
build patches the PE resources in place
(`scripts/patch-exe-icon.mjs`, via `resedit`): the amber pigeonhole
icon goes in as the icon group and the `FileVersion`/`ProductVersion`
stamp is set to the package version — which is also what *Check for
updates* compares against.

`app.asar` holds exactly the runtime tree: `package.json` (whose
`main` boots `main/main.js`), `LICENSE`, `preload.js`, `app/` (chrome,
built-in extension sources and the CJK font kit with its `OFL.txt`),
`main/`, and the four README screenshots. No `dev/`, `scripts/`,
`docs/`, `.git` or `node_modules` ride along — the zip is
extract-and-run. Electron's own license ships as
`LICENSE.electron.txt` next to Chromium's `LICENSES.chromium.html` in
the zip root. Verified against a fresh local rebuild on 2026-12-10:
the rebuilt zip matches the shipped v1.4.1-beta.9 layout exactly in
composition (145.6 MB).

## Security posture

- `contextIsolation` everywhere, no Node in any renderer, no `remote`.
- A strict CSP on the chrome page (`script-src 'self'`, no inline handlers).
- Every IPC handler validates its inputs (workspace id pattern, http(s) URL
  checks, length caps); URLs from pages can only become new tabs, never
  privileged calls.
- `will-attach-webview` strips `preload`/node flags from webviews and
  enforces the `persist:ws-` partition pattern.
- `window.open` and `target=_blank` from pages open as **tabs in the same
  workspace**, never as free-floating windows.
- Internal pages carry their own restrictive CSP; data injected into the new
  tab page is escaped and page titles are stripped of markup before storage.

See also [privacy-security.md](privacy-security.md) for the user-facing story.
