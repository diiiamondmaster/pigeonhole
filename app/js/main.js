// Chrome bootstrap: loads state, wires the top bar / status bar / shortcuts
// and routes events from the main process (menu actions, new tabs, downloads).
import { el, qs, escapeHtml, lazy } from './util.js';
import { duoBadge } from './duo.js';
import { icon } from './icons.js';
import * as S from './state.js';
import { bus, PH } from './state.js';
import * as Tabs from './tabs.js';
import { initSidebar, renderSidebar, applyCollapsed, newWorkspace } from './sidebar.js';
import { initToolbar, syncAddr, syncNav, toggleFind } from './toolbar.js';
import { initIdentity, syncFillBtn } from './identity.js';
import { initVault, openVault, closeVault } from './vault.js';
import { toast, downloadToast } from './toasts.js';
import { openSwitcher, openWsSwitcher } from './switcher.js';
import { handleUpdateEvent, checkUpdates } from './updates.js';
import { initExtPanel, toggleExtPanel, updateAdsBadge, openShieldMenu } from './extpanel.js';
import { initLock, setLocked } from './lock.js';
import { initFonts } from './fonts.js';

// Boot-trim (run 30): dialogs and menus are handler-only code - none of it is
// needed for first paint, so each loads on first use instead of eagerly (the
// dead `closeWizard` eager import - present since the first chrome commit -
// went out with it). The bindings below keep every existing call site
// untouched. EXCEPTIONS kept eager: the switcher (its palette must open
// synchronously inside the key dispatch - the suite pins `dispatch; overlay
// must exist in the same task`) and the update notifier (the updater E2E
// pins the __upd mirror event order, which an import round-trip can
// reorder during the first download burst).
const settingsModal = lazy('./modals.js', 'settingsModal');
const wsSettingsModal = lazy('./modals.js', 'wsSettingsModal');
const historyModal = lazy('./history.js', 'historyModal');
const showMenu = lazy('./ctxmenu.js', 'showMenu');
const cycleWorkspace = lazy('./cycler.js', 'cycleWorkspace');
const readerToggle = lazy('./pagefx.js', 'readerToggle');
const pipToggle = lazy('./pagefx.js', 'pipToggle');

let APP_INFO = { version: '1.0.0' };
let ADS_BLOCKED = 0;

// ph-events can fire before boot() finishes: subscribe at module-eval time -
// the earliest the renderer can listen - and hand events to the dispatcher
// below once the chrome is wired.
const phEarlyEvents = [];
let phEventSink = null;
PH().onEvent((data) => {
  const { type, payload } = data || {};
  if (phEventSink) return phEventSink(data);
  phEarlyEvents.push({ type, payload });
});

async function boot() {
  await S.refresh();

  // the CJK font kit rides along at boot: the tab titles and workspace
  // names render before it only on systems that already have CJK fonts
  initFonts();

  // first run: create the first workspace and open the wizard for it
  if (!S.workspaces().length) {
    const created = await PH().workspaces.create({});
    await S.refresh();
    renderSidebar();
    Tabs.switchWorkspace(created.id, { fromBoot: true });
    const { openWizard } = await import('./wizard.js');
    openWizard(created.id);
  } else {
    const active = S.getActiveWsId();
    for (const w of S.workspaces()) {
      // active workspace gets live webviews; the others restore lazily
      Tabs.restoreWorkspace(w.id, S.tabsFor(w.id), { lazy: w.id !== active });
    }
    if (active && S.ws(active)) Tabs.switchWorkspace(active, { fromBoot: true });
    else if (S.workspaces()[0]) Tabs.switchWorkspace(S.workspaces()[0].id, { fromBoot: true });
  }

  // closing the app must not lose the current tab state: the debounced
  // saves (500ms) die with the window, and the main store would persist the
  // stale list. Flush on the way out AND every 5s as a belt-and-braces
  // safety net (beforeunload's async invoke is not guaranteed to land).
  window.addEventListener('beforeunload', () => { try { Tabs.flushAllTabs(); } catch { } });
  window.addEventListener('pagehide', () => { try { Tabs.flushAllTabs(); } catch { } });


  initSidebar();
  initToolbar();
  initIdentity();
  initVault();
  initExtPanel();
  initLock();
  initTrafficChip();
  applyUiPrefs();
  // OS theme flips while running: re-resolve in 'system' mode (applyUiPrefs
  // reads the media query fresh on every call)
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => applyUiPrefs());
  renderSidebar();
  renderTopbar();
  renderStatusbar();

  PH().app.info().then(info => { APP_INFO = info; renderStatusbar(); });
  PH().extensions.adsCount().then(c => { ADS_BLOCKED = c.total || 0; updateAdsBadge(ADS_BLOCKED); renderStatusbar(); }).catch(() => { });
  PH().app.setTitle('Pigeonhole');

  // activate the full dispatcher; replay whatever landed during boot (update
  // toasts fire here even when the update was found mid-init - the early
  // handler above only mirrored the event, the UI work happens on replay)
  phEventSink = handleEvent;
  for (const e of phEarlyEvents.splice(0)) { try { phEventSink({ type: e.type, payload: e.payload }); } catch { } }
  window.addEventListener('keydown', onChromeKey, { capture: true });

  bus.on('ws-activated', () => { renderTopbar(); renderStatusbar(); syncAddr(); syncNav(); syncFillBtn(); });
  bus.on('chrome-updated', () => { renderTopbar(); renderSidebar(); renderStatusbar(); syncFillBtn(); applyUiPrefs(); syncMobileFrames(); });
  bus.on('active-tab-updated', ({ wsId, tab }) => {
    if (wsId !== S.getActiveWsId()) return;
    renderStatusbar();
    PH().app.setTitle(tab?.title ? `${tab.title} — Pigeonhole` : 'Pigeonhole');
  });

  applyCollapsed(S.snap()?.ui?.sidebarCollapsed);
  console.log('[pigeonhole] chrome ready');
}

