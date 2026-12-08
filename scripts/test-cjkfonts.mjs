#!/usr/bin/env node
// CJK font kit E2E (v1.4.0). Boots the REAL app twice - once under a
// fontconfig that only knows one Latin font (a faithful stand-in for the
// stripped-down Windows images with no CJK fonts at all), once under the
// normal system - and proves the kit end to end in both.
//
//   K1  the blind harness is really blind (the pre-injection tofu probe
//       draws two different CJK strings with identical ink)
//   K2  guest page, named stacks: "Microsoft YaHei" / "MS Gothic" /
//       "Malgun Gothic" render real glyphs on the blind system
//   K3  guest page, kit by name: "Noto Sans SC" loads and renders
//   K4  Hangul renders through the hangul slice of the kit
//   K5  a strict-CSP page (default-src 'self', font-src 'self') still gets
//       the kit - phfont:// is registered with bypassCSP
//   K6  the new tab page (its own pigeonhole:// document) loads the kit
//   K7  the chrome itself: kit FontFaces registered at boot and the
//       --font stack renders CJK
//   K8  the healthy system is untouched: its own CJK renders, and the
//       system-name aliases are NOT injected (no shadowing of real fonts)
//   K9  wiring tripwires: every stack in the chrome/ntp/error/reader view
//       carries the kit; the phfont route and payload IPC exist; the font
//       files and their OFL ride in app/fonts
//
// Known limit (by design, see docs/troubleshooting.md): a page whose font
// stack is generic-only (sans-serif with no CJK family named) still tofu on
// a blind system - Chromium resolves generics against the OS font set and
// @font-face cannot claim generic names (verified in the v1.4.0 spikes).
// The suite measures it and reports, it does not gate on it.
import http from 'http';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_PORT = 8187;
const SITE_PORT = 8188;
const CDP_PORT = 9231;
const CFG = '/tmp/cjk-cfg';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? '  [' + String(detail).slice(0, 300) + ']' : ''}`); }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ---- the two test pages (plain + strict-CSP twin) --------------------------
function pageHtml(csp) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    (csp ? `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'unsafe-inline'; font-src 'self'; script-src 'unsafe-inline'; img-src data:">` : '') +
    `<style>
  div{position:absolute;white-space:nowrap;font-size:32px}
  .zh{font-family:"Microsoft YaHei","PingFang SC",sans-serif}
  .ja{font-family:"MS Gothic","Yu Gothic",sans-serif}
  .ko{font-family:"Malgun Gothic",sans-serif}
  .kit{font-family:"Noto Sans SC","Noto Sans KR",sans-serif}
  .gen{font-family:sans-serif}
</style></head><body>
<div class="zh" id="zh">中文测试</div>
<div class="ja" id="ja">日本語テスト</div>
<div class="ko" id="ko">한국어 시험</div>
<div class="kit" id="kit">中文测试</div>
<div class="gen" id="gen">中文测试</div>
<script>
  // env probe, at parse time (before the app's dom-ready injection): draws
  // two different CJK strings with a generic stack; identical ink means the
  // environment itself cannot render CJK
  (function(){
    var c=document.createElement('canvas');c.width=180;c.height=50;
    var x=c.getContext('2d',{willReadFrequently:true});
    x.font='32px sans-serif';x.textBaseline='top';x.fillStyle='#000';
    function ink(s){x.clearRect(0,0,180,50);x.fillText(s,2,2);
      var d=x.getImageData(0,0,180,50).data,n=0;
      for(var i=3;i<d.length;i+=4)n+=d[i];return n;}
    window.__phBlindEnv = (ink('\\u4e2d\\u6587') === ink('\\u65e5\\u672c'));
  })();
</script>
</body></html>`;
}

