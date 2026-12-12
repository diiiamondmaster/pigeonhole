#!/usr/bin/env node
// LAN sync E2E (v1.4.1-beta.9 era, run 32): the real main/lansync.js between
// ONE live app instance and TWO headless peers (the lansync module is pure
// node: net/dgram/os - a peer is lansync.init(stubStore) in a child process).
// Unblocked by run 31/32 probes: multicast + broadcast delivery both work on
// this sandbox, and lansync's discovery is multicast-first
// (setMulticastLoopback so same-machine instances hear each other).
//   LN1 discovery: setup on both sides, each sees the other via beacon
//   LN2 the device card carries the beacon's addr:port (the real dial target)
//   LK1 explicit link (the "type the secret on the card" path) connects both
//   LK2 the answering side auto-links via the hello (symmetric trust circle)
//   SY1 sync-to pushes the ENTIRE state: B adopts A's workspace
//   SY2 sync-from pulls: B renames, A's full replace adopts it (and drops
//       its own pre-sync workspace - directional, the user was warned)
//   SY3 deletion travels: A removes the workspace, B gets the tombstone
//   NG1 a peer with the WRONG passphrase cannot pair: add-peer rejects it,
//       its beacons stay opaque, sync-to has nobody to talk to, its state
//       is never touched
//   UP1 unlink is local and immediate
// Run 33 additions (the run-32 BACKLOG extensions):
//   AP  add-peer manual pairing as the POSITIVE path (the Tailscale story):
//       a dialed address becomes a card and the shared secret auto-links
//       BOTH sides through the hello
//   S4  session round-trip through REAL electron partitions: B's STUB session
//       serves canned cookies (host-only, dotted-domain, httpOnly session),
//       B syncTo(A) restores them into A's LIVE partition (the sync-merged
//       renderer event carries the restore count), then A syncTo(B) captures
//       the live partition back and B's stub records the restore calls -
//       the 180d session-cookie normalization plus host/domain/httpOnly
//       shapes are asserted against REAL captureSession/restoreSession code
//       in both directions
//   S5  identity + port propagation: setName/setPort on A reach B's cards
//       through the beacon cadence
//   S6  disable() teardown: A goes silent, status flips, and B's card decays
//       to the linked-but-offline row
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { createRequire } from 'module';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_PORT = 8201;
const CDP_PORT = 9301;
const CFG = '/tmp/lansync-cfg';
const SECRET = 'lansync-suite-secret-1';
const B_ID = 'dev-beta-headless-01';
const C_ID = 'dev-charlie-wrong-1';
const B_PORT = 47890, C_PORT = 47891;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? '  [' + String(detail).slice(0, 300) + ']' : ''}`); }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const poll = async (ms, step, fn) => {
  const dl = Date.now() + ms;
  let last = null;
  while (Date.now() < dl) {
    try { last = await fn(); } catch { }
    if (last) return last;
    await sleep(step);
  }
  return last;
};

// ---- headless peer: the REAL lansync.js against a stub store, child proc ----
// Written to /tmp at suite start: no repo clutter, and the module-level
// singletons (store/peers/seen/udp) stay independent per child process.
const PEER_SRC = `// headless Pigeonhole LAN-sync peer for test-lansync.mjs
const path = require('path');
const ROOT = process.argv[2];
const DEVICE_ID = process.argv[3];
const lansync = require(path.join(ROOT, 'main', 'lansync.js'));
const st = {
  sync: { deviceId: DEVICE_ID },
  settings: { theme: 'dark', updatedAt: 1 },
  workspaces: [], tabs: {}, history: {}, deleted: {}, nextWsNum: 1, mailBackups: []
};
const store = {
  state: st,
  encryptSecret: (s) => 'enc:' + s,
  decryptSecret: (s) => String(s == null ? '' : s).replace(/^enc:/, ''),
  getSharedPassword: () => null,
  save: () => {}, flushNow: () => {},
  onFlush: () => () => {},
  _renumber: () => { st.nextWsNum = st.workspaces.reduce((m, w) => Math.max(m, Number(String(w.id || '').replace('ws-', '')) || 0), 0) + 1; }
};
// CANNED cookies served by the STUB session for persist:ws-b1 (S4): one
// host-only, one dotted-domain with a far expiration, one httpOnly session
// cookie (no expirationDate) - REAL restoreSession must normalize the last
// one to ~180d so the login survives. Both captureSession (serialize) and
// restoreSession (normalize + set) run their REAL code against this stub.
const CANNED = [
  { name: 'ph_host', value: 'v-host-123', domain: 'example.com', path: '/', hostOnly: true, expirationDate: Date.now() / 1000 + 30 * 86400 },
  { name: 'ph_dom', value: 'v-dom-456', domain: '.example.com', path: '/', hostOnly: false, expirationDate: Date.now() / 1000 + 365 * 86400 },
  { name: 'ph_sess', value: 'v-sess-789', domain: '.example.com', path: '/', hostOnly: false, httpOnly: true }
];
const restored = [];
const stubSession = {
  cookies: {
    get: async () => CANNED,
    set: async (c) => { restored.push(JSON.parse(JSON.stringify(c))); },
    flushStore: (cb) => { try { cb(); } catch { } }
  },
  clearStorageData: async () => { },
  clearCache: async () => { }
};
lansync.init(store, () => { }, (p) => (p === 'persist:ws-b1' ? stubSession : null));
const enc = (o) => { try { process.stdout.write('PEER ' + JSON.stringify(o) + '\\n'); } catch { } };
let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString();
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let req; try { req = JSON.parse(line); } catch { continue; }
    handle(req);
  }
});
async function handle(req) {
  try {
    let data = null;
    switch (req.op) {
      case 'setup': {
        lansync.setPort(req.port);
        data = await lansync.setup({ passphrase: req.pass, deviceName: req.name });
        break;
      }
      case 'status': data = lansync.status(); break;
      case 'rename': {
        const w = st.workspaces[0];
        if (w) { w.name = req.name; w.updatedAt = Date.now(); }
        data = { ok: !!w, names: st.workspaces.map(x => x.name) };
        break;
      }
      case 'shrinkFirst': {
        // rename the first workspace AND drop every other one: makes the
        // receiver's full-REPLACE observable (a merge would keep the extra
        // workspaces; a replace must not)
        const w = st.workspaces[0];
        if (w) { w.name = req.name; w.updatedAt = Date.now(); }
        st.workspaces = w ? [w] : [];
        data = { ok: !!w, names: st.workspaces.map(x => x.name) };
        break;
      }
      case 'wsnames': data = st.workspaces.map(x => x.name); break;
      case 'deleted': data = Object.keys(st.deleted || {}); break;
      case 'linkedids': data = (st.settings.lanSync.links || []).map(l => l.id); break;
      case 'stageSessionSource': {
        // S4 source stage: exactly one workspace whose partition the stub
        // session serves; restore recorder emptied for a clean assert
        restored.length = 0;
        st.workspaces = [{ id: 'ws-b1', name: 'cookie-source', createdAt: Date.now(), updatedAt: Date.now() }];
        st.tabs = {}; st.history = {}; st.deleted = {}; st.nextWsNum = 2;
        data = { names: st.workspaces.map(x => x.name) };
        break;
      }
      case 'recordedSets': data = restored.map(r => JSON.parse(JSON.stringify(r))); break;
      case 'syncTo': data = await lansync.syncTo(req.target); break;
      case 'quit': enc({ id: req.id, ok: true, data: 'bye' }); process.exit(0);
      default: throw new Error('unknown op ' + req.op);
    }
    enc({ id: req.id, ok: true, data });
  } catch (e) {
    enc({ id: req.id, ok: false, error: String(e.message || e) });
  }
}
`;
const PEER_PATH = '/tmp/lansync-peer.cjs';

function spawnPeer(deviceId) {
  fs.writeFileSync(PEER_PATH, PEER_SRC);
  const proc = spawn(process.execPath, [PEER_PATH, ROOT, deviceId], { stdio: ['pipe', 'pipe', 'pipe'] });
  proc.stderr.on('data', () => { }); // lansync's console.error noise stays silent
  let buf = '';
  proc.stdout.on('data', (c) => { buf += c.toString(); });
  const waiters = [];
  const pump = () => {
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('PEER ')) continue;
      try {
        const msg = JSON.parse(line.slice(5));
        const w = waiters.find(x => x.id === msg.id);
        if (w) { waiters.splice(waiters.indexOf(w), 1); w.resolve(msg); }
      } catch { }
    }
  };
  const iv = setInterval(pump, 50);
  let reqN = 0;
  const cmd = (op, extra = {}) => new Promise((resolve, reject) => {
    const id = 'r' + (++reqN);
    waiters.push({ id, resolve, reject });
    proc.stdin.write(JSON.stringify({ id, op, ...extra }) + '\n');
    setTimeout(() => {
      const w = waiters.find(x => x.id === id);
      if (w) { waiters.splice(waiters.indexOf(w), 1); reject(new Error('peer timeout on ' + op)); }
    }, 60000).unref?.();
  });
  const quit = async () => { try { await cmd('quit'); } catch { } try { proc.kill('SIGKILL'); } catch { } };
  return { proc, cmd, quit, stopPump: () => clearInterval(iv) };
}

async function bootApp() {
  fs.rmSync(CFG, { recursive: true, force: true });
  const env = { ...process.env, PH_E2E: '1', PH_POOL_OFF: '1', PH_UPDATE_DELAY: '999999', PH_NO_TRAFFIC: '1', PH_APP_URL: `http://127.0.0.1:${APP_PORT}/index.html`, XDG_CONFIG_HOME: CFG, DISPLAY: process.env.DISPLAY || ':96', ELECTRON_ENABLE_LOGGING: '1' };
  const elec = spawn(path.join(ROOT, 'node_modules/electron/dist/electron'), [ROOT, '--serve-dev', `--remote-debugging-port=${CDP_PORT}`, '--no-sandbox', '--enable-unsafe-swiftshader'], { env, stdio: ['ignore', 'ignore', 'ignore'] });
  const t0 = Date.now();
  let browser = null;
  while (!browser) {
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`); }
    catch { if (Date.now() - t0 > 40000) throw new Error('electron never came up'); await new Promise(r => setTimeout(r, 400)); }
  }
  let page = null;
  while (!page) {
    for (const ctx of browser.contexts()) for (const p of ctx.pages()) if (p.url().startsWith(`http://127.0.0.1:${APP_PORT}`)) page = p;
    if (!page) await new Promise(r => setTimeout(r, 300));
  }
  await page.waitForTimeout(2200);
  return { browser, page, elec };
}

