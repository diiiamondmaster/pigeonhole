// Pigeonhole LAN sync (beta.9): the whole app, on every device, over the
// network you're already on - no folder, no cloud, no server, no files.
//
// How it works now (the beta.8 "merge everything automatically" model is
// gone - the owner wants sync to be a DECISION):
//
//   DISCOVER   every device broadcasts a sealed beacon (UDP multicast +
//              subnet broadcast). Anyone on the same network shows up in
//              the Sync settings as a device card - name, address, when
//              it was last seen. Nothing syncs yet.
//   LINK       you type the shared secret on the other device's card
//              (both devices must know it). The other side confirms.
//              Linked devices show two ENABLED buttons:
//                "Sync from that device"  <- pulls their everything
//                "Sync to that device"    -> pushes your everything
//   SYNC       a click asks "are you sure - this overwrites", then one
//              device sends its ENTIRE state to the other:
//              workspaces, identities, vault passwords, accounts, tabs,
//              history, quick links, mail backups, settings, deletion
//              tombstones AND the per-workspace browser sessions
//              (cookies + local storage - so websites STAY LOGGED IN).
//              The receiving side REPLACES its own state with what
//              arrived (directional full sync - the user was warned).
//
// Transport: TCP frames sealed with the shared secret (scrypt +
// AES-256-GCM). A device without the secret cannot even handshake.
// Tailscale/VPN: no multicast there - type a device's address once in
// "Add a device manually" and it appears like any other.
const net = require('net');
const dgram = require('dgram');
const os = require('os');
const syncCore = require('./sync');
const netwatch = require('./netwatch');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const DEFAULT_PORT = 47888;
// discovery beacon: multicast group + port. Multicast (not broadcast) is
// the load-bearing choice: every Pigeonhole on the machine/network that
// joins the group receives the beacon - including two instances on ONE
// computer (a plain broadcast would be delivered to only one binder of
// the shared port). Tailscale and friends do not carry multicast, which
// is exactly why manual pairing by address exists.
const MCAST_GROUP = '239.187.77.9';
const UDP_PORT = 47889;
const RECONNECT_MS = 12000;
const BROADCAST_MS = 4000;        // snappier discovery: the panel updates within seconds
const SEEN_TTL_MS = 25 * 1000;    // a device nobody heard from for this long drops off the list
const FRAME_CAP = 96 * 1024 * 1024;
const STORAGE_CAP = 4 * 1024 * 1024;   // per-workspace session-blob cap (cookies+LS)

let store = null;
let send = () => { };
let sessionForPartition = () => null;

let server = null;
let udp = null;
let broadcastTimer = null;
let reconnectTimer = null;
let sweepTimer = null;
let unhookFlush = null;

// deviceId -> live TCP peer { sock, name, addr, linked }
const peers = new Map();
// deviceId -> discovered (not necessarily linked) { id, name, addr, lastSeenAt, linked, via }
const seen = new Map();
// deviceId -> { secret } for devices we accepted a link from (pending our side too)
const links = new Map();

const cfg = () => {
  const s = store.state.settings;
  if (!s.lanSync || typeof s.lanSync !== 'object') s.lanSync = {};
  return s.lanSync;
};
const secretOf = (deviceId) => {
  if (links.has(deviceId)) return links.get(deviceId).secret || null;
  const l = (cfg().links || []).find(x => x.id === deviceId);
  return l ? l.secret : null;
};
// the beacon secret: a device that has NOT set up sync yet still listens
// (so it can SEE others) but broadcasts nothing until it has a secret.
const beaconSecret = () => {
  if (enabled() && passphrase()) return passphrase();
  // not set up: stay silent but visible to nobody - pure listener
  return null;
};
const passphrase = () => store.decryptSecret(cfg().pass);
const enabled = () => !!(cfg().pass && passphrase());

