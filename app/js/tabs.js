// Tab engine + webview lifecycle.
// Every workspace gets a container div; every tab a <webview partition="persist:ws-…">
// so cookies, cache and storage never leak between workspaces. Tabs of inactive
// workspaces survive (elements stay alive, hidden), but after an app restart
// webviews are re-attached lazily - only when their workspace is first opened.
import { el, qs, debounce, originOf, lazy } from './util.js';
import { icon } from './icons.js';
import * as S from './state.js';
import { bus, PH } from './state.js';
import { toast } from './toasts.js';

// Boot-trim (run 30): the tab context menu loads on first use.
const showMenu = lazy('./ctxmenu.js', 'showMenu');

const NTP = (wsId) => `pigeonhole://newtab?ws=${wsId}`;

// ---------- error-page URL helpers ----------
// Chromium canonicalizes pigeonhole://error?code=.. to pigeonhole://error/?..
// A tab parked on the error page carries its real target in the url= param -
// the only way to get it back out (a plain reload() would reload the error
// page itself, which is exactly the "reload button does nothing" complaint).
const ERROR_URL_RE = /^pigeonhole:\/\/error\/?(?:[?#]|$)/i;
function isErrorUrl(u) { return ERROR_URL_RE.test(u || ''); }
function errorTarget(u) {
  if (!isErrorUrl(u)) return null;
  const m = /[?&]url=([^&]*)/.exec(u || '');
  if (!m) return null;
  try {
    const t = decodeURIComponent(m[1]);
    return /^https?:\/\//i.test(t) ? t : null;
  } catch { return null; }
}

// network-flavoured load failures: proxy/tunnel/SOCKS errors, timeouts,
// resets, refusals, unreachable addresses, unresolved names. Certificate
// problems (-200s), user aborts (-3) and "the machine is offline" (-106) are
// NOT: no exit swap ever fixes those, and rotating on them churns the route.
// The actual rotation decision is probe-gated in the main process (a quick
// liveness check of the assigned exit) - this list only decides WHO to ask.
const NET_ERR_CODES = [-100, -101, -102, -103, -104, -105, -107, -109, -118, -120, -121, -130, -131, -133, -137];
const NET_ERR_DESC = /proxy|socks|tunnel|timed?\s*out|network\s*changed|connection|resolve|unreachable/i;
function isNetFlavoured(e) {
  return NET_ERR_CODES.includes(e.errorCode) || NET_ERR_DESC.test(String(e.errorDescription || ''));
}

// keep the address-bar suggestions fresh without hammering IPC on every title change
const refreshSoon = debounce(() => { S.refresh().then(() => bus.emit('history-refreshed')); }, 900);

const containers = new Map();   // wsId -> {root, views: Map(tabId -> webview)}
const tabs = new Map();         // wsId -> [{id,url,title,favicon,active,loading,suspended,domReady,zoom}]

let tabSeq = 0;
const newTabId = () => 't' + Date.now().toString(36) + (tabSeq++).toString(36);

// per-workspace debounce: a single shared timer would let a change in
// workspace B CANCEL workspace A's still-pending save (rapid multi-workspace
// switching left stale tab lists in the store - and duplicate-workspace
// copied them). One timer per workspace id instead.
const persistTimers = new Map();
const persist = (wsId) => {
  clearTimeout(persistTimers.get(wsId));
  persistTimers.set(wsId, setTimeout(() => {
    persistTimers.delete(wsId);
    const list = (tabs.get(wsId) || []).map(t => ({ id: t.id, url: t.url, title: t.title, favicon: t.favicon, active: t.active, pinned: !!t.pinned }));
    PH().tabs.save(wsId, list);
  }, 500));
};
// did-navigate bursts (redirect chains) should not fire a save each hop:
// 300ms of quiet, then one save. Same shape as persist, just calmer.
const persistThrottled = (wsId) => {
  if (persistTimers.has(wsId)) return;   // a save is already scheduled
  persistTimers.set(wsId, setTimeout(() => {
    persistTimers.delete(wsId);
    const list = (tabs.get(wsId) || []).map(t => ({ id: t.id, url: t.url, title: t.title, favicon: t.favicon, active: t.active, pinned: !!t.pinned }));
    PH().tabs.save(wsId, list);
  }, 300));
};
// flush every workspace's tabs RIGHT NOW (quit path: the debounced saves
// would be killed by the window closing - and the main store then persists
// the STALE tab list, which restored as empty newtabs)
export function flushAllTabs() {
  for (const wsId of tabs.keys()) {
    clearTimeout(persistTimers.get(wsId));
    persistTimers.delete(wsId);
    const list = (tabs.get(wsId) || []).map(t => ({ id: t.id, url: t.url, title: t.title, favicon: t.favicon, active: t.active, pinned: !!t.pinned }));
    PH().tabs.save(wsId, list);
  }
}

// ---------- idle suspension of hidden workspaces ----------
// (beta.8) Every hidden workspace's webview is a live Chromium guest renderer
// - heap, cache, timers, network. Nothing ever tore them down, so a long day
// of opening workspaces and tabs accumulated dozens of resident guest
// processes and the machine slowed down steadily. Now: a workspace you have
// not looked at for WS_SUSPEND_AFTER_MS has its webviews torn down (the tab
// list - url, title, favicon, pinned, active - survives untouched) and the
// first switch back re-attaches lazily, exactly like an app restart restore.
export const WS_SUSPEND_AFTER_MS = 5 * 60 * 1000;
const idleSince = new Map();      // wsId -> timestamp it became hidden
let sweepTimer = null;

export function sweepIdleWorkspaces({ force = false, now = Date.now() } = {}) {
  const active = S.getActiveWsId();
  let suspended = 0;
  for (const [id, c] of containers) {
    if (id === active) continue;              // the visible workspace is never torn down
    if (!c.views.size) continue;              // nothing live to suspend
    if (!force && (now - (idleSince.get(id) || 0)) < WS_SUSPEND_AFTER_MS) continue;
    for (const wv of c.views.values()) { try { wv.remove(); } catch { } }
    c.views.clear();
    // audio flag resets with the webview (no guest, no media events); a muted
    // tab STAYS muted - the flag is re-applied to the fresh guest at dom-ready
    for (const t of tabs.get(id) || []) { t.suspended = true; t.domReady = false; t.loading = false; t.audio = false; }
    idleSince.delete(id);
    suspended++;
  }
  return suspended;
}

function initIdleSweep() {
  if (sweepTimer) return;
  sweepTimer = setInterval(() => { sweepIdleWorkspaces(); }, 60 * 1000);
}


// closed-tab stack (beta.7): Ctrl+Shift+T and the tab menu's "recently
// closed" list draw from here. Internal pages are not worth reopening.
const closedStacks = new Map();   // wsId -> [{url,title,favicon,pinned,index}]
const CLOSED_CAP = 10;
function rememberClosed(wsId, t, index) {
  if (!t || !/^https?:/i.test(t.url || '')) return;
  const st = closedStacks.get(wsId) || closedStacks.set(wsId, []).get(wsId);
  st.unshift({ url: t.url, title: t.title || '', favicon: t.favicon || null, pinned: !!t.pinned, index });
  if (st.length > CLOSED_CAP) st.length = CLOSED_CAP;
}
export function closedList(wsId) { return (closedStacks.get(wsId) || []).slice(0, CLOSED_CAP); }

// stable pins-first partition - the strip keeps pinned tabs in their own
// block at the left; every reorder path funnels through this so the stored
// order never scatters pins across a restart. Stable: each group keeps its
// relative order, so a re-opened tab lands among its own kind exactly where
// it was.
function partitionPinned(l) {
  const pins = l.filter(x => x.pinned), rest = l.filter(x => !x.pinned);
  l.length = 0; l.push(...pins, ...rest);
}

// one shared reopen path for Ctrl+Shift+T AND the tab menu's "Reopen:"
// entries: restore what the closed tab actually carried. It used to reopen
// everything as a plain unpinned tab at the strip's end - the stack even
// stored `pinned` and never read it, so a closed PIN came back unpinned and
// parked among the unpinned tabs (pin loss through a plain undo).
function reopenClosed(wsId, item) {
  const t = createTab(wsId, { url: item.url, active: true });
  t.title = item.title || '';
  t.favicon = item.favicon || null;
  t.pinned = !!item.pinned;
  const l = tabs.get(wsId) || [];
  l.splice(l.indexOf(t), 1);
  const at = Math.max(0, Math.min(Number.isInteger(item.index) ? item.index : l.length, l.length));
  l.splice(at, 0, t);
  partitionPinned(l);
  render(wsId);
  persist(wsId);
  return t;
}
export function undoClose(wsId) {
  const st = closedStacks.get(wsId) || [];
  const item = st.shift();
  if (!item) return null;
  return reopenClosed(wsId, item);
}

// ---------- containers ----------
export function containerFor(wsId) { return containers.get(wsId); }

export function mountWorkspace(wsId) {
  if (containers.has(wsId)) return containers.get(wsId);
  const views = new Map();
  const root = el('div', {
    class: `ws-view ${S.getActiveWsId() === wsId ? 'active' : ''} ${S.ws(wsId)?.mobile ? 'mobile' : ''}`,
    'data-ws': wsId
  });
  qs('#wsViews').append(root);
  const c = { root, views };
  containers.set(wsId, c);
  return c;
}

export function destroyWorkspace(wsId) {
  const c = containers.get(wsId);
  if (c) { c.root.remove(); containers.delete(wsId); }
  tabs.delete(wsId);
}

// ---------- restore / boot ----------
export function restoreWorkspace(wsId, storedTabs, { lazy = false, activeOnly = false } = {}) {
  mountWorkspace(wsId);
  const list = (storedTabs || []).map(t => ({
    id: t.id || newTabId(),
    // NTP tabs are always re-pointed at this workspace so the page gets the right data;
    // a tab that was parked on the error page restores to its REAL target - a
    // relaunch should never come back to a stale error page (the "open the app
    // and every tab is an error" complaint)
    url: !t.url || /^pigeonhole:\/\/newtab/.test(t.url) ? NTP(wsId) : (errorTarget(t.url) || t.url),
    title: t.title || '',
    favicon: t.favicon || null, active: !!t.active, pinned: !!t.pinned, loading: false,
    suspended: true, domReady: false, zoom: 1, audio: false, muted: false
  }));
  if (!list.length) list.push(makeTab(wsId, { url: NTP(wsId), active: true }));
  tabs.set(wsId, list);
  if (!list.some(t => t.active)) list[0].active = true;
  if (!lazy) ensureWebviews(wsId, { activeOnly });
  return list;
}

function makeTab(wsId, { url, active }) {
  return { id: newTabId(), url, title: '', favicon: null, active: !!active, loading: false, suspended: false, domReady: false, zoom: 1, audio: false, muted: false };
}

// ---------- webviews ----------
export function ensureWebviews(wsId, { activeOnly = false } = {}) {
  const c = containers.get(wsId);
  if (!c) return;
  const activeId = currentTab(wsId)?.id;
  for (const t of tabs.get(wsId) || []) {
    if (!c.views.has(t.id)) {
      if (activeOnly && t.id !== activeId) {
        // lazy wake (the suspension counterpart): attach ONLY the tab the user
        // is looking at; the others keep their strip entries and stay
        // suspended. Invariant kept: t.suspended === true means "no webview in
        // the container" - activateTab rebuilds on that flag the moment such a
        // tab is opened, so the first click loads that page and nothing else.
        t.suspended = true;
        continue;
      }
      t.suspended = false;
      c.views.set(t.id, buildWebview(wsId, t));
      if (t.active) syncViewVisibility(wsId);
    }
  }
  syncViewVisibility(wsId);
}

function buildWebview(wsId, tab) {
  const wv = el('webview', {
    partition: 'persist:' + wsId,
    allowpopups: '',
    'data-tab': tab.id
  });
  wv.setAttribute('webpreferences', 'contextIsolation=yes, nodeIntegration=no');
  // src after partition - order matters for partition to apply
  wv.setAttribute('src', tab.url || NTP(wsId));

  wv.addEventListener('dom-ready', () => {
    tab.domReady = true;
    // re-apply this tab's zoom after a lazy re-attach (idle suspension / boot
    // restore): the fresh guest process starts at factor 1
    try { if (tab.zoom && tab.zoom !== 1) wv.setZoomFactor(tab.zoom); } catch { }
    // same for the mute state: the fresh guest starts unmuted
    try { if (tab.muted) wv.setAudioMuted(true); } catch { }
    bus.emit('page-dom-ready', { wsId, tabId: tab.id, tab, wv });
  });
  wv.addEventListener('did-navigate', () => {
    const prev = tab.url;
    const url = safeUrl(wv);
    tab.url = url;
    tab.lastError = null;
    // the URL is part of the persisted session: a login POST that lands on
    // /inbox is a did-navigate, and without this the store kept the pre-
    // login URL (or an empty newtab) - the "signed out after restart" bug
    persistThrottled(wsId);
    if (/^pigeonhole:\/\//i.test(url)) {
      // internal pages: not history
    } else {
      PH().history.add(wsId, { url, title: tab.title });
      refreshSoon();
    }
    // Google's "unusual traffic" wall is IP-based: once per tab, a pool-routed
    // workspace rotates its exit and retries; if it persists we say so instead
    // of looping. Non-pool routes get the honest explanation only.
    if (/^https:\/\/(www\.)?google\.[a-z.]+\/sorry\//i.test(url) && !tab.gwallNoted) {
      tab.gwallNoted = true;
      const ws = S.ws(wsId);
      if (ws && ws.proxy && ws.proxy.mode === 'auto') {
        if (!tab.gwallRetried) {
          tab.gwallRetried = true;
          PH().pool.rotate(wsId).then(() => {
            // proxy-applied reloads this workspace's active page; if the wall
            // was on a background tab, drive it from here
            try { if (!isActiveTab(wsId, tab)) wv.loadURL(url); } catch { }
          }).catch(() => { });
          toast({ title: 'Google put up an \u201cunusual traffic\u201d wall', sub: 'Shared exits trip it. Pigeonhole rotated to another exit and is retrying - if it persists, try DuckDuckGo for a few minutes.', type: 'info', ic: 'warn', timeout: 7000 });
        }
      } else {
        toast({ title: 'Google put up an \u201cunusual traffic\u201d wall', sub: 'It is tied to this exit\u2019s IP. Rotate the proxy (top bar \u2192 network menu) or use DuckDuckGo for a few minutes.', type: 'info', ic: 'warn', timeout: 7000 });
      }
    }
    bus.emit('page-nav', { wsId, tabId: tab.id, tab, wv, url, prev });
    render(wsId);
    if (isActiveTab(wsId, tab)) bus.emit('active-tab-updated', { wsId, tab });
  });
  wv.addEventListener('did-navigate-in-page', () => {
    const url = safeUrl(wv);
    if (url !== tab.url) {
      tab.url = url;
      bus.emit('page-nav', { wsId, tabId: tab.id, tab, wv, url, prev: null, inPage: true });
      if (isActiveTab(wsId, tab)) bus.emit('active-tab-updated', { wsId, tab });
      render(wsId);
    }
  });
  wv.addEventListener('page-title-updated', (e) => {
    tab.title = e.title || tab.title;
    // the title arrives after did-navigate - patch the history entry it belongs to
    if (/^https?:/i.test(tab.url)) PH().history.add(wsId, { url: tab.url, title: tab.title });
    render(wsId);
    if (isActiveTab(wsId, tab)) bus.emit('active-tab-updated', { wsId, tab });
  });
  wv.addEventListener('page-favicon-updated', (e) => {
    const f = (e.favicons || []).find(u => /^(data|https?):/.test(u || ''));
    if (f && f !== tab.favicon) { tab.favicon = f; render(wsId); }
  });
  wv.addEventListener('did-start-loading', () => { tab.loading = true; render(wsId); if (isActiveTab(wsId, tab)) bus.emit('active-tab-updated', { wsId, tab }); });
  wv.addEventListener('did-stop-loading', () => { tab.loading = false; render(wsId); if (isActiveTab(wsId, tab)) bus.emit('active-tab-updated', { wsId, tab }); });
  wv.addEventListener('did-finish-load', () => {
    // real-traffic feedback: successful page loads keep the workspace exit's
    // quality score healthy (the pool supervisor blends this with its probes)
    try {
      const u = wv.getURL() || '';
      if (/^pigeonhole:/i.test(u)) return;   // error/newtab pages are not signal
      PH().pool.notePage(wsId, true).catch(() => { });
    } catch { }
  });
  wv.addEventListener('did-fail-load', (e) => {
    if (!e.isMainFrame) return;
    if (e.errorCode === -3) return; // aborted
    // real-traffic feedback: a failed load decays the exit's score; the
    // supervisor picks this up within a sweep and pre-empts the next failure
    PH().pool.notePage(wsId, false).catch(() => { });
    const showErrorPage = () => {
      const target = e.validatedURL || tab.url || safeUrl(wv);
      tab.lastError = { code: e.errorCode, desc: e.errorDescription };
      const theme = document.documentElement.dataset.theme || 'dark';
      const q = `pigeonhole://error?code=${encodeURIComponent(e.errorCode)}&desc=${encodeURIComponent(e.errorDescription || '')}&url=${encodeURIComponent(target)}&theme=${theme}`;
      try { wv.loadURL(q); } catch { wv.setAttribute('src', q); }
    };
    // free-pool auto-heal: any NETWORK-flavoured failure on an auto-routed
    // workspace gets one quick exit probe before anything is shown. A dead
    // exit rotates and the failed page retries itself at its exact URL (both
    // for the active tab and background ones); a still-healthy exit means
    // the failure is the site's own (timeout on a slow day, refused, bad
    // DNS) and goes straight to the honest error page. Blindly rotating
    // healthy exits for dead sites churned routes for nothing.
    if (isNetFlavoured(e)) {
      const ws = S.ws(wsId);
      if (ws && ws.proxy && ws.proxy.mode === 'auto') {
        PH().pool.heal(wsId).then((r) => {
          if (r && r.rotated) {
            const url = e.validatedURL || tab.url || safeUrl(wv);
            try { wv.loadURL(url); } catch { }
            toast({ title: 'Exit rotated automatically', sub: 'The free-pool exit for this workspace died - Pigeonhole swapped it and retried.', type: 'info', ic: 'globe', timeout: 6000 });
          } else {
            showErrorPage();
          }
        }).catch(() => showErrorPage());
        return;   // hold off the error page until the probe resolves
      }
    }
    showErrorPage();
  });
  wv.addEventListener('found-in-page', (e) => bus.emit('find-result', e));
  // tab audio (1.4.2 line): the guest's media pipeline drives the strip
  // marker - playing adds it, pausing removes it; muting is a per-tab model
  // flag (toggleMute) that keeps the marker visible in the muted style
  wv.addEventListener('media-started-playing', () => { if (!tab.audio) { tab.audio = true; render(wsId); } });
  wv.addEventListener('media-paused', () => { if (tab.audio) { tab.audio = false; render(wsId); } });
  wv.addEventListener('enter-html-full-screen', () => document.getElementById('app').classList.add('page-fs'));
  wv.addEventListener('leave-html-full-screen', () => document.getElementById('app').classList.remove('page-fs'));

  const c = containers.get(wsId);
  c.root.append(wv);
  return wv;
}

function safeUrl(wv) {
  try { return wv.getURL() || ''; } catch { return ''; }
}

function syncViewVisibility(wsId) {
  const c = containers.get(wsId);
  if (!c) return;
  for (const t of tabs.get(wsId) || []) {
    const wv = c.views.get(t.id);
    if (wv) wv.style.display = (t.active && !t.suspended) ? '' : 'none';
  }
}

// ---------- tab CRUD ----------
export function list(wsId) { return tabs.get(wsId) || []; }
export function currentTab(wsId) {
  const l = tabs.get(wsId) || [];
  return l.find(t => t.active) || l[0] || null;
}
const isActiveTab = (wsId, tab) => S.getActiveWsId() === wsId && tab.active;

export function createTab(wsId, { url = NTP(wsId), active = true, render: doRender = true } = {}) {
  mountWorkspace(wsId);
  const t = makeTab(wsId, { url, active });
  const l = tabs.get(wsId) || tabs.set(wsId, []).get(wsId);
  if (active) l.forEach(x => x.active = false);
  l.push(t);
  // attach ONLY the new tab: a bare ensureWebviews() here attached EVERY
  // suspended tab of the workspace - the first Ctrl+T (or guest _blank open)
  // in a freshly restored workspace spawned all of its guests at once, the
  // exact burst the lazy wake exists to prevent. The new tab still gets its
  // guest immediately (a background open keeps loading - Chrome parity);
  // suspended siblings stay suspended and rebuild on demand (activateTab).
  const c = containers.get(wsId);
  if (!c.views.has(t.id)) { c.views.set(t.id, buildWebview(wsId, t)); t.suspended = false; }
  if (active) {
    activateTab(wsId, t.id, { render: false });
  } else syncViewVisibility(wsId);
  if (doRender) render(wsId);
  persist(wsId);
  return t;
}

export function closeTab(wsId, tabId) {
  const l = tabs.get(wsId) || [];
  const i = l.findIndex(t => t.id === tabId);
  if (i === -1) return;
  const [closed] = l.splice(i, 1);
  rememberClosed(wsId, closed, i);
  const c = containers.get(wsId);
  const wv = c?.views.get(tabId);
  if (wv) { try { wv.remove(); } catch { } c.views.delete(tabId); }
  if (!l.length) {
    createTab(wsId, { url: NTP(wsId), active: true, render: false });
  } else if (closed.active) {
    const next = l[Math.min(i, l.length - 1)];
    activateTab(wsId, next.id, { render: false });
  } else {
    syncViewVisibility(wsId);
  }
  render(wsId);
  persist(wsId);
}

export function activateTab(wsId, tabId, { render: doRender = true } = {}) {
  const l = tabs.get(wsId) || [];
  const t = l.find(x => x.id === tabId);
  if (!t) return;
  l.forEach(x => x.active = x.id === tabId);
  // attach on demand: any tab without a webview (suspended by the idle sweep
  // or skipped by a lazy wake) builds right here - the click loads that page
  // and only that page
  if (t.suspended || !containers.get(wsId)?.views.has(t.id)) {
    const c = containers.get(wsId);
    if (!c.views.has(t.id)) { c.views.set(t.id, buildWebview(wsId, t)); }
    t.suspended = false;
  }
  syncViewVisibility(wsId);
  if (doRender) render(wsId);
  bus.emit('tab-activated', { wsId, tab: t });
  bus.emit('active-tab-updated', { wsId, tab: t });
  persist(wsId);
}

export function navigate(wsId, url) {
  const t = currentTab(wsId);
  if (!t) return createTab(wsId, { url, active: true });
  const c = containers.get(wsId);
  let wv = c?.views.get(t.id);
  if (!wv) { ensureWebviews(wsId, { activeOnly: true }); wv = c?.views.get(t.id); }
  t.url = url; t.lastError = null;
  loadWebview(wv, t);
  render(wsId);
  persist(wsId);
  return t;
}

// Apply a navigation to a webview that may still be attaching. loadURL only
// exists once the guest is interactive; the plain src fallback is unreliable
// while the initial navigation is in flight (it can be dropped), so the
// intended URL is re-applied on the guest's first dom-ready. The target is
// captured up front: did-navigate from a completing initial load rewrites
// tab.url before the retry runs, and must not defeat the comparison.
function loadWebview(wv, tab) {
  if (!wv) return;
  const target = tab.url;
  const go = () => { try { wv.loadURL(target); return true; } catch { return false; } };
  if (go()) return;
  wv.addEventListener('dom-ready', () => {
    try { if (wv.getURL() === target) return; } catch { }
    go();
  }, { once: true });
}

export function goBack(wsId) { try { webviewOf(wsId)?.goBack(); } catch { } }
export function goForward(wsId) { try { webviewOf(wsId)?.goForward(); } catch { } }

// Reload the ACTIVE tab. When a failed load parked the tab on the internal
// error page, a plain reload() would reload the error page itself - exactly
// the "reload button does nothing" complaint. Parse the failed URL back out
// and navigate to THAT instead. { hard } bypasses the cache
// (reloadIgnoringCache - Ctrl+Shift+R / Shift+F5 parity). A lazily-suspended
// tab (its webview was never attached after boot) is attached first, so the
// button always does something.
export function reload(wsId, { hard = false } = {}) {
  const t = currentTab(wsId);
  let wv = webviewOf(wsId, t);
  if (!wv && t) { ensureWebviews(wsId, { activeOnly: true }); wv = webviewOf(wsId, t); }
  if (!wv || !t) return;
  let cur = '';
  try { cur = wv.getURL() || ''; } catch { }
  const target = errorTarget(cur);
  if (target) {
    t.lastError = null;
    t.url = target;
    loadWebview(wv, t);
    render(wsId);
    return;
  }
  // immediate visible feedback: the click registers before the guest even
  // starts navigating (did-start-loading clears it again on the real load)
  t.loading = true;
  render(wsId);
  try {
    if (hard && typeof wv.reloadIgnoringCache === 'function') wv.reloadIgnoringCache();
    else wv.reload();
  } catch {
    // the webview is not interactive yet (still attaching): re-apply src
    try { wv.setAttribute('src', errorTarget(t.url) || t.url || NTP(wsId)); } catch { }
  }
}

// Auto-retry after an exit rotation: every tab of this workspace parked on
// the error page goes back to its real target. Supervisor swaps are
// reload:false on purpose (rendered pages keep working) - without this the
// tab that already failed stayed on the error page until manually reloaded,
// which is exactly the "I have to hit reload all the time" complaint.
export function retryFailedTabs(wsId) {
  const c = containers.get(wsId);
  if (!c) return 0;
  let n = 0;
  for (const t of tabs.get(wsId) || []) {
    const wv = c.views.get(t.id);
    if (!wv) continue;
    let cur = '';
    try { cur = wv.getURL() || ''; } catch { continue; }
    const target = errorTarget(cur);
    if (target) {
      t.lastError = null;
      t.url = target;
      try { wv.loadURL(target); n++; } catch { }
    }
  }
  if (n) render(wsId);
  return n;
}
export function canGoBack(wsId) { try { return !!webviewOf(wsId)?.canGoBack(); } catch { return false; } }
export function canGoForward(wsId) { try { return !!webviewOf(wsId)?.canGoForward(); } catch { return false; } }

export function webviewOf(wsId, tab = currentTab(wsId)) {
  const c = containers.get(wsId);
  return (tab && c?.views.get(tab.id)) || null;
}

export function setZoom(wsId, z) {
  const t = currentTab(wsId); const wv = webviewOf(wsId, t);
  if (!t || !wv) return;
  t.zoom = Math.max(0.5, Math.min(2.4, z));
  try { wv.setZoomFactor(t.zoom); } catch { }
  bus.emit('zoom-changed', { wsId, zoom: t.zoom });
}

export function getZoom(wsId) { return currentTab(wsId)?.zoom || 1; }

// ---------- workspace switching ----------
export function switchWorkspace(wsId, { fromBoot = false } = {}) {
  if (!S.ws(wsId)) return;
  const prev = S.getActiveWsId();
  S.setActiveWsId(wsId);
  // the workspace we leave behind starts its idle clock; the one we enter
  // stops it (suspend timing only, the container classes follow below)
  if (prev && prev !== wsId) idleSince.set(prev, Date.now());
  idleSince.delete(wsId);
  for (const [id, c] of containers) c.root.classList.toggle('active', id === wsId);
  // containers of workspaces never opened yet
  const w = S.ws(wsId);
  if (w && !containers.has(wsId)) {
    restoreWorkspace(wsId, S.tabsFor(wsId), { lazy: false, activeOnly: true });
    // restoreWorkspace may have mounted the container - mark it active now
    containers.get(wsId)?.root.classList.add('active');
  } else {
    // lazy wake: entering a workspace (slept by the sweep, or untouched since
    // boot) attaches only the active tab - one guest renderer instead of one
    // per tab, so coming back is instant instead of a spawn-and-load burst
    ensureWebviews(wsId, { activeOnly: true });
  }
  render(wsId);
  bus.emit('ws-activated', { wsId, fromBoot });
  bus.emit('tab-activated', { wsId, tab: currentTab(wsId) });
  bus.emit('active-tab-updated', { wsId, tab: currentTab(wsId) });
  PH().ui.set({ activeWsId: wsId });
}

// Full-sync reconciliation (beta.10): a Sync FROM replaced the whole store -
// workspaces and tab lists changed underneath the live DOM. Destroy every
// container and rebuild from the fresh snapshot (the active workspace reloads
// once; the rest mount lazily on first open, exactly like a boot). Without
// this, the replaced workspaces' containers and webviews kept running under
// the sidebar forever while the visible state pretended to be the new one.
export function reconcileWorkspaces() {
  const ids = S.workspaces().map(w => w.id);
  for (const id of [...containers.keys()]) destroyWorkspace(id);
  let active = S.getActiveWsId();
  if (!active || !ids.includes(active)) active = ids[0] || null;
  if (!active) return;
  S.setActiveWsId(active);
  for (const id of ids) {
    if (id !== active) restoreWorkspace(id, S.tabsFor(id), { lazy: true });
  }
  switchWorkspace(active);
}

// ---------- tab strip rendering ----------
export function render(wsId) {
  // a drag in progress owns the strip; rebuilding it mid-drag would detach
  // the dragged element from the DOM under the pointer
  if (drag && drag.wsId === wsId && drag.moved) return;
  // (beta.8) the strip is GLOBAL and shows the ACTIVE workspace's tabs only.
  // Background workspaces' webviews stay alive and keep firing events
  // (did-navigate, title/favicon updates, loading states); letting them call
  // this with their own wsId repainted the visible strip with the WRONG
  // workspace's tabs - "tabs are buggy between workspaces". Their model
  // updates (url/title/favicon/loading on the tab objects) still land; the
  // strip simply does not repaint for a workspace nobody is looking at, and
  // switchWorkspace() re-renders it on entry.
  if (wsId !== S.getActiveWsId()) return;
  const strip = qs('#tabstrip');
  const l = tabs.get(wsId) || [];
  // overflow preservation: replaceChildren() resets scrollLeft to 0, so every
  // favicon/title/loading repaint yanked an overflowed strip back to its far
  // left - the user's scroll position died on the next render (run 19).
  // Capture the position (and which tab was active) BEFORE the rebuild: an
  // unchanged active tab restores the old scroll; a CHANGED active tab
  // (activation, close-shift, workspace switch-in) scrolls into view instead,
  // so keyboard cycles and reopens are never invisible.
  const prevScroll = strip.scrollLeft;
  const prevActive = strip.querySelector('.tab.active')?.getAttribute('data-tab') || null;
  strip.replaceChildren();
  for (const t of l) {
    const fav = t.loading
      ? el('span', { class: 'spinner' })
      : (t.favicon
        ? el('span', { class: 'fav' }, el('img', { src: t.favicon, alt: '' }))
        : el('span', { class: 'fav', html: icon(t.url.startsWith('pigeonhole://') ? 'grid' : 'globe', 13) }));
    const tab = el('div', {
      class: `tab ${t.active ? 'active' : ''} ${t.loading ? 'loading' : ''} ${t.suspended ? 'suspended' : ''} ${t.pinned ? 'pinned' : ''}`,
      role: 'tab', 'aria-selected': t.active ? 'true' : 'false',
      title: t.title || t.url,
      'data-tab': t.id,
      onclick: () => activateTab(wsId, t.id),
      // a pinned tab is protected from the accidental middle-click close
      // (unpin first, or use the context menu - pin means keep)
      onauxclick: (e) => { if (e.button === 1 && !t.pinned) closeTab(wsId, t.id); },
      oncontextmenu: (e) => { e.preventDefault(); tabMenu(e, wsId, t.id); }
    },
      fav,
      el('span', { class: 'title', text: t.title || (t.url.startsWith('pigeonhole://newtab') ? 'New Tab' : t.url) }),
      (t.audio || t.muted) ? el('span', {
        class: `audio ${t.muted ? 'muted' : ''}`,
        html: icon(t.muted ? 'mute' : 'sound', 13),
        title: t.muted ? 'Muted - click to unmute' : 'Audio playing - click to mute',
        onclick: (e) => { e.stopPropagation(); toggleMute(wsId, t.id); }
      }) : null,
      el('span', {
        class: 'close', html: icon(t.pinned ? 'pin' : 'close', 12),
        title: t.pinned ? 'Unpin tab' : 'Close tab',
        onclick: (e) => { e.stopPropagation(); t.pinned ? togglePin(wsId, t.id) : closeTab(wsId, t.id); }
      })
    );
    strip.append(tab);
  }
  strip.append(el('button', {
    class: 'newtab-btn', html: icon('plus', 16), title: 'New tab (Ctrl+T)',
    'aria-label': 'New tab', onclick: () => createTab(wsId, { url: NTP(wsId), active: true })
  }));
  // see the overflow note above: keep the scroll position, or reveal the
  // newly-active tab (manual scrollLeft math - scrollIntoView would also
  // scroll the fixed-layout ancestors)
  const nowActive = strip.querySelector('.tab.active');
  if (nowActive && nowActive.getAttribute('data-tab') !== prevActive) {
    const sr = strip.getBoundingClientRect(), r = nowActive.getBoundingClientRect();
    if (r.left < sr.left) strip.scrollLeft += r.left - sr.left - 2;
    else if (r.right > sr.right) strip.scrollLeft += r.right - sr.right + 2;
  } else {
    strip.scrollLeft = prevScroll;
  }
}

export function openInWorkspace(wsId, url, { focus = true, background = false } = {}) {
  if (!S.ws(wsId)) wsId = S.getActiveWsId();
  if (focus && wsId !== S.getActiveWsId()) switchWorkspace(wsId);
  createTab(wsId, { url, active: !background });
}

// ---------- tab reordering (drag) ----------
// Pointer-based so it survives the constant strip re-renders: the drag owns
// the strip while it lasts (render() stands down), the tab DOM node is moved
// live between its siblings, and the array order is synced on drop.
let drag = null;

function initTabDrag() {
  const strip = qs('#tabstrip');
  strip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.close') || e.target.closest('.newtab-btn')) return;
    const tabEl = e.target.closest('.tab');
    if (!tabEl) return;
    drag = { wsId: S.getActiveWsId(), tabId: tabEl.getAttribute('data-tab'), el: tabEl,
      startX: e.clientX, startY: e.clientY, moved: false, pointerId: e.pointerId };
    try { tabEl.setPointerCapture?.(e.pointerId); } catch { } // synthetic pointers cannot capture - the drag still works
  });
  // pointerdown owns the strip (it must start ON a tab); move/up/cancel live
  // on WINDOW: with capture engaged they bubble from the captured node, but
  // capture can be missing (synthetic pointers) or implicitly released when
  // the pressed node is replaced by a mid-drag re-render - then a release
  // outside the strip (over the sidebar, the webview area) would strand the
  // drag: dangling userSelect:none, a half-armed reorder. finish() is
  // idempotent (drag=null guards) so the extra window calls are no-ops when
  // the drag already ended.
  const onMove = (e) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    // the strip re-renders constantly (favicons, titles); the node captured
    // at pointerdown can be replaced before the drag even engages - look the
    // tab up by id in that case instead of dying
    if (!drag.el.isConnected) {
      const el2 = strip.querySelector('.tab[data-tab="' + drag.tabId + '"]');
      if (!el2) { drag = null; return; }
      drag.el = el2;
      if (drag.moved) drag.el.classList.add('dragging');
    }
    if (!drag.moved) {
      if (Math.abs(e.clientX - drag.startX) < 7 && Math.abs(e.clientY - drag.startY) < 7) return;
      drag.moved = true;
      drag.el.classList.add('dragging');
      document.body.style.userSelect = 'none';
    }
    e.preventDefault();
    // live reorder: compare the POINTER position to sibling midpoints (the
    // dragged node itself has not moved yet, so its own rect is useless here).
    // Pinned-block integrity: a PINNED tab only reorders against pinned
    // siblings (pointer past the last pin clamps it to the end of the pinned
    // block); an UNPINNED tab skips the pinned block entirely (it parks after
    // the last pin - Chrome parity). The drop-at-end branch fires on the last
    // sibling OF THE DRAG'S OWN GROUP - its next sibling is a group boundary
    // (the newtab button or a pin/unpin transition) - NOT on the strip's
    // lastElementChild, which is the newtab BUTTON: the old check could never
    // match, so the right half of the last tab was a dead drop zone and a
    // pinned tab could not move right within its block at all.
    const px = e.clientX;
    const dragPinned = drag.el.classList.contains('pinned');
    const sibs = [...strip.querySelectorAll('.tab')].filter(n => n !== drag.el);
    for (const s of sibs) {
      const sPinned = s.classList.contains('pinned');
      if (sPinned !== dragPinned) continue;
      const r = s.getBoundingClientRect();
      if (r.width < 4) continue;
      if (px < r.left + r.width / 2 && s.previousElementSibling !== drag.el) {
        s.parentNode.insertBefore(drag.el, s); break;
      }
      const nxt = s.nextElementSibling;
      const endOfGroup = !nxt || nxt.classList.contains('newtab-btn') || nxt.classList.contains('pinned') !== sPinned;
      if (px > r.left + r.width / 2 && nxt !== drag.el && endOfGroup) {
        s.parentNode.insertBefore(drag.el, nxt); break;
      }
    }
  };
  const finish = (e) => {
    if (!drag || (e && e.pointerId !== drag.pointerId)) return;
    const { wsId, moved } = drag;
    const el = drag.el.isConnected ? drag.el : strip.querySelector('.tab[data-tab="' + drag.tabId + '"]');
    drag = null;
    document.body.style.userSelect = '';
    el?.classList.remove('dragging');
    try { el?.releasePointerCapture?.(e?.pointerId); } catch { }
    if (!moved || !el) return;
    if (el.isConnected) {
      // sync the model to the DOM order the user just chose
      const order = [...qs('#tabstrip').querySelectorAll('.tab')].map(n => n.getAttribute('data-tab'));
      const l = tabs.get(wsId) || [];
      l.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
      // pinned-block invariant safety net: whatever the DOM showed mid-drag,
      // the stored order keeps pins first (the stable partition preserves
      // each group's relative order) so restoreWorkspace never scatters pins
      partitionPinned(l);
      persist(wsId);
      render(wsId);
      // the click that follows a drag would re-activate the dragged tab - swallow it once
      const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); strip.removeEventListener('click', swallow, true); };
      strip.addEventListener('click', swallow, true);
      setTimeout(() => strip.removeEventListener('click', swallow, true), 120);
      bus.emit('tabs-reordered', { wsId });
    }
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', finish);
}

