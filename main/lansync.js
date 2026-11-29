// Pigeonhole LAN sync (beta.8): the whole app, on every device, over the
// network you're already on - no folder, no cloud, no server.
//
// Devices running Pigeonhole on the same network find each other (UDP
// broadcast on the LAN; manual pairing by address for virtual networks
// like Tailscale, where broadcast does not traverse) and speak a tiny
// TCP protocol of SEALED frames:
//
//   hello      -> both sides identify (device id, name, listen port);
//                 the shared passphrase seals every frame, so a peer
//                 without it cannot even handshake
//   manifest   -> per-workspace merge clocks, settings clock, tombstones
//   want       -> "send me these workspaces / settings, yours are newer"
//   ws         -> one workspace bundle (identity, vault secrets, tabs,
//                 history, mail backups - the same sealed-bundle core the
//                 file export uses)
//   settings   -> the settings half
//
// Merging is the SAME monotonic engine as before (per-workspace
// last-writer-wins + deletion tombstones in main/sync.js): an older peer
// can never roll a newer one back - if both sides think they're newer,
// the higher clock wins and the other side adopts it. Reconnects retry
// forever; every store change pushes a manifest to connected peers.
const net = require('net');
const dgram = require('dgram');
const os = require('os');
const syncCore = require('./sync');
const netwatch = require('./netwatch');

const DEFAULT_PORT = 47888;
// discovery beacon: multicast group + port. Multicast (not broadcast) is
// the load-bearing choice: every Pigeonhole on the machine/network that
// joins the group receives the beacon - including two instances on ONE
// computer (a plain broadcast would be delivered to only one binder of
// the shared port). Tailscale and friends do not carry multicast, which
// is exactly why manual pairing by address exists.
const MCAST_GROUP = '239.187.77.9';
const UDP_PORT = 47889;
const PUSH_DEBOUNCE_MS = 2500;
const RECONNECT_MS = 12000;
const BROADCAST_MS = 6000;
const FRAME_CAP = 96 * 1024 * 1024;

let store = null;
let send = () => { };
let sessionForPartition = () => null;

let server = null;
let udp = null;
let broadcastTimer = null;
let reconnectTimer = null;
let pushTimer = null;
let unhookFlush = null;

// deviceId -> { sock, name, addr, connectedAt, lastSeenAt, lastError, manifestAt }
const peers = new Map();

const cfg = () => {
  const s = store.state.settings;
  if (!s.lanSync || typeof s.lanSync !== 'object') s.lanSync = {};
  return s.lanSync;
};
const passphrase = () => store.decryptSecret(cfg().pass);
const enabled = () => !!(cfg().pass && passphrase());

// ---------- framing: [4-byte BE length][sealed JSON] ----------
function writeFrame(sock, obj) {
  if (process.env.PH_LANDEBUG) console.error('[lansync-dbg] write', obj.kind, 'to', sock.remotePort);
  const body = syncCore.seal(obj, passphrase());
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length, 0);
  sock.write(Buffer.concat([head, body]));
}

function makeReader(onFrame, onGarbage) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 4) {
      const len = buf.readUInt32BE(0);
      if (len > FRAME_CAP) { onGarbage(new Error('oversized frame')); return; }
      if (buf.length < 4 + len) return;
      const body = buf.subarray(4, 4 + len);
      buf = buf.subarray(4 + len);
      let obj;
      try {
        // auth: a frame that does not open under the shared passphrase
        // means this peer is not a member - drop the connection
        obj = syncCore.unseal(body, passphrase(), { any: true });
      } catch (e) { onGarbage(e); return; }
      onFrame(obj);
    }
  };
}

// ---------- protocol ----------
function helloPayload() {
  return { kind: 'hello', device: store.state.sync.deviceId, name: deviceName(), port: listenPort(), time: Date.now() };
}
function manifestPayload() {
  const st = store.state;
  const ws = {};
  for (const w of st.workspaces) ws[w.id] = w.updatedAt || w.createdAt || 0;
  return {
    kind: 'manifest', device: st.sync.deviceId, name: deviceName(), rev: st.sync.rev || 0,
    settingsAt: st.settings.updatedAt || 0,
    ws, deleted: { ...st.deleted }
  };
}

