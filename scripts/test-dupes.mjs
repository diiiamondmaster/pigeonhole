#!/usr/bin/env node
// v1.2.0-beta.8 E2E suite: duplicate-exit warnings.
// Boots the real app against the local fake pool exits and proves that two
// workspaces sharing one exit address (one public IP) are VISIBLE:
//   E1  the census starts clean: no duplicates with one proxied workspace
//   E2  a second workspace routed through the SAME exit shows up in the
//       census (ph:pool-dupes / pool.dupes()) with both members
//   E3  workspace settings for one of them carries the live warning pill,
//       naming the other workspace and the shared address
//   E4  a workspace with no proxy (direct) gets no warning
//   E5  the typing-time warning: filling the custom fields with an address
//       another workspace already exits through flags it while typing - even
//       when that other workspace is pool-routed
//   E6  the sidebar marks shared-exit tiles with the amber dot and says who
//       shares the exit in the tile title
//   E7  the warning clears: routing one of the two back to direct empties
//       the census and removes the dots
import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
import { startPoolFakes } from './pool-fakes.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_PORT = 8187;
const CDP_PORT = 9241;
const CFG = '/tmp/dupes-cfg';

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
  const exitAddr = `${first.proxy.scheme}://${first.proxy.host}:${first.proxy.port}`;

  // ============ E1: the census starts clean ============
  {
    const dupes = await ev(() => window.pigeonhole.pool.dupes());
    check('E1: no duplicates with one proxied workspace', Array.isArray(dupes) && dupes.length === 0, JSON.stringify(dupes));
  }

  // ============ E2: a second workspace on the SAME exit ============
  const ws2 = (await ev(async () => (await window.pigeonhole.workspaces.create({})).id));
  {
    const saved = await ev(async ([id, addr]) => {
      const u = new URL(addr);
      return await window.pigeonhole.workspaces.setProxy(id, {
        enabled: true, scheme: u.protocol === 'socks5:' ? 'socks5' : 'http',
        host: u.hostname, port: Number(u.port),
        username: '', bypass: '<local>', mode: 'custom'
      });
    }, [ws2, exitAddr]);
    check('E2: the second workspace saved the shared exit', !!saved && saved.enabled && saved.host === first.proxy.host && saved.port === first.proxy.port, JSON.stringify(saved));
    await sleep(600);
    const dupes = await ev(() => window.pigeonhole.pool.dupes());
    const grp = (dupes || []).find(g => g.members.length === 2);
    check('E2: the census reports exactly one shared-exit group', !!grp, JSON.stringify(dupes));
    check('E2: the group carries both members with the right exit', !!grp && grp.exit === exitAddr && grp.members.every(m => m.wsId === ws1 || m.wsId === ws2) && grp.members.some(m => m.mode === 'auto') && grp.members.some(m => m.mode === 'custom'), JSON.stringify(grp));
  }

  // ============ E3: the settings modal warns (live layer) ============
  {
    const r = await ev(async ([id]) => {
      const M = await import('/js/modals.js');
      await M.wsSettingsModal(id);
      await new Promise(r2 => setTimeout(r2, 900));
      const pill = document.querySelector('#modalRoot .pill.danger');
      return { shown: !!pill && pill.style.display !== 'none', text: pill ? pill.textContent : '' };
    }, [ws1]);
    check('E3: the modal shows the duplicate-exit warning', r.shown, r.text);
    check('E3: the warning names the other workspace and the address', /Workspace 2/.test(r.text) && r.text.includes(exitAddr), r.text);
  }

  // ============ E4: a direct workspace gets no warning ============
  const ws3 = (await ev(async () => (await window.pigeonhole.workspaces.create({})).id));
  {
    const r = await ev(async ([id]) => {
      const M = await import('/js/modals.js');
      await M.wsSettingsModal(id);
      await new Promise(r2 => setTimeout(r2, 900));
      const pill = document.querySelector('#modalRoot .pill.danger');
      return { shown: !!pill && pill.style.display !== 'none', text: pill ? pill.textContent : '' };
    }, [ws3]);
    check('E4: no warning for a direct (unproxied) workspace', !r.shown, r.text);
  }

  // ============ E5: the typing-time warning flags pool collisions too ============
  {
    const r = await ev(async ([addr, wsId]) => {
      const M = await import('/js/modals.js');
      await M.wsSettingsModal(wsId);
      await new Promise(r2 => setTimeout(r2, 400));
      document.querySelector('#mode-custom').click();
      await new Promise(r2 => setTimeout(r2, 200));
      const u = new URL(addr);
      const hostIn = [...document.querySelectorAll('#modalRoot input.mono')].find(i => (i.placeholder || '').startsWith('proxy host'));
      const portIn = [...document.querySelectorAll('#modalRoot input.mono')].find(i => i.placeholder === '1080');
      if (!hostIn || !portIn) return { skip: true, found: !!hostIn && !!portIn };
      hostIn.value = u.hostname;
      hostIn.dispatchEvent(new Event('input', { bubbles: true }));
      portIn.value = u.port;
      portIn.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r2 => setTimeout(r2, 200));
      const pill = document.querySelector('#modalRoot .pill.danger');
      return { skip: false, shown: !!pill && pill.style.display !== 'none', text: pill ? pill.textContent : '' };
    }, [exitAddr, ws3]);
    if (r.skip) check('E5: typed collision warning', false, 'fields not found: ' + JSON.stringify(r));
    else {
      check('E5: typing a taken address flags it while typing', r.shown, r.text);
      check('E5: the typed warning names the pool-routed workspace', /Workspace 1/.test(r.text), r.text);
    }
  }

  // ============ E6: the sidebar marks the shared tiles ============
  {
    const r = await ev(async () => {
      const sb = await import('/js/sidebar.js');
      sb.renderSidebar();
      await new Promise(r2 => setTimeout(r2, 900));
      const dots = [...document.querySelectorAll('#wsTiles .ws-dup-dot')];
      const titled = [...document.querySelectorAll('#wsTiles .ws-tile')].filter(t => /Shared exit/.test(t.title || ''));
      return { dots: dots.length, titled: titled.length, sample: titled[0] ? titled[0].title : '' };
    });
    check('E6: both shared-exit tiles carry the amber dot', r.dots === 2, 'dots=' + r.dots);
    check('E6: the tile title names the shared exit', r.titled >= 2 && /Shared exit/.test(r.sample) && /Workspace \d/.test(r.sample), r.sample);
  }

  // ============ E7: routing one back to direct clears everything ============
  {
    await ev(async ([id]) => { await window.pigeonhole.workspaces.setProxyMode(id, 'direct'); }, [ws2]);
    await sleep(700);
    const dupes = await ev(() => window.pigeonhole.pool.dupes());
    check('E7: the census is empty again', Array.isArray(dupes) && dupes.length === 0, JSON.stringify(dupes));
    const r = await ev(async () => {
      const sb = await import('/js/sidebar.js');
      sb.renderSidebar();
      await new Promise(r2 => setTimeout(r2, 900));
      return document.querySelectorAll('#wsTiles .ws-dup-dot').length;
    });
    check('E7: the sidebar dots are gone', r === 0, 'dots=' + r);
  }

  console.log(`\n==== dupes suite: ${pass} passed, ${fail} failed ====`);
  APP.elec.kill('SIGTERM');
  process.exit(fail ? 1 : 0);
}

main().catch(e => {
  console.error('[suite] crashed:', e);
  try { APP?.elec.kill('SIGKILL'); } catch { }
  process.exit(1);
});
