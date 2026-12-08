#!/usr/bin/env node
// Russian-exit policy + exit-status notifier E2E (run 11B, v1.3.0-beta.7).
// Boots the real app against the fake proxy-pool infrastructure:
//   R1  RU exits never enter the verified pool (admission blacklist)
//   R2  a connect-and-drop candidate (dead tunnel) costs nothing: the app
//       survives, the candidate is not verified, and NOTHING lands in the
//       main-error log (the ERR_TUNNEL_CONNECTION_FAILED dialogs are gone)
//   R3  a workspace holding a blocked-country exit gets it retired by the
//       supervisor and the renderer shows the "Exit retired" toast
//   R4  killing the live exit triggers the automatic replacement AND the
//       "Exit replaced automatically" toast (the exit status notifier)
//   R5  a background workspace's rotation ALSO notifies (owner complaint:
//       background swaps were invisible) - the toast names the workspace
//   R6  tripwires (source): the blacklist default is RU, loadCache filters
//       restored entries, sweep retires blocked exits with reason 'blocked'
import http from 'http';
import net from 'net';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { chromium } from 'playwright';
import { startPoolFakes } from './pool-fakes.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_PORT = 8187;
const CDP_PORT = 9263;
const CFG = '/tmp/rupool-cfg';

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? '  [' + String(detail).slice(0, 300) + ']' : ''}`); }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// serve the app dir to the chrome renderer
const srv = http.createServer((req, res) => {
  try {
    const rel = decodeURIComponent((req.url || '/').split('?')[0]);
    const file = rel === '/' ? 'index.html' : path.join(ROOT, 'app', path.normalize(rel));
    if (!file.startsWith(path.join(ROOT, 'app'))) { res.statusCode = 403; return res.end(); }
    res.setHeader('content-type', { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(file)] || 'application/octet-stream');
    res.end(fs.readFileSync(file));
  } catch { res.statusCode = 404; res.end('nf'); }
});

// the tunnel killer: accepts every TCP connection, then drops it on the
// floor - the candidate that produces ERR_TUNNEL_CONNECTION_FAILED-style
// probe failures
const killer = net.createServer(sock => { try { sock.destroy(); } catch { } });

async function bootApp(env) {
  fs.rmSync(CFG, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  const elec = spawn(path.join(ROOT, 'node_modules/electron/dist/electron'),
    [ROOT, '--serve-dev', `--remote-debugging-port=${CDP_PORT}`, '--no-sandbox', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
    { env, stdio: ['ignore', 'ignore', 'ignore'] });
  const t0 = Date.now();
  let browser = null;
  while (!browser) {
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`); }
    catch { if (Date.now() - t0 > 50000) { try { elec.kill('SIGKILL'); } catch { } throw new Error('electron never came up'); } await sleep(400); }
  }
  let page = null;
  const t1 = Date.now();
  while (!page) {
    for (const ctx of browser.contexts()) for (const p of ctx.pages()) if (p.url().startsWith(`http://127.0.0.1:${APP_PORT}`)) page = p;
    if (!page) { if (Date.now() - t1 > 30000) break; await sleep(300); }
  }
  await page.waitForTimeout(3000);
  return { browser, page, elec };
}

