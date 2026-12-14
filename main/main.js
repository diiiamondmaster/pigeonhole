// Pigeonhole - main process.
// One window. Every workspace is an isolated Chromium session (its own partition:
// cookies, cache, storage). This process owns the store, IPC, menus, downloads,
// the internal pigeonhole:// protocol and the screenshot harness used in dev.
const { app, BrowserWindow, protocol, session, shell, nativeTheme, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

// The internal protocol must be registered before app ready. phfont:// is the
// CJK font kit's own scheme (v1.4.0): it serves only bundled font bytes, but
// with bypassCSP so even strict-CSP pages can load them - deliberately a
// SEPARATE scheme from pigeonhole://, whose internal pages keep their own
// CSP enforcement untouched.
protocol.registerSchemesAsPrivileged([
  { scheme: 'pigeonhole', privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false } },
  { scheme: 'phfont', privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false, bypassCSP: true } }
]);

// WebRTC must never leak the real network identity: with a proxy exit, the
// non-proxied UDP candidate paths broadcast the machine's actual addresses
// (the classic WebRTC IP leak). Force WebRTC through the same proxy route the
// pages use - calls keep working, the direct-UDP shortcut is gone.
app.commandLine.appendSwitch('webrtc-ip-handling-policy', 'disable_non_proxied_udp');

// browser trust: pages see a plain Google Chrome (UA, client hints,
// window.chrome). Required before the store so userAgentFallback is in place
// before any session exists.
const trust = require('./trust');

const { store } = require('./store');
const { registerIpc } = require('./ipc');
const { buildAppMenu, buildGuestMenu } = require('./menus');
const { attachDownloadHandlers, initDownloads } = require('./downloads');
const backups = require('./backups');
const { registerProtocol, attachProtocolToSession } = require('./protocol');
const cjk = require('./cjk');
const { createUpdater } = require('./updater');
const extensions = require('./extensions');
const { registerProxyAuthHandler, applyAllProxies, wsIdOfWebContents } = require('./proxy');
const pool = require('./proxypool');
const sync = require('./sync');
const lansync = require('./lansync');
const netwatch = require('./netwatch');
const applock = require('./applock');
const traffic = require('./traffic');
const permissions = require('./permissions');
trust.setResolver((wsId) => {
  const w = (wsId && store.getWorkspace(wsId)) || {};
  const p = w.proxy && w.proxy.enabled ? w.proxy : null;
  // 1.5 device profile (created + saved the first time a workspace needs it)
  let fp = null;
  if (wsId && store.getWorkspace(wsId)) {
    const had = !!w.fp;
    fp = require('./fingerprint').cfgFor(w, { globalOn: store.state.settings.fpProtect !== false, mobile: !!w.mobile, denied: store.state.settings.permissionsDenied || {} });
    if (!had) store.save();
  }
  return { userAgent: w.userAgent || '', timezone: (p && p.timezone) || w.timezone || '', mobile: !!w.mobile, fp };
});
const IS_DEV = !!process.env.PH_DEV || !!process.argv.includes('--dev');
// test hatch (E2E only): software rendering without the GPU process - two
// concurrent app instances (the LAN sync suite) exhaust the sandbox's GPU
// path otherwise. Never set in production.
if (process.env.PH_NO_GPU) {
  try { app.disableHardwareAcceleration(); } catch { }
}
let mainWindow = null;

// ---- main-process exception safety net (the "A JavaScript error occurred in
// the main process" dialogs) ----
// Background network work (proxy-pool probes through hundreds of community
// exits, the updater's GitHub checks) fails routinely - dead tunnels, resets,
// TLS aborts. Any of those surfacing as an uncaught error made Electron pop
// a JS-error dialog at boot or at random, which is noise, not information.
// The net: log every uncaught exception / rejection to a bounded file next
// to the user data and keep running. Real startup failures still crash the
// usual way inside the synchronous boot path - this only intercepts what
// would otherwise have been a modal complaint about a background task.
const ERR_LOG_MAX = 64 * 1024;
function logMainError(kind, e) {
  try {
    const file = path.join(app.getPath('userData'), 'pigeonhole-main-errors.log');
    let prior = '';
    try { prior = fs.readFileSync(file, 'utf8'); } catch { }
    const line = `[${new Date().toISOString()}] ${kind}: ${String((e && e.stack) || e).slice(0, 1200)}\n`;
    fs.writeFileSync(file, (prior.length + line.length > ERR_LOG_MAX ? '' : prior) + line);
  } catch { /* logging must never itself throw */ }
}
process.on('uncaughtException', (e) => { logMainError('uncaughtException', e); });
process.on('unhandledRejection', (e) => { logMainError('unhandledRejection', e); });