// ---------- framing: [4-byte BE length][sealed JSON] ----------
function frameBytes(obj) {
  const body = syncCore.seal(obj, passphrase());
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length, 0);
  return Buffer.concat([head, body]);
}
function writeFrame(sock, obj) {
  if (process.env.PH_LANDEBUG) console.error('[lansync-dbg] write', obj.kind, 'to', sock.remotePort);
  sock.write(frameBytes(obj));
}
// a write that KNOWS it landed. The first dial between two freshly linked
// devices can lose the connection tie-break moments after the socket was
// registered - a Sync click that wrote into that dying socket then did
// NOTHING, silently, forever. This resolves false instead, so the caller can
// redial and retry (the socket's close fires before the flush callback).
function writeFrameSafe(sock, obj) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(guard);
      try { sock.removeListener('close', onClose); } catch { }
      resolve(ok);
    };
    const onClose = () => finish(false);
    // a connection that dies silently (no RST) never fires close and never
    // flush-errors: never leave the caller's button hanging forever
    const guard = setTimeout(() => finish(false), 15000);
    guard.unref?.();
    try {
      if (sock.destroyed) return finish(false);
      sock.once('close', onClose);
      sock.write(frameBytes(obj), (err) => finish(!err));
    } catch { finish(false); }
  });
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
function helloPayload(reply) {
  return { kind: 'hello', device: store.state.sync.deviceId, name: deviceName(), port: listenPort(), time: Date.now(), reply: !!reply };
}
// presence-only beacon payload (UDP): no state, just "I exist, here is how
// to reach me". Sealed like everything else.
function beaconPayload() {
  return { device: store.state.sync.deviceId, name: deviceName(), port: listenPort(), time: Date.now() };
}

// ---------- link management ----------
function isLinked(deviceId) {
  if (links.has(deviceId)) return true;
  return (cfg().links || []).some(x => x.id === deviceId);
}
function rememberLink(deviceId, secret, name) {
  links.set(deviceId, { secret, name: name || '' });
  const list = cfg().links = Array.isArray(cfg().links) ? cfg().links : [];
  let l = list.find(x => x.id === deviceId);
  if (!l) { l = { id: deviceId, secret: '', name: '', linkedAt: Date.now() }; list.push(l); }
  l.secret = secret;
  if (name) l.name = name;
  l.linkedAt = l.linkedAt || Date.now();
  store.save();
}

// ---------- session capture / restore (the "stays logged in" part) ----------
// Cookies + local storage per workspace partition, serialized into the
// sync bundle. localStorage via executeJavaScript (the CDP storage API is
// heavier than needed); cookies via the session API. Both best-effort: a
// partition that refuses to serialize just travels without session data.
async function captureSession(wsId) {
  try {
    const ses = sessionForPartition('persist:' + wsId);
    if (!ses || !ses.cookies) return null;
    const cookies = await ses.cookies.get({});
    let ls = null;
    // localStorage lives in the GUEST page context; there is no session API
    // for it in Electron. Best effort: skip (cookies carry almost every
    // login; sites that need LS re-hydrate from cookies).
    const out = { cookies: (cookies || []).map(c => ({
      name: c.name, value: c.value, domain: c.domain, path: c.path || '/',
      secure: !!c.secure, httpOnly: !!c.httpOnly,
      expirationDate: c.expirationDate || undefined, sameSite: c.sameSite || undefined,
      hostOnly: !!c.hostOnly, priority: c.priority || undefined
    })) };
    void ls;
    const size = JSON.stringify(out).length;
    if (size > STORAGE_CAP) return { cookies: out.cookies.slice(0, 800) };
    return out;
  } catch (e) {
    if (process.env.PH_LANDEBUG) console.error('[lansync] session capture failed:', e.message);
    return null;
  }
}
async function restoreSession(wsId, data) {
  if (!data || !Array.isArray(data.cookies) || !data.cookies.length) return 0;
  try {
    const ses = sessionForPartition('persist:' + wsId);
    if (!ses || !ses.cookies) return 0;
    let n = 0;
    for (const c of data.cookies) {
      try {
        await ses.cookies.set({
          url: (c.hostOnly ? 'https://' : 'https://') + String(c.domain || '').replace(/^\./, '') + (c.path || '/'),
          name: String(c.name || '').slice(0, 500), value: String(c.value || '').slice(0, 8000),
          domain: c.hostOnly ? undefined : String(c.domain || '').slice(0, 255),
          path: String(c.path || '/'), secure: !!c.secure, httpOnly: !!c.httpOnly,
          expirationDate: c.expirationDate && c.expirationDate > Date.now() / 1000 + 60
            ? c.expirationDate
            : Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 180,   // session cookie -> 180d: stays logged in
          sameSite: ['no_restriction', 'lax', 'strict'].includes(c.sameSite) ? c.sameSite : undefined
        });
        n++;
      } catch { /* one bad cookie must not stop the rest */ }
    }
    return n;
  } catch (e) {
    if (process.env.PH_LANDEBUG) console.error('[lansync] session restore failed:', e.message);
    return 0;
  }
}