// ---------- appearance prefs (Settings > Appearance) ----------
function applyUiPrefs() {
  const st = S.settings();
  // theme: 'system' follows the OS via matchMedia (live), 'dark'/'light' explicit
  const lightOS = matchMedia('(prefers-color-scheme: light)').matches;
  const theme = st.theme === 'system' ? (lightOS ? 'light' : 'dark') : (st.theme === 'light' ? 'light' : 'dark');
  document.documentElement.dataset.theme = theme;
  // whole-chrome zoom: compact 90% / large 110%
  const factor = ({ compact: 0.9, large: 1.1 })[st.uiScale] || 1;
  document.body.style.zoom = factor !== 1 ? String(factor) : '';
  // 100vh does NOT shrink with body zoom: an #app at 100vh under zoom 0.9
  // left an empty strip under the statusbar (and 1.1 clipped it off-screen).
  // Compensate the height so the statusbar always lands on the window edge.
  qs('#app').style.height = factor !== 1 ? (100 / factor) + 'vh' : '';
  // sidebar workspace tiles
  const tile = ({ small: '40px', large: '54px' })[st.tileSize] || '46px';
  document.documentElement.style.setProperty('--tile', tile);
}

// 1.5 mobile mode: a mobile workspace's pages sit in a centred phone-width
// frame (the page itself is told it is a 412 px wide phone screen)
function syncMobileFrames() {
  for (const w of S.workspaces()) {
    const c = Tabs.containerFor(w.id);
    if (c && c.root) c.root.classList.toggle('mobile', !!w.mobile);
  }
}