// self-updater: talks to GitHub Releases in the background, reports to the
// renderer as ph-events (update-available / progress / ready / error).
// getChannel: the renderer owns the "beta updates" toggle; the store owns
// the persisted value; the updater asks here at every check.
// Early ph-events can fire before the chrome window exists (the updater's
// first check races window creation and can win on a fast disk/network) -
// buffer them and replay once the chrome finished loading, so no update
// toast is ever silently dropped.
const phEventBacklog = [];
let chromeLoaded = false;
function emitPhEvent(type, payload) {
  if (mainWindow && !mainWindow.isDestroyed() && chromeLoaded) {
    mainWindow.webContents.send('ph-event', { type, payload });
  } else {
    phEventBacklog.push({ type, payload });
  }
}
function flushPhEventBacklog() {
  chromeLoaded = true;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  while (phEventBacklog.length) mainWindow.webContents.send('ph-event', phEventBacklog.shift());
}
const updater = createUpdater((type, payload) => emitPhEvent(type, payload), {
  beforeExit: () => store.flushNow(),
  getChannel: () => (store.getSettings().betaUpdates ? 'beta' : 'stable')
});

// extension engine -> renderer events (blocked-ad counter updates)
extensions.setEmitter((type, payload) => emitPhEvent(type, payload));

// ---- single instance ----
// E2E hatch: the beta.9 suite runs TWO full GUI instances side by side
// (A and B). Not set in production; users keep the one-instance guard.
const gotLock = process.env.PH_MULTI ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); }
  });
}

// ---- webview / window-open policy ----
const VALID_WS = /^[a-zA-Z0-9-]{1,40}$/;

function isGuestOf(wc) {
  try { return wc.getType() === 'webview'; } catch { return false; }
}

// Ctrl+wheel zoom capture, injected into every guest page at dom-ready
// (see the mouse-input parity comment in the guest wiring below). Inert
// unless the wheel event carries ctrlKey; lets page widgets that handle
// ctrl+wheel themselves (maps, canvases) keep their own zoom by checking
// defaultPrevented; the "[ph-zoom]" console line is the renderer -> main
// signal (guests have no preload/IPC by design).
const GUEST_WHEEL_ZOOM_SCRIPT = `
(() => {
  if (window.__phWheelZoom) return;
  window.__phWheelZoom = 1;
  addEventListener('wheel', (ev) => {
    if (!ev.ctrlKey || ev.defaultPrevented) return;
    ev.preventDefault();
    try { console.log('[ph-zoom] ' + (ev.deltaY < 0 ? 'in' : 'out')); } catch { }
  }, { passive: false });
})();`;

// middle-click on a link opens it in a BACKGROUND tab of the same workspace
// (1.4.2 line, Chrome/Edge parity): guests have no IPC by design, so the
// auxclick handler rides the same console-message channel as the zoom
// signal. Only real anchors are intercepted - a plain middle-click on the
// page keeps Chromium's autoscroll, and modifiers are ignored (a middle
// click is already the background gesture). Links inside nested iframes are
// not covered (top frame only, same documented limit as the zoom capture).
const GUEST_MIDCLICK_SCRIPT = `
(() => {
  if (window.__phMidclick) return;
  window.__phMidclick = 1;
  addEventListener('mousedown', (ev) => {
    if (ev.button !== 1 || ev.defaultPrevented) return;
    const a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
    if (a) ev.preventDefault();   // no autoscroll when a link is middle-clicked
  }, true);
  addEventListener('auxclick', (ev) => {
    if (ev.button !== 1 || ev.defaultPrevented) return;
    const a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
    if (!a) return;
    ev.preventDefault();
    let href = '';
    try { href = new URL(a.getAttribute('href'), location.href).toString(); } catch { return; }
    if (!/^https?:/i.test(href) && !/^file:/i.test(href)) return;
    try { console.log('[ph-midclick] ' + href); } catch { }
  }, true);
})();`;

// one physical wheel notch emits a burst of wheel events (~3-5); merge them
// into a single zoom step like Chrome does
const WHEEL_ZOOM_MERGE_MS = 160;

