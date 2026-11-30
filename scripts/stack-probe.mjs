import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { chromium } from 'playwright';
const ROOT = '/home/z/my-project/work-pigeonhole';
const APP_PORT = 8830, CDP = 8930;
const CFG = '/tmp/stackprobe-c';
import { appendFileSync as _af } from 'fs';
const OUT = '/tmp/stack-live.log';
const log = (...a) => { const line = a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' '); try { _af(OUT, line + '\n'); } catch { } console.log(line); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
log('script alive');
const srv = http.createServer((q, r) => {
  let rel = decodeURIComponent((q.url || '/').split('?')[0]);
  if (rel === '/') rel = '/index.html';
  try { r.setHeader('content-type', rel.endsWith('.js') ? 'text/javascript' : 'text/html'); r.end(fs.readFileSync(path.join(ROOT, 'app', path.normalize(rel)))); }
  catch { r.statusCode = 404; r.end('nf'); }
});
await new Promise(r => srv.listen(APP_PORT, '127.0.0.1', r));
fs.rmSync(CFG, { recursive: true, force: true });
const env = { ...process.env, PH_E2E: '1', PH_POOL_OFF: '1', PH_NO_TRAFFIC: '1', PH_MULTI: '1', PH_APP_URL: `http://127.0.0.1:${APP_PORT}/index.html`, XDG_CONFIG_HOME: CFG, DISPLAY: ':96', PH_UPDATE_DELAY: '999999' };
const elec = spawn(ROOT + '/node_modules/electron/dist/electron', [ROOT, '--serve-dev', `--remote-debugging-port=${CDP}`, '--no-sandbox', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'], { env, stdio: ['ignore', 'ignore', 'ignore'] });
let browser = null; const t0 = Date.now();
while (!browser) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`); } catch { if (Date.now() - t0 > 50000) { log('NO-ELECTRON'); process.exit(1); } await sleep(300); } }
let page = null;
while (!page) { for (const c of browser.contexts()) for (const p of c.pages()) if (p.url().includes('8830')) page = p; if (!page) await sleep(300); }
// wait for the freeze to kick in (boot completes ~10s; freeze observed later)
await sleep(12000);
// CDP session on that page: pause and dump the stack twice, 1s apart
const cdp = await page.context().newCDPSession(page);
let done = false;
cdp.on('Debugger.paused', (ev) => {
  done = true;
  const frames = (ev.callFrames || []).slice(0, 10).map(f => (f.functionName || '(anon)') + ' @ ' + (f.url || '').split('/').pop() + ':' + ((f.location || {}).lineNumber + 1));
  log('=== PAUSED STACK (V8) ===');
  frames.forEach(f => log('  ' + f));
  process.exit(0);
});
await cdp.send('Debugger.enable');
log('debugger enabled; issuing pause');
try { cdp.send('Debugger.pause'); } catch (e) { log('pause send failed: ' + String(e).slice(0, 100)); }
for (let i = 0; i < 10 && !done; i++) await sleep(1000);
if (!done) log('NO-PAUSE-EVENT');
try { elec.kill('SIGKILL'); } catch { }
process.exit(0);

try { elec.kill('SIGKILL'); } catch { }
process.exit(0);
