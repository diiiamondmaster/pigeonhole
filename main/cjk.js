// Pigeonhole - the CJK font kit (v1.4.0).
// Chinese, Japanese and Korean text must render even when the host OS has NO
// CJK fonts at all: stripped-down Windows images, LTSC/Server SKUs that ship
// without the East Asian font packs, clean VMs, old English Windows without
// the language supplement. On those systems every han character, kana and
// hangul syllable renders as tofu boxes in every Chromium browser.
//
// Pigeonhole carries its own fonts and paints them in as the LAST resort:
//   - Noto Sans SC (variable weight, 30k glyphs: han + kana + CJK
//     punctuation, SIL OFL - see app/fonts/OFL.txt)
//   - a hangul-only slice of Noto Sans KR (jamo + syllables)
// served from the internal phfont:// scheme (registered with bypassCSP, so
// even strict-CSP pages can load them) and injected into every guest page,
// with the kit families appended to the end of every app font stack. Fonts
// are chosen per codepoint and only claimed for CJK ranges (unicode-range),
// so:
//   - a system that HAS CJK fonts never changes by a pixel: its own fonts
//     always answer first, the kit is only reached when nothing before it
//     has the glyph;
//   - a CJK-blind system falls through to the kit instead of tofu.
//
// One extra move for pages that NAME a system CJK font ("Microsoft YaHei",
// "MS Gothic", "Malgun Gothic", ...): on a blind system those names resolve
// to nothing, so the kit also registers those names as aliases pointing at
// the bundled fonts - but ONLY after a tofu probe proves the system really
// cannot render CJK, so healthy systems keep their real YaHei/Gothic/
// Malgun (shadowing those on a healthy machine would change how every CJK
// site looks, which is exactly what we never do).
//
// Why a canvas probe and not document.fonts.check(): in this Chromium build
// check() returns true for any family - even "NoSuchFontAtAll" - because it
// consults the fallback chain, so it cannot detect anything. The probe
// instead draws two different CJK strings with a generic stack: tofu boxes
// are the identical .notdef glyph for every character, so identical ink
// means blind; different ink means the system renders CJK on its own.
const fs = require('fs');
const path = require('path');
const { app, webContents: WC } = require('electron');

const FONT_DIR = path.join(__dirname, '..', 'app', 'fonts');

// ---- the kit ----------------------------------------------------------------
// Ranges are what each bundled family CLAIMS; codepoints outside them fall
// through to the rest of the stack as if the kit was never there. Missing
// coverage inside a range (rare han compat forms) also falls through - the
// per-codepoint walk continues past a face that lacks the glyph.
const SC_RANGES = [
  [0x2E80, 0x2EFF],   // CJK radicals supplement
  [0x2F00, 0x2FDF],   // Kangxi radicals
  [0x3000, 0x303F],   // CJK symbols and punctuation
  [0x3041, 0x30FF],   // hiragana + katakana
  [0x3105, 0x312F],   // bopomofo
  [0x3190, 0x319F],   // kanbun
  [0x31F0, 0x31FF],   // katakana phonetic extensions
  [0x3400, 0x4DBF],   // han extension A
  [0x4E00, 0x9FFF],   // CJK unified ideographs
  [0xF900, 0xFAFF],   // CJK compatibility ideographs
  [0xFE10, 0xFE19],   // vertical forms
  [0xFE30, 0xFE4F],   // CJK compatibility forms
  [0xFF01, 0xFF60],   // fullwidth forms
  [0xFF61, 0xFF9F],   // halfwidth kana
  [0xFFE0, 0xFFE6]    // fullwidth signs
];
const KR_RANGES = [
  [0x1100, 0x11FF],   // hangul jamo
  [0x3130, 0x318F],   // compatibility jamo
  [0xA960, 0xA97F],   // hangul jamo extension A
  [0xAC00, 0xD7AF]    // hangul syllables
];

const FONTS = [
  {
    file: 'NotoSansSC-VF.woff2',
    family: 'Noto Sans SC',
    weight: '100 900',
    ranges: SC_RANGES
  },
  {
    file: 'NotoSansKR-Hangul.woff2',
    family: 'Noto Sans KR',
    weight: '100 900',
    ranges: KR_RANGES
  }
];

// phfont:// is its own scheme (NOT pigeonhole://) precisely so its
// bypassCSP privilege never weakens the internal pages' own CSP.
const FONT_URL = 'phfont://fonts/';

// font names pages ask for when they MEAN a CJK font. Registered as aliases
// of the kit - blind systems only, never healthy ones.
const ALIASES = [
  // zh (Simplified + Traditional names)
  'Microsoft YaHei', 'Microsoft YaHei UI', '微软雅黑',
  'SimSun', '宋体', 'SimHei', '黑体', 'KaiTi', '楷体', 'FangSong', '仿宋',
  'Microsoft JhengHei', '微軟正黑體', 'PMingLiU', '新細明體',
  'PingFang SC', 'PingFang TC', 'Hiragino Sans GB', 'Hiragino Sans CNS',
  'STHeiti', 'Heiti SC', 'Heiti TC', 'STSong', 'STKaiti', 'STXihei', 'LiSu', 'YouYuan',
  // ja
  'MS Gothic', 'ＭＳ ゴシック', 'MS PGothic', 'MS Mincho', 'MS PMincho',
  'Yu Gothic', 'Yu Gothic UI', 'Yu Mincho', 'Meiryo', 'Meiryo UI',
  'Hiragino Kaku Gothic ProN', 'Hiragino Kaku Gothic Pro', 'Hiragino Sans',
  'Hiragino Mincho ProN', 'YuGothic', 'YuMincho',
  // ko
  'Malgun Gothic', '맑은 고딕', 'Gulim', '굴림', 'Batang', '바탕', 'Dotum', '돋움',
  'Apple SD Gothic Neo', 'NanumGothic', '나눔고딕', 'NanumMyeongjo',
  // cross-platform CJK fallback names
  'Source Han Sans SC', 'Source Han Sans TC', 'Source Han Sans', 'Source Han Sans K',
  'Noto Sans CJK SC', 'Noto Sans CJK TC', 'Noto Sans CJK JP', 'Noto Sans CJK KR',
  'WenQuanYi Zen Hei', 'WenQuanYi Zen Hei Sharp', 'WenQuanYi Micro Hei',
  'Droid Sans Fallback', 'Arial Unicode MS'
];