// per-workspace user-agent override (1.3.0): an empty/missing field keeps the
// default Chromium identity, a saved string is stamped onto the session so
// every request in this workspace sends it.
function applyWorkspaceUserAgent(ses, wsId, wc) {
  if (!wsId || !ses) return;
  const ua = (store.getWorkspace(wsId) || {}).userAgent;
  if (typeof ua === 'string' && ua) {
    ses.setUserAgent(ua);
    if (wc) wc.setUserAgent(ua);   // session.setUserAgent skips existing contents
  } else if (wc) {
    wc.setUserAgent(app.userAgentFallback);   // clean slate: an override may have been cleared live
  }
}

function sessionForPartition(partition) {
  const ses = session.fromPartition(partition);
  attachProtocolToSession(ses);
  attachDownloadHandlers(ses);
  const wsId = partition.startsWith('persist:ws-') ? partition.slice('persist:'.length) : null;
  extensions.applyToSession(ses, wsId);   // built-in extension wiring (spell check, tracker shield)
  try { permissions.attach(ses); } catch { }
  try { applyWorkspaceUserAgent(ses, wsId); } catch { }   // per-workspace UA override
  return ses;
}

// TLS interception by a free-pool exit (seen in the wild 2026-12-14: an exit
// presenting its own CA for signup.aws.amazon.com). Chromium refuses the page;
// we also ban the exit and move the workspace to another one.
app.on('certificate-error', (event, wc, url, error, cert, callback) => {
  callback(false);   // never accept (the default as well - explicit here)
  try {
    const wsId = wsIdOfWebContents(wc);
    const ws = wsId && store.getWorkspace(wsId);
    if (ws && ws.proxy && ws.proxy.enabled && ws.proxy.mode === 'auto') pool.reportMitm(wsId).catch(() => { });
  } catch { }
});