const lanStatus = () => window.pigeonhole.lan.status();

async function main() {
  // static server for the chrome page (same pattern as the e2e suites)
  const srv = http.createServer((q, r) => {
    let rel = decodeURIComponent((q.url || '/').split('?')[0]);
    if (rel === '/') rel = '/index.html';
    try { r.setHeader('content-type', MIME[path.extname(rel)] || 'text/html'); r.end(fs.readFileSync(path.join(ROOT, 'app', path.normalize(rel)))); }
    catch { r.statusCode = 404; r.end('nf'); }
  });
  await new Promise((res, rej) => { srv.once('error', rej); srv.listen(APP_PORT, '127.0.0.1', res); });

  const B = spawnPeer(B_ID);
  const C = spawnPeer(C_ID);
  let browser = null, elec = null;
  try {
    ({ browser, elec } = await bootApp());
    const page = browser.contexts()[0].pages().find(p => p.url().startsWith(`http://127.0.0.1:${APP_PORT}`));
    const ev = (fn, ...args) => page.evaluate(fn, ...args);

    console.log('\n== LN1. discovery ==');
    const sA = await ev((sec) => window.pigeonhole.lan.setup(sec, 'alpha-e2e'), SECRET);
    check('A setup: enabled', sA && sA.enabled === true, JSON.stringify(sA).slice(0, 120));
    check('A listening on 47888', sA && sA.listening === true && sA.port === 47888, sA && `${sA.listening}:${sA.port}`);
    const sB = await B.cmd('setup', { port: B_PORT, pass: SECRET, name: 'beta-headless' });
    check('B setup: enabled', sB.ok && sB.data && sB.data.enabled === true, JSON.stringify(sB).slice(0, 120));
    check('B listening on 47890', sB.ok && sB.data.listening === true && sB.data.port === B_PORT, sB.ok && `${sB.data.listening}:${sB.data.port}`);

    const betaCard = await poll(14000, 1000, async () => {
      const st = await ev(lanStatus);
      return (st.devices || []).find(d => d.name === 'beta-headless');
    });
    check('A discovers B via beacon', !!betaCard, JSON.stringify(betaCard).slice(0, 120));
    check('A device card carries B addr:port', !!betaCard && new RegExp(':' + B_PORT + '$').test(betaCard.addr || ''), betaCard && betaCard.addr);
    const alphaCard = await poll(14000, 1000, async () => {
      const r = await B.cmd('status');
      return r.ok && (r.data.devices || []).find(d => d.name === 'alpha-e2e');
    });
    check('B discovers A via beacon', !!alphaCard, JSON.stringify(alphaCard).slice(0, 120));
    const ALPHA_ID = alphaCard ? alphaCard.id : null;

    console.log('\n== AP. add-peer manual pairing, the POSITIVE path (Tailscale story) ==');
    {
      let addOk = null, addErr = null;
      try { addOk = await ev((a) => window.pigeonhole.lan.addPeer(a), '127.0.0.1:' + B_PORT); } catch (e) { addErr = String(e.message || e); }
      const d = addOk && (addOk.devices || []).find(x => x.id === B_ID);
      check('A add-peer(B addr) resolves with B card', !!d, addErr || JSON.stringify(d).slice(0, 120));
      const linked = await poll(10000, 800, async () => {
        const st = await ev(lanStatus);
        const x = (st.devices || []).find(y => y.id === B_ID);
        return x && x.linked === true ? x : null;
      });
      check('A: beta auto-linked via the add-peer hello', !!linked, JSON.stringify(linked).slice(0, 120));
      const bLinked = await poll(10000, 800, async () => {
        const r = await B.cmd('linkedids');
        return r.ok && (r.data || []).includes(ALPHA_ID) ? r.data : null;
      });
      check('B: alpha auto-linked symmetric (hello)', !!bLinked, JSON.stringify(bLinked));
    }

    console.log('\n== LK1/LK2. link (explicit + symmetric auto-link) ==');
    {
      const linked = await ev(([id, sec]) => window.pigeonhole.lan.link(id, sec), [B_ID, SECRET]);
      const d = linked && (linked.devices || []).find(x => x.id === B_ID);
      check('A: beta linked after explicit link', !!d && d.linked === true, JSON.stringify(d).slice(0, 120));
      const d2 = await poll(10000, 800, async () => {
        const st = await ev(lanStatus);
        const x = (st.devices || []).find(y => y.id === B_ID);
        return x && x.state === 'connected' ? x : null;
      });
      check('A: beta connected', !!d2, JSON.stringify(d2).slice(0, 120));
      const bLinked = await poll(10000, 800, async () => {
        const r = await B.cmd('linkedids');
        return r.ok && (r.data || []).includes(ALPHA_ID) ? r.data : null;
      });
      check('B: alpha auto-linked via hello', !!bLinked, JSON.stringify(bLinked));
      const bConn = await poll(10000, 800, async () => {
        const r = await B.cmd('status');
        const x = r.ok && (r.data.devices || []).find(y => y.name === 'alpha-e2e');
        return x && x.state === 'connected' ? x : null;
      });
      check('B: alpha connected', !!bConn, JSON.stringify(bConn).slice(0, 120));
    }

    console.log('\n== SY1. sync-to pushes the whole state ==');
    {
      const ws = await ev(async () => {
        const { refresh } = await import('/js/state.js');
        const w = await window.pigeonhole.workspaces.create({ name: 'alpha-origin' });
        await refresh();
        return w;
      });
      check('A creates workspace alpha-origin', !!ws && ws.name === 'alpha-origin', JSON.stringify(ws).slice(0, 120));
      const prePush = await ev(async () => (await window.pigeonhole.state()).workspaces.map(w => w.name));
      const push = await ev((id) => window.pigeonhole.lan.syncTo(id), B_ID).catch(e => ({ error: String(e.message || e) }));
      check('A syncTo(beta) resolves ok', push && push.ok === true, JSON.stringify(push).slice(0, 160));
      const same = await poll(15000, 1000, async () => {
        const r = await B.cmd('wsnames');
        const a = [...(prePush || [])].sort(), b = [...(r.data || [])].sort();
        return r.ok && a.length && JSON.stringify(a) === JSON.stringify(b) ? b : null;
      });
      check('B state matches the pushed whole state', !!same, JSON.stringify({ prePush, got: same }));
    }

    console.log('\n== SY2. sync-from pulls; full replace ==');
    {
      const ren = await B.cmd('shrinkFirst', { name: 'beta-renamed' });
      check('B shrinks to one renamed workspace', ren.ok && JSON.stringify(ren.data.names) === '["beta-renamed"]', JSON.stringify(ren.data));
      const pull = await ev((id) => window.pigeonhole.lan.syncFrom(id), B_ID).catch(e => ({ error: String(e.message || e) }));
      check('A syncFrom(beta) resolves ok', pull && pull.ok === true, JSON.stringify(pull).slice(0, 160));
      const names = await poll(15000, 1000, async () => {
        const s = await ev(async () => (await window.pigeonhole.state()).workspaces.map(w => w.name));
        return s.length === 1 && s[0] === 'beta-renamed' ? s : null;
      });
      check('A full-replaced with B\'s exact state', !!names, JSON.stringify(names));
    }

    console.log('\n== SY3. deletion travels as a tombstone ==');
    {
      const wsId = await ev(async () => {
        const s = await window.pigeonhole.state();
        return s.workspaces[0] ? s.workspaces[0].id : null;
      });
      await ev(async (id) => {
        const { refresh } = await import('/js/state.js');
        await window.pigeonhole.workspaces.remove(id);
        await refresh();
      }, wsId);
      // tombstones never reach the renderer (store.snapshot() omits `deleted`
      // by design), so the A-side proof is the list dropping the workspace;
      // the tombstone itself is proven on B below
      const gone = await poll(10000, 800, async () => {
        const s = await ev(async () => (await window.pigeonhole.state()).workspaces.map(w => w.id));
        return !s.includes(wsId) ? s : null;
      });
      check('A removed the workspace', !!gone, JSON.stringify(gone));
      const push = await ev((id) => window.pigeonhole.lan.syncTo(id), B_ID).catch(e => ({ error: String(e.message || e) }));
      check('A syncTo(beta) after removal ok', push && push.ok === true, JSON.stringify(push).slice(0, 160));
      const delB = await poll(15000, 1000, async () => {
        const r = await B.cmd('deleted');
        return r.ok && (r.data || []).includes(wsId) ? r.data : null;
      });
      check('B got the tombstone', !!delB, JSON.stringify(delB));
      const namesB = await poll(10000, 800, async () => {
        const r = await B.cmd('wsnames');
        return r.ok && r.data.length === 0 ? r.data : null;
      });
      check('B workspaces empty after tombstone sync', !!namesB, JSON.stringify(namesB));
    }

    console.log('\n== S4. session round-trip through REAL electron partitions ==');
    {
      await ev(() => { window.__syncEvents = []; window.pigeonhole.onEvent((e) => { try { window.__syncEvents.push(e); } catch { } }); });
      const staged = await B.cmd('stageSessionSource');
      check('B stages the cookie-source workspace', staged.ok && JSON.stringify(staged.data.names) === '["cookie-source"]', JSON.stringify(staged.data));
      const push = await B.cmd('syncTo', { target: ALPHA_ID });
      check('B syncTo(A) resolves ok', push.ok && push.data && push.data.ok === true, JSON.stringify(push).slice(0, 160));
      let merged = null, allMerged = [];
      try {
        merged = await poll(15000, 800, async () => {
          const evs = await ev(() => (window.__syncEvents || []).filter(x => x.type === 'sync-merged'));
          allMerged = evs;
          return evs.find(x => x.payload && x.payload.cookies === 3) || null;
        });
      } catch { }
      check('A restored 3 cookies into the live partition (sync-merged)', !!merged, JSON.stringify(allMerged).slice(0, 200));
      const names = await ev(async () => (await window.pigeonhole.state()).workspaces.map(w => w.name));
      check('A adopted exactly [cookie-source]', JSON.stringify(names) === '["cookie-source"]', JSON.stringify(names));
      const push2 = await ev((id) => window.pigeonhole.lan.syncTo(id), B_ID).catch(e => ({ error: String(e.message || e) }));
      check('A syncTo(B) captures the live partition ok', push2 && push2.ok === true, JSON.stringify(push2).slice(0, 160));
      const rec = await B.cmd('recordedSets');
      const sets = rec.ok ? rec.data : [];
      check('B recorded 3 cookie restores from A bundle', sets.length === 3, JSON.stringify(sets).slice(0, 220));
      const nowS = Date.now() / 1000;
      const host = sets.find(c => c.name === 'ph_host');
      check('host-only cookie restored host-only', !!host && host.domain === undefined && /^https:\/\/example\.com\/$/.test(host.url || ''), JSON.stringify(host));
      const dom = sets.find(c => c.name === 'ph_dom');
      check('domain cookie restored dotted + far expiration', !!dom && dom.domain === '.example.com' && dom.expirationDate > nowS + 360 * 86400, JSON.stringify(dom));
      const sess = sets.find(c => c.name === 'ph_sess');
      check('session cookie normalized to ~180d + httpOnly kept', !!sess && sess.httpOnly === true && sess.expirationDate > nowS + 179 * 86400 && sess.expirationDate < nowS + 181 * 86400, JSON.stringify(sess));
    }

    console.log('\n== NG1. wrong passphrase cannot pair ==');
    {
      const sC = await C.cmd('setup', { port: C_PORT, pass: 'charlie-wrong-secret-9', name: 'charlie-wrong' });
      check('C setup (different secret): enabled', sC.ok && sC.data.enabled === true, JSON.stringify(sC).slice(0, 120));
      let threw = null;
      try { await ev((a) => window.pigeonhole.lan.addPeer(a), `127.0.0.1:${C_PORT}`); } catch (e) { threw = String(e.message || e); }
      check('A add-peer(wrong secret) rejects', !!threw && /no Pigeonhole answered/.test(threw), threw);
      await sleep(4000); // a few of C's beacons arrive; they must stay opaque
      const devNames = await ev(async () => (await window.pigeonhole.lan.status()).devices.map(d => d.name));
      check("A never sees C's card", !devNames.includes('charlie-wrong'), JSON.stringify(devNames));
      let threw2 = null;
      try { await ev((id) => window.pigeonhole.lan.syncTo(id), C_ID); } catch (e) { threw2 = String(e.message || e); }
      check('A syncTo(C) throws device-not-connected', !!threw2 && /not connected/.test(threw2), threw2);
      const cnames = await C.cmd('wsnames');
      check('C state never touched', cnames.ok && cnames.data.length === 0, JSON.stringify(cnames.data));
    }

    console.log('\n== UP1. unlink is local and immediate ==');
    {
      const stU = await ev((id) => window.pigeonhole.lan.unlink(id), B_ID);
      const d = stU && (stU.devices || []).find(x => x.id === B_ID);
      check('A: beta unlinked', !!d && d.linked === false, JSON.stringify(d).slice(0, 120));
    }

    console.log('\n== S5. identity + port changes propagate through the beacon ==');
    {
      const stN = await ev((n) => window.pigeonhole.lan.setName(n), 'alpha-renamed');
      check('A setName resolves with the new device name', stN && stN.deviceName === 'alpha-renamed', JSON.stringify(stN).slice(0, 120));
      const renamed = await poll(16000, 1000, async () => {
        const r = await B.cmd('status');
        const x = r.ok && (r.data.devices || []).find(y => y.id === ALPHA_ID);
        return x && x.name === 'alpha-renamed' ? x : null;
      });
      check('B card shows the renamed device', !!renamed, JSON.stringify(renamed).slice(0, 120));
      const stP = await ev((p) => window.pigeonhole.lan.setPort(p), 47893);
      check('A setPort relistens on 47893', stP && stP.listening === true && stP.port === 47893, stP && (stP.listening + ':' + stP.port));
      const moved = await poll(22000, 1000, async () => {
        const r = await B.cmd('status');
        const x = r.ok && (r.data.devices || []).find(y => y.id === ALPHA_ID);
        return x && x.addr && x.addr.endsWith(':47893') ? x : null;
      });
      check('B card carries the new addr:port', !!moved, JSON.stringify(moved).slice(0, 120));
    }

    console.log('\n== S6. disable() tears everything down ==');
    {
      const stD = await ev(() => window.pigeonhole.lan.disable());
      check('A disable: disabled + not listening', stD && stD.enabled === false && stD.listening === false, JSON.stringify(stD).slice(0, 120));
      const quiet = await poll(45000, 1500, async () => {
        const r = await B.cmd('status');
        const x = r.ok && (r.data.devices || []).find(y => y.id === ALPHA_ID);
        return x && x.state === 'offline' && !x.addr ? x : null;
      });
      check('B card decays to linked-but-offline (beacons stopped)', !!quiet, JSON.stringify(quiet).slice(0, 120));
    }
  } catch (e) {
    fail++;
    console.log('  FATAL ' + (e && e.stack || e));
  } finally {
    try { await B.quit(); } catch { }
    try { await C.quit(); } catch { }
    try { B.stopPump(); C.stopPump(); } catch { }
    try { elec && elec.kill('SIGKILL'); } catch { }
    try { browser && browser.close(); } catch { }
    try { srv.close(); } catch { }
  }

  console.log(`\n==== lansync suite: ${pass} passed, ${fail} failed ====`);
  process.exit(fail ? 1 : 0);
}

main();
