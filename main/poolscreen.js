// Pool screening (1.5): the free lists carry ~190k candidates, of which well
// under 1% are alive at any moment. The old pipeline pushed only the first
// 300 (in source order) through Chromium probes - 12 sessions x 6.5 s timeouts
// in a 90 s budget, i.e. ~160 tries per refresh and a handful of live exits.
// That is why long sessions ran out of good proxies.
//
// Now:
//  1. screen(): a raw TCP handshake pre-screen in Node - SOCKS5 greeting or
//     HTTP CONNECT - hundreds in parallel, ~3 s each. Only survivors go on
//     to the (expensive) Chromium probes. Thousands of candidates per refresh.
//  2. per-source yield is tracked and persisted, so the best lists are
//     sampled first and dead lists stop eating the budget.
//  3. trust(): a reputation check for exits that passed the content probes -
//     do strict sites (AWS sign-up, Google search) accept the exit, or do
//     they answer 403 / a /sorry/ captcha wall? Measured through Chromium
//     itself (real TLS stack, Chrome user agent).
const netm = require('net');
const { net, session } = require('electron');

const SCREEN_TIMEOUT_MS = 3500;
const SCREEN_CONCURRENCY = 200;

function handshake(cand, timeoutMs = SCREEN_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let done = false, buf = Buffer.alloc(0);
    if (!(cand.port > 0 && cand.port < 65536)) return resolve(null);
    let sock;
    try { sock = netm.connect({ host: cand.ip, port: cand.port }); } catch { return resolve(null); }
    const finish = (ok) => { if (done) return; done = true; try { clearTimeout(hard); } catch { } try { sock.destroy(); } catch { } resolve(ok ? Date.now() - t0 : null); };
    sock.setTimeout(timeoutMs, () => finish(false));
    const hard = setTimeout(() => finish(false), timeoutMs + 1500); hard.unref?.();
    sock.on('error', () => finish(false));
    // a proxy that accepts and then hangs up without a word must settle too
    // (an unsettled check stalled the whole refresh)
    sock.on('end', () => finish(false));
    sock.on('close', () => finish(false));
    sock.on('connect', () => {
      if (cand.protocol === 'socks5') sock.write(Buffer.from(cand.username ? [5, 2, 0, 2] : [5, 1, 0]));   // greeting
      else sock.write('CONNECT www.gstatic.com:443 HTTP/1.1\r\nHost: www.gstatic.com:443\r\n\r\n');
    });
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (cand.protocol === 'socks5') {
        if (buf.length >= 2) finish(buf[0] === 5 && (buf[1] === 0 || (buf[1] === 2 && cand.username)));
      } else {
        const s = buf.toString('latin1');
        if (/\r\n/.test(s)) finish(/^HTTP\/1\.[01] (200|407)/.test(s) && (!/^HTTP\/1\.[01] 407/.test(s) || !!cand.username));
      }
    });
  });
}

// Screen candidates in parallel until `want` survivors or the budget ends.
async function screen(cands, { want = 400, budgetMs = 45000, concurrency = SCREEN_CONCURRENCY, onResult } = {}) {
  const alive = [];
  const t0 = Date.now();
  let i = 0;
  const stop = () => alive.length >= want || Date.now() - t0 > budgetMs;
  await Promise.all(Array.from({ length: Math.min(concurrency, cands.length) }, async () => {
    while (!stop() && i < cands.length) {
      const c = cands[i++];
      const ms = await handshake(c);
      if (onResult) { try { onResult(c, ms); } catch { } }
      if (ms != null) alive.push({ ...c, hsMs: ms });
    }
  }));
  alive.sort((a, b) => a.hsMs - b.hsMs);
  return { alive, tried: i, ms: Date.now() - t0 };
}

// ---- per-source yield (persisted by the pool cache) ----
// {name: {tried, alive, trusted, at}} with slow exponential forgetting so a
// list that improves (or rots) is noticed within a day or two.
function noteSource(stats, name, field, n = 1) {
  const s = stats[name] || (stats[name] = { tried: 0, alive: 0, trusted: 0, at: 0 });
  s[field] = (s[field] || 0) + n; s.at = Date.now();
}
function decaySources(stats) {
  for (const s of Object.values(stats)) { s.tried *= 0.7; s.alive *= 0.7; s.trusted *= 0.7; }
}
const yieldOf = (stats, name) => {
  const s = stats[name];
  if (!s || s.tried < 30) return 0.02;              // unknown list: modest prior
  return (s.alive + 2 * s.trusted + 0.5) / (s.tried + 20);
};

// Interleave candidates across sources weighted by yield (best lists first,
// but every list still gets sampled so a recovering one is noticed).
function orderBySourceYield(byKeyMap, stats, cap) {
  const lists = new Map();
  for (const c of byKeyMap.values()) {
    const srcs = c.srcs || [c.src];
    const best = srcs.reduce((a, b) => (yieldOf(stats, b) > yieldOf(stats, a) ? b : a), srcs[0]);
    if (!lists.has(best)) lists.set(best, []);
    lists.get(best).push(c);
  }
  // shuffle inside each list: list heads are often the stalest entries
  for (const arr of lists.values()) for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; }
  const entries = [...lists.entries()].map(([name, arr]) => ({ name, arr, w: Math.max(0.003, yieldOf(stats, name)), credit: 0 }));
  const out = [];
  while (out.length < cap && entries.some(e => e.arr.length)) {
    for (const e of entries) {
      if (!e.arr.length) continue;
      e.credit += e.w;
      while (e.credit >= 0.02 && e.arr.length && out.length < cap) { out.push(e.arr.pop()); e.credit -= 0.02; }
    }
  }
  return out;
}

