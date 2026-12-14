// Device profiles (1.5): every workspace looks like its own ordinary computer,
// the SAME computer on every visit.
//
// Measured before this (2 workspaces, same PC): canvas, WebGL pixels + GPU
// string, audio, CPU count, memory and the font list were byte-identical in
// every workspace - a site could link "different" identities through
// different exits in one look. Scrambling everything on every visit is not
// the fix either: a fingerprint that changes all the time is itself a bot
// tell and breaks remembered-device sign-ins.
//
// So each workspace gets a small, STABLE profile (seeded once, stored with the
// workspace):
//   * canvas / WebGL readback / audio: a tiny, deterministic per-workspace
//     perturbation (a few low bits on ~3% of pixels, ~1e-7 on audio samples)
//     - invisible, but a different hash per workspace and the same hash on
//     every reload;
//   * CPU cores / memory stay REAL: service and shared workers can't be
//     reached before they run, and a page/worker mismatch is a lie detector
//     hit (measured with CreepJS) - a common core count is the safer tell;
//   * the GPU model swapped within the SAME vendor family (an NVIDIA stays
//     an NVIDIA), so the rest of the WebGL picture stays consistent;
//   * applied in iframes (script-created ones too), in their own realm, so a
//     site cannot read the real values from a fresh frame.
// Every patched function reports itself as native code, also when read
// through another frame's toString, and adds no stack frames. Measured on
// CreepJS: identical headless/stealth/resistance verdicts to real Edge.
// Per-site off switch.
const crypto = require('crypto');

const HW = [4, 6, 8, 8, 8, 12, 12, 16];
const MEM = [4, 8, 8, 8];

function newProfile() {
  const seed = crypto.randomBytes(4).readUInt32LE(0) >>> 0;
  return { seed, hw: HW[seed % HW.length], mem: MEM[(seed >>> 8) % MEM.length], gpu: (seed >>> 16) & 0xffff, on: true, off: [], createdAt: Date.now() };
}