async function main() {
  await new Promise(r => srv.listen(APP_PORT, '127.0.0.1', () => r()));
  await new Promise(r => killer.listen(8312, '127.0.0.1', () => r()));
  const fakes = await startPoolFakes({ extraFakes: [{ name: 'ru', port: 8311, delay: 0 }] });
  // sources: NL/DE alive socks, RU alive socks (must be refused by policy),
  // the tunnel killer as an "XX" socks candidate (must fail, never verified),
  // plus the standard HTTP fakes
  fakes.setSources({
    geoSocks: [
      { ip: '127.0.0.1', port: 8301, country: 'NL' },
      { ip: '127.0.0.1', port: 8302, country: 'DE' },
      { ip: '127.0.0.1', port: 8311, country: 'RU' },
      { ip: '127.0.0.1', port: 8312, country: 'XX' }
    ]
  });
  const env = {
    ...process.env,
    PH_E2E: '1', PH_APP_URL: `http://127.0.0.1:${APP_PORT}/index.html`,
    XDG_CONFIG_HOME: CFG, DISPLAY: process.env.DISPLAY || ':96', ELECTRON_ENABLE_LOGGING: '1',
    PH_POOL_SOURCES: fakes.sourcesEnv,
    PH_POOL_CHECK_URL: fakes.checkUrl,
    PH_POOL_TIER2_URL: fakes.traceUrl,
    PH_POOL_BULK_URL: fakes.bulkUrl,
    PH_POOL_GEO_URL: fakes.whoamiUrl,
    PH_POOL_SUPERVISE_MS: '2500',
    PH_POOL_SWAP_COOLDOWN_MS: '200'
  };
  const { page, elec } = await bootApp(env);
  let exited = false;
  elec.on('exit', () => { exited = true; });
  const ev = (fn, ...args) => page.evaluate(fn, ...args);

  // grow to 3 workspaces (migrate/auto-assign hands out pool exits)
  await ev(async () => {
    const ph = window.pigeonhole;
    while ((await ph.state()).workspaces.length < 3) await ph.workspaces.create({});
    const st = await import('/js/state.js');
    await st.refresh();
  });
  const st1 = await ev(async () => await window.pigeonhole.state());

  // R1: refresh the pool - RU never verified, killer never verified
  const poolSt = await ev(async () => await window.pigeonhole.pool.refresh().then(() => window.pigeonhole.pool.status()));
  const verified = (poolSt && poolSt.verified) || 0;
  const best = poolSt && poolSt.best;
  const regs = (poolSt && poolSt.regions) || [];
  check('R0 the pool verified live fake exits', Number(verified) >= 2, JSON.stringify({ verified, best: best && `${best.ip}:${best.port}/${best.country}` }));
  check('R1 no RU exit is verified (admission blacklist)', !(poolSt && poolSt.best && poolSt.best.country === 'RU') && !regs.some(r => r.country === 'RU'),
    JSON.stringify({ bestC: best && best.country, regs }));
  // deeper: no RU anywhere in the assignable pool - query via regions table
  const ruRow = regs.find(r => r.country === 'RU');
  check('R1b the regions table has no RU row', !ruRow, JSON.stringify(regs));

  // R2: app alive after probing the tunnel killer; main-error log stays empty
  await sleep(4000);   // let a sweep pass over the pool + killer traces
  let errLog = null;
  try { errLog = fs.readFileSync(path.join(CFG, 'pigeonhole', 'pigeonhole-main-errors.log'), 'utf8'); } catch { }
  check('R2 the app survived the tunnel-killer probes', exited === false);
  check('R2b nothing reached the main-error log (no dialogs, no crashes)', !errLog || errLog.trim() === '', String(errLog).slice(0, 300));

  // R3: hand a workspace a blocked-country exit; the supervisor retires it
  // and the renderer toast shows "Exit retired"
  const wsForRu = st1.workspaces[1] || st1.workspaces[0];
  await ev(async (wsId) => {
    await window.pigeonhole.workspaces.setProxy(wsId, { enabled: true, scheme: 'socks5', host: '127.0.0.1', port: 8311, mode: 'auto', country: 'RU' });
  }, wsForRu.id);
  let ruToast = null;
  const t0 = Date.now();
  while (!ruToast && Date.now() - t0 < 25000) {
    await sleep(700);
    ruToast = await ev(() => {
      for (const t of document.querySelectorAll('.toast')) if ((t.textContent || '').includes('Exit retired')) return t.textContent;
      return null;
    }).catch(() => null);
  }
  check('R3 blocked-country exit retired with a toast', !!ruToast, String(ruToast).slice(0, 240));
  const ruState = await ev(async (wsId) => {
    const st = await window.pigeonhole.state();
    const w = st.workspaces.find(x => x.id === wsId);
    return w && w.proxy ? `${w.proxy.host}:${w.proxy.port} ${w.proxy.country}` : 'none';
  }, wsForRu.id);
  check('R3b the workspace now runs a non-RU exit', !/RU$/.test(String(ruState)), String(ruState));

  // R4: kill the NL exit; its holder gets an automatic replacement toast
  const st2 = await ev(async () => await window.pigeonhole.state());
  const holder = st2.workspaces.find(w => w.proxy && w.proxy.host === '127.0.0.1' && w.proxy.port === 8301) || st2.workspaces.find(w => w.proxy && w.proxy.enabled);
  fakes.kill('nl');
  let deadToast = null;
  const t2 = Date.now();
  while (!deadToast && Date.now() - t2 < 30000) {
    await sleep(700);
    deadToast = await ev(() => {
      for (const t of document.querySelectorAll('.toast')) if ((t.textContent || '').includes('Exit replaced automatically')) return t.textContent;
      return null;
    }).catch(() => null);
  }
  check('R4 dead exit replaced with a toast (the exit status notifier)', !!deadToast, String(deadToast).slice(0, 240));
  if (holder) {
    const after = await ev(async (wsId) => {
      const st = await window.pigeonhole.state();
      const w = st.workspaces.find(x => x.id === wsId);
      return w && w.proxy ? `${w.proxy.host}:${w.proxy.port}` : 'none';
    }, holder.id);
    check('R4b the dead NL exit is gone from its workspace', !/:8301$/.test(String(after)), String(after));
  }

  // R5: a BACKGROUND workspace rotation also notifies (names the workspace)
  // ws0 stays active; rotate ws1 (a background one) by killing its exit
  const st3 = await ev(async () => await window.pigeonhole.state());
  const bgWs = st3.workspaces.find(w => w.id !== (st3.ui && st3.ui.activeWsId) && w.proxy && w.proxy.enabled && w.proxy.host === '127.0.0.1' && w.proxy.port !== 8301);
  if (bgWs) {
    fakes.kill(bgWs.proxy.port === 8302 ? 'de' : bgWs.proxy.port === 8303 ? 'us' : bgWs.proxy.port === 8304 ? 'pl' : 'nl');
    let bgToast = null;
    const t3 = Date.now();
    while (!bgToast && Date.now() - t3 < 30000) {
      await sleep(700);
      bgToast = await ev(() => {
        for (const t of document.querySelectorAll('.toast')) if ((t.textContent || '').includes('Workspace ') && /Exit/.test(t.textContent || '')) return t.textContent;
        return null;
      }).catch(() => null);
    }
    check('R5 a background workspace rotation notifies (named toast)', !!bgToast, String(bgToast).slice(0, 240));
  } else {
    check('R5 a background workspace rotation notifies (named toast)', false, 'no background proxied workspace found');
  }

  // R6: source tripwires
  const pp = fs.readFileSync(path.join(ROOT, 'main/proxypool.js'), 'utf8');
  check('R6 blacklist default is RU', pp.includes("const DEFAULT_BLOCKED = 'RU'"));
  check('R6b loadCache filters restored entries', /if \(Array\.isArray\(raw\.verified\)\) st\.verified = raw\.verified\.filter\(v => !blockedCountry\(v\.country\)\)/.test(pp));
  check('R6c sweep retires blocked exits with reason \'blocked\'', pp.includes("retired ? 'blocked' : 'dead'"));
  check('R6d the renderer handles the blocked reason', fs.readFileSync(path.join(ROOT, 'app/js/main.js'), 'utf8').includes("payload.reason === 'blocked'"));
  check('R6e the app stayed alive through all rotations', exited === false);

  console.log(`\n== rupool suite: ${pass} passed, ${fail} failed ==`);
  fakes.close();
  try { killer.close(); } catch { }
  try { elec.kill('SIGKILL'); } catch { }
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error('CRASH:', e); process.exit(2); });
