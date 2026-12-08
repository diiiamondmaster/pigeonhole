#!/usr/bin/env node
// v1.2.0-beta.9 E2E suite: sidebar proxy-health status dots.
// Boots the real app against the local fake pool exits and proves every tile
// quietly shows the state of its route:
//   H1  the health census (ph:pool-health / pool.health()) reports the
//       auto-assigned workspace as 'ok' with mode + country + latency
//   H2  a direct workspace is 'direct' in the census and carries the gray
//       dot with an honest tooltip
//   H3  the proxied workspace's tile carries the green dot, tooltip names
//       the exit quality ("Healthy exit")
//   H4  the amber shared-exit dot WINS over the health dot (one dot per
//       tile) and the tooltip carries both lines
//   H5  clearing the share brings the gray health dot back
//   H6  killing every fake exit turns the assigned workspace 'dead' in the
//       census and its dot red with the "finding a replacement" tooltip -
//       and nothing swaps it away to a lie (the pool is empty)
//   H7  reviving the fakes heals the route: back to 'ok' and green
//   H8  the census shape: every entry has a workspace id and a known state
import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
import { startPoolFakes } from './pool-fakes.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_PORT = 8189;
const CDP_PORT = 9243;
const CFG = '/tmp/dots-cfg';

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

let fakes = null;
let APP = null;
const ev = (fn, ...args) => APP.page.evaluate(fn, ...args);
const snap = async () => (await ev(() => window.pigeonhole.state()));