function onManifest(frame, sock) {
  const peer = peers.get(frame.device);
  if (peer) { peer.manifestAt = Date.now(); peer.name = frame.name || peer.name; }
  // 1. incoming tombstones: apply immediately (deletes workspaces whose
  //    local clock is older, remembers deletions we never saw)
  const tombs = frame.deleted || {};
  if (Object.keys(tombs).length) {
    syncCore.mergeBundle({ bundle: 'pigeonhole-sync', v: 1, workspaces: [], tabs: {}, history: {}, deleted: tombs });
  }
  // 2. what do we want from them?
  const st = store.state;
  const want = [];
  for (const [id, at] of Object.entries(frame.ws || {})) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,40}$/.test(id)) continue;
    const mine = st.workspaces.find(w => w.id === id);
    if (!mine) want.push(id);
    else if ((at || 0) > (mine.updatedAt || 0)) want.push(id);
  }
  const wantSettings = (frame.settingsAt || 0) > (st.settings.updatedAt || 0);
  if (want.length || wantSettings) {
    writeFrame(sock, { kind: 'want', wsIds: want, settings: wantSettings });
  }
}

function onWant(frame, sock) {
  for (const id of (frame.wsIds || [])) {
    if (!store.getWorkspace(id)) continue;
    const b = syncCore.buildBundle({ onlyWsId: id });
    delete b.settings;                    // per-ws frame: clocks ride with the ws
    writeFrame(sock, { kind: 'ws', bundle: b });
  }
  if (frame.settings) {
    writeFrame(sock, {
      kind: 'settings',
      settings: { ...store.state.settings, sharedPassword: store.getSharedPassword(), updatedAt: store.state.settings.updatedAt || 0 }
    });
  }
}

function onBundle(frame) {
  if (!frame.bundle || !Array.isArray(frame.bundle.workspaces)) return;
  const res = syncCore.mergeBundle({ ...frame.bundle, settings: frame.bundle.settings });
  if (res.changed) {
    send('state-changed', { reason: 'lan-merge', ...res });
    send('sync-merged', { ...res, peerName: frame.bundle.device || null });
  }
}
function onSettings(frame) {
  if (!frame.settings) return;
  const res = syncCore.mergeBundle({ bundle: 'pigeonhole-sync', v: 1, settings: frame.settings, workspaces: [], tabs: {}, history: {}, deleted: {} });
  if (res.changed) {
    send('state-changed', { reason: 'lan-merge', ...res });
    send('sync-merged', { ...res, peerName: frame.name || null });
  }
}

function handleFrame(obj, sock, remoteName) {
  switch (obj.kind) {
    case 'hello': {
      const myId = store.state.sync.deviceId;
      if (obj.device === myId) { sock.destroy(); return; }   // self
      // deterministic single connection: when BOTH sides dial each other
      // (discovery + manual pairing) exactly one connection must survive,
      // or the pair flaps forever and frames land on dead sockets. Rule
      // both sides compute identically: the socket DIALED BY the device
      // with the greater device id wins.
      const dialedByUs = !!sock._dialed;
      const wins = dialedByUs ? (myId > obj.device) : (obj.device > myId);
      if (!wins) { try { sock.destroy(); } catch { } return; }
      const p = peers.get(obj.device) || { sock: null, name: '', addr: '', connectedAt: 0, lastSeenAt: 0, lastError: null, manifestAt: 0 };
      if (p.sock && p.sock !== sock && !p.sock.destroyed) {
        try { p.sock.destroy(); } catch { }   // superseded by the winning connection
      }
      p.sock = sock;
      p.name = obj.name || 'Pigeonhole device';
      p.connectedAt = p.connectedAt || Date.now();
      p.lastSeenAt = Date.now();
      p.lastError = null;
      peers.set(obj.device, p);
      rememberPeer({ id: obj.device, name: p.name, addr: sockAddr(sock, obj.port) });
      send('lan-status', status());
      // answer with OUR hello (so the client side registers us too -
      // pushes and status need both sides known), then our manifest
      writeFrame(sock, helloPayload());
      writeFrame(sock, manifestPayload());
      break;
    }
    case 'manifest': onManifest(obj, sock); break;
    case 'want': onWant(obj, sock); break;
    case 'ws': onBundle(obj); break;
    case 'settings': onSettings(obj); break;
    default: break;
  }
}