// in-guest measurement: force the kit + aliases to load, then tofu-probe
// each named stack (two different strings of the right script per id)
const MEASURE_JS = `(async function(){
  const strs = {
    zh: ['\\u4e2d\\u6587\\u6d4b\\u8bd5', '\\u6587\\u7ae0\\u9605\\u8bfb'],
    ja: ['\\u65e5\\u672c\\u8a9e\\u30c6\\u30b9\\u30c8', '\\u753b\\u9762\\u8868\\u793a\\u78ba\\u8a8d'],
    ko: ['\\ud55c\\uad6d\\uc5b4 \\uc2dc\\ud5d8', '\\ud654\\uba74 \\ud45c\\uc2dc \\ud655\\uc778'],
    kit: ['\\u4e2d\\u6587\\u6d4b\\u8bd5', '\\u6587\\u7ae0\\u9605\\u8bfb'],
    gen: ['\\u4e2d\\u6587\\u6d4b\\u8bd5', '\\u6587\\u7ae0\\u9605\\u8bfb']
  };
  const famOf = id => getComputedStyle(document.getElementById(id)).fontFamily;
  function ink(fam, s) {
    const c = document.createElement('canvas'); c.width = 260; c.height = 60;
    const x = c.getContext('2d', { willReadFrequently: true });
    x.font = '32px ' + fam; x.textBaseline = 'top'; x.fillStyle = '#000';
    x.fillText(s, 2, 2);
    const d = x.getImageData(0, 0, 260, 60).data;
    let n = 0; for (let i = 3; i < d.length; i += 4) n += d[i];
    return n;
  }
  function diff(id) {
    const fam = famOf(id), [a, b] = strs[id];
    return Math.abs(ink(fam, a) - ink(fam, b));
  }
  // force every face to load (aliases included) so canvas never races
  const loads = {};
  for (const fam of ['"Noto Sans SC"', '"Noto Sans KR"', '"Microsoft YaHei"', '"Malgun Gothic"', '"MS Gothic"']) {
    try { const ff = await document.fonts.load('32px ' + fam, '\\u4e2d\\ud55c\\u3042'); loads[fam] = ff.map(f => f.status).join(','); }
    catch (e) { loads[fam] = 'ERR'; }
  }
  await document.fonts.ready;
  return { blindEnv: window.__phBlindEnv, loads, diffs: { zh: diff('zh'), ja: diff('ja'), ko: diff('ko'), kit: diff('kit'), gen: diff('gen') } };
})()`;