// ---------- tab audio (1.4.2 line) ----------
// Mute is per-tab: a small speaker marks any tab whose guest is playing
// sound, and clicking it mutes the guest for real (webview.setAudioMuted).
// The muted flag survives suspension (re-applied at dom-ready) and lives in
// the model, so background workspaces keep it too - the strip only repaints
// for the active workspace, and switchWorkspace() re-renders on entry.
export function toggleMute(wsId, tabId) {
  const t = (tabs.get(wsId) || []).find(x => x.id === tabId);
  if (!t) return;
  t.muted = !t.muted;
  try { webviewOf(wsId, t)?.setAudioMuted(t.muted); } catch { }
  render(wsId);
}

// pinned tabs (beta.7): compact favicon-first tabs at the strip's left;
// exempt from "close others". Pinning moves the tab to the front of the
// pinned block, unpinning parks it after the last pinned tab.
export function togglePin(wsId, tabId) {
  const l = tabs.get(wsId) || [];
  const i = l.findIndex(t => t.id === tabId);
  if (i === -1) return;
  const [t] = l.splice(i, 1);
  t.pinned = !t.pinned;
  if (t.pinned) l.unshift(t);
  else {
    const lastPin = l.reduce((acc, x, idx) => x.pinned ? idx : acc, -1);
    l.splice(lastPin + 1, 0, t);
  }
  render(wsId);
  persist(wsId);
}

