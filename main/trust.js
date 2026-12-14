// Browser trust (1.5 line): every workspace page sees a plain, current
// Google Chrome - not "Electron", not "Pigeonhole".
//
// Why: sign-up / sign-in risk engines (AWS, Google, Microsoft, banks, Cloudflare
// and friends) score the browser before they score the person. Stock Electron
// fails that check in several independent ways, each one enough on its own:
//   * the User-Agent string names Electron and the app;
//   * navigator.userAgentData / Sec-CH-UA list only "Chromium" - a real Chrome
//     always lists "Google Chrome" too, so UA and client hints disagree;
//   * window.chrome is an empty object (real Chrome has app/csi/loadTimes);
//   * the app's own helper scripts ran in the page's main world and left
//     window.__ph* globals for any page script to enumerate.
// This module fixes the first three per guest webContents through the
// DevTools protocol (the only Electron surface that can set client-hint
// brands); main.js moves the helper scripts into an isolated world.
//
// Deliberately NOT done: Runtime.enable / Page.enable on guests. Enabling the
// Runtime domain is itself a well-known automation tell (the console-stack
// getter trick), so this module only ever issues one-shot commands.
const { app } = require('electron');

const CHROME_FULL = process.versions.chrome || '140.0.0.0';
const MAJOR = CHROME_FULL.split('.')[0];

const PLATFORM_TOKEN = {
  win32: 'Windows NT 10.0; Win64; x64',
  darwin: 'Macintosh; Intel Mac OS X 10_15_7',
  linux: 'X11; Linux x86_64'
}[process.platform] || 'Windows NT 10.0; Win64; x64';
const CH_PLATFORM = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[process.platform] || 'Windows';
const NAV_PLATFORM = { win32: 'Win32', darwin: 'MacIntel', linux: 'Linux x86_64' }[process.platform] || 'Win32';

// Chrome's reduced UA: the minor/build/patch are frozen to 0.0.0.
const CHROME_UA = `Mozilla/5.0 (${PLATFORM_TOKEN}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${MAJOR}.0.0.0 Safari/537.36`;

// The default for every session that has no override of its own. Set at
// require time (before any session exists) so even the very first request
// of the very first workspace carries it.
try { app.userAgentFallback = CHROME_UA; } catch { }

// window.chrome as a normal web page sees it in Google Chrome. Bound functions
// stringify as native code; the object is filled only when the page has none
// of these members yet (never overwrites anything real).
const CHROME_SHIM = `(() => { try {
  const w = window; const c = w.chrome || {};
  if (c.loadTimes && c.csi && c.app) return;
  const nat = (fn) => fn.bind(null);
  const t0 = (performance.timeOrigin || Date.now()) / 1000;
  if (!c.app) {
    const InstallState = { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' };
    const RunningState = { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' };
    c.app = { isInstalled: false, InstallState, RunningState,
      getDetails: nat(function getDetails() { return null; }),
      getIsInstalled: nat(function getIsInstalled() { return false; }),
      installState: nat(function installState(cb) { if (typeof cb === 'function') setTimeout(() => cb('not_installed'), 0); }),
      runningState: nat(function runningState() { return 'cannot_run'; }) };
  }
  if (!c.csi) c.csi = nat(function csi() { const n = Date.now(); return { onloadT: n, pageT: n - t0 * 1000, startE: Math.round(t0 * 1000), tran: 15 }; });
  if (!c.loadTimes) c.loadTimes = nat(function loadTimes() {
    const nav = (performance.getEntriesByType && performance.getEntriesByType('navigation')[0]) || {};
    const p = String(nav.nextHopProtocol || 'h2');
    return { commitLoadTime: t0 + (nav.responseStart || 0) / 1000, connectionInfo: p, finishDocumentLoadTime: t0 + (nav.domContentLoadedEventEnd || 0) / 1000,
      finishLoadTime: t0 + (nav.loadEventEnd || 0) / 1000, firstPaintAfterLoadTime: 0, firstPaintTime: t0 + (nav.responseEnd || 0) / 1000,
      navigationType: 'Other', npnNegotiatedProtocol: p, requestTime: t0, startLoadTime: t0,
      wasAlternateProtocolAvailable: false, wasFetchedViaSpdy: /^h2|^h3|quic/.test(p), wasNpnNegotiated: /^h2|^h3|quic/.test(p) };
  });
  if (!w.chrome) Object.defineProperty(w, 'chrome', { value: c, writable: true, configurable: false, enumerable: true });
} catch (e) { } })();`;