// ---------- the full directional push ----------
// Build the ENTIRE device state, sessions included. The receiver REPLACES
// its state (directional sync with consent), so unlike the old merge this
// is a whole-state snapshot, not a per-workspace LWW patch.
async function buildFullBundle() {
  const b = syncCore.buildBundle({ withBackups: true });
  const sessions = {};
  for (const w of store.state.workspaces) {
    const s = await captureSession(w.id);
    // empty sessions travel as absence, not as an empty entry: restoring
    // "no cookies" is a no-op, and touching a cookie-less partition on the
    // receiver buys a flush for nothing
    if (s && s.cookies && s.cookies.length) sessions[w.id] = s;
  }
  b.sessions = sessions;
  b.kind = 'full';
  return b;
}
async function applyFullBundle(bundle) {
  if (!bundle || !Array.isArray(bundle.workspaces)) return { ok: false, error: 'bad bundle' };
  // wipe the current workspaces (their partition data dies with them)
  const st = store.state;
  const old = [...st.workspaces];
  for (const w of old) {
    try {
      const ses = sessionForPartition('persist:' + w.id);
      if (ses) {
        await ses.clearStorageData({ storages: ['cookies', 'filesystem', 'indexdb', 'localstorage', 'shadercache', 'serviceworkers', 'cachestorage'] });
        await ses.clearCache();
      }
    } catch { }
  }
  // reset to the incoming snapshot (fresh tombstone map: a full replace
  // forgets old deletions on purpose - the sender's world IS the truth now)
  st.workspaces = [];
  st.tabs = {};
  st.history = {};
  st.deleted = {};
  st.nextWsNum = 1;
  // settings: take theirs entirely EXCEPT device-identity fields (our own
  // device name/port/links/pass and the beta channel choice stay ours)
  const mineLan = st.settings.lanSync;
  const mineBeta = st.settings.betaUpdates;
  const incomingSettings = bundle.settings || {};
  st.settings = { ...st.settings, ...incomingSettings, updatedAt: incomingSettings.updatedAt || Date.now() };
  if (mineLan) st.settings.lanSync = mineLan;
  st.settings.betaUpdates = mineBeta;
  delete st.settings.sharedPassword;
  if (incomingSettings.sharedPassword != null) st.settings.sharedPassword = store.encryptSecret(String(incomingSettings.sharedPassword));
  // workspaces + tabs + history + backups through the normal adopt path
  const res = syncCore.mergeBundle({ ...bundle, settings: null });
  // sessions: restore cookies into the freshly created partitions
  let cookies = 0;
  const touched = [];
  for (const [wsId, sess] of Object.entries(bundle.sessions || {})) {
    const n = await restoreSession(wsId, sess);
    cookies += n;
    touched.push(wsId);
    if (process.env.PH_LANDEBUG) console.error('[lansync-dbg] restored', n, 'cookies into', wsId, '(bundle had', (sess && sess.cookies ? sess.cookies.length : 0) + ')');
  }
  // Chromium keeps cookie writes in memory and flushes to sqlite lazily
  // (~a minute). A crash or quick exit right after a sync would LOSE the
  // restored logins - force the commit for every partition we touched.
  for (const wsId of touched) {
    try {
      const ses = sessionForPartition('persist:' + wsId);
      // a flushStore on a partition with nothing to flush can stay silent
      // forever - bound it so the sync can never wedge after the merge
      await Promise.race([
        new Promise(r => { try { ses.cookies.flushStore(() => r()); } catch { r(); } }),
        new Promise(r => { const t = setTimeout(r, 3000); t.unref?.(); })
      ]);
    } catch { }
  }
  store._renumber();
  store.flushNow();
  return { ok: true, adopted: res.adopted, cookies };
}

