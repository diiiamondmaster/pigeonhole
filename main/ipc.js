// Pigeonhole - IPC surface. Every renderer->main call lands here.
// Inputs are validated (workspace ids must match a strict pattern, URLs must be
// http(s), strings are length-capped) and secrets never travel to the renderer
// except through the explicit vault-secret channels.
const { ipcMain, dialog, shell, app, session, net, nativeTheme } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { cancelDownload } = require('./downloads');
const extensions = require('./extensions');
const cjk = require('./cjk');
const { applyWorkspaceProxy } = require('./proxy');
const pool = require('./proxypool');
const backups = require('./backups');
const lansync = require('./lansync');
const applock = require('./applock');
const traffic = require('./traffic');

const WS_ID = /^[a-zA-Z0-9-]{1,40}$/;

// ---- theme (1.3.0): one resolver for every main-process consumer ----
// The chrome renderer resolves 'system' itself via matchMedia; the main
// process needs the same answer for the window background (no white/dark
// flash on boot or on an OS theme flip while running).
const THEME_BG = { dark: '#14171c', light: '#f4f3f0' };
function resolveTheme(pref) {
  if (pref === 'system') return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  return pref === 'light' ? 'light' : 'dark';
}
function applyWindowTheme(win, pref) {
  if (!win || win.isDestroyed()) return;
  try { win.setBackgroundColor(THEME_BG[resolveTheme(pref)]); } catch { /* older Electron or closing */ }
}

function bad(reason) { const e = new Error(reason); e.invalidInput = true; return e; }
const str = (v, max = 400) => (typeof v === 'string' ? v.slice(0, max) : '');
const isHttpUrl = (u) => /^https?:\/\//i.test(u || '');