// ---------- sockets ----------
const sockAddr = (sock, port) => `${sock.remoteAddress || ''}:${port || listenPort()}`;

function wireSocket(sock) {
  const DBG = process.env.PH_LANDEBUG;
  if (DBG) console.error('[lansync-dbg] wireSocket', sock.remoteAddress, sock.remotePort);
  sock.setKeepAlive(true, 30000);
  sock.on('error', (e) => { try { sock.destroy(); } catch { } void e; });
  sock.on('close', () => {
    for (const [id, p] of peers) {
      if (p.sock === sock) {
        p.sock = null; p.lastSeenAt = Date.now();
        p.lastError = 'disconnected';
        peers.set(id, p);
      }
    }
    send('lan-status', status());
  });
  const reader = makeReader((obj) => {
    if (DBG) console.error('[lansync-dbg] frame', obj.kind, 'from', sock.remotePort);
    try { handleFrame(obj, sock); }
    catch (e) { if (DBG) console.error('[lansync-dbg] handleFrame threw', e.message); peerFail(sock, e); try { sock.destroy(); } catch { } }
  }, (e) => {
    if (DBG) console.error('[lansync-dbg] bad frame from', sock.remotePort, e.message);
    peerFail(sock, e);
    try { sock.destroy(); } catch { }   // wrong passphrase / garbage: refuse
  });
  sock.on('data', (c) => { if (DBG) console.error('[lansync-dbg] data', c.length, 'bytes from', sock.remotePort); reader(c); });
}
function peerFail(sock, e) {
  for (const [id, p] of peers) {
    if (p.sock === sock) p.lastError = String(e.message || e).slice(0, 120);
  }
}

function startServer() {
  stopServer();
  let port = Number(cfg().port) || DEFAULT_PORT;
  server = net.createServer((sock) => wireSocket(sock));
  server.on('error', (e) => {
    console.error('[lansync] server error:', e.message);
    cfg().lastError = String(e.message || e);
    send('lan-status', status());
  });
  return new Promise((resolve) => {
    const tryListen = (p, attempt) => {
      server.once('error', retry);        // EADDRINUSE -> bump
      server.listen(p, '0.0.0.0', () => {
        server.off('error', retry);
        cfg().port = p;                   // the ACTUAL port (for discovery + UI)
        cfg().lastError = null;
        resolve(p);
      });
      function retry(e) {
        server.off('error', retry);
        if (e.code === 'EADDRINUSE' && attempt < 8 && p < 47898) tryListen(p + 2, attempt + 1);
        else { cfg().lastError = String(e.message || e); resolve(null); }
      }
    };
    tryListen(port, 0);
  });
}
function stopServer() {
  try { server && server.close(); } catch { }
  server = null;
}

// ---------- client: connect out to a known address ----------
function connectTo(addr) {
  return new Promise((resolve) => {
    const parts = String(addr).split(':');
    const host = parts[0];
    const port = Number(parts[1]);
    if (!host || !Number.isFinite(port) || port < 1 || port > 65535) return resolve(null);
    const sock = net.connect({ host, port, timeout: 6000 });
    sock._dialed = true;      // outbound: the tie-break needs to know who dialed
    let settled = false;
    const done = (r) => { if (!settled) { settled = true; resolve(r); } };
    sock.on('connect', () => {
      sock.setTimeout(0);
      wireSocket(sock);
      try { writeFrame(sock, helloPayload()); writeFrame(sock, manifestPayload()); } catch (e) { sock.destroy(); return done(null); }
      done(sock);
    });
    sock.on('timeout', () => { try { sock.destroy(); } catch { } done(null); });
    sock.on('error', (e) => {
      for (const [, p] of peers) if (p.sock === null && p.addr === addr) p.lastError = String(e.message || e).slice(0, 120);
      done(null);
    });
  });
}

async function reconnectLoop() {
  if (!enabled()) return;
  const known = new Set([...peers.keys()]);
  const targets = [];
  for (const p of (cfg().peers || [])) {
    if (!known.has(p.id) && p.addr) targets.push(p);
  }
  for (const t of targets) {
    if (Date.now() - (t.lastTryAt || 0) < RECONNECT_MS) continue;
    t.lastTryAt = Date.now();
    await connectTo(t.addr);
  }
}