app.on('web-contents-created', (_ev, wc) => {
  if (!isGuestOf(wc)) return;
  // first, before the guest's first navigation commits
  try { trust.guard(wc, wsIdOfWebContents(wc)); } catch { }

  // partitions created implicitly by <webview> tags need the internal
  // protocol + download handling + extension wiring attached as well.
  // NOTE: session.partition does not exist in Electron (it was always
  // undefined - the old check silently matched nothing); identify the
  // workspace by session-object identity instead.
  try {
    const wsId = wsIdOfWebContents(wc);
    if (wsId) {
      const ses = wc.session;
      attachProtocolToSession(ses);
      attachDownloadHandlers(ses);
      extensions.applyToSession(ses, wsId);
      try { permissions.attach(ses); } catch { }
      try { traffic.hook(wsId); } catch { }
      try { applyWorkspaceUserAgent(ses, wsId, wc); } catch { }   // per-workspace UA override (guest contents already exist)
    }
  } catch { }

  // window.open / target=_blank  ->  a new tab in the same workspace
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url || '') && mainWindow && !mainWindow.isDestroyed()) {
      // session.partition does not exist in Electron - wsIdOfWebContents is
      // the working way to find the owning workspace (a background workspace's
      // _blank link used to open in whatever workspace was ACTIVE)
      const wsId = wsIdOfWebContents(wc);
      mainWindow.webContents.send('ph-event', { type: 'open-tab', payload: { wsId, url } });
    }
    return { action: 'deny' };
  });

  // keyboard shortcuts while focus is inside a page. This also doubles as
  // the idle-lock activity feed for guest pages: the chrome renderer sees no
  // events while focus is inside a webview, so without this the app locked
  // itself while you were actively typing inside a workspace page.
  wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    try { applock.noteActivity(); } catch { }
    try { pool.noteActivity(wsIdOfWebContents(wc)); } catch { }
    const act = mapShortcut(input);
    if (act && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('ph-event', { type: 'shortcut', payload: act });
      e.preventDefault();
    }
  });

  // mouse-input parity (1.3.0 stabilization):
  // - Ctrl+wheel zooms the guest page like every real browser. Electron ships
  //   Chromium's browser-level wheel-zoom gesture disabled, so before this the
  //   gesture did nothing at all (the keyboard path Ctrl+0 / Ctrl+= / Ctrl+-
  //   worked, the mouse path was dead - the wheel event just scrolled the
  //   page). Verified in this codebase (run 11 probe): the gesture arrives as
  //   a plain wheel event with ctrlKey set AND scrolls the page, webContents
  //   'zoom-changed' never fires, main-side 'input-event' carries no wheel
  //   deltas and its preventDefault() is a no-op. So the gesture must be
  //   captured where it can be cancelled - the page itself:
  //     * a tiny injected script (dom-ready below) preventDefaults ctrl+wheel
  //       (stops the scroll; skips events a page widget already handled, so
  //       e.g. a leaflet map zooms itself instead of double-zooming) and logs
  //       a "[ph-zoom] in|out" line as the signal channel;
  //     * the console-message handler here parses the signal and routes the
  //       zoom through the SAME shortcut pipeline as the keyboard path, so
  //       the per-tab factor, the persisted value and the UI stay in sync.
  //       Smooth-wheel bursts are merged by a small rate window (one mouse
  //       notch emits several wheel events) - wheel-up zooms in, wheel-down
  //       out (Chrome parity).
  //   Limitations (documented, Chrome-like enough): top frame only (a
  //   cross-origin iframe sees its own wheel and the page doesn't zoom), and
  //   the signal rides the page console (invisible unless devtools is open).
  // - wheel / click activity feeds the idle lock the same way guest key
  //   presses do (input-event verified to fire; no deltas needed for this).
  //   On real desktops the OS idle clock covers every input (the load-bearing
  //   signal, see applock.js); this matters headless, where the fallback only
  //   saw keys and scrolling a long article counted as idle. mouseMove is
  //   deliberately not fed - it fires for every pixel of cursor travel and
  //   adds nothing the OS clock doesn't already know.
  wc.on('input-event', (_ev, input) => {
    if (input.type === 'mouseWheel' || input.type === 'mouseDown') {
      try { applock.noteActivity(); } catch { }
      try { pool.noteActivity(wsIdOfWebContents(wc)); } catch { }
    }
  });
  wc.on('dom-ready', () => {
    // isolated world: the page never sees our listeners' globals
    try { wc.executeJavaScriptInIsolatedWorld(trust.PH_WORLD, [{ code: GUEST_WHEEL_ZOOM_SCRIPT }]).catch(() => { }); } catch { }
    try { wc.executeJavaScriptInIsolatedWorld(trust.PH_WORLD, [{ code: GUEST_MIDCLICK_SCRIPT }]).catch(() => { }); } catch { }
  });
  let lastWheelZoomAt = 0;
  wc.on('console-message', (...args) => {
    const text = (args[0] && typeof args[0].message === 'string') ? args[0].message : args[2];
    if (typeof text !== 'string') return;
    if (text.startsWith('[ph-midclick]')) {
      // middle-click open (Chrome parity): a BACKGROUND tab in the same
      // workspace - the renderer resolves the workspace from payload.wsId
      // and keeps the page the user is reading in front
      const url = text.slice('[ph-midclick]'.length).trim();
      if (/^https?:/i.test(url) || /^file:/i.test(url)) {
        const wsId = (() => { try { return require('./proxy').wsIdOfWebContents(wc); } catch { return null; } })();
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('ph-event', { type: 'open-tab', payload: { wsId, url, background: true } });
        }
      }
      return;
    }
    if (!text.startsWith('[ph-zoom]')) return;
    const now = Date.now();
    if (now - lastWheelZoomAt < WHEEL_ZOOM_MERGE_MS) return;   // merge one notch's burst
    lastWheelZoomAt = now;
    const dir = text.slice('[ph-zoom]'.length).trim();
    const action = dir === 'in' ? 'zoom-in' : dir === 'out' ? 'zoom-out' : null;
    if (action && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('ph-event', { type: 'shortcut', payload: { action } });
    }
  });

  // right-click menu
  wc.on('context-menu', (e, params) => {
    if (mainWindow && !mainWindow.isDestroyed()) buildGuestMenu(mainWindow, wc, params);
  });
});

