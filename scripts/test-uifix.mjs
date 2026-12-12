#!/usr/bin/env node
// User-reported fixes E2E (run 11B, v1.3.0-beta.7): the reload system,
// visible click feedback, hard reload, and the workspace trail ladder.
//   U1  the reload BUTTON really reloads (server hit counter rises)
//   U2  Tabs.reload() (the Ctrl+R path) reloads
//   U3  hard reload ({ hard: true }) reloads through reloadIgnoringCache
//   U4  the click FEEDBACK is real: the button spins + the tab shows loading
//   U5  Ctrl+Shift+R on the chrome key path routes to a hard reload (hits)
//   U6  the trail ladder after a real switch sequence: non-active tiles
//       carry distinct fading bars, ordered by recency
//   U7  tripwires (source): hard-reload action exists on both key paths
//       (chrome onChromeKey + guest mapShortcut) and the menu; the guest
//       context menu carries a reload action
//   U9  shortcut parity (beta.8): mapShortcut extracted from main/main.js and
//       driven with real input objects - the guest table answers the same
//       README-promised keys as the chrome table (Ctrl+Tab = workspaces,
//       Ctrl+Alt+R/P page tools, Ctrl+1..9 tiles, Ctrl+Shift+E panel,
//       Ctrl+Shift+T reopen; Ctrl+B deliberately unbound = the documented
//       exception); the chrome table answers the zoom keys and Ctrl+0 is
//       zoom-reset, not a phantom workspace 10
//   U10 first-paint-first boot (beta.9): createWindow() runs before the
//       proxy bring-up in whenReady; the PH_BOOT_TRACE boot timeline is
//       env-gated, writes synchronously to fd 2, and the boot-perf probe
//       ships with the repo (scripts/boot-perf.mjs)
//   U8  tripwires (source): every net.request response handler in the main
//       process listens for the stream's 'error' (the ERR_TUNNEL dialogs)
//       and main.js installs the uncaughtException/unhandledRejection net
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_PORT = 8189;
const CDP_PORT = 9261;
const CFG = '/tmp/uifix-cfg';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? '  [' + String(detail).slice(0, 300) + ']' : ''}`); }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// server: /probe counts hits; everything else serves the app dir
let hits = 0;
const srv = http.createServer((req, res) => {
  const rel = decodeURIComponent((req.url || '/').split('?')[0]);
  if (rel.startsWith('/probe')) {
    hits++;
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(`<!doctype html><html><body>hits:<span id="n">${hits}</span></body></html>`);
    return;
  }
  try {
    const file = rel === '/' ? 'index.html' : path.join(ROOT, 'app', path.normalize(rel));
    if (!file.startsWith(path.join(ROOT, 'app'))) { res.statusCode = 403; return res.end(); }
    res.setHeader('content-type', MIME[path.extname(file)] || 'application/octet-stream');
    res.end(fs.readFileSync(file));
  } catch { res.statusCode = 404; res.end('nf'); }
});

async function bootApp() {
  fs.rmSync(CFG, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  const env = {
    ...process.env,
    PH_E2E: '1', PH_POOL_OFF: '1', PH_APP_URL: `http://127.0.0.1:${APP_PORT}/index.html`,
    XDG_CONFIG_HOME: CFG, DISPLAY: process.env.DISPLAY || ':96', ELECTRON_ENABLE_LOGGING: '1'
  };
  const elec = spawn(path.join(ROOT, 'node_modules/electron/dist/electron'),
    [ROOT, '--serve-dev', `--remote-debugging-port=${CDP_PORT}`, '--no-sandbox', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
    { env, stdio: ['ignore', 'ignore', 'ignore'] });
  const t0 = Date.now();
  let browser = null;
  while (!browser) {
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`); }
    catch { if (Date.now() - t0 > 40000) { try { elec.kill('SIGKILL'); } catch { } throw new Error('electron never came up'); } await sleep(400); }
  }
  let page = null;
  const t1 = Date.now();
  while (!page) {
    for (const ctx of browser.contexts()) for (const p of ctx.pages()) if (p.url().startsWith(`http://127.0.0.1:${APP_PORT}`)) page = p;
    if (!page) { if (Date.now() - t1 > 30000) break; await sleep(300); }
  }
  await page.waitForTimeout(2500);
  return { browser, page, elec };
}

