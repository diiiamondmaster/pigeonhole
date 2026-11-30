// Pigeonhole - main process.
// One window. Every workspace is an isolated Chromium session (its own partition:
// cookies, cache, storage). This process owns the store, IPC, menus, downloads,
// the internal pigeonhole:// protocol and the screenshot harness used in dev.
const { app, BrowserWindow, protocol, session, shell } = require('electron');
const path = require('path');
const fs = require('fs');

// The internal protocol must be registered before app ready.
protocol.registerSchemesAsPrivileged([
  { scheme: 'pigeonhole', privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false } }
]);

const { store } = require('./store');
const { registerIpc } = require('./ipc');
const { buildAppMenu, buildGuestMenu } = require('./menus');
const { attachDownloadHandlers, initDownloads } = require('./downloads');
const backups = require('./backups');
const { registerProtocol, attachProtocolToSession } = require('./protocol');
const { createUpdater } = require('./updater');
const extensions = require('./extensions');
const { registerProxyAuthHandler, applyAllProxies } = require('./proxy');
const pool = require('./proxypool');
const sync = require('./sync');
const lansync = require('./lansync');
const netwatch = require('./netwatch');
const applock = require('./applock');
const traffic = require('./traffic');
const IS_DEV = !!process.env.PH_DEV || !!process.argv.includes('--dev');
// test hatch (E2E only): software rendering without the GPU process - two
// concurrent app instances (the LAN sync suite) exhaust the sandbox's GPU
// path otherwise. Never set in production.
if (process.env.PH_NO_GPU) {
  try { app.disableHardwareAcceleration(); } catch { }
}
let mainWindow = null;

// self-updater: talks to GitHub Releases in the background, reports to the
// renderer as ph-events (update-available / progress / ready / error).
// getChannel: the renderer owns the "beta updates" toggle; the store owns
// the persisted value; the updater asks here at every check.
const updater = createUpdater((type, payload) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('ph-event', { type, payload });
}, {
  beforeExit: () => store.flushNow(),
  getChannel: () => (store.getSettings().betaUpdates ? 'beta' : 'stable')
});

// extension engine -> renderer events (blocked-ad counter updates)
extensions.setEmitter((type, payload) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('ph-event', { type, payload });
});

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

function sessionForPartition(partition) {
  const ses = session.fromPartition(partition);
  attachProtocolToSession(ses);
  attachDownloadHandlers(ses);
  extensions.applyToSession(ses);   // built-in extension wiring (spell check, tracker shield)
  return ses;
}