function mapShortcut(input) {
  const c = input.control || input.meta, a = input.alt, s = input.shift;
  const k = (input.key || '').toLowerCase();
  // shifted combos first: plain rules below do not exclude shift, so a
  // Ctrl+Shift+X would otherwise fall into the unshifted branch
  if (c && s && !a && k === 't') return { action: 'undo-close' };
  if (c && s && !a && k === 'n') return { action: 'new-workspace' };
  if (c && s && !a && k === 'l') return { action: 'lock' };
  // hard reload (bypass cache) - Chrome parity for the reload system
  if (c && s && !a && k === 'r') return { action: 'hard-reload' };
  // extensions panel - same reach as the chrome table (the README promises
  // every advertised shortcut works inside pages; this one ships unadvertised
  // but the chrome side answers it, so pages answer it too)
  if (c && s && !a && k === 'e') return { action: 'ext-panel' };
  if (c && !a && k === 't') return { action: 'new-tab' };
  if (c && !a && k === 'w') return { action: 'close-tab' };
  if (c && !a && k === 'l') return { action: 'focus-address' };
  if (c && !a && k === 'r') return { action: 'reload' };
  if (!c && !a && k === 'f11') return { action: 'fullscreen' };
  if (!c && !a && k === 'f5') return { action: s ? 'hard-reload' : 'reload' };
  if (c && !a && k === 'f') return { action: 'find' };
  if (c && !a && k === 'k') return { action: 'tab-switcher' };
  if (c && !a && k === 'p') return { action: 'ws-switcher' };
  // 1.3.0: the history manager's own shortcut must work inside pages too
  // (before this, Ctrl+H only worked while the chrome had focus - every
  // other advertised key was already mapped here)
  if (c && !a && k === 'h') return { action: 'history' };
  if (c && a && k === 'i') return { action: 'devtools-guest' };
  if (c && s && k === 'i') return { action: 'devtools' };
  // page tools - README lists Ctrl+Alt+R / Ctrl+Alt+P under "works inside a
  // web page too"; until now they only answered while the chrome had focus
  if (c && a && !s && k === 'r') return { action: 'reader' };
  if (c && a && !s && k === 'p') return { action: 'pip' };
  // beta.7 moved the chrome's Ctrl+Tab to workspace cycling (MRU); the guest
  // table kept the pre-beta.7 tab semantics - pressing the same key in a page
  // cycled tabs instead. One key, one meaning everywhere: workspaces.
  if (c && !a && k === 'tab') return { action: s ? 'cycle-ws-back' : 'cycle-ws' };
  // README-shortcuts parity: in-workspace tab cycling is Ctrl+PageUp/PageDown
  if (c && !a && k === 'pageup') return { action: 'prev-tab' };
  if (c && !a && k === 'pagedown') return { action: 'next-tab' };
  // README-shortcuts parity: Ctrl+1..9 jumps to that workspace tile (the
  // chrome table answers it; inside pages only Alt+N used to answer)
  if (c && !a && !s && /^[1-9]$/.test(k)) return { action: 'ws-switch', n: Number(k) };
  if (c && !a && k === '0') return { action: 'zoom-reset' };
  if (c && !a && (k === '+' || k === '=')) return { action: 'zoom-in' };
  if (c && !a && k === '-') return { action: 'zoom-out' };
  if (a && !c && (k === 'arrowleft')) return { action: 'back' };
  if (a && !c && (k === 'arrowright')) return { action: 'forward' };
  if (a && !c && k === 'home') return { action: 'home' };
  if (a && !c && /^[0-9]$/.test(k)) return { action: 'ws-switch', n: Number(k) === 0 ? 10 : Number(k) };
  return null;
}