async function bootApp(cfg, extraEnv, cdpPort) {
  // Chromium children of the previous leg can still be flushing into the
  // old cfg dir for a moment after the app exits - ENOTEMPTY races; retry.
  fs.rmSync(cfg, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  const env = {
    ...process.env,
    PH_E2E: '1', PH_POOL_OFF: '1', PH_APP_URL: `http://127.0.0.1:${APP_PORT}/index.html`,
    XDG_CONFIG_HOME: cfg, DISPLAY: process.env.DISPLAY || ':96', ELECTRON_ENABLE_LOGGING: '1',
    ...extraEnv
  };
  const elec = spawn(path.join(ROOT, 'node_modules/electron/dist/electron'),
    [ROOT, '--serve-dev', `--remote-debugging-port=${cdpPort}`, '--no-sandbox', '--enable-unsafe-swiftshader'],
    { env, stdio: ['ignore', 'ignore', 'ignore'] });
  const t0 = Date.now();
  let browser = null;
  while (!browser) {
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`); }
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

const findGuest = (browser, pred) => {
  for (const ctx of browser.contexts()) for (const p of ctx.pages()) if (pred(p.url())) return p;
  return null;
};

async function main() {
  // ---------- static tripwires (K9) ----------
  console.log('== K9. wiring tripwires ==');
  const rd = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
  const chromeCss = rd('app/chrome.css');
  check('K9: chrome --font stack ends with the kit', /--font:.*sans-serif, "Noto Sans SC", "Noto Sans KR"/.test(chromeCss));
  check('K9: chrome mono stacks carry the kit', (chromeCss.match(/monospace, "Noto Sans SC", "Noto Sans KR"/g) || []).length >= 4);
  for (const f of ['app/ntp/ntp.html', 'app/error/error.html']) {
    const s = rd(f);
    check(`K9: ${f} has the kit faces + stack`,
      /phfont:\/\/fonts\/NotoSansSC-VF\.woff2/.test(s) && /phfont:\/\/fonts\/NotoSansKR-Hangul\.woff2/.test(s) && /sans-serif, "Noto Sans SC", "Noto Sans KR"/.test(s));
  }
  check('K9: reader view stacks carry the kit', (rd('app/js/pagefx.js').match(/"Noto Sans SC","Noto Sans KR"/g) || []).length >= 4);
  check('K9: phfont scheme registered with bypassCSP', /scheme: 'phfont'/.test(rd('main/main.js')) && /bypassCSP: true/.test(rd('main/main.js')));
  check('K9: phfont route wired into both session paths', rd('main/protocol.js').includes("protocol.handle('phfont'") && rd('main/protocol.js').includes("ses.protocol.handle('phfont'"));
  check('K9: fonts payload IPC + preload bridge exist', rd('main/ipc.js').includes("'ph:fonts-kit'") && rd('preload.js').includes('ph:fonts-kit'));
  check('K9: chrome boot loads the kit FontFaces', rd('app/js/fonts.js').includes('FontFace') && rd('app/js/main.js').includes('initFonts'));
  const ofl = rd('app/fonts/OFL.txt');
  check('K9: OFL license rides with the fonts', ofl.includes('SIL Open Font License'));
  for (const f of ['app/fonts/NotoSansSC-VF.woff2', 'app/fonts/NotoSansKR-Hangul.woff2']) {
    const sz = fs.statSync(path.join(ROOT, f)).size;
    check(`K9: ${path.basename(f)} present and sane (${Math.round(sz / 1024)} KB)`, sz > 500 * 1024 && sz < 25 * 1024 * 1024);
  }

  // ---------- the blind fontconfig ----------
  const minDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-cjk-blind-'));
  const fcCache = path.join(minDir, 'fc-cache');
  fs.mkdirSync(fcCache, { recursive: true });
  const latin = ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf']
    .find(p => fs.existsSync(p));
  if (latin) fs.copyFileSync(latin, path.join(minDir, path.basename(latin)));
  else check('K1: a Latin-only font exists for the harness', false, 'no DejaVu/Liberation on this machine');
  fs.writeFileSync(path.join(minDir, 'fonts.conf'),
    `<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "fonts.dtd">\n<fontconfig>\n  <dir>${minDir}</dir>\n  <cachedir>${fcCache}</cachedir>\n</fontconfig>\n`);
  const BLIND_ENV = { FONTCONFIG_FILE: path.join(minDir, 'fonts.conf') };

  // ---------- serve app/ + test pages ----------
  const staticSrv = (dir) => http.createServer((req, res) => {
    try {
      let rel = decodeURIComponent((req.url || '/').split('?')[0]);
      if (rel === '/') rel = '/index.html';
      const file = path.join(dir, path.normalize(rel));
      if (!file.startsWith(dir)) { res.statusCode = 403; return res.end(); }
      res.setHeader('content-type', MIME[path.extname(file)] || 'application/octet-stream');
      res.end(fs.readFileSync(file));
    } catch { res.statusCode = 404; res.end('nf'); }
  });
  const appSrv = staticSrv(path.join(ROOT, 'app'));
  const siteSrv = staticSrv(path.join(ROOT, 'dev'));
  await new Promise(r => appSrv.listen(APP_PORT, '127.0.0.1', () => r()));
  await new Promise(r => siteSrv.listen(SITE_PORT, '127.0.0.1', () => r()));
  const plain = path.join(ROOT, 'dev', 'cjk-e2e.html');
  const strict = path.join(ROOT, 'dev', 'cjk-e2e-csp.html');
  const hadPlain = fs.existsSync(plain), hadStrict = fs.existsSync(strict);
  fs.writeFileSync(plain, pageHtml(false));
  fs.writeFileSync(strict, pageHtml(true));

  const loadGuest = async (page, url) => {
    await page.evaluate(u => {
      const wv = document.querySelector('.ws-view.active webview');
      if (wv) wv.loadURL(u);
    }, url);
  };

  // ==========================================================================
  console.log('\n== BLIND LEG: no CJK fonts anywhere on the "OS" ==');
  const blind = await bootApp(CFG, BLIND_ENV, CDP_PORT);
  const { browser: b1, page: chrome1, elec: e1 } = blind;
  const wsId = await chrome1.evaluate(() => window.pigeonhole.state().then(s => s.workspaces[0].id));

  await loadGuest(chrome1, `http://127.0.0.1:${SITE_PORT}/cjk-e2e.html`);
  let guest = null, r = null;
  for (let i = 0; i < 30 && !r; i++) {
    await sleep(400);
    guest = findGuest(b1, u => u.startsWith(`http://127.0.0.1:${SITE_PORT}/cjk-e2e.html`));
    if (guest) { try { r = await guest.evaluate(MEASURE_JS); } catch { } }
  }
  check('K1: harness is really blind (identical tofu ink for different CJK)', r ? r.blindEnv === true : false, r ? JSON.stringify(r.blindEnv) : 'guest never came up');
  if (r) {
    console.log('        (loads: ' + JSON.stringify(r.loads) + ')');
    check('K2: zh named stack ("Microsoft YaHei") renders real glyphs', r.diffs.zh > 100, 'diff=' + r.diffs.zh);
    check('K2: ja named stack ("MS Gothic") renders real glyphs', r.diffs.ja > 100, 'diff=' + r.diffs.ja);
    check('K4: ko named stack ("Malgun Gothic") renders hangul', r.diffs.ko > 100, 'diff=' + r.diffs.ko);
    check('K3: kit by name ("Noto Sans SC") renders', r.diffs.kit > 100, 'diff=' + r.diffs.kit);
    check('K3: the kit face loads in the guest', r.loads['"Noto Sans SC"'] === 'loaded', String(r.loads['"Noto Sans SC"']));
    check('K2: the "Malgun Gothic" alias loads (hangul slice)', /^loaded(,loaded)*$/.test(r.loads['"Malgun Gothic"']), String(r.loads['"Malgun Gothic"']));
    console.log(`        (generic-only stack, known limit - not gated: diff=${r.diffs.gen})`);
  }

  // K5: the strict-CSP twin
  await loadGuest(chrome1, `http://127.0.0.1:${SITE_PORT}/cjk-e2e-csp.html`);
  let rc = null;
  for (let i = 0; i < 30 && !rc; i++) {
    await sleep(400);
    const g2 = findGuest(b1, u => u.startsWith(`http://127.0.0.1:${SITE_PORT}/cjk-e2e-csp.html`));
    if (g2) { try { rc = await g2.evaluate(MEASURE_JS); } catch { } }
  }
  check('K5: strict-CSP page still gets the kit (bypassCSP)',
    !!rc && rc.diffs.zh > 100 && rc.diffs.ko > 100 && rc.loads['"Noto Sans SC"'] === 'loaded', rc ? JSON.stringify(rc.diffs) : 'guest never came up');

  // K6: the new tab page (a pigeonhole:// document inside the webview)
  await loadGuest(chrome1, `pigeonhole://newtab?ws=${wsId}`);
  let rn = null;
  for (let i = 0; i < 30 && !rn; i++) {
    await sleep(400);
    const g3 = findGuest(b1, u => u.startsWith('pigeonhole://newtab'));
    if (g3) {
      try {
        rn = await g3.evaluate(`(async function(){
          const fam = getComputedStyle(document.body).fontFamily;
          function ink(s){const c=document.createElement('canvas');c.width=180;c.height=50;
            const x=c.getContext('2d',{willReadFrequently:true});x.font='32px '+fam;x.textBaseline='top';x.fillStyle='#000';x.fillText(s,2,2);
            const d=x.getImageData(0,0,180,50).data;let n=0;for(let i=3;i<d.length;i+=4)n+=d[i];return n;}
          let status='none';
          try{const ff=await document.fonts.load('32px "Noto Sans SC"','\\u4e2d');status=ff.map(f=>f.status).join(',');}catch(e){status='ERR';}
          await document.fonts.ready;
          return { status, stackHasKit: fam.indexOf('Noto Sans SC') >= 0, diff: Math.abs(ink('\\u4e2d\\u6587')-ink('\\u65e5\\u672c')) };
        })()`);
      } catch { }
    }
  }
  check('K6: new tab page loads the kit via phfont', rn ? rn.status === 'loaded' : false, rn ? JSON.stringify(rn) : 'ntp never came up');
  check('K6: new tab page stack renders CJK', rn ? rn.diff > 100 && rn.stackHasKit : false, rn ? 'diff=' + rn.diff : 'ntp never came up');

  // K7: the chrome itself
  const rk = await chrome1.evaluate(`(async function(){
    const loaded = {};
    for (const fam of ['"Noto Sans SC"','"Noto Sans KR"']) {
      try{const ff=await document.fonts.load('32px '+fam,'\\u4e2d\\ud55c\\u3042');loaded[fam]=ff.map(f=>f.status).join(',');}catch(e){loaded[fam]='ERR';}
    }
    const fam = getComputedStyle(document.body).fontFamily;
    function ink(s){const c=document.createElement('canvas');c.width=180;c.height=50;
      const x=c.getContext('2d',{willReadFrequently:true});x.font='32px '+fam;x.textBaseline='top';x.fillStyle='#000';x.fillText(s,2,2);
      const d=x.getImageData(0,0,180,50).data;let n=0;for(let i=3;i<d.length;i+=4)n+=d[i];return n;}
    await document.fonts.ready;
    return { loaded, stackHasKit: fam.indexOf('Noto Sans SC') >= 0, diff: Math.abs(ink('\\u4e2d\\u6587')-ink('\\u65e5\\u672c')) };
  })()`);
  check('K7: chrome kit FontFaces registered at boot (SC)', rk.loaded['"Noto Sans SC"'] === 'loaded', JSON.stringify(rk.loaded));
  check('K7: chrome kit FontFaces registered at boot (KR)', rk.loaded['"Noto Sans KR"'] === 'loaded', JSON.stringify(rk.loaded));
  check('K7: chrome --font stack renders CJK on a blind OS', rk.stackHasKit && rk.diff > 100, `diff=${rk.diff}`);

  // SIGKILL + wait for the main process to actually exit: SIGTERM lets
  // Chromium children linger for seconds and they keep writing into the
  // cfg partition dirs, which ENOTEMPTY-crashes the next leg's cleanup.
  e1.kill('SIGKILL');
  await new Promise(r => { e1.once('exit', r); setTimeout(r, 8000); });
  try { await b1.close(); } catch { }

  // ==========================================================================
  console.log('\n== HEALTHY LEG: the system has its own CJK fonts ==');
  const healthy = await bootApp(CFG, {}, CDP_PORT);
  const { browser: b2, page: chrome2, elec: e2 } = healthy;
  await loadGuest(chrome2, `http://127.0.0.1:${SITE_PORT}/cjk-e2e.html`);
  let g = null, rh = null;
  for (let i = 0; i < 30 && !rh; i++) {
    await sleep(400);
    g = findGuest(b2, u => u.startsWith(`http://127.0.0.1:${SITE_PORT}/cjk-e2e.html`));
    if (g) { try { rh = await g.evaluate(MEASURE_JS); } catch { } }
  }
  check('K8: healthy system renders CJK on its own', rh ? rh.blindEnv === false : false, rh ? JSON.stringify(rh.blindEnv) : 'guest never came up');
  if (rh) {
    check('K8: system keeps rendering (nothing was shadowed)', rh.diffs.zh > 100 && rh.diffs.ja > 100 && rh.diffs.ko > 100, JSON.stringify(rh.diffs));
    check('K8: "Microsoft YaHei" alias NOT injected on a healthy system', rh.loads['"Microsoft YaHei"'] === 'none' || rh.loads['"Microsoft YaHei"'] === '', JSON.stringify(rh.loads['"Microsoft YaHei"']));
    check('K8: the kit families are still registered as fallbacks', rh.loads['"Noto Sans SC"'] === 'loaded', String(rh.loads['"Noto Sans SC"']));
  }
  e2.kill('SIGKILL');
  await new Promise(r => { e2.once('exit', r); setTimeout(r, 8000); });
  try { await b2.close(); } catch { }

  if (!hadPlain) try { fs.rmSync(plain); } catch { }
  if (!hadStrict) try { fs.rmSync(strict); } catch { }
  appSrv.close(); siteSrv.close();
  console.log(`\n==== ${pass} passed, ${fail} failed ====`);
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('[cjk-test] CRASHED', e); process.exit(1); });
