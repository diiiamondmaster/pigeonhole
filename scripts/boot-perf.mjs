#!/usr/bin/env node
// Boot performance probe: boots the app with PH_BOOT_TRACE=1 and parses the
// [boot] phase timeline the main process prints (gated behind the env var -
// production ships zero trace output). Prints per-phase costs and the total
// time from main-process entry to the chrome's first paint (ready-to-show).
// Usage: node scripts/boot-perf.mjs [portBase] [runs]
//   runs default 3; prints a per-run table plus a median of time-to-paint.
import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const base = Number(process.argv[2] || 8860);
const RUNS = Math.max(1, Number(process.argv[3] || 3));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function oneRun(portBase) {
  const APP_PORT = portBase, CDP = portBase + 100, SITE = portBase + 200;
  const CFG = `/tmp/bootperf-${portBase}`;
  const srv = http.createServer((q, r) => {
    let rel = decodeURIComponent((q.url || '/').split('?')[0]);
    if (rel === '/') rel = '/index.html';
    try { r.setHeader('content-type', rel.endsWith('.js') ? 'text/javascript' : 'text/html'); r.end(fs.readFileSync(path.join(ROOT, 'app', path.normalize(rel)))); }
    catch { r.statusCode = 404; r.end('nf'); }
  });
  await new Promise((res, rej) => { srv.once('error', rej); srv.listen(APP_PORT, '127.0.0.1', res); });
  fs.rmSync(CFG, { recursive: true, force: true });
  const env = {
    ...process.env, PH_E2E: '1', PH_POOL_OFF: '1', PH_NO_TRAFFIC: '1', PH_MULTI: '1',
    PH_APP_URL: `http://127.0.0.1:${APP_PORT}/index.html`, XDG_CONFIG_HOME: CFG,
    DISPLAY: ':96', PH_UPDATE_DELAY: '999999', PH_BOOT_TRACE: '1'
  };
  const logf = fs.openSync(CFG + '-el.log', 'w');
  const t0 = Date.now();
  const elec = spawn(ROOT + '/node_modules/electron/dist/electron',
    [ROOT, '--serve-dev', '--no-sandbox', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
    { env, stdio: ['ignore', 'ignore', logf] });
  // wait for the window to appear and paint: poll the log for [boot] marks,
  // stop once ready-to-show arrives (or 45s timeout)
  let marks = null;
  for (let i = 0; i < 450 && !marks; i++) {
    await sleep(100);
    try {
      const log = fs.readFileSync(CFG + '-el.log', 'utf8');
      const lines = log.split('\n').filter(l => l.includes('[boot]'));
      if (lines.some(l => l.includes('ready-to-show'))) marks = lines;
    } catch { }
  }
  elec.kill('SIGKILL');
  srv.close();
  if (!marks) return { paint: null, phases: [] };
  const phases = marks.map(l => {
    const m = l.match(/\[boot\] (.+?) \+(\d+)ms/);
    return m ? { phase: m[1], ms: Number(m[2]) } : null;
  }).filter(Boolean);
  const paint = (phases.find(p => p.phase === 'ready-to-show') || {}).ms ?? null;
  return { paint, phases };
}

const results = [];
for (let i = 0; i < RUNS; i++) {
  const r = await oneRun(base + i * 400);
  results.push(r);
  console.log(`--- run ${i + 1} ---`);
  if (!r.phases.length) { console.log('NO [boot] TRACE CAPTURED'); continue; }
  let prev = 0;
  for (const p of r.phases) {
    console.log(`  ${String(p.ms).padStart(6)}ms (+${p.ms - prev}) ${p.phase}`);
    prev = p.ms;
  }
  console.log(`  TIME TO PAINT: ${r.paint}ms`);
  await sleep(1500);
}
const paints = results.map(r => r.paint).filter(v => typeof v === 'number').sort((a, b) => a - b);
if (paints.length) {
  const med = paints[Math.floor(paints.length / 2)];
  console.log(`\nMEDIAN TIME TO PAINT over ${paints.length} run(s): ${med}ms (all: ${paints.join(', ')})`);
} else {
  console.log('\nNO ready-to-show captured in any run');
  process.exit(1);
}