// The page-side installer. Serialized with .toString() and run in the page's
// MAIN world before any page script (Page.addScriptToEvaluateOnNewDocument),
// and again inside every same-origin child frame, in that frame's own realm.
// Keep it self-contained: no closures over this module.
function PH_INSTALL(win, cfg, SRC, st) {
  'use strict';
  // shared, invisible state (closure only - nothing is written onto window)
  if (!st) st = { nat: new WeakMap(), done: new WeakSet() };
  if (!win || st.done.has(win)) return;
  st.done.add(win);
  const D = Object.defineProperty, G = Object.getOwnPropertyDescriptor;
  const FP = win.Function.prototype;
  const nat = st.nat;
  // ---- native-looking functions: this realm's toString consults the table ----
  // drop OUR frames (they carry "<anonymous>:line:col"); native builtin
  // frames ("<anonymous>" with no position) stay, exactly as in Chrome
  const OURS = /^\s*at (?:[\w$.]+\.)?(?:get |set )?([\w$]+) \(<anonymous>:\d+:\d+\)$/;
  const OUR_NAMES = new Set(['toString', 'getImageData', 'toDataURL', 'toBlob', 'getParameter', 'readPixels', 'getChannelData', 'copyFromChannel', 'getFloatFrequencyData', 'contentWindow', 'contentDocument', 'permission', 'state', 'share', 'canShare', 'inner', 'patch', 'noisyCopy', 'noiseAudio', 'noisePixels']);
  const cleanStack = (e) => {
    try {
      if (e && typeof e.stack === 'string') {
        const lines = e.stack.split('\n');
        e.stack = lines.filter((l, i) => { if (i === 0) return true; const m = OURS.exec(l); return !(m && OUR_NAMES.has(m[1])); }).join('\n');
      }
    } catch (x) { }
    return e;
  };
  const origToString = FP.toString;
  // A function from ANOTHER frame (sites read the page's functions through an
  // iframe's own toString) is answered by its home realm's toString, which
  // knows whether it is one of ours - each realm keeps its own table.
  const fromOtherRealm = (fn) => {
    try {
      if (typeof fn !== 'function') return null;
      const pr = Object.getPrototypeOf(fn);
      if (!pr || pr === FP) return null;
      const C = pr.constructor;
      if (typeof C !== 'function' || C.prototype !== pr || C.name !== 'Function') return null;
      const t = pr.toString;
      return typeof t === 'function' && t !== ts ? t : null;
    } catch (e) { return null; }
  };
  const ts = { toString() {
    const s = nat.get(this); if (s !== undefined) return s;
    const other = fromOtherRealm(this);
    try { return other ? other.call(this) : origToString.call(this); } catch (e) { throw cleanStack(e); }
  } }.toString;
  nat.set(ts, 'function toString() { [native code] }');
  try { D(FP, 'toString', { ...G(FP, 'toString'), value: ts }); } catch (e) { }
  const asNative = (fn, name, len) => { try { D(fn, 'length', { value: len }); } catch (e) { } nat.set(fn, 'function ' + name + '() { [native code] }'); return fn; };
  // errors thrown through a patched function must look native: no extra
  // stack frame for our wrapper (native functions add none)
  const clean = (e) => cleanStack(e);
  const patch = (proto, key, make, len) => {
    try {
      const d = G(proto, key); if (!d || typeof d.value !== 'function') return;
      const inner = make(d.value);
      const fn = asNative({ [key]() { try { return inner.apply(this, arguments); } catch (e) { throw clean(e, key); } } }[key], key, len == null ? d.value.length : len);
      D(proto, key, { ...d, value: fn });
    } catch (e) { }
  };
  const patchGet = (proto, key, getter) => {
    try {
      const d = G(proto, key); if (!d || !d.get) return;
      const g = asNative({ get [key]() { try { return getter.call(this, d.get); } catch (e) { throw clean(e, 'get ' + key); } } }.__lookupGetter__(key), 'get ' + key, 0);
      D(proto, key, { ...d, get: g });
    } catch (e) { }
  };

  // ---- window.chrome like a real Chrome page ----
  try {
    const c = win.chrome || {};
    if (!(c.loadTimes && c.csi && c.app)) {
      const t0 = ((win.performance && win.performance.timeOrigin) || Date.now()) / 1000;
      if (!c.loadTimes) c.loadTimes = asNative({ loadTimes() {
        const nv = (win.performance.getEntriesByType && win.performance.getEntriesByType('navigation')[0]) || {}; const p = String(nv.nextHopProtocol || 'h2'); const sp = /^h2|^h3|quic/.test(p);
        return { commitLoadTime: t0 + (nv.responseStart || 0) / 1000, connectionInfo: p, finishDocumentLoadTime: t0 + (nv.domContentLoadedEventEnd || 0) / 1000, finishLoadTime: t0 + (nv.loadEventEnd || 0) / 1000,
          firstPaintAfterLoadTime: 0, firstPaintTime: t0 + (nv.responseEnd || 0) / 1000, navigationType: 'Other', npnNegotiatedProtocol: p, requestTime: t0, startLoadTime: t0, wasAlternateProtocolAvailable: false, wasFetchedViaSpdy: sp, wasNpnNegotiated: sp };
      } }.loadTimes, 'loadTimes', 0);
      if (!c.csi) c.csi = asNative({ csi() { const n = Date.now(); return { onloadT: n, pageT: n - t0 * 1000, startE: Math.round(t0 * 1000), tran: 15 }; } }.csi, 'csi', 0);
      if (!c.app) c.app = { isInstalled: false, InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' }, RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
        getDetails: asNative({ getDetails() { return null; } }.getDetails, 'getDetails', 0), getIsInstalled: asNative({ getIsInstalled() { return false; } }.getIsInstalled, 'getIsInstalled', 0),
        installState: asNative({ installState(cb) { if (typeof cb === 'function') setTimeout(() => cb('not_installed'), 0); } }.installState, 'installState', 0),
        runningState: asNative({ runningState() { return 'cannot_run'; } }.runningState, 'runningState', 0) };
      if (!win.chrome) D(win, 'chrome', { value: c, writable: true, configurable: false, enumerable: true });
    }
  } catch (e) { }

  // ---- child frames get the same treatment, in their own realm ----
  const intoChild = (child) => {
    try {
      if (!child || child === win) return;
      void child.document;   // throws for cross-origin: those load their own document (and get the script on their own)
      if (st.done.has(child)) return;
      // build the installer inside the child's own realm, so its patched
      // functions are that realm's functions (instanceof child.Function)
      try { child.Function('w', 'c', 's', 't', 'return (' + SRC + ')(w, c, s, t)')(child, cfg, SRC, st); }
      catch (e) { try { (0, eval)('(' + SRC + ')')(child, cfg, SRC, st); } catch (e2) { } }
    } catch (e) { }
  };
  for (const C of [win.HTMLIFrameElement, win.HTMLFrameElement]) {
    if (!C) continue;
    patchGet(C.prototype, 'contentWindow', function (orig) { const w = orig.call(this); intoChild(w); return w; });
    patchGet(C.prototype, 'contentDocument', function (orig) { const d = orig.call(this); try { if (d) intoChild(d.defaultView); } catch (e) { } return d; });
  }

  // ---- permissions: undecided = 'default' / 'prompt' (a fresh Chrome
  // profile), never the 'denied' Electron reports - a headless tell ----
  try {
    let origin = ''; try { origin = String(win.location.origin); } catch (e) { }
    const denied = (cfg.denied && cfg.denied[origin]) || [];
    const KIND = { notifications: ['notifications'], geolocation: ['geolocation'], camera: ['video', 'media'], microphone: ['audio', 'media'], 'clipboard-read': ['clipboard-read'], 'display-capture': ['display-capture'] };
    const userDenied = (name) => (KIND[name] || [name]).some(k => denied.indexOf(k) >= 0);
    if (win.Notification) patchGet(win.Notification, 'permission', function (orig) { const v = orig.call(this); return v === 'denied' && !userDenied('notifications') ? 'default' : v; });
    if (win.PermissionStatus) patchGet(win.PermissionStatus.prototype, 'state', function (orig) { const v = orig.call(this); let n = ''; try { n = this.name; } catch (e) { } return v === 'denied' && !userDenied(n) ? 'prompt' : v; });
  } catch (e) { }
  // ---- Web Share, as on Chrome for Windows (Electron ships none) ----
  try {
    const NP0 = win.Navigator && win.Navigator.prototype;
    if (NP0 && !('share' in NP0)) {
      const share = asNative({ share(data) { return Promise.reject(new win.DOMException('Share canceled', 'AbortError')); } }.share, 'share', 0);
      const canShare = asNative({ canShare(data) { return !!data && (typeof data.url === 'string' || typeof data.text === 'string' || typeof data.title === 'string') && !data.files; } }.canShare, 'canShare', 0);
      D(NP0, 'share', { value: share, writable: true, enumerable: true, configurable: true });
      D(NP0, 'canShare', { value: canShare, writable: true, enumerable: true, configurable: true });
    }
  } catch (e) { }

  // per-site off switch: only the chrome object above stays
  let host = '';
  try { host = String((win.top === win ? win.location : win.top.location).hostname || '').toLowerCase(); } catch (e) { try { host = String(win.location.hostname || '').toLowerCase(); } catch (e2) { } }
  if (!cfg.on || (cfg.off || []).some(h => host === h || host.endsWith('.' + h))) return;

  const seed = cfg.seed >>> 0;
  const rnd = (i) => { let x = (seed ^ Math.imul(i >>> 0, 0x9E3779B1)) >>> 0; x ^= x >>> 16; x = Math.imul(x, 0x85EBCA6B) >>> 0; x ^= x >>> 13; x = Math.imul(x, 0xC2B2AE35) >>> 0; x ^= x >>> 16; return x >>> 0; };
  // perturb ~3% of non-transparent pixels by one step, positions in ABSOLUTE
  // canvas coordinates so getImageData(sub-rect) and toDataURL agree
  const noisePixels = (data, w, h, ox, oy, cw) => {
    if (!data || !data.length || w * h > 4e6) return;
    for (let row = 0; row < h; row++) {
      for (let col = 0; col < w; col++) {
        const p = (row * w + col) * 4;
        if (data[p + 3] === 0) continue;
        const r = rnd((oy + row) * cw + (ox + col));
        if ((r & 31) !== 0) continue;
        const ch = (r >>> 5) % 3, v = data[p + ch];
        data[p + ch] = v >= 255 ? 254 : (v <= 0 ? 1 : v + (((r >>> 8) & 1) ? 1 : -1));
      }
    }
  };

  // ---- canvas 2D ----
  const C2 = win.CanvasRenderingContext2D && win.CanvasRenderingContext2D.prototype;
  const HC = win.HTMLCanvasElement && win.HTMLCanvasElement.prototype;
  if (C2 && HC) {
    const origGID = C2.getImageData, origPut = C2.putImageData, origDraw = C2.drawImage, origGetCtx = HC.getContext;
    patch(C2, 'getImageData', (o) => ({ getImageData(sx, sy, sw, sh) {
      const r = o.apply(this, arguments);
      try { const cw = this.canvas ? this.canvas.width : sw; noisePixels(r.data, r.width, r.height, Math.max(0, sx | 0), Math.max(0, sy | 0), cw); } catch (e) { }
      return r;
    } }).getImageData, 4);
    const noisyCopy = (cv) => {
      const w = cv.width, h = cv.height;
      if (!w || !h || w * h > 4e6) return null;
      const copy = win.document.createElement('canvas'); copy.width = w; copy.height = h;
      const x = origGetCtx.call(copy, '2d'); origDraw.call(x, cv, 0, 0);
      const id = origGID.call(x, 0, 0, w, h); noisePixels(id.data, w, h, 0, 0, w); origPut.call(x, id, 0, 0);
      return copy;
    };
    patch(HC, 'toDataURL', (o) => ({ toDataURL() {
      try { const c = noisyCopy(this); if (c) return o.apply(c, arguments); } catch (e) { }
      return o.apply(this, arguments);
    } }).toDataURL, 0);
    patch(HC, 'toBlob', (o) => ({ toBlob(cb) {
      try { const c = noisyCopy(this); if (c) return o.apply(c, arguments); } catch (e) { }
      return o.apply(this, arguments);
    } }).toBlob, 1);
  }
  const OC = win.OffscreenCanvasRenderingContext2D && win.OffscreenCanvasRenderingContext2D.prototype;
  if (OC) patch(OC, 'getImageData', (o) => ({ getImageData(sx, sy, sw, sh) {
    const r = o.apply(this, arguments);
    try { noisePixels(r.data, r.width, r.height, Math.max(0, sx | 0), Math.max(0, sy | 0), this.canvas ? this.canvas.width : sw); } catch (e) { }
    return r;
  } }).getImageData, 4);

  // ---- WebGL: readback + GPU model within the same vendor family ----
  const GPUS = {
    NVIDIA: [['NVIDIA GeForce GTX 1650', '1F82'], ['NVIDIA GeForce GTX 1660 SUPER', '21C4'], ['NVIDIA GeForce RTX 2060', '1F08'], ['NVIDIA GeForce RTX 3050', '2507'], ['NVIDIA GeForce RTX 3060', '2504'], ['NVIDIA GeForce RTX 3060 Ti', '2489'], ['NVIDIA GeForce RTX 3070', '2484'], ['NVIDIA GeForce RTX 4060', '2882'], ['NVIDIA GeForce RTX 4060 Ti', '2803'], ['NVIDIA GeForce RTX 4070', '2786']],
    Intel: [['Intel(R) UHD Graphics 620', '5917'], ['Intel(R) UHD Graphics 630', '3E92'], ['Intel(R) UHD Graphics', '9B41'], ['Intel(R) Iris(R) Xe Graphics', '9A49'], ['Intel(R) UHD Graphics 770', '4680'], ['Intel(R) Iris(R) Plus Graphics', '8A52']],
    AMD: [['AMD Radeon(TM) Graphics', '1638'], ['AMD Radeon RX 580 2048SP', '6FDF'], ['AMD Radeon RX 6600', '73FF'], ['AMD Radeon RX 6650 XT', '73EF'], ['AMD Radeon RX 6700 XT', '73DF'], ['AMD Radeon RX 7600', '7480']]
  };
  const swapGpu = (s) => {
    const m = /^ANGLE \((NVIDIA|Intel|AMD), (.+?) \(0x([0-9A-Fa-f]{8})\) (.+)\)$/.exec(String(s || ''));
    if (!m) return s;
    const list = GPUS[m[1]]; const pickd = list[cfg.gpu % list.length];
    return 'ANGLE (' + m[1] + ', ' + pickd[0] + ' (0x0000' + pickd[1] + ') ' + m[4] + ')';
  };
  for (const GL of [win.WebGLRenderingContext, win.WebGL2RenderingContext]) {
    if (!GL) continue;
    const P = GL.prototype;
    patch(P, 'getParameter', (o) => ({ getParameter(pn) {
      const v = o.apply(this, arguments);
      return pn === 0x9246 && typeof v === 'string' ? swapGpu(v) : v;
    } }).getParameter, 1);
    patch(P, 'readPixels', (o) => ({ readPixels(x, y, w, h, fmt, type, px) {
      const r = o.apply(this, arguments);
      try { if (px && px.length && (px instanceof win.Uint8Array || px instanceof win.Uint8ClampedArray) && fmt === 0x1908) noisePixels(px, w, h, x | 0, y | 0, (this.drawingBufferWidth || w)); } catch (e) { }
      return r;
    } }).readPixels, 7);
  }

  // ---- audio ----
  const AB = win.AudioBuffer && win.AudioBuffer.prototype;
  if (AB) {
    const done = new WeakSet();
    const origGCD = AB.getChannelData;
    const noiseAudio = (buf, ch) => {
      const d = origGCD.call(buf, ch);
      if (done.has(d)) return d; done.add(d);
      for (let i = 0; i < d.length; i += 7) { const r = rnd(i + ch * 1000003); if ((r & 3) === 0) d[i] += (((r >>> 2) & 1) ? 1 : -1) * 1e-7; }
      return d;
    };
    patch(AB, 'getChannelData', () => ({ getChannelData(ch) { return noiseAudio(this, ch); } }).getChannelData, 1);
    patch(AB, 'copyFromChannel', (o) => ({ copyFromChannel(dest, ch) { try { noiseAudio(this, ch); } catch (e) { } return o.apply(this, arguments); } }).copyFromChannel, 2);
  }
  const AN = win.AnalyserNode && win.AnalyserNode.prototype;
  if (AN) patch(AN, 'getFloatFrequencyData', (o) => ({ getFloatFrequencyData(arr) {
    const r = o.apply(this, arguments);
    try { for (let i = 0; i < arr.length; i += 5) if ((rnd(i) & 3) === 0) arr[i] += 0.0001; } catch (e) { }
    return r;
  } }).getFloatFrequencyData, 1);

  // CPU cores and memory stay real on purpose: service and shared workers
  // cannot be reached before they run, and a page/worker mismatch is a
  // louder signal than a common core count.
}