export function moveTab(wsId, tabId, dir) {
  const l = tabs.get(wsId) || [];
  const i = l.findIndex(t => t.id === tabId);
  const j = i + dir;
  if (i === -1 || j < 0 || j >= l.length) return;
  const t = l[i];
  // group-boundary clamp - the context menu is the keyboard-free reorder
  // path and upholds the SAME invariant the drag enforces (run 17): a pin
  // never crosses into the unpinned block, an unpinned tab never jumps into
  // the pinned block (stepping onto a differently-flagged neighbour means
  // the move would break the boundary, so it is a no-op instead). BOTH
  // sides coerce: makeTab tabs carry no pinned field at all (undefined),
  // and a raw t.pinned !== l[j].pinned would treat every legal unpinned
  // move as a boundary crossing
  if (!!t.pinned !== !!l[j].pinned) return;
  l.splice(i, 1);
  l.splice(j, 0, t);
  // heal any pre-existing order breakage on the way out
  partitionPinned(l);
  render(wsId);
  persist(wsId);
}

// Duplicate tab (1.4.2-beta.4): Chrome parity for the one tab action every
// browser ships and identity workspaces actually need - a second live copy of
// a logged-in tab under the SAME identity. The duplicate carries the source's
// URL and pin state, lands immediately to its right, and becomes the active
// tab; the original keeps its session untouched (a fresh webview, not a
// shared one - the isolation model is per-tab) and starts unmuted.
export function duplicateTab(wsId, tabId) {
  const l = tabs.get(wsId) || [];
  const src = l.find(x => x.id === tabId);
  if (!src) return null;
  const srcPinned = !!src.pinned;
  const t = createTab(wsId, { url: src.url, active: true, render: false });
  if (srcPinned) t.pinned = true;
  const i = l.indexOf(src);
  if (i !== -1) {
    l.splice(l.indexOf(t), 1);
    l.splice(i + 1, 0, t);
  }
  partitionPinned(l);
  render(wsId);
  persist(wsId);
  return t;
}

