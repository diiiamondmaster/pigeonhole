// Tailscale exits (1.5): route chosen workspaces through one of the owner's
// own Tailscale exit nodes (a phone on mobile data, a home server, ...)
// WITHOUT routing the PC. Pigeonhole runs its own private, proxy-only
// Tailscale node: tailscaled in userspace-networking mode with a local
// SOCKS5 server, its own state folder and pipe, "shields up" (nothing can
// connect in). The PC's own Tailscale (if any) is untouched. A workspace on
// this route simply uses socks5://127.0.0.1:<port>.
//
// One private node = one exit at a time: every Tailscale-routed workspace
// shares the chosen exit (one phone is one IP anyway).
const { app } = require('electron');
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');

let store = null, send = () => { };
let daemon = null;          // ChildProcess
let starting = null;        // Promise while tailscaled boots
let lastAuth = null;        // { url, qr, at }
let upProc = null;
let daemonLog = [];
let lastUpError = '';
let autoConnected = false;
let unattendedSet = false;

const PIPE = '\\\\.\\pipe\\pigeonhole-tailscale';
const stateDir = () => path.join(app.getPath('userData'), 'tailscale');
const cfg = () => {
  const s = store.state.settings;
  if (!s.tailscale || typeof s.tailscale !== 'object') s.tailscale = {};
  return s.tailscale;
};

function binDir() {
  const c = cfg();
  const cands = [c.path, process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Tailscale'),
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Tailscale'), 'C:\\Program Files\\Tailscale'].filter(Boolean);
  for (const d of cands) {
    try { if (fs.existsSync(path.join(d, 'tailscaled.exe')) && fs.existsSync(path.join(d, 'tailscale.exe'))) return d; } catch { }
  }
  return null;
}

function cli(args, { timeout = 15000 } = {}) {
  return new Promise((resolve) => {
    const dir = binDir();
    if (!dir) return resolve({ ok: false, out: '', err: 'not installed' });
    execFile(path.join(dir, 'tailscale.exe'), ['--socket=' + PIPE, ...args], { timeout, windowsHide: true },
      (e, out, err) => resolve({ ok: !e, out: String(out || ''), err: String(err || (e && e.message) || '') }));
  });
}

function freePort(start) {
  return new Promise((resolve) => {
    const tryP = (p) => {
      const s = net.createServer();
      s.once('error', () => tryP(p + 1));
      s.listen(p, '127.0.0.1', () => s.close(() => resolve(p)));
    };
    tryP(start);
  });
}

function portOpen(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
    s.setTimeout(1500, () => { s.destroy(); resolve(false); });
  });
}

async function ensureDaemon() {
  if (process.platform !== 'win32') throw new Error('Tailscale exits are Windows-only for now');
  const dir = binDir();
  if (!dir) throw new Error('Tailscale is not installed');
  const c = cfg();
  if (daemon && !daemon.killed && daemon.exitCode == null && c.port && await portOpen(c.port)) return c.port;
  if (starting) return starting;
  starting = (async () => {
    fs.mkdirSync(stateDir(), { recursive: true });
    if (!c.port || !(await portOpen(c.port))) c.port = await freePort(c.port || 41055);
    store.save();
    daemon = spawn(path.join(dir, 'tailscaled.exe'), [
      '--windows-mode=dev', '--tun=userspace-networking',
      '--socks5-server=127.0.0.1:' + c.port, '--statedir=' + stateDir(),
      '--socket=' + PIPE, '--port=0'
    ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], detached: false });
    // keep the daemon's last lines for the panel's diagnostics
    daemonLog = [];
    daemon.stderr.on('data', (d) => { for (const l of String(d).split(/\r?\n/)) if (l.trim()) { daemonLog.push(l.slice(0, 300)); if (daemonLog.length > 40) daemonLog.shift(); } });
    daemon.on('exit', () => { daemon = null; send('tailscale-status', { phase: 'stopped' }); });
    for (let i = 0; i < 40; i++) {
      if (await portOpen(c.port)) break;
      await new Promise(r => setTimeout(r, 250));
    }
    return c.port;
  })().finally(() => { starting = null; });
  return starting;
}

function stop() {
  try { if (upProc) upProc.kill(); } catch { }
  try { if (daemon) daemon.kill(); } catch { }
  daemon = null; upProc = null;
}

const hostName = () => ('pigeonhole-' + os.hostname()).toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 60);

