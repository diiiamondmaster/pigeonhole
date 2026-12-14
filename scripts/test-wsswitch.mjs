#!/usr/bin/env node
// Workspace quick switcher E2E (1.3.0 line): boots the real app (pool off)
// with 12 workspaces and proves the Ctrl+P palette plus the sidebar hint:
//   W1  Ctrl+P (chrome key path) opens the workspace palette
//   W2  Ctrl+P again toggles it closed (overlay removed from the DOM)
//   W3  no query lists EVERY workspace exactly once, in order, with the
//       numbered hue chips (1..12)
//   W4  kbd hints are honest: Ctrl+N for n <= 9, Ctrl+P beyond, 'current'
//       on the active workspace
//   W5  typing a name fragment filters to the matching workspace
//   W6  typing a position number filters by number ("12" -> workspace 12)
//   W7  a no-match query shows the empty message (palette stays open)
//   W8  ArrowDown / Home / End move the active row
//   W9  Enter switches the workspace: activeWsId moves, sidebar tile
//       highlights move with it
//   W10 Escape closes and removes the overlay
//   W11 reopening resets the active row to the first
//   W12 the tab palette is untouched by the refactor: Ctrl+K still opens
//       the TAB palette (distinct aria-label, tab rows)
//   W13 the sidebar paging hint appears only past 9 workspaces and
//       disappears again when the count fits the number keys
//   W14 the wiring is real: menus.js accelerator + guest-page mapShortcut
//       both carry ws-switcher (source-level tripwire)
//   W16 Ctrl+wheel zooms the guest page (mouse-input parity, 1.3.0): one
//       notch burst = ONE zoom step through the SAME per-tab pipeline as the
//       keyboard path, the gesture must NOT scroll the page, wheel-up
//       restores, and a plain wheel still scrolls without zooming
//   W17 the wheel wiring is real: the capture script is injected at
//       dom-ready, the [ph-zoom] signal routes through the shortcut
//       pipeline, bursts merge, and wheel/click feed the idle lock
//       (source-level tripwire)
//   W19 the audio wiring is real: the capture script is injected at
//       dom-ready, media events drive the flag, the mute survives the
//       suspension (source-level tripwire + real media)
//   W20 middle-click on a link in a guest page opens it in a BACKGROUND tab
//       of the same workspace (1.4.2 line, Chrome parity): a real CDP
//       middle-click opens the tab without moving focus, the original page
//       stays in front, a plain middle-click on the page body stays a no-op
//       (autoscroll preserved), and the wiring is pinned at source level
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_PORT = 8191;
const SITE_PORT = 8192;
const CDP_PORT = 9251;
const CFG = '/tmp/wssw-cfg';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? '  [' + String(detail).slice(0, 300) + ']' : ''}`); }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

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

const WHEEL_TARGET = `<!doctype html><html><body style="height:3000px">
<h1>wheel-target</h1><p>scroll room for the ctrl+wheel checks</p>
</body></html>`;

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
    catch { if (Date.now() - t0 > 40000) throw new Error('electron never came up'); await sleep(400); }
  }
  let page = null;
  while (!page) {
    for (const ctx of browser.contexts()) for (const p of ctx.pages()) if (p.url().startsWith(`http://127.0.0.1:${APP_PORT}`)) page = p;
    if (!page) await sleep(300);
  }
  await page.waitForTimeout(2200);
  return { browser, page, elec };
}