// ---------- top bar ----------
function renderTopbar() {
  const w = S.activeWs();
  const chip = qs('#wsChip');
  if (!w) { chip.replaceChildren(); return; }
  const meta = el('div', { class: 'ws-chip-meta' },
    el('div', { class: 'ws-chip-name', text: w.name }),
    el('div', { class: 'ws-chip-email', text: w.identity ? w.identity.email : 'no email yet' }));
  const proxied = !!(w.proxy && w.proxy.enabled);
  const isPool = !!(proxied && w.proxy.mode === 'auto');
  const exitLabel = isPool
    ? `Auto exit${w.proxy.country ? ' · ' + w.proxy.country : ''} · ${String(w.proxy.scheme || '').toUpperCase()} ${w.proxy.host}:${w.proxy.port} · ${w.proxy.latencyMs || '?'} ms`
    : (proxied ? `SOCKS5/HTTP proxy ${w.proxy.host}:${w.proxy.port}` : '');
  const net = el('span', {
    class: 'net-chip ' + (proxied ? 'proxy' : 'direct'),
    title: isPool
      ? `Pigeonhole manages this exit: ${exitLabel}. Dead exits rotate automatically. Click for network actions.`
      : proxied
        ? `This workspace exits through its own ${String(w.proxy.scheme || '').toUpperCase()} proxy (${w.proxy.host}:${w.proxy.port}). Click for network actions.`
        : 'This workspace connects directly. Click for network actions.',
    onclick: (e) => { e.stopPropagation(); openNetMenu(e.currentTarget, w); }
  },
    el('span', { class: 'dot' }),
    el('span', { text: isPool ? 'Auto' : (proxied && w.proxy.source === 'tailscale' ? 'Tailscale' : (proxied ? 'Proxy' : 'Direct')) }),
    ...(proxied && w.proxy.source === 'tailscale' && w.proxy.exitName ? [el('span', { class: 'cc', style: { fontWeight: 650 }, text: ' ' + w.proxy.exitName.slice(0, 18) })] : []),
    ...(isPool && w.proxy.country ? [el('span', { class: 'cc', style: { fontWeight: 650 }, text: ' ' + w.proxy.country })] : []));
  // 1.5: dual identity badge (front = mailbox in use) and the mobile marker
  const duo = duoBadge(w);
  const phone = w.mobile ? el('span', { class: 'mobile-chip', title: 'Mobile mode: sites see this workspace as Android Chrome on a phone', html: '<svg width="11" height="14" viewBox="0 0 11 14" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="1" y="1" width="9" height="12" rx="2"/><path d="M4.5 10.5h2"/></svg>' }) : null;
  chip.replaceChildren(
    el('span', { class: 'ws-avatar', style: { '--h': w.hue }, text: w.num }),
    ...(duo ? [duo] : []),
    meta,
    ...(phone ? [phone] : []),
    net);
  // clickable chip = quick path to this workspace's settings (straight to
  // Network/proxy - the #1 beta question was "where do I even turn it on")
  chip.onclick = () => wsSettingsModal(w.id, { focusNetwork: true });
  // hue line under the top bar in the active workspace colour
  const bar = qs('.topbar');
  if (bar) { bar.style.setProperty('--h', w.hue); bar.classList.add('has-hue'); }
}

// network actions from the top bar chip / status bar
export function openNetMenu(anchor, w) {
  const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: 120, bottom: 80 };
  const proxied = !!(w.proxy && w.proxy.enabled);
  const isPool = !!(proxied && w.proxy.mode === 'auto');
  showMenu(Math.max(8, r.left - 40), (r.bottom || 80) + 6, [
    {
      label: 'Test exit IP…', icon: 'globe', kbd: '', action: async () => {
        toast({ title: 'Testing the exit IP…', sub: 'Pigeonhole asks an IP service through this workspace\u2019s own connection.', type: 'info', ic: 'globe', timeout: 2500 });
        const res = await PH().workspaces.testProxy(w.id);
        if (res?.ok) {
          toast({ title: `Exit IP: ${res.ip}`, sub: `via ${res.via} \u00b7 ${res.ms || 0} ms`, type: 'success', ic: 'check', timeout: 7000 });
        } else {
          toast({ title: 'Exit IP test failed', sub: `${res?.error || 'no answer'} \u00b7 via ${res?.via || 'direct'}`, type: 'error', ic: 'warn', timeout: 7000 });
        }
      }
    },
    ...(isPool ? [{
      label: 'Find another exit…', icon: 'globe', action: async () => {
        toast({ title: 'Rotating the exit…', sub: 'Picking another verified proxy from the free pool.', type: 'info', ic: 'globe', timeout: 2500 });
        try {
          const saved = await PH().pool.rotate(w.id);
          await S.refresh(); renderTopbar(); renderStatusbar();
          toast({ title: `Workspace ${w.num} rotated`, sub: `Now exiting via ${saved.scheme.toUpperCase()} ${saved.host}:${saved.port}`, type: 'success', ic: 'check', timeout: 5000 });
        } catch (e) { toast({ title: 'No alternative exit right now', sub: String(e.message || e).slice(0, 90), type: 'error', ic: 'warn' }); }
      }
    }] : []),
    { label: proxied ? 'Proxy settings…' : 'Route through a proxy…', icon: 'panel', action: () => wsSettingsModal(w.id, { focusNetwork: true }) },
    ...(proxied ? [{ label: `Turn proxy off (${String(w.proxy.scheme).toUpperCase()} ${w.proxy.host}:${w.proxy.port})`, icon: 'close', action: async () => { await PH().workspaces.setProxy(w.id, { enabled: false }); await S.refresh(); renderTopbar(); renderStatusbar(); toast({ title: `Workspace ${w.num} is back on a direct connection`, type: 'success', ic: 'check' }); } }] : [])
  ]);
}

