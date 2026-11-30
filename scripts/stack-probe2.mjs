// Raw CDP over WebSocket: find the app page target, Debugger.pause it,
// print the JS stack. No playwright involved.
import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import WebSocket from 'ws';
const ROOT = '/home/z/my-project/work-pigeonhole';
const APP_PORT = 8840, CDP = 8940;
const CFG = '/tmp/sp2-c';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const srv = http.createServer((q, r) => {
  let rel = decodeURIComponent((q.url || '/').split('?')[0]);
  if (rel === '/') rel = '/index.html';
  try { r.setHeader('content-type', rel.endsWith('.js') ? 'text/javascript' : 'text/html'); r.end(fs.readFileSync(path.join(ROOT, 'app', path.normalize(rel)))); }
  catch { r.statusCode = 404; r.end('nf'); }
});
await new Promise(r => srv.listen(APP_PORT, '127.0.0.1', r));
fs.rmSync(CFG, { recursive: true, force: true });
const env = { ...process.env, PH_E2E: '1', PH_POOL_OFF: '1', PH_NO_TRAFFIC: '1', PH_MULTI: '1', PH_APP_URL: `http://127.0.0.1:${APP_PORT}/index.html`, XDG_CONFIG_HOME: CFG, DISPLAY: ':96', PH_UPDATE_DELAY: '999999' };
const logf = fs.openSync(CFG + '-el.log', 'w');
const elec = spawn(ROOT + '/node_modules/electron/dist/electron', [ROOT, '--serve-dev', `--remote-debugging-port=${CDP}`, '--no-sandbox', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'], { env, stdio: ['ignore', 'ignore', logf] });
const out = (m) => { try { fs.appendFileSync('/tmp/sp2-out.log', m + '\n'); } catch { } console.log(m); };
// poll /json until the page target exists
let target = null;
for (let i = 0; i < 60 && !target; i++) {
  await sleep(700);
  try {
    const list = await new Promise((res, rej) => {
      http.get(`http://127.0.0.1:${CDP}/json/list`, r => { let d = ''; r.on('data', c => d += c); r.on('end', () => res(JSON.parse(d))); }).on('error', rej);
    });
    target = list.find(t => t.type === 'page' && (t.url || '').includes(String(APP_PORT)));
  } catch { }
}
if (!target) { out('NO-TARGET'); try { elec.kill('SIGKILL'); } catch { } process.exit(1); }
out('target: ' + target.url.slice(0, 60));
await sleep(6000);   // let the freeze settle
const ws = new WebSocket(target.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 });
await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
let mid = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((res) => { const id = ++mid; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
ws.on('message', (d) => {
  const m = JSON.parse(d);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Debugger.paused') {
    const frames = (m.params.callFrames || []).slice(0, 10).map(f => `${f.functionName || '(anon)'} @ ${(f.url || '').split('/').pop()}:${(f.location || {}).lineNumber + 1}`);
    out('=== PAUSED STACK (V8) ===');
    frames.forEach(f => out('  ' + f));
    process.exit(0);
  }
});
await send('Debugger.enable');
out('debugger enabled, pausing...');
try { await Promise.race([send('Debugger.pause'), sleep(2500).then(() => 'slow')]); } catch (e) { out('pause send: ' + String(e).slice(0, 80)); }
await sleep(6000);   // wait for the paused event
out('NO-PAUSE-EVENT (renderer never reached a pause)');
try { elec.kill('SIGKILL'); } catch { }
process.exit(0);
