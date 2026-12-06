// Pigeonhole - internal protocols.
//   pigeonhole://newtab?ws=<id>   -> the per-workspace new tab page
//   pigeonhole://error?code=..&url=.. -> the styled network error page
//   phfont://fonts/<file>           -> the bundled CJK font kit (v1.4.0;
//     only whitelisted font files, served with bypassCSP so strict-CSP
//     guest pages can load them - see main/cjk.js)
// Both pages are self-contained HTML files under app/ntp and app/error; the
// handler injects workspace data at serve time (newtab) so nothing sensitive
// is baked into the files on disk.
const path = require('path');
const fs = require('fs');
const { nativeTheme } = require('electron');
const { serveFont } = require('./cjk');

// resolved chrome theme, injected into the new tab page so the internal
// pages match the chrome (Settings > Appearance > Theme)
function resolvedTheme() {
  const pref = (store && store.state && store.state.settings.theme) || 'dark';
  if (pref === 'system') return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  return pref === 'light' ? 'light' : 'dark';
}

let store = null;
let ntpCache = null;
let errCache = null;

function readTemplate(rel) {
  return fs.readFileSync(path.join(__dirname, '..', 'app', rel), 'utf8');
}

// The handler is attached to the default session here and to every workspace
// partition session via attachProtocolToSession - webviews do not share the
// default session's protocol handlers.
function makeHandler(scope) {
  return (request) => {
    try {
      const u = new URL(request.url);
      const host = u.hostname;

      if (host === 'newtab') {
        const wsId = u.searchParams.get('ws') || '';
        const ws = store.getWorkspace(wsId);
        const identity = ws?.identity ? {
          email: ws.identity.email,
          displayName: ws.identity.displayName,
          provider: ws.identity.provider,
          createdAt: ws.identity.createdAt
        } : null;
        const data = {
          ws: ws ? { num: ws.num, name: ws.name, id: ws.id } : null,
          identity,
          history: (store.state.history[wsId] || []).slice(-6).reverse(),
          engine: store.state.settings.searchEngine,
          theme: resolvedTheme()
        };
        if (!ntpCache) ntpCache = readTemplate(path.join('ntp', 'ntp.html'));
        // escape < so a hostile page title can never break out of the script block
        const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, ' ');
        const html = ntpCache.replace('"__NTP_DATA__"', json);
        return new Response(html, { headers: {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'"
        } });
      }

      if (host === 'error') {
        if (!errCache) errCache = readTemplate(path.join('error', 'error.html'));
        const html = errCache;
        return new Response(html, { headers: {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'"
        } });
      }

      return new Response('Not found', { status: 404 });
    } catch (e) {
      return new Response('Bad request', { status: 400 });
    }
  };
}

// The phfont:// handler: phfont://fonts/<file> -> bundled CJK font bytes.
// Whitelist + memory cache live in main/cjk.js; the handler is stateless so
// the default session and every workspace partition can share it.
function fontHandler(request) {
  try {
    const u = new URL(request.url);
    return serveFont(u.pathname);
  } catch {
    return new Response('Bad request', { status: 400 });
  }
}

function registerProtocol(storeRef) {
  store = storeRef;
  const { protocol } = require('electron');
  protocol.handle('pigeonhole', makeHandler('default'));
  // the CJK font kit rides its own scheme on the same sessions
  try { protocol.handle('phfont', fontHandler); }
  catch (e) { console.error('[protocol] phfont attach failed:', e.message); }
}

function attachProtocolToSession(ses) {
  try { ses.protocol.handle('pigeonhole', makeHandler('partition')); }
  catch (e) { console.error('[protocol] attach failed:', e.message); }
  try { ses.protocol.handle('phfont', fontHandler); }
  catch (e) { console.error('[protocol] phfont attach failed:', e.message); }
}

module.exports = { registerProtocol, attachProtocolToSession };
