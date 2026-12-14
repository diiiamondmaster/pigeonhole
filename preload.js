// Pigeonhole - preload. The only bridge between the chrome renderer and the
// main process. contextIsolation stays on; no Node lands in the renderer.
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

// Boot-phase tracing (diagnostics only - the packaged app stays silent): when
// the main process boots with PH_BOOT_TRACE=1 it forwards a --ph-boot-trace
// flag through webPreferences.additionalArguments (a sandboxed preload can
// read process.argv but not the environment). Marks go back over IPC with the
// renderer's own Date.now() and land on the main process's [boot] timeline;
// without the flag this branch never runs and the renderer boots unchanged.
const phBootTrace = process.argv.includes('--ph-boot-trace');
if (phBootTrace) { try { ipcRenderer.send('ph-boot-mark', 'preload-enter', Date.now()); } catch { } }

// Events arriving before the chrome subscribes must not be lost: collect at
// the earliest point (context creation, before page scripts run) and drain
// into the first subscriber inside onEvent().
const phEarly = [];
let phEarlyOn = true;
ipcRenderer.on('ph-event', (_e, data) => { if (phEarlyOn) phEarly.push(data); });

contextBridge.exposeInMainWorld('pigeonhole', {
  state: () => invoke('ph:state'),
  // helper scripts for guest pages run in Pigeonhole's isolated world, never
  // the page's own (no globals, no patched prototypes for sites to find)
  guest: {
    exec: (wcId, code) => invoke('ph:guest-exec', wcId, code)
  },
  workspaces: {
    create: (opts) => invoke('ph:ws-create', opts),
    duplicate: (wsId) => invoke('ph:ws-duplicate', wsId),
    remove: (wsId) => invoke('ph:ws-remove', wsId),
    rename: (wsId, name) => invoke('ph:ws-rename', wsId, name),
    reorder: (ids) => invoke('ph:ws-reorder', ids),
    setHue: (wsId, hue) => invoke('ph:ws-set-hue', wsId, hue),
    setProxy: (wsId, cfg) => invoke('ph:ws-set-proxy', wsId, cfg),
    setProxyMode: (wsId, mode, region) => invoke('ph:ws-proxy-mode', wsId, mode, region),
    setUserAgent: (wsId, ua) => invoke('ph:ws-set-useragent', wsId, ua),
    setMobile: (wsId, on) => invoke('ph:ws-set-mobile', wsId, on),
    fingerprint: (wsId, patch) => invoke('ph:ws-fp', wsId, patch || {}),
    privacy: (wsId, patch) => invoke('ph:ws-privacy', wsId, patch || {}),
    testProxy: (wsId, url) => invoke('ph:ws-test-proxy', wsId, url),
    clearData: (wsId) => invoke('ph:ws-clear-data', wsId),
    setGroup: (wsId, group) => invoke('ph:ws-set-group', wsId, group)
  },
  lan: {
    status: () => invoke('ph:lan-status'),
    setup: (passphrase, deviceName) => invoke('ph:lan-setup', { passphrase, deviceName }),
    disable: () => invoke('ph:lan-disable'),
    setName: (name) => invoke('ph:lan-set-name', name),
    setPort: (port) => invoke('ph:lan-set-port', port),
    addPeer: (addr) => invoke('ph:lan-add-peer', addr),
    link: (id, secret) => invoke('ph:lan-link', { id, secret }),
    unlink: (id) => invoke('ph:lan-unlink', id),
    syncFrom: (id) => invoke('ph:lan-sync-from', id),
    syncTo: (id) => invoke('ph:lan-sync-to', id)
  },
  lock: {
    status: () => invoke('ph:lock-status'),
    setPin: (pin) => invoke('ph:lock-set-pin', pin),
    clearPin: () => invoke('ph:lock-clear-pin'),
    lock: () => invoke('ph:lock-lock'),
    unlock: (pin) => invoke('ph:lock-unlock', pin),
    activity: () => invoke('ph:lock-activity'),
    setPolicy: (patch) => invoke('ph:lock-set-policy', patch)
  },
  traffic: {
    get: () => invoke('ph:traffic-get')
  },
  permissions: {
    decide: (id, allow, always) => invoke('ph:permission-decide', id, allow, always)
  },
  tailscale: {
    status: () => invoke('ph:ts-status'),
    login: (fresh) => invoke('ph:ts-login', !!fresh),
    connect: () => invoke('ph:ts-connect'),
    clearExit: () => invoke('ph:ts-clear'),
    logout: () => invoke('ph:ts-logout'),
    use: (wsId, ip, name) => invoke('ph:ts-use', wsId, ip, name),
    openExternal: (url) => invoke('ph:open-external', url)
  },
  pool: {
    status: () => invoke('ph:pool-status'),
    refresh: () => invoke('ph:pool-refresh'),
    regions: () => invoke('ph:pool-regions'),
    rotate: (wsId) => invoke('ph:pool-rotate', wsId),
    heal: (wsId) => invoke('ph:pool-heal', wsId),
    notePage: (wsId, ok) => invoke('ph:pool-note-page', wsId, !!ok),
    bulk: () => invoke('ph:pool-bulk'),
    dupes: () => invoke('ph:pool-dupes'),
    health: () => invoke('ph:pool-health'),
    list: () => invoke('ph:pool-list'),
    sites: () => invoke('ph:pool-sites'),
    addSite: (url) => invoke('ph:pool-add-site', url),
    removeSite: (id) => invoke('ph:pool-remove-site', id),
    prefs: (wsId) => invoke('ph:pool-prefs', wsId),
    setPrefs: (wsId, patch) => invoke('ph:pool-set-prefs', wsId, patch),
    use: (wsId, key) => invoke('ph:pool-use', wsId, key),
    find: (wsId, url) => invoke('ph:pool-find', wsId, url)
  },
  tabs: { save: (wsId, tabs) => invoke('ph:tabs-save', wsId, tabs) },
  history: {
    add: (wsId, entry) => invoke('ph:history-add', wsId, entry),
    get: (wsId) => invoke('ph:history-get', wsId),
    remove: (wsId, entry) => invoke('ph:history-delete', wsId, entry),
    clear: (wsId, range) => invoke('ph:history-clear', wsId, range)
  },
  backups: {
    open: (wsId, name) => invoke('ph:ws-open-backup', wsId, name),
    rescan: () => invoke('ph:backups-rescan')
  },
  settings: {
    set: (patch) => invoke('ph:settings-set', patch),
    setSharedPassword: (pw) => invoke('ph:settings-set-shared-password', pw)
  },
  vault: {
    setIdentity: (wsId, identity) => invoke('ph:vault-set-identity', wsId, identity),
    setActive: (wsId, slot) => invoke('ph:vault-set-active', wsId, slot),
    removeLinked: (wsId) => invoke('ph:vault-remove-linked', wsId),
    updateIdentity: (wsId, patch) => invoke('ph:vault-update-identity', wsId, patch),
    accounts: (wsId) => invoke('ph:vault-accounts', wsId),
    addAccount: (wsId, acct) => invoke('ph:vault-add-account', wsId, acct),
    removeAccount: (wsId, origin, email) => invoke('ph:vault-remove-account', wsId, origin, email),
    secret: (wsId, which, ref) => invoke('ph:vault-secret', wsId, which, ref),
    exportVault: (wsId) => invoke('ph:vault-export', wsId),
    importVault: (payload) => invoke('ph:vault-import', payload)
  },
  ui: { set: (patch) => invoke('ph:ui-set', patch) },
  updates: {
    check: () => invoke('ph:update-check'),
    download: () => invoke('ph:update-download'),
    install: (mode) => invoke('ph:update-install', mode)
  },
  extensions: {
    list: () => invoke('ph:ext-list'),
    setEnabled: (id, on) => invoke('ph:ext-set-enabled', id, on),
    setConfig: (cfg) => invoke('ph:ext-set-config', cfg),
    getConfig: () => invoke('ph:ext-get-config'),
    adsCount: () => invoke('ph:ads-count')
  },
  app: {
    open: (kind) => invoke('ph:app-open', kind),
    info: () => invoke('ph:app-info'),
    setTitle: (t) => invoke('ph:set-title', t),
    cancelDownload: (id) => invoke('ph:dl-cancel', id),
    showItem: (p) => invoke('ph:show-item', p),
    openDevTools: () => invoke('ph:open-devtools'),
    fullscreen: () => invoke('ph:app-fullscreen'),
    pickDownloadsDir: () => invoke('ph:pick-downloads-dir')
  },
  fonts: {
    kit: () => invoke('ph:fonts-kit')
  },
  onEvent: (cb) => {
    phEarlyOn = false;
    for (const d of phEarly.splice(0)) { try { cb(d); } catch { } }
    ipcRenderer.on('ph-event', (_e, data) => { try { cb(data); } catch { } });
  },
  dev: { ready: () => invoke('ph:dev-ready') }
});

if (phBootTrace) { try { ipcRenderer.send('ph-boot-mark', 'preload-exit', Date.now()); } catch { } }