// Chromium's own brand-list permutation (GenerateBrandVersionList): the order
// of [grease, Chromium, Google Chrome] is picked by the major version, so a
// given Chrome release always sends the same order - match it exactly.
const ORDERS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
function permute(grease, chromium, chrome) {
  const order = ORDERS[Number(MAJOR) % 6];
  const out = [];
  out[order[0]] = grease; out[order[1]] = chromium; out[order[2]] = chrome;
  return out;
}

// the engine's real high-entropy values (platformVersion etc.), learned from
// the first guest and cached on disk per Chromium build so later boots apply
// the full identity before the very first navigation.
let baseMeta = null;
const metaFile = () => require('path').join(app.getPath('userData'), 'trust-meta.json');
function loadMeta() {
  try {
    const m = JSON.parse(require('fs').readFileSync(metaFile(), 'utf8'));
    if (m && m.chrome === CHROME_FULL && m.meta) baseMeta = m.meta;
  } catch { }
}
function saveMeta() {
  try { require('fs').writeFileSync(metaFile(), JSON.stringify({ chrome: CHROME_FULL, meta: baseMeta })); } catch { }
}

function metadataFrom(base) {
  const brands = (base && base.brands) || [];
  const full = (base && base.fullVersionList) || [];
  const grease = brands.find(b => !/^(Chromium|Google Chrome)$/.test(b.brand)) || { brand: 'Not_A Brand', version: '99' };
  const greaseFull = full.find(b => b.brand === grease.brand) || { brand: grease.brand, version: grease.version + '.0.0.0' };
  return {
    brands: permute(grease, { brand: 'Chromium', version: MAJOR }, { brand: 'Google Chrome', version: MAJOR }),
    fullVersionList: permute(greaseFull, { brand: 'Chromium', version: CHROME_FULL }, { brand: 'Google Chrome', version: CHROME_FULL }),
    fullVersion: CHROME_FULL,
    platform: (base && base.platform) || CH_PLATFORM,
    platformVersion: (base && base.platformVersion) || (process.platform === 'win32' ? '10.0.0' : ''),
    architecture: (base && base.architecture) || 'x86',
    model: '',
    mobile: false,
    bitness: (base && base.bitness) || '64',
    wow64: !!(base && base.wow64),
    formFactors: ['Desktop']
  };
}

const LEARN_JS = `navigator.userAgentData ? navigator.userAgentData.getHighEntropyValues(
  ['architecture','bitness','fullVersionList','platformVersion','wow64']).then(v => JSON.stringify(v)) : 'null'`;

// per-workspace extras resolved by main.js (custom UA override, exit timezone)
let resolveWs = () => ({});
function setResolver(fn) { if (typeof fn === 'function') resolveWs = fn; }

const guarded = new WeakMap();   // wc -> { send, apply }

// Mobile mode (1.5): Android Chrome, the way a phone presents itself - the
// reduced Android UA ("Linux; Android 10; K" is what real Chrome sends since
// UA reduction), mobile client hints, a phone-sized touch viewport. The
// same idea as Chrome's "Desktop site" switch, in the other direction.
const MOBILE_UA = `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${MAJOR}.0.0.0 Mobile Safari/537.36`;
const MOBILE_METRICS = { width: 412, height: 915, deviceScaleFactor: 2.625, mobile: true, screenWidth: 412, screenHeight: 915 };
function mobileMetadata() {
  const m = metadataFrom(baseMeta);
  return { ...m, platform: 'Android', platformVersion: '14.0.0', architecture: '', bitness: '', model: 'Pixel 8', mobile: true, wow64: false, formFactors: ['Mobile'] };
}

