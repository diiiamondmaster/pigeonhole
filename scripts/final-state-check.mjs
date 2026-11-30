import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { chromium } from 'playwright';
const ROOT = '/home/z/my-project/work-pigeonhole';
const srv = http.createServer((q, r) => {
  let rel = decodeURIComponent((q.url || '/').split('?')[0]);
  if (rel === '/') rel = '/index.html';
  try { r.setHeader('content-type', rel.endsWith('.js') ? 'text/javascript' : 'text/html'); r.end(fs.readFileSync(path.join(ROOT, 'app', path.normalize(rel)))); }
  catch { r.statusCode = 404; r.end('nf'); }
});
await new Promise(r => srv.listen(8713, '127.0.0.1', r()));
fs.rmSync('/tmp/fs-c', { recursive: true, force: true });
const env = { ...process.env, PH_E2E: '1', PH_POOL_OFF: '1', PH_NO_TRAFFIC: '1', PH_MULTI: '1', PH_APP_URL: 'http://127.0.0.1:8713/index.html', XDG_CONFIG_HOME: '/tmp/fs-c', DISPLAY: ':96', PH_UPDATE_DELAY: '999999' };
const elec = spawn(ROOT + '/node_modules/electron/dist/electron', [ROOT, '--serve-dev', '--remote-debugging-port=9786', '--no-sandbox', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'], { env, stdio: ['ignore', 'ignore', 'ignore'] });
let browser = null; const t0 = Date.now();
while (!browser) {
  try { browser = await chromium.connectOverCDP('http://127.0.0.1:9786'); }
  catch { if (Date.now() - t0 > 20000) { console.log('NOELECTRON'); process.exit(1); } await new Promise(r => setTimeout(r, 300)); }
}
let page = null;
while (!page) {
  for (const c of browser.contexts()) for (const p of c.pages()) if (p.url().includes('8713')) page = p;
  if (!page) await new Promise(r => setTimeout(r, 300));
}
await page.waitForTimeout(3000);
const r1 = await Promise.race([page.evaluate(() => window.pigeonhole.state().then(s => 'ws:' + s.workspaces.length)), new Promise(res => setTimeout(() => res('TIMEOUT-state'), 8000))]);
console.log('state():', r1);
const r2 = await Promise.race([page.evaluate(() => window.pigeonhole.app.info().then(i => 'v' + i.version)), new Promise(res => setTimeout(() => res('TIMEOUT-appinfo'), 8000))]);
console.log('app.info():', r2);
const r3 = await Promise.race([page.evaluate(() => window.pigeonhole.lan.status().then(s => 'enabled:' + s.enabled)), new Promise(res => setTimeout(() => res('TIMEOUT-lan'), 8000))]);
console.log('lan.status():', r3);
try { elec.kill('SIGKILL'); } catch { }
process.exit(0);