// poll a main-process census until a predicate holds
async function pollHealth(pred, timeoutMs = 30000) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await ev(() => window.pigeonhole.pool.health());
    if (pred(last)) return last;
    await sleep(700);
  }
  return last;
}
async function renderAndSettle() {
  const r = await ev(async () => {
    const sb = await import('/js/sidebar.js');
    sb.renderSidebar();
    await new Promise(r2 => setTimeout(r2, 1200));
    const tiles = [...document.querySelectorAll('#wsTiles .ws-tile')].map(t => {
      const d = t.querySelector('.ws-dup-dot'), h = t.querySelector('.ws-health-dot');
      return { ws: t.dataset.ws, dup: !!d, healthCls: h ? h.className.replace('ws-health-dot', '').trim() : '', title: t.title || '' };
    });
    return { tiles };
  });
  r.byId = (id) => (r.tiles || []).find(t => t.ws === id) || {};
  return r;
}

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
    PH_POOL_SUPERVISE_MS: '2000',
    XDG_CONFIG_HOME: CFG, DISPLAY: ':96', ELECTRON_ENABLE_LOGGING: '1',
    PH_UPDATE_DELAY: '999999'
  };
  const errLog = fs.createWriteStream(CFG + '-electron.log');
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
  const ws1 = first.id;

  // ============ H1: the health census reports the assigned exit ============
  {
    const hs = await pollHealth(list => list.some(h => h.wsId === ws1 && h.state === 'ok'));
    const h1 = (hs || []).find(h => h.wsId === ws1);
    check('H1: the auto-assigned workspace reads ok in the health census', !!h1 && h1.state === 'ok', JSON.stringify(hs));
    check('H1: the census carries mode, country and a latency hint', !!h1 && h1.mode === 'auto' && !!h1.country && h1.latencyMs != null, JSON.stringify(h1));
  }

  // ============ H2: a direct workspace = gray dot ============
  const ws2 = (await ev(async () => (await window.pigeonhole.workspaces.create({})).id));
  {
    await ev(async ([id]) => { await window.pigeonhole.workspaces.setProxyMode(id, 'direct'); }, [ws2]);
    await pollHealth(list => list.some(h => h.wsId === ws2 && h.state === 'direct'));
    const r = await renderAndSettle();
    const t2 = r.byId(ws2);
    check('H2: the direct workspace carries the gray health dot', !!t2 && t2.healthCls === 'direct', JSON.stringify(t2));
    check('H2: the tooltip says the traffic is direct', !!t2 && /Direct connection/.test(t2.title), t2 && t2.title);
    const t1 = r.byId(ws1);
    check('H2: the proxied tile still shows green next to it', !!t1 && t1.healthCls === 'ok', JSON.stringify(t1));
  }

  // ============ H3: the healthy tile names its exit quality ============
  {
    const t1 = (await renderAndSettle()).byId(ws1);
    check('H3: the healthy tile carries the green dot', !!t1 && t1.healthCls === 'ok', JSON.stringify(t1));
    check('H3: the tooltip names the healthy exit', !!t1 && /Healthy exit/.test(t1.title), t1 && t1.title);
  }

  // ============ H4: the amber shared-exit dot wins ============
  {
    const exitAddr = (await snap()).workspaces.find(w => w.id === ws1).proxy;
    const addr = `${exitAddr.scheme}://${exitAddr.host}:${exitAddr.port}`;
    await ev(async ([id, a]) => {
      const u = new URL(a);
      await window.pigeonhole.workspaces.setProxy(id, {
        enabled: true, scheme: u.protocol === 'socks5:' ? 'socks5' : 'http',
        host: u.hostname, port: Number(u.port),
        username: '', bypass: '<local>', mode: 'custom'
      });
    }, [ws2, addr]);
    await pollHealth(list => list.some(h => h.wsId === ws2 && (h.state === 'ok' || h.state === 'custom')));
    const r = await renderAndSettle();
    const dupCount = r.tiles.filter(t => t.dup).length;
    check('H4: both shared tiles carry the amber dot', dupCount === 2, 'dup dots=' + dupCount);
    const t1 = r.byId(ws1), t2 = r.byId(ws2);
    check('H4: the amber dot wins - no health dot on the shared tiles', !t1.healthCls && !t2.healthCls, JSON.stringify({ t1, t2 }));
    check('H4: the tooltip carries BOTH lines (share + health)', /Shared exit/.test(t1.title) && /Healthy exit/.test(t1.title), t1.title);
  }

  // ============ H5: clearing the share restores the health dots ============
  {
    await ev(async ([id]) => { await window.pigeonhole.workspaces.setProxyMode(id, 'direct'); }, [ws2]);
    await pollHealth(list => list.some(h => h.wsId === ws2 && h.state === 'direct'));
    const r = await renderAndSettle();
    const dupCount = r.tiles.filter(t => t.dup).length;
    check('H5: the amber dots are gone again', dupCount === 0, 'dup dots=' + dupCount);
    const t2 = r.byId(ws2);
    check('H5: the direct tile carries its gray dot again', !!t2 && t2.healthCls === 'direct', JSON.stringify(t2));
  }

  // ============ H6: every exit dies -> red healing dot ============
  {
    fakes.setSources({ geoSocks: [], geoHttp: [], plain: '' });   // the pool can find no replacement
    for (const n of ['nl', 'de', 'pl', 'us']) fakes.kill(n);
    const hs = await pollHealth(list => list.some(h => h.wsId === ws1 && h.state === 'dead'), 40000);
    const h1 = (hs || []).find(h => h.wsId === ws1);
    check('H6: with every exit dead the census reads dead', !!h1 && h1.state === 'dead', JSON.stringify(hs));
    const r = await renderAndSettle();
    const t1 = r.byId(ws1);
    check('H6: the dying tile carries the pulsing red dot', !!t1 && t1.healthCls === 'dead', JSON.stringify(t1));
    check('H6: the tooltip explains the pool is finding a replacement', !!t1 && /finding a replacement/.test(t1.title), t1 && t1.title);
    const still = (await snap()).workspaces.find(w => w.id === ws1).proxy;
    check('H6: nothing lied - the route stays on the dead exit (pool empty)', !!still && still.enabled && still.mode === 'auto', JSON.stringify(still));
  }

  // ============ H7: revive the fakes -> the route heals to green ============
  {
    fakes.resetSources();
    for (const n of ['nl', 'de', 'pl', 'us']) await fakes.restart(n);
    const hs = await pollHealth(list => list.some(h => h.wsId === ws1 && h.state === 'ok'), 40000);
    const h1 = (hs || []).find(h => h.wsId === ws1);
    check('H7: the census heals back to ok', !!h1 && h1.state === 'ok', JSON.stringify(hs));
    const r = await renderAndSettle();
    const t1 = r.byId(ws1);
    check('H7: the healed tile is green again', !!t1 && t1.healthCls === 'ok', JSON.stringify(t1));
  }

  // ============ H8: census shape sanity ============
  {
    const hs = await ev(() => window.pigeonhole.pool.health());
    const ok = Array.isArray(hs) && hs.every(h => typeof h.wsId === 'string' && ['direct', 'ok', 'custom', 'dead', 'unknown'].includes(h.state));
    check('H8: every census entry has a workspace id and a known state', ok, JSON.stringify(hs));
  }

  console.log(`\n==== dots suite: ${pass} passed, ${fail} failed ====`);
  APP.elec.kill('SIGTERM');
  fakes.close();
  process.exit(fail ? 1 : 0);
}

main().catch(e => {
  console.error('[suite] crashed:', e);
  try { APP?.elec.kill('SIGKILL'); } catch { }
  try { fakes?.close(); } catch { }
  process.exit(1);
});