function createWindow() {
  // boot background follows the theme setting (default 'dark' keeps today's look);
  // a light-themed boot must not flash dark first
  const themePref = store.getSettings().theme;
  const bootDark = themePref === 'system' ? nativeTheme.shouldUseDarkColors : themePref !== 'light';
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 980,
    minHeight: 620,
    backgroundColor: bootDark ? '#14171c' : '#f4f3f0',
    title: 'Pigeonhole',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      spellcheck: true,
      // E2E harness flag: this sandbox's kernel kills sandboxed renderers that
      // enable the webview plugin over http. Not used by the packaged app.
      ...(process.env.PH_E2E ? { sandbox: false } : {}),
      // boot-phase tracing: forward the flag so the preload adds its own
      // marks to the [boot] timeline (sandboxed preloads cannot read
      // process.env, only process.argv). Production never sets PH_BOOT_TRACE.
      ...(process.env.PH_BOOT_TRACE ? { additionalArguments: ['--ph-boot-trace'] } : {})
    }
  });

  // The chrome itself never opens child windows.
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('context-menu', (e, params) => {
    // native edit menu for our own chrome inputs
    if (params.isEditable) buildGuestMenu(mainWindow, mainWindow.webContents, { ...params, linkURL: '', srcURL: '', mediaType: 'none' });
  });

  // Defense in depth: sanitize every webview before it attaches.
  mainWindow.webContents.on('will-attach-webview', (e, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.webSecurity = true;
    // E2E harness flag only: this sandbox's kernel kills sandboxed guest
    // renderers. The packaged app keeps guests fully sandboxed.
    if (process.env.PH_E2E) webPreferences.sandbox = false;
    if (!/^persist:ws-[a-zA-Z0-9-]{1,40}$/.test(params.partition || '')) {
      params.partition = 'persist:ws-_unknown';
    }
  });

  if (!IS_DEV) mainWindow.removeMenu();

  // E2E/dev hook: this sandbox blocks file:// loads, so tests can serve app/
  // over http and point the chrome at it. The packaged app always uses loadFile.
  if (process.env.PH_APP_URL) mainWindow.loadURL(process.env.PH_APP_URL);
  else mainWindow.loadFile(path.join(__dirname, '..', 'app', 'index.html'));

  // replay ph-events that fired before the chrome existed (see emitPhEvent);
  // the preload listener is installed before page scripts run, so a replay
  // after did-finish-load is always received
  mainWindow.webContents.on('did-finish-load', flushPhEventBacklog);
  mainWindow.webContents.on('did-finish-load', () => { trust.learnFrom(mainWindow.webContents).catch(() => { }); });
  mainWindow.webContents.on('did-finish-load', () => bootMark('did-finish-load'));
  // dom-ready splits the page's HTML+CSS+sync-script eval from the full load
  // event; together with the preload marks it completes the spawn-vs-parse
  // split boot-perf.mjs reports
  mainWindow.webContents.on('dom-ready', () => bootMark('dom-ready'));

  mainWindow.on('ready-to-show', () => { bootMark('ready-to-show'); mainWindow.show(); });
  mainWindow.on('closed', () => { mainWindow = null; });
  // optional app-lock policy: locking when the window is minimized
  mainWindow.on('minimize', () => { if (applock.isLocked().lockOnMinimize) applock.lock(); });

  // ---- dev screenshot harness: electron . --shot=out.png --wait=3000 [--scene=wizard] ----
  const shotArg = process.argv.find(a => a.startsWith('--shot='));
  if (shotArg) {
    const out = shotArg.slice(7);
    const wait = Number((process.argv.find(a => a.startsWith('--wait=')) || '--wait=3000').slice(7)) || 3000;
    const scene = (process.argv.find(a => a.startsWith('--scene=')) || '').slice(8) || null;
    const capture = async () => {
      try {
        await new Promise(r => setTimeout(r, wait));
        const img = await mainWindow.webContents.capturePage();
        fs.writeFileSync(out, img.toPNG());
        console.log('[shot] saved ' + out);
      } catch (e) { console.error('[shot] failed', e); }
      store.flushNow();
      app.exit(0);
    };
    const t0 = Date.now();
    const iv = setInterval(() => {
      if (global.__phReady) {
        clearInterval(iv);
        if (scene && mainWindow) mainWindow.webContents.send('ph-event', { type: 'scene', payload: { name: scene } });
        setTimeout(capture, 700);
      } else if (Date.now() - t0 > 25000) { clearInterval(iv); capture(); }
    }, 200);
  }
}

// ---- app lifecycle ----
// boot-phase timeline for scripts/boot-perf.mjs - completely silent unless
// PH_BOOT_TRACE is set (production ships no trace output); the first call
// sets the clock origin, so every mark reads as +ms since app-boot entry.
// Written synchronously to fd 2 on purpose: console.log to a redirected fd
// is block-buffered, and a SIGKILL from the probe would discard the whole
// buffer - the trace must survive even a hard kill.
let bootT0 = null;
// `at` lets a sender attach its own timestamp (the renderer sends Date.now()
// with its marks) so an ipc round-trip or a busy main loop cannot skew the
// timeline; without it the mark is stamped on arrival, as before.
function bootMark(what, at) {
  if (!process.env.PH_BOOT_TRACE) return;
  if (bootT0 === null) bootT0 = Date.now();
  const t = (typeof at === 'number') ? at : Date.now();
  try { fs.writeSync(2, `[boot] ${what} +${t - bootT0}ms\n`); } catch { }
}
// renderer-side marks (preload.js sends them over IPC only when the trace
// flag was forwarded through webPreferences.additionalArguments - sandboxed
// preloads can read process.argv but not the environment). If the renderer
// somehow marks before the main process did (no origin yet), fall back to
// stamping on arrival rather than writing a negative offset.
ipcMain.on('ph-boot-mark', (_e, what, at) => {
  if (bootT0 === null) bootMark('renderer:' + what);
  else bootMark('renderer:' + what, at);
});

