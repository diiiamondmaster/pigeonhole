// Pigeonhole - per-workspace proxy routing.
// Each workspace is an isolated Chromium partition, so each can carry its own
// fixed proxy: HTTP (http://host:port) or SOCKS5 (socks5://host:port),
// optional credentials and a bypass list. The exit IP is per workspace -
// accounts never share a network identity unless you want them to.
const { app, session } = require('electron');
const { store } = require('./store');

// ProxyConfig for Electron's session.setProxy:
//   http     -> "http=host:port;https=host:port"   (one HTTP proxy for both)
//   socks5   -> "socks5://host:port"              (all traffic through SOCKS)
// Chromium REFUSES credentialed proxies in fixed-server rules (parsed but
// ERR_NO_SUPPORTED_PROXIES), so credentials never ride inline. For HTTP
// proxies the app 'login' handler below answers the 407 challenge from the
// encrypted store - verified working for page traffic.
function proxyRulesFor(cfg) {
  const host = String(cfg.host || '').trim();
  const port = Number(cfg.port);
  if (!host || !Number.isFinite(port) || port < 1 || port > 65535) return '';
  if (cfg.scheme === 'socks5') return `socks5://${host}:${port}`;
  return `http=${host}:${port};https=${host}:${port}`;
}

// The rules a session currently carries (mirrored, because Electron does
// not expose a getter). Keyed by session object identity.
const appliedRules = new WeakMap();

// Apply (or clear) the proxy of a workspace onto its session.
// NO-OP WHEN UNCHANGED: session.setProxy() makes Chromium reload every
// live page in the session - calling it again with the same rules was the
// "loading bar pulses every few seconds" bug (the interface watcher +
// pool supervisor re-apply proxies periodically). Only a real config
// change (or an explicit reset to break a stale route) touches the
// session now.
async function applyWorkspaceProxy(wsId, ses, { force = false } = {}) {
  const ws = store.getWorkspace(wsId);
  const cfg = ws && ws.proxy && ws.proxy.enabled ? ws.proxy : null;
  const rules = cfg && proxyRulesFor(cfg)
    ? { mode: 'fixed_servers', proxyRules: proxyRulesFor(cfg), proxyBypassRules: String(cfg.bypass || '').trim() || '<local>' }
    : { mode: 'direct', proxyRules: '', proxyBypassRules: '' };
  const prev = appliedRules.get(ses);
  const same = prev && prev.mode === rules.mode && prev.proxyRules === rules.proxyRules && prev.proxyBypassRules === rules.proxyBypassRules;
  if (same && !force) return prev.mode === 'fixed_servers';
  await ses.setProxy(rules);
  // A changed route must not leave live keep-alive / HTTP-2 connections on
  // the OLD route: requests on reused connections kept the old exit IP while
  // new ones took the new route, so one sign-up talked to the site from two
  // IPs (or from the proxy after switching to Direct). Drop them; the next
  // request reconnects through the new route.
  if (prev) { try { await ses.closeAllConnections(); } catch { } }
  appliedRules.set(ses, rules);
  try { require('./trust').refreshWorkspace(wsId); } catch { }   // exit timezone follows the route
  if (rules.mode === 'fixed_servers') measureExitTimezone(wsId, ses, rules.proxyRules).catch(() => { });
  return rules.mode === 'fixed_servers';
}

// Exit timezone (1.5): risk engines compare the browser clock's timezone with
// the IP's location - a New York clock behind a Dutch exit is a classic proxy
// tell. Ask a geo service THROUGH the workspace's own route (so it is the
// real exit, not the proxy's listening address) and pin pages to that zone.
const tzMeasured = new Map();   // wsId -> proxyRules the zone was measured for
async function measureExitTimezone(wsId, ses, proxyRules) {
  if (tzMeasured.get(wsId) === proxyRules) return;
  tzMeasured.set(wsId, proxyRules);
  let tz = '', cc = '';
  for (let i = 0; i < 2 && !tz; i++) {
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 12000);
      // HTTPS (1.5): the lookup crosses the community exit - keep it sealed
      const r = await ses.fetch('https://ipwho.is/?fields=success,country_code,timezone', { signal: ctl.signal, bypassCustomProtocolHandlers: true });
      clearTimeout(t);
      const j = await r.json();
      if (j && j.success && j.timezone && j.timezone.id) { tz = String(j.timezone.id); cc = String(j.country_code || '').toUpperCase(); }
    } catch { await new Promise(r => setTimeout(r, 3000)); }
  }
  const ws = store.getWorkspace(wsId);
  if (!tz || !ws || !ws.proxy || !ws.proxy.enabled) { if (!tz) tzMeasured.delete(wsId); return; }
  if (ws.proxy.timezone !== tz) {
    ws.proxy.timezone = tz;
    if (cc && !ws.proxy.country) ws.proxy.country = cc;
    store.save();
    try { require('./trust').refreshWorkspace(wsId); } catch { }
  }
}

// Which workspace does this webContents belong to? Session objects don't
// expose their partition name, but session.fromPartition() returns the SAME
// cached object per partition - so identity comparison finds the workspace
// (webview guests, hidden probe windows and the sessions main created all
// share the object).
function wsIdOfWebContents(wc) {
  try {
    const ses = wc && wc.session;
    if (!ses) return null;
    for (const w of store.state.workspaces) {
      if (session.fromPartition('persist:' + w.id) === ses) return w.id;
    }
  } catch { return null; }
  return null;
}

// Proxy credential handler. Only proxy auth is answered (authInfo.isProxy);
// website basic-auth is left to the page's own UI. This is the working
// authentication path for credentialed HTTP pool exits: Chromium challenges
// page loads with 407, the stored credentials answer it.
function registerProxyAuthHandler() {
  app.on('login', (event, wc, _request, authInfo, callback) => {
    if (!authInfo || !authInfo.isProxy) return;         // not ours to answer
    const wsId = wsIdOfWebContents(wc);
    const ws = wsId ? store.getWorkspace(wsId) : null;
    if (ws && ws.proxy && ws.proxy.enabled) {
      const user = String(ws.proxy.username ?? '');
      const pass = String(store.decryptSecret(ws.proxy.password) ?? '');
      if (user || pass) { try { event.preventDefault(); } catch { } callback(user, pass); return; }
    }
    // no credentials on file: deny rather than hang the auth prompt
    try { event.preventDefault(); } catch { }
    callback();
  });
}

// Route every workspace through its configured proxy at boot (or force a
// route reset after a wake / interface change - force also re-applies
// UNCHANGED rules, which resets Chromium's stale resolution but does
// reload the session's live pages: only used when the network really did
// change underneath us).
async function applyAllProxies(sessionForPartition, { force = false } = {}) {
  for (const w of store.state.workspaces) {
    try { await applyWorkspaceProxy(w.id, sessionForPartition('persist:' + w.id), { force }); } catch { }
  }
}

module.exports = { proxyRulesFor, applyWorkspaceProxy, registerProxyAuthHandler, applyAllProxies, wsIdOfWebContents };