function tabMenu(e, wsId, tabId) {
  const l = tabs.get(wsId) || [];
  const t = l.find(x => x.id === tabId);
  const closed = closedList(wsId);
  const items = [];
  if (t && !t.pinned) {
    items.push({ label: 'Move left', icon: 'chevL', action: () => moveTab(wsId, tabId, -1) });
    items.push({ label: 'Move right', icon: 'chevR', action: () => moveTab(wsId, tabId, 1) });
  }
  items.push({ label: 'Duplicate tab', icon: 'copy', action: () => duplicateTab(wsId, tabId) });
  items.push({ label: t && t.pinned ? 'Unpin tab' : 'Pin tab', icon: 'pin', action: () => togglePin(wsId, tabId) });
  items.push({ label: t && t.muted ? 'Unmute tab' : 'Mute tab', icon: t && t.muted ? 'mute' : 'sound', action: () => toggleMute(wsId, tabId) });
  items.push({ sep: true });
  items.push({ label: 'Reload tab', icon: 'reload', action: () => { activateTab(wsId, tabId); reload(wsId); } });
  items.push({ label: 'Close other tabs', icon: 'close', action: () => { for (const x of [...l]) if (x.id !== tabId && !x.pinned) closeTab(wsId, x.id); } });
  if (closed.length) {
    items.push({ sep: true });
    items.push({
      label: `Reopen closed tab — ${(closed[0].title || closed[0].url).slice(0, 30)}`,
      icon: 'clock', kbd: 'Ctrl+Shift+T', action: () => undoClose(wsId)
    });
    for (const c of closed.slice(1, 4)) {
      items.push({ label: `Reopen: ${(c.title || c.url).slice(0, 40)}`, icon: 'history', action: () => reopenClosed(wsId, c) });
    }
  }
  items.push({ sep: true });
  items.push({ label: 'Close tab', icon: 'close', kbd: 'Ctrl+W', danger: true, action: () => closeTab(wsId, tabId) });
  showMenu(e.clientX, e.clientY, items);
}
// the strip's scrollbar is hidden (height: 0) and tabs shrink only to a
// 52px floor - with more tabs than fit, a mouse user had NO way to reach the
// overflowed tabs. A vertical wheel over the strip scrolls the tabs
// horizontally (Edge parity); guests never see this (it lives in the app
// UI document, and the injected ctrl+wheel zoom script is guest-only).
function initStripScroll() {
  const strip = qs('#tabstrip');
  strip.addEventListener('wheel', (e) => {
    if (strip.scrollWidth <= strip.clientWidth + 1) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); strip.scrollLeft += e.deltaY; }
  }, { passive: false });
}

initTabDrag();
initStripScroll();
initIdleSweep();