function overrideFor(wsId) {
  const ws = resolveWs(wsId) || {};
  const custom = typeof ws.userAgent === 'string' && ws.userAgent.trim();
  if (custom) return { ua: { userAgent: custom }, tz: ws.timezone || '', mobile: false, fp: ws.fp };
  if (ws.mobile) return { ua: { userAgent: MOBILE_UA, platform: 'Linux armv81', userAgentMetadata: mobileMetadata() }, tz: ws.timezone || '', mobile: true, fp: ws.fp };
  return {
    ua: { userAgent: CHROME_UA, platform: NAV_PLATFORM, userAgentMetadata: metadataFrom(baseMeta) },
    tz: ws.timezone || '', mobile: false, fp: ws.fp
  };
}

// One page script per target, registered once and replaced (never stacked)
// when it changes. Earlier builds re-added the chrome shim on EVERY
// navigation - the scripts piled up and all ran on every new page, a slow
// long-session drag.
const scriptIds = new WeakMap();   // send -> Map(sessionKey -> {id, source})
// Chromium 156 only runs new-document scripts for a session that has the
// Page domain enabled (beta.1-8 registered them without it: the chrome shim
// only ever reached the first page of a tab). Page.enable is invisible to
// page scripts - unlike Runtime.enable, which this module still never sends.
async function setPageScript(send, sessionId, source) {
  let m = scriptIds.get(send);
  if (!m) { m = new Map(); scriptIds.set(send, m); }
  const k = sessionId || 'root';
  // serialize per session: two quick applyTo calls used to register twice
  const prevJob = m.get(k + ':job') || Promise.resolve();
  const job = prevJob.then(async () => {
    const prev = m.get(k);
    if (prev && prev.source === source) return;
    if (!prev) { try { await send('Page.enable', {}, sessionId); } catch { } }
    if (prev && prev.id) { try { await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: prev.id }, sessionId); } catch { } }
    const r = await send('Page.addScriptToEvaluateOnNewDocument', { source, runImmediately: true }, sessionId);
    m.set(k, { id: r && r.identifier, source });
  });
  m.set(k + ':job', job.catch(() => { }));
  return job;
}

function tlog(m) { try { require('fs').appendFileSync(require('path').join(app.getPath('userData'), 'pigeonhole-main-errors.log'), `[${new Date().toISOString()}] trust: ${m}\n`); } catch { } }
async function applyTo(send, sessionId, kind, wsId) {
  try { return await applyToInner(send, sessionId, kind, wsId); } catch (e) { tlog('applyTo ' + kind + ' ' + (e && e.stack)); }
}
async function applyToInner(send, sessionId, kind, wsId) {
  const o = overrideFor(wsId);
  const fpm = require('./fingerprint');
  const tries = [];
  if (kind === 'worker' || kind === 'shared_worker' || kind === 'service_worker') {
    tries.push(send('Network.setUserAgentOverride', o.ua, sessionId));
    // before the worker's own code runs (it is paused until we resume it)
  } else {
    tries.push(send('Emulation.setUserAgentOverride', o.ua, sessionId));
    tries.push(setPageScript(send, sessionId, fpm.pageScript(o.fp || { seed: 1, hw: 8, mem: 8, gpu: 0, on: false, off: [] })));
    tries.push(send('Emulation.setTimezoneOverride', { timezoneId: o.tz || '' }, sessionId));
    if (o.mobile) {
      if (!sessionId) tries.push(send('Emulation.setDeviceMetricsOverride', MOBILE_METRICS, sessionId));   // top page only - an iframe keeps its own box
      tries.push(send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, sessionId));
      tries.push(send('Emulation.setEmitTouchEventsForMouse', { enabled: true, configuration: 'mobile' }, sessionId));
    } else if (kind === 'page' && !sessionId) {
      tries.push(send('Emulation.clearDeviceMetricsOverride', {}, sessionId));
      tries.push(send('Emulation.setTouchEmulationEnabled', { enabled: false }, sessionId));
      tries.push(send('Emulation.setEmitTouchEventsForMouse', { enabled: false }, sessionId));
    }
    tries.push(send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId));
  }
  const res = await Promise.allSettled(tries);
}