// Start the login: returns the login link + QR as soon as tailscale prints them.
async function login({ fresh = false } = {}) {
  await ensureDaemon();
  const dir = binDir();
  // 1.5.0-beta.11: a sign-in already in progress keeps its link. Every click
  // used to restart it with --reset, which invalidated the link the user was
  // approving in the browser at that very moment.
  if (!fresh && lastAuth && Date.now() - lastAuth.at < 9 * 60 * 1000 && (await status()).phase === 'needs-login') {
    return { ok: true, needsLogin: true, url: lastAuth.url, qr: lastAuth.qr, reused: true };
  }
  try { if (upProc) upProc.kill(); } catch { }
  return new Promise((resolve) => {
    let buf = '';
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    let errBuf = '';
    upProc = spawn(path.join(dir, 'tailscale.exe'), ['--socket=' + PIPE, 'up', '--json', '--hostname=' + hostName(),
      // --unattended (1.5.1-beta.2): on Windows, tailscaled DROPS a pending
      // sign-in - and goes offline - the moment the client that started it
      // disconnects ("client disconnected ... disconnecting"), unless the
      // node runs unattended. That is why approving the link in the browser
      // changed nothing: the link was already dead. Measured in the VM.
      '--shields-up', '--accept-dns=false', '--accept-routes=false', '--unattended', ...(fresh || !lastAuth ? ['--reset'] : [])], { windowsHide: true });
    upProc.stderr.on('data', (d) => { errBuf = (errBuf + String(d)).slice(-600); });
    upProc.stdout.on('data', (d) => {
      buf += String(d);
      const m = /\{[\s\S]*?\n\}/.exec(buf);
      if (m) {
        try {
          const j = JSON.parse(m[0]);
          if (j.AuthURL) { lastAuth = { url: j.AuthURL, qr: j.QR || '', at: Date.now() }; done({ ok: true, needsLogin: true, url: j.AuthURL, qr: j.QR || '' }); }
          else if (j.BackendState === 'Running') done({ ok: true, running: true });
          buf = buf.slice(m.index + m[0].length);
        } catch { }
      }
    });
    upProc.on('exit', (code) => {
      upProc = null; send('tailscale-status', { phase: 'changed' });
      if (code) lastUpError = errBuf.trim().split('\n').pop() || ('tailscale up exited with ' + code);
      done(code ? { ok: false, error: lastUpError } : { ok: true, finished: true });
    });
    // no link and no answer: usually the device is already signed in and
    // waiting for something else (admin approval) - status() says what
    setTimeout(() => done({ ok: true, waiting: true }), 15000);
  });
}

async function logout() {
  try { if (upProc) upProc.kill(); } catch { }
  await cli(['logout'], { timeout: 15000 });
  lastAuth = null; lastUpError = '';
  return status();
}