async function main() {
  await new Promise(r => srv.listen(APP_PORT, '127.0.0.1', () => r()));
  const { browser, page, elec } = await bootApp();
  let exited = false;
  elec.on('exit', () => { exited = true; });
  const ev = (fn, ...args) => page.evaluate(fn, ...args);

  // 3 workspaces, active tab -> counting page
  await ev(async () => {
    const ph = window.pigeonhole;
    while ((await ph.state()).workspaces.length < 3) await ph.workspaces.create({});
    const st = await import('/js/state.js');
    await st.refresh();
  });
  await ev(async () => {
    const S = await import('/js/state.js');
    const Tabs = await import('/js/tabs.js');
    Tabs.navigate(S.getActiveWsId(), 'http://127.0.0.1:8189/probe');
  });
  await sleep(2200);
  const bodyN = async () => (await ev(async () => {
    const S = await import('/js/state.js');
    const Tabs = await import('/js/tabs.js');
    const wv = Tabs.webviewOf(S.getActiveWsId());
    return await wv.executeJavaScript('document.getElementById("n") ? document.getElementById("n").textContent : "none"');
  }));
  const first = Number(await bodyN());
  check('U0 setup: counting page loaded', first >= 1, `n=${first}`);

  // U1: the real reload BUTTON
  await ev(() => { document.getElementById('reloadBtn').click(); });
  await sleep(2000);
  check('U1 reload BUTTON reloads the page', Number(await bodyN()) > first, `n ${first} -> ${await bodyN()}`);

  // U4: click feedback (spin class + loading state) - click and read immediately
  const feedback = await ev(async () => {
    document.getElementById('reloadBtn').click();
    const btn = document.getElementById('reloadBtn');
    const S = await import('/js/state.js');
    const Tabs = await import('/js/tabs.js');
    const t = Tabs.currentTab(S.getActiveWsId());
    const tabEl = document.querySelector('.tab.active');
    return { spin: btn.classList.contains('spin'), loading: !!(t && t.loading), tabCls: tabEl ? tabEl.className : '' };
  });
  check('U4 reload click gives visible feedback (button spins)', feedback.spin === true, JSON.stringify(feedback));
  check('U4b reload click marks the tab loading', feedback.loading === true, JSON.stringify(feedback));
  await sleep(2000);

  // U2: Tabs.reload() (Ctrl+R / menu / F5 path)
  const preU2 = Number(await bodyN());
  await ev(async () => {
    const S = await import('/js/state.js');
    const Tabs = await import('/js/tabs.js');
    Tabs.reload(S.getActiveWsId());
  });
  await sleep(2000);
  check('U2 Tabs.reload() reloads the page', Number(await bodyN()) > preU2, `n ${preU2} -> ${await bodyN()}`);

  // U3: hard reload
  const preU3 = Number(await bodyN());
  await ev(async () => {
    const S = await import('/js/state.js');
    const Tabs = await import('/js/tabs.js');
    Tabs.reload(S.getActiveWsId(), { hard: true });
  });
  await sleep(2000);
  check('U3 hard reload (ignore cache) reloads the page', Number(await bodyN()) > preU3, `n ${preU3} -> ${await bodyN()}`);

  // U5: Ctrl+Shift+R on the chrome key path
  const preU5 = Number(await bodyN());
  await ev(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'R', code: 'KeyR', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
  });
  await sleep(2000);
  check('U5 Ctrl+Shift+R chrome shortcut hard-reloads the page', Number(await bodyN()) > preU5, `n ${preU5} -> ${await bodyN()}`);

  // U6: trail ladder after a real switch sequence
  await ev(async () => {
    const S = await import('/js/state.js');
    const ids = S.workspaces().map(w => w.id);
    const click = (id) => { document.querySelector(`.ws-tile[data-ws="${id}"]`).click(); };
    click(ids[1]); click(ids[2]); click(ids[0]);
  });
  await sleep(900);
  const trail = await ev(async () => {
    const S = await import('/js/state.js');
    const active = S.getActiveWsId();
    const out = [];
    for (const t of document.querySelectorAll('#wsTiles .ws-tile')) {
      if (t.dataset.ws === active) continue;
      const bar = t.querySelector('.ws-bar');
      out.push({ ws: t.dataset.ws, opacity: bar ? Number(bar.style.opacity) : null, title: bar ? bar.title : null });
    }
    return out;
  });
  const vis = trail.filter(b => b.opacity != null && b.opacity > 0);
  check('U6 trail: both non-active tiles carry visible bars', vis.length === trail.length && vis.length >= 2, JSON.stringify(trail));
  const ops = vis.map(b => b.opacity).sort((a, b) => b - a);
  check('U6b trail bars fade by recency (distinct ladder)', ops.length >= 2 && ops[0] > ops[ops.length - 1], JSON.stringify(ops));
  check('U6c trail titles tell the step count', vis.every(b => /switch(es)? ago$/.test(b.title || '')), JSON.stringify(vis.map(b => b.title)));

  // U7/U8: source-level tripwires
  const src = {};
  src.mapShortcut = fs.readFileSync(path.join(ROOT, 'main/main.js'), 'utf8');
  src.chromeKey = fs.readFileSync(path.join(ROOT, 'app/js/main.js'), 'utf8');
  src.menus = fs.readFileSync(path.join(ROOT, 'main/menus.js'), 'utf8');
  src.toolbar = fs.readFileSync(path.join(ROOT, 'app/js/toolbar.js'), 'utf8');
  src.tabs = fs.readFileSync(path.join(ROOT, 'app/js/tabs.js'), 'utf8');
  check('U7 guest mapShortcut carries hard-reload', /k === 'r'\).*hard-reload|'hard-reload'/.test(src.mapShortcut) && src.mapShortcut.includes("k === 'r') return { action: 'hard-reload' }"));
  check('U7b chrome onChromeKey carries hard-reload', src.chromeKey.includes("runAction('hard-reload')"));
  check('U7c menu carries the ignore-cache entry', src.menus.includes('hard-reload') && src.menus.includes('CmdOrCtrl+Shift+R'));
  check('U7d runAction routes hard-reload with { hard: true }', src.chromeKey.includes("Tabs.reload(wsId, { hard: true })"));
  check('U7e toolbar click feeds feedback + hard path', src.toolbar.includes('spin') && src.toolbar.includes('{ hard: !!e.shiftKey }'));
  check('U7f Tabs.reload signature takes { hard }', src.tabs.includes('reload(wsId, { hard = false } = {})'));
  check('U7g reload() attaches lazily-suspended webviews', src.tabs.includes('ensureWebviews(wsId, { activeOnly: true }); wv = webviewOf(wsId, t);'));
  // U9: shortcut parity (beta.8) - the guest table (main mapShortcut) and the
  // chrome table (onChromeKey) must answer the same README-promised keys the
  // same way. The README promises "every shortcut above also works while
  // focus is inside a web page" with ONE documented exception (Ctrl+B, which
  // pages keep for bold). mapShortcut is extracted from the main-process
  // source and driven with real input objects, so the checks exercise the
  // actual dispatch logic, not just its text.
  const mapSrc = src.mapShortcut;
  const mapFn = mapSrc.slice(mapSrc.indexOf('function mapShortcut'), mapSrc.indexOf('function createWindow'));
  const mapShortcut = mapFn.includes('function mapShortcut') && mapFn.includes('return null')
    ? (new Function(mapFn + '; return mapShortcut;'))()
    : null;
  check('U9 mapShortcut extracted cleanly from main/main.js', typeof mapShortcut === 'function');
  const run = (c, a, s, key) => (mapShortcut ? mapShortcut({ control: c, meta: false, alt: a, shift: s, key }) : null);
  check('U9a guest Ctrl+Tab cycles WORKSPACES (beta.7 semantics)', run(true, false, false, 'Tab')?.action === 'cycle-ws', JSON.stringify(run(true, false, false, 'Tab')));
  check('U9b guest Ctrl+Shift+Tab cycles workspaces backwards', run(true, false, true, 'Tab')?.action === 'cycle-ws-back');
  check('U9c guest Ctrl+Alt+R opens reader view', run(true, true, false, 'r')?.action === 'reader');
  check('U9d guest Ctrl+Alt+P pops the video out', run(true, true, false, 'p')?.action === 'pip');
  check('U9e guest Ctrl+5 jumps to workspace tile 5', (() => { const r = run(true, false, false, '5'); return r && r.action === 'ws-switch' && r.n === 5; })(), JSON.stringify(run(true, false, false, '5')));
  check('U9f guest Ctrl+0 resets zoom', run(true, false, false, '0')?.action === 'zoom-reset');
  check('U9g guest Ctrl+Shift+E opens the extensions panel', run(true, false, true, 'e')?.action === 'ext-panel');
  check('U9h guest Ctrl+Shift+T reopens the closed tab', run(true, false, true, 't')?.action === 'undo-close');
  check('U9i guest Ctrl+B stays unbound (pages keep bold - the documented exception)', run(true, false, false, 'b') === null, JSON.stringify(run(true, false, false, 'b')));
  check('U9j chrome table answers zoom keys (README: Ctrl+= / Ctrl+- / Ctrl+0)', src.chromeKey.includes("runAction('zoom-in')") && src.chromeKey.includes("runAction('zoom-out')") && src.chromeKey.includes("runAction('zoom-reset')"));
  check('U9k chrome Ctrl+0 is zoom-reset, not a phantom workspace 10', src.chromeKey.includes("/^[1-9]$/.test(k)") && src.chromeKey.includes("runAction('zoom-reset')") && src.chromeKey.includes("k === '0' ? 10 : Number(k)"), 'Ctrl digit rule is 1-9 + zoom-reset exists + Alt+0 keeps ws 10');
  // U10: first-paint-first boot (beta.9) - the window must come up before the
  // network bring-up, and the boot trace must stay silent in production
  const mainSrc10 = src.mapShortcut;   // main/main.js, already read above
  const whenReadyAt = mainSrc10.indexOf('app.whenReady()');
  const createAt = mainSrc10.indexOf('  createWindow();', whenReadyAt);
  const proxiesAt = mainSrc10.indexOf('  await applyAllProxies(sessionForPartition);', whenReadyAt);
  check('U10a createWindow() runs BEFORE the proxy bring-up in whenReady', whenReadyAt !== -1 && createAt !== -1 && proxiesAt !== -1 && createAt < proxiesAt, `create@${createAt} proxies@${proxiesAt}`);
  check('U10b bootMark is env-gated (no trace output in production)', mainSrc10.includes("if (!process.env.PH_BOOT_TRACE) return;"));
  check('U10c boot trace writes synchronously to fd 2 (SIGKILL-safe)', mainSrc10.includes('fs.writeSync(2,'));
  check('U10d ready-to-show carries the boot mark (probe paint signal)', mainSrc10.includes("bootMark('ready-to-show')"));
  check('U10e the boot-perf probe ships with the repo', fs.existsSync(path.join(ROOT, 'scripts', 'boot-perf.mjs')));
  // U8: every net.request response handler listens for stream errors
  for (const f of ['main/proxypool.js', 'main/updater.js', 'main/ipc.js']) {
    const t = fs.readFileSync(path.join(ROOT, f), 'utf8');
    // every "req.on('response', (res) => {" or (r) => must be followed by a
    // res.on('error' / r.on('error' within the handler body (next ~1200 chars)
    let bad = 0, total = 0;
    const re = /req\.on\('response', \((\w+)\) => \{/g;
    let m;
    while ((m = re.exec(t))) {
      total++;
      const body = t.slice(m.index, m.index + 1400);
      if (!new RegExp(m[1] + "\\.on\\('error'").test(body)) bad++;
    }
    check(`U8 ${f}: every response stream has an error listener (${total} handler${total === 1 ? '' : 's'})`, bad === 0, `${bad} missing`);
  }
  const mainSrc = src.mapShortcut;
  check('U8b main.js installs the uncaughtException net', mainSrc.includes("process.on('uncaughtException'"));
  check('U8c main.js installs the unhandledRejection net', mainSrc.includes("process.on('unhandledRejection'"));
  // the app never crashed through all of the above
  check('U8d the app stayed alive through every reload', exited === false);

  console.log(`\n== uifix suite: ${pass} passed, ${fail} failed ==`);
  try { elec.kill('SIGKILL'); } catch { }
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error('CRASH:', e); process.exit(2); });
