// Pigeonhole - per-site permission gate.
//
// Every page capability that can reach the machine (camera, microphone,
// geolocation, notifications, clipboard, screen share...) passes through here.
// Nothing is silently granted: harmless capabilities (fullscreen, pointer
// lock, DRM) are allowed, surveillance-y hardware (bluetooth, USB, serial,
// HID, MIDI) is denied outright, and everything a real site legitimately asks
// for gets a PROMPT - Allow once / Always for this site / Block - exactly
// like a regular browser, but with the decision remembered per site.
//
// This is what makes Pigeonhole LESS exposed than a stock browser: a stock
// Chromium grants a long tail of device access by default and prompts only
// for a few; here the default is deny, the allowlist is tiny, and the user
// decides - once - per site.
const { ipcMain } = require('electron');

// allowed without asking: page-comfort capabilities that cannot read
// anything sensitive from the machine
const ALWAYS_ALLOW = new Set([
  'fullscreen', 'pointerLock', 'clipboard-sanitized-write', 'mediaKeySystem',
  'background-sync', 'wake-lock', 'persistent-storage', 'accessibility-events'
]);

// denied outright: device access no web page needs to be a page. Sites that
// ask for these are fingerprinting or worse; a stock browser at best prompts.
// (Electron has no service-worker push delivery anyway, so 'push' costs
// nothing real.)
const ALWAYS_DENY = new Set([
  'midi', 'midiSysex', 'bluetooth', 'usb', 'serial', 'hid',
  'identityCredential', 'paymentHandler', 'window-management', 'local-fonts',
  'file-system', 'idle-detection', 'push'
]);

// kinds that are prompted for, so their CHECK must reflect the user's answer
const CHECKED = new Set([
  'notifications', 'geolocation', 'media', 'clipboard-read', 'sensors',
  'display-capture'
]);

// everything else (media, geolocation, notifications, clipboard-read,
// display-capture, storage-access, ...) -> prompt, with "always allow this
// site" persistence

let store = null;
let send = () => { };
const pending = new Map();   // id -> { callback, wsId, origin, kinds }
let seq = 0;

const originOfWc = (wc) => {
  try { return new URL(wc.getURL()).origin; } catch { return ''; }
};

function attach(ses) {
  if (!ses || ses.__phPerms) return;
  ses.__phPerms = true;
  try {
    // Permission CHECKS (navigator.permissions.query, Notification.permission,
    // device labels) used Electron's default, which answers "granted" for
    // everything: a fresh workspace reported notifications=granted without
    // ever asking - something no real Chrome profile does and a classic
    // automation tell for risk engines. Prompted kinds now report granted
    // only after the user allowed them for that origin.
    ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
      try {
        if (ALWAYS_ALLOW.has(permission)) return true;
        if (ALWAYS_DENY.has(permission)) return false;
        if (!CHECKED.has(permission)) return true;   // engine-internal checks keep the default
        let origin = '';
        try { origin = new URL(requestingOrigin || (details && details.requestingUrl) || '').origin; } catch { }
        if (!origin || origin === 'null') return false;
        const kind = permission === 'media' ? ((details && details.mediaType) || 'media') : permission;
        const saved = ((store && store.state.settings.permissions) || {})[origin] || [];
        return saved.includes(kind);
      } catch { return false; }
    });
  } catch { }
  try {
    ses.setPermissionRequestHandler((wc, permission, callback, details) => {
      try {
        if (ALWAYS_ALLOW.has(permission)) return callback(true);
        if (ALWAYS_DENY.has(permission)) return callback(false);
        // media arrives as 'media' with mediaTypes detail
        const kinds = permission === 'media'
          ? ((details && details.mediaTypes) || ['media'])
          : [permission];
        const origin = originOfWc(wc);
        if (!origin) return callback(false);
        // already decided for this site?
        const saved = ((store && store.state.settings.permissions) || {})[origin] || [];
        if (saved.length && kinds.every(k => saved.includes(k))) return callback(true);
        const blocked = ((store && store.state.settings.permissionsDenied) || {})[origin] || [];
        if (blocked.length && kinds.every(k => blocked.includes(k))) return callback(false);
        // ask, once per origin+kind burst: a site spamming requests waits on
        // the same prompt instead of opening fifty toasts
        for (const p of pending.values()) {
          if (p.origin === origin && kinds.every(k => p.kinds.includes(k))) {
            p.callbacks.push({ callback, kinds });
            return;
          }
        }
        const id = 'perm' + (++seq) + '-' + Date.now().toString(36);
        const entry = { callbacks: [{ callback, kinds }], origin, kinds, wsId: null };
        try { const { wsIdOfWebContents } = require('./proxy'); entry.wsId = wsIdOfWebContents(wc); } catch { }
        pending.set(id, entry);
        send('permission-request', { id, wsId: entry.wsId, origin, kinds });
        // if nobody answers (toast missed, window busy), fail closed
        const t = setTimeout(() => { decide(id, false, false); }, 45000);
        t.unref?.();
      } catch { try { callback(false); } catch { } }
    });
  } catch { }
}

// the renderer's answer: allow/block, optionally remembered for the site
function decide(id, allow, always) {
  const entry = pending.get(id);
  if (!entry) return false;
  pending.delete(id);
  if (allow && always && store) {
    const cfg = store.state.settings.permissions = (store.state.settings.permissions || {});
    cfg[entry.origin] = [...new Set([...(cfg[entry.origin] || []), ...entry.kinds])];
    store.save();
  }
  if (!allow && always && store) {
    const cfg = store.state.settings.permissionsDenied = (store.state.settings.permissionsDenied || {});
    cfg[entry.origin] = [...new Set([...(cfg[entry.origin] || []), ...entry.kinds])];
    store.save();
  }
  for (const cb of entry.callbacks) {
    try { cb.callback(!!allow); } catch { }
  }
  return true;
}

function init(storeRef, sendRef) {
  store = storeRef;
  send = sendRef;
  ipcMain.handle('ph:permission-decide', (_e, id, allow, always) => decide(String(id || ''), !!allow, !!always));
  ipcMain.handle('ph:permissions-reset', () => {
    if (store) { store.state.settings.permissions = {}; store.state.settings.permissionsDenied = {}; store.save(); }
    return true;
  });
}

module.exports = { attach, init };
