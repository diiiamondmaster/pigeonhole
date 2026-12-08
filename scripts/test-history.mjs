#!/usr/bin/env node
// Per-workspace history manager E2E (the 1.3.0 line). Boots the real app and
// drives the chrome through the bridge + real keyboard/click paths:
//   HI1 the bridge exposes history get/remove/clear; a fresh workspace is empty
//   HI2 consecutive same-URL entries dedupe (title updates in place): 9 adds -> 7 rows
//   HI3 the full list comes back newest first with exact titles
//   HI4 the address-bar suggestion snapshot mirrors the store (same 7)
//   HI5 Ctrl+H opens the history modal for the active workspace (real key path)
//   HI6 the modal lists all 7 entries with a "7 of 7" count
//   HI7 search filters live ("alpha" -> 2 of 7), reveals Delete shown (2) and
//       hides it again when the filter clears
//   HI8 Delete shown removes exactly the matching entries (after confirm)
//   HI9 the per-entry X removes exactly that entry
//   HI10-HI13 range clears through the toolbar button + confirm, seeded with
//        controlled timestamps: hour / day / week remove exactly their slice,
//        Everything empties the workspace and shows the empty state
//   HI14 isolation: a second workspace starts empty and stays separate
//   HI15 bad IPC input is rejected loudly (bad range, bad ws id)
//   HI16 clicking a row closes the modal and opens that page in the workspace
//   HI17 the workspace context menu carries a History item that opens the modal
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_PORT = 8222;
const SITE_PORT = 8223;
const CDP_PORT = 9272;
const CFG = '/tmp/hist-cfg';
const APP_URL = `http://127.0.0.1:${APP_PORT}`;
const SITE_URL = `http://127.0.0.1:${SITE_PORT}`;

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? '  [' + String(detail).slice(0, 300) + ']' : ''}`); }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const staticSrv = (dir) => http.createServer((req, res) => {
  try {
    let rel = decodeURIComponent((req.url || '/').split('?')[0]);
    if (rel === '/') rel = '/index.html';
    const file = path.join(dir, path.normalize(rel));
    if (!file.startsWith(dir)) { res.statusCode = 403; return res.end(); }
    res.setHeader('content-type', { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(file)] || 'application/octet-stream');
    res.end(fs.readFileSync(file));
  } catch { res.statusCode = 404; res.end('nf'); }
});

// the tiny target site: any path serves the same marker page (no repo clutter)
const siteSrv = () => http.createServer((req, res) => {
  res.setHeader('content-type', 'text/html');
  res.end('<!doctype html><html><body><h1 id="mk">hist-target</h1></body></html>');
});

async function bootApp() {
  fs.rmSync(CFG, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  const env = {
    ...process.env,
    PH_E2E: '1', PH_POOL_OFF: '1', PH_APP_URL: `${APP_URL}/index.html`,
    XDG_CONFIG_HOME: CFG, DISPLAY: process.env.DISPLAY || ':96', ELECTRON_ENABLE_LOGGING: '1'
  };
  const elec = spawn(path.join(ROOT, 'node_modules/electron/dist/electron'),
    [ROOT, '--serve-dev', `--remote-debugging-port=${CDP_PORT}`, '--no-sandbox', '--enable-unsafe-swiftshader'],
    { env, stdio: ['ignore', 'ignore', 'ignore'] });
  const t0 = Date.now();
  let browser = null;
  while (!browser) {
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`); }
    catch { if (Date.now() - t0 > 40000) throw new Error('electron never came up'); await sleep(400); }
  }
  let page = null;
  while (!page) {
    for (const ctx of browser.contexts()) for (const p of ctx.pages()) if (p.url().startsWith(APP_URL)) page = p;
    if (!page) await sleep(300);
  }
  await page.waitForTimeout(2200);
  return { browser, page, elec };
}