// Attach to one guest webContents. Must run at web-contents-created, before
// the first navigation commits, so the first document already sees Chrome.
function guard(wc, wsId) {
  if (!wc || guarded.has(wc)) return;
  const dbg = wc.debugger;
  try { if (!dbg.isAttached()) dbg.attach('1.3'); } catch { return; }
  const send = (method, params, sessionId) => dbg.sendCommand(method, params || {}, sessionId);
  const entry = { send, wsId };
  guarded.set(wc, entry);

  dbg.on('message', (_e, method, params, sessionId) => {
    if (method !== 'Target.attachedToTarget' || !params) return;
    const child = params.sessionId;
    const kind = (params.targetInfo && params.targetInfo.type) || '';
    applyTo(send, child, kind, wsId)
      .finally(() => { send('Runtime.runIfWaitingForDebugger', {}, child).catch(() => { }); });
  });
  // DevTools taking over (or the guest dying) detaches us; re-attach on the
  // next navigation so the identity never silently falls back to Electron's.
  dbg.on('detach', () => {
    guarded.delete(wc);
    if (!wc.isDestroyed()) wc.once('did-start-navigation', () => guard(wc, wsId));
  });

  if (!baseMeta && !loadMeta.done) { loadMeta.done = true; loadMeta(); }
  applyTo(send, undefined, 'page', wsId).catch(() => { });
  // belt and braces: re-assert the identity on every new main-frame document
  // (another DevTools client detaching can reset parts of the override)
  wc.on('did-start-navigation', (d) => {
    try {
      const main = !!(d && d.isMainFrame);
      const same = !!(d && d.isSameDocument);
      if (main && !same && guarded.get(wc) === entry) applyTo(send, undefined, 'page', wsId).catch(() => { });
    } catch { }
  });
}

// Learn the engine's real high-entropy values from the chrome window (never
// overridden, so it reports what Chromium itself computes) - once per
// Chromium build - then re-apply to every guest that started on estimates.
async function learnFrom(chromeWc) {
  if (!loadMeta.done) { loadMeta.done = true; loadMeta(); }
  if (baseMeta || !chromeWc || chromeWc.isDestroyed()) return;
  try {
    const v = await chromeWc.executeJavaScript(LEARN_JS, false);
    if (v && v !== 'null') { baseMeta = JSON.parse(v); saveMeta(); }
  } catch { return; }
  const { webContents } = require('electron');
  for (const wc of webContents.getAllWebContents()) {
    const e = guarded.get(wc);
    if (e) applyTo(e.send, undefined, 'page', e.wsId).catch(() => { });
  }
}

// Re-apply after a workspace setting changed (custom UA, timezone).
function refreshWorkspace(wsId) {
  const { webContents } = require('electron');
  for (const wc of webContents.getAllWebContents()) {
    const e = guarded.get(wc);
    if (e && e.wsId === wsId) applyTo(e.send, undefined, 'page', wsId).catch(() => { });
  }
}

// world id for every helper script Pigeonhole runs inside guest pages
const PH_WORLD = 1207;

module.exports = { PH_WORLD, CHROME_UA, CHROME_SHIM, guard, learnFrom, refreshWorkspace, setResolver, metadataFrom, _permute: permute };