// per-workspace traffic meter (approximate: header-derived byte counts)
let TRAFFIC = {};
function initTrafficChip() {
  setInterval(async () => {
    try { TRAFFIC = await PH().traffic.get(); renderTrafficChip(); } catch { }
  }, 10 * 1000);
}
function renderTrafficChip() {
  const item = qs('#trafficItem');
  if (!item) return;
  const c = TRAFFIC[S.getActiveWsId()];
  if (!c || (!c.down && !c.up)) { item.replaceChildren(); return; }
  const mb = (b) => b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.round(b / 1024) + ' KB';
  item.replaceChildren(
    el('span', { class: 'dot' }),
    el('span', { text: `\u2193 ${mb(c.down)}  \u2191 ${mb(c.up)}` }));
  item.title = `Approximate traffic for Workspace ${S.activeWs()?.num || ''} this session (from response/request headers; streams without lengths are undercounted).`;
}

let POOL_CHECKING = false;
function renderStatusbar() {
  const w = S.activeWs();
  const proxied = !!(w && w.proxy && w.proxy.enabled);
  const isPool = !!(proxied && w.proxy.mode === 'auto');
  const routeText = isPool
    ? `Auto exit · ${String(w.proxy.scheme).toUpperCase()} ${w.proxy.host}:${w.proxy.port}${w.proxy.country ? ' · ' + w.proxy.country : ''}`
    : (proxied ? `Routed via ${String(w.proxy.scheme).toUpperCase()} proxy` : 'Direct connection');
  const netItem = el('span', {
    class: 'status-item',
    style: { cursor: 'pointer' },
    title: proxied ? `Workspace traffic goes through ${String(w.proxy.scheme).toUpperCase()} ${w.proxy.host}:${w.proxy.port}. Click for network actions.` : 'Each workspace can be routed through its own proxy - click for network actions',
    ...(w ? { onclick: () => openNetMenu(netItem, w) } : {})
  },
    el('span', { class: 'dot' }),
    el('span', { html: routeText }));
  qs('#statusLeft').replaceChildren(...[
    netItem,
    POOL_CHECKING ? el('span', {
      class: 'status-item', title: 'Pigeonhole is checking the free-pool exits (background, nothing reloads)',
      style: { color: 'var(--text-faint)' }
    },
      el('span', { html: icon('globe', 12) }),
      el('span', { text: 'checking exits\u2026' })) : null,
    el('span', { class: 'status-item traffic', id: 'trafficItem' }),
    ADS_BLOCKED > 0 ? el('span', {
      class: 'status-item ads', title: 'Blocked by Ad Shield this session (click for the menu)'
    },
      el('span', { html: icon('shieldCheck', 13) }),
      el('span', { text: `${ADS_BLOCKED} ads blocked` })) : null,
    w ? el('span', { class: 'status-item' }, el('b', { text: `Workspace ${w.num}` }), el('span', { text: w.identity ? w.identity.email : 'no identity yet' })) : null
  ].filter(Boolean));
  qs('#statusRight').replaceChildren(
    el('span', { class: 'status-item', text: `Pigeonhole v${APP_INFO.version}` }),
    el('span', { class: 'status-item', text: 'Local-first · no telemetry' }));
}

