#!/usr/bin/env node
// Per-workspace user-agent override E2E (the 1.3.0 line). Boots the real app,
// then verifies - against a local echo page that reports BOTH the HTTP
// User-Agent header the server received and navigator.userAgent:
//   U1  a fresh workspace record carries an empty userAgent (default identity)
//   U2  the default guest page sends the stock Electron/Chromium identity
//   U3  setUserAgent rejects a non-string loudly
//   U4  set via the bridge saves the exact string into the state
//   U5  the open tab reloads live and sends the override (header + navigator)
//   U6  a fresh navigation in the same workspace keeps the override (session-level)
//   U7  a second workspace is unaffected (isolation)
//   U8  back in the first workspace the override still applies
//   U9  control characters are stripped and whitespace trimmed
//   U10 the override is capped at 500 characters
//   U11 clearing ('') restores the default identity live
//   U12 the value lands in the store file on disk
//   U13 the workspace settings modal shows the User agent section, prefilled
//   U14 saving the modal applies the new identity live (reload carries it)
//   U15 the modal's Reset button returns the workspace to the default identity
//   U16 the modal carries the honest hint + a Reset affordance
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_PORT = 8192;
const SITE_PORT = 8193;
const CDP_PORT = 9242;
const CFG = '/tmp/ua-cfg';
const APP_URL = `http://127.0.0.1:${APP_PORT}`;
const SITE_URL = `http://127.0.0.1:${SITE_PORT}`;
const UA_A = 'PigeonholeE2E-A/1.3.0 (ua-override-test)';
const UA_B = 'PigeonholeE2E-B/1.3.0 (persistence-check)';
const UA_C = 'PigeonholeE2E-C/1.3.0 (saved-from-modal)';

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? '  [' + String(detail).slice(0, 300) + ']' : ''}`); }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// the echo page: the server embeds the HTTP header UA it received, the script
// records what the page-side JS identity says - both must match the override.
const pageFor = (uaHeader) => `<!doctype html><html><body>
<h1 id="mk">ua-target</h1>
<div id="hdr" data-ua="${uaHeader || ''}">${uaHeader || ''}</div>
<script>window.__navUA = navigator.userAgent;</script>
</body></html>`;

function startSite() {
  return http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    // without this Chromium heuristic-caches the echo page and a same-URL
    // reload replays the CACHED identity text - the override would look dead
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    res.end(pageFor(req.headers['user-agent'] || ''));
  });
}

const staticSrv = (dir) => http.createServer((req, res) => {
  try {
    let rel = decodeURIComponent((req.url || '/').split('?')[0]);
    if (rel === '/') rel = '/index.html';
    const file = path.join(dir, path.normalize(rel));
    if (!file.startsWith(dir)) { res.statusCode = 403; return res.end(); }
    res.setHeader('content-type', { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(file)] || 'application/octet-stream');
    res.end(fs.readFileSync(file));
  } catch { res.statusCode = 404; res.end('nf'); }
});

async function bootApp() {
  fs.rmSync(CFG, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  const env = {
    ...process.env,
    PH_E2E: '1', PH_POOL_OFF: '1', PH_APP_URL: `${APP_URL}/index.html`,
    XDG_CONFIG_HOME: CFG, DISPLAY: process.env.DISPLAY || ':96', ELECTRON_ENABLE_LOGGING: '1'
  };
  const elec = spawn(path.join(ROOT, 'node_modules/electron/dist/electron'),
    [ROOT, '--serve-dev', `--remote-debugging-port=${CDP_PORT}`, '--no-sandbox', '--enable-unsafe-swiftshader'],
    { env, stdio: ['ignore', 'ignore', 'ignore'] });
  const t0 = Date.now();
  let browser = null;
  while (!browser) {
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`); }
    catch { if (Date.now() - t0 > 40000) throw new Error('electron never came up'); await sleep(400); }
  }
  let page = null;
  while (!page) {
    for (const ctx of browser.contexts()) for (const p of ctx.pages()) if (p.url().startsWith(APP_URL)) page = p;
    if (!page) await sleep(300);
  }
  await page.waitForTimeout(2200);
  return { browser, page, elec };
}

// one-shot read of a guest page's identity report
async function grabGuest(browser, urlPart) {
  for (const ctx of browser.contexts()) for (const p of ctx.pages()) {
    if (!p.url().includes(urlPart)) continue;
    return await p.evaluate(() => ({
      hdr: (document.querySelector('#hdr') || {}).textContent || '',
      nav: window.__navUA || ''
    })).catch(() => ({ hdr: '', nav: '' }));
  }
  return { hdr: '', nav: '' };
}

