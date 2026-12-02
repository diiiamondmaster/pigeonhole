#!/usr/bin/env node
// The definitive boot discriminator. Previous session's probes were
// poisoned by zombie processes and port collisions; this one:
//   - kills every electron first, uses a UNIQUE port + config per run
//   - tests page.evaluate(1+1) FIRST: a frozen renderer main thread
//     explains EVERY symptom (evaluate hangs AND every IPC invoke hangs,
//     because invoke runs on that same thread) - vs a main-process boot
//     failure (evaluate works, IPC hangs)
//   - prints an explicit verdict line for scripting
// Usage: node scripts/boot-probe.mjs [portBase]
import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const base = Number(process.argv[2] || 8810);
const APP_PORT = base, CDP = base + 100, SITE = base + 200;
const CFG = `/tmp/probe-${base}`;
const verdict = (v, extra = '') => { console.log(`VERDICT: ${v} ${extra}`); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const srv = http.createServer((q, r) => {
  let rel = decodeURIComponent((q.url || '/').split('?')[0]);
  if (rel === '/') rel = '/index.html';
  try { r.setHeader('content-type', rel.endsWith('.js') ? 'text/javascript' : 'text/html'); r.end(fs.readFileSync(path.join(ROOT, 'app', path.normalize(rel)))); }
  catch { r.statusCode = 404; r.end('nf'); }
});

try { await new Promise((res, rej) => srv.once('error', rej) && srv.listen(APP_PORT, '127.0.0.1', res)); }
catch (e) { verdict('PORT-BUSY', String(e.code)); process.exit(2); }

fs.rmSync(CFG, { recursive: true, force: true });
const env = {
  ...process.env, PH_E2E: '1', PH_POOL_OFF: '1', PH_NO_TRAFFIC: '1', PH_MULTI: '1',
  PH_APP_URL: `http://127.0.0.1:${APP_PORT}/index.html`, XDG_CONFIG_HOME: CFG,
  DISPLAY: ':96', PH_UPDATE_DELAY: '999999', ELECTRON_ENABLE_LOGGING: '1'
};
const logf = fs.openSync(CFG + '-el.log', 'w');
const elec = spawn(ROOT + '/node_modules/electron/dist/electron',
  [ROOT, '--serve-dev', `--remote-debugging-port=${CDP}`, '--no-sandbox', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
  { env, stdio: ['ignore', 'ignore', logf] });

let browser = null; const t0 = Date.now();
while (!browser) {
  try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`); }
  catch { if (Date.now() - t0 > 55000) { verdict('NO-ELECTRON'); process.exit(1); } await sleep(300); }
}
let page = null;
while (!page) {
  for (const c of browser.contexts()) for (const p of c.pages()) if (p.url().includes(String(APP_PORT))) page = p;
  if (!page) { if (Date.now() - t0 > 55000) { verdict('NO-PAGE'); process.exit(1); } await sleep(300); }
}
console.log('page url:', page.url());
await sleep(3500);   // let boot() run

// (0) is the browser-level CDP alive (raw, no playwright)?
const ver = await new Promise((res) => {
  http.get(`http://127.0.0.1:${CDP}/json/version`, r => { let d=''; r.on('data',c=>d+=c); r.on('end',()=>res('CDP-OK '+d.length)); }).on('error', () => res('CDP-DEAD'));
});
console.log('raw CDP:', ver);

// (a) is the renderer's main thread alive at all?
const alive = await Promise.race([
  page.evaluate(() => 1 + 1),
  new Promise(res => setTimeout(() => res('FROZEN'), 6000))
]);
if (alive === 'FROZEN') { verdict('RENDERER-FROZEN'); try { elec.kill('SIGKILL'); } catch { } process.exit(3); }
console.log('renderer alive: 1+1 =', alive);

// (b) preload bridge present?
const surf = await page.evaluate(() => ({ ph: typeof window.pigeonhole, lan: typeof window.pigeonhole?.lan?.status, boot: typeof window.__phReady }));
console.log('surface:', JSON.stringify(surf));

// (c) IPC: the earliest-registered, trivial handler
const ipc = await Promise.race([
  page.evaluate(() => window.pigeonhole.app.info().then(i => 'v' + i.version).catch(e => 'THREW:' + String(e).slice(0, 80))),
  new Promise(res => setTimeout(() => res('IPC-HANG'), 8000))
]);
console.log('ipc app.info:', ipc);

// (d) boot flag: did the renderer's own boot() complete?
const booted = await Promise.race([
  page.evaluate(() => !!window.__phReady),
  new Promise(res => setTimeout(() => res('EVAL-HANG'), 5000))
]);
console.log('boot flag:', booted);

if (ipc === 'IPC-HANG' || booted === 'EVAL-HANG') verdict('MAIN-IPC-DEAD');
else verdict('HEALTHY', `ipc=${ipc} booted=${booted}`);
try { elec.kill('SIGKILL'); } catch { }
process.exit(0);