// ---------- events from main ----------
function handleEvent({ type, payload }) {
  if (type === 'open-tab') {
    const wsId = payload.wsId && S.ws(payload.wsId) ? payload.wsId : S.getActiveWsId();
    Tabs.openInWorkspace(wsId, payload.url, { focus: true, background: !!payload.background });
  } else if (type === 'permission-request') {
    // a page wants a capability (camera, location, notifications, ...):
    // one prompt, three answers - "Always" is remembered for the site
    const pretty = { media: 'camera / microphone', audio: 'microphone', video: 'camera', geolocation: 'your location', notifications: 'notifications', 'clipboard-read': 'clipboard reading', 'display-capture': 'screen sharing' };
    const kinds = (payload.kinds || []).map(k => pretty[k] || k).join(', ');
    toast({
      title: `${payload.origin} wants ${kinds}`,
      sub: payload.wsId && S.ws(payload.wsId) ? `Workspace ${S.ws(payload.wsId).num} - nothing is granted until you allow it` : 'Nothing is granted until you allow it',
      ic: 'shield', type: 'info', timeout: 45000,
      actions: [
        { label: 'Block', onClick: () => { try { PH().permissions.decide(payload.id, false, true); } catch { } } },
        { label: 'Always', primary: true, onClick: () => { try { PH().permissions.decide(payload.id, true, true); } catch { } } },
        { label: 'Allow', onClick: () => { try { PH().permissions.decide(payload.id, true, false); } catch { } } }
      ]
    });
  } else if (type === 'shortcut') {
    runAction(payload.action, payload);
  } else if (type === 'download') {
    downloadToast(payload);
  } else if (type === 'proxy-applied') {
    // the workspace's route just changed live. Visible rotations (user
    // action, heal-and-retry) reload the workspace's pages so they pick the
    // new path up; supervisor swaps set reload:false - the new route covers
    // new requests while already-rendered pages keep working, so nothing
    // reloads under the user's cursor.
    if (payload.wsId && payload.wsId === S.getActiveWsId() && payload.reload !== false) Tabs.reload(payload.wsId);
    S.refresh().then(() => { renderTopbar(); renderStatusbar(); });
  } else if (type === 'ua-applied') {
    // this workspace's browser identity changed live. A session-level UA
    // change alone does not reach guests that already exist, so the resolved
    // identity (override or the default) is stamped onto every live webview
    // of the workspace first - then the open tab reloads and the new identity
    // is sent from the very next navigation.
    try {
      const c = Tabs.containerFor(payload.wsId);
      if (c && payload.userAgent) for (const wv of c.views.values()) wv.setUserAgent(payload.userAgent);
    } catch { }
    if (payload.wsId && payload.wsId === S.getActiveWsId()) Tabs.reload(payload.wsId);
    S.refresh();
  } else if (type === 'pool-rotation') {
    // the supervisor swapped this workspace's exit on its own
    S.refresh().then(() => { renderTopbar(); renderStatusbar(); });
    // tabs parked on the error page by the dead exit get their real target
    // reloaded through the new one - rendered pages never reloaded at all
    if (payload.wsId) Tabs.retryFailedTabs(payload.wsId);
    // EVERY rotation reports, not just the active workspace's (the owner
    // complaint: background swaps were invisible, so the notifier looked
    // dead). The toast names the workspace so a background one reads
    // naturally; the active one keeps the old phrasing.
    if (payload.wsId) {
      const w = S.ws(payload.wsId);
      if (w) {
        const old = payload.old || {};
        const neu = payload.proxy || {};
        const via = `${neu.host}:${neu.port}${neu.country ? ' (' + neu.country + ')' : ''}`;
        const who = payload.wsId === S.getActiveWsId() ? '' : `Workspace ${w.num}: `;
        if (payload.reason === 'dead') {
          toast({
            title: `${who}Exit replaced automatically`,
            sub: `${old.host || 'the old exit'}:${old.port || ''} stopped responding - traffic now leaves via ${via}. Pages kept working.`,
            type: 'info', ic: 'globe', timeout: 6000
          });
        } else if (payload.reason === 'blocked') {
          toast({
            title: `${who}Exit retired (blocked country)`,
            sub: `${old.host || 'the old exit'}:${old.port || ''} answers from a blacklisted country - traffic now leaves via ${via}. Pages kept working.`,
            type: 'info', ic: 'globe', timeout: 6000
          });
        } else if (payload.reason === 'upgrade') {
          toast({
            title: `${who}Exit upgraded`,
            sub: `Swapped ${old.host || 'the old exit'}:${old.port || ''} for a better verified exit (${via}${neu.latencyMs ? ', ' + neu.latencyMs + ' ms' : ''}). Pages kept working.`,
            type: 'success', ic: 'globe', timeout: 6000
          });
        }
      }
    }
  } else if (type === 'backup-captured') {
    // a mail backup download was diverted into the workspace's backup store
    S.refresh().then(() => { renderSidebar(); renderStatusbar(); });
    const kb = payload.bytes >= 1048576 ? (payload.bytes / 1048576).toFixed(1) + ' MB' : Math.round((payload.bytes || 0) / 1024) + ' KB';
    toast({
      title: 'Mail backup saved to the workspace',
      sub: `${payload.name} (${kb})${payload.provider ? ' - ' + payload.provider : ''} - kept out of the Downloads folder, in Workspace settings \u2192 Mail backup files.`,
      type: 'success', ic: 'check', timeout: 6500
    });
  } else if (type === 'backup-legacy') {
    S.refresh().then(() => { renderSidebar(); renderStatusbar(); });
  } else if (type === 'backups-scanned') {
    S.refresh().then(() => { renderSidebar(); renderStatusbar(); });
    toast({
      title: `Imported ${payload.imported || 0} backup file${(payload.imported || 0) === 1 ? '' : 's'} from Downloads`,
      sub: 'Matched to their workspaces by mailbox address; unrelated files were left untouched. See each workspace\u2019s settings \u2192 Mail backup files.',
      type: payload.imported ? 'success' : 'info', ic: 'check', timeout: 6500
    });
  } else if (type === 'state-changed') {
    S.refresh().then(() => {
      applyUiPrefs(); renderSidebar(); renderTopbar();
      // a full sync replaced the whole store - rebuild the live containers so
      // the DOM matches the new truth (replaced workspaces kept running otherwise)
      if (payload && payload.reason === 'lan-full-sync') {
        Tabs.reconcileWorkspaces();
        renderSidebar(); renderTopbar(); renderStatusbar();
      }
    });
  } else if (type === 'pool-migrated') {
    // one-time upgrade notice: existing workspaces just got pool exits
    S.refresh().then(() => { renderSidebar(); renderTopbar(); renderStatusbar(); });
    toast({
      title: `Free proxy pool: ${payload.count || 0} workspace${(payload.count || 0) === 1 ? '' : 's'} routed automatically`,
      sub: 'Each one now exits through its own verified community proxy - check any workspace\u2019s Network settings, or Settings \u2192 Network to control it.',
      type: 'success', ic: 'globe', timeout: 9000
    });
  } else if (type === 'ads-blocked') {
    ADS_BLOCKED = payload.total || 0;
    updateAdsBadge(ADS_BLOCKED);
    renderStatusbar();
  } else if (type === 'scene') {
    runScene(payload);
  } else if (type === 'lock-state') {
    setLocked(!!payload.locked);
  } else if (type === 'pool-sweep') {
    // quiet bottom-left indicator while exit checks run - no toasts, no
    // page touches; the statusbar re-renders itself with the new state
    POOL_CHECKING = payload.phase === 'checking';
    renderStatusbar();
  } else if (type === 'sync-merged') {
    S.refresh().then(() => { renderSidebar(); renderTopbar(); renderStatusbar(); });
    if (payload.error) {
      toast({ title: 'Sync failed', sub: String(payload.error).slice(0, 120), type: 'error', ic: 'warn', timeout: 7000 });
    } else if (payload.full) {
      toast({
        title: 'Device synced - everything replaced',
        sub: `${payload.adopted || 0} workspace${(payload.adopted || 0) === 1 ? '' : 's'}, settings and ${payload.cookies || 0} login cookie${(payload.cookies || 0) === 1 ? '' : 's'} now match the other device. Pages open signed in.`,
        type: 'success', ic: 'check', timeout: 8000
      });
    } else {
      toast({
        title: 'Synced from another device',
        sub: `${payload.adopted || 0} workspace${(payload.adopted || 0) === 1 ? '' : 's'} updated${payload.dropped ? `, ${payload.dropped} deleted` : ''} - nothing went backwards.`,
        type: 'success', ic: 'check', timeout: 6000
      });
    }
  } else if (type && type.startsWith('update-')) {
    handleUpdateEvent(type, payload);
  }
}