// ---------- UDP discovery (real LANs; Tailscale uses manual pairing) ----------
function startDiscovery() {
  stopDiscovery();
  try {
    udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    udp.on('error', (e) => { console.error('[lansync] udp error:', e.message); });
    udp.on('message', (msg, rinfo) => {
      try {
        const m = syncCore.unseal(msg, passphrase(), { any: true });
        if (!m || m.device === store.state.sync.deviceId) return;
        rememberPeer({ id: m.device, name: m.name || '', addr: `${rinfo.address}:${m.port}` });
        // connect unless already talking to them
        if (!peers.get(m.device)?.sock) connectTo(`${rinfo.address}:${m.port}`);
      } catch { /* wrong passphrase or garbage: ignore */ }
    });
    udp.bind(UDP_PORT, () => {
      try {
        udp.addMembership(MCAST_GROUP);
        udp.setMulticastLoopback(true);   // same-machine instances must hear each other
        udp.setMulticastTTL(1);
        udp.setBroadcast(true);           // subnet broadcast as a fallback path
      } catch { }
    });
    broadcastTimer = setInterval(broadcast, BROADCAST_MS);
    broadcast();
  } catch (e) {
    console.error('[lansync] discovery off:', e.message);
  }
}
function broadcast() {
  if (!enabled() || !udp) return;
  const msg = syncCore.seal({ device: store.state.sync.deviceId, name: deviceName(), port: listenPort() }, passphrase());
  const targets = [MCAST_GROUP];
  for (const a of netwatch.addresses()) {
    if (!a.internal) targets.push(a.address.replace(/\.\d+$/, '.255'));
  }
  for (const t of targets) {
    try { udp.send(msg, UDP_PORT, t, () => { }); } catch { }
  }
}
function stopDiscovery() {
  try { udp && udp.close(); } catch { }
  udp = null;
  if (broadcastTimer) clearInterval(broadcastTimer);
  broadcastTimer = null;
}

// ---------- peers persisted for reconnect + display ----------
function rememberPeer({ id, name, addr }) {
  if (!id || id === store.state.sync.deviceId) return;
  const list = cfg().peers = Array.isArray(cfg().peers) ? cfg().peers : [];
  // a real identity replaces the manual placeholder pointing at the same
  // address (the placeholder would re-dial forever otherwise)
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].id !== id && list[i].addr && list[i].addr === addr && /^peer-/.test(list[i].id)) list.splice(i, 1);
  }
  let p = list.find(x => x.id === id);
  if (!p) { p = { id, name: '', addr: '', firstSeenAt: Date.now() }; list.push(p); }
  if (name) p.name = name;
  if (addr) p.addr = addr;
  p.lastSeenAt = Date.now();
}

// ---------- push on local change ----------
function pushSoon() {
  if (!enabled()) return;
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    for (const [, p] of peers) {
      if (p.sock && !p.sock.destroyed) {
        try { writeFrame(p.sock, manifestPayload()); } catch { }
      }
    }
  }, PUSH_DEBOUNCE_MS);
}

// ---------- public surface ----------
const deviceName = () => cfg().deviceName || ('Pigeonhole on ' + os.hostname());
const listenPort = () => Number(cfg().port) || DEFAULT_PORT;

function status() {
  const c = cfg();
  const peerList = (c.peers || []).map(p => {
    const live = peers.get(p.id);
    return {
      id: p.id, name: live?.name || p.name || 'Unknown device', addr: p.addr,
      state: live?.sock && !live.sock.destroyed ? 'connected' : (p.lastSeenAt ? 'seen' : 'pending'),
      lastSeenAt: live?.lastSeenAt || p.lastSeenAt || 0,
      lastError: live?.lastError || null,
      manifestAt: live?.manifestAt || 0
    };
  });
  // include connected peers not yet in the persisted list
  for (const [id, p] of peers) {
    if (!peerList.some(x => x.id === id)) {
      peerList.push({ id, name: p.name, addr: p.addr, state: 'connected', lastSeenAt: p.lastSeenAt, lastError: p.lastError, manifestAt: p.manifestAt });
    }
  }
  return {
    enabled: enabled(), passphraseSet: enabled(),
    deviceId: store.state.sync.deviceId, deviceName: deviceName(),
    port: listenPort(), listening: !!(server && server.listening),
    addresses: netwatch.addresses().map(a => ({ address: a.address, name: a.name, tailscale: a.tailscale, virtual: a.virtual })),
    peers: peerList, lastError: c.lastError || null,
    churn: netwatch.changedRecently()
  };
}