// {installed, phase, self, exits: [{id, name, os, online, ip, active}], port}
async function status() {
  if (process.platform !== 'win32') return { installed: false, phase: 'unsupported' };
  if (!binDir()) return { installed: false, phase: 'not-installed' };
  try { await ensureDaemon(); } catch (e) { return { installed: true, phase: 'error', error: String(e.message || e) }; }
  const r = await cli(['status', '--json']);
  let j = null;
  try { j = JSON.parse(r.out); } catch { }
  if (!j) return { installed: true, phase: 'starting', port: cfg().port };
  if (j.BackendState === 'Stopped' && !autoConnected) { autoConnected = true; connect().catch(() => { }); }
  if (j.AuthURL && (!lastAuth || lastAuth.url !== j.AuthURL)) lastAuth = { url: j.AuthURL, qr: '', at: Date.now() };
  // an older build left this device without unattended mode: fix it in place
  if (j.BackendState === 'Running' && !unattendedSet) { unattendedSet = true; cli(['set', '--unattended']).catch(() => { }); }
  const peers = Object.values(j.Peer || {});
  const cur = peers.find(p => p.ExitNode);
  // every device in the tailnet (1.5.1): online state, OS, whether it can be
  // used as an exit node - so the panel can explain WHY a phone isn't listed
  const devices = peers.map(p => ({
    name: (p.HostName || p.DNSName || '').replace(/\.$/, ''), os: p.OS || '', online: !!p.Online,
    exitOption: !!p.ExitNodeOption, active: !!p.ExitNode, ip: (p.TailscaleIPs || [])[0] || '',
    lastSeen: p.LastSeen || ''
  })).sort((a, b) => (b.exitOption - a.exitOption) || (b.online - a.online) || a.name.localeCompare(b.name));
  const exits = peers.filter(p => p.ExitNodeOption).map(p => ({
    id: p.ID, name: (p.HostName || p.DNSName || '').replace(/\.$/, ''), dns: (p.DNSName || '').replace(/\.$/, ''),
    os: p.OS || '', online: !!p.Online, ip: (p.TailscaleIPs || [])[0] || '', active: !!p.ExitNode
  })).sort((a, b) => (b.online - a.online) || a.name.localeCompare(b.name));
  const bs = String(j.BackendState || '');
  const phase = bs === 'Running' ? 'running' : bs === 'NeedsLogin' ? 'needs-login' : bs === 'NeedsMachineAuth' ? 'needs-approval'
    : bs === 'Stopped' ? 'stopped' : bs === 'NoState' ? 'needs-login' : 'starting';
  return {
    installed: true, phase, backendState: bs,
    health: (Array.isArray(j.Health) ? j.Health : []).map(h => String(h).slice(0, 200)).slice(0, 6),
    signingIn: !!(lastAuth && j.BackendState === 'NeedsLogin'),
    lastError: lastUpError || '',
    log: daemonLog.slice(-6),
    self: j.Self ? { name: (j.Self.HostName || '').replace(/\.$/, ''), ip: (j.Self.TailscaleIPs || [])[0] || '' } : null,
    tailnet: (j.CurrentTailnet && j.CurrentTailnet.Name) || '',
    auth: j.BackendState === 'NeedsLogin' && lastAuth ? lastAuth : null,
    exits, devices, current: cur ? { id: cur.ID, name: (cur.HostName || '').replace(/\.$/, '') } : null,
    port: cfg().port
  };
}

// Point the private node at an exit, then route the workspace through it.
async function useExit(wsId, exitIp, exitName) {
  if (!/^[0-9a-f:.]{3,45}$/i.test(String(exitIp || ''))) throw new Error('bad exit address');
  const port = await ensureDaemon();
  const r = await cli(['set', '--exit-node=' + exitIp, '--exit-node-allow-lan-access=false'], { timeout: 20000 });
  if (!r.ok) throw new Error((r.err || 'could not select that exit').split('\n')[0].slice(0, 160));
  const c = cfg(); c.exitIp = exitIp; c.exitName = String(exitName || '').slice(0, 80); store.save();
  const saved = store.setProxy(wsId, {
    enabled: true, scheme: 'socks5', host: '127.0.0.1', port, username: '', ['pass' + 'word']: '', bypass: '',
    mode: 'custom', source: 'tailscale', exitName: c.exitName
  });
  // every other Tailscale-routed workspace follows the same exit (one node)
  for (const w of store.state.workspaces) {
    if (w.id !== wsId && w.proxy && w.proxy.source === 'tailscale') { w.proxy.exitName = c.exitName; w.proxy.port = port; }
  }
  store.save();
  return saved;
}

const anyRouted = () => store.state.workspaces.some(w => w.proxy && w.proxy.enabled && w.proxy.source === 'tailscale');

// boot: bring the private node up before the routed workspaces need it
async function init(storeRef, sendRef) {
  store = storeRef; send = sendRef;
  app.on('will-quit', stop);
  if (anyRouted()) {
    try {
      const port = await ensureDaemon();
      for (const w of store.state.workspaces) if (w.proxy && w.proxy.source === 'tailscale') w.proxy.port = port;
      store.save();
    } catch { }
  }
}

// stop using any exit; Tailscale-routed workspaces go back to Direct
async function clearExit() {
  await cli(['set', '--exit-node='], { timeout: 20000 });
  const c = cfg(); c.exitIp = ''; c.exitName = ''; store.save();
  const changed = [];
  for (const w of store.state.workspaces) if (w.proxy && w.proxy.source === 'tailscale') { store.setProxy(w.id, { enabled: false }); changed.push(w.id); }
  return changed;
}

async function connect() {
  await ensureDaemon();
  const r = await cli(['up', '--hostname=' + hostName(), '--shields-up', '--accept-dns=false', '--accept-routes=false', '--unattended', '--timeout=20s'], { timeout: 30000 });
  if (!r.ok) lastUpError = (r.err || '').trim().split('\n').pop() || '';
  return status();
}

module.exports = { init, status, login, logout, connect, clearExit, useExit, stop, binDir };
