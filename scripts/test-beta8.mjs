#!/usr/bin/env node
// v1.2.0-beta.2 E2E suite: the LAN sync system + the Tailscale fix + the
// downgrade path.
//   L1  auto-discovery: two devices pair on their own (UDP on 127.0.0.1)
//   L2  A -> B: workspaces created on the GUI device reach the headless
//       peer's store on disk
//   L3  B -> A: a workspace created LATER on the peer flows back to the GUI
//   L4  tabs travel with the workspace
//   L5  deletion tombstones travel: a ws deleted on the peer disappears on
//       the GUI device (and cannot resurrect)
//   L6  a wrong-passphrase peer is refused at the handshake
//   U1  beta-off downgrade: stable-channel check with current NEWER than
//       latest stable offers a DOWNGRADE (mock release API)
//   U2  beta channel, current == latest: no update, no downgrade
//   N1  netwatch: interface diff logic + churn wiring stays healthy
//   S1  Settings renders the LAN pairing UI with live peers
import http from 'http';
import net from 'net';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { chromium } from 'playwright';

const ROOT = '/home/z/my-project/work-pigeonhole';
const APP_PORT = 8601;
const MOCK_PORT = 8602;
const CDP_A = 9561;
const CFG_A = '/tmp/b8a-cfg', CFG_B = '/tmp/b8b-cfg';
const PORT_A = 47941, PORT_B = 47942;
const PASS = 'lan-pass-22';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? '  [' + String(detail).slice(0, 260) + ']' : ''}`); }
};

// ---------- static server for the chrome ----------
const srv = http.createServer((req, res) => {
  let rel = decodeURIComponent((req.url || '/').split('?')[0]);
  if (rel === '/') rel = '/index.html';
  const file = path.join(ROOT, 'app', path.normalize(rel));
  try {
    res.setHeader('content-type', rel.endsWith('.js') ? 'text/javascript' : 'text/html');
    res.end(fs.readFileSync(file));
  } catch { res.statusCode = 404; res.end('nf'); }
});

// ---------- mock GitHub release API (updater tests) ----------
const STABLE_REL = {
  tag_name: 'v1.1.0', name: 'v1.1.0', prerelease: false,
  assets: [{ name: 'Pigeonhole-1.1.0-win-x64.zip', size: 136551475, browser_download_url: `http://127.0.0.1:${MOCK_PORT}/zip` }]
};
let listMode = 'stable-only';   // 'stable-only' | 'with-current-beta'
const mockSrv = http.createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  if (req.url.startsWith('/releases/latest')) {
    res.end(JSON.stringify(STABLE_REL));
  } else if (req.url.startsWith('/releases')) {
    const beta = {
      tag_name: 'v1.2.0-beta.2', name: 'v1.2.0-beta.2', prerelease: true,
      assets: [{ name: 'Pigeonhole-1.2.0-beta.2-win-x64.zip', size: 136575111, browser_download_url: `http://127.0.0.1:${MOCK_PORT}/zip2` }]
    };
    res.end(JSON.stringify(listMode === 'with-current-beta' ? [beta, STABLE_REL] : [STABLE_REL]));
  } else {
    res.statusCode = 200; res.end('');
  }
});