function registerIpc(getWindow, sessionForPartition, store, updater) {

  const send = (type, payload) => {
    const w = getWindow();
    if (w && !w.isDestroyed()) w.webContents.send('ph-event', { type, payload });
  };

  // the pool writes workspace proxies + fires the same events as the manual
  // path, so assignment is indistinguishable downstream
  pool.bind(send, store, sessionForPartition);

  // page-load probe on a workspace session: the only path that can answer
  // proxy 407 challenges (the app 'login' handler supplies the credentials)
  async function exitIpViaHiddenWindow(target, ses) {
    const { BrowserWindow } = require('electron');
    const win = new BrowserWindow({
      show: false, width: 240, height: 160,
      webPreferences: { session: ses, nodeIntegration: false, contextIsolation: true }
    });
    try {
      await win.loadURL(target, { userAgent: 'pigeonhole-exit-ip-test' });
      return await win.webContents.executeJavaScript('document.body ? document.body.innerText : ""');
    } finally { try { win.destroy(); } catch { } }
  }

  // ---------- state ----------
  ipcMain.handle('ph:state', () => store.snapshot());

  // ---------- workspaces ----------
  // pool assignments are serialized so concurrent workspace creations pick
  // distinct exits (the pick reads what the previous assign already wrote)
  let autoAssignQueue = Promise.resolve();
  const queueAutoAssign = (wsId) => {
    autoAssignQueue = autoAssignQueue.then(() => pool.assign(wsId).catch(() => { }));
  };
  ipcMain.handle('ph:ws-create', (_e, opts = {}) => {
    const ws = store.createWorkspace({ name: str(opts?.name, 80), hue: Number.isFinite(opts?.hue) ? opts.hue : null });
    sessionForPartition('persist:' + ws.id);
    traffic.hook(ws.id);
    // free pool: new workspaces get an automatic exit unless opted out
    if (store.state.settings.poolAutoNewWorkspaces) {
      queueAutoAssign(ws.id);
    }
    send('state-changed', { reason: 'ws-create', wsId: ws.id });
    return { id: ws.id, num: ws.num, name: ws.name, hue: ws.hue };
  });

  ipcMain.handle('ph:ws-duplicate', (_e, wsId) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    const src = store.getWorkspace(wsId);
    if (!src) throw bad('no such workspace');
    const ws = store.createWorkspace({ hue: src.hue });
    // beta.7 "same setup, new person": the tab set, the network route and
    // the group carry over; the identity and browsing data stay fresh (the
    // renderer opens the wizard pre-armed on the same provider)
    ws.quickLinks = Array.isArray(src.quickLinks) ? [...src.quickLinks] : [];
    ws.group = src.group || null;
    if (src.name && !/^Workspace \d+$/.test(src.name)) ws.name = `${src.name} (copy)`;
    if (src.proxy && src.proxy.enabled && src.proxy.mode === 'custom') {
      // own-proxy routes are copied verbatim (the password box is
      // machine-local, and this clone lives on the same machine)
      ws.proxy = { ...src.proxy };
    }
    store.save();
    // the source workspace's tabs ride along; store.saveTabs stamps fresh ids
    // on entries without one - a duplicated workspace with several tabs used
    // to end up with every tab sharing the SAME id (String(undefined)), which
    // made them fight over one webview
    const srcTabs = store.getTabs(src.id);
    if (Array.isArray(srcTabs) && srcTabs.length) {
      store.saveTabs(ws.id, srcTabs.map(t => ({ ...t, id: null, active: false })));
    }
    sessionForPartition('persist:' + ws.id);
    traffic.hook(ws.id);
    if (store.state.settings.poolAutoNewWorkspaces && !(ws.proxy && ws.proxy.enabled)) {
      queueAutoAssign(ws.id);
    }
    send('state-changed', { reason: 'ws-create', wsId: ws.id, duplicatedFrom: wsId });
    return { id: ws.id, num: ws.num, name: ws.name, hue: ws.hue };
  });

  // sidebar groups (beta.7): a label per workspace; null = ungrouped
  ipcMain.handle('ph:ws-set-group', (_e, wsId, group) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    store.setGroup(wsId, group);
    send('state-changed', { reason: 'ws-group', wsId });
    return true;
  });

  ipcMain.handle('ph:ws-remove', async (_e, wsId) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    const ws = store.getWorkspace(wsId);
    if (!ws) return false;
    store.deleteWorkspace(wsId);
    backups.removeFor(wsId);   // captured backup files die with their workspace
    traffic.forget(wsId);      // meter bookkeeping dies with it too
    send('state-changed', { reason: 'ws-removed', wsId });
    // wipe the partition data on disk (best effort)
    try {
      const ses = session.fromPartition('persist:' + wsId);
      await ses.clearStorageData({ storages: ['cookies', 'filesystem', 'indexdb', 'localstorage', 'shadercache', 'serviceworkers', 'cachestorage'] });
      await ses.clearCache();
      await ses.closeAllConnections?.();
    } catch { /* ignore */ }
    try {
      const dir = path.join(app.getPath('userData'), 'Partitions', wsId);
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2 });
    } catch { /* locked files on Windows - cache clear above is the fallback */ }
    return true;
  });

  ipcMain.handle('ph:ws-rename', (_e, wsId, name) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    const ws = store.getWorkspace(wsId);
    if (!ws) throw bad('no such workspace');
    ws.name = str(name, 80) || ws.name;
    store.save();
    return ws.name;
  });

  // reorder: a full permutation of workspace ids; numbers recompute to 1..N
  ipcMain.handle('ph:ws-reorder', (_e, ids) => {
    if (!Array.isArray(ids) || ids.length > 200 || !ids.every(i => WS_ID.test(String(i || '')))) throw bad('bad id list');
    const ok = store.reorderWorkspaces(ids.map(String));
    if (!ok) throw bad('bad order');   // not a permutation of the current set
    send('state-changed', { reason: 'ws-reorder' });
    return true;
  });

  ipcMain.handle('ph:ws-set-hue', (_e, wsId, hue) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    const ws = store.getWorkspace(wsId);
    if (!ws) throw bad('no such workspace');
    if (Number.isFinite(hue)) { ws.hue = Math.max(0, Math.min(359, Math.round(hue))); store.save(); }
    return ws.hue;
  });

  ipcMain.handle('ph:ws-clear-data', async (_e, wsId) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    try {
      const ses = session.fromPartition('persist:' + wsId);
      await ses.clearStorageData({});
      await ses.clearCache();
      return true;
    } catch { return false; }
  });

  // ---------- mail backups ----------
  ipcMain.handle('ph:ws-open-backup', (_e, wsId, name) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    const ok = backups.openInFolder(wsId, str(name, 200));
    if (!ok) throw bad('no such backup file');
    return true;
  });
  ipcMain.handle('ph:backups-rescan', () => backups.scanLegacy({ quiet: false }));

  // ---------- per-workspace proxy ----------
  ipcMain.handle('ph:ws-set-proxy', async (_e, wsId, cfg) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    if (!store.getWorkspace(wsId)) throw bad('no such workspace');
    if (cfg && typeof cfg !== 'object') throw bad('bad proxy config');
    if (cfg && cfg.enabled) {
      if (typeof cfg.host !== 'string' || !cfg.host.trim()) throw bad('proxy host required');
      if (!Number.isFinite(Number(cfg.port)) || Number(cfg.port) < 1 || Number(cfg.port) > 65535) throw bad('proxy port out of range');
    }
    const saved = store.setProxy(wsId, cfg);
    // route the live session right away (workspaces without a session yet
    // pick the setting up when their webview first attaches)
    try { await applyWorkspaceProxy(wsId, session.fromPartition('persist:' + wsId)); } catch { }
    send('state-changed', { reason: 'ws-proxy', wsId });
    send('proxy-applied', { wsId, proxy: saved });
    return saved;
  });

  // ---------- guest helper scripts (isolated world) ----------
  // The chrome renderer's autofill/detection scripts used to run through
  // <webview>.executeJavaScript - the PAGE's main world, where every
  // window.__ph* marker was visible to the site's own scripts (risk engines
  // enumerate globals). They run in Pigeonhole's isolated world now: same
  // DOM, separate JS globals.
  ipcMain.handle('ph:guest-exec', async (_e, wcId, code) => {
    if (!Number.isInteger(wcId) || typeof code !== 'string' || code.length > 512 * 1024) throw bad('bad guest exec');
    const { webContents } = require('electron');
    const wc = webContents.fromId(wcId);
    if (!wc || wc.isDestroyed() || wc.getType() !== 'webview') throw bad('no such guest');
    const result = await wc.executeJavaScriptInIsolatedWorld(require('./trust').PH_WORLD, [{ code }], false);
    // fills queued by the script are typed for real before we answer, so the
    // caller's "filled" report describes what the page actually received
    try { await require('./humaninput').drain(wc); } catch { }
    return result;
  });

  // ---------- per-workspace user agent ----------
  // Saves the override (empty string = back to the default identity) and
  // stamps it onto the live session right away - workspaces without a session
  // yet pick the setting up when their webview first attaches. The renderer
  // reloads the open tab on 'ua-applied' so the new identity is sent from the
  // very next navigation.
  ipcMain.handle('ph:ws-set-useragent', (_e, wsId, ua) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    if (!store.getWorkspace(wsId)) throw bad('no such workspace');
    if (ua !== null && ua !== undefined && typeof ua !== 'string') throw bad('user agent must be a string');
    const saved = store.setUserAgent(wsId, ua || '');
    try {
      session.fromPartition('persist:' + wsId).setUserAgent(saved || app.userAgentFallback);
    } catch { }
    try { require('./trust').refreshWorkspace(wsId); } catch { }
    send('state-changed', { reason: 'ws-useragent', wsId });
    send('ua-applied', { wsId, userAgent: saved || app.userAgentFallback });
    return saved;
  });

  // Exit-IP test: fetches an IP echo service THROUGH the workspace's own
  // session, so the answer proves which exit the traffic really takes.
  // Default service is api.ipify.org; the sandbox tests pass a local URL.
  ipcMain.handle('ph:ws-test-proxy', async (_e, wsId, url) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    const ws = store.getWorkspace(wsId);
    if (!ws) throw bad('no such workspace');
    const target = isHttpUrl(url) ? String(url).slice(0, 500) : 'https://api.ipify.org/?format=json';
    const ses = session.fromPartition('persist:' + wsId);
    const via = (ws.proxy && ws.proxy.enabled)
      ? `${ws.proxy.scheme}://${ws.proxy.host}:${ws.proxy.port}`
      : 'direct';
    const t0 = Date.now();
    try {
      const res = await new Promise((resolve, reject) => {
        let settled = false;
        const req = net.request({ url: target, session: ses });
        req.setHeader('User-Agent', 'pigeonhole-exit-ip-test');
        const to = setTimeout(() => {
          if (settled) return; settled = true;
          try { req.destroy(); } catch { }
          reject(new Error('timed out after 12s'));
        }, 12000);
        const chunks = [];
        req.on('response', (r) => {
          // an unlistened response-stream error becomes a main-process dialog
          // (the exit-IP test rides a workspace proxy: dead tunnels happen)
          r.on('error', (e) => { if (!settled) { settled = true; clearTimeout(to); reject(e); } });
          r.on('data', (c) => chunks.push(c));
          r.on('end', () => {
            if (settled) return; settled = true; clearTimeout(to);
            resolve({ status: r.statusCode, body: Buffer.concat(chunks) });
          });
          r.on('aborted', () => { if (!settled) { settled = true; clearTimeout(to); reject(new Error('connection interrupted')); } });
        });
        req.on('error', (e) => { if (!settled) { settled = true; clearTimeout(to); reject(e); } });
        req.end();
      });
      if (res.status !== 200) {
        // 407: a credentialed HTTP exit challenges net.request, which cannot
        // answer proxy auth (no login event). Retry the probe as a real page
        // load in a hidden window on the workspace session - there the app
        // 'login' handler answers from the encrypted store.
        if (res.status === 407) {
          try {
            const text = await exitIpViaHiddenWindow(target, ses);
            let ip = null;
            try { ip = JSON.parse(text).ip || null; } catch { }
            if (!ip) { const m = /\b((?:\d{1,3}\.){3}\d{1,3})\b/.exec(text || ''); if (m) ip = m[1]; }
            if (ip) return { ok: true, ip, ms: Date.now() - t0, via: via + ' (authenticated)' };
          } catch { /* fall through to the error */ }
        }
        throw new Error('the service answered HTTP ' + res.status);
      }
      const text = res.body.toString('utf8');
      let ip = null;
      try { ip = JSON.parse(text).ip || null; } catch { }
      if (!ip) { const m = /\b((?:\d{1,3}\.){3}\d{1,3})\b/.exec(text); if (m) ip = m[1]; }
      if (!ip) throw new Error('no IP found in the answer');
      return { ok: true, ip, ms: Date.now() - t0, via };
    } catch (e) {
      return { ok: false, error: String(e.message || e), via };
    }
  });

  // ---------- free proxy pool ----------
  ipcMain.handle('ph:pool-status', () => pool.status());
  ipcMain.handle('ph:pool-refresh', () => pool.refresh({ force: true }));
  ipcMain.handle('ph:pool-regions', () => pool.regions());
  ipcMain.handle('ph:pool-rotate', (_e, wsId) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    if (!store.getWorkspace(wsId)) throw bad('no such workspace');
    return pool.rotate(wsId);
  });
  ipcMain.handle('ph:pool-heal', (_e, wsId) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    return pool.heal(wsId);
  });
  // real-page feedback: the renderer reports load outcomes per workspace so
  // the supervisor scores exits on actual browsing, not just probes
  ipcMain.handle('ph:pool-note-page', (_e, wsId, ok) => {
    if (!WS_ID.test(wsId || '')) return false;
    return pool.notePage(wsId, !!ok);
  });
  ipcMain.handle('ph:pool-bulk', () => pool.bulk());
  // duplicate-exit census: which workspaces share one exit address (one
  // public IP) right now - the UI turns this into a non-intrusive warning
  ipcMain.handle('ph:pool-dupes', () => pool.exitDupes());
  ipcMain.handle('ph:pool-health', () => pool.exitHealth());
  // 1.5 Tailscale exits: Pigeonhole's private proxy-only node
  const ts = require('./tailscale');
  ipcMain.handle('ph:ts-status', () => ts.status());
  ipcMain.handle('ph:ts-login', (_e, fresh) => ts.login({ fresh: !!fresh }));
  ipcMain.handle('ph:ts-connect', () => ts.connect());
  ipcMain.handle('ph:ts-clear', async () => {
    const changed = await ts.clearExit();
    for (const id of changed) {
      try { await applyWorkspaceProxy(id, session.fromPartition('persist:' + id), { force: true }); } catch { }
      send('proxy-applied', { wsId: id, proxy: null, reload: true });
      send('state-changed', { reason: 'ws-proxy', wsId: id });
    }
    return changed.length;
  });
  ipcMain.handle('ph:ts-logout', () => ts.logout());
  ipcMain.handle('ph:ts-use', async (_e, wsId, ip, name) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    const saved = await ts.useExit(wsId, String(ip || ''), String(name || ''));
    for (const w of store.state.workspaces) {
      if (w.proxy && w.proxy.source === 'tailscale') {
        try { await applyWorkspaceProxy(w.id, session.fromPartition('persist:' + w.id), { force: true }); } catch { }
        send('proxy-applied', { wsId: w.id, proxy: store.sanitizeProxy(w.proxy), reload: w.id === wsId });
      }
    }
    send('state-changed', { reason: 'ws-proxy', wsId });
    return saved;
  });
  ipcMain.handle('ph:open-external', (_e, url) => { if (/^https:\/\/login\.tailscale\.com\//.test(String(url || '')) || /^https:\/\/login\.tailscale\.com\/admin\//.test(String(url || '')) || /^https:\/\/tailscale\.com\//.test(String(url || ''))) shell.openExternal(String(url)); return true; });

  // 1.5 exit browser / per-site finder / per-workspace filter + lock
  ipcMain.handle('ph:pool-list', () => pool.list({ limit: 120 }));
  ipcMain.handle('ph:pool-sites', () => pool.sites());
  ipcMain.handle('ph:pool-add-site', (_e, url) => pool.addSite(String(url || '').slice(0, 300)));
  ipcMain.handle('ph:pool-remove-site', (_e, id) => pool.removeSite(String(id || '').slice(0, 120)));
  ipcMain.handle('ph:pool-prefs', (_e, wsId) => { if (!WS_ID.test(wsId || '')) throw bad('bad id'); return pool.getPrefs(wsId); });
  ipcMain.handle('ph:pool-set-prefs', (_e, wsId, patch) => { if (!WS_ID.test(wsId || '')) throw bad('bad id'); return pool.setPrefs(wsId, patch && typeof patch === 'object' ? patch : {}); });
  ipcMain.handle('ph:pool-use', (_e, wsId, key) => { if (!WS_ID.test(wsId || '')) throw bad('bad id'); return pool.useExit(wsId, String(key || '').slice(0, 60)); });
  ipcMain.handle('ph:pool-find', (_e, wsId, url) => { if (!WS_ID.test(wsId || '')) throw bad('bad id'); return pool.findFor(wsId, String(url || '').slice(0, 2000)); });

  // proxy mode switch: 'direct' | 'auto' | 'custom' (custom is applied by the
  // normal ph:ws-set-proxy flow once the user fills the fields)
  ipcMain.handle('ph:ws-proxy-mode', async (_e, wsId, mode, region) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    if (!store.getWorkspace(wsId)) throw bad('no such workspace');
    if (!['direct', 'auto'].includes(mode)) {
      // custom: just clear any pool marker so the manual fields own the route
      const ws = store.getWorkspace(wsId);
      if (ws && ws.proxy && ws.proxy.enabled) {
        const saved = store.setProxy(wsId, {
          enabled: true, scheme: ws.proxy.scheme, host: ws.proxy.host, port: ws.proxy.port,
          username: ws.proxy.username, keepPassword: true, bypass: ws.proxy.bypass,
          mode: 'custom'
        });
        send('state-changed', { reason: 'ws-proxy', wsId });
        return saved;
      }
      return null;
    }
    if (mode === 'direct') {
      const saved = store.setProxy(wsId, { enabled: false });
      try { await applyWorkspaceProxy(wsId, session.fromPartition('persist:' + wsId)); } catch { }
      send('state-changed', { reason: 'ws-proxy', wsId });
      send('proxy-applied', { wsId, proxy: saved });
      return saved;
    }
    return pool.assign(wsId, { region: typeof region === 'string' ? region.slice(0, 8) : 'any' });
  });

  // ---------- built-in extensions ----------
  ipcMain.handle('ph:ext-list', () => extensions.list());

  ipcMain.handle('ph:ext-set-enabled', (_e, id, on) => {
    const ok = extensions.setEnabled(String(id || '').slice(0, 40), !!on);
    if (!ok) throw bad('unknown extension');
    return extensions.list();
  });

  // Ad Shield config: level presets + per-site overrides
  ipcMain.handle('ph:ext-set-config', (_e, cfg) => {
    if (!cfg || typeof cfg !== 'object') throw bad('bad config');
    // per-site override keys must be real origins - anything else would land
    // in the settings object as an arbitrary key. Reject loudly instead of
    // silently dropping the rule (the user would believe it saved).
    if (cfg.site && typeof cfg.site === 'object') {
      const raw = String(cfg.site.origin || '');
      let origin;
      try { origin = new URL(raw).origin; }
      catch { throw bad(`bad site origin: ${raw.slice(0, 80)}`); }
      if (!/^https?:/i.test(origin)) throw bad(`bad site origin: ${raw.slice(0, 80)}`);
      cfg.site.origin = origin;   // normalize: strips path/query, punycodes the host
    }
    const ok = extensions.setConfig(cfg);
    if (!ok) throw bad('bad adshield config');
    return extensions.getConfig();
  });

  ipcMain.handle('ph:ext-get-config', () => extensions.getConfig());

  ipcMain.handle('ph:ads-count', () => extensions.adsCounts());

  // ---------- tabs & history ----------
  ipcMain.handle('ph:tabs-save', (_e, wsId, tabs) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    if (Array.isArray(tabs)) store.saveTabs(wsId, tabs);
    return true;
  });

  ipcMain.handle('ph:history-add', (_e, wsId, entry) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    if (entry && isHttpUrl(entry.url)) {
      // titles come from web pages - keep them from smuggling markup into the NTP
      store.addHistory(wsId, { url: entry.url, title: str(entry.title, 200).replace(/[<>]/g, ''), at: entry.at });
    }
    return true;
  });

  // history manager (1.3.0): full list, per-entry delete, range clears
  ipcMain.handle('ph:history-get', (_e, wsId) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    return store.getFullHistory(wsId);
  });

  ipcMain.handle('ph:history-delete', (_e, wsId, entry) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    if (!entry || !isHttpUrl(entry.url)) throw bad('bad entry');
    return { removed: store.deleteHistoryEntry(wsId, { url: String(entry.url).slice(0, 2048), at: Number(entry.at) }) };
  });

  ipcMain.handle('ph:history-clear', (_e, wsId, range) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    if (!['hour', 'day', 'week', 'all'].includes(range)) throw bad('bad range');
    return { removed: store.clearHistoryRange(wsId, range) };
  });

  // ---------- settings ----------
  ipcMain.handle('ph:settings-set', (_e, patch) => {
    if (!patch || typeof patch !== 'object') throw bad('bad patch');
    // Only copy keys the caller actually sent. Building a full object from a
    // partial patch would overwrite every untouched setting (wiping the
    // identity base and silently disabling the wizard's autofill toggles).
    const out = {};
    if (typeof patch.searchEngine === 'string') out.searchEngine = str(patch.searchEngine, 20);
    if (typeof patch.identityMode === 'string') out.identityMode = str(patch.identityMode, 12);
    if (typeof patch.identityBase === 'string') out.identityBase = str(patch.identityBase, 40).replace(/[^a-zA-Z0-9._-]/g, '');
    if (patch.identityPadding != null) out.identityPadding = Math.max(1, Math.min(6, Number(patch.identityPadding) || 3));
    if (patch.identityStart != null) out.identityStart = Math.max(1, Math.min(9999, Number(patch.identityStart) || 1));
    if (patch.pwLength != null) out.pwLength = Math.max(10, Math.min(64, Number(patch.pwLength) || 16));
    if (patch.pwSymbols != null) out.pwSymbols = !!patch.pwSymbols;
    if (patch.autoFillOnLoad != null) out.autoFillOnLoad = !!patch.autoFillOnLoad;
    if (patch.autoDetectSuccess != null) out.autoDetectSuccess = !!patch.autoDetectSuccess;
    if (patch.betaUpdates != null) out.betaUpdates = !!patch.betaUpdates;
    if (typeof patch.downloadsDir === 'string') out.downloadsDir = str(patch.downloadsDir, 500);
    if (typeof patch.uiScale === 'string') out.uiScale = ['compact', 'normal', 'large'].includes(patch.uiScale) ? patch.uiScale : 'normal';
    if (typeof patch.tileSize === 'string') out.tileSize = ['small', 'normal', 'large'].includes(patch.tileSize) ? patch.tileSize : 'normal';
    if (typeof patch.theme === 'string') out.theme = ['system', 'dark', 'light'].includes(patch.theme) ? patch.theme : 'dark';
    if (patch.wsAnim != null) out.wsAnim = !!patch.wsAnim;
    if (typeof patch.adshieldLevel === 'string') out.adshieldLevel = ['basic', 'standard', 'strict'].includes(patch.adshieldLevel) ? patch.adshieldLevel : 'standard';
    if (patch.poolAutoNewWorkspaces != null) out.poolAutoNewWorkspaces = !!patch.poolAutoNewWorkspaces;
    for (const k of ['fpProtect', 'stripTracking', 'httpsOnlyPool']) if (patch[k] != null) out[k] = !!patch[k];
    if (typeof patch.poolBlockCountries === 'string') out.poolBlockCountries = [...new Set(patch.poolBlockCountries.toUpperCase().split(/[\s,;]+/).filter(x => /^[A-Z]{2}$/.test(x)))].join(',');
    const saved = store.setSettings(out);
    applyWindowTheme(getWindow(), saved.theme);   // keep the window bg in sync (no flash on next boot)
    send('state-changed', { reason: 'settings' });
    return saved;
  });

  // OS theme flipped while running: in 'system' mode the window bg follows.
  // The chrome re-resolves via its own matchMedia listener; nothing to send.
  nativeTheme.on('updated', () => {
    const pref = store.getSettings().theme;
    if (pref === 'system') applyWindowTheme(getWindow(), 'system');
  });

  ipcMain.handle('ph:settings-set-shared-password', (_e, pw) => {
    store.setSharedPassword(typeof pw === 'string' && pw ? pw.slice(0, 256) : null);
    return store.getSettings().hasSharedPassword;
  });

  // ---------- vault ----------
  ipcMain.handle('ph:vault-set-identity', (_e, wsId, id) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    if (!id || typeof id.email !== 'string' || !id.email.includes('@')) throw bad('email required');
    return store.setIdentity(wsId, {
      email: str(id.email, 200), password: typeof id.password === 'string' ? id.password.slice(0, 256) : '',
      displayName: str(id.displayName, 80), provider: str(id.provider, 60),
      slot: id.slot === 'linked' ? 'linked' : 'primary'
    });
  });

  ipcMain.handle('ph:vault-set-active', (_e, wsId, slot) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    const r = store.setActiveIdentity(wsId, slot === 'linked' ? 'linked' : 'primary');
    send('state-changed', { reason: 'ws-identity', wsId });
    return r;
  });
  ipcMain.handle('ph:vault-remove-linked', (_e, wsId) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    const r = store.removeLinkedIdentity(wsId);
    send('state-changed', { reason: 'ws-identity', wsId });
    return r;
  });

  // 1.5 per-workspace privacy: third-party cookies, plain-HTTP exceptions
  ipcMain.handle('ph:ws-privacy', (_e, wsId, patch) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    const ws = store.getWorkspace(wsId);
    if (!ws) throw bad('no such workspace');
    const p = patch && typeof patch === 'object' ? patch : {};
    if (p.block3pCookies != null) ws.block3pCookies = !!p.block3pCookies;
    if (!Array.isArray(ws.httpAllow)) ws.httpAllow = [];
    if (typeof p.allowHttp === 'string' && /^[a-z0-9.-]{1,253}$/i.test(p.allowHttp) && !ws.httpAllow.includes(p.allowHttp.toLowerCase())) ws.httpAllow.push(p.allowHttp.toLowerCase());
    if (typeof p.disallowHttp === 'string') ws.httpAllow = ws.httpAllow.filter(h => h !== p.disallowHttp);
    store.save();
    send('state-changed', { reason: 'ws-privacy', wsId });
    return { block3pCookies: !!ws.block3pCookies, httpAllow: [...ws.httpAllow] };
  });

  // 1.5 device profile (fingerprint protection) per workspace
  ipcMain.handle('ph:ws-fp', (_e, wsId, patch) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    const ws = store.getWorkspace(wsId);
    if (!ws) throw bad('no such workspace');
    const fpm = require('./fingerprint');
    fpm.cfgFor(ws);   // make sure a profile exists
    const p = patch && typeof patch === 'object' ? patch : {};
    if (p.on != null) ws.fp.on = !!p.on;
    const hostOk = (h) => /^[a-z0-9.-]{1,253}$/.test(h);
    if (typeof p.addOff === 'string') { const h = p.addOff.toLowerCase().replace(/^www\./, ''); if (hostOk(h) && !ws.fp.off.includes(h)) ws.fp.off.push(h); }
    if (typeof p.removeOff === 'string') ws.fp.off = ws.fp.off.filter(h => h !== p.removeOff);
    if (p.regenerate) { const keepOff = ws.fp.off, keepOn = ws.fp.on; ws.fp = { ...fpm.newProfile(), off: keepOff, on: keepOn }; }
    store.save();
    try { require('./trust').refreshWorkspace(wsId); } catch { }
    send('state-changed', { reason: 'ws-fp', wsId });
    return { on: ws.fp.on !== false, off: [...ws.fp.off], createdAt: ws.fp.createdAt };
  });

  // 1.5 mobile mode: the workspace presents itself as Android Chrome
  ipcMain.handle('ph:ws-set-mobile', (_e, wsId, on) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    const ws = store.getWorkspace(wsId);
    if (!ws) throw bad('no such workspace');
    ws.mobile = !!on;
    store.save();
    try { require('./trust').refreshWorkspace(wsId); } catch { }
    send('state-changed', { reason: 'ws-mobile', wsId });
    send('ua-applied', { wsId });
    return ws.mobile;
  });

  ipcMain.handle('ph:vault-update-identity', (_e, wsId, patch) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    return store.updateIdentity(wsId, {
      email: str(patch?.email, 200), displayName: str(patch?.displayName, 80),
      provider: str(patch?.provider, 60), password: typeof patch?.password === 'string' ? patch.password.slice(0, 256) : undefined,
      slot: patch?.slot === 'linked' ? 'linked' : (patch?.slot === 'primary' ? 'primary' : undefined)
    });
  });

  ipcMain.handle('ph:vault-accounts', (_e, wsId) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    return store.listAccounts(wsId);
  });

  ipcMain.handle('ph:vault-add-account', (_e, wsId, acct) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    if (!acct || !isHttpUrl(acct.origin) || typeof acct.email !== 'string') throw bad('bad account');
    return store.upsertAccount(wsId, {
      origin: str(acct.origin, 300), email: str(acct.email, 200),
      password: typeof acct.password === 'string' ? acct.password.slice(0, 256) : '',
      title: str(acct.title, 120)
    });
  });

  ipcMain.handle('ph:vault-remove-account', (_e, wsId, origin, email) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    return store.removeAccount(wsId, str(origin, 300), str(email, 200));
  });

  // the only channels that hand secrets to the renderer
  ipcMain.handle('ph:vault-secret', (_e, wsId, which, ref) => {
    if (!WS_ID.test(wsId || '')) throw bad('bad id');
    const ws = store.getWorkspace(wsId);
    if (!ws) throw bad('no such workspace');
    if (which === 'identity') return store.identitySecret(ws, 'active');
    if (which === 'identity-primary') return store.identitySecret(ws, 'primary');
    if (which === 'identity-linked') return store.identitySecret(ws, 'linked');
    if (which === 'shared') return store.getSharedPassword();
    if (which === 'account' && ref && isHttpUrl(ref.origin)) {
      const a = ws.accounts.find(a => a.origin === String(ref.origin).replace(/\/+$/, '') && a.email === ref.email);
      return a ? store.decryptSecret(a.password) : null;
    }
    throw bad('unknown secret');
  });

  ipcMain.handle('ph:vault-export', async (_e, wsId) => {
    const w = getWindow();
    if (!w) return { ok: false };
    if (wsId && !WS_ID.test(wsId)) throw bad('bad id');
    const targets = wsId ? store.state.workspaces.filter(w => w.id === wsId) : store.state.workspaces;
    const data = {
      exportedAt: new Date().toISOString(),
      warning: 'This file contains your passwords in plain text. Store it safely and delete it when you are done.',
      workspaces: targets.map(w => ({
        name: w.name, identity: w.identity ? {
          email: w.identity.email, password: store.decryptSecret(w.identity.password) || '',
          displayName: w.identity.displayName, provider: w.identity.provider,
          linked: w.identity.linked ? { email: w.identity.linked.email, password: store.decryptSecret(w.identity.linked.password) || '', displayName: w.identity.linked.displayName, provider: w.identity.linked.provider } : null
        } : null,
        accounts: w.accounts.map(a => ({ origin: a.origin, email: a.email, password: store.decryptSecret(a.password) || '', title: a.title }))
      }))
    };
    const { canceled, filePath } = await dialog.showSaveDialog(w, {
      title: 'Export vault (plain text)',
      defaultPath: `pigeonhole-vault-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }]
    });
    if (canceled || !filePath) return { ok: false };
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
    return { ok: true, filePath };
  });

  // vault import: the counterpart to ph:vault-export. Reads a vault-export
  // JSON (via the file dialog, or directly when the caller hands the parsed
  // object over - same trust level as the per-account channels) and merges
  // it into matching workspaces BY NAME:
  //   - identity: only fills an EMPTY identity - a live one is never
  //     overwritten silently
  //   - accounts: upserted per origin+email; entries without a password are
  //     skipped so an empty string can never clobber a stored secret
  //   - workspaces the file names but the store does not have are counted,
  //     not guessed at
  ipcMain.handle('ph:vault-import', async (_e, payload) => {
    let data = null;
    if (payload && typeof payload === 'object' && payload.data) {
      data = payload.data;
    } else {
      const w = getWindow();
      if (!w) return { ok: false };
      const { canceled, filePaths } = await dialog.showOpenDialog(w, {
        title: 'Import a vault export (JSON)',
        filters: [{ name: 'JSON', extensions: ['json'] }],
        properties: ['openFile']
      });
      if (canceled || !filePaths || !filePaths[0]) return { ok: false };
      try {
        data = JSON.parse(fs.readFileSync(filePaths[0], 'utf8'));
      } catch (e) {
        return { ok: false, error: `Could not read the file as JSON (${String(e.message || e).slice(0, 80)})` };
      }
    }
    if (!data || !Array.isArray(data.workspaces)) return { ok: false, error: 'Not a vault export - no workspace list found' };
    const report = { matched: 0, unknownWorkspaces: 0, identitiesSet: 0, identitiesSkipped: 0, accountsAdded: 0, accountsUpdated: 0, accountsSkipped: 0 };
    for (const exp of data.workspaces) {
      const name = typeof exp?.name === 'string' ? exp.name : '';
      const ws = name ? store.state.workspaces.find(x => x.name === name) : null;
      if (!ws) { report.unknownWorkspaces++; continue; }
      report.matched++;
      const id = exp?.identity;
      if (id && typeof id.email === 'string' && id.email.includes('@')) {
        if (!ws.identity) {
          store.setIdentity(ws.id, {
            email: str(id.email, 200),
            password: typeof id.password === 'string' ? id.password.slice(0, 256) : '',
            displayName: str(id.displayName, 80),
            provider: str(id.provider, 60)
          });
          report.identitiesSet++;
        } else {
          report.identitiesSkipped++;
        }
      }
      for (const a of Array.isArray(exp?.accounts) ? exp.accounts : []) {
        if (!a || !isHttpUrl(a.origin) || typeof a.email !== 'string' || !a.email.trim()
          || typeof a.password !== 'string' || !a.password) { report.accountsSkipped++; continue; }
        const o = String(a.origin).replace(/\/+$/, '');
        const existing = ws.accounts.find(x => x.origin === o && x.email === a.email);
        store.upsertAccount(ws.id, {
          origin: str(a.origin, 300), email: str(a.email, 200),
          password: a.password.slice(0, 256), title: str(a.title, 120)
        });
        if (existing) report.accountsUpdated++; else report.accountsAdded++;
      }
    }
    send('state-changed', { reason: 'vault-import' });
    return { ok: true, report };
  });

  // ---------- self-update ----------
  ipcMain.handle('ph:update-check', () => updater.check({ silent: true }));
  ipcMain.handle('ph:update-download', () => updater.download());
  ipcMain.handle('ph:update-install', (_e, mode) => updater.install(mode === 'restart' ? 'restart' : 'quit'));

  // ---------- ui / misc ----------
  ipcMain.handle('ph:app-fullscreen', () => {
    const w = getWindow();
    if (w && !w.isDestroyed()) {
      w.setFullScreen(!w.isFullScreen());
      return w.isFullScreen();
    }
    return false;
  });

  ipcMain.handle('ph:ui-set', (_e, patch) => {
    if (patch && typeof patch === 'object') {
      const out = {
        sidebarCollapsed: !!patch.sidebarCollapsed,
        activeWsId: WS_ID.test(patch.activeWsId || '') ? patch.activeWsId : store.state.ui.activeWsId
      };
      // sidebar group collapse state (beta.7): { groupName: boolean }
      if (patch.wsGroupCollapsed && typeof patch.wsGroupCollapsed === 'object') {
        const g = {};
        for (const [k, v] of Object.entries(patch.wsGroupCollapsed).slice(0, 60)) {
          if (typeof k === 'string' && k.length <= 40) g[k.slice(0, 40)] = !!v;
        }
        out.wsGroupCollapsed = g;
      }
      store.setUi(out);
    }
    return true;
  });

  ipcMain.handle('ph:app-open', (_e, kind) => {
    const base = 'https://github.com/diiiamondmaster/pigeonhole';
    if (kind === 'downloads') shell.openPath(store.state.settings.downloadsDir || app.getPath('downloads'));
    if (kind === 'userData') shell.openPath(app.getPath('userData'));
    if (kind === 'releases') shell.openExternal(base + '/releases');
    if (kind === 'repo') shell.openExternal(base);
    if (kind === 'docs') shell.openExternal(base + '#readme');
    if (kind === 'docs-providers') shell.openExternal(base + '/blob/main/docs/email-providers.md');
    if (kind === 'issues') shell.openExternal(base + '/issues');
    return true;
  });

  ipcMain.handle('ph:show-item', (_e, p) => {
    if (typeof p === 'string' && p.length < 600) shell.showItemInFolder(p);
    return true;
  });

  ipcMain.handle('ph:app-info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    electron: process.versions.electron,
    chrome: process.versions.chrome
  }));

  // the bundled CJK font kit, bytes for the chrome window's FontFaces
  // (phfont:// is for guest pages; file:// origins cannot fetch it, so the
  // chrome asks for the bytes directly - see main/cjk.js)
  ipcMain.handle('ph:fonts-kit', () => cjk.fontsPayload());

  ipcMain.handle('ph:set-title', (_e, title) => {
    const w = getWindow();
    if (w && !w.isDestroyed()) w.setTitle(str(title, 200) || 'Pigeonhole');
    return true;
  });

  ipcMain.handle('ph:open-devtools', () => {
    const w = getWindow();
    if (w && !w.isDestroyed()) w.webContents.openDevTools({ mode: 'detach' });
    return true;
  });

  // ---------- screenshot harness (dev only) ----------
  ipcMain.handle('ph:dev-ready', () => { global.__phReady = true; return true; });

  ipcMain.handle('ph:dl-cancel', (_e, id) => cancelDownload(String(id).slice(0, 20)));

  // downloads dir pick
  ipcMain.handle('ph:pick-downloads-dir', async () => {
    const w = getWindow();
    if (!w) return null;
    const { canceled, filePaths } = await dialog.showOpenDialog(w, { properties: ['openDirectory'] });
    return canceled ? null : (filePaths[0] || null);
  });

  // ---------- cross-device sync (beta.9: discovery + link + directional push) ----------
  // status pulls also arm the push window: pushes flow only while the Sync
  // panel (or anything else) is actually listening
  ipcMain.handle('ph:lan-status', () => { lansync.noteStatusPull(); return lansync.status(); });
  ipcMain.handle('ph:lan-setup', (_e, { passphrase, deviceName } = {}) => {
    if (typeof passphrase !== 'string' || passphrase.length < 4) throw bad('passphrase too short (4+ chars)');
    return lansync.setup({ passphrase, deviceName: str(deviceName, 40) });
  });
  ipcMain.handle('ph:lan-disable', () => lansync.disable());
  ipcMain.handle('ph:lan-set-name', (_e, name) => lansync.setDeviceName(str(name, 40)));
  ipcMain.handle('ph:lan-set-port', (_e, port) => lansync.setPort(Number(port)));
  ipcMain.handle('ph:lan-add-peer', async (_e, addr) => lansync.addPeer(str(addr, 80)));
  ipcMain.handle('ph:lan-link', async (_e, { id, secret } = {}) => {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,60}$/.test(id)) throw bad('bad device id');
    return lansync.linkDevice({ id, secret: str(secret, 200) });
  });
  ipcMain.handle('ph:lan-unlink', (_e, id) => lansync.unlinkDevice(str(id, 60)));
  ipcMain.handle('ph:lan-sync-from', async (_e, id) => {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,60}$/.test(id)) throw bad('bad device id');
    return lansync.syncFrom(id);
  });
  ipcMain.handle('ph:lan-sync-to', async (_e, id) => {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,60}$/.test(id)) throw bad('bad device id');
    return lansync.syncTo(id);
  });

  // ---------- app lock (beta.7) ----------
  ipcMain.handle('ph:lock-status', () => applock.isLocked());
  ipcMain.handle('ph:lock-set-pin', (_e, pin) => applock.setPin(pin));
  ipcMain.handle('ph:lock-clear-pin', () => applock.clearPin());
  ipcMain.handle('ph:lock-lock', () => applock.lock());
  ipcMain.handle('ph:lock-unlock', (_e, pin) => applock.tryUnlock(str(pin, 12)));
  ipcMain.handle('ph:lock-activity', () => { applock.noteActivity(); return true; });
  ipcMain.handle('ph:lock-set-policy', (_e, { idleMinutes, lockOnMinimize } = {}) => {
    const c = store.state.settings.appLock || (store.state.settings.appLock = {});
    if (idleMinutes != null) c.idle = Math.max(0, Math.min(240, Number(idleMinutes) || 0));
    if (lockOnMinimize != null) c.lockOnMinimize = !!lockOnMinimize;
    store.save();
    return applock.isLocked();
  });

  // ---------- traffic meter (beta.7) ----------
  ipcMain.handle('ph:traffic-get', () => traffic.read());
}

module.exports = { registerIpc };