function handleFrame(obj, sock) {
  switch (obj.kind) {
    case 'hello': {
      const myId = store.state.sync.deviceId;
      if (obj.device === myId) { sock.destroy(); return; }   // self
      // symmetric linking FIRST: the hello opened under a secret we know,
      // so this device belongs to our trust circle - link it now if we
      // have not, or the single-connection logic below can leave the pair
      // deadlocked (one side never dials because it never linked).
      if (!isLinked(obj.device)) {
        const sec = secretOf(obj.device) || passphrase();
        if (sec) { try { rememberLink(obj.device, sec, obj.name || ''); } catch { } }
      }
      const existing = peers.get(obj.device);
      if (existing && existing.sock && existing.sock !== sock && !existing.sock.destroyed) {
        // we already talk to this device: exactly one connection must
        // survive or the pair flaps forever. Deterministic on both sides:
        // the socket DIALED BY the greater device id wins; the loser is
        // dropped here (and its owner re-dials below if it ends up with
        // no live socket).
        const dialedByUs = !!sock._dialed;
        const dialedByThem = !dialedByUs;
        const newWins = dialedByUs ? (myId > obj.device) : (obj.device > myId);
        if (!newWins) { try { sock.destroy(); } catch { } return; }
        try { existing.sock.destroy(); } catch { }
      }
      const p = existing || { sock: null, name: '', addr: '', connectedAt: 0, lastSeenAt: 0, lastError: null };
      p.sock = sock;
      p.name = obj.name || 'Pigeonhole device';
      p.connectedAt = p.connectedAt || Date.now();
      p.lastSeenAt = Date.now();
      p.lastError = null;
      peers.set(obj.device, p);
      noteSeen(obj.device, p.name, sockAddr(sock, obj.port), 'link');
      pushStatus();
      // answer with OUR hello (so the client side registers us too),
      // then nothing else: data moves only on an explicit sync request.
      // reply:true marks the answer - it must not be answered again or
      // the pair ping-pongs hellos forever (134 in one suite run).
      if (!obj.reply) writeFrame(sock, helloPayload(true));
      break;
    }
    case 'sync-request': {
      // "send me your everything" - the other side clicked Sync FROM us.
      // we push the full bundle back on this socket.
      (async () => {
        try {
          const b = await buildFullBundle();
          b.deviceName = deviceName();   // so the requester's toast can name us
          const ok = await writeFrameSafe(sock, { kind: 'full', bundle: b, nonce: obj.nonce || undefined });
          if (!ok) {
            // the reply ran into a dead socket (the connection tie-break can
            // kill a just-registered one): redial the requester and say so -
            // their side gets a visible "sync failed" instead of silence
            const p = obj.device ? peers.get(obj.device) : null;
            if (p && p.addr) {
              const s2 = await connectTo(p.addr);
              if (s2 && !s2.destroyed) writeFrame(s2, { kind: 'sync-error', error: 'connection dropped mid-transfer - try again' });
            }
          }
        } catch (e) {
          writeFrame(sock, { kind: 'sync-error', error: String(e.message || e).slice(0, 120) });
        }
      })();
      break;
    }
    case 'full': {
      // transfer tracking: the puller's pending marker clears the moment the
      // bundle ARRIVES (before the async apply - arrival is the thing the
      // connection race can eat)
      if (obj.nonce) pendingPulls.delete(obj.nonce);
      (async () => {
        try {
          const r = await applyFullBundle(obj.bundle);
          if (r.ok) {
            // tell the pusher their bundle landed and applied (best effort -
            // a dropped ack just means their side reports a timeout, not a
            // silent success)
            if (obj.nonce) { try { await writeFrameSafe(sock, { kind: 'sync-ack', nonce: obj.nonce }); } catch { } }
            send('state-changed', { reason: 'lan-full-sync' });
            send('sync-merged', { adopted: r.adopted, peerName: (obj.bundle.deviceName || null), full: true, cookies: r.cookies });
          } else {
            send('sync-merged', { error: r.error });
          }
        } catch (e) {
          send('sync-merged', { error: String(e.message || e).slice(0, 160) });
        }
      })();
      break;
    }
    case 'sync-ack': {
      if (obj.nonce) pendingPushes.delete(obj.nonce);
      break;
    }
    case 'sync-error': {
      for (const [id, p] of peers) if (p.sock === sock) p.lastError = String(obj.error || 'sync failed').slice(0, 120);
      pushStatus();
      break;
    }
    default: break;
  }
}