// ---------- actions (menu accelerators + keyboard) ----------
export function runAction(action, extra = {}) {
  const wsId = S.getActiveWsId();
  switch (action) {
    case 'new-tab': Tabs.createTab(wsId, { url: `pigeonhole://newtab?ws=${wsId}`, active: true }); break;
    case 'close-tab': { const t = Tabs.currentTab(wsId); if (t) Tabs.closeTab(wsId, t.id); break; }
    case 'focus-address': { const a = qs('#addr'); a.focus(); a.select(); break; }
    case 'reload': Tabs.reload(wsId); break;
    case 'hard-reload': Tabs.reload(wsId, { hard: true }); break;
    case 'back': Tabs.goBack(wsId); break;
    case 'forward': Tabs.goForward(wsId); break;
    case 'home': Tabs.navigate(wsId, `pigeonhole://newtab?ws=${wsId}`); break;
    case 'find': toggleFind(); break;
    case 'fullscreen': PH().app.fullscreen().catch(() => { }); break;
    case 'next-tab': cycleTab(1); break;
    case 'prev-tab': cycleTab(-1); break;
    case 'new-workspace': newWorkspace(); break;
    case 'tab-switcher': openSwitcher(); break;
    case 'ws-switcher': openWsSwitcher(); break;
    case 'history': historyModal(wsId); break;
    case 'cycle-ws': cycleWorkspace(1); break;
    case 'cycle-ws-back': cycleWorkspace(-1); break;
    case 'undo-close': { const r = Tabs.undoClose(wsId); if (!r) toast({ title: 'Nothing to reopen', sub: 'No recently closed tab in this workspace.', type: 'info', ic: 'info', timeout: 2500 }); break; }
    case 'lock': PH().lock.lock().catch(() => { }); break;
    case 'reader': readerToggle(); break;
    case 'pip': pipToggle(); break;
    case 'toggle-sidebar': import('./sidebar.js').then(m => m.toggleSidebar()); break;
    case 'settings': settingsModal(); break;
    case 'about': settingsModal('about'); break;
    case 'ext-panel': toggleExtPanel(); break;
    case 'vault': { const p = qs('#vaultPanel'); if (p.classList.contains('hidden')) openVault(wsId); else closeVault(); break; }
    case 'ws-switch': { const w = S.wsByNum(extra.n || 1); if (w) Tabs.switchWorkspace(w.id); break; }
    case 'zoom-in': Tabs.setZoom(wsId, Tabs.getZoom(wsId) * 1.2); break;
    case 'zoom-out': Tabs.setZoom(wsId, Tabs.getZoom(wsId) / 1.2); break;
    case 'zoom-reset': Tabs.setZoom(wsId, 1); break;
    case 'devtools-guest': { const wv = Tabs.webviewOf(wsId); try { wv?.openDevTools(); } catch { } break; }
    case 'devtools': PH().app.openDevTools(); break;
    case 'docs': PH().app.open('docs'); break;
    case 'docs-providers': PH().app.open('docs-providers'); break;
    case 'issues': PH().app.open('issues'); break;
    case 'check-updates': checkUpdates({ manual: true }); break;
  }
}