app.on('web-contents-created', (_ev, wc) => {
  if (!isGuestOf(wc)) return;

  // partitions created implicitly by <webview> tags need the internal
  // protocol + download handling + extension wiring attached as well
  try {
    const ses = wc.session;
    if (ses.partition && ses.partition.startsWith('persist:ws-')) {
      attachProtocolToSession(ses);
      attachDownloadHandlers(ses);
      extensions.applyToSession(ses);
    }
  } catch { }

  // window.open / target=_blank  ->  a new tab in the same workspace
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url || '') && mainWindow && !mainWindow.isDestroyed()) {
      const partition = wc.session ? (wc.session.partition || '') : '';
      const wsId = partition.startsWith('persist:ws-') ? partition.slice('persist:'.length) : null;
      mainWindow.webContents.send('ph-event', { type: 'open-tab', payload: { wsId, url } });
    }
    return { action: 'deny' };
  });

  // keyboard shortcuts while focus is inside a page
  wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    const act = mapShortcut(input);
    if (act && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('ph-event', { type: 'shortcut', payload: act });
      e.preventDefault();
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
  if (c && !a && k === 't') return { action: 'new-tab' };
  if (c && !a && k === 'w') return { action: 'close-tab' };
  if (c && !a && k === 'l') return { action: 'focus-address' };
  if (c && !a && k === 'r') return { action: 'reload' };
  if (!c && !a && k === 'f11') return { action: 'fullscreen' };
  if (!c && !a && k === 'f5') return { action: 'reload' };
  if (c && !a && k === 'f') return { action: 'find' };
  if (c && a && k === 'i') return { action: 'devtools-guest' };
  if (c && s && k === 'i') return { action: 'devtools' };
  if (c && !a && k === 'tab') return { action: s ? 'prev-tab' : 'next-tab' };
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
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 980,
    minHeight: 620,
    backgroundColor: '#14171c',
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
      ...(process.env.PH_E2E ? { sandbox: false } : {})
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

  mainWindow.on('ready-to-show', () => mainWindow.show());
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
app.whenReady().then(async () => {
  store.load();
  registerProxyAuthHandler();   // answers proxy auth from the encrypted store
  extensions.init();            // content-script injection + adshield tracking

  if (process.argv.includes('--demo')) seedDemo();

  if (process.argv.includes('--serve-dev')) serveDevPages();

  registerProtocol(store);
  registerIpc(() => mainWindow, sessionForPartition, store, updater);
  initDownloads(() => mainWindow);
  // mail backup capture + the boot-time legacy scan of the Downloads folder
  backups.init((type, payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('ph-event', { type, payload });
  }, store);
  if (!IS_DEV || process.env.PH_MENU !== '0') buildAppMenu(() => mainWindow);

  // make sure every existing workspace session gets download handling,
  // extension wiring and its own proxy route
  for (const w of store.state.workspaces) sessionForPartition('persist:' + w.id);
  await applyAllProxies(sessionForPartition);

  // beta.8: LAN sync (sealed bundles over the local network / Tailscale),
  // the app lock, and per-workspace traffic meters
  const sendEvent = (type, payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('ph-event', { type, payload });
  };
  sync.init(store, sendEvent, sessionForPartition);
  lansync.init(store, sendEvent, sessionForPartition);
  applock.init(store, sendEvent);
  applock.startIdleWatch();
  if (!process.env.PH_NO_TRAFFIC) traffic.attach(sessionForPartition, store);

  // beta.8 Tailscale fix: watch the interface list. A VPN/Tailscale adapter
  // appearing (or vanishing) mid-session makes Chromium sessions keep
  // trying stale proxy routes - every workspace exit starts failing and
  // the pool's fail-streaks cascade into swap thrash. On ANY change:
  // re-apply every workspace proxy (resets the per-session resolution) and
  // put the pool in a churn window (no swaps, streaks forgiven, re-verify
  // once settled).
  netwatch.start();
  netwatch.onChange(async (diff) => {
    const added = (diff.added || []).map(x => x.split('|')[0]);
    const removed = (diff.removed || []).map(x => x.split('|')[0]);
    console.log('[netwatch] interfaces changed:', { added, removed });
    // re-apply is a NO-OP for sessions whose rules did not change (see
    // proxy.js): stale routes still get reset after a VPN flap because the
    // interface change is exactly when Chromium's resolution goes stale,
    // but unchanged configs never reload a live page again.
    try { await applyAllProxies(sessionForPartition, { force: true }); } catch (e) { console.error('[netwatch] proxy re-apply failed:', e.message); }
    try { pool.onNetworkChurn(); } catch { }
    sendEvent('net-changed', { added, removed });
  });

  // ---- sleep/wake recovery (beta.9) ----
  // After the machine sleeps (lid closed) and wakes, Chromium sessions keep
  // proxy connections that died while the machine was asleep: every
  // workspace "thinks" it should work but nothing loads. On resume:
  //   1. force-reset every session's proxy route (the old sockets are gone)
  //   2. churn window: probe-based swaps paused, fail streaks forgiven
  //   3. re-verify assigned exits; dead ones rotate with reload:false
  //   4. pages that failed while asleep are reloaded by the sweep's
  //      rotation - pages that still work are never touched
  const wakeRecover = async (why) => {
    console.log('[wake] network recovery after', why);
    try { await applyAllProxies(sessionForPartition, { force: true }); } catch (e) { console.error('[wake] proxy reset failed:', e.message); }
    try { pool.onNetworkChurn(); } catch { }
    try { pool.sweepNow(); } catch { }
    sendEvent('woke-up', { why });
  };
  try {
    const { powerMonitor } = require('electron');
    powerMonitor.on('resume', () => wakeRecover('resume'));
    powerMonitor.on('unlock-screen', () => wakeRecover('unlock-screen'));
    // a long lock often follows a lid-close: treat unlock as a wake too
  } catch (e) { console.error('[wake] powerMonitor unavailable:', e.message); }

  // free proxy pool: load the cached verified exits and warm/refresh as needed
  pool.init();
  // one-time upgrade: existing never-configured workspaces get pool exits
  pool.migrate().catch(() => { });

  createWindow();

  // self-update: re-arm a pending download (the chrome needs a moment to
  // attach its listeners), then check GitHub in the background
  setTimeout(() => updater.reconcilePending(), 2500);
  setTimeout(() => updater.autoCheck(), Number(process.env.PH_UPDATE_DELAY) || 6000);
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
