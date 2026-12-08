#!/usr/bin/env node
// v1.2.0-beta.5 E2E suite: "seamless by default" - the reload complaints.
// Boots the real app against local fake pool exits (pool-fakes.mjs) and a
// local site, and proves the fixes for "I have to hit reload all the time":
//   H1  a dead exit heals itself: the failed page rotates the exit and
//       retries at its exact URL - no manual reload, no error page flash
//   H2  a failure while the exit is HEALTHY does not rotate anything (the
//       site is down, not the exit - the honest error page shows)
//   R1  reload-after-error: the reload button parses the failed URL back out
//       of the error page and recovers once the site answers again
//   D1  duplicated workspaces get ONE webview per tab (the shared-"undefined"
//       id bug made every cloned tab fight over a single webview)
//   N1  a proxy re-apply (the churn/wake recovery path) never reloads live
//       pages, even when the applied rules change
//   S1  a full sync FROM another device rebuilds the live chrome: no stale
//       containers keep running under the sidebar
//   T1  the new-tab Inbox tile points Atomic Mail identities at the app
//       (atomicmail.io/app), not the site root
import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
import { startPoolFakes } from './pool-fakes.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_PORT = 8186;
const CDP_PORT = 9239;
const CFG = '/tmp/b10-cfg';
const DEAD_PORT = 47777;   // nothing listens here until R1 opens it
const PASS = 'lan-pass-10';
const PORT_A = 47961;

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? '  [' + String(detail).slice(0, 300) + ']' : ''}`); }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const staticSrv = http.createServer((req, res) => {
  try {
    let rel = decodeURIComponent((req.url || '/').split('?')[0]);
    if (rel === '/') rel = '/index.html';
    const file = path.join(ROOT, 'app', path.normalize(rel));
    if (!file.startsWith(path.join(ROOT, 'app'))) { res.statusCode = 403; return res.end(); }
    res.setHeader('content-type', MIME[path.extname(file)] || 'application/octet-stream');
    res.end(fs.readFileSync(file));
  } catch { res.statusCode = 404; res.end('nf'); }
});

async function bootApp() {
  const env = {
    ...process.env,
    PH_E2E: '1', PH_APP_URL: `http://127.0.0.1:${APP_PORT}/index.html`,
    PH_POOL_SOURCES: fakes.sourcesEnv,
    PH_POOL_CHECK_URL: fakes.checkUrl,
    PH_POOL_TIER2_URL: fakes.traceUrl,
    PH_POOL_BULK_URL: fakes.bulkUrl,
    PH_POOL_GEO_URL: fakes.whoamiUrl,
    PH_POOL_BYPASS: '<-loopback>',
    PH_POOL_SUPERVISE_MS: '45000',
    XDG_CONFIG_HOME: CFG, DISPLAY: ':96', ELECTRON_ENABLE_LOGGING: '1',
    PH_UPDATE_DELAY: '999999', PH_LANDEBUG: '1'
  };
    const errLog = fs.createWriteStream(CFG + '-electron-' + (++suiteBootN) + '.log');
  const elec = spawn(path.join(ROOT, 'node_modules/electron/dist/electron'),
    [ROOT, '--serve-dev', `--remote-debugging-port=${CDP_PORT}`, '--no-sandbox', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
    { env, stdio: ['ignore', 'ignore', 'pipe'] });
  elec.stderr.on('data', d => errLog.write(d));
  const t0 = Date.now();
  let browser = null;
  while (!browser) {
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`); }
    catch { if (Date.now() - t0 > 40000) throw new Error('electron never came up'); await sleep(400); }
  }
  let page = null;
  while (!page) {
    for (const ctx of browser.contexts()) for (const p of ctx.pages()) if (p.url().startsWith(`http://127.0.0.1:${APP_PORT}`)) page = p;
    if (!page) await sleep(300);
  }
  await sleep(2500);
  return { page, elec, browser };
}

let fakes = null;
let APP = null;
let suiteBootN = 0;
const ev = (fn, ...args) => APP.page.evaluate(fn, ...args);
const snap = async () => (await ev(() => window.pigeonhole.state()));