function cycleTab(dir) {
  const wsId = S.getActiveWsId();
  const l = Tabs.list(wsId);
  if (l.length < 2) return;
  const i = l.findIndex(t => t.active);
  const next = l[(i + dir + l.length) % l.length];
  Tabs.activateTab(wsId, next.id);
}

// keyboard shortcuts while the chrome (not the page) has focus
function onChromeKey(e) {
  const c = e.ctrlKey || e.metaKey, a = e.altKey, s = e.shiftKey;
  const k = (e.key || '').toLowerCase();
  const inField = /^(input|textarea|select)$/i.test(document.activeElement?.tagName || '');

  if (c && !a && k === 't') { e.preventDefault(); runAction('new-tab'); }
  else if (c && !a && k === 'w') { e.preventDefault(); runAction('close-tab'); }
  else if (c && !a && k === 'l') { e.preventDefault(); runAction('focus-address'); }
  else if (c && s && !a && k === 'r' && !inField) { e.preventDefault(); runAction('hard-reload'); }
  else if (c && !a && k === 'r' && !inField) { e.preventDefault(); runAction('reload'); }
  else if (c && !a && k === 'f') { e.preventDefault(); runAction('find'); }
  else if (c && !a && k === 'k') { e.preventDefault(); runAction('tab-switcher'); }
  else if (c && !a && k === 'p') { e.preventDefault(); runAction('ws-switcher'); }
  else if (c && !a && k === 'h') { e.preventDefault(); runAction('history'); }
  else if (c && s && k === 't') { e.preventDefault(); runAction('undo-close'); }
  else if (c && s && k === 'l') { e.preventDefault(); runAction('lock'); }
  else if (c && s && k === 'n') { e.preventDefault(); runAction('new-workspace'); }
  else if (c && !a && k === 'b') { e.preventDefault(); runAction('toggle-sidebar'); }
  else if (c && s && k === 'e') { e.preventDefault(); runAction('ext-panel'); }
  else if (c && s && k === 'i') { e.preventDefault(); runAction('devtools'); }
  // Ctrl+Tab cycles WORKSPACES (MRU, like OS alt-tab); the in-workspace tab
  // cycling moves to Ctrl+PageUp/PageDown (beta.7)
  else if (c && !a && k === 'tab') { e.preventDefault(); runAction(s ? 'cycle-ws-back' : 'cycle-ws'); }
  else if (c && !a && (k === 'pageup' || k === 'pagedown')) { e.preventDefault(); runAction(k === 'pageup' ? 'prev-tab' : 'next-tab'); }
  else if (a && !c && k === 'arrowleft') { e.preventDefault(); runAction('back'); }
  else if (a && !c && k === 'arrowright') { e.preventDefault(); runAction('forward'); }
  else if (a && !c && k === 'home') { e.preventDefault(); runAction('home'); }
  else if (c && !a && (k === '+' || k === '=')) { e.preventDefault(); runAction('zoom-in'); }
  else if (c && !a && k === '-') { e.preventDefault(); runAction('zoom-out'); }
  else if (c && !a && k === '0') { e.preventDefault(); runAction('zoom-reset'); }
  // Ctrl+1..9 jumps to that workspace tile (Alt+N keeps working); Ctrl+0 is
  // zoom-reset above (README table) - the old [0-9] regex sent it to a
  // workspace 10 that no tile advertises
  else if (c && !a && !s && /^[1-9]$/.test(k)) { e.preventDefault(); runAction('ws-switch', { n: Number(k) }); }
  else if (a && !c && /^[0-9]$/.test(k)) { e.preventDefault(); runAction('ws-switch', { n: k === '0' ? 10 : Number(k) }); }
  else if (c && e.altKey && k === 'r') { e.preventDefault(); runAction('reader'); }
  else if (c && e.altKey && k === 'p') { e.preventDefault(); runAction('pip'); }
  else if (!c && !a && k === 'f5' && !inField) { e.preventDefault(); runAction(s ? 'hard-reload' : 'reload'); }
  else if (!c && !a && k === 'f11') { e.preventDefault(); runAction('fullscreen'); }
}