// ---- reputation / per-site acceptance (1.5) ----
// Built-in strict sites, plus any the owner adds (settings.poolTestSites).
// Each exit keeps a per-site table {id: {ok, code, at}} instead of one score:
// an exit Google refuses can still be perfect for AWS, and vice versa.
const okish = (r) => r.code >= 200 && r.code < 400;
const BUILTIN_SITES = [
  // AWS sign-up: a flagged IP gets a flat 403 before any page loads
  { id: 'aws-signup', label: 'AWS sign-up', short: 'AWS new', url: 'https://signup.aws.amazon.com/billing/signup/service?app=AmazonQuickSuite&tier=free&funnel=boost', ok: okish },
  // AWS sign-in: refused separately (and more often) than sign-up
  { id: 'aws-signin', label: 'AWS sign-in', short: 'AWS login', url: 'https://signin.aws.amazon.com/signin?client_id=arn%3Aaws%3Asignin%3A%3A%3Aconsole%2Fcanvas&redirect_uri=https%3A%2F%2Fconsole.aws.amazon.com%2Fconsole%2Fhome', ok: okish },
  // Google search: a flagged IP is redirected to /sorry/ (captcha) or 429
  { id: 'google', label: 'Google', short: 'Google', url: 'https://www.google.com/search?q=weather&hl=en', ok: (r) => r.code === 200 && !/\/sorry\//.test(r.finalUrl || '') }
];
function siteFromUrl(u) {
  let url;
  try { url = new URL(/^https?:\/\//i.test(u) ? u : 'https://' + u); } catch { return null; }
  if (!/^https?:$/.test(url.protocol)) return null;
  const host = url.hostname.replace(/^www\./, '');
  return { id: host, label: host, url: url.toString(), ok: okish, custom: true };
}
const TRUST_TARGETS = BUILTIN_SITES;   // back-compat name

function fetchVia(partName, cand, url, ua, timeoutMs) {
  return new Promise(async (resolve) => {
    let ses;
    try {
      ses = session.fromPartition(partName);
      const hp = `${cand.ip}:${cand.port}`;
      await ses.setProxy({ mode: 'fixed_servers', proxyRules: cand.protocol === 'socks5' ? `socks5://${hp}` : `http=${hp};https=${hp}`, proxyBypassRules: '<-loopback>' });
    } catch { return resolve(null); }
    const t0 = Date.now();
    let done = false, finalUrl = url, req;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const to = setTimeout(() => { try { req && req.abort(); } catch { } finish(null); }, timeoutMs);
    try {
      req = net.request({ url, session: ses, redirect: 'manual', useSessionCookies: false });
      req.setHeader('User-Agent', ua);
      req.setHeader('Accept', 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8');
      req.setHeader('Accept-Language', 'en-US,en;q=0.9');
      req.on('redirect', (code, method, redirectUrl) => {
        finalUrl = redirectUrl;
        // a redirect to a captcha / block page is the verdict - stop there
        if (/\/sorry\//.test(redirectUrl)) { clearTimeout(to); try { req.abort(); } catch { } finish({ code: 429, finalUrl, ms: Date.now() - t0 }); return; }
        try { req.followRedirect(); } catch { }
      });
      req.on('response', (res) => {
        res.on('error', () => { clearTimeout(to); finish(null); });
        res.on('data', () => { });
        res.on('end', () => { clearTimeout(to); finish({ code: res.statusCode, finalUrl, ms: Date.now() - t0 }); });
      });
      // a certificate error through a proxy means the exit is intercepting
      // TLS (man-in-the-middle). That is a verdict, not a timeout.
      req.on('error', (e) => { clearTimeout(to); const m = String((e && e.message) || ''); finish(/ERR_CERT_|ERR_SSL_|CERT_/i.test(m) ? { code: -1, mitm: true, finalUrl, ms: Date.now() - t0 } : null); });
      req.end();
    } catch { clearTimeout(to); finish(null); }
  });
}

// One site through one exit: {ok: true|false|null, code, at, mitm?}.
// null = no answer (timeout) - unknown, not guilty.
async function testSite(partName, cand, site, ua, timeoutMs = 15000) {
  const r = await fetchVia(partName, cand, site.url, ua, timeoutMs);
  if (!r) return { ok: null, code: 0, at: Date.now() };
  if (r.mitm) return { ok: false, code: -1, mitm: true, at: Date.now() };
  return { ok: !!site.ok(r), code: r.code, at: Date.now() };
}

// All given sites through one exit. Stops at the first MITM verdict.
async function trust(partName, cand, ua, sites = BUILTIN_SITES, timeoutMs = 15000) {
  const out = { at: Date.now(), sites: {}, pass: 0, fail: 0 };
  for (const site of sites) {
    const t = await testSite(partName, cand, site, ua, timeoutMs);
    out.sites[site.id] = t;
    if (t.mitm) { out.mitm = true; out.fail++; break; }
    if (t.ok === true) out.pass++; else if (t.ok === false) out.fail++;
  }
  out.aws = out.sites['aws-signup'] ? out.sites['aws-signup'].ok : null;
  out.google = out.sites.google ? out.sites.google.ok : null;
  return out;
}

module.exports = { handshake, screen, noteSource, decaySources, yieldOf, orderBySourceYield, trust, testSite, siteFromUrl, BUILTIN_SITES, TRUST_TARGETS };
