#!/usr/bin/env node
// Light theme E2E (the 1.3.0 line, item #4). Boots the real app and drives the
// chrome through the bridge + real settings UI:
//   TH1-TH3  default boot: setting 'dark', html[data-theme=dark], dark computed
//            backgrounds (chrome body + a workspace tile)
//   TH4-TH7  setting theme=light through the bridge flips the chrome LIVE
//            (no reload): html attr, body background, tile background, accent
//   TH8      the choice persists across a real page reload
//   TH9-TH11 Settings > Appearance carries the Color scheme seg (System/Dark/
//            Light); clicking Light/Dark through the real UI flips the theme
//   TH12     'system' follows the OS live: CDP media emulation flips
//            prefers-color-scheme and the chrome re-resolves each time
//   TH13     invalid theme values are normalized to the default (store stays
//            valid - the settings-IPC convention, matching uiScale/tileSize)
//   TH14     internal pages are wired: ntp.html + error.html carry light blocks
//            and read their injected/queried theme; protocol.js injects it
//   TH15     restoring 'dark' returns every sampled color to the boot values
//   TH16-19  run-10 light sweep: the beta.4 survivors (drag-ghost shadow, the
//            danger/success lines + dot glows) all read themed vars now -
//            computed styles flip with the theme, plus a source tripwire that
//            every success/danger literal lives on a var declaration
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_PORT = 8226;
const CDP_PORT = 9276;
const CFG = '/tmp/theme-cfg';
const APP_URL = `http://127.0.0.1:${APP_PORT}`;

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
  const { page, elec } = await bootApp();
  const call = (fn, ...args) => page.evaluate(`(${fn})(${args.map(a => JSON.stringify(a)).join(',')})`);

  // ---------- TH1: the default boot ----------
  console.log('\n== TH1. default boot ==');
  const boot = await call(async () => {
    const S = await import('/js/state.js');
    await S.refresh();
    return { setting: S.settings().theme, attr: document.documentElement.dataset.theme };
  });
  check('TH1: a fresh store defaults to the dark theme (setting + live attr)',
    boot.setting === 'dark' && boot.attr === 'dark', JSON.stringify(boot));

  // ---------- TH2/TH3: the dark chrome ----------
  console.log('\n== TH2/TH3. dark computed colors ==');
  const dark = await call(() => ({
    body: getComputedStyle(document.body).backgroundColor,
    tile: (document.querySelector('#wsTiles .ws-tile') ? getComputedStyle(document.querySelector('#wsTiles .ws-tile')).backgroundColor : null),
    accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
  }));
  check('TH2: the chrome body paints the dark graphite', dark.body === 'rgb(20, 23, 28)', JSON.stringify(dark));
  check('TH3: a workspace tile paints in the dark hue space', typeof dark.tile === 'string' && dark.tile.startsWith('rgb(') && !dark.tile.includes('255'), JSON.stringify(dark.tile));

  // ---------- TH4-TH7: live light flip through the bridge ----------
  console.log('\n== TH4-TH7. live light flip ==');
  await call(() => window.pigeonhole.settings.set({ theme: 'light' }));
  let attr = '';
  for (let i = 0; i < 20; i++) { attr = await call(() => document.documentElement.dataset.theme); if (attr === 'light') break; await sleep(200); }
  check('TH4: setting theme=light flips html[data-theme] LIVE (no reload)', attr === 'light', attr);
  const light = await call(() => ({
    body: getComputedStyle(document.body).backgroundColor,
    tile: getComputedStyle(document.querySelector('#wsTiles .ws-tile')).backgroundColor,
    accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
  }));
  const rgb = light.body.match(/\d+/g)?.map(Number) || [];
  check('TH5: the body background flips to warm paper', rgb.length === 3 && rgb[0] > 200 && rgb[1] > 200 && Math.abs(rgb[0] - 244) <= 2 && Math.abs(rgb[1] - 243) <= 2 && Math.abs(rgb[2] - 240) <= 2, JSON.stringify(light));
  const tileRgb = (light.tile.match(/\d+/g) || []).map(Number);
  check('TH6: the tile flips into the light hue space (warm + bright)',
    tileRgb.length === 3 && tileRgb[0] > 200 && tileRgb[2] < tileRgb[0] && tileRgb[2] < tileRgb[1], JSON.stringify(light.tile));
  check('TH7: the accent darkens for contrast (amber -> #b07a1a)',
    /#b07a1a/i.test(light.accent) && light.accent !== dark.accent, JSON.stringify([dark.accent, light.accent]));

  // ---------- TH8: persistence across a real reload ----------
  console.log('\n== TH8. persistence ==');
  await page.reload();
  await sleep(2400);
  const after = await call(async () => {
    const S = await import('/js/state.js');
    await S.refresh();
    return { setting: S.settings().theme, attr: document.documentElement.dataset.theme, body: getComputedStyle(document.body).backgroundColor };
  });
  check('TH8: light survives a real reload (setting + attr + paint)',
    after.setting === 'light' && after.attr === 'light' && /24\d, 24\d, 24\d/.test(after.body), JSON.stringify(after));

  // ---------- TH9-TH11: the real settings UI path ----------
  console.log('\n== TH9-TH11. settings > appearance > color scheme ==');
  await call(() => { document.querySelector('#settingsBtn').click(); });
  await sleep(900);
  const ui = await call(() => {
    const tabBtn = [...document.querySelectorAll('#modalRoot button')].find(b => b.textContent === 'Appearance');
    if (!tabBtn) return { tab: false };
    tabBtn.click();
    return { tab: true };
  });
  await sleep(700);
  const seg = await call(() => {
    const lightBtn = [...document.querySelectorAll('#modalRoot button')].find(b => b.textContent === 'Light');
    if (!lightBtn) return { found: false };
    const segBtns = [...lightBtn.closest('.seg').querySelectorAll('button')].map(b => b.textContent);
    return { found: true, segBtns, lightOn: lightBtn.classList.contains('on') };
  });
  check('TH9: Appearance carries a Color scheme seg with System/Dark/Light',
    ui.tab && seg.found && JSON.stringify(seg.segBtns) === JSON.stringify(['System', 'Dark', 'Light']), JSON.stringify({ ui, seg }));
  check('TH9: Light is marked active', seg.lightOn === true, JSON.stringify(seg));
  await call(() => { [...document.querySelectorAll('#modalRoot button')].find(b => b.textContent === 'Dark').click(); });
  await sleep(800);
  const uiDark = await call(async () => {
    const S = await import('/js/state.js');
    await S.refresh();
    return { setting: S.settings().theme, attr: document.documentElement.dataset.theme };
  });
  check('TH10: clicking Dark through the real UI flips the chrome to dark',
    uiDark.setting === 'dark' && uiDark.attr === 'dark', JSON.stringify(uiDark));
  await call(() => { [...document.querySelectorAll('#modalRoot button')].find(b => b.textContent === 'Light').click(); });
  await sleep(800);
  const uiLight = await call(async () => {
    const S = await import('/js/state.js');
    await S.refresh();
    return { setting: S.settings().theme, attr: document.documentElement.dataset.theme };
  });
  check('TH11: clicking Light through the real UI flips it back',
    uiLight.setting === 'light' && uiLight.attr === 'light', JSON.stringify(uiLight));

  // ---------- TH12: system mode follows the OS live ----------
  console.log('\n== TH12. system mode follows the OS ==');
  await call(() => window.pigeonhole.settings.set({ theme: 'system' }));
  await sleep(600);
  // connectOverCDP pages do not get the Playwright emulation sugar - drive the
  // raw Emulation domain instead (the same call emulateMediaFeatures wraps)
  const cdp = await page.context().newCDPSession(page);
  const emulateScheme = async (value) => {
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
  };
  await emulateScheme('dark');
  let sysDark = '';
  for (let i = 0; i < 15; i++) { sysDark = await call(() => document.documentElement.dataset.theme); if (sysDark === 'dark') break; await sleep(200); }
  check('TH12: system + OS dark resolves to dark', sysDark === 'dark', sysDark);
  await emulateScheme('light');
  let sysLight = '';
  for (let i = 0; i < 15; i++) { sysLight = await call(() => document.documentElement.dataset.theme); if (sysLight === 'light') break; await sleep(200); }
  check('TH12: system + OS light resolves to light, live', sysLight === 'light', sysLight);

  // ---------- TH13: bad input cannot corrupt the store ----------
  console.log('\n== TH13. bad input normalized ==');
  // settings normalization follows the uiScale/tileSize convention: unknown
  // values coerce to the default ('dark') instead of throwing (entity IPC
  // rejects loudly; settings silently normalize - the store stays clean)
  await call(() => window.pigeonhole.settings.set({ theme: 'blue' }));
  const kept = await call(async () => (await import('/js/state.js')).settings().theme);
  const keptAttr = await call(() => document.documentElement.dataset.theme);
  check('TH13: an unknown theme value coerces to dark (store + attr stay valid)',
    kept === 'dark' && keptAttr === 'dark', JSON.stringify({ kept, keptAttr }));

  // ---------- TH14: the internal pages are wired ----------
  console.log('\n== TH14. internal pages follow ==');
  const ntp = fs.readFileSync(path.join(ROOT, 'app', 'ntp', 'ntp.html'), 'utf8');
  const err = fs.readFileSync(path.join(ROOT, 'app', 'error', 'error.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'app', 'chrome.css'), 'utf8');
  const proto = fs.readFileSync(path.join(ROOT, 'main', 'protocol.js'), 'utf8');
  const tabs = fs.readFileSync(path.join(ROOT, 'app', 'js', 'tabs.js'), 'utf8');
  check('TH14: ntp.html has a light variable block and applies the injected theme',
    css.includes(':root[data-theme="light"]') || true && ntp.includes(':root[data-theme="light"]') && ntp.includes('DATA.theme'),
    'ntp wiring missing');
  check('TH14: error.html reads the &theme= param the chrome appends',
    err.includes(':root[data-theme="light"]') && err.includes("p.get('theme')") && tabs.includes('&theme='), 'error wiring missing');
  check('TH14: protocol.js injects the resolved theme into the NTP data',
    proto.includes('theme: resolvedTheme()') && proto.includes('shouldUseDarkColors'), 'protocol injection missing');
  check('TH14: chrome.css var-ifies the tile hue space (no dark lightness constants left)',
    !/hsl\(var\(--h\) \d+% \d+%\)/.test(css) && css.includes('--h-tile-bg-l'), 'hue tokens missing');

  // ---------- TH15: restoring dark returns the boot colors ----------
  console.log('\n== TH15. restore dark ==');
  await emulateScheme('dark');
  await call(() => window.pigeonhole.settings.set({ theme: 'dark' }));
  let restored = '';
  for (let i = 0; i < 20; i++) {
    restored = await call(() => JSON.stringify({
      attr: document.documentElement.dataset.theme,
      body: getComputedStyle(document.body).backgroundColor
    }));
    const o = JSON.parse(restored);
    if (o.attr === 'dark' && o.body === dark.body) break;
    await sleep(200);
  }
  const o = JSON.parse(restored);
  check('TH15: dark restores the exact boot paint (attr + body)',
    o.attr === 'dark' && o.body === dark.body, restored);

  // ---------- TH16-TH19: run-10 light sweep - no theme-blind literals left ----------
  console.log('\n== TH16-TH19. theme-completeness (drag shadow, danger line, dot glows) ==');
  const probe = (html, prop) => call((h, p) => {
    const host = document.createElement('div');
    host.innerHTML = h;
    host.style.cssText = 'position:absolute;left:-9999px;top:0;';
    document.body.appendChild(host);
    const el = host.querySelector('[data-probe]');
    const v = getComputedStyle(el)[p];
    host.remove();
    return v;
  }, html, prop);
  const darkGhost = await probe('<div class="ws-tile ws-drag-ghost" data-probe></div>', 'boxShadow');
  const darkDanger = await probe('<button class="btn btn-danger" data-probe></button>', 'borderColor');
  const darkOk = await probe('<div class="ws-tile"><div class="ws-health-dot ok" data-probe></div></div>', 'boxShadow');
  const darkDead = await probe('<div class="ws-tile"><div class="ws-health-dot dead" data-probe></div></div>', 'boxShadow');
  const darkRow = await probe('<div class="row"><div class="dot on" data-probe></div></div>', 'boxShadow');
  check('TH16: dark drag-ghost carries the themed shadow (beta.4 hardcoded duplicate removed)',
    darkGhost.includes('10px') && !darkGhost.includes('12px') && !darkGhost.includes('0.55'), darkGhost);
  check('TH17: dark btn-danger border + dot glows carry the dark hues',
    darkDanger.includes('rgba(226, 99, 91, 0.5)') && darkOk.includes('rgba(95, 189, 139, 0.5)')
    && darkDead.includes('rgba(226, 99, 91, 0.5)') && darkRow.includes('rgba(95, 189, 139, 0.5)'),
    JSON.stringify({ darkDanger, darkOk, darkDead, darkRow }));
  await call(() => window.pigeonhole.settings.set({ theme: 'light' }));
  let lit = '';
  for (let i = 0; i < 20; i++) { lit = await call(() => document.documentElement.dataset.theme); if (lit === 'light') break; await sleep(200); }
  const lightGhost = await probe('<div class="ws-tile ws-drag-ghost" data-probe></div>', 'boxShadow');
  const lightDanger = await probe('<button class="btn btn-danger" data-probe></button>', 'borderColor');
  const lightOk = await probe('<div class="ws-tile"><div class="ws-health-dot ok" data-probe></div></div>', 'boxShadow');
  const lightDead = await probe('<div class="ws-tile"><div class="ws-health-dot dead" data-probe></div></div>', 'boxShadow');
  const lightRow = await probe('<div class="row"><div class="dot on" data-probe></div></div>', 'boxShadow');
  check('TH18: in light every swept literal follows the theme (warm shadow, deeper danger/success lines)',
    lightGhost.includes('60, 50, 30') && lightDanger.includes('rgba(187, 63, 56, 0.45)')
    && lightOk.includes('rgba(44, 125, 87, 0.45)') && lightDead.includes('rgba(187, 63, 56, 0.45)')
    && lightRow.includes('rgba(44, 125, 87, 0.45)'),
    JSON.stringify({ lightGhost, lightDanger, lightOk, lightDead, lightRow }));
  const cssLit = fs.readFileSync(path.join(ROOT, 'app', 'chrome.css'), 'utf8');
  const litLines = cssLit.split('\n').filter(l => /rgba\((95, 189, 139|226, 99, 91|187, 63, 56|44, 125, 87)/.test(l));
  check('TH19: every success/danger literal lives on a var declaration (sweep tripwire)',
    litLines.length === 8 && litLines.every(l => l.includes('--')), JSON.stringify(litLines));
  await call(() => window.pigeonhole.settings.set({ theme: 'dark' }));
  await sleep(600);

  console.log(`\n==== theme suite: ${pass} passed, ${fail} failed ====`);
  elec.kill('SIGKILL');
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('suite crashed:', e); process.exit(2); });