async function main() {
  await new Promise(r => staticSrv(path.join(ROOT, 'app')).listen(APP_PORT, '127.0.0.1', () => r()));
  const site = siteSrv();
  await new Promise(r => site.listen(SITE_PORT, '127.0.0.1', () => r()));
  const { page, elec } = await bootApp();
  const call = (fn, ...args) => page.evaluate(`(${fn})(${args.map(a => JSON.stringify(a)).join(',')})`);

  const ws1 = await call(() => window.pigeonhole.state().then(s => s.workspaces[0].id));
  const now = Date.now();
  const MIN = 60e3, HOUR = 3600e3, DAY = 86400e3;
  // 9 adds, two consecutive same-URL pairs -> 7 stored entries. The dedupe
  // keeps the FIRST timestamp (in-place title update), which the range math
  // below accounts for.
  const seed = [
    { url: `${SITE_URL}/alpha-old`, title: 'alpha-old', at: now - 10 * DAY },
    { url: `${SITE_URL}/dupe-target`, title: 'dupe-first', at: now - 9 * DAY },
    { url: `${SITE_URL}/dupe-target`, title: 'dupe-second', at: now - 8.5 * DAY },
    { url: `${SITE_URL}/beta-two`, title: 'beta-two', at: now - 8 * DAY },
    { url: `${SITE_URL}/gamma-three`, title: 'gamma-three', at: now - 6 * DAY },
    { url: `${SITE_URL}/delta-four`, title: 'delta-four', at: now - 4 * DAY },
    { url: `${SITE_URL}/epsilon-five`, title: 'epsilon-five', at: now - 2 * DAY },
    { url: `${SITE_URL}/alpha-one`, title: 'alpha-again', at: now - 3 * HOUR },
    { url: `${SITE_URL}/alpha-one`, title: 'alpha-final', at: now - 5 * MIN }
  ];

  // ---------- HI1: the bridge ----------
  console.log('\n== HI1. the bridge ==');
  const bridge = await call(() => {
    const h = window.pigeonhole.history;
    return { get: typeof h.get, remove: typeof h.remove, clear: typeof h.clear };
  });
  check('HI1: history.get/remove/clear are exposed on the bridge',
    bridge.get === 'function' && bridge.remove === 'function' && bridge.clear === 'function', JSON.stringify(bridge));
  const empty = await call(async (id) => (await window.pigeonhole.history.get(id)).length, ws1);
  check('HI1: a fresh workspace has no history', empty === 0, String(empty));

  // ---------- HI2/HI3: seeding + dedupe + order ----------
  console.log('\n== HI2/HI3. seed + dedupe + order ==');
  for (const e of seed) await call((id, en) => window.pigeonhole.history.add(id, en), ws1, e);
  const seeded = await call(async (id) => await window.pigeonhole.history.get(id), ws1);
  check('HI2: 9 adds with two consecutive same-URL pairs store 7 entries', seeded.length === 7, JSON.stringify(seeded.length));
  check('HI2: the consecutive repeats updated the titles in place',
    seeded[0] && seeded[0].title === 'alpha-final' && seeded.some(e => e.title === 'dupe-second' && e.at === now - 9 * DAY),
    JSON.stringify(seeded.slice(0, 2)));
  const gotTitles = seeded.map(e => e.title);
  check('HI3: the full list comes back newest first',
    JSON.stringify(gotTitles) === JSON.stringify(['alpha-final', 'epsilon-five', 'delta-four', 'gamma-three', 'beta-two', 'dupe-second', 'alpha-old']),
    JSON.stringify(gotTitles));

  // ---------- HI4: the suggestion snapshot mirrors the store ----------
  const snapLen = await call(async (id) => {
    const S = await import('/js/state.js');
    await S.refresh();
    return S.historyFor(id).length;
  }, ws1);
  check('HI4: the address-bar suggestion snapshot mirrors the store (7)', snapLen === 7, String(snapLen));

  // ---------- HI5/HI6: Ctrl+H opens the modal ----------
  console.log('\n== HI5/HI6. the modal ==');
  await page.keyboard.press('Control+h');
  await sleep(900);
  const modal = await call(() => {
    const head = document.querySelector('#modalRoot .modal-head h2');
    const rows = [...document.querySelectorAll('#modalRoot .hist-row .hist-title')].map(t => t.textContent);
    const count = document.querySelector('#modalRoot .hist-count');
    return { title: head ? head.textContent : '', rows, count: count ? count.textContent : '' };
  });
  check('HI5: Ctrl+H opens the history modal for the active workspace', /History/.test(modal.title) && modal.title.length > 9, JSON.stringify(modal.title));
  check('HI6: the modal lists all 7 entries newest first',
    modal.rows.length === 7 && modal.rows[0] === 'alpha-final', JSON.stringify(modal.rows));
  check('HI6: the count reads 7 of 7', modal.count === '7 of 7', JSON.stringify(modal.count));

  // ---------- HI7/HI8: search + Delete shown ----------
  console.log('\n== HI7/HI8. search + delete shown ==');
  const filtered = await call(() => {
    const i = document.querySelector('#modalRoot .hist-search');
    i.value = 'alpha';
    i.dispatchEvent(new Event('input', { bubbles: true }));
    return {
      rows: [...document.querySelectorAll('#modalRoot .hist-row .hist-title')].map(t => t.textContent),
      count: document.querySelector('#modalRoot .hist-count').textContent,
      delLabel: ([...document.querySelectorAll('#modalRoot button')].find(b => /^Delete shown/.test(b.textContent || '')) || {}).textContent || null
    };
  });
  check('HI7: search filters live (alpha -> 2 of 7)',
    filtered.rows.length === 2 && filtered.count === '2 of 7', JSON.stringify(filtered));
  check('HI7: Delete shown appears with the match count', filtered.delLabel === 'Delete shown (2)', JSON.stringify(filtered.delLabel));
  const noFilterDel = await call(() => {
    const i = document.querySelector('#modalRoot .hist-search');
    i.value = '';
    i.dispatchEvent(new Event('input', { bubbles: true }));
    // a hidden button stays in the DOM - require it to actually render
    return [...document.querySelectorAll('#modalRoot button')].some(b => /^Delete shown/.test(b.textContent || '') && b.style.display !== 'none');
  });
  check('HI7: Delete shown hides when the filter is cleared', noFilterDel === false, String(noFilterDel));
  // re-filter and delete the shown entries through the confirm dialog
  await call(() => {
    const i = document.querySelector('#modalRoot .hist-search');
    i.value = 'alpha';
    i.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await sleep(250);
  await call(() => { [...document.querySelectorAll('#modalRoot button')].find(b => /^Delete shown/.test(b.textContent || '')).click(); });
  await sleep(500);
  const hasConfirm = await call(() => !![...document.querySelectorAll('#modalRoot .modal-foot button')].find(b => b.textContent === 'Delete'));
  check('HI8: deleting shown entries asks for confirmation', hasConfirm === true, String(hasConfirm));
  await call(() => { [...document.querySelectorAll('#modalRoot .modal-foot button')].find(b => b.textContent === 'Delete').click(); });
  await sleep(700);
  const afterDel = await call(async (id) => {
    const count = document.querySelector('#modalRoot .hist-count').textContent;
    const store = await window.pigeonhole.history.get(id);
    return { count, storeTitles: store.map(e => e.title) };
  }, ws1);
  check('HI8: exactly the alpha entries are gone (5 remain, modal refreshed)',
    afterDel.count === '0 of 5' && JSON.stringify(afterDel.storeTitles) === JSON.stringify(['epsilon-five', 'delta-four', 'gamma-three', 'beta-two', 'dupe-second']),
    JSON.stringify(afterDel));

  // ---------- HI9: per-entry delete ----------
  console.log('\n== HI9. per-entry delete ==');
  // lift the stale filter first so the full list is rendered again
  await call(() => {
    const i = document.querySelector('#modalRoot .hist-search');
    i.value = '';
    i.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await sleep(300);
  await call(() => {
    const row = [...document.querySelectorAll('#modalRoot .hist-row')].find(r => r.querySelector('.hist-title').textContent === 'epsilon-five');
    row.querySelector('.hist-del').click();
  });
  await sleep(600);
  const afterOne = await call(async (id) => (await window.pigeonhole.history.get(id)).map(e => e.title), ws1);
  check('HI9: the X removes exactly that entry (4 remain)',
    JSON.stringify(afterOne) === JSON.stringify(['delta-four', 'gamma-three', 'beta-two', 'dupe-second']), JSON.stringify(afterOne));

  // ---------- HI10-HI13: range clears (toolbar button + confirm) ----------
  console.log('\n== HI10-HI13. clear ranges ==');
  await call(() => { document.querySelector('#modalRoot .modal-foot button').click(); });
  await sleep(400);
  const ranges = [
    { url: `${SITE_URL}/r-now`, title: 'r-now', at: Date.now() },
    { url: `${SITE_URL}/r-5m`, title: 'r-5m', at: Date.now() - 5 * MIN },
    { url: `${SITE_URL}/r-3h`, title: 'r-3h', at: Date.now() - 3 * HOUR },
    { url: `${SITE_URL}/r-2d`, title: 'r-2d', at: Date.now() - 2 * DAY },
    { url: `${SITE_URL}/r-10d`, title: 'r-10d', at: Date.now() - 10 * DAY }
  ];
  for (const e of ranges) await call((id, en) => window.pigeonhole.history.add(id, en), ws1, e);
  await call(() => { document.querySelector('#historyBtn').click(); });
  await sleep(800);
  const btnModal = await call(() => {
    const head = document.querySelector('#modalRoot .modal-head h2');
    return { title: head ? head.textContent : '', count: document.querySelector('#modalRoot .hist-count').textContent };
  });
  check('HI10: the toolbar clock button opens the modal (9 entries now)',
    /History/.test(btnModal.title) && btnModal.count === '9 of 9', JSON.stringify(btnModal));

  const clearRange = async (label) => {
    await call((l) => { [...document.querySelectorAll('#modalRoot .hist-range')].find(b => b.textContent === l).click(); }, label);
    await sleep(450);
    const ok = await call(() => !![...document.querySelectorAll('#modalRoot .modal-foot button')].find(b => b.textContent === 'Clear'));
    if (!ok) return { confirm: false };
    await call(() => { [...document.querySelectorAll('#modalRoot .modal-foot button')].find(b => b.textContent === 'Clear').click(); });
    await sleep(700);
    return await call(async (id) => ({ confirm: true, titles: (await window.pigeonhole.history.get(id)).map(e => e.title) }), ws1);
  };

  const h1 = await clearRange('Last hour');
  check('HI10: Last hour removes exactly the two recent entries (confirm + 7 remain)',
    h1.confirm && JSON.stringify(h1.titles) === JSON.stringify(['r-10d', 'r-2d', 'r-3h', 'delta-four', 'gamma-three', 'beta-two', 'dupe-second']),
    JSON.stringify(h1.titles));
  const h2 = await clearRange('Last 24 hours');
  check('HI11: Last 24 hours removes the 3h-old entry (6 remain)',
    h2.confirm && JSON.stringify(h2.titles) === JSON.stringify(['r-10d', 'r-2d', 'delta-four', 'gamma-three', 'beta-two', 'dupe-second']),
    JSON.stringify(h2.titles));
  const h3 = await clearRange('Last 7 days');
  check('HI12: Last 7 days removes the 2d/4d/6d-old entries (3 remain)',
    h3.confirm && JSON.stringify(h3.titles) === JSON.stringify(['r-10d', 'beta-two', 'dupe-second']),
    JSON.stringify(h3.titles));
  await call(() => { [...document.querySelectorAll('#modalRoot .hist-range')].find(b => b.textContent === 'Everything').click(); });
  await sleep(450);
  await call(() => { [...document.querySelectorAll('#modalRoot .modal-foot button')].find(b => b.textContent === 'Clear').click(); });
  await sleep(700);
  const emptied = await call(async (id) => ({
    store: (await window.pigeonhole.history.get(id)).length,
    emptyShown: !!document.querySelector('#modalRoot .hist-empty'),
    count: document.querySelector('#modalRoot .hist-count').textContent
  }), ws1);
  check('HI13: Everything empties the workspace and shows the empty state',
    emptied.store === 0 && emptied.emptyShown === true && emptied.count === '', JSON.stringify(emptied));

  // ---------- HI14: isolation ----------
  console.log('\n== HI14. isolation ==');
  const ws2 = await call(() => window.pigeonhole.workspaces.create().then(w => w.id));
  const ws2Len = await call(async (id) => (await window.pigeonhole.history.get(id)).length, ws2);
  const clearEmpty = await call(async (id) => window.pigeonhole.history.clear(id, 'all'), ws2);
  check('HI14: a second workspace starts empty and clearing it is a no-op',
    ws2Len === 0 && clearEmpty.removed === 0, JSON.stringify({ ws2Len, clearEmpty }));

  // ---------- HI15: bad IPC input ----------
  console.log('\n== HI15. bad input rejected ==');
  let badRange = false, badId = false;
  try { await call((id) => window.pigeonhole.history.clear(id, 'fortnight'), ws1); } catch { badRange = true; }
  try { await call(() => window.pigeonhole.history.get('bad id!')); } catch { badId = true; }
  check('HI15: an unknown range is rejected loudly', badRange === true);
  check('HI15: a malformed workspace id is rejected loudly', badId === true);

  // ---------- HI16: clicking a row opens the page ----------
  console.log('\n== HI16. row click opens the page ==');
  await call(() => { document.querySelector('#modalRoot .modal-foot button').click(); });
  await sleep(300);
  await call((id, en) => window.pigeonhole.history.add(id, en), ws1, { url: `${SITE_URL}/open-me`, title: 'open-me', at: Date.now() });
  await call(() => { document.querySelector('#historyBtn').click(); });
  await sleep(700);
  await call(() => {
    const row = [...document.querySelectorAll('#modalRoot .hist-row')].find(r => r.querySelector('.hist-title').textContent === 'open-me');
    row.click();
  });
  await sleep(1200);
  const opened = await call(async ([id, want]) => {
    const T = await import('/js/tabs.js');
    const modalGone = !document.querySelector('#modalRoot .hist-list');
    const tab = T.currentTab(id);
    return { modalGone, url: tab ? tab.url : '' };
  }, [ws1, `${SITE_URL}/open-me`]);
  check('HI16: clicking a row closes the modal and opens the page in the workspace',
    opened.modalGone && opened.url === `${SITE_URL}/open-me`, JSON.stringify(opened));

  // ---------- HI17: the context menu carries History ----------
  console.log('\n== HI17. context menu ==');
  const ctxOk = await call(async () => {
    const tile = document.querySelector('#wsTiles .ws-tile');
    if (!tile) return { found: false };
    tile.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 350));
    const item = [...document.querySelectorAll('#menuRoot .mi')].find(b => (b.textContent || '').trim() === 'History…');
    if (!item) return { found: false, labels: [...document.querySelectorAll('#menuRoot .mi')].map(b => (b.textContent || '').trim()) };
    item.click();
    await new Promise(r => setTimeout(r, 700));
    return { found: true, opened: /History/.test((document.querySelector('#modalRoot .modal-head h2') || {}).textContent || '') };
  });
  check('HI17: the workspace context menu has History… and it opens the modal',
    ctxOk.found === true && ctxOk.opened === true, JSON.stringify(ctxOk));

  // ---------- HI18: guest-page Ctrl+H (source-level tripwire) ----------
  // The modal opens from the topbar / chrome Ctrl+H / context menu, but the
  // history manager's own shortcut must also fire while focus is inside a
  // web page - that path goes through the guest-side mapShortcut, not the
  // chrome keydown handler. Same tripwire style as wsswitch W14.
  console.log('\n== HI18. guest keyboard tripwire ==');
  const gsrc = fs.readFileSync(path.join(ROOT, 'main/main.js'), 'utf8');
  check('HI18: guest pages map Ctrl+H to the history action (before-input-event path)',
    /k === 'h'\) return \{ action: 'history' \}/.test(gsrc), 'mapShortcut');

  console.log(`\n==== history suite: ${pass} passed, ${fail} failed ====`);
  elec.kill('SIGKILL');
  site.close();
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('suite crashed:', e); process.exit(2); });