async function start() {
  if (!enabled()) return status();
  await startServer();
  startDiscovery();
  if (reconnectTimer) clearInterval(reconnectTimer);
  reconnectTimer = setInterval(reconnectLoop, RECONNECT_MS);
  return status();
}
function stop() {
  stopServer();
  stopDiscovery();
  if (reconnectTimer) clearInterval(reconnectTimer);
  reconnectTimer = null;
  for (const [, p] of peers) { try { p.sock && p.sock.destroy(); } catch { } }
  peers.clear();
  send('lan-status', status());
}

function setup({ passphrase, deviceName: name }) {
  if (typeof passphrase !== 'string' || passphrase.length < 4) throw new Error('passphrase too short (4+ chars)');
  cfg().pass = store.encryptSecret(passphrase);
  if (name) cfg().deviceName = String(name).slice(0, 40);
  cfg().peers = Array.isArray(cfg().peers) ? cfg().peers : [];
  store.save();
  return start();
}
function disable() {
  stop();
  cfg().pass = null;
  store.save();
  return status();
}
function setDeviceName(name) {
  cfg().deviceName = String(name || '').slice(0, 40);
  store.save();
  return status();
}
function setPort(port) {
  const p = Math.max(1024, Math.min(65535, Number(port) || DEFAULT_PORT));
  cfg().port = p;
  store.save();
  return start();
}
async function addPeer(addr) {
  const m = /^([a-zA-Z0-9._-]+):(\d{1,5})$/.exec(String(addr || '').trim());
  if (!m) throw new Error('address must look like host:port (e.g. 100.84.12.9:47888)');
  const clean = `${m[1]}:${m[2]}`;
  const p = { id: 'peer-' + Buffer.from(clean).toString('hex').slice(0, 12), name: clean, addr: clean, firstSeenAt: Date.now(), manual: true, lastSeenAt: 0 };
  const list = cfg().peers = Array.isArray(cfg().peers) ? cfg().peers : [];
  if (!list.some(x => x.addr === clean)) list.push(p);
  store.save();
  await connectTo(clean);
  return status();
}
function removePeer(id) {
  const list = cfg().peers || [];
  const i = list.findIndex(x => x.id === id);
  if (i >= 0) list.splice(i, 1);
  const live = peers.get(id);
  if (live) { try { live.sock && live.sock.destroy(); } catch { } peers.delete(id); }
  store.save();
  return status();
}
async function syncNow() {
  await reconnectLoop();
  for (const [, p] of peers) {
    if (p.sock && !p.sock.destroyed) {
      try { writeFrame(p.sock, manifestPayload()); } catch { }
    }
  }
  return status();
}

function init(storeRef, sendRef, sessionForPartitionRef) {
  store = storeRef;
  send = sendRef;
  sessionForPartition = sessionForPartitionRef;
  // the bundle core (seal/build/merge) keeps its own store reference -
  // initialize it from here so lansync works even when driven directly
  // (the headless test peer does exactly that)
  syncCore.init(storeRef, sendRef, sessionForPartitionRef);
  const s = store.state.settings;
  // normalize + migrate: beta.7's folder sync passphrase carries over
  if (!s.lanSync || typeof s.lanSync !== 'object') s.lanSync = {};
  if (!s.lanSync.pass && s.sync && s.sync.pass) {
    s.lanSync.pass = s.sync.pass;
    if (s.sync.enabled) delete s.sync.enabled;
  }
  if (s.sync) delete s.sync.enabled;
  if (unhookFlush) unhookFlush();
  unhookFlush = store.onFlush(pushSoon);
  if (enabled()) start();
}

module.exports = { init, start, stop, setup, disable, status, setDeviceName, setPort, addPeer, removePeer, syncNow };