// wait until a guest page at urlPart reports the wanted UA in #hdr
async function waitGuestUA(browser, urlPart, want, timeout = 9000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const got = await grabGuest(browser, urlPart);
    if (got.hdr && (want === undefined ? true : (got.hdr === want && got.nav === want))) return { ...got, ok: true };
    await sleep(300);
  }
  return { hdr: '', nav: '', ok: false };
}

async function main() {
  await new Promise(r => staticSrv(path.join(ROOT, 'app')).listen(APP_PORT, '127.0.0.1', () => r()));
  const site = startSite();
  await new Promise(r => site.listen(SITE_PORT, '127.0.0.1', () => r()));
  const { browser, page, elec } = await bootApp();
  const call = (fn, ...args) => page.evaluate(`(${fn})(${args.map(a => JSON.stringify(a)).join(',')})`);
  // create a REAL tab (the tab model keeps the url, so the ua-applied
  // auto-reload lands back on the echo page)
  const openTab = (wsId, urlPart) => call(async ([w, u]) => {
    const T = await import('/js/tabs.js');
    T.switchWorkspace(w, { fromBoot: true });
    await new Promise(r => setTimeout(r, 400));
    T.createTab(w, { url: u });
  }, [wsId, `${SITE_URL}/ua-target?${urlPart}`]);

  const ws1 = await call(() => window.pigeonhole.state().then(s => s.workspaces[0].id));

  // ---------- U1/U2: the default identity ----------
  console.log('\n== U1/U2. default identity ==');
  const w0 = await call(async (id) => (await window.pigeonhole.state()).workspaces.find(w => w.id === id), ws1);
  check('U1: fresh workspace record carries an empty userAgent', w0.userAgent === '', JSON.stringify(w0.userAgent));
  await openTab(ws1, 'ws=first');
  const defUA = await waitGuestUA(browser, 'ws=first');
  check('U2: default page sends the stock Electron/Chromium identity', /Electron/.test(defUA.hdr) && /Chrome\//.test(defUA.hdr) && defUA.hdr === defUA.nav, JSON.stringify(defUA).slice(0, 120));

  // ---------- U3-U6: set + live apply ----------
  console.log('\n== U3-U6. set the override ==');
  let rejected = false, msg = '';
  try { await call((id) => window.pigeonhole.workspaces.setUserAgent(id, 12345), ws1); }
  catch (e) { rejected = true; msg = String(e.message || e); }
  check('U3: a non-string user agent is rejected loudly', rejected && /user agent must be a string/.test(msg), msg.slice(0, 120));
  const savedA = await call((id, v) => window.pigeonhole.workspaces.setUserAgent(id, v), ws1, UA_A);
  check('U4: set via the bridge returns the exact string', savedA === UA_A, JSON.stringify(savedA));
  const wA = await call(async (id) => (await window.pigeonhole.state()).workspaces.find(w => w.id === id), ws1);
  check('U4: state carries the override', wA.userAgent === UA_A, JSON.stringify(wA.userAgent));
  const live = await waitGuestUA(browser, 'ws=first', UA_A);
  check('U5: the open tab reloads and sends the override (header + navigator)', live.ok, JSON.stringify(live).slice(0, 120));
  await openTab(ws1, 'ws=again');
  const again = await waitGuestUA(browser, 'ws=again', UA_A);
  check('U6: a fresh navigation in the same workspace keeps the override', again.ok, JSON.stringify(again).slice(0, 120));

  // ---------- U7/U8: isolation between workspaces ----------
  console.log('\n== U7/U8. isolation ==');
  const ws2 = await call(() => window.pigeonhole.workspaces.create().then(w => w.id));
  await openTab(ws2, 'ws=second');
  const secondUA = await waitGuestUA(browser, 'ws=second');
  check('U7: the second workspace still sends the default identity', /Electron/.test(secondUA.hdr) && secondUA.hdr !== UA_A, JSON.stringify(secondUA).slice(0, 120));
  await openTab(ws1, 'ws=back');
  const back = await waitGuestUA(browser, 'ws=back', UA_A);
  check('U8: back in the first workspace the override still applies', back.ok, JSON.stringify(back).slice(0, 120));

  // ---------- U9-U11: sanitize, cap, clear ----------
  console.log('\n== U9-U11. sanitize, cap, clear ==');
  const trimmed = await call((id, v) => window.pigeonhole.workspaces.setUserAgent(id, v), ws1, '  X\r\nY\u0000Z  ');
  check('U9: control characters stripped + whitespace trimmed', trimmed === 'XYZ', JSON.stringify(trimmed));
  const capped = await call((id, v) => window.pigeonhole.workspaces.setUserAgent(id, v), ws1, 'A'.repeat(600));
  check('U10: the override is capped at 500 characters', typeof capped === 'string' && capped.length === 500, String(capped ? capped.length : capped));
  await call((id) => window.pigeonhole.workspaces.setUserAgent(id, ''), ws1);
  await openTab(ws1, 'ws=cleared');
  const clearedUA = await waitGuestUA(browser, 'ws=cleared');
  check('U11: clearing restores the default identity live', /Electron/.test(clearedUA.hdr) && clearedUA.hdr === clearedUA.nav, JSON.stringify(clearedUA).slice(0, 120));

  // ---------- U12: the value lands on disk ----------
  console.log('\n== U12. persistence ==');
  await call((id, v) => window.pigeonhole.workspaces.setUserAgent(id, v), ws1, UA_B);
  await sleep(1400);   // the store writes debounced (350ms)
  let onDisk = null;
  const findStore = (dir) => {
    const out = [];
    const walk = (d) => {
      for (const f of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, f.name);
        if (f.isDirectory()) walk(p); else if (f.name === 'pigeonhole-store.json') out.push(p);
      }
    };
    try { walk(dir); } catch { }
    return out;
  };
  for (const f of findStore(CFG)) {
    try {
      const j = JSON.parse(fs.readFileSync(f, 'utf8'));
      const w = (j.workspaces || []).find(x => x.id === ws1);
      if (w) onDisk = w.userAgent;
    } catch { }
  }
  check('U12: the override is persisted to the store file', onDisk === UA_B, JSON.stringify(onDisk));

  // ---------- U13-U16: the workspace settings modal ----------
  console.log('\n== U13-U16. the modal ==');
  const modalInfo = await call(async (id) => {
    const M = await import('/js/modals.js');
    await M.wsSettingsModal(id);
    await new Promise(r => setTimeout(r, 700));
    const h3s = [...document.querySelectorAll('#modalRoot .section h3')].map(h => h.textContent);
    const uaIn = [...document.querySelectorAll('#modalRoot input.mono')].find(i => (i.placeholder || '').startsWith('empty = the default Chromium identity'));
    const reset = [...document.querySelectorAll('#modalRoot button')].find(b => b.textContent === 'Reset to default');
    const hint = [...document.querySelectorAll('#modalRoot .hint')].find(h => /Applies on Save/.test(h.textContent || ''));
    return { h3s, prefill: uaIn ? uaIn.value : null, hasReset: !!reset, hasHint: !!hint };
  }, ws1);
  check('U13: the modal shows a User agent section', (modalInfo.h3s || []).includes('User agent'), JSON.stringify(modalInfo.h3s));
  check('U13: the input is prefilled with the saved override', modalInfo.prefill === UA_B, JSON.stringify(modalInfo.prefill));
  check('U16: the section carries the honest hint', modalInfo.hasHint === true);
  check('U16: the section carries a Reset affordance', modalInfo.hasReset === true);

  // U14: type a new value and Save - the open tab reloads carrying it
  await call(async ([id, v]) => {
    const uaIn = [...document.querySelectorAll('#modalRoot input.mono')].find(i => (i.placeholder || '').startsWith('empty = the default Chromium identity'));
    uaIn.value = v;
    const save = [...document.querySelectorAll('#modalRoot .modal-foot button')].find(b => b.textContent === 'Save');
    save.click();
  }, [ws1, UA_C]);
  const modalApplied = await waitGuestUA(browser, 'ws=cleared', UA_C);
  check('U14: saving the modal applies the new identity live', modalApplied.ok, JSON.stringify(modalApplied).slice(0, 120));
  const wC = await call(async (id) => (await window.pigeonhole.state()).workspaces.find(w => w.id === id), ws1);
  check('U14: the state carries the modal-saved value', wC.userAgent === UA_C, JSON.stringify(wC.userAgent));

  // U15: reopen, Reset - back to the default identity
  const afterReset = await call(async (id) => {
    const M = await import('/js/modals.js');
    await M.wsSettingsModal(id);
    await new Promise(r => setTimeout(r, 600));
    const reset = [...document.querySelectorAll('#modalRoot button')].find(b => b.textContent === 'Reset to default');
    reset.click();
    await new Promise(r => setTimeout(r, 900));
    return (await window.pigeonhole.state()).workspaces.find(w => w.id === id).userAgent;
  }, ws1);
  check('U15: the Reset button clears the override in the state', afterReset === '', JSON.stringify(afterReset));
  await openTab(ws1, 'ws=reset');
  const resetVal = await waitGuestUA(browser, 'ws=reset');
  check('U15: after Reset the workspace sends the default identity again', /Electron/.test(resetVal.hdr) && resetVal.hdr === resetVal.nav, JSON.stringify(resetVal).slice(0, 120));

  console.log(`\n==== ua suite: ${pass} passed, ${fail} failed ====`);
  elec.kill('SIGKILL');
  site.close();
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('suite crashed:', e); process.exit(2); });