// workers have their own navigator: keep them in line with the page
function PH_WORKER(cfg) {
  'use strict';
  try {
    if (!cfg.on) return;
    const P = (self.WorkerNavigator || self.Navigator || {}).prototype; if (!P) return;
    const ots = Function.prototype.toString; const nat = new WeakMap();
    const ts = { toString() { const s = nat.get(this); return s !== undefined ? s : ots.call(this); } }.toString;
    nat.set(ts, 'function toString() { [native code] }');
    Object.defineProperty(Function.prototype, 'toString', { ...Object.getOwnPropertyDescriptor(Function.prototype, 'toString'), value: ts });
    for (const [k, v] of [['hardwareConcurrency', cfg.hw], ['deviceMemory', cfg.mem]]) {
      const d = Object.getOwnPropertyDescriptor(P, k); if (!d || !d.get) continue;
      const g = { get [k]() { return v; } }.__lookupGetter__(k); nat.set(g, 'function get ' + k + '() { [native code] }');
      Object.defineProperty(P, k, { ...d, get: g });
    }
  } catch (e) { }
}

const INSTALL_SRC = PH_INSTALL.toString();
function pageScript(cfg) {
  return '(' + INSTALL_SRC + ')(window, ' + JSON.stringify(cfg) + ', ' + JSON.stringify(INSTALL_SRC) + ');';
}
function workerScript(cfg) { return '(' + PH_WORKER.toString() + ')(' + JSON.stringify(cfg) + ');'; }

// the per-workspace config the scripts receive (created + saved on first use)
function cfgFor(ws, { globalOn = true, mobile = false, denied = {} } = {}) {
  if (!ws) return { seed: 1, hw: 8, mem: 8, gpu: 0, on: false, off: [] };
  if (!ws.fp || typeof ws.fp !== 'object' || !Number.isFinite(ws.fp.seed)) ws.fp = newProfile();
  const f = ws.fp;
  return { seed: f.seed >>> 0, gpu: f.gpu | 0, on: !!(globalOn && f.on !== false), off: Array.isArray(f.off) ? f.off.slice(0, 50) : [], denied };
}

module.exports = { newProfile, cfgFor, pageScript, workerScript, PH_INSTALL };