// top bar buttons
qs('#vaultBtn').innerHTML = icon('key', 17);
qs('#historyBtn').innerHTML = icon('history', 16);
qs('#settingsBtn').innerHTML = icon('gear', 17);
qs('#shieldBtn').innerHTML = icon('shield', 17) + '<span class="count-badge hidden"></span>';
qs('#extBtn').innerHTML = icon('puzzle', 17);
qs('#fsBtn').innerHTML = icon('expand', 16);
qs('#vaultBtn').addEventListener('click', () => runAction('vault'));
qs('#historyBtn').addEventListener('click', () => runAction('history'));
qs('#settingsBtn').addEventListener('click', () => settingsModal());
qs('#fsBtn').addEventListener('click', () => runAction('fullscreen'));
qs('#logoBtn')?.addEventListener('click', () => settingsModal('about'));
// the ads status item opens the shield menu
qs('#statusLeft').addEventListener('click', (e) => {
  const item = e.target.closest('.status-item.ads');
  if (item) { e.stopPropagation(); openShieldMenu(item); }
});

// ---------- dev scene runner (screenshot harness) ----------
async function runScene(payload) {
  const name = payload?.name;
  const wsId = S.getActiveWsId();
  if (name === 'wizard') import('./wizard.js').then(m => m.openWizard(wsId));
  else if (name === 'vault') openVault(wsId);
  else if (name === 'settings') settingsModal();
  else if (name === 'ext-panel') toggleExtPanel();
  else if (name === 'ws-settings') import('./modals.js').then(m => m.wsSettingsModal(wsId));
  else if (name === 'about') settingsModal('about');
  else if (name === 'ntp') Tabs.navigate(wsId, `pigeonhole://newtab?ws=${wsId}`);
  else if (name === 'error') Tabs.navigate(wsId, 'http://127.0.0.1:9/unreachable');
  else if (name === 'collapsed') import('./sidebar.js').then(m => m.toggleSidebar());
  else if (name === 'offer') {
    // point the active tab at the local site playground to trigger the offer bar
    Tabs.navigate(wsId, 'http://127.0.0.1:8123/form-playground.html');
  } else if (name === 'many') {
    for (let i = 0; i < 15; i++) await PH().workspaces.create({});
    await S.refresh();
    import('./sidebar.js').then(m => m.renderSidebar());
  } else if (name === 'wizard-mock' || name === 'wizard-create') {
    const created = await PH().workspaces.create({});
    await S.refresh();
    import('./sidebar.js').then(m => m.renderSidebar());
    Tabs.switchWorkspace(created.id);
    import('./wizard.js').then(m => m.driveMockFlow(created.id, 'http://127.0.0.1:8123/provider-mock.html', { hold: name === 'wizard-create' }));
  } else if (name === 'wizard-provider') {
    import('./wizard.js').then(m => m.openWizardAt(wsId, 'provider'));
  } else if (name === 'wizard-identity') {
    import('./wizard.js').then(m => m.openWizardAt(wsId, 'identity'));
  } else if (name === 'wizard-confirm') {
    import('./wizard.js').then(m => m.openWizardAt(wsId, 'confirm'));
  } else if (name === 'settings-identity') {
    settingsModal('identity');
  }
}

boot().then(() => { try { window.pigeonhole.dev?.ready(); } catch { } })
  .catch(e => { console.error('[boot]', e); document.body.textContent = 'Failed to start: ' + e; });