app.whenReady().then(async () => {
  bootMark('when-ready-enter');
  store.load();
  bootMark('store-loaded');
  registerProxyAuthHandler();   // answers proxy auth from the encrypted store
  bootMark('proxy-auth-ready');
  extensions.init();            // content-script injection + adshield tracking
  bootMark('extensions-ready');
  cjk.init();                   // CJK font kit: bundled fonts into every guest
  bootMark('extensions-cjk-ready');

  if (process.argv.includes('--demo')) seedDemo();

  if (process.argv.includes('--serve-dev')) serveDevPages();

  registerProtocol(store);
  bootMark('protocol-ready');
  registerIpc(() => mainWindow, sessionForPartition, store, updater);
  bootMark('ipc-registered');
  initDownloads(() => mainWindow);
  bootMark('downloads-ready');
  // mail backup capture + the boot-time legacy scan of the Downloads folder
  backups.init((type, payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('ph-event', { type, payload });
  }, store);
  bootMark('backups-ready');
  if (!IS_DEV || process.env.PH_MENU !== '0') buildAppMenu(() => mainWindow);
  bootMark('menu-ready');
  bootMark('ipc-ready');

  // make sure every existing workspace session gets download handling,
  // extension wiring and its own proxy route
  for (const w of store.state.workspaces) sessionForPartition('persist:' + w.id);
  bootMark('sessions-created');

  // beta.8: LAN sync (sealed bundles over the local network / Tailscale),
  // the app lock, and per-workspace traffic meters
  const sendEvent = (type, payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('ph-event', { type, payload });
  };
  sync.init(store, sendEvent, sessionForPartition);
  lansync.init(store, sendEvent, sessionForPartition);
  bootMark('lansync-ready');
  applock.init(store, sendEvent);
  permissions.init(store, sendEvent);
  applock.startIdleWatch();
  bootMark('chrome-support-ready');

  // FIRST PAINT FIRST (beta.9): the window used to wait for the whole
  // network bring-up below - per-workspace proxy application, the interface
  // watcher, the socket-pool warm-up and the traffic meters. None of it is
  // needed to show the chrome: the shell never routes through a workspace
  // exit, and guests only navigate once the user interacts (well after the
  // proxy pass below completes). The window now paints while the network
  // stack comes up behind it.
  createWindow();
  bootMark('window-created');

  if (!process.env.PH_NO_TRAFFIC) traffic.attach(sessionForPartition, store);
  await applyAllProxies(sessionForPartition);
  bootMark('proxies-applied');

  // beta.8 Tailscale fix: watch the interface list. A VPN/Tailscale adapter
  // appearing (or vanishing) mid-session leaves every workspace session with
  // sockets hung through routes that no longer exist - every workspace exit
  // starts failing and the pool's fail-streaks cascade into swap thrash.
  // On ANY change, WITHOUT reloading a single page:
  //   - close every session's cached connections (new requests re-dial
  //     through the current routing table - that is the whole stale-route fix)
  //   - re-apply proxies under the no-op guard (only real config changes touch
  //     their session)
  //   - put the pool in a churn window (no swaps, streaks forgiven, re-verify
  //     once settled)
  netwatch.start();
  netwatch.onChange(async (diff) => {
    const added = (diff.added || []).map(x => x.split('|')[0]);
    const removed = (diff.removed || []).map(x => x.split('|')[0]);
    console.log('[netwatch] interfaces changed:', { added, removed });
    try { await applyAllProxies(sessionForPartition); } catch (e) { console.error('[netwatch] proxy re-apply failed:', e.message); }
    try {
      for (const w of store.state.workspaces) {
        const ses = sessionForPartition('persist:' + w.id);
        try { await ses.closeAllConnections?.(); } catch { }
      }
    } catch { }
    try { pool.onNetworkChurn(); } catch { }
    sendEvent('net-changed', { added, removed });
  });

  // ---- sleep/wake recovery (beta.9, tuned in beta.5) ----
  // After the machine sleeps, the socket pool every workspace session built
  // up is dead weight: connections through the old routes hang or fail. The
  // recovery is surgical and NEVER reloads a page:
  //   1. re-apply workspace proxies with the no-op guard (only a config that
  //      really changed touches its session)
  //   2. close every session's cached connections - new requests re-dial
  //      through the CURRENT routing table (this is what actually fixes the
  //      stale-route problem; setProxy alone is not needed for it)
  //   3. churn window: probe-based swaps paused, fail streaks forgiven
  //   4. one sweep re-verifies assigned exits; dead ones rotate with
  //      reload:false and tabs parked on error pages retry themselves
  // 'unlock-screen' alone is NOT a wake: locking the screen (a coffee break)
  // does not touch the network, and treating every unlock as one ran the full
  // recovery (and a force re-apply) on every Win+L. Only a suspend that has
  // not been recovered from upgrades an unlock to a wake, and a recovery
  // already run inside the last 30s is a no-op (resume + unlock double-fire).
  let sleptSinceRecover = false;
  let lastRecoverAt = 0;
  const wakeRecover = async (why) => {
    const t = Date.now();
    if (t - lastRecoverAt < 30 * 1000) return;
    lastRecoverAt = t;
    sleptSinceRecover = false;
    console.log('[wake] network recovery after', why);
    try { await applyAllProxies(sessionForPartition); } catch (e) { console.error('[wake] proxy re-apply failed:', e.message); }
    try {
      for (const w of store.state.workspaces) {
        const ses = sessionForPartition('persist:' + w.id);
        try { await ses.closeAllConnections?.(); } catch { }
      }
    } catch { }
    try { pool.onNetworkChurn(); } catch { }
    try { pool.sweepNow(); } catch { }
    sendEvent('woke-up', { why });
  };
  try {
    const { powerMonitor } = require('electron');
    powerMonitor.on('suspend', () => { sleptSinceRecover = true; });
    powerMonitor.on('resume', () => wakeRecover('resume'));
    // a machine that slept while locked: resume fired while the screen was
    // still locked - recover on unlock too, but ONLY after a real suspend
    powerMonitor.on('unlock-screen', () => { if (sleptSinceRecover) wakeRecover('unlock-screen'); });
  } catch (e) { console.error('[wake] powerMonitor unavailable:', e.message); }

  bootMark('network-watchers-ready');

  // free proxy pool: load the cached verified exits and warm/refresh as needed
  pool.init();
  try { require('./tailscale').init(store, (type, payload) => emitPhEvent(type, payload)); } catch { }
  // one-time upgrade: existing never-configured workspaces get pool exits
  pool.migrate().catch(() => { });
  bootMark('pool-ready');

  // self-update: re-arm a pending download (the chrome needs a moment to
  // attach its listeners), then check GitHub in the background
  setTimeout(() => updater.reconcilePending(), 2500);
  setTimeout(() => updater.autoCheck(), Number(process.env.PH_UPDATE_DELAY) || 6000);
  bootMark('boot-complete');
});