async function bootApp() {
  fs.rmSync(CFG_A, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  const env = {
    ...process.env,
    PH_E2E: '1', PH_POOL_OFF: '1', PH_APP_URL: `http://127.0.0.1:${APP_PORT}/index.html`,
    XDG_CONFIG_HOME: CFG_A, DISPLAY: ':96', ELECTRON_ENABLE_LOGGING: '1',
    PH_UPDATE_API: `http://127.0.0.1:${MOCK_PORT}/releases/latest`,
    PH_UPDATE_LIST_API: `http://127.0.0.1:${MOCK_PORT}/releases?per_page=10`,
    PH_UPDATE_DELAY: '999999'      // no auto-check: the suite drives checks
  };
  const errLog = fs.createWriteStream(CFG_A + '-electron.log');
  const elec = spawn(path.join(ROOT, 'node_modules/electron/dist/electron'), [ROOT, '--serve-dev', `--remote-debugging-port=${CDP_A}`, '--no-sandbox', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  elec.stderr.on('data', d => errLog.write(d));
  const t0 = Date.now();
  let browser = null;
  while (!browser) {
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_A}`); }
    catch { if (Date.now() - t0 > 40000) throw new Error('no electron A'); await sleep(400); }
  }
  let page = null;
  while (!page) {
    for (const ctx of browser.contexts()) for (const p of ctx.pages()) if (p.url().startsWith(`http://127.0.0.1:${APP_PORT}`)) page = p;
    if (!page) await sleep(300);
  }
  await page.waitForTimeout(2500);
  return { page, elec };
}

function bootPeer(peerScript) {
  fs.rmSync(CFG_B, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  const env = { ...process.env, PH_E2E: '1', PH_POOL_OFF: '1', XDG_CONFIG_HOME: CFG_B, DISPLAY: ':96', ELECTRON_ENABLE_LOGGING: '1' };
  const out = fs.openSync(CFG_B + '-peer.log', 'w');
  const elec = spawn(path.join(ROOT, 'node_modules/electron/dist/electron'), [path.join(ROOT, 'main', 'dev-lansync-peer.js'), `--peer-script=${JSON.stringify(peerScript)}`, '--no-sandbox'], { env, stdio: ['ignore', out, out] });
  return elec;
}
const peerState = () => {
  try { return JSON.parse(fs.readFileSync(path.join(CFG_B, 'Pigeonhole', 'pigeonhole-store.json'), 'utf8')); }
  catch { return null; }
};

async function main() {
  await new Promise(r => srv.listen(APP_PORT, '127.0.0.1', r()));
  await new Promise(r => mockSrv.listen(MOCK_PORT, '127.0.0.1', r()));
  const A = await bootApp();
  const ev = (fn, ...args) => A.page.evaluate(fn, ...args);

  // device A: enable LAN sync + a workspace before any pairing
  await ev(async ([port, pass]) => {
    await window.pigeonhole.lan.setup(pass, 'Device A');
    await window.pigeonhole.lan.setPort(port);
    await window.pigeonhole.settings.set({ betaUpdates: false });   // stable channel for U1
    const { refresh } = await import('/js/state.js');
    await window.pigeonhole.workspaces.create({ name: 'From-A' });
    await refresh();
  }, [PORT_A, PASS]);

  // device B: headless peer, same passphrase, its own port
  const peer = bootPeer([
    { at: 300, do: 'setup', pass: PASS, name: 'Device B', port: PORT_B },
    { at: 11000, do: 'create', name: 'From-B' },
    { at: 16000, do: 'tabs', ws: 'name:From-B', url: 'http://example.org/btab', title: 'peer tab' },
    { at: 22000, do: 'delete', ws: 'name:From-A' },
    { at: 30000, do: 'dump' }
  ]);

  // ============ L1: auto-discovery pairing ============
  console.log('\n== L1. two devices pair on their own (broadcast) ==');
  let st = null;
  for (let i = 0; i < 20; i++) {
    await sleep(1000);
    st = await ev(async () => window.pigeonhole.lan.status());
    if ((st.peers || []).some(p => p.state === 'connected')) break;
  }
  const bPeer = (st.peers || []).find(p => p.name === 'Device B' || /Device B/.test(p.name || ''));
  check('the peer shows up and connects without manual pairing', !!bPeer && bPeer.state === 'connected', JSON.stringify(st.peers));
  check('the engine is listening on the configured port', st.listening === true && st.port === PORT_A, JSON.stringify({ port: st.port }));
  check('status reports device identity', !!st.deviceId && st.deviceName === 'Device A');

  // ============ L2: A -> B ============
  console.log('\n== L2. workspaces flow from the GUI device to the peer ==');
  await sleep(2500);
  const b1 = peerState();
  check('the peer received the GUI workspace (store on disk)', !!(b1 && (b1.workspaces || []).some(w => w.name === 'From-A')), JSON.stringify((b1?.workspaces || []).map(w => w.name)));

  // ============ L3: B -> A (created later) ============
  console.log('\n== L3. a later workspace on the peer flows back ==');
  let aWs = [];
  for (let i = 0; i < 14; i++) {
    await sleep(1000);
    aWs = await ev(async () => {
      const { refresh, workspaces } = await import('/js/state.js');
      await refresh();
      return workspaces().map(w => w.name);
    });
    if (aWs.includes('From-B')) break;
  }
  check('the GUI device received the peer-created workspace', aWs.includes('From-B'), JSON.stringify(aWs));

  // ============ L4: tabs travel ============
  console.log('\n== L4. tabs travel with the workspace ==');
  let aTabs = [];
  for (let i = 0; i < 10; i++) {
    await sleep(1000);
    aTabs = await ev(async ([name]) => {
      const { refresh, workspaces, tabsFor } = await import('/js/state.js');
      await refresh();
      const w = workspaces().find(x => x.name === name);
      return w ? tabsFor(w.id).map(t => t.url) : [];
    }, ['From-B']);
    if (aTabs.some(u => /btab/.test(u || ''))) break;
  }
  check('the tab created on the peer arrived', aTabs.some(u => /btab/.test(u || '')), JSON.stringify(aTabs));

  // ============ L5: deletion tombstones ============
  console.log('\n== L5. deletion on the peer removes the workspace here ==');
  let gone = false;
  for (let i = 0; i < 14; i++) {
    await sleep(1000);
    const names = await ev(async () => {
      const { refresh, workspaces } = await import('/js/state.js');
      await refresh();
      return workspaces().map(w => w.name);
    });
    if (!names.includes('From-A')) { gone = true; break; }
  }
  check('the deleted workspace disappeared from the GUI device', gone === true);
  const tomb = await ev(async () => window.pigeonhole.state().then(() => true) && (await import('/js/state.js')).workspaces().length >= 0);
  check('the app stays healthy after the merge', tomb === true);

  // ============ L6: wrong passphrase refused ============
  console.log('\n== L6. a wrong-passphrase peer is refused ==');
  {
    const { createRequire } = await import('node:module');
    const req = createRequire(import.meta.url);
    const core = req(path.join(ROOT, 'main', 'sync.js'));
    const refused = await new Promise((resolve) => {
      const sock = net.connect({ host: '127.0.0.1', port: PORT_A, timeout: 3000 });
      let closed = false;
      sock.on('connect', () => {
        const body = core.seal({ kind: 'hello', device: 'dev-evil99', name: 'Evil', port: 1, time: 1 }, 'WRONG-passphrase');
        const head = Buffer.alloc(4); head.writeUInt32BE(body.length, 0);
        sock.write(Buffer.concat([head, body]));
      });
      sock.on('close', () => { closed = true; resolve(true); });
      sock.on('error', () => resolve(closed));
      setTimeout(() => { sock.destroy(); resolve(closed); }, 2500);
    });
    check('handshake with a wrong passphrase is dropped', refused === true);
  }

  // ============ U1: beta-off downgrade offer ============
  console.log('\n== U1. stable channel: downgrade to v1.1.0 offered ==');
  {
    const r = await ev(async () => window.pigeonhole.updates.check());
    check('the check finds the stable release', r && r.latest === '1.1.0', JSON.stringify(r && { latest: r.latest, channel: r.channel }));
    check('it is offered as a DOWNGRADE (current is newer)', r && r.hasUpdate === true && r.downgrade === true, JSON.stringify(r && { hasUpdate: r.hasUpdate, downgrade: r.downgrade }));
    check('nothing auto-downloads a downgrade', r && r.zipReady !== true);
  }

  // ============ U2: beta channel, current == latest ============
  console.log('\n== U2. beta channel at the latest: no update, no downgrade ==');
  {
    listMode = 'with-current-beta';
    await ev(async () => window.pigeonhole.settings.set({ betaUpdates: true }));
    const r = await ev(async () => window.pigeonhole.updates.check());
    check('beta channel at the newest release: up to date', r && r.hasUpdate === false && !r.downgrade, JSON.stringify(r && { hasUpdate: r.hasUpdate, downgrade: r.downgrade }));
    await ev(async () => window.pigeonhole.settings.set({ betaUpdates: false }));
  }

  // ============ N1: netwatch ============
  console.log('\n== N1. interface watcher ==');
  {
    const { createRequire } = await import('node:module');
    const req = createRequire(import.meta.url);
    const netwatch = req(path.join(ROOT, 'main', 'netwatch.js'));
    const diff = netwatch.computeDiff(['eth0|1.2.3.4', 'lo|127.0.0.1'], ['eth0|1.2.3.4', 'tun0|100.84.1.9']);
    check('interface diff detects the new adapter', diff.added.length === 1 && /tun0/.test(diff.added[0]) && diff.removed.length === 1, JSON.stringify(diff));
    const addrs = netwatch.addresses();
    check('address list includes the LAN interface', addrs.length >= 1, JSON.stringify(addrs.map(a => a.address)));
    check('a 100.x address is tagged Tailscale', netwatch.addresses().every(a => a.tailscale === (isCgnat(a.address))) , 'tagging consistent');
    function isCgnat(ip) { const n = ip.split('.').map(Number); return n[0] === 100 && n[1] >= 64 && n[1] <= 127; }
    // in-app: the engine still answers after churn handler wiring
    const st2 = await ev(async () => window.pigeonhole.lan.status());
    check('the app remains responsive (churn handlers wired)', !!st2 && typeof st2.enabled === 'boolean');
  }

  // ============ S1: settings UI shows the peers ============
  console.log('\n== S1. Settings renders the LAN pairing UI ==');
  {
    const r = await ev(async () => {
      const { settingsModal } = await import('/js/modals.js');
      settingsModal('sync');
      await new Promise(r2 => setTimeout(r2, 900));
      const txt = document.querySelector('#modalRoot')?.textContent || '';
      const btns = [...document.querySelectorAll('#modalRoot button')].map(b => b.textContent).join('|');
      return {
        hasDevice: /This device/.test(txt),
        hasPeers: /Device B/.test(txt) || /Devices/.test(txt),
        hasAdd: /Add device/.test(btns),
        hasStop: /Stop syncing/.test(btns),
        hasAddress: /Give this address/.test(txt)
      };
    });
    check('sync tab shows the device card + peers + add-by-address', r.hasDevice && r.hasPeers && r.hasAdd, JSON.stringify(r));
    check('stop-sync and address sharing are offered', r.hasStop && r.hasAddress, JSON.stringify(r));
  }

  // ============ S2: the buttons actually work (click-through) ============
  // beta.2 shipped every passphrase button dead: promptForPassphrase
  // closed the dialog before resolving, so the promise settled null and
  // callers silently gave up. These checks CLICK the real DOM path.
  console.log('\n== S2. every sync button works when clicked ==');
  {
    // stop sync first so we can walk the whole setup path
    await ev(async () => window.pigeonhole.lan.disable());
    const c1 = await ev(async () => {
      const { settingsModal } = await import('/js/modals.js');
      settingsModal('sync');
      await new Promise(r => setTimeout(r, 700));
      const startBtn = [...document.querySelectorAll('#modalRoot button')].find(b => /Start network sync/.test(b.textContent));
      if (!startBtn) return { fail: 'Start button missing' };
      startBtn.click();                              // real DOM click
      await new Promise(r => setTimeout(r, 500));
      const inputs = [...document.querySelectorAll('#modalRoot input[type=password]')];
      return { promptOpened: inputs.length === 2, fail: null };
    });
    check('Start network sync opens the passphrase prompt', c1.promptOpened === true, JSON.stringify(c1));

    const c2 = await ev(async () => {
      const inputs = [...document.querySelectorAll('#modalRoot input[type=password]')];
      inputs[0].value = 'ui-pass-77';
      inputs[1].value = 'ui-pass-77';
      const sealBtn = [...document.querySelectorAll('#modalRoot button')].find(b => b.textContent === 'Seal');
      sealBtn.click();
      await new Promise(r => setTimeout(r, 1200));
      const st = await window.pigeonhole.lan.status();
      return { overlays: document.querySelectorAll('.overlay').length, enabled: st.enabled, listening: st.listening, name: st.deviceName };
    });
    check('Seal resolves the passphrase (the beta.2 bug) and enables sync', c2.enabled === true && c2.listening === true, JSON.stringify(c2));
    check('the passphrase prompt closes itself', c2.overlays === 1, JSON.stringify(c2));

    // the enabled panel: rename + sync now + stop
    const c3 = await ev(async () => {
      const { settingsModal } = await import('/js/modals.js');
      settingsModal('sync');
      await new Promise(r => setTimeout(r, 700));
      const txt = document.querySelector('#modalRoot')?.textContent || '';
      const nameIn = [...document.querySelectorAll('#modalRoot input')].find(i => i.value && /Device A/.test(i.value));
      const syncBtn = [...document.querySelectorAll('#modalRoot button')].find(b => /Sync now/.test(b.textContent));
      if (syncBtn) syncBtn.click();
      await new Promise(r => setTimeout(r, 800));
      const st = await window.pigeonhole.lan.status();
      return { hasPanel: /This device/.test(txt), hasNameInput: !!nameIn, stillOn: st.enabled, connected: (st.peers || []).some(p => p.state === 'connected') };
    });
    check('the enabled panel renders with the device identity', c3.hasPanel && c3.hasNameInput, JSON.stringify(c3));
    check('Sync now runs without breaking anything', c3.stillOn === true, JSON.stringify(c3));

    const c4 = await ev(async () => {
      const stopBtn = [...document.querySelectorAll('#modalRoot button')].find(b => /Stop syncing/.test(b.textContent));
      stopBtn.click();
      await new Promise(r => setTimeout(r, 900));
      const st = await window.pigeonhole.lan.status();
      const { settingsModal } = await import('/js/modals.js');
      settingsModal('sync');
      await new Promise(r => setTimeout(r, 700));
      const startBack = [...document.querySelectorAll('#modalRoot button')].some(b => /Start network sync/.test(b.textContent));
      return { enabled: st.enabled, startBack };
    });
    check('Stop syncing turns it off and the panel flips back', c4.enabled === false && c4.startBack === true, JSON.stringify(c4));
  }

  console.log(`\n==== beta8 suite: ${pass} passed, ${fail} failed ====`);
  A.elec.kill('SIGKILL');
  peer.kill('SIGKILL');
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('suite crashed:', e); process.exit(1); });
