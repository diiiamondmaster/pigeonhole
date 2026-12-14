#!/usr/bin/env node
// Workspace-switch integrity + idle-suspension E2E (run 12B, v1.3.0-beta.8).
// Owner-reported: "tabs are sometimes buggy between workspaces and do not
// properly show what each workspace actually has open when switching", and
// "substantial slow-downs over long term usage".
//   SW1 the strip shows the ACTIVE workspace across real switch cycles while
//       a background workspace's page keeps firing title/loading events
//   SW2 the chatty background page never repaints the visible strip (the
//       reported bug: render(bgWs) painted the WRONG workspace's tabs)
//   SW3 creating a tab in a BACKGROUND workspace leaves the strip alone
//   SW4 sweepIdleWorkspaces({force}) tears hidden workspaces' webviews down
//       (views cleared, DOM webview count drops, tabs suspended, metadata kept)
//   SW5 the ACTIVE workspace is never swept
//   SW6 switching back after suspension lazy-wakes: the ACTIVE tab attaches
//       and reloads; background tabs stay suspended until first opened
//       (on-demand attach); strip correct from preserved metadata
//   SW7 per-tab zoom survives a suspend/resume cycle
//   SW8 source tripwires: render() active-ws guard, exported threshold,
//       switchWorkspace idle bookkeeping, sweep interval, dom-ready zoom re-apply
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_PORT = 8193;
const CDP_PORT = 9273;
const CFG = '/tmp/wssync-cfg';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? '  [' + String(detail).slice(0, 300) + ']' : ''}`); }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// server: /chatty self-updates its title forever (page-title-updated storm);
// /mark marks its body; everything else serves the app dir
const srv = http.createServer((req, res) => {
  const rel = decodeURIComponent((req.url || '/').split('?')[0]);
  if (rel.startsWith('/chatty')) {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(`<!doctype html><html><head><title>chatty</title></head><body>
      <div id="n">0</div><div id="mark">CHATTY</div><script>
      let n = 0; setInterval(() => { n++; document.getElementById('n').textContent = n;
        document.title = 'chatty-' + (n % 4); }, 250);
      </script></body></html>`);
    return;
  }
  if (rel.startsWith('/mark')) {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(`<!doctype html><html><body><div id="n">0</div><div id="mark">${rel.slice(1)}</div><script>
      let n = 0; setInterval(() => { n++; document.getElementById('n').textContent = n; }, 400);
      </script></body></html>`);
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
  const elec = spawn(path.join(ROOT, 'node_modules/electron/dist/electron'), [ROOT, '--serve-dev', `--remote-debugging-port=${CDP_PORT}`, '--no-sandbox', '--enable-unsafe-swiftshader'], { env, stdio: ['ignore', 'ignore', 'ignore'] });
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
  await page.waitForTimeout(2500);
  return { browser, page, elec };
}

async function main() {
  await new Promise(r => srv.listen(APP_PORT, '127.0.0.1', r));
  const { browser, page, elec } = await bootApp();
  const exited = new Promise(r => elec.on('exit', () => r(true)));
  const ev = (fn, ...args) => page.evaluate(fn, ...args);

  const newWs = () => ev(async () => {
    const { refresh } = await import('/js/state.js');
    const { id } = await window.pigeonhole.workspaces.create({});
    await refresh();
    return id;
  });
  const openIn = (wsId, url) => ev(async ([wsId, url]) => {
    const Tabs = await import('/js/tabs.js');
    Tabs.createTab(wsId, { url, active: true });
    return true;
  }, [wsId, url]);
  const switchTo = (wsId) => ev(async ([wsId]) => {
    const Tabs = await import('/js/tabs.js');
    Tabs.switchWorkspace(wsId);
    return true;
  }, [wsId]);
  const tabIds = (wsId) => ev(async ([wsId]) => {
    const Tabs = await import('/js/tabs.js');
    return Tabs.list(wsId).map(t => t.id);
  }, [wsId]);
  const stripIds = () => ev(() => [...document.querySelectorAll('#tabstrip .tab')].map(t => t.getAttribute('data-tab')));
  const domWebviews = () => ev(() => document.querySelectorAll('webview').length);
  const viewsOf = (wsId) => ev(async ([wsId]) => {
    const Tabs = await import('/js/tabs.js');
    return Tabs.containerFor(wsId).views.size;
  }, [wsId]);

  console.log('\n== SW1/SW2. strip integrity across switches with a chatty background ==');
  const wsA = await newWs();
  const wsB = await newWs();
  await openIn(wsA, `http://127.0.0.1:${APP_PORT}/chatty`);
  await openIn(wsB, `http://127.0.0.1:${APP_PORT}/markB`);
  await switchTo(wsA); await sleep(1000);
  await switchTo(wsB); await sleep(1500);   // A chatters in the background the whole time
  const s1 = await stripIds(), bTabs = await tabIds(wsB), aTabs = await tabIds(wsA);
  check('SW2 the chatty background ws never repaints the visible strip (strip == active B)', s1.length === bTabs.length && s1.every((id, i) => id === bTabs[i]), JSON.stringify({ strip: s1, b: bTabs, a: aTabs }));
  await switchTo(wsA); await sleep(700);
  const s2 = await stripIds();
  check('SW1a strip follows the ACTIVE ws on switch-in (now A)', s2.length === aTabs.length && s2.every((id, i) => id === aTabs[i]), JSON.stringify(s2));
  await switchTo(wsB); await sleep(700);
  const s3 = await stripIds();
  check('SW1b and back to B again', s3.length === bTabs.length && s3.every((id, i) => id === bTabs[i]), JSON.stringify(s3));

  console.log('\n== SW3. background tab creation leaves the strip alone ==');
  const stripBefore = await stripIds();
  await ev(async ([wsA, url]) => {
    const Tabs = await import('/js/tabs.js');
    Tabs.openInWorkspace(wsA, url, { focus: false });
    return true;
  }, [wsA, `http://127.0.0.1:${APP_PORT}/markBg`]);
  await sleep(500);
  const stripAfter = await stripIds();
  const aTabsNow = await tabIds(wsA);
  check('SW3 the strip did not repaint (still B, the active ws)', JSON.stringify(stripAfter) === JSON.stringify(stripBefore), JSON.stringify({ before: stripBefore, after: stripAfter }));
  check('SW3b the background tab EXISTS in its own workspace (A grew to 2)', aTabsNow.length === 2, JSON.stringify(aTabsNow));

  console.log('\n== SW4/SW5. idle suspension of hidden workspaces ==');
  const beforeViewsA = await viewsOf(wsA), beforeDoms = await domWebviews();
  const suspended = await ev(async () => {
    const Tabs = await import('/js/tabs.js');
    return Tabs.sweepIdleWorkspaces({ force: true });
  });
  const afterViewsA = await viewsOf(wsA), afterDoms = await domWebviews();
  const bViews = await viewsOf(wsB);
  const aModel = await ev(async ([wsA]) => {
    const Tabs = await import('/js/tabs.js');
    return Tabs.list(wsA).map(t => ({ url: t.url, title: t.title, suspended: !!t.suspended, active: !!t.active }));
  }, [wsA]);
  check('SW4 force sweep reported the hidden workspace suspended', suspended >= 1, String(suspended));
  check('SW4b hidden ws views torn down (views map emptied)', beforeViewsA > 0 && afterViewsA === 0, `${beforeViewsA} -> ${afterViewsA}`);
  check('SW4c every hidden ws swept - only the ACTIVE ws keeps DOM webviews', afterDoms === bViews, `${beforeDoms} -> ${afterDoms}; active ws has ${bViews} views`);
  check('SW4d the ACTIVE workspace kept its views (never swept)', bViews >= 1, String(bViews));
  check('SW4e suspended tabs keep url+title metadata', aModel.length === 2 && aModel.every(t => /mark|chatty/.test(t.url)) && aModel.every(t => t.suspended === true), JSON.stringify(aModel));

  console.log('\n== SW6/SW7. switch back after suspension lazy-wakes (active tab only) ==');
  await switchTo(wsA); await sleep(1500);
  const backViews = await viewsOf(wsA);
  const domsBack = await domWebviews();
  check('SW6a lazy wake attaches the ACTIVE tab only (one view, not one per tab)', backViews === 1, String(backViews));
  check('SW6b DOM webviews restored for the active tab only', domsBack === afterDoms + 1, `${afterDoms} + 1 -> ${domsBack}`);
  const reattached = await ev(async ([wsA]) => {
    const Tabs = await import('/js/tabs.js');
    const t = Tabs.list(wsA).find(t => t.active);
    return { url: t.url, title: t.title, domReady: t.domReady, n: await Tabs.webviewOf(wsA, t).executeJavaScript('document.getElementById("n")?.textContent || ""', false) };
  }, [wsA]);
  check('SW6c the re-attached tab actually reloaded (page alive)', reattached.n !== '' && reattached.domReady === true, JSON.stringify(reattached));
  const stripAfterResume = await stripIds();
  const aTabs2 = await tabIds(wsA);
  check('SW6d the strip shows the resumed ws correctly from metadata', stripAfterResume.length === aTabs2.length && stripAfterResume.every((id, i) => id === aTabs2[i]), JSON.stringify(stripAfterResume));

  // the other half of the lazy wake: the skipped background tab attaches on
  // its first activation - the click loads that page and only that page
  const onDemand = await ev(async ([wsA]) => {
    const Tabs = await import('/js/tabs.js');
    const bg = Tabs.list(wsA).find(t => !t.active && t.suspended);
    if (!bg) return null;
    Tabs.activateTab(wsA, bg.id);
    return { id: bg.id, url: bg.url };
  }, [wsA]);
  await sleep(1200);
  const odViews = await viewsOf(wsA);
  const odDoms = await domWebviews();
  const odAlive = await ev(async ([wsA]) => {
    const Tabs = await import('/js/tabs.js');
    const t = Tabs.list(wsA).find(x => x.active);
    return { suspended: !!t.suspended, domReady: !!t.domReady, n: await Tabs.webviewOf(wsA, t).executeJavaScript('document.getElementById("n")?.textContent || ""', false) };
  }, [wsA]);
  check('SW6e the skipped background tab attaches on first activation (wake completes)', onDemand && odViews === 2 && odDoms === afterDoms + 2, JSON.stringify({ onDemand, views: odViews, doms: odDoms }));
  check('SW6f the on-demand tab is alive and no longer suspended', odAlive && odAlive.suspended === false && odAlive.domReady === true && odAlive.n !== '', JSON.stringify(odAlive));

  // zoom across a suspend/resume cycle
  await ev(async ([wsA]) => {
    const Tabs = await import('/js/tabs.js');
    Tabs.setZoom(wsA, 1.2);
    return true;
  }, [wsA]);
  await switchTo(wsB); await sleep(300);
  await ev(async () => { const Tabs = await import('/js/tabs.js'); return Tabs.sweepIdleWorkspaces({ force: true }); });
  await switchTo(wsA); await sleep(1200);
  const zoomState = await ev(async ([wsA]) => {
    const Tabs = await import('/js/tabs.js');
    const t = Tabs.list(wsA).find(t => t.active);
    let factor = null;
    try { factor = await Tabs.webviewOf(wsA, t).getZoomFactor(); } catch { }
    return { model: Tabs.getZoom(wsA), factor };
  }, [wsA]);
  check('SW7 per-tab zoom survives suspension (model + guest factor)', Math.abs(zoomState.model - 1.2) < 0.01 && zoomState.factor && Math.abs(zoomState.factor - 1.2) < 0.01, JSON.stringify(zoomState));

  // ---- SW9. tab drag engine: drop-at-end, pinned-block integrity, middle-click pin protection ----
  // (run 17) triage found two real bugs in initTabDrag: (1) the drop-at-end
  // branch compared a .tab to the strip's lastElementChild - which is the
  // newtab BUTTON, so the condition could never match and dropping a tab on
  // the right half of the last tab never fired; (2) drag ignored pinned-ness
  // entirely - a pin could be dragged out of the pinned block (scattering the
  // 34px compact tabs mid-strip), an unpinned tab could drop inside it, and
  // the stored order broke the pins-first invariant across restarts. Also:
  // middle-click closed pinned tabs - pin now protects from accidental close.
  console.log('\n== SW9. tab drag engine ==');
  const wsD = await newWs();
  await switchTo(wsD); await sleep(500);
  await ev(async ([wsD]) => {
    const Tabs = await import('/js/tabs.js');
    while (Tabs.list(wsD).length < 4) Tabs.createTab(wsD, { url: 'pigeonhole://newtab?ws=' + wsD, active: false, render: false });
    return true;
  }, [wsD]);
  await ev(async ([wsD]) => {
    const Tabs = await import('/js/tabs.js');
    Tabs.togglePin(wsD, Tabs.list(wsD).map(t => t.id)[0]);
    return true;
  }, [wsD]);
  await sleep(120);
  await ev(async ([wsD]) => {
    const Tabs = await import('/js/tabs.js');
    Tabs.togglePin(wsD, Tabs.list(wsD).map(t => t.id)[1]);
    return true;
  }, [wsD]);
  await sleep(120);
  const uiCdp = await page.context().newCDPSession(page);
  const rectsOf = () => ev(() => [...document.querySelectorAll('#tabstrip .tab')].map(el => {
    const r = el.getBoundingClientRect();
    return { id: el.getAttribute('data-tab'), pinned: el.classList.contains('pinned'), x: r.x, y: r.y, w: r.width, h: r.height };
  }));
  const dragTab = async (from, toX) => {
    const y = Math.round(from.y + from.h / 2), x0 = Math.round(from.x + from.w / 2);
    await uiCdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y, button: 'left', buttons: 1, clickCount: 1 });
    await uiCdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + Math.sign(toX - x0) * 16, y, button: 'none', buttons: 1 });
    await uiCdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(toX), y, button: 'none', buttons: 1 });
    await uiCdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(toX), y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(220);
  };
  const midClick = async (r) => {
    const x = Math.round(r.x + r.w / 2), y = Math.round(r.y + r.h / 2);
    await uiCdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'middle', buttons: 4, clickCount: 1 });
    await uiCdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'middle', buttons: 0, clickCount: 1 });
    await sleep(250);
  };

  // SW9a the dead zone: drop the first unpinned tab on the RIGHT HALF of the last tab
  let rects = await rectsOf();
  const pinCount = rects.filter(r => r.pinned).length;
  const dragSrc = rects.filter(r => !r.pinned)[0];
  const lastRect = rects[rects.length - 1];
  await dragTab(dragSrc, lastRect.x + lastRect.w * 0.85);
  const m9a = await tabIds(wsD), s9a = await stripIds();
  check('SW9a dropping past the LAST tab midpoint lands the tab at the END (dead zone fixed)',
    m9a[m9a.length - 1] === dragSrc.id && JSON.stringify(m9a) === JSON.stringify(s9a), JSON.stringify({ m: m9a, s: s9a }));

  // SW9b an unpinned tab dropped over the pinned block parks AFTER the last pin
  rects = await rectsOf();
  const lastU = rects.filter(r => !r.pinned).pop();
  const pinRect = rects.find(r => r.pinned);
  await dragTab(lastU, pinRect.x - 24);
  const m9b = await tabIds(wsD), s9b = await stripIds();
  check('SW9b an unpinned tab dropped over the pinned block parks after the last pin (block integrity)',
    m9b[pinCount] === lastU.id && JSON.stringify(m9b) === JSON.stringify(s9b), JSON.stringify({ m: m9b, s: s9b }));

  // SW9c a pinned tab dragged right clamps INSIDE its own block
  rects = await rectsOf();
  const pinA = rects.filter(r => r.pinned)[0], pinB = rects.filter(r => r.pinned)[1];
  await dragTab(pinA, pinB.x + pinB.w + 14);
  const m9c = await tabIds(wsD), s9c = await stripIds();
  const pinIds = rects.filter(r => r.pinned).map(r => r.id);
  check('SW9c a pinned tab dragged right clamps inside its block (pins swap, boundary holds)',
    m9c[pinCount - 1] === pinA.id && pinIds.every(id => m9c.slice(0, pinCount).includes(id)) &&
    JSON.stringify(m9c) === JSON.stringify(s9c), JSON.stringify({ m: m9c, s: s9c, pinIds }));

  // SW9d middle-click: pinned protected, unpinned still closes
  rects = await rectsOf();
  const pinMid = rects.filter(r => r.pinned)[1];
  await midClick(pinMid);
  const m9d = await tabIds(wsD);
  check('SW9d middle-click does NOT close a pinned tab (pin means keep)', m9d.includes(pinMid.id), JSON.stringify(m9d));
  rects = await rectsOf();
  const unpMid = rects.filter(r => !r.pinned).pop();
  await midClick(unpMid);
  const m9e = await tabIds(wsD);
  check('SW9d middle-click still closes an unpinned tab', !m9e.includes(unpMid.id), JSON.stringify(m9e));

  const tsrc = fs.readFileSync(path.join(ROOT, 'app/js/tabs.js'), 'utf8');
  check('SW9e the drop-at-end branch matches a GROUP boundary, not the strip lastElementChild',
    !tsrc.includes('s === s.parentNode.lastElementChild') && tsrc.includes("nxt.classList.contains('newtab-btn')"));
  check('SW9e finish() enforces the pins-first order (stable partition safety net)',
    tsrc.includes('l.length = 0; l.push(...pins, ...rest);'));

  // ---- SW10. closed-tab reopen + menu move: the remaining pins-first paths ----
  // (run 18) the closed-tab stack stored `pinned` and never read it - a closed
  // PIN came back as a plain unpinned tab at the strip's end (pin loss through
  // a plain Ctrl+Shift+T), and the context menu's Move left/right could walk
  // a pin across the block boundary - the same invariant the run-17 drag
  // fixes protect. reopenClosed now restores pinned + position; moveTab
  // clamps at the group edge and heals the stored order on the way out.
  console.log('\n== SW10. closed-tab reopen + menu-move integrity ==');
  const wsE = await newWs();
  await switchTo(wsE); await sleep(400);
  await ev(async ([wsE, P]) => {
    const Tabs = await import('/js/tabs.js');
    Tabs.createTab(wsE, { url: `http://127.0.0.1:${P}/markA`, active: false, render: false });
    Tabs.createTab(wsE, { url: `http://127.0.0.1:${P}/markB`, active: false, render: false });
    Tabs.createTab(wsE, { url: `http://127.0.0.1:${P}/markC`, active: false, render: false });
    const markA = Tabs.list(wsE).find(t => t.url.includes('markA'));
    Tabs.togglePin(wsE, markA.id);
    return true;
  }, [wsE, APP_PORT]);
  await sleep(150);
  const m10 = await tabIds(wsE);
  const pinA10 = await ev(async ([wsE]) => {
    const Tabs = await import('/js/tabs.js');
    return Tabs.list(wsE).find(t => t.pinned);
  }, [wsE]);
  // SW10a close the PIN, Ctrl+Shift+T brings it back pinned INSIDE the block
  await ev(async ([wsE, id]) => { const Tabs = await import('/js/tabs.js'); Tabs.closeTab(wsE, id); return true; }, [wsE, pinA10.id]);
  await sleep(120);
  await ev(async ([wsE]) => { const Tabs = await import('/js/tabs.js'); Tabs.undoClose(wsE); return true; }, [wsE]);
  await sleep(150);
  const m10a = await tabIds(wsE), s10a = await stripIds();
  const reopenModel = await ev(async ([wsE]) => {
    const Tabs = await import('/js/tabs.js');
    return Tabs.list(wsE).map(t => ({ url: t.url, pinned: !!t.pinned }));
  }, [wsE]);
  check('SW10a a closed PIN reopens PINNED inside the block, untouched tabs keep their positions',
    reopenModel.length === m10.length && reopenModel[0].pinned && reopenModel[0].url.includes('markA') &&
    m10a[1] === m10[1] && m10a[2] === m10[2] && m10a[3] === m10[3] &&
    JSON.stringify(m10a) === JSON.stringify(s10a),
    JSON.stringify({ before: m10, after: m10a, strip: s10a, model: reopenModel }));

  // SW10b an unpinned closed tab reopens at its ORIGINAL index, unpinned
  const markB10 = await ev(async ([wsE]) => {
    const Tabs = await import('/js/tabs.js');
    return Tabs.list(wsE).find(t => t.url.includes('markB'));
  }, [wsE]);
  await ev(async ([wsE, id]) => { const Tabs = await import('/js/tabs.js'); Tabs.closeTab(wsE, id); return true; }, [wsE, markB10.id]);
  await sleep(120);
  await ev(async ([wsE]) => { const Tabs = await import('/js/tabs.js'); Tabs.undoClose(wsE); return true; }, [wsE]);
  await sleep(150);
  const m10b = await ev(async ([wsE]) => {
    const Tabs = await import('/js/tabs.js');
    return Tabs.list(wsE).map(t => ({ url: t.url, pinned: !!t.pinned }));
  }, [wsE]);
  check('SW10b an unpinned closed tab reopens at its original index, unpinned',
    m10b.length === 4 && m10b[2].url.includes('markB') && !m10b[2].pinned && m10b[0].pinned,
    JSON.stringify(m10b));

  // SW10c the context menu's Move left/right CLAMPS at the group boundary
  const before10c = await tabIds(wsE);
  await ev(async ([wsE]) => {
    const Tabs = await import('/js/tabs.js');
    const l = Tabs.list(wsE);
    Tabs.moveTab(wsE, l.find(t => t.pinned).id, 1);      // pin -> onto an unpinned neighbour: no-op
    Tabs.moveTab(wsE, l.find(t => !t.pinned).id, -1);    // unpinned -> onto the pin: no-op
    return true;
  }, [wsE]);
  const afterClamp = await tabIds(wsE);
  check('SW10c a menu move never crosses the pinned-block boundary (both directions clamp)',
    JSON.stringify(before10c) === JSON.stringify(afterClamp), JSON.stringify({ before: before10c, after: afterClamp }));
  await ev(async ([wsE]) => {
    const Tabs = await import('/js/tabs.js');
    Tabs.moveTab(wsE, Tabs.list(wsE).filter(t => !t.pinned)[0].id, 1);   // legal swap inside the group
    return true;
  }, [wsE]);
  const m10c = await ev(async ([wsE]) => {
    const Tabs = await import('/js/tabs.js');
    return Tabs.list(wsE).map(t => ({ url: t.url, pinned: !!t.pinned }));
  }, [wsE]);
  check('SW10c a legal move INSIDE the unpinned group still swaps (pin block untouched)',
    m10c[1].url.includes('markB') && m10c[2].url.includes('newtab') && m10c[0].pinned,
    JSON.stringify(m10c));

  const tsrc10 = fs.readFileSync(path.join(ROOT, 'app/js/tabs.js'), 'utf8');
  check('SW10d undoClose and the menu Reopen entries share the reopenClosed path',
    tsrc10.includes('function reopenClosed(wsId, item)') && tsrc10.includes('return reopenClosed(wsId, item);') &&
    tsrc10.includes('action: () => reopenClosed(wsId, c)'));
  check('SW10d every reorder path funnels through partitionPinned (finish + moveTab + reopen + duplicate)',
    (tsrc10.match(/partitionPinned\(l\);/g) || []).length === 4 && tsrc10.includes('function partitionPinned(l)'));
  check('SW10d moveTab clamps at the group boundary (both sides coerced - makeTab tabs carry no pinned field)',
    tsrc10.includes('if (!!t.pinned !== !!l[j].pinned) return;'));

  // ---- SW11. strip overflow: scroll preservation + active-into-view + wheel ----
  // (run 19) the strip rebuilds from scratch on every render (favicon/title/
  // loading events fire constantly) and replaceChildren() resets scrollLeft
  // to 0 - an overflowed strip kept snapping back to its far left while the
  // user was reading tabs further right. Activation paths (Ctrl+Tab, reopen,
  // close-shift) never scrolled the newly-active tab into view either, and
  // the hidden scrollbar left mouse users no way to reach the overflow.
  console.log('\n== SW11. strip overflow: scroll position survives renders ==');
  const wsF = await newWs();
  await switchTo(wsF); await sleep(400);
  // overflow the strip WITHOUT spawning a guest per tab: destroy the container
  // and re-mount from 30 model-only records via restoreWorkspace(lazy) - every
  // tab is suspended (no webview), the lazy wake attaches just the active one.
  // 30 tabs shrink to their 52px floor => ~600px of scroll range, so every
  // assertion below has real margin.
  await ev(async ([wsF, P]) => {
    const Tabs = await import('/js/tabs.js');
    Tabs.destroyWorkspace(wsF);
    const fake = [];
    for (let k = 0; k < 30; k++) {
      fake.push({ id: 'tw' + k, url: `http://127.0.0.1:${P}/markO${k}`, title: 'overflow tab ' + k, active: k === 0, pinned: false });
    }
    Tabs.restoreWorkspace(wsF, fake, { lazy: true });
    Tabs.switchWorkspace(wsF);          // lazy wake: attaches the ACTIVE tab only
    return true;
  }, [wsF, APP_PORT]);
  await sleep(600);
  const overflowInfo = await ev(() => {
    const s = document.getElementById('tabstrip');
    return { tabs: s.querySelectorAll('.tab').length, sw: s.scrollWidth, cw: s.clientWidth, overflowed: s.scrollWidth > s.clientWidth + 1 };
  });
  check('SW11a the strip really overflows (tabs shrunk to the 52px floor)',
    overflowInfo.overflowed && overflowInfo.tabs === 30, JSON.stringify(overflowInfo));

  // SW11b a plain re-render must not reset the scroll position
  const sc0 = await ev(() => {
    const s = document.getElementById('tabstrip');
    s.scrollLeft = s.scrollWidth;          // slam to the far right
    return s.scrollLeft;
  });
  await ev(async ([wsF]) => { const Tabs = await import('/js/tabs.js'); Tabs.render(wsF); return true; }, [wsF]);
  await sleep(120);
  const sc1 = await ev(() => document.getElementById('tabstrip').scrollLeft);
  check('SW11b the scroll position survives a plain re-render (no snap back to 0)',
    overflowInfo.overflowed && sc0 > 0 && Math.abs(sc1 - sc0) <= 2, JSON.stringify({ before: sc0, after: sc1 }));

  // SW11c activating an OFF-SCREEN tab scrolls it into view
  await ev(() => { document.getElementById('tabstrip').scrollLeft = 0; return true; });
  const lastId11 = (await tabIds(wsF)).slice(-1)[0];
  await ev(async ([wsF, id]) => { const Tabs = await import('/js/tabs.js'); Tabs.activateTab(wsF, id); return true; }, [wsF, lastId11]);
  await sleep(120);
  const vis = await ev(() => {
    const s = document.getElementById('tabstrip');
    const el = s.querySelector('.tab.active') || [...s.querySelectorAll('.tab')].pop();
    const r = el.getBoundingClientRect(), sr = s.getBoundingClientRect();
    return { left: r.left, right: r.right, sLeft: sr.left, sRight: sr.right, scrollLeft: s.scrollLeft };
  });
  check('SW11c activating the last (off-screen) tab scrolls it into view',
    vis.right <= vis.sRight + 3 && vis.left >= vis.sLeft - 3, JSON.stringify(vis));

  // SW11d a vertical wheel over the strip scrolls the tabs horizontally
  const wl0 = await ev(() => document.getElementById('tabstrip').scrollLeft);
  const wl1 = await ev(() => {
    const s = document.getElementById('tabstrip');
    s.dispatchEvent(new WheelEvent('wheel', { deltaY: -240, deltaX: 0, cancelable: true, bubbles: true }));
    return s.scrollLeft;
  });
  check('SW11d a wheel notch over the strip scrolls the tabs horizontally',
    wl1 < wl0 - 100, JSON.stringify({ before: wl0, after: wl1 }));

  const tsrc11 = fs.readFileSync(path.join(ROOT, 'app/js/tabs.js'), 'utf8');
  check('SW11e render() preserves the scroll position across the rebuild (tripwire)',
    tsrc11.includes('const prevScroll = strip.scrollLeft;') && tsrc11.includes('strip.scrollLeft = prevScroll;'));
  check('SW11e activation scrolls the newly-active tab into view (tripwire)',
    tsrc11.includes("if (r.right > sr.right) strip.scrollLeft += r.right - sr.right + 2;"));
  check('SW11e the strip wheel handler is registered at module init (tripwire)',
    tsrc11.includes("strip.addEventListener('wheel'") && tsrc11.includes('initStripScroll();'));

  // ---- SW12. tab create keeps the lazy wake intact ----
  // (run 20) createTab called a bare ensureWebviews(), which attaches EVERY
  // suspended tab of the workspace: the first Ctrl+T (or guest _blank open)
  // in a freshly restored workspace spawned all of its guests at once - the
  // exact burst the lazy wake exists to prevent. A create must attach only
  // the NEW tab; suspended siblings stay suspended until first opened.
  console.log('\n== SW12. createTab attaches only the new tab (lazy wake intact) ==');
  const wsG = await newWs();
  await switchTo(wsG); await sleep(400);
  // re-mount model-only: 13 tab records, every one suspended, then a lazy
  // wake attaches the ACTIVE tab only (same shape as SW11a).
  await ev(async ([wsG, P]) => {
    const Tabs = await import('/js/tabs.js');
    Tabs.destroyWorkspace(wsG);
    const fake = [];
    for (let k = 0; k < 13; k++) {
      fake.push({ id: 'tl' + k, url: `http://127.0.0.1:${P}/markL${k}`, title: 'lazy tab ' + k, active: k === 0, pinned: false });
    }
    Tabs.restoreWorkspace(wsG, fake, { lazy: true });
    Tabs.switchWorkspace(wsG);          // lazy wake: attaches the ACTIVE tab only
    return true;
  }, [wsG, APP_PORT]);
  await sleep(500);
  const wakeBase = await ev(async ([wsG]) => {
    const Tabs = await import('/js/tabs.js');
    const c = Tabs.containerFor(wsG);
    const l = Tabs.list(wsG);
    return { views: c.views.size, suspended: l.filter(t => t.suspended).length, total: l.length };
  }, [wsG]);
  check('SW12a the lazy wake really attached only the active tab (13 records, 1 guest)',
    wakeBase.views === 1 && wakeBase.suspended === 12 && wakeBase.total === 13, JSON.stringify(wakeBase));

  // SW12b the FIRST createTab in that workspace must attach exactly ONE new
  // guest (the new tab), not the twelve suspended siblings
  await ev(async ([wsG, P]) => {
    const Tabs = await import('/js/tabs.js');
    Tabs.createTab(wsG, { url: `http://127.0.0.1:${P}/markNew`, active: true });
    return true;
  }, [wsG, APP_PORT]);
  await sleep(300);
  const afterNew = await ev(async ([wsG]) => {
    const Tabs = await import('/js/tabs.js');
    const c = Tabs.containerFor(wsG);
    const l = Tabs.list(wsG);
    return { views: c.views.size, suspended: l.filter(t => t.suspended).length, total: l.length,
      newActive: l.find(t => t.url.includes('markNew'))?.active === true };
  }, [wsG]);
  check('SW12b createTab(active) attaches exactly one guest - suspended siblings stay suspended',
    afterNew.views === 2 && afterNew.suspended === 12 && afterNew.total === 14 && afterNew.newActive,
    JSON.stringify(afterNew));

  // SW12c a BACKGROUND open (active:false - the wizard inbox / _blank path)
  // also attaches only its own guest and starts loading it
  await ev(async ([wsG, P]) => {
    const Tabs = await import('/js/tabs.js');
    Tabs.createTab(wsG, { url: `http://127.0.0.1:${P}/markBg`, active: false });
    return true;
  }, [wsG, APP_PORT]);
  await sleep(300);
  const afterBg = await ev(async ([wsG]) => {
    const Tabs = await import('/js/tabs.js');
    const c = Tabs.containerFor(wsG);
    const l = Tabs.list(wsG);
    const bg = l.find(t => t.url.includes('markBg'));
    return { views: c.views.size, suspended: l.filter(t => t.suspended).length,
      bgAttached: !!c.views.get(bg?.id), bgSuspended: bg?.suspended, bgActive: !!bg?.active };
  }, [wsG]);
  check('SW12c a background open attaches its own guest, keeps the siblings suspended, steals no focus',
    afterBg.views === 3 && afterBg.suspended === 12 && afterBg.bgAttached && afterBg.bgSuspended === false && !afterBg.bgActive,
    JSON.stringify(afterBg));

  // SW12d suspended siblings still wake on demand after all that
  const wakeId12 = (await tabIds(wsG)).find(id => id.startsWith('tl') && id !== 'tl0');
  await ev(async ([wsG, id]) => { const Tabs = await import('/js/tabs.js'); Tabs.activateTab(wsG, id); return true; }, [wsG, wakeId12]);
  await sleep(200);
  const afterWake = await ev(async ([wsG, id]) => {
    const Tabs = await import('/js/tabs.js');
    const c = Tabs.containerFor(wsG);
    return { views: c.views.size, woken: !!c.views.get(id) && !Tabs.list(wsG).find(t => t.id === id).suspended };
  }, [wsG, wakeId12]);
  check('SW12d a suspended sibling still wakes on demand (activateTab rebuilds it)',
    afterWake.views === 4 && afterWake.woken, JSON.stringify(afterWake));

  const tsrc12 = fs.readFileSync(path.join(ROOT, 'app/js/tabs.js'), 'utf8');
  check('SW12e createTab no longer calls a bare ensureWebviews (tripwire)',
    !tsrc12.includes('ensureWebviews(wsId);'));
  check('SW12e createTab attaches its own guest only (tripwire)',
    tsrc12.includes('if (!c.views.has(t.id)) { c.views.set(t.id, buildWebview(wsId, t)); t.suspended = false; }'));

  console.log('\n== SW8. source tripwires ==');
  const src = fs.readFileSync(path.join(ROOT, 'app/js/tabs.js'), 'utf8');
  check('SW8a render() guards on the ACTIVE workspace (the strip is global)', src.includes('if (wsId !== S.getActiveWsId()) return;'));
  check('SW8b the 5-minute threshold is exported', src.includes('export const WS_SUSPEND_AFTER_MS = 5 * 60 * 1000'));
  check('SW8c switchWorkspace books the left-behind ws as idle', src.includes('idleSince.set(prev, Date.now());'));
  check('SW8d the 60s sweep interval is registered at module init', /initIdleSweep\(\);\s*$/m.test(src) && src.includes('setInterval(() => { sweepIdleWorkspaces(); }, 60 * 1000)'));
  check('SW8e dom-ready re-applies the tab zoom after lazy re-attach', /dom-ready[\s\S]{0,400}setZoomFactor\(tab\.zoom\)/.test(src));
  check('SW8f the persisted tab payload never carries suspension state', src.includes('id: t.id, url: t.url, title: t.title, favicon: t.favicon, active: t.active, pinned: !!t.pinned') && !src.includes('suspended: t.suspended'));
  check('SW8g the app stayed alive through the whole suite', (await Promise.race([exited, sleep(50).then(() => false)])) === false);

  console.log(`\n== wssync suite: ${pass} passed, ${fail} failed ==`);
  try { srv.close(); } catch { }
  try { elec.kill('SIGKILL'); } catch { }
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error('CRASH:', e); process.exit(2); });
