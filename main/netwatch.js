// Network interface watcher (beta.8): the Tailscale fix's eyes.
//
// Running Tailscale (or any VPN) mid-session changes the OS interface list
// and routing - and Chromium sessions that already resolved a proxy route
// keep trying the stale path: every workspace exit starts failing, the pool
// probes fail in the same window, fail-streaks kill exits and a swap
// cascade follows. This module polls the interface list (cheap), and on
// ANY change tells two things to fix themselves:
//   - proxy.js: re-apply every workspace's proxy onto its session (resets
//     Chromium's per-session proxy resolution)
//   - proxypool: enter a churn window - assigned exits get their fail
//     streaks reset, swaps are suppressed until one clean re-probe, then a
//     sweep re-verifies everything
const os = require('os');

let timer = null;
let lastSig = null;
let lastChangeAt = 0;
const listeners = [];
const POLL_MS = 4000;

// stable signature of the interface list: sorted "name|ipv4" pairs
function signature() {
  const rows = [];
  const ifs = os.networkInterfaces();
  for (const [name, addrs] of Object.entries(ifs)) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4') rows.push(`${name}|${a.address}`);
    }
  }
  rows.sort();
  return rows.join('\n');
}

function computeDiff(prevRows, nextRows) {
  const prev = new Set(prevRows);
  const next = new Set(nextRows);
  const added = [...next].filter(x => !prev.has(x));
  const removed = [...prev].filter(x => !next.has(x));
  return { added, removed };
}

function emitChange(diff) {
  lastChangeAt = Date.now();
  for (const fn of listeners) {
    try { fn(diff); } catch (e) { console.error('[netwatch] listener failed:', e.message); }
  }
}

function poll() {
  const sig = signature();
  if (lastSig !== null && sig !== lastSig) {
    emitChange(computeDiff(lastSig.split('\n'), sig.split('\n')));
  }
  lastSig = sig;
}

function start() {
  if (timer) return;
  lastSig = signature();          // baseline: no event for the boot state
  timer = setInterval(poll, POLL_MS);
  if (process.env.PH_E2E) global.__phNetwatchArmed = true;
}

function onChange(fn) { listeners.push(fn); return () => listeners.splice(listeners.indexOf(fn), 1); }

// ---- address book (for the LAN sync UI) ----
// Tailscale gives each device an address in 100.64.0.0/10 (CGNAT) on an
// interface named like 'tailscale*' / 'Tailscale'; those addresses are
// stable and routable from every device on the tailnet - exactly what the
// manual pairing box wants.
function isCgnat(ip) {
  const n = ip.split('.').map(Number);
  return n.length === 4 && n[0] === 100 && n[1] >= 64 && n[1] <= 127;
}
function addresses() {
  const out = [];
  const ifs = os.networkInterfaces();
  for (const [name, addrs] of Object.entries(ifs)) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const virtual = /tailscale|tun|tap|zerotier|wg|vpn/i.test(name) || isCgnat(a.address);
      out.push({ name, address: a.address, virtual, tailscale: /tailscale/i.test(name) || isCgnat(a.address) });
    }
  }
  out.sort((x, y) => (y.tailscale - x.tailscale) || (x.virtual - y.virtual));
  return out;
}
function changedRecently(ms = 120000) { return Date.now() - lastChangeAt < ms; }

module.exports = { start, onChange, addresses, signature, computeDiff, changedRecently, _internal: { poll, emitChange, reset: () => { lastSig = null; } } };