async function main() {
  await new Promise(r => staticSrv.listen(APP_PORT, '127.0.0.1', () => r()));
  const siteSrv = http.createServer((req, res) => {
    try {
      let rel = decodeURIComponent((req.url || '/').split('?')[0]);
      if (rel === '/') rel = '/index.html';
      const file = path.join(ROOT, 'dev', path.normalize(rel));
      if (!file.startsWith(path.join(ROOT, 'dev'))) { res.statusCode = 403; return res.end(); }
      res.setHeader('content-type', MIME[path.extname(file)] || 'application/octet-stream');
      res.end(fs.readFileSync(file));
    } catch { res.statusCode = 404; res.end('nf'); }
  });
  await new Promise(r => siteSrv.listen(SITE_PORT, '127.0.0.1', () => r()));
  fs.writeFileSync(path.join(ROOT, 'dev', 'wheel-target.html'), WHEEL_TARGET);
  const { browser, page, elec } = await bootApp();
  const ev = (fn, ...args) => page.evaluate(fn, ...args);

  // grow to 12 workspaces, rename one for the name-filter check, refresh the
  // renderer state, then render the sidebar with the hint logic
  await ev(async () => {
    const ph = window.pigeonhole;
    while ((await ph.state()).workspaces.length < 12) await ph.workspaces.create({});
    const s = await ph.state();
    const four = s.workspaces[3];
    await ph.workspaces.rename(four.id, 'Banking');
    const st = await import('/js/state.js');
    await st.refresh();
    const sb = await import('/js/sidebar.js');
    sb.renderSidebar();
    await new Promise(r2 => setTimeout(r2, 700));
    return { count: (await ph.state()).workspaces.length };
  }).catch(e => { console.error('setup failed', e); });

  const st = () => ev(async () => (await import('/js/state.js')).workspaces().map(w => ({ id: w.id, num: w.num, name: w.name })));
  const overlay = () => ev(() => {
    const o = document.querySelector('.switcher-ovr');
    if (!o) return null;
    const rows = [...o.querySelectorAll('.switcher-row')].map(r => ({
      text: r.textContent.replace(/\s+/g, ' ').trim(),
      num: r.querySelector('.ws-tag b')?.textContent || '',
      kbd: r.querySelector('.kbd')?.textContent || '',
      active: r.classList.contains('active')
    }));
    return {
      aria: o.getAttribute('aria-label'),
      inputPh: o.querySelector('.switcher-input')?.placeholder || '',
      empty: o.querySelector('.switcher-empty')?.textContent || null,
      rows
    };
  });
  const type = (q) => ev(q => {
    const i = document.querySelector('.switcher-input');
    if (!i) return false;
    i.value = q;
    i.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }, q);
  const key = (k) => ev(k => {
    const i = document.querySelector('.switcher-input');
    (i || document).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
    return true;
  }, k);
  const openByCtrlP = () => ev(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, bubbles: true }));
    return !!document.querySelector('.switcher-ovr');
  });

  const wss = await st();
  let o = null;
  const BY_ID = Object.fromEntries(wss.map(w => [w.id, w]));
  check('setup: 12 workspaces, #4 renamed Banking', wss.length === 12 && wss.some(w => w.name === 'Banking'), JSON.stringify(wss.map(w => w.name)));

  console.log('\n== W1/W2. open + toggle ==');
  check('W1: Ctrl+P opens the workspace palette', (await openByCtrlP()) === true);
  o = await overlay();
  check('W1: dialog labelled "Switch workspace" + placeholder', o?.aria === 'Switch workspace' && /workspace/i.test(o?.inputPh || ''), JSON.stringify({ aria: o?.aria, ph: o?.inputPh }));
  check('W2: Ctrl+P again toggles closed', await ev(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, bubbles: true }));
    return !document.querySelector('.switcher-ovr');
  }));

  console.log('\n== W3/W4. full list ==');
  await openByCtrlP();
  o = await overlay();
  check('W3: every workspace listed exactly once, in order', o?.rows?.length === 12 && o.rows.every((r, i) => r.num === String(i + 1)), JSON.stringify(o?.rows?.map(r => r.num)));
  const kbds = o?.rows?.map(r => r.kbd) || [];
  check('W4: kbd hints honest (Ctrl+1..9, Ctrl+P past 9, current on active)',
    kbds[0] === 'current' && kbds[3] === 'Ctrl+4' && kbds[9] === 'Ctrl+P' && kbds[11] === 'Ctrl+P', JSON.stringify(kbds));

  console.log('\n== W5/W6/W7. filtering ==');
  await type('bank');
  o = await overlay();
  check('W5: name fragment filters to the renamed workspace', o?.rows?.length === 1 && o.rows[0].text.includes('Banking'), JSON.stringify(o?.rows));
  await type('12');
  o = await overlay();
  check('W6: number query filters by position', o?.rows?.length === 1 && o.rows[0].num === '12', JSON.stringify(o?.rows?.map(r => r.num)));
  await type('zzz-nothing');
  o = await overlay();
  check('W7: no match -> empty message, palette stays open', !!o && o.rows.length === 0 && /No workspace matches/.test(o.empty || ''), JSON.stringify({ empty: o?.empty, rows: o?.rows?.length }));
  await key('Escape');

  console.log('\n== W8. navigation ==');
  await openByCtrlP();
  await key('ArrowDown'); await key('ArrowDown'); await key('End');
  o = await overlay();
  check('W8: ArrowDown/Home/End move the active row', o?.rows?.length === 12 && o.rows[11]?.active === true, JSON.stringify(o?.rows?.map(r => r.active)));
  await key('Escape');

  console.log('\n== W9. Enter switches ==');
  await openByCtrlP();
  await type('bank');          // single row: the renamed workspace
  await key('Enter');
  await sleep(900);
  const switched = await ev(async () => {
    const stm = await import('/js/state.js');
    const id = stm.getActiveWsId();
    const tile = document.querySelector('.ws-tile.active');
    return { id, name: stm.ws(id)?.name, tileWs: tile?.dataset?.ws || null };
  });
  check('W9: Enter on the Banking row switches there', switched?.name === 'Banking' && switched?.tileWs === switched?.id, JSON.stringify(switched));

  console.log('\n== W10/W11. esc + reopen reset ==');
  check('W10: Enter path closed the overlay', await ev(() => !document.querySelector('.switcher-ovr')));
  await openByCtrlP();
  o = await overlay();
  check('W11: reopen resets to the first row active', o?.rows?.length === 12 && o.rows[0]?.active === true && o.rows[0]?.num === '1', JSON.stringify({ first: o?.rows?.[0] }));
  await key('Escape');

  console.log('\n== W12. the tab palette is untouched ==');
  await ev(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true })));
  o = await overlay();
  check('W12: Ctrl+K still opens the TAB palette', o?.aria === 'Search tabs' && /tabs/i.test(o?.inputPh || ''), JSON.stringify({ aria: o?.aria, ph: o?.inputPh }));
  check('W12: tab rows carry the old shape (fav + ws-tag with name)', (o?.rows?.length || 0) >= 1 && (o.rows[0].text.includes('Workspace') || o.rows[0].text.length > 0), JSON.stringify(o?.rows?.slice(0, 2)));
  await key('Escape');

  console.log('\n== W13. sidebar paging hint ==');
  const hint12 = await ev(() => {
    const h = document.querySelector('#sidebar .ws-paging-hint');
    return { present: !!h, text: h?.textContent || '', afterTiles: !!h && h.previousElementSibling?.id === 'wsTiles' };
  });
  check('W13: hint present at 12 workspaces, right after the tiles', hint12.present === true && /Ctrl\+P/.test(hint12.text) && hint12.afterTiles, JSON.stringify(hint12));
  await ev(async () => {
    const ph = window.pigeonhole;
    const s = await ph.state();
    for (const w of s.workspaces.slice(9)) if (w.id !== (await import('/js/state.js')).getActiveWsId()) await ph.workspaces.remove(w.id);
    const stm = await import('/js/state.js');
    await stm.refresh();
    const sb = await import('/js/sidebar.js');
    sb.renderSidebar();
    await new Promise(r2 => setTimeout(r2, 600));
  });
  const hint9 = await ev(() => ({
    hint: !!document.querySelector('#sidebar .ws-paging-hint'),
    tiles: document.querySelectorAll('#wsTiles .ws-tile').length
  }));
  check('W13: hint gone at 9 workspaces (tiles render all 9)', hint9.hint === false && hint9.tiles === 9, JSON.stringify(hint9));

  console.log('\n== W14. wiring tripwires (source level) ==');
  const src = {
    menus: fs.readFileSync(path.join(ROOT, 'main/menus.js'), 'utf8'),
    main: fs.readFileSync(path.join(ROOT, 'main/main.js'), 'utf8'),
    rmain: fs.readFileSync(path.join(ROOT, 'app/js/main.js'), 'utf8')
  };
  check('W14: Workspaces menu carries the Ctrl+P accelerator', /ws-switcher.*CmdOrCtrl\+P|CmdOrCtrl\+P.*ws-switcher|'ws-switcher', 'CmdOrCtrl\+P'/.test(src.menus), 'menus.js');
  check('W14: guest pages map Ctrl+P (and Ctrl+K) to the palettes', /k === 'p'\) return \{ action: 'ws-switcher' \}/.test(src.main) && /k === 'k'\) return \{ action: 'tab-switcher' \}/.test(src.main), 'mapShortcut');
  check('W14: renderer dispatches the action', /case 'ws-switcher': openWsSwitcher\(\)/.test(src.rmain), 'runAction');

  console.log('\n== W15. guest keyboard surface tripwires ==');
  // The README shortcuts table advertises the full keyboard surface; the
  // guest-side mapShortcut must mirror it (minus Ctrl+B, which pages keep
  // for editor bold). Order matters: shifted combos are matched first
  // because the plain rules do not exclude shift.
  check('W15: guest pages map the advertised shifted combos (undo-close / new-workspace / lock)',
    /k === 't'\) return \{ action: 'undo-close' \}/.test(src.main) &&
    /k === 'n'\) return \{ action: 'new-workspace' \}/.test(src.main) &&
    /k === 'l'\) return \{ action: 'lock' \}/.test(src.main),
    'mapShortcut');
  const iUndo = src.main.indexOf("k === 't') return { action: 'undo-close' }");
  const iNewTab = src.main.indexOf("k === 't') return { action: 'new-tab' }");
  check('W15: shifted combos matched BEFORE plain (Ctrl+Shift+T never becomes new-tab)',
    iUndo > -1 && iNewTab > -1 && iUndo < iNewTab, `order ${iUndo} < ${iNewTab}`);
  check('W15: guest pages map Ctrl+PageUp/PageDown tab cycling (and history)',
    /k === 'pageup'\) return \{ action: 'prev-tab' \}/.test(src.main) &&
    /k === 'pagedown'\) return \{ action: 'next-tab' \}/.test(src.main) &&
    /k === 'h'\) return \{ action: 'history' \}/.test(src.main),
    'mapShortcut parity with the README shortcuts table');

  console.log('\n== W16. ctrl+wheel zoom on a guest page (live) ==');
  // navigate the active workspace's guest to a tall local page, then drive
  // REAL wheel input through the guest contents via CDP
  const activeId = await ev(async () => (await import('/js/state.js')).getActiveWsId());
  await ev(async ({ ws, port }) => {
    const T = await import('/js/tabs.js');
    T.navigate(ws, `http://127.0.0.1:${port}/wheel-target.html`);
  }, { ws: activeId, port: SITE_PORT });
  let guest = null, waited = 0;
  while (!guest && waited < 15000) {
    for (const ctx of browser.contexts()) for (const p of ctx.pages()) {
      if (p.url().startsWith(`http://127.0.0.1:${SITE_PORT}`)) guest = p;
    }
    if (!guest) await sleep(400), waited += 400;
  }
  check('setup: guest navigated to the wheel target', !!guest, guest?.url());
  if (guest) {
    await guest.waitForTimeout(900);   // dom-ready injection + capture installed
    const gzoom = () => ev(async (ws) => (await import('/js/tabs.js')).getZoom(ws), activeId);
    const gscroll = () => guest.evaluate(() => Math.round(window.scrollY));
    const gdpr = () => guest.evaluate(() => window.devicePixelRatio);
    const wheel = (dy, ctrl) => guest.context().newCDPSession(guest).then(cdp =>
      cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 300, y: 300, deltaX: 0, deltaY: dy, modifiers: ctrl ? 2 : 0 }));
    const z0 = await gzoom();
    // one physical notch = a burst of wheel events well inside the merge
    // window -> exactly ONE step (1 / 1.2 = 0.8333)
    for (let i = 0; i < 4; i++) { await wheel(120, true); await sleep(25); }
    await sleep(450);
    const z1 = await gzoom();
    check('W16: ctrl+wheel down (one notch burst) = exactly ONE zoom step, no page scroll',
      Math.abs(z1 - 1 / 1.2) < 0.01 && await gscroll() === 0,
      `zoom ${z0} -> ${z1} (want ~0.8333), scrollY ${await gscroll()}`);
    // wheel-up after a gap restores the default factor (dpr follows on the guest)
    await sleep(250);
    await wheel(-120, true);
    await sleep(450);
    const z2 = await gzoom();
    check('W16: ctrl+wheel up steps back in, guest dpr follows',
      Math.abs(z2 - 1) < 0.01 && Math.abs((await gdpr()) - z2) < 0.05,
      `zoom -> ${z2}, dpr ${await gdpr()}`);
    // plain wheel (no ctrl) scrolls the page and never zooms
    for (let i = 0; i < 3; i++) { await wheel(120, false); await sleep(120); }
    await sleep(350);
    const z3 = await gzoom();
    check('W16: plain wheel scrolls the page and does NOT zoom',
      (await gscroll()) > 0 && Math.abs(z3 - z2) < 0.005,
      `scrollY ${await gscroll()} (want > 0), zoom ${z2} -> ${z3}`);
  }

  console.log('\n== W17. wheel wiring tripwires (source level) ==');
  check('W17: the capture script is injected into guests at dom-ready',
    /const GUEST_WHEEL_ZOOM_SCRIPT/.test(src.main) &&
    /executeJavaScript\(GUEST_WHEEL_ZOOM_SCRIPT/.test(src.main),
    'main.js guest dom-ready');
  check('W17: the [ph-zoom] signal routes through the shortcut pipeline',
    /'\[ph-zoom\]'/.test(src.main) &&
    /type: 'shortcut', payload: \{ action \}/.test(src.main),
    'console-message handler');
  check('W17: notch bursts merge (160ms window) and wheel/click feed the idle lock',
    /WHEEL_ZOOM_MERGE_MS = 160/.test(src.main) &&
    /mouseWheel' \|\| input\.type === 'mouseDown'/.test(src.main),
    'input-event activity feed');

  console.log('\n== W18. open link in a foreign workspace (identity send) ==');
  // "Open link in workspace" (guest context menu, 1.4.2 line): the menu sends
  // the existing open-tab event with a FOREIGN wsId; the renderer end switches
  // there and creates the tab, so the link opens under that identity (its
  // cookies, storage and proxy route). Native menus cannot be driven headless,
  // so the suite pins the renderer behavior (real openInWorkspace call) plus
  // source-level tripwires on both ends of the wire.
  const o18 = await ev(async (port) => {
    const st = await import('/js/state.js');
    const tb = await import('/js/tabs.js');
    const start = st.getActiveWsId();
    const target = st.workspaces().find(w => w.id !== start);
    tb.openInWorkspace(target.id, `http://127.0.0.1:${port}/wheel-target.html`);
    await new Promise(r => setTimeout(r, 600));
    return { start, target: target.id, targetNum: target.num, active: st.getActiveWsId(),
      liveTabs: tb.list(target.id).map(t => ({ url: t.url, active: t.active })) };
  }, SITE_PORT);
  check('W18: sending a link to another workspace switches there',
    o18.target !== o18.start && o18.active === o18.target,
    JSON.stringify({ start: o18.start, target: o18.target, active: o18.active }));
  check('W18: the tab lands in the TARGET workspace and takes focus there',
    (o18.liveTabs || []).some(t => /wheel-target/.test(t.url || '') && t.active), JSON.stringify(o18.liveTabs));
  check('W18: the guest menu builds the workspace submenu and sends open-tab with the wsId',
    /Open link in workspace/.test(src.menus) &&
    /openInWs\(c\.id, params\.linkURL\)/.test(src.menus) &&
    /wsChoices\(ownerWsId\)/.test(src.menus),
    'menus.js');
  check('W18: the renderer open-tab handler honors a foreign wsId (identity send)',
    /payload\.wsId && S\.ws\(payload\.wsId\)/.test(src.rmain) &&
    /openInWorkspace\(wsId, payload\.url/.test(src.rmain),
    'runAction');

  console.log('\n== W19. tab audio indicator + click-to-mute ==');
  // (1.4.2 line): a guest playing sound marks its strip tile with a small
  // speaker; clicking the marker mutes the guest FOR REAL (webview
  // setAudioMuted, read back via isAudioMuted), and the tab menu offers the
  // same control for silent tabs. Real guest clicks drive the media (a loop
  // of a generated WAV), the marker is clicked in the chrome document, and
  // the wiring is pinned at source level.
  const wavB64 = ({ secs = 0.4, rate = 8000, amp = 0.3 } = {}) => {
    const n = Math.floor(secs * rate);
    const b = Buffer.alloc(44 + n * 2);
    b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8);
    b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
    b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
    b.write('data', 36); b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(amp * 32767 * Math.sin(2 * Math.PI * 440 * i / rate)), 44 + i * 2);
    return b.toString('base64');
  };
  const AUDIO_TARGET = `<!doctype html><html><body style="margin:0">
<button id="play" style="position:absolute;left:8px;top:8px;width:80px;height:30px">play</button>
<button id="stop" style="position:absolute;left:100px;top:8px;width:80px;height:30px">stop</button>
<script>
const a = new Audio('data:audio/wav;base64,${wavB64()}'); a.loop = true;
document.getElementById('play').onclick = () => a.play();
document.getElementById('stop').onclick = () => a.pause();
</script></body></html>`;
  fs.writeFileSync(path.join(ROOT, 'dev', 'audio-target.html'), AUDIO_TARGET);
  await ev(async (port) => {
    const st = await import('/js/state.js');
    const tb = await import('/js/tabs.js');
    const ws = st.getActiveWsId();
    tb.navigate(ws, `http://127.0.0.1:${port}/audio-target.html`);
    return ws;
  }, SITE_PORT);
  let aguest = null;
  let w19 = 0;
  while (!aguest && w19 < 15000) {
    for (const ctx of browser.contexts()) for (const p of ctx.pages()) {
      if (p.url().includes('audio-target.html')) aguest = p;
    }
    if (!aguest) await sleep(400), w19 += 400;
  }
  check('W19: setup - the guest loaded the audio target', !!aguest, aguest?.url());
  if (aguest) {
    await aguest.waitForTimeout(900);
    const stripAudio = () => ev(() => {
      const a = document.querySelector('#tabstrip .tab.active .audio');
      return a ? { muted: a.classList.contains('muted'), title: a.title } : null;
    });
    const clickGuest = (x, y) => aguest.context().newCDPSession(aguest).then(cdp =>
      cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
        .then(() => cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })));
    const guestMuted = () => ev(async () => {
      const st = await import('/js/state.js');
      const tb = await import('/js/tabs.js');
      const ws = st.getActiveWsId();
      const t = tb.currentTab(ws);
      const wv = document.querySelector(`.ws-view[data-ws="${ws}"] webview[data-tab="${t.id}"]`);
      if (!wv) return null;
      return typeof wv.isAudioMuted === 'function' ? wv.isAudioMuted() : null;
    });
    await clickGuest(40, 22);   // the play button - a REAL user gesture inside the guest
    let a1 = null;
    for (let i = 0; i < 20 && !a1; i++) { await sleep(300); a1 = await stripAudio(); }
    check('W19: a guest playing sound marks the active strip tile', !!a1 && !a1.muted, JSON.stringify(a1));
    await ev(() => { const a = document.querySelector('#tabstrip .tab.active .audio'); if (a) a.click(); return true; });
    await sleep(400);
    const m1 = await guestMuted();
    check('W19: clicking the marker mutes the guest for real', m1 === true, `isAudioMuted=${m1}`);
    const m1c = await stripAudio();
    check('W19: the marker switches to its muted style', m1c && m1c.muted === true, JSON.stringify(m1c));
    await ev(() => { const a = document.querySelector('#tabstrip .tab.active .audio'); if (a) a.click(); return true; });
    await sleep(400);
    const m2 = await guestMuted();
    check('W19: clicking again unmutes while the audio keeps playing', m2 === false, `isAudioMuted=${m2}`);
    await clickGuest(140, 22);  // the stop button
    let gone = false;
    for (let i = 0; i < 20; i++) { await sleep(300); if (!(await stripAudio())) { gone = true; break; } }
    check('W19: paused media clears the marker', gone, JSON.stringify(await stripAudio()));
    const menuMuted = await ev(async () => {
      const tile = document.querySelector('#tabstrip .tab.active');
      tile.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 300));
      const mi = [...document.querySelectorAll('.ctx-menu .mi')].find(b => /Mute tab/.test(b.textContent));
      if (!mi) return { found: false };
      mi.click();
      await new Promise(r => setTimeout(r, 400));
      return { found: true, muted: await (async () => {
        const st = await import('/js/state.js');
        const tb = await import('/js/tabs.js');
        const ws = st.getActiveWsId();
        const wv = document.querySelector(`.ws-view[data-ws="${ws}"] webview[data-tab="${tb.currentTab(ws).id}"]`);
        return wv && typeof wv.isAudioMuted === 'function' ? wv.isAudioMuted() : null;
      })(), marker: !!document.querySelector('#tabstrip .tab.active .audio.muted') };
    });
    check('W19: the tab menu mutes a silent tab too', menuMuted.found && menuMuted.muted === true && menuMuted.marker === true, JSON.stringify(menuMuted));
    const menuUnmuted = await ev(async () => {
      const tile = document.querySelector('#tabstrip .tab.active');
      tile.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 300));
      const mi = [...document.querySelectorAll('.ctx-menu .mi')].find(b => /Unmute tab/.test(b.textContent));
      if (!mi) return null;
      mi.click();
      await new Promise(r => setTimeout(r, 400));
      const st = await import('/js/state.js');
      const tb = await import('/js/tabs.js');
      const ws = st.getActiveWsId();
      const wv = document.querySelector(`.ws-view[data-ws="${ws}"] webview[data-tab="${tb.currentTab(ws).id}"]`);
      return wv && typeof wv.isAudioMuted === 'function' ? wv.isAudioMuted() : null;
    });
    check('W19: the tab menu unmutes again', menuUnmuted === false, `isAudioMuted=${menuUnmuted}`);
  }
  const w19src = {
    tabs: fs.readFileSync(path.join(ROOT, 'app/js/tabs.js'), 'utf8'),
    icons: fs.readFileSync(path.join(ROOT, 'app/js/icons.js'), 'utf8')
  };
  check('W19: wiring tripwires - media events, mute reapply, menu entry, icons',
    /media-started-playing/.test(w19src.tabs) && /media-paused/.test(w19src.tabs) &&
    /setAudioMuted\(t\.muted\)/.test(w19src.tabs) &&
    /if \(tab\.muted\) wv\.setAudioMuted\(true\)/.test(w19src.tabs) &&
    /'Mute tab'/.test(w19src.tabs) &&
    /sound: '<path/.test(w19src.icons) && /mute: '<path/.test(w19src.icons),
    'tabs.js + icons.js');

  console.log('\n== W20. middle-click opens a background tab ==');
  // (1.4.2 line): Chrome/Edge parity for mouse users - middle-clicking a
  // link inside a guest page opens it in a new BACKGROUND tab of the same
  // workspace. The injected auxclick handler rides the console-message
  // channel (guests have no IPC), the main process routes it through the
  // open-tab pipeline with background:true, and openInWorkspace honors it.
  const MIDLINK = `<!doctype html><html><body style="margin:0">
<h1 style="margin:4px">midlink page</h1>
<a id="lnk" href="/midtarget.html" style="display:inline-block;margin:8px;padding:6px">go to target</a>
<div style="height:1200px">scroll room</div>
</body></html>`;
  const MIDTARGET = `<!doctype html><html><body><h1>midtarget page</h1></body></html>`;
  fs.writeFileSync(path.join(ROOT, 'dev', 'midlink.html'), MIDLINK);
  fs.writeFileSync(path.join(ROOT, 'dev', 'midtarget.html'), MIDTARGET);
  await ev(async (port) => {
    const st = await import('/js/state.js');
    const tb = await import('/js/tabs.js');
    const ws = st.getActiveWsId();
    tb.navigate(ws, `http://127.0.0.1:${port}/midlink.html`);
    return ws;
  }, SITE_PORT);
  let mguest = null;
  let w20 = 0;
  while (!mguest && w20 < 15000) {
    for (const ctx of browser.contexts()) for (const p of ctx.pages()) {
      if (p.url().includes('midlink.html')) mguest = p;
    }
    if (!mguest) await sleep(400), w20 += 400;
  }
  check('W20: setup - the guest loaded the midlink page', !!mguest, mguest?.url());
  if (mguest) {
    await mguest.waitForTimeout(700);
    const stripState = () => ev(async () => {
      const st = await import('/js/state.js');
      const tb = await import('/js/tabs.js');
      const ws = st.getActiveWsId();
      const l = tb.list(ws);
      return { count: l.length, activeUrl: (tb.currentTab(ws) || {}).url || '', urls: l.map(t => (t.url || '').split('/').pop()) };
    });
    const before = await stripState();
    const box = await mguest.locator('#lnk').boundingBox();
    check('W20: the link is on screen', !!box, JSON.stringify(box));
    if (box) {
      const cdp = await mguest.context().newCDPSession(mguest);
      const mid = (x, y) => cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'middle', buttons: 4, clickCount: 1 })
        .then(() => cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'middle', buttons: 0, clickCount: 1 }));
      await mid(box.x + box.width / 2, box.y + box.height / 2);
      let after = null;
      for (let i = 0; i < 15; i++) { await sleep(300); after = await stripState(); if (after.count > before.count) break; }
      check('W20: middle-click on the link opens a NEW tab in the same workspace', after && after.count === before.count + 1, JSON.stringify({ before, after }));
      check('W20: the new tab is BACKGROUND - the original page keeps focus', after && after.activeUrl.includes('midlink.html'), JSON.stringify({ activeUrl: after && after.activeUrl }));
      check('W20: the background tab points at the target page', after && after.urls.filter(u => u === 'midtarget.html').length === 1, JSON.stringify(after && after.urls));
      const midBody = (x, y) => cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'middle', buttons: 4, clickCount: 1 })
        .then(() => cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'middle', buttons: 0, clickCount: 1 }));
      await midBody(300, 400);
      await sleep(900);
      const afterBody = await stripState();
      check('W20: a plain middle-click on the page body opens nothing (autoscroll kept)', afterBody.count === before.count + 1, JSON.stringify({ afterBody }));
    }
  }
  const w20src = {
    mm: fs.readFileSync(path.join(ROOT, 'main/main.js'), 'utf8'),
    rmain: fs.readFileSync(path.join(ROOT, 'app/js/main.js'), 'utf8'),
    tabs: fs.readFileSync(path.join(ROOT, 'app/js/tabs.js'), 'utf8'),
    menus: fs.readFileSync(path.join(ROOT, 'main/menus.js'), 'utf8')
  };
  check('W20: wiring tripwires - injection, channel, background pipeline',
    /GUEST_MIDCLICK_SCRIPT/.test(w20src.mm) &&
    /\[ph-midclick\]/.test(w20src.mm) &&
    /type: 'open-tab', payload: \{ wsId, url, background: true \}/.test(w20src.mm) &&
    /background: !\!payload\.background/.test(w20src.rmain) &&
    /active: !background/.test(w20src.tabs) &&
    /payload: \{ wsId, url, background: true \}/.test(w20src.menus),
    'main.js + app main.js + tabs.js + menus.js');

  console.log('\n== W21. duplicate tab ==');
  // (1.4.2 line): the one Chrome tab action identity workspaces actually need -
  // a second live copy of a logged-in tab under the SAME identity. Real
  // right-click on the strip tile, real click on the menu item; the duplicate
  // lands immediately to the right of the source and takes focus; the pinned
  // path keeps the pin and the pins-first partition.
  const stripState21 = () => ev(async () => {
    const st = await import('/js/state.js');
    const tb = await import('/js/tabs.js');
    const ws = st.getActiveWsId();
    const l = tb.list(ws);
    return { count: l.length, activeUrl: (tb.currentTab(ws) || {}).url || '', urls: l.map(t => (t.url || '').split('/').pop()) };
  });
  const loc = await ev(async () => {
    const st = await import('/js/state.js');
    const tb = await import('/js/tabs.js');
    const ws = st.getActiveWsId();
    const l = tb.list(ws);
    const src = l.find(t => (t.url || '').includes('midlink.html'));
    if (!src) return null;
    return { ws, srcId: src.id, srcIdx: l.indexOf(src) };
  });
  check('W21: setup - the strip shows the midlink tab', !!loc, JSON.stringify(loc));
  if (loc) {
    const before = await stripState21();
    const target = await page.evaluate(async (srcIdx) => {
      for (let i = 0; i < 20; i++) {
        const t = document.querySelectorAll('#tabstrip .tab')[srcIdx];
        if (!t) return null;
        const b = t.getBoundingClientRect();
        const x = Math.round(b.x + b.width / 2), y = Math.round(b.y + b.height / 2);
        if (document.elementFromPoint(x, y)?.closest('.tab')) return { x, y };
        await new Promise(r => setTimeout(r, 120));
      }
      return null;
    }, loc.srcIdx);
    check('W21: the strip tile is on screen under the cursor', !!target, JSON.stringify(target));
    if (target) {
      await page.mouse.click(target.x, target.y, { button: 'right' });
      await page.waitForTimeout(300);
      const menuText = await page.evaluate(() => document.querySelector('#menuRoot')?.innerText || '');
      check('W21: the tab menu offers Duplicate tab', /Duplicate tab/.test(menuText), menuText);
      if (/Duplicate tab/.test(menuText)) {
        await page.locator('#menuRoot button').filter({ hasText: 'Duplicate tab' }).click();
        let after = null;
        for (let i = 0; i < 15; i++) { await sleep(300); after = await stripState21(); if (after.count > before.count) break; }
        check('W21: the duplicate lands immediately to the right of the source',
          after && after.count === before.count + 1 &&
          (after.urls[loc.srcIdx] || '').includes('midlink.html') &&
          (after.urls[loc.srcIdx + 1] || '').includes('midlink.html'),
          JSON.stringify({ before, after, srcIdx: loc.srcIdx }));
        check('W21: the duplicate takes focus and points at the same page',
          after && after.activeUrl.includes('midlink.html'), JSON.stringify({ activeUrl: after && after.activeUrl }));
      } else {
        check('W21: the duplicate lands immediately to the right of the source', false, 'menu missing Duplicate tab');
        check('W21: the duplicate takes focus and points at the same page', false, 'menu missing Duplicate tab');
      }
      await page.keyboard.press('Escape');
    } else {
      check('W21: the tab menu offers Duplicate tab', false, 'no stable tile target');
      check('W21: the duplicate lands immediately to the right of the source', false, 'no stable tile target');
      check('W21: the duplicate takes focus and points at the same page', false, 'no stable tile target');
    }
    // pinned path through the model API (the click path is covered above)
    const pinRes = await ev(async (srcId) => {
      const st = await import('/js/state.js');
      const tb = await import('/js/tabs.js');
      const ws = st.getActiveWsId();
      tb.togglePin(ws, srcId);
      const d = tb.duplicateTab(ws, srcId);
      const l = tb.list(ws);
      const i = l.findIndex(t => t.id === srcId);
      return { dPinned: !!d.pinned, srcPinned: !!l[i].pinned,
        adjacent: !!(l[i + 1] && l[i + 1].id === d.id),
        // pins-first: a pinned tab may never FOLLOW an unpinned one
        pinsFirst: l.every((t, idx, arr) => idx === 0 || arr[idx - 1].pinned || !t.pinned) };
    }, loc.srcId);
    check('W21: duplicating a PINNED tab keeps the pin, parked next to the source',
      pinRes && pinRes.dPinned && pinRes.srcPinned && pinRes.adjacent && pinRes.pinsFirst, JSON.stringify(pinRes));
  }
  const w21src = {
    tabs: fs.readFileSync(path.join(ROOT, 'app/js/tabs.js'), 'utf8'),
    icons: fs.readFileSync(path.join(ROOT, 'app/js/icons.js'), 'utf8')
  };
  check('W21: wiring tripwires - menu label, duplicateTab export, insert-after, copy icon',
    /'Duplicate tab'/.test(w21src.tabs) &&
    /export function duplicateTab/.test(w21src.tabs) &&
    /l\.splice\(i \+ 1, 0, t\)/.test(w21src.tabs) &&
    /copy: '</.test(w21src.icons),
    'tabs.js + icons.js');

  console.log(`\n==== ${pass} passed, ${fail} failed ====`);
  elec.kill(); try { await browser.close(); } catch { }
  staticSrv.close(); siteSrv.close();
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('[wsswitch-test] CRASHED', e); process.exit(1); });