async function guestPages() {
  const out = [];
  for (const ctx of APP.browser.contexts()) for (const p of ctx.pages()) out.push(p);
  return out;
}
async function guestText(needle) {
  for (const p of await guestPages()) {
    if (!/^http/.test(p.url()) || p.url().startsWith(`http://127.0.0.1:${APP_PORT}`)) continue;
    const t = await p.evaluate(() => document.body?.innerText || '').catch(() => '');
    if (t.includes(needle)) return true;
  }
  return false;
}

async function main() {
  fakes = await startPoolFakes();
  await new Promise(r => staticSrv.listen(APP_PORT, '127.0.0.1', r()));
  fs.rmSync(CFG, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  APP = await bootApp();
  console.log('[suite] app up');

  // wait for the first workspace to land its auto exit (NL 8301 = fastest)
  let ws = [];
  let first = null;
  for (let i = 0; i < 80 && !first; i++) {
    ws = (await snap()).workspaces;
    first = ws.find(w => w.proxy && w.proxy.enabled && w.proxy.mode === 'auto');
    if (!first) await sleep(500);
  }
  check('boot: the workspace auto-lands a pool exit', !!first, JSON.stringify(ws.map(w => w.proxy?.host + ':' + w.proxy?.port)));

  // ============ H1: dead exit heals, failed page retries itself ============
  console.log('\n== H1. dead exit -> rotate + auto-retry, no manual reload ==');
  await ev(async () => {
    const S = await import('/js/state.js'); const T = await import('/js/tabs.js');
    await S.refresh();
    const w = S.workspaces().find(x => x.proxy && x.proxy.port === 8301) || S.workspaces()[0];
    T.switchWorkspace(w.id);
  });
  // load a first page fine through NL, then kill NL and load another one
  await ev(async ([url]) => {
    const S = await import('/js/state.js'); const T = await import('/js/tabs.js');
    T.navigate(S.getActiveWsId(), url);
  }, [fakes.siteUrl('/h1-first.html')]);
  let firstOk = false;
  for (let i = 0; i < 30 && !firstOk; i++) { await sleep(300); firstOk = await guestText('pool-ok'); }
  check('H1: the first page loads through the exit', firstOk);

  fakes.kill('nl');   // the exit dies under us
  const navRes = await ev(async ([url]) => {
    const S = await import('/js/state.js'); const T = await import('/js/tabs.js');
    T.navigate(S.getActiveWsId(), url);
    return url;
  }, [fakes.siteUrl('/h1-second.html')]);
  let wsAfter = null, tabUrl = '';
  for (let i = 0; i < 60; i++) {
    await sleep(700);
    wsAfter = (await snap()).workspaces;
    const st = await ev(async () => {
      const S = await import('/js/state.js'); const T = await import('/js/tabs.js');
      return { url: (T.currentTab(S.getActiveWsId()) || {}).url || '' };
    });
    tabUrl = st.url;
    const rotatedAway = wsAfter.some(x => x.proxy && x.proxy.mode === 'auto' && x.proxy.port !== 8301);
    if (tabUrl === navRes && rotatedAway && await guestText('pool-ok')) break;
  }
  const activeWs = wsAfter && wsAfter.find(x => x.proxy && x.proxy.mode === 'auto');
  check('H1: the failed page retried itself at its exact URL (no error page)', tabUrl === navRes, JSON.stringify({ tabUrl, navRes }));
  check('H1: the exit rotated away from the dead one', !!(activeWs && activeWs.proxy.port !== 8301), JSON.stringify(activeWs && activeWs.proxy));
  check('H1: the retried page actually loads through the new exit', await guestText('pool-ok'));
  check('H1: the site answered through the new exit (transit log)', [...fakes.logs.de, ...fakes.logs.us, ...fakes.logs.pl].some(l => l.includes('h1-second')), JSON.stringify([...fakes.logs.de, ...fakes.logs.us].slice(-3)));

  // ============ H2: healthy exit + dead site -> NO rotation ============
  console.log('\n== H2. the site is down, not the exit -> no blind rotation ==');
  const portBefore = (await snap()).workspaces.find(w => w.proxy && w.proxy.mode === 'auto').proxy.port;
  await ev(async ([url]) => {
    const S = await import('/js/state.js'); const T = await import('/js/tabs.js');
    T.navigate(S.getActiveWsId(), url);
  }, [`http://127.0.0.1:${DEAD_PORT}/h2-dead-site.html`]);
  let errShown = false;
  for (let i = 0; i < 40 && !errShown; i++) {
    await sleep(500);
    errShown = await ev(async () => {
      const S = await import('/js/state.js'); const T = await import('/js/tabs.js');
      const wv = T.webviewOf(S.getActiveWsId());
      return /^pigeonhole:\/\/error\//i.test(wv.getURL() || '');
    });
  }
  check('H2: the honest error page shows for a site-side failure', errShown);
  const portAfter = (await snap()).workspaces.find(w => w.proxy && w.proxy.mode === 'auto').proxy.port;
  check('H2: the healthy exit was NOT rotated (probe-gated heal)', portBefore === portAfter, JSON.stringify({ portBefore, portAfter }));

  // ============ R1: reload button recovers once the site answers ============
  console.log('\n== R1. reload-after-error bounces back to the real target ==');
  const recovered = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html><html><body><h1 id="mk">r1-recovered</h1></body></html>');
  });
  await new Promise(r => recovered.listen(DEAD_PORT, '127.0.0.1', r()));
  await ev(async () => {
    const S = await import('/js/state.js'); const T = await import('/js/tabs.js');
    T.reload(S.getActiveWsId());
  });
  let r1 = false;
  for (let i = 0; i < 30 && !r1; i++) { await sleep(400); r1 = await guestText('r1-recovered'); }
  check('R1: reload on the error page parses the target back out and recovers', r1);
  try { recovered.close(); } catch { }

  // ============ D1: duplicated workspaces get one webview per tab ============
  console.log('\n== D1. duplicate-workspace tabs are independent ==');
  const dup = await ev(async ([url1, url2]) => {
    const S = await import('/js/state.js'); const T = await import('/js/tabs.js');
    await S.refresh();
    const src = S.workspaces().find(w => w.proxy && w.proxy.mode === 'auto');
    T.createTab(src.id, { url: url1, active: true });
    T.createTab(src.id, { url: url2, active: false });
    const d = await window.pigeonhole.workspaces.duplicate(src.id);
    await S.refresh();
    return { srcId: src.id, dupId: d.id };
  }, [fakes.siteUrl('/d1-a.html'), fakes.siteUrl('/d1-b.html')]);
  const d1 = await ev(async ([id]) => {
    const S = await import('/js/state.js'); const T = await import('/js/tabs.js');
    T.switchWorkspace(id);
    await new Promise(r => setTimeout(r, 1200));
    const st = await window.pigeonhole.state();
    const tabs = (st.tabs[id] || []).map(t => t.id);
    const views = document.querySelectorAll(`.ws-view[data-ws="${id}"] webview`).length;
    return { tabs, uniqueIds: new Set(tabs).size === tabs.length, views, noUndefined: !tabs.includes('undefined') };
  }, [dup.dupId]);
  check('D1: every cloned tab gets its own fresh id (no shared "undefined")', d1.noUndefined && d1.uniqueIds, JSON.stringify(d1));
  check('D1: one webview per tab mounts in the duplicate', d1.views === d1.tabs.length, JSON.stringify(d1));

  // ============ N1: proxy re-apply never reloads live pages ============
  console.log('\n== N1. churn-recovery re-apply does not reload pages ==');
  const n1res = await ev(async ([wsId]) => {
    const S = await import('/js/state.js'); const T = await import('/js/tabs.js');
    const wv = T.webviewOf(wsId);
    if (!wv) return { err: 'no webview' };
    await window.pigeonhole.workspaces.setProxy(wsId, { enabled: true, scheme: 'socks5', host: '127.0.0.1', port: 8302, bypass: 'none.example' });
    await new Promise(r => setTimeout(r, 700));
    await window.pigeonhole.workspaces.setProxy(wsId, { enabled: true, scheme: 'socks5', host: '127.0.0.1', port: 8302, bypass: 'other.example' });
    await new Promise(r => setTimeout(r, 1500));
    const loads = await wv.executeJavaScript('performance.getEntriesByType("navigation").length', false);
    return { loads };
  }, [dup.dupId]);
  check('N1: two rule-changing re-applies never reloaded the live page', n1res.loads === 1, JSON.stringify(n1res));

  // ============ T1: NTP Inbox tile for Atomic Mail ============
  console.log('\n== T1. the new-tab Inbox tile knows the Atomic Mail app ==');
  const t1 = await ev(async ([wsId]) => {
    const S = await import('/js/state.js'); const T = await import('/js/tabs.js');
    await window.pigeonhole.vault.setIdentity(wsId, { email: 'b10user@atomicmail.io', password: 'pw-123456', displayName: 'B Ten', provider: 'Atomic Mail' });
    await S.refresh();
    T.navigate(wsId, `pigeonhole://newtab?ws=${wsId}`);
    return true;
  }, [dup.dupId]);
  let ntpAction = null;
  for (let i = 0; i < 20 && !ntpAction; i++) {
    await sleep(500);
    for (const p of await guestPages()) {
      if (p.url().startsWith('pigeonhole://newtab')) {
        ntpAction = await p.evaluate(() => {
          const inbox = document.querySelector('.link.inbox');
          if (!inbox) return null;
          inbox.click();
          return window.__phAction || null;
        }).catch(() => null);
        if (ntpAction) break;
      }
    }
  }
  check('T1: the Inbox tile navigates Atomic Mail identities to the app', !!(t1 && ntpAction && ntpAction.type === 'navigate' && ntpAction.url === 'https://atomicmail.io/app'), JSON.stringify(ntpAction));

  // ============ S1: full sync rebuilds the live chrome ============
  console.log('\n== S1. Sync FROM replaces the visible chrome cleanly ==');
  await ev(async ([port, pass]) => {
    await window.pigeonhole.lan.setup(pass, 'Device A');
    await window.pigeonhole.lan.setPort(port);
  }, [PORT_A, PASS]);
  fs.rmSync('/tmp/b10b-cfg', { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  const peer = spawn(path.join(ROOT, 'node_modules/electron/dist/electron'),
    [path.join(ROOT, 'main', 'dev-lansync-peer.js'), '--peer-script=' + JSON.stringify([
      { at: 200, do: 'setup', pass: PASS, name: 'Device B', port: 47962 },
      { at: 900, do: 'create', name: 'B-Replaces-Everything' }
    ]), '--no-sandbox'],
    { env: { ...process.env, PH_E2E: '1', PH_POOL_OFF: '1', PH_NO_GPU: '1', XDG_CONFIG_HOME: '/tmp/b10b-cfg', DISPLAY: ':96', ELECTRON_ENABLE_LOGGING: '1', PH_LANDEBUG: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const peerLog = fs.createWriteStream('/tmp/b10b-peer.log');
  peer.stdout.pipe(peerLog); peer.stderr.pipe(peerLog);
  let devB = null;
  for (let i = 0; i < 25 && !devB; i++) {
    await sleep(1000);
    devB = ((await ev(() => window.pigeonhole.lan.status())).devices || []).find(d => d.name === 'Device B');
  }
  check('S1: the peer device is discovered', !!devB, JSON.stringify(devB));
  if (devB) {
    const beforeCount = (await snap()).workspaces.length;
    const beforeContainers = await ev(() => document.querySelectorAll('#wsViews .ws-view').length);
    // the designed flow: type the shared secret on the device card -> LINK.
    // (Unlinked devices never dial each other - the Sync buttons stay greyed
    // until the secret is typed; linking is what opens the line.)
    try { await ev(async ([id, secret]) => await window.pigeonhole.lan.link(id, secret), [devB.id, PASS]); } catch { }
    // let the connection settle, then rely on the transfer-verified sync
    // (the sync click itself now waits for the bundle/ack with a retry)
    let conn = null;
    for (let i = 0; i < 28 && conn !== 'connected'; i++) {
      await sleep(700);
      conn = await ev(async (devId) => {
        const d = ((await window.pigeonhole.lan.status()).devices || []).find(x => x.id === devId);
        return d ? d.state : null;
      }, devB.id);
    }
    check('S1: the peer connection settles', conn === 'connected', String(conn));
    let synced = false, syncErr = '';
    try { await ev(async ([id]) => await window.pigeonhole.lan.syncFrom(id), [devB.id]); synced = true; } catch (e) { syncErr = String(e.message || e).slice(0, 120); }
    check('S1: syncFrom resolves (transfer verified + acked)', synced, syncErr);
    // wait for B's state to actually LAND in the store first - the container
    // count alone can match the pre-sync state (2/2) and pass too early
    let landed = false;
    for (let i = 0; i < 30 && !landed; i++) {
      await sleep(1000);
      const st = await snap();
      landed = st.workspaces.length === 1 && st.workspaces.some(w => w.name === 'B-Replaces-Everything');
    }
    check('S1: B\'s state landed in the store', landed);
    let containers = -1, wsCount = -1, activeOk = false;
    for (let i = 0; i < 25; i++) {
      await sleep(1000);
      containers = await ev(() => document.querySelectorAll('#wsViews .ws-view').length);
      wsCount = (await snap()).workspaces.length;
      if (containers === wsCount && landed) break;
    }
    activeOk = await ev(async () => {
      const S = await import('/js/state.js');
      await S.refresh();
      return !!document.querySelector('.ws-view.active');
    });
    check('S1: the live chrome rebuilt - container count matches the store', containers === wsCount, JSON.stringify({ beforeContainers, containers, wsCount }));
    check('S1: exactly B\'s workspace remains, nothing else lingers', wsCount === 1 && beforeCount > 1, JSON.stringify({ beforeCount, wsCount }));
    check('S1: an active workspace view is showing', activeOk);
  }
  // ============ R2: relaunch restores an error-parked tab to its target ============
  console.log('\n== R2. relaunch restores error-parked tabs to the real page ==');
  const R2_PORT = 47778;
  await ev(async ([url]) => {
    const S = await import('/js/state.js'); const T = await import('/js/tabs.js');
    T.navigate(S.getActiveWsId(), url);
  }, [`http://127.0.0.1:${R2_PORT}/r2-parked.html`]);
  let parked = false, parkState = null, parkBody = '';
  for (let i = 0; i < 30 && !parked; i++) {
    await sleep(700);
    parkState = await ev(async () => {
      const S = await import('/js/state.js'); const T = await import('/js/tabs.js');
      const wv = T.webviewOf(S.getActiveWsId());
      const t = T.currentTab(S.getActiveWsId());
      return { url: wv ? wv.getURL() : '(no webview)', tabUrl: (t || {}).url || '', loading: !!(t || {}).loading };
    });
    parked = /^pigeonhole:\/\/error\//i.test(parkState.url || '');
    if (!parked && parkState.tabUrl === `http://127.0.0.1:${R2_PORT}/r2-parked.html` && !parkState.loading) {
      for (const p of await guestPages()) {
        if (p.url().includes('r2-parked') || p.url().startsWith('pigeonhole://error')) {
          parkBody = await p.evaluate(() => (document.body?.innerText || '').slice(0, 160)).catch(() => '');
          if (parkBody) break;
        }
      }
    }
  }
  check('R2: the tab parked on the error page', parked, JSON.stringify(parkState) + ' body=' + JSON.stringify(parkBody));
  await sleep(1800);   // let the debounced tab save land in the store
  // the target answers NOW: a restored tab must land on the real page, not
  // boot into a stale error screen and fail over again
  const r2srv = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html><html><body><h1 id="mk">r2-restored</h1></body></html>');
  });
  await new Promise(r => r2srv.listen(R2_PORT, '127.0.0.1', r()));
  try { APP.elec.kill('SIGTERM'); } catch { }
  await sleep(2500);
  APP = await bootApp();   // same CFG: a relaunch keeps the store + tabs
  let r2Landed = false;
  for (let i = 0; i < 30 && !r2Landed; i++) { await sleep(500); r2Landed = await guestText('r2-restored'); }
  const r2 = await ev(async ([url]) => {
    const S = await import('/js/state.js'); const T = await import('/js/tabs.js');
    await S.refresh();
    const wsId = S.getActiveWsId();
    return { url: (T.currentTab(wsId) || {}).url || '', target: url };
  }, [`http://127.0.0.1:${R2_PORT}/r2-parked.html`]);
  check('R2: after relaunch the tab restores to its REAL target (not the error page)', r2.url === r2.target && r2Landed, JSON.stringify({ url: r2.url, target: r2.target, landed: r2Landed }));
  try { r2srv.close(); } catch { }

  try { peer.kill('SIGKILL'); } catch { }
  try { APP.elec.kill('SIGKILL'); } catch { }
  fakes.close();
  console.log(`\n==== beta10 suite: ${pass} passed, ${fail} failed ====`);
  process.exit(fail ? 1 : 0);
}
main().catch(e => {
  console.error('suite crashed', e);
  try { APP && APP.elec.kill('SIGKILL'); } catch { }
  process.exit(1);
});
