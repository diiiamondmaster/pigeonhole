#!/usr/bin/env node
// Minimal S1-only repro: boots the app (Device A) with LAN sync set up,
// spawns the exact peer from the beta10 suite, and polls for discovery.
// Usage: node scripts/test-s1-debug.mjs [seconds]   (default 35)
import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { chromium } from 'playwright';

const ROOT = process.env.S1_ROOT || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const APP_PORT = 8191;
const CDP_PORT = 9241;
const CFG = '/tmp/s1-cfg';
const PASS = 'lan-pass-10';
const PORT_A = 47971;
const SECONDS = Number(process.argv[2] || 35);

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

await new Promise(r => staticSrv.listen(APP_PORT, '127.0.0.1', r));
fs.rmSync(CFG, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });

const env = {
  ...process.env,
  PH_E2E: '1', PH_APP_URL: `http://127.0.0.1:${APP_PORT}/index.html`,
  PH_POOL_OFF: '1', XDG_CONFIG_HOME: CFG, DISPLAY: ':96', ELECTRON_ENABLE_LOGGING: '1',
  PH_UPDATE_DELAY: '999999', PH_LANDEBUG: '1'
};
const errLog = fs.createWriteStream('/tmp/s1-electron.log');
const elec = spawn(path.join(ROOT, 'node_modules/electron/dist/electron'),
  [ROOT, '--serve-dev', `--remote-debugging-port=${CDP_PORT}`, '--no-sandbox', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
  { env, stdio: ['ignore', 'ignore', 'pipe'] });
elec.stderr.on('data', d => errLog.write(d));
let browser = null;
const t0 = Date.now();
while (!browser) {
  try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`); }
  catch { if (Date.now() - t0 > 40000) throw new Error('electron never came up'); await sleep(400); }
}
let page = null;
while (!page) {
  for (const ctx of browser.contexts()) for (const p of ctx.pages()) if (p.url().startsWith(`http://127.0.0.1:${APP_PORT}`)) page = p;
  if (!page) await sleep(300);
}
await sleep(2000);
const ev = (fn, ...args) => page.evaluate(fn, ...args);

// Device A: set up sync exactly like the suite does
await ev(async ([port, pass]) => {
  await window.pigeonhole.lan.setup(pass, 'Device A');
  await window.pigeonhole.lan.setPort(port);
}, [PORT_A, PASS]);
console.log('[A] sync set up, waiting for beacons from Device B...');

// Device B: the exact peer the suite spawns
fs.rmSync('/tmp/s1b-cfg', { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
const peer = spawn(path.join(ROOT, 'node_modules/electron/dist/electron'),
  [path.join(ROOT, 'main', 'dev-lansync-peer.js'), '--peer-script=' + JSON.stringify([
    { at: 200, do: 'setup', pass: PASS, name: 'Device B', port: 47962 },
    { at: 900, do: 'create', name: 'B-Replaces-Everything' }
  ]), '--no-sandbox'],
  { env: { ...process.env, PH_E2E: '1', PH_POOL_OFF: '1', PH_NO_GPU: '1', XDG_CONFIG_HOME: '/tmp/s1b-cfg', DISPLAY: ':96', ELECTRON_ENABLE_LOGGING: '1', PH_LANDEBUG: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
const peerLog = fs.createWriteStream('/tmp/s1-peer.log');
peer.stdout.pipe(peerLog); peer.stderr.pipe(peerLog);

let devB = null;
const start = Date.now();
for (let i = 0; i < SECONDS && !devB; i++) {
  await sleep(1000);
  const st = await ev(() => window.pigeonhole.lan.status());
  if (i % 5 === 4) console.log(`[poll ${(i + 1)}s] devices:`, JSON.stringify((st.devices || []).map(d => ({ name: d.name, via: d.via, at: d.at }))));
  devB = (st.devices || []).find(d => d.name === 'Device B');
}
console.log(devB ? `[RESULT] DISCOVERED Device B via ${devB.via} after ${Math.round((Date.now() - start) / 1000)}s` : '[RESULT] NOT DISCOVERED');
console.log('[A log lansync lines]');
try { console.log(fs.readFileSync('/tmp/s1-electron.log', 'utf8').split('\n').filter(l => /lansync/i.test(l)).slice(-14).join('\n')); } catch { }

try { await ev(() => window.pigeonhole.lan.stopAll?.()); } catch { }
try { peer.kill('SIGKILL'); } catch { }
try { elec.kill('SIGKILL'); } catch { }
setTimeout(() => process.exit(devB ? 0 : 1), 800);