app.on('window-all-closed', () => {
  store.flushNow();
  app.quit();
});

app.on('before-quit', () => {
  store.flushNow();
  updater.applyPendingOnQuit();   // downloaded update applies itself on quit
});

// External links never open inside the browser chrome (guests keep their own
// open-in-workspace-tab handler from the listener above).
app.on('web-contents-created', (_e, wc) => {
  if (isGuestOf(wc)) return;
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
});

// ---- dev-only static server for the local form playgrounds ----
function serveDevPages() {
  const http = require('http');
  const dir = path.join(__dirname, '..', 'dev');
  const srv = http.createServer((req, res) => {
    try {
      const rel = (req.url || '/').split('?')[0].replace(/^\//, '') || 'provider-mock.html';
      const file = path.join(dir, path.normalize(rel));
      if (!file.startsWith(dir)) { res.statusCode = 403; return res.end(); }
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(fs.readFileSync(file));
    } catch { res.statusCode = 404; res.end('not found'); }
  });
  srv.listen(8123, '127.0.0.1', () => console.log('[dev] form playgrounds on http://127.0.0.1:8123'));
}

// ---- dev-only demo seeding ----
function seedDemo() {
  const s = store.state;
  s.workspaces = []; s.tabs = {}; s.history = {}; s.nextWsNum = 1; s.ui.activeWsId = null;
  const mk = (email, name, links) => {
    const ws = store.createWorkspace({});
    store.setIdentity(ws.id, { email, password: 'demo-password-123', displayName: name, provider: 'Proton Mail' });
    store.saveTabs(ws.id, links.map((l, i) => ({
      id: 't' + ws.num + i,
      url: l.url === 'pigeonhole://newtab' ? `pigeonhole://newtab?ws=${ws.id}` : l.url,
      title: l.title, active: i === 0, favicon: null
    })));
    return ws;
  };
  const w1 = mk('marcus.hayden001@proton.me', 'Marcus Hayden', [
    { url: 'https://example.com/', title: 'Example Domain' },
    { url: 'pigeonhole://newtab', title: 'New Tab' }
  ]);
  mk('marcus.hayden002@proton.me', 'Marcus Hayden', [
    { url: 'https://example.com/', title: 'Example Domain' }
  ]);
  mk('ottersprout4410@tuta.com', 'Otter Sprout', [
    { url: 'pigeonhole://newtab', title: 'New Tab' }
  ]);
  mk('quietfawn2207@mailfence.com', 'Quiet Fawn', []);
  s.ui.activeWsId = w1.id;
  store.flushNow();
  console.log('[demo] seeded 4 demo workspaces');
}