function rangeList(rs) {
  return rs.map(([a, b]) => `U+${a.toString(16).toUpperCase()}-${b.toString(16).toUpperCase()}`).join(',');
}

function face(family, file, ranges) {
  const f = FONTS.find(x => x.file === file);
  return `@font-face{font-family:"${family}";src:url("${FONT_URL}${file}") format("woff2");` +
    `font-weight:${f.weight};font-style:normal;font-display:swap;unicode-range:${rangeList(ranges)};}`;
}

// the always-on part: declares the kit families (inert until a stack falls
// through to them or a page asks for them by name)
function baseCss() {
  return FONTS.map(f => face(f.family, f.file, f.ranges)).join('\n');
}

// the blind-only part: every common system CJK font name, aliased onto the
// kit so pages that name "Microsoft YaHei" & friends still render
function aliasCss() {
  return ALIASES.map(a => FONTS.map(f => face(a, f.file, f.ranges)).join('\n')).join('\n');
}

function cssFor(blind) {
  return blind ? baseCss() + '\n' + aliasCss() : baseCss();
}

// ---- blindness probe --------------------------------------------------------
// Runs INSIDE the guest (before any kit CSS is injected there). Draws two
// different CJK strings with a generic stack: identical ink = every char is
// the same .notdef box = the system cannot render CJK at all.
const PROBE_JS = `(function(){
  try{
    var c=document.createElement('canvas');c.width=180;c.height=50;
    var x=c.getContext('2d',{willReadFrequently:true});
    x.font='32px sans-serif';x.textBaseline='top';x.fillStyle='#000';
    function ink(s){x.clearRect(0,0,180,50);x.fillText(s,2,2);
      var d=x.getImageData(0,0,180,50).data,n=0;
      for(var i=3;i<d.length;i+=4)n+=d[i];return n;}
    var a=ink('\\u4e2d\\u6587'),b=ink('\\u65e5\\u672c');
    return a===b;
  }catch(e){return false;}
})()`;

let blind = null;   // null = not probed yet; cached after the first guest

// ---- guest wiring -----------------------------------------------------------
// Same pattern as the built-in extension engine (extensions.js): every guest
// webContents gets the kit at dom-ready, re-applied on every navigation,
// because webviews are torn down and re-attached by idle suspension and boot
// restore all the time.
async function injectForGuest(wc) {
  if (blind === null) {
    try { blind = !!(await wc.executeJavaScriptInIsolatedWorld(require('./trust').PH_WORLD, [{ code: PROBE_JS }], true)); }
    catch { blind = false; }   // can't ask -> assume healthy (no aliases)
  }
  // 1.5: only CJK-blind systems get the kit. It used to be injected into
  // every page on every system, so document.fonts listed "Noto Sans SC/KR"
  // faces on sites that never asked for them - the same tell for every
  // Pigeonhole user. A system with its own CJK fonts needs no fallback.
  if (!blind) return;
  try { await wc.insertCSS(cssFor(blind)); } catch { }
}

function init() {
  app.on('web-contents-created', (_e, wc) => {
    try { if (wc.getType() !== 'webview') return; } catch { return; }
    wc.on('dom-ready', () => { injectForGuest(wc).catch(() => { }); });
  });
}

// ---- font serving -----------------------------------------------------------
// phfont://fonts/<file> - the whitelisted files only, bytes cached in memory.
const fileCache = new Map();

function serveFont(rawPath) {
  try {
    const name = decodeURIComponent(String(rawPath || '').replace(/^\/+/, ''));
    if (!FONTS.some(f => f.file === name)) return new Response('Not found', { status: 404 });
    let buf = fileCache.get(name);
    if (!buf) { buf = fs.readFileSync(path.join(FONT_DIR, name)); fileCache.set(name, buf); }
    return new Response(buf, {
      headers: {
        'content-type': 'font/woff2',
        'access-control-allow-origin': '*',
        'cache-control': 'no-store'
      }
    });
  } catch {
    return new Response('Bad request', { status: 400 });
  }
}

// ---- chrome window boot path ------------------------------------------------
// The packaged chrome loads from file:// where cross-scheme font URLs do not
// resolve, so the chrome does not use the CSS route: it asks the main process
// for the bytes once at boot and registers them as in-memory FontFaces
// (no fetch, so no CSP, no CORS, no file:// questions).
function fontsPayload() {
  return FONTS.map(f => {
    let buf = fileCache.get(f.file);
    if (!buf) { buf = fs.readFileSync(path.join(FONT_DIR, f.file)); fileCache.set(f.file, buf); }
    return { family: f.family, weight: f.weight, unicodeRange: rangeList(f.ranges), bytes: new Uint8Array(buf) };
  });
}

module.exports = {
  FONTS, ALIASES, SC_RANGES, KR_RANGES,
  baseCss, aliasCss, cssFor, rangeList,
  init, serveFont, fontsPayload,
  probeState: () => blind
};