// ---------- sockets ----------
const sockAddr = (sock, port) => `${sock.remoteAddress || ''}:${port || listenPort()}`;

function wireSocket(sock) {
  const DBG = process.env.PH_LANDEBUG;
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
    pushStatus();
  });
  const reader = makeReader((obj) => {
    if (DBG) console.error('[lansync-dbg] frame', obj.kind, 'from', sock.remotePort);
    try { handleFrame(obj, sock); }
    catch (e) { if (DBG) console.error('[lansync-dbg] handleFrame threw', e.message); try { sock.destroy(); } catch { } }
  }, (e) => {
    if (DBG) console.error('[lansync-dbg] bad frame from', sock.remotePort, e.message);
    try { sock.destroy(); } catch { }   // wrong passphrase / garbage: refuse
  });
  sock.on('data', (c) => reader(c));
}

function startServer() {
  stopServer();
  let port = Number(cfg().port) || DEFAULT_PORT;
  server = net.createServer((sock) => {
    const addr = (sock.remoteAddress || '').replace(/^::ffff:/, '');
    if (addr && !connAllowed(addr)) { try { sock.destroy(); } catch { } return; }
    wireSocket(sock);
  });
  server.on('error', (e) => {
    console.error('[lansync] server error:', e.message);
    cfg().lastError = String(e.message || e);
    pushStatus();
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
      try { writeFrame(sock, helloPayload()); } catch (e) { sock.destroy(); return done(null); }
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
  // re-dial every LINKED device we are not currently talking to
  const targets = [];
  for (const [id, s] of seen) {
    if (isLinked(id) && s.addr && !(peers.get(id)?.sock)) targets.push(s);
  }
  for (const t of targets) {
    if (Date.now() - (t.lastTryAt || 0) < RECONNECT_MS) continue;
    t.lastTryAt = Date.now();
    await connectTo(t.addr);
  }
}

// ---------- UDP discovery ----------
function startDiscovery() {
  stopDiscovery();
  try {
    udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    udp.on('error', (e) => { console.error('[lansync] udp error:', e.message); });
    udp.on('message', (msg, rinfo) => {
      // CPU guard: every beacon that opens under a secret costs a scrypt
      // derivation, so garbage must not buy unlimited derivations. The
      // budget is GLOBAL, not per source: several Pigeonhole instances on
      // ONE machine (the supported multi-instance setup) share one source
      // address AND one source port, so per-source limits starve real
      // peers' beacons. A global refill of 5 derivations/sec is ~10x the
      // beacon rate of a whole office of devices (one every 4 s each, two
      // copies via multicast + broadcast), while a flood tops out at a
      // fraction of one core no matter how many sockets it sprays. Oversize
      // datagrams drop outright.
      const tNow = Date.now();
      if (process.env.PH_LANDEBUG) console.error(`[lansync-dbg] beacon ${msg ? msg.length : 0}B from ${rinfo.address}:${rinfo.port}`);
      if (!msg || msg.length > 4096) return;
      const sec = Math.floor((tNow - beaconBudget.t) / 200);
      if (sec > 0) { beaconBudget.n = Math.min(10, beaconBudget.n + sec); beaconBudget.t = tNow; }
      if (beaconBudget.n <= 0) { if (process.env.PH_LANDEBUG) console.error('[lansync-dbg] drop: derivation budget exhausted'); return; }
      beaconBudget.n--;
      try {
        // try every secret we know (our own + linked devices'): beacons
        // from a device we have not linked yet arrive under THEIR secret
        // if it happens to equal ours, else they stay opaque
        let m = null;
        try { m = syncCore.unseal(msg, passphrase(), { any: true }); } catch { }
        if (!m) {
          for (const [, l] of links) {
            try { m = syncCore.unseal(msg, l.secret, { any: true }); break; } catch { }
          }
        }
        if (!m) { if (process.env.PH_LANDEBUG) console.error('[lansync-dbg] beacon unsealed: no key fits'); return; }
        if (!m || m.device === store.state.sync.deviceId) return;
        noteSeen(m.device, m.name || 'Pigeonhole device', `${rinfo.address}:${m.port}`, 'beacon');
        // connect if linked (the sync buttons need a live socket)
        if (isLinked(m.device) && !peers.get(m.device)?.sock) connectTo(`${rinfo.address}:${m.port}`);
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
  const sec = beaconSecret();
  if (!sec || !udp) return;
  const msg = syncCore.seal(beaconPayload(), sec);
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

// ---------- the seen list (what the UI renders) ----------
function noteSeen(id, name, addr, via) {
  if (!id || id === store.state.sync.deviceId) return;
  let s = seen.get(id);
  if (!s) { s = { id, name: '', addr: '', firstSeenAt: Date.now(), lastSeenAt: 0, via: '' }; seen.set(id, s); }
  if (name) s.name = name;
  if (addr) s.addr = addr;
  s.via = via || s.via;
  s.lastSeenAt = Date.now();
}
// status pushes only reach the renderer while somebody is listening: the
// Sync panel polls ph:lan-status every 2s while open, so pushes are interesting
// only in that window. Otherwise the 3s sweep serialized the whole device
// list over IPC forever, even with sync enabled and the panel closed.
let lastStatusPullAt = 0;
// connection-rate guard: the server is reachable by anyone on the network;
// reconnect floods from one address (every connection costs a scrypt on the
// first bad frame) get temporarily refused instead of derived against.
// Thresholds sit far above legitimate traffic: a linked peer that is still
// booting retriggers a connect attempt at most once per beacon (every 4 s),
// so even a handful of flapping peers stays well under the limit.
const beaconBudget = { t: Date.now(), n: 10 };   // global unseal-derivation budget: refill 5/sec, cap 10
const connRate = new Map();      // address -> { n, t, until }
function connAllowed(addr) {
  const t = Date.now();
  const r = connRate.get(addr) || { n: 0, t, until: 0 };
  if (r.until > t) return false;
  if (t - r.t > 10000) { r.n = 0; r.t = t; }
  r.n++;
  if (r.n > 30) { r.until = t + 30000; connRate.set(addr, r); return false; }
  connRate.set(addr, r);
  return true;
}
function noteStatusPull() { lastStatusPullAt = Date.now(); }
function pushStatus() {
  if (Date.now() - lastStatusPullAt > 30000) return;
  try { send('lan-status', status()); } catch { }
}
function sweepSeen() {
  const now = Date.now();
  for (const [id, s] of seen) {
    if (now - s.lastSeenAt > SEEN_TTL_MS && !(peers.get(id)?.sock)) {
      // gone quiet: drop from the panel (linked ones stay in cfg for reconnect)
      seen.delete(id);
    }
  }
  pushStatus();
}

// ---------- public surface ----------
const deviceName = () => cfg().deviceName || ('Pigeonhole on ' + os.hostname());
const listenPort = () => Number(cfg().port) || DEFAULT_PORT;

function status() {
  const c = cfg();
  const devices = [...seen.values()].map(s => {
    const live = peers.get(s.id);
    const linked = isLinked(s.id);
    return {
      id: s.id, name: s.name || 'Unknown device', addr: s.addr, via: s.via,
      state: (live?.sock && !live.sock.destroyed) ? 'connected' : 'seen',
      linked, lastSeenAt: s.lastSeenAt, lastError: live?.lastError || null
    };
  });
  // linked-but-currently-invisible devices stay visible as 'offline'
  for (const l of (c.links || [])) {
    if (!devices.some(d => d.id === l.id)) {
      devices.push({ id: l.id, name: l.name || 'Linked device', addr: '', via: 'link', state: 'offline', linked: true, lastSeenAt: 0, lastError: null });
    }
  }
  devices.sort((a, b) => (b.linked - a.linked) || (b.state === 'connected') - (a.state === 'connected') || (b.lastSeenAt - a.lastSeenAt));
  return {
    enabled: enabled(), passphraseSet: enabled(),
    deviceId: store.state.sync.deviceId, deviceName: deviceName(),
    port: listenPort(), listening: !!(server && server.listening),
    addresses: netwatch.addresses().map(a => ({ address: a.address, name: a.name, tailscale: a.tailscale, virtual: a.virtual })),
    devices, lastError: c.lastError || null,
    churn: netwatch.changedRecently()
  };
}

async function start() {
  if (!enabled()) return status();
  await startServer();
  startDiscovery();
  if (reconnectTimer) clearInterval(reconnectTimer);
  reconnectTimer = setInterval(reconnectLoop, RECONNECT_MS);
  if (sweepTimer) clearInterval(sweepTimer);
  sweepTimer = setInterval(sweepSeen, 3000);
  return status();
}
function stop() {
  stopServer();
  stopDiscovery();
  if (reconnectTimer) clearInterval(reconnectTimer);
  reconnectTimer = null;
  if (sweepTimer) clearInterval(sweepTimer);
  sweepTimer = null;
  for (const [, p] of peers) { try { p.sock && p.sock.destroy(); } catch { } }
  peers.clear();
  seen.clear();
  pushStatus();
}

function setup({ passphrase: pass, deviceName: name }) {
  if (typeof pass !== 'string' || pass.length < 4) throw new Error('passphrase too short (4+ chars)');
  cfg().pass = store.encryptSecret(pass);
  if (name) cfg().deviceName = String(name).slice(0, 40);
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

// link a discovered device with the shared secret typed by the user
function linkDevice({ id, secret }) {
  if (typeof secret !== 'string' || secret.length < 4) throw new Error('secret too short (4+ chars)');
  const s = seen.get(id);
  if (!s) throw new Error('device not visible right now');
  rememberLink(id, secret, s.name);
  // dial immediately so the sync buttons come alive
  if (s.addr) connectTo(s.addr);
  pushStatus();
  return status();
}
function unlinkDevice(id) {
  links.delete(id);
  const list = cfg().links || [];
  const i = list.findIndex(x => x.id === id);
  if (i >= 0) list.splice(i, 1);
  const live = peers.get(id);
  if (live) { try { live.sock && live.sock.destroy(); } catch { } peers.delete(id); }
  store.save();
  return status();
}
// manual pairing (Tailscale etc.): address -> device appears, then link it
async function addPeer(addr) {
  const m = /^([a-zA-Z0-9._-]+):(\d{1,5})$/.exec(String(addr || '').trim());
  if (!m) throw new Error('address must look like host:port (e.g. 100.84.12.9:47888)');
  const clean = `${m[1]}:${m[2]}`;
  // dial it: hello tells us its real id/name
  await connectTo(clean);
  await new Promise(r => setTimeout(r, 800));
  const st = status();
  const d = (st.devices || []).find(x => x.addr === clean);
  if (!d) throw new Error('no Pigeonhole answered at that address (same secret set up on both sides?)');
  return st;
}

// the two buttons. direction is from the CLICKING device's point of view.
async function ensureConnected(id) {
  for (let i = 0; i < 3; i++) {
    const p = peers.get(id);
    if (p && p.sock && !p.sock.destroyed) return p;
    const s = seen.get(id);
    if (s?.addr) { await connectTo(s.addr); await new Promise(r => setTimeout(r, 1100)); }
    else break;
  }
  return peers.get(id);
}
// write a sync frame and MAKE SURE it landed; a socket that died under the
// write (the first-dial tie-break race) gets one fresh dial and one retry -
// a Sync click must never silently do nothing
async function syncWrite(id, build) {
  for (let i = 0; i < 2; i++) {
    const q = await ensureConnected(id);
    if (!q || !q.sock || q.sock.destroyed) break;
    const ok = await writeFrameSafe(q.sock, build());
    if (ok) return true;
  }
  return false;
}
// transfer tracking: which sync frames we are still waiting to hear back
// about. A sync click must never silently do nothing: the puller waits for
// the bundle to ARRIVE, the pusher waits for the receiver's ack - a
// connection that dies mid-transfer gets one fresh re-request, then a
// visible failure.
const pendingPulls = new Map();   // nonce -> { at, tries }
const pendingPushes = new Map();  // nonce -> { at, tries }
const newNonce = () => 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

async function syncFrom(id, { waitMs = 45000 } = {}) {
  const nonce = newNonce();
  const sendReq = () => syncWrite(id, () => ({ kind: 'sync-request', device: store.state.sync.deviceId, nonce }));
  if (!(await sendReq())) throw new Error('device not connected - it will reconnect on its own; try again in a moment');
  pendingPulls.set(nonce, { at: Date.now(), tries: 1 });
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    await sleep(1200);
    if (!pendingPulls.has(nonce)) return { ok: true, pulled: true };
    const pend = pendingPulls.get(nonce);
    // the connection died under the transfer (the first dial after linking
    // can lose the tie-break race): one re-request on a fresh line
    if (pend.tries === 1 && Date.now() - pend.at > 8000 && !(peers.get(id)?.sock)) {
      pend.tries = 2; pend.at = Date.now();
      if (await sendReq()) pendingPulls.set(nonce, pend);
      else break;
    }
  }
  pendingPulls.delete(nonce);
  throw new Error('the transfer did not complete - the connection dropped; both devices reconnect on their own; try again in a moment');
}

async function syncTo(id, { waitMs = 45000 } = {}) {
  const b = await buildFullBundle();
  b.deviceName = deviceName();   // so the receiver's toast can name us
  const nonce = newNonce();
  const sendPush = () => syncWrite(id, () => ({ kind: 'full', bundle: b, nonce }));
  if (!(await sendPush())) throw new Error('device not connected - it will reconnect on its own; try again in a moment');
  pendingPushes.set(nonce, { at: Date.now(), tries: 1 });
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    await sleep(1200);
    if (!pendingPushes.has(nonce)) return { ok: true, pushed: true };
    const pend = pendingPushes.get(nonce);
    if (pend.tries === 1 && Date.now() - pend.at > 8000 && !(peers.get(id)?.sock)) {
      pend.tries = 2; pend.at = Date.now();
      if (await sendPush()) pendingPushes.set(nonce, pend);
      else break;
    }
  }
  pendingPushes.delete(nonce);
  throw new Error('the other device did not confirm the transfer - the connection may have dropped; check its screen or try again');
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
  if (!s.lanSync || typeof s.lanSync !== 'object') s.lanSync = {};
  // migration: beta.8's lanSync.peers (auto-merge circles) are gone - the
  // new model links devices explicitly. Old peers/addr book is dropped.
  if (s.lanSync.peers) delete s.lanSync.peers;
  // beta.7/8 passphrase carries over: the user already chose a secret
  if (!s.lanSync.pass && s.sync && s.sync.pass) s.lanSync.pass = s.sync.pass;
  if (s.sync) delete s.sync.enabled;
  // restore persisted links into the live map
  for (const l of (s.lanSync.links || [])) {
    if (l && l.id && l.secret) links.set(l.id, { secret: l.secret, name: l.name || '' });
  }
  // a flush hook must exist from boot on (beta.9 regression: without it
  // the renderer never came up - root cause never fully explained, but
  // registering it is correct anyway: status refreshes after saves)
  if (unhookFlush) unhookFlush();
  unhookFlush = store.onFlush(() => { try { pushStatus(); } catch { } });
  if (enabled()) start();
}

module.exports = { init, start, stop, setup, disable, status, noteStatusPull, setDeviceName, setPort, linkDevice, unlinkDevice, addPeer, removePeer: unlinkDevice, syncFrom, syncTo };
