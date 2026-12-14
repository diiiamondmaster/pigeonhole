// Traffic meter (beta.7): bytes in/out per workspace.
// Chromium does not expose a per-session byte counter, so this is an
// approximation built from the webRequest layer: response bodies via
// Content-Length on completed requests, uploads via the request's
// Content-Length. Requests without those headers (chunked streams, h2
// without length) are undercounted - the meter says "approximate" in the UI
// and means it. Totals reset when the app restarts.
const counters = new Map();   // wsId -> {down, up, since}
let sfp = null;               // sessionForPartition, set by attach()

const of = (wsId) => {
  let c = counters.get(wsId);
  if (!c) { c = { down: 0, up: 0, since: Date.now() }; counters.set(wsId, c); }
  return c;
};

function attach(sessionForPartition, store) {
  sfp = sessionForPartition;
  for (const w of store.state.workspaces) hook(w.id);
}
const hooked = new Set();
function hook(wsId) {
  if (hooked.has(wsId) || !sfp) return;
  const ses = sfp('persist:' + wsId);
  if (!ses) return;
  hooked.add(wsId);
  try {
    const c = of(wsId);
    // IMPORTANT: url-filter to http/https (unfiltered listeners stall
    // pigeonhole:// requests), and the CALLBACK form - without calling back
    // with the headers, onBeforeSendHeaders stalls every request in this
    // Electron build.
    const HTTP_ONLY = { urls: ['http://*/*', 'https://*/*'] };
    const privacy = require('./privacy');
    ses.webRequest.onBeforeSendHeaders(HTTP_ONLY, (details, cb) => {
      try {
        const len = Number(details.requestHeaders['Content-Length'] || details.requestHeaders['content-length'] || 0);
        if (len > 0) c.up += len;
      } catch { }
      // 1.5: third-party cookies off (per workspace): embedded trackers get
      // no cookie jar to follow you with
      try {
        if (privacy.block3p(wsId) && privacy.isThirdParty(details)) {
          delete details.requestHeaders.Cookie; delete details.requestHeaders.cookie;
        }
      } catch { }
      cb({ requestHeaders: details.requestHeaders });
    });
    ses.webRequest.onHeadersReceived(HTTP_ONLY, (details, cb) => {
      try {
        if (privacy.block3p(wsId) && details.responseHeaders && privacy.isThirdParty(details)) {
          const h = { ...details.responseHeaders };
          for (const k of Object.keys(h)) if (k.toLowerCase() === 'set-cookie') delete h[k];
          return cb({ responseHeaders: h });
        }
      } catch { }
      cb({});
    });
    ses.webRequest.onCompleted(HTTP_ONLY, (details) => {
      try {
        const len = Number(details.responseHeaders['Content-Length'] || details.responseHeaders['content-length'] || 0);
        if (len > 0) c.down += len;
      } catch { }
    });
  } catch (e) {
    console.error('[traffic] hook failed for', wsId, e.message);
  }
}

function read() {
  const out = {};
  for (const [wsId, c] of counters) out[wsId] = { down: c.down, up: c.up, since: c.since };
  return out;
}
// a deleted workspace drops its hook bookkeeping too (its session object is
// cached by partition name - the traffic listener itself stays, but the sets
// never grow stale)
function forget(wsId) {
  hooked.delete(wsId);
  counters.delete(wsId);
}
function fmt(bytes) {
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(2) + ' GB';
  if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + ' MB';
  if (bytes >= 1024) return (bytes / 1024).toFixed(0) + ' KB';
  return bytes + ' B';
}

module.exports = { attach, hook, forget, read, fmt };
