// Pigeonhole - the free proxy pool, v2: quality engine + seamless supervision.
// Workspaces can exit through community proxies without the user owning one.
// v1 verified a candidate once with a single 204 probe and ranked by raw
// latency - which is why far-away, "fast to answer one byte but useless for
// real pages" exits kept getting assigned and dying mid-session. v2 keeps the
// good bones (multi-source fetch, live verification, per-workspace routing)
// and adds the machinery that makes exits actually usable:
//
//   1. FETCH    open-proxy lists from several public sources (plain ip:port,
//               scheme://ip:port and Geonode JSON). All key-less, fetched
//               directly (Node http(s), never through a workspace proxy).
//   2. VERIFY   two tiers. Tier 1: the classic 204 probe - can the tunnel
//               carry a request at all? Tier 2: a REAL content fetch through
//               the candidate (Cloudflare trace by default) - status 200,
//               actual body bytes, TLS end-to-end. A proxy that only answers
//               204s is marked weak and demoted to last resort.
//   3. SCORE    every exit carries a living quality record: EWMA latency,
//               probe success history, real-page results (did-fail-load /
//               did-finish-load feed back into the exit's score), measured
//               throughput on assigned exits, and geographic proximity to
//               the user (same country / same region beat far exits).
//   4. WATCH    a supervisor sweeps every ~45s: re-probes every ASSIGNED
//               exit plus the top standbys. A dead exit is replaced
//               proactively - before your tabs break. A degraded one is
//               upgraded when a clearly better standby exists. Proactive
//               swaps never reload pages: the new route applies to new
//               requests while rendered pages keep working. That is the
//               "seamless" part.
//   5. HEAL     the renderer watchdog stays as the last line of defence: if
//               a page still hits a proxy error, it rotates and retries.
const { app, session, net } = require('electron');
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const CHECK_PARTITIONS = 24;   // 1.5: inputs are handshake-screened now, so more of them pass - probe wider             // parallel scratch sessions for tier-1 checks
const CHECK_TIMEOUT_MS = 6500;
const TIER2_TIMEOUT_MS = 9000;
const TIER2_PARTITIONS = 4;              // parallel sessions for the tier-2 content check
const TIER2_TOP = 14;                    // content-check this many best tier-1 survivors
const FETCH_TIMEOUT_MS = 15000;
const TARGET_VERIFIED = 60;              // stop tier-1 once we have this many good exits
const MAX_CANDIDATES = 300;              // ...over at most this many candidates
const CHECK_BUDGET_MS = 90000;           // ...within this wall-clock budget
const TIER2_BUDGET_MS = 35000;           // separate budget for tier-2
const REFRESH_EVERY_MS = 12 * 60 * 1000; // background top-up while the app runs
const STALE_AFTER_MS = 10 * 60 * 1000;   // cache age that forces a refresh
const EXIT_FRESH_MS = 15 * 60 * 1000;   // an assignment this fresh is not churned
const PROXY_USABLE_MS = 8 * 60 * 1000;  // an exit is assignable only if proven alive this recently
const GEO_BATCH = 100;                   // ip-api batch size (free tier friendly)
const GEO_TTL_MS = 24 * 60 * 60 * 1000;  // user-country detection cache
const SUPERVISE_EVERY_MS = 45000;        // default supervisor sweep cadence
const STANDBY_SIZE = 6;                  // hot standbys kept fresh by the supervisor
const DEAD_AFTER_STREAK = 2;             // consecutive failed probes -> exit is dead
const DEGRADED_MS = 1600;                // EWMA latency above this = degraded exit
const UPGRADE_MARGIN = 18;               // standby must beat the exit by this score margin
const SWAP_COOLDOWN_MS = 90000;          // per-workspace anti-flap for quality swaps
const BULK_EVERY_SWEEPS = 2;             // throughput probe cadence on assigned exits
const BULK_TIMEOUT_MS = 10000;
const BULK_MIN_KBPS = 30;                // below this the exit is bandwidth-starved
const REVALIDATE_PER_SWEEP = 6;          // stale entries re-probed per sweep without a refresh

// sources: name -> {url, protocol, plain|geonode|scheme}. Overridable for
// tests via PH_POOL_SOURCES (JSON array of {url, protocol}) and PH_POOL_CHECK_URL.
const DEFAULT_SOURCES = [
  { name: 'monosans-socks5', url: 'https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/socks5.txt', protocol: 'socks5' },
  { name: 'monosans-http', url: 'https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt', protocol: 'http' },
  { name: 'geonode-socks5', url: 'https://proxylist.geonode.com/api/proxy-list?limit=250&page=1&sort_by=lastChecked&sort_type=desc&protocols=socks5', protocol: 'socks5', geonode: true },
  { name: 'geonode-http', url: 'https://proxylist.geonode.com/api/proxy-list?limit=250&page=1&sort_by=lastChecked&sort_type=desc&protocols=http', protocol: 'http', geonode: true },
  { name: 'speedx-socks5', url: 'https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/socks5.txt', protocol: 'socks5' },
  { name: 'proxyscrape-socks5', url: 'https://api.proxyscrape.com/v2/?request=displayproxies&protocol=socks5&timeout=10000&country=all', protocol: 'socks5' },
  { name: 'proxyscrape-http', url: 'https://api.proxyscrape.com/v2/?request=displayproxies&protocol=http&timeout=10000&country=all', protocol: 'http' },
  // v2: wider candidate nets - more sources means better odds of a nearby,
  // genuinely fast exit instead of whatever a single list happens to carry.
  { name: 'proxifly-all', url: 'https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/all/data.txt', protocol: 'auto', format: 'scheme' },
  // 1.5: more nets. The TCP pre-screen makes big lists cheap, and per-source
  // yield tracking samples the productive ones first.
  { name: 'hookzof-socks5', url: 'https://raw.githubusercontent.com/hookzof/socks5_list/master/proxy.txt', protocol: 'socks5' },
  { name: 'vakhov-socks5', url: 'https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/socks5.txt', protocol: 'socks5' },
  { name: 'zloi-socks5', url: 'https://raw.githubusercontent.com/zloi-user/hideip.me/main/socks5.txt', protocol: 'socks5' },
  { name: 'zloi-http', url: 'https://raw.githubusercontent.com/zloi-user/hideip.me/main/http.txt', protocol: 'http' },
  { name: 'databay-socks5', url: 'https://raw.githubusercontent.com/databay-labs/free-proxy-list/master/socks5.txt', protocol: 'socks5' },
  { name: 'dpangestuw-socks5', url: 'https://raw.githubusercontent.com/dpangestuw/Free-Proxy/main/socks5_proxies.txt', protocol: 'socks5' },
  { name: 'ercin-socks5', url: 'https://raw.githubusercontent.com/ErcinDedeoglu/proxies/main/proxies/socks5.txt', protocol: 'socks5' },
  { name: 'ercin-http', url: 'https://raw.githubusercontent.com/ErcinDedeoglu/proxies/main/proxies/http.txt', protocol: 'http' }
];
// measured 2026-12-14 (250 random entries each, Cloudflare trace through the
// exit): proxifly 58% alive, ercin-socks5 46, zloi 42, dpangestuw 42,
// hookzof 37, ercin-http 31, monosans 21-23, speedx 18, proxyscrape 8-15,
// databay 12. Dropped as dead (<=3%): mmpx12, roosterkid, jetkai, vakhov-http, r00tee.
const screen = require('./poolscreen');
const SCREEN_CAP = 6000;                  // candidates handshake-screened per refresh
const SCREEN_WANT = 320;                  // stop screening once this many answer
const TRUST_TOP = 40;                     // reputation-check this many content-verified exits
const TRUST_PARTITIONS = 6;
const TRUST_BUDGET_MS = 90000;
const TRUST_TTL_MS = 6 * 60 * 60 * 1000;  // re-check an exit's reputation after this
// 1.5 pool engine: continuous top-up instead of one 12-minute batch
const POOL_TARGET = 150;                  // keep this many fresh verified exits
const TOPUP_EVERY_MS = 3 * 60 * 1000;     // top-up cadence while below target
const TRIED_TTL_MS = 25 * 60 * 1000;      // don't re-screen a candidate sooner than this
const ALL_CANDS_TTL_MS = 40 * 60 * 1000;  // re-fetch the source lists after this
const VERIFIED_CAP = 500;                 // remembered exits (fresh + cooling)
const DEAD_FOR_GOOD = 4;                  // failed probes in a row before an exit is forgotten
const KEEP_PARTITIONS = 6;                // parallel re-probes of cooling exits per sweep
const REVALIDATE_MAX = 30;

// Country -> region cluster. Used for proximity scoring: same country beats
// same region beats the other side of the planet. Country codes appear once.
const CLUSTER_EU = 'AL AD AT BA BE BG CH CY CZ DE DK EE ES FI FR GB GR HR HU IE IS IT LI LT LU LV MC ME MK MT NL NO PL PT RO RS SE SI SK SM UA VA';
const CLUSTER_NA = 'US CA MX';
const CLUSTER_LA = 'AG AI AW BB BL BM BQ BS CR CU CW DM DO GD GP GT HN HT JM KN KY LC MF MQ MS NI PA PR SV SX TC TT VC VG VI AR BO BR CL CO EC GY PE PY SR UY VE';
const CLUSTER_AF = 'AO BF BI BJ BW CD CF CG CI CM CV DJ DZ EG EH ER ET GA GH GM GN GQ GW KE KM LR LS LY MG ML MR MU MW MZ NA NE NG RE RW SC SD SL SN SO SS ST SZ TD TG TN TZ UG YT ZA ZM ZW';
const CLUSTER_ME = 'AE BH IL IQ IR JO KW LB OM PS QA SA SY TR YE';
const CLUSTER_AS = 'AF AM AZ BD BT BN CN GE HK ID IN JP KG KH KP KR KZ LA LK MM MN MO MY NP PH PK SG TJ TH TM TW UZ VN';
const CLUSTER_OC = 'AS AU CK FJ FM GU KI MH MP NC NF NR NU NZ PF PG PN PW SB TO TV VU WF WS';
const CLUSTERS = new Map();
for (const [name, list] of [['EU', CLUSTER_EU], ['NA', CLUSTER_NA], ['LA', CLUSTER_LA], ['AF', CLUSTER_AF], ['ME', CLUSTER_ME], ['AS', CLUSTER_AS], ['OC', CLUSTER_OC]]) {
  for (const c of list.split(' ')) if (c) CLUSTERS.set(c, name);
}
const clusterOf = (country) => (country && CLUSTERS.get(String(country).toUpperCase())) || '';

// Country blacklist for pool admission (owner policy 2026-12-04: "remove all
// Russian proxies from everything - they are useless and get blocked
// everywhere"). An exit whose geo lands on the blacklist is never verified,
// never assigned, and never restored from the pool cache; an exit already
// assigned from earlier builds is retired by the supervisor on the first
// sweep. Override for testing/extension with PH_POOL_BLOCK_COUNTRIES (comma
// separated ISO-3166 alpha-2 codes; empty string disables the filter).
// 1.5: HK/CN/MO joined the default list - Hong Kong exits steer sites into
// their mainland-China editions (wrong language, wrong store, blocked
// logins), and CN/MO exits sit behind the national firewall. KP/IR/BY/SY/CU
// are sanctioned: US/EU services refuse them outright. Owner-editable via the
// poolBlockCountries setting; the env var still wins for tests.
const DEFAULT_BLOCKED = 'RU,BY,HK,CN,MO,KP,IR,SY,CU';
const parseCountries = (s) => new Set(String(s || '').toUpperCase().split(/[\s,;]+/).map(x => x.trim()).filter(x => /^[A-Z]{2}$/.test(x)));
const blockedSet = () => {
  if (process.env.PH_POOL_BLOCK_COUNTRIES != null) return parseCountries(process.env.PH_POOL_BLOCK_COUNTRIES);
  const s = hook.store && hook.store.state && hook.store.state.settings && hook.store.state.settings.poolBlockCountries;
  return parseCountries(typeof s === 'string' ? s : DEFAULT_BLOCKED);
};
const blockedCountry = (country) => {
  const c = String(country || '').toUpperCase();
  return !!c && blockedSet().has(c);
};

// Session-stable exits (1.5): a sign-up / sign-in binds its session to the
// exit IP. The supervisor used to swap a "degraded" exit for a better one in
// the background - mid sign-up the site then saw a different IP between two
// steps ("We couldn't verify your sign up session"). Quality upgrades now
// wait until the workspace has been idle for a while; only a DEAD exit is
// still replaced at once (the session is lost either way then).
const IN_USE_MS = 20 * 60 * 1000;
const activeAt = new Map();          // wsId -> last navigation / input
function noteActivity(wsId) { if (wsId) activeAt.set(wsId, Date.now()); }
const inUse = (wsId) => Date.now() - (activeAt.get(wsId) || 0) < envMs('PH_POOL_IN_USE_MS', IN_USE_MS);

const st = {
  allCands: null, allAt: 0,  // last fetched source lists (Map key -> cand)
  triedAt: new Map(),       // key -> last handshake-screen time
  srcStats: {},             // per-source yield {tried, alive, trusted}
  phase: 'idle',            // idle | fetching | checking | supervising
  fetchedAt: 0,
  candidates: [],           // everything parsed (pre-check)
  verified: [],             // [{ip,port,protocol,country,ms,ewmaMs,okCount,failCount,tier2,tier2Ms,lastOkAt,lastFailAt,failStreak,kbps,verifiedAt,pageOks,pageFails,username?,password?}]
  sources: [],              // [{name, ok, count, error?}]
  inflight: null,           // single-flight refresh promise
  userCountry: '',          // detected once per day (direct, never proxied)
  userCluster: '',
  geoAt: 0,
  tier2Known: true,         // direct control says the tier-2 target answers?
  bulkKnown: true,          // direct control says the bulk target answers?
  supervision: { everyMs: 0, lastSweepAt: 0, sweeps: 0, rotations: 0, offlineSweeps: 0, sweeping: false },
  churnUntil: 0,               // interface churn window (VPN/Tailscale up/down): no swaps, streaks forgiven
  lastSwapAt: {},           // wsId -> t (quality-swap cooldown; dead swaps bypass)
  sweepN: 0
};

// ---- small utils ----
const now = () => Date.now();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const cacheFile = () => path.join(app.getPath('userData'), 'pool-cache.json');
const keyOf = (c) => `${c.ip}:${c.port}`;
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const envMs = (name, dflt) => Math.max(250, num(process.env[name], dflt));
const envNum = (name, dflt) => { const n = Number(process.env[name]); return Number.isFinite(n) ? n : dflt; };

// "does this URL answer at all, directly?" - ANY http status counts as up
// (gstatic answers 204); only timeouts / DNS / connection errors are down.
function fetchOk(url, timeoutMs = 6000) {
  return new Promise((resolve) => {
    const mod = url.startsWith('https') ? https : http;
    try {
      const req = mod.get(url, { timeout: timeoutMs, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Pigeonhole)' } }, (res) => {
        res.resume();
        resolve(true);
      });
      req.on('timeout', () => { req.destroy(new Error('timeout')); resolve(false); });
      req.on('error', () => resolve(false));
    } catch { resolve(false); }
  });
}

// ---- direct fetch (Node stack, never through a workspace proxy) ----
function fetchUrl(url, timeoutMs = FETCH_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http;
    const req = mod.get(url, { timeout: timeoutMs, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Pigeonhole)' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(fetchUrl(new URL(res.headers.location, url).href, timeoutMs)); // 1 hop is enough
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', reject);
  });
}

// ---- parsing ----
// plain line: "1.2.3.4:1080" or "user:pass@1.2.3.4:1080"
function parsePlain(text, protocol) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^#|^=|updated at|website=/i.test(line)) continue;
    // 1.5: tolerate a scheme prefix (socks5://ip:port) and trailing columns
    // (ip:port:Country, ip:port country latency) - two lists use those
    const m = /^(?:(?:socks[45]|https?):\/\/)?(?:([A-Za-z0-9_.-]{2,60}):([^@\s]{2,60})@)?(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})(?=$|[\s:,;|])/.exec(line);
    if (!m) continue;
    const [, username, password, ip, port] = m;
    // Chromium's SOCKS5 client never offers the username/password auth
    // method, so credentialed SOCKS entries can never verify - skip them.
    // Credentialed HTTP proxies work: the credentials ride inline in the
    // proxy rules (Chromium answers the 407 challenge by itself).
    if (protocol === 'socks5' && username) continue;
    out.push({ ip, port: Number(port), protocol, username: username || '', password: password || '', country: '' });
  }
  return sampleCap(out);
}
// 1.5: lists are parsed whole and sampled at random down to a cap - the old
// "first 400 lines" took the stalest part of most lists, and the screener can
// afford thousands
const PER_SOURCE_CAP = 3000;
function sampleCap(arr, cap = PER_SOURCE_CAP) {
  if (arr.length <= cap) return arr;
  for (let i = arr.length - 1; i > arr.length - 1 - cap; i--) { const j = Math.floor(Math.random() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; }
  return arr.slice(arr.length - cap);
}
// scheme line: "socks5://1.2.3.4:1080" or "http://user:pass@1.2.3.4:8080"
function parseSchemeUrl(text, dfltProtocol) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^#|^=/i.test(line)) continue;
    const m = /^(https?|socks[45]):\/\/(?:([^:@\s]{2,60}):([^@\s]{2,60})@)?(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})/.exec(line);
    if (!m) continue;
    const [, proto, username, password, ip, port] = m;
    const protocol = proto === 'socks4' ? 'socks5' : (proto === 'http' || proto === 'https' ? 'http' : 'socks5');
    if (protocol === 'socks5' && username) continue;      // same Chromium limitation
    out.push({ ip, port: Number(port), protocol, username: username || '', password: password || '', country: '' });
  }
  return sampleCap(out);
}
function parseGeonode(text, protocol) {
  try {
    const data = JSON.parse(text).data || [];
    return data.map(d => ({
      ip: String(d.ip || '').trim(), port: Number(d.port), protocol,
      username: '', password: '', country: String(d.country || '').toUpperCase().slice(0, 2)
    })).filter(c => /^\d{1,3}(\.\d{1,3}){3}$/.test(c.ip) && c.port > 0);
  } catch { return []; }
}

// ---- country enrichment (one free batch call, best effort) ----
async function enrichCountries(cands) {
  const missing = cands.filter(c => !c.country || !c.tz || !c.kind).map(c => c.ip);
  if (!missing.length) return;
  const uniq = [...new Set(missing)].slice(0, GEO_BATCH * 2);
  for (let i = 0; i < uniq.length; i += GEO_BATCH) {
    const slice = uniq.slice(i, i + GEO_BATCH);
    try {
      const body = JSON.stringify(slice);
      const res = await new Promise((resolve, reject) => {
        // fields MUST name 'query' - the response carries it only when asked
        const req = http.request('http://ip-api.com/batch?fields=status,countryCode,timezone,hosting,mobile,query', {
          method: 'POST', timeout: 8000, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
        }, r => { const c = []; r.on('data', d => c.push(d)); r.on('end', () => resolve(JSON.parse(Buffer.concat(c).toString('utf8')))); });
        req.on('timeout', () => req.destroy(new Error('timeout')));
        req.on('error', reject);
        req.end(body);
      });
      const byIp = new Map();
      (Array.isArray(res) ? res : []).forEach(r => { if (r && r.status === 'success') byIp.set(String(r.query || ''), { cc: String(r.countryCode || '').toUpperCase(), tz: String(r.timezone || ''), kind: r.mobile ? 'mobile' : (r.hosting ? 'datacenter' : 'residential') }); });
      cands.forEach(c => { const g = byIp.get(c.ip); if (!g) return; if (!c.country) c.country = g.cc; if (!c.tz && g.tz && (!c.country || c.country === g.cc)) c.tz = g.tz; if (!c.kind && g.kind) c.kind = g.kind; });
    } catch { /* geo is a nice-to-have */ }
  }
}

// ---- user location (direct, cached 24h; feeds proximity scoring) ----
async function detectUserCountry() {
  if (st.userCountry && now() - st.geoAt < GEO_TTL_MS) return st.userCountry;
  if (process.env.PH_POOL_LOC) { setUserCountry(process.env.PH_POOL_LOC); return st.userCountry; }
  const candidates = [getGeoUrl(), 'http://ip-api.com/json?fields=countryCode'];
  for (const url of candidates) {
    try {
      const text = await fetchUrl(url, 6000);
      let cc = '';
      const mLoc = /(?:^|\n)loc=([A-Za-z]{2})(?:\n|$)/.exec(text || '');
      const mJson = /"countryCode"\s*:\s*"([A-Za-z]{2})"/.exec(text || '');
      if (mLoc) cc = mLoc[1];
      else if (mJson) cc = mJson[1];
      if (cc) { setUserCountry(cc); return st.userCountry; }
    } catch { /* try the next oracle */ }
  }
  return '';
}
function setUserCountry(cc) {
  st.userCountry = String(cc || '').toUpperCase().slice(0, 2);
  st.userCluster = clusterOf(st.userCountry);
  st.geoAt = now();
}

// ---- scoring ----
// 0..100+ composite; only fresh entries are assignable, score decides order.
//   latency   EWMA probe RTT (100ms -> 100pts, ~1200ms -> 0pts)
//   reliability  probe + real-page success history (failures weigh double)
//   stability survived checks without failing (anti one-hit-wonder)
//   tier-2    real-content verified exits get +12; 204-only exits cap at 35
//   proximity same country +18, same region +8
//   bandwidth measured kbps below the floor costs 10
function scoreOf(v) {
  const lat = 100 - Math.max(0, (num(v.ewmaMs, num(v.ms, 2000)) - 100) / 11);
  const ok = (v.okCount || 0) + (v.pageOks || 0);
  const bad = (v.failCount || 0) * 2 + (v.pageFails || 0) * 2;
  const rel = (ok + bad) > 0 ? (100 * ok) / (ok + bad) : 60;   // no history yet -> neutral
  let s = lat * 0.55 + rel * 0.45 + Math.min(10, ok);
  if (v.tier2) s += 12;
  else s = Math.min(s, 35);                                     // 204-only exit = last resort
  if (st.userCountry && v.country) {
    if (v.country === st.userCountry) s += 18;
    else if (clusterOf(v.country) && clusterOf(v.country) === st.userCluster) s += 8;
  }
  if (v.kbps && v.kbps < BULK_MIN_KBPS) s -= 10;
  // reputation (1.5): strict sites accepting the exit is worth more than
  // raw speed - a fast exit that AWS / Google refuse is useless for the
  // sign-ins people actually do
  if (v.trust) s += (v.trust.pass || 0) * 16 - (v.trust.fail || 0) * 22;
  // 1.5: residential and mobile exits are what strict sites trust; exits
  // that have stayed up for hours are worth more than ones that just appeared
  if (v.kind === 'mobile') s += 10; else if (v.kind === 'residential') s += 6; else if (v.kind === 'datacenter') s -= 4;
  const upH = (num(v.lastOkAt, 0) - num(v.firstOkAt, num(v.lastOkAt, 0))) / 3600000;
  if (upH > 0) s += Math.min(15, upH * 5);
  return Math.round(s * 10) / 10;
}
const freshOk = (v) => v && (now() - num(v.lastOkAt, 0) < PROXY_USABLE_MS);
const byScore = (a, b) => scoreOf(b) - scoreOf(a) || num(a.ewmaMs, 9999) - num(b.ewmaMs, 9999);

// ---- probes through scratch sessions ----
// Chromium routes the probe THROUGH the candidate. Rules never carry
// credentials (Chromium refuses credentialed fixed-server proxies with
// ERR_NO_SUPPORTED_PROXIES), so a credentialed HTTP candidate answers the
// probe with 407 - which still proves the route is alive; the credentials
// then authenticate page traffic through the app 'login' handler.

// tier-1: does the tunnel answer at all? (204/200 = clean, 407 = alive HTTP
// proxy demanding auth). Returns latency ms or null.
function probe(partName, cand, checkUrl, timeoutMs = CHECK_TIMEOUT_MS) {
  return new Promise(async (resolve) => {
    let ses;
    try {
      ses = session.fromPartition(partName);           // non-persist: in-memory only
      const hostPort = `${cand.ip}:${cand.port}`;
      await ses.setProxy({
        mode: 'fixed_servers',
        proxyRules: cand.protocol === 'socks5'
          ? `socks5://${hostPort}`
          : `http=${hostPort};https=${hostPort}`,
        proxyBypassRules: '<-loopback>'
      });
    } catch { return resolve(null); }
    const t0 = now();
    let done = false;
    const finish = (ms) => { if (!done) { done = true; resolve(ms); } };
    try {
      const req = net.request({ url: checkUrl, session: ses });
      req.setHeader('User-Agent', 'Mozilla/5.0 (compatible; Pigeonhole)');
      const to = setTimeout(() => { try { req.abort(); } catch { } finish(null); }, timeoutMs);
      req.on('response', (res) => {
        const code = res.statusCode;
        res.resume();
        // a response stream that errors without a listener re-throws into the
        // main process (the boot/random "A JavaScript error occurred" dialogs)
        res.on('error', () => { clearTimeout(to); finish(null); });
        res.on('end', () => {
          clearTimeout(to);
          finish(code === 204 || code === 200 || code === 407 ? now() - t0 : null);
        });
      });
      req.on('error', () => { clearTimeout(to); finish(null); });
      req.on('abort', () => { clearTimeout(to); finish(null); });
      req.end();
    } catch { finish(null); }
  });
}

// tier-2 / bulk: fetch REAL content through the candidate. Returns
// { ms, code, bytes, text } or null (transport-level failure). An early
// abort after wantBytes counts as 200 (that IS the success case for the
// throughput probe). 407 answers "alive but wants auth" - callers treat
// that as alive-weak.
function probeContent(partName, cand, url, { timeoutMs = TIER2_TIMEOUT_MS, wantBytes = 0 } = {}) {
  return new Promise(async (resolve) => {
    let ses;
    try {
      ses = session.fromPartition(partName);
      const hostPort = `${cand.ip}:${cand.port}`;
      await ses.setProxy({
        mode: 'fixed_servers',
        proxyRules: cand.protocol === 'socks5'
          ? `socks5://${hostPort}`
          : `http=${hostPort};https=${hostPort}`,
        proxyBypassRules: '<-loopback>'
      });
    } catch { return resolve(null); }
    const t0 = now();
    let done = false;
    let gotBytes = 0;
    let gotEnough = false;                 // early abort after wantBytes = success
    const chunks = [];
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    let req;
    const to = setTimeout(() => { try { req && req.abort(); } catch { } finish(null); }, timeoutMs);
    try {
      req = net.request({ url, session: ses });
      req.setHeader('User-Agent', 'Mozilla/5.0 (compatible; Pigeonhole)');
      req.on('response', (res) => {
        const code = res.statusCode;
        // same error-stream guarantee as probe(): an unlistened 'error' on a
        // response stream becomes a main-process dialog
        res.on('error', () => { clearTimeout(to); finish(null); });
        res.on('data', d => {
          chunks.push(d);
          gotBytes += d.length;
          if (wantBytes && gotBytes >= wantBytes) { gotEnough = true; try { req.abort(); } catch { } }
        });
        res.on('end', () => {
          clearTimeout(to);
          finish({ ms: now() - t0, code, bytes: gotBytes, text: Buffer.concat(chunks).slice(0, 512).toString('utf8') });
        });
        res.on('aborted', () => {
          clearTimeout(to);
          finish({ ms: now() - t0, code: gotEnough ? 200 : code, bytes: gotBytes, text: '' });
        });
      });
      req.on('error', () => { clearTimeout(to); finish(null); });
      req.on('abort', () => { clearTimeout(to); finish({ ms: now() - t0, code: gotEnough ? 200 : 0, bytes: gotBytes, text: '' }); });
      req.end();
    } catch { clearTimeout(to); finish(null); }
  });
}

// update a verified entry after a probe result (EWMA + history)
function noteProbe(v, ms) {
  if (ms == null) {
    v.failCount = (v.failCount || 0) + 1;
    v.failStreak = (v.failStreak || 0) + 1;
    v.lastFailAt = now();
  } else {
    v.ms = ms;
    v.ewmaMs = v.ewmaMs ? Math.round(v.ewmaMs * 0.6 + ms * 0.4) : ms;
    v.okCount = (v.okCount || 0) + 1;
    v.failStreak = 0;
    v.lastOkAt = now();
  }
  return v;
}

async function checkAll(cands, checkUrl, prevByKey, tier2Enabled = true) {
  const parts = [];
  for (let i = 0; i < CHECK_PARTITIONS; i++) parts.push(`pool-check-${i}`);
  const verified = [];
  const queue = [...cands];
  const t0 = now();
  let idx = 0;
  const stop = () => verified.length >= TARGET_VERIFIED || !queue.length || (now() - t0) > CHECK_BUDGET_MS;
  await Promise.all(parts.map(async (part) => {
    while (true) {
      if (stop()) return;
      const my = idx++;
      if (my >= queue.length) return;
      const cand = queue[my];
      const ms = await probe(part, cand, checkUrl);
      if (ms != null) {
        const prev = prevByKey.get(keyOf(cand));
        const v = { ...cand, ms, verifiedAt: now() };
        if (prev) {
          v.ewmaMs = prev.ewmaMs ? Math.round(prev.ewmaMs * 0.6 + ms * 0.4) : ms;
          v.okCount = (prev.okCount || 0) + 1; v.failCount = prev.failCount || 0;
          v.tier2 = prev.tier2; v.tier2Ms = prev.tier2Ms; v.kbps = prev.kbps; v.trust = prev.trust; v.srcs = v.srcs || prev.srcs; v.sites = prev.sites; v.firstOkAt = prev.firstOkAt || now(); v.kind = v.kind || prev.kind;
          v.pageFails = prev.pageFails || 0; v.pageOks = prev.pageOks || 0;
          v.lastPageFailAt = prev.lastPageFailAt; v.lastPageOkAt = prev.lastPageOkAt;
        } else { v.ewmaMs = ms; v.okCount = 1; v.failCount = 0; v.firstOkAt = now(); }
        v.failStreak = 0; v.lastOkAt = now();
        verified.push(v);
        st.checking = verified.length;   // live progress (never replaces the pool mid-check)
      } else {
        const prev = prevByKey.get(keyOf(cand));
        if (prev) { prev.failCount = (prev.failCount || 0) + 1; prev.failStreak = (prev.failStreak || 0) + 1; prev.lastFailAt = now(); }
      }
    }
  }));

  // tier-2: real-content gate on the most promising survivors. A 407 counts
  // as pass for credentialed candidates (alive + auth machinery reachable);
  // a genuine content answer upgrades country data from the trace's loc=.
  // Skipped when the direct control says the target itself is down (then we
  // fail open: no exit is punished for a target it cannot reach either way).
  const tier2Url = getTier2Url();
  if (tier2Enabled && tier2Url && verified.length) {
    const ranked = [...verified].sort(byScore).slice(0, TIER2_TOP);
    const parts2 = [];
    for (let i = 0; i < TIER2_PARTITIONS; i++) parts2.push(`pool-t2-${i}`);
    let i2 = 0;
    const t20 = now();
    await Promise.all(parts2.map(async (part) => {
      while (i2 < ranked.length && (now() - t20) < TIER2_BUDGET_MS) {
        const my = i2++;
        const v = ranked[my];
        if (v.username) { v.tier2 = true; v.tier2Ms = v.ms; continue; }   // 407-capable: alive-verified by tier-1
        const r = await probeContent(part, v, tier2Url, { timeoutMs: TIER2_TIMEOUT_MS });
        if (r && (r.code === 200 && r.bytes >= 20)) {
          v.tier2 = true; v.tier2Ms = r.ms;
          const mLoc = /(?:^|\n)loc=([A-Za-z]{2})(?:\n|$)/.exec(r.text || '');
          if (mLoc) v.country = mLoc[1].toUpperCase();
        } else if (r && r.code === 407) {
          v.tier2 = true; v.tier2Ms = r.ms;                              // auth-capable exit
        } else {
          v.tier2 = false;                                               // 204-only liar
        }
        st.checking = verified.length;   // live progress (never replaces the pool mid-check)
      }
    }));
  } else {
    // tier-2 target unreachable directly: fail open, keep prior knowledge
    verified.forEach(v => { v.tier2 = v.tier2 !== false; });
  }
  verified.sort(byScore);
  return verified;
}

const OFF = () => !!process.env.PH_POOL_OFF;   // test isolation: no network, no writes

// direct controls: is the tier-2/bulk target reachable WITHOUT a proxy?
// If the target itself is down we never blame the exits for it.
async function controlTarget(url, { wantBytes = 0 } = {}) {
  try {
    const text = await fetchUrl(url, 8000);
    return text.length >= (wantBytes ? Math.min(wantBytes, 1024) : 20);
  } catch { return false; }
}

// ---- refresh ----
async function refresh({ force = false } = {}) {
  if (OFF()) return status();
  if (st.inflight) return st.inflight;
  const freshCount = st.verified.filter(freshOk).length;
  if (!force && now() - st.fetchedAt < STALE_AFTER_MS && freshCount >= 8) {
    return status();
  }
  st.inflight = (async () => {
    st.phase = 'fetching';
    st.sources = [];
    try {
      try { await detectUserCountry(); } catch { }
      const sources = getSources();
      const lists = await Promise.allSettled(sources.map(async (s) => {
        const text = await fetchUrl(s.url);
        const cands = s.geonode ? parseGeonode(text, s.protocol) : (s.format === 'scheme' ? parseSchemeUrl(text, s.protocol) : parsePlain(text, s.protocol));
        return { ...s, cands };
      }));
      // dedupe by ip:port (credential-carrying entry wins), keep source order
      const byKey = new Map();
      for (const r of lists) {
        if (r.status !== 'fulfilled') { st.sources.push({ name: r.reason ? String(r.reason.message || r.reason).slice(0, 120) : 'failed', ok: false, count: 0 }); continue; }
        const s = r.value;
        st.sources.push({ name: s.name, ok: true, count: s.cands.length });
        for (const c of s.cands) {
          c.src = s.name;
          const prev = byKey.get(keyOf(c));
          c.srcs = prev ? [...new Set([...(prev.srcs || [prev.src]), s.name])] : [s.name];
          if (prev) prev.srcs = c.srcs;
          if (!prev || (!prev.username && c.username)) {
            if (prev && !c.country) c.country = prev.country; if (prev && !c.tz && prev.tz) c.tz = prev.tz;   // carry geo over
            byKey.set(keyOf(c), c);
          }
        }
      }
      st.allCands = byKey; st.allAt = now();
      return await verifyBatch();
    } finally {
      // a refresh promise that never settles wedges the pool forever (the
      // single-flight guard would keep returning it): whatever happened,
      // the flight is over and the phase is idle again
      st.phase = 'idle';
      st.inflight = null;
      saveCache();
    }
  })();
  return st.inflight;
}

// One screening + verification round over the cached source lists (the lists
// themselves are re-fetched by refresh() at most every ALL_CANDS_TTL_MS).
async function verifyBatch() {
  // warm start: previously verified first, then a yield-weighted sample
  // across every source, handshake-screened in Node before any Chromium
  // probe (see poolscreen.js - the old fetch-order slice of 300 meant
  // ~1 live exit per hundred tries)
  const prevVerified = (st.verified || []).slice();
  const prevKeys = new Set(prevVerified.map(keyOf));
  const tnow = now();
  const byKey = new Map([...(st.allCands || new Map())].filter(([k]) => !prevKeys.has(k) && !(tnow - (st.triedAt.get(k) || 0) < TRIED_TTL_MS)));
  screen.decaySources(st.srcStats);
  const sample = screen.orderBySourceYield(byKey, st.srcStats, SCREEN_CAP);
  st.phase = 'screening';
  const sc = await screen.screen(sample, {
    want: SCREEN_WANT, budgetMs: envMs('PH_POOL_SCREEN_BUDGET_MS', 45000),
    onResult: (c, ms) => { st.triedAt.set(keyOf(c), now()); for (const n of (c.srcs || [c.src])) { screen.noteSource(st.srcStats, n, 'tried'); if (ms != null) screen.noteSource(st.srcStats, n, 'alive'); } }
  });
  st.lastScreen = { tried: sc.tried, alive: sc.alive.length, ms: sc.ms, pool: byKey.size + prevKeys.size };
  // cooling exits get a re-check alongside the fresh survivors; fresh
  // exits stay as they are (the supervisor keeps them warm)
  const cooling = prevVerified.filter(v => !freshOk(v)).sort(byScore).slice(0, 60).map(v => ({ ...v }));
  let cands = [...cooling, ...sc.alive].slice(0, MAX_CANDIDATES);
  st.candidates = cands;
  st.fetchedAt = now();
  await enrichCountries(cands).catch(() => { });
  // owner policy: blacklisted countries (RU by default) never even get
  // probed - dead weight that every site blocks anyway
  cands = cands.filter(c => !blockedCountry(c.country));
  if (!cands.length) {
    // all sources failed and nothing new: keep the old verified set if any
    return status();
  }
  st.phase = 'checking';
  // tier-2 direct control (fail-open: no gate when the target is down)
  st.tier2Known = await controlTarget(getTier2Url()).catch(() => false);
  const prevByKey = new Map(prevVerified.map(v => [keyOf(v), v]));
  const fresh = await checkAll(cands, getCheckUrl(), prevByKey, st.tier2Known);
  // the tier-2 trace may have just resolved a survivor onto the
  // blacklist (loc=RU): retire it here, before it can be assigned
  const clean = fresh.filter(v => !blockedCountry(v.country));
  // 1.5: keep everything that is not confirmed dead - the old 15-minute
  // freshness cut dropped working exits on every refresh (the "early
  // retirement" that drained long sessions)
  const keep = prevVerified.filter(v => (v.failStreak || 0) < DEAD_FOR_GOOD && !blockedCountry(v.country));
  st.verified = capVerified(mergeVerified(keep, clean));   // fresh results win over remembered ones
  await enrichCountries(st.verified.filter(v => !v.kind).slice(0, GEO_BATCH)).catch(() => { });
  st.lastRefresh = { at: now(), verifiedMs: now() - st.fetchedAt, fresh: fresh.length };
  // reputation stage: do strict sites accept the best exits?
  const tt0 = now();
  try { await trustStage(); } catch (e) { st.lastRefresh.trustErr = String(e && e.message || e).slice(0, 120); }
  st.lastRefresh.trustMs = now() - tt0;
  return status();
}

function capVerified(list) {
  if (list.length <= VERIFIED_CAP) return list;
  return [...list].sort(byScore).slice(0, VERIFIED_CAP);
}

// Continuous top-up: below POOL_TARGET fresh exits, screen the next slice of
// the cached lists (cheap) instead of waiting for the next full refresh.
async function topUp() {
  if (OFF() || st.inflight || !hook.store) return;
  const any = hook.store.state.workspaces.some(w => w.proxy && w.proxy.mode === 'auto') || (hook.store.state.settings && hook.store.state.settings.poolAutoNewWorkspaces);
  if (!any) return;
  if (st.verified.filter(freshOk).length >= envNum('PH_POOL_TARGET', POOL_TARGET)) return;
  if (!st.allCands || now() - (st.allAt || 0) > ALL_CANDS_TTL_MS) return refresh({ force: true }).catch(() => { });
  st.inflight = (async () => {
    try { return await verifyBatch(); }
    finally { st.phase = 'idle'; st.inflight = null; saveCache(); }
  })();
  return st.inflight;
}

async function trustStage() {
  const ua = require('./trust').CHROME_UA;
  const sites = testSites();
  const due = st.verified
    .filter(v => freshOk(v) && v.tier2 && !blockedCountry(v.country) && (!v.trust || now() - num(v.trust.at, 0) > TRUST_TTL_MS || sites.some(x => !(v.sites || {})[x.id])))
    .sort(byScore).slice(0, TRUST_TOP);
  if (!due.length) return;
  st.phase = 'trust';
  let i = 0; const t0 = now();
  await Promise.all(Array.from({ length: TRUST_PARTITIONS }, async (_x, p) => {
    while (i < due.length && now() - t0 < envMs('PH_POOL_TRUST_BUDGET_MS', TRUST_BUDGET_MS)) {
      const v = due[i++];
      const t = await screen.trust(`pool-trust-${p}`, v, ua, sites);
      v.sites = { ...(v.sites || {}), ...t.sites };
      v.trust = summarize(v);
      if (t.mitm) { mitmHosts.add(v.ip); v.trust.mitm = true; }
      // an assigned exit learns its verdict live (Network panel chip)
      try {
        for (const w of hook.store.state.workspaces) {
          if (w.proxy && w.proxy.enabled && w.proxy.mode === 'auto' && w.proxy.host === v.ip && Number(w.proxy.port) === Number(v.port)) {
            w.proxy.trust = { aws: v.trust.aws, google: v.trust.google, at: v.trust.at }; hook.store.save(); hook.send('state-changed', { reason: 'ws-proxy', wsId: w.id });
          }
        }
      } catch { }
      if (v.trust.pass >= 2) for (const n of (v.srcs || [v.src]).filter(Boolean)) screen.noteSource(st.srcStats, n, 'trusted');
    }
  }));
  st.verified.sort(byScore);
}
const trusted = (v) => !!(v.trust && v.trust.pass >= 1 && !v.trust.fail);

// ---- per-site table (1.5) ----
function testSites() {
  const extra = ((hook.store && hook.store.state.settings && hook.store.state.settings.poolTestSites) || [])
    .map(u => screen.siteFromUrl(u)).filter(Boolean).slice(0, 4);
  return [...screen.BUILTIN_SITES, ...extra];
}
// v.sites -> {pass, fail, aws, google, at}: fresh results only
function summarize(v) {
  const out = { pass: 0, fail: 0, at: 0, aws: null, google: null, mitm: !!(v.trust && v.trust.mitm) };
  for (const [id, r] of Object.entries(v.sites || {})) {
    if (!r || now() - num(r.at, 0) > TRUST_TTL_MS * 2) continue;
    if (r.ok === true) out.pass++; else if (r.ok === false) out.fail++;
    out.at = Math.max(out.at, num(r.at, 0));
    if (id === 'aws-signup') out.aws = r.ok; if (id === 'google') out.google = r.ok;
  }
  return out;
}
const siteOk = (v, id) => !!(v.sites && v.sites[id] && v.sites[id].ok === true && now() - num(v.sites[id].at, 0) < TRUST_TTL_MS * 2);

// ---- per-workspace exit preferences (1.5): filter, lock, remembered winners ----
function prefsOf(wsId) {
  const ws = hook.store && hook.store.getWorkspace(wsId);
  if (!ws) return null;
  if (!ws.exitPrefs || typeof ws.exitPrefs !== 'object') ws.exitPrefs = {};
  const p = ws.exitPrefs;
  p.filter = p.filter && typeof p.filter === 'object' ? p.filter : {};
  p.siteWins = p.siteWins && typeof p.siteWins === 'object' ? p.siteWins : {};
  p.locked = !!p.locked;
  return p;
}
const lockedWs = (wsId) => { const p = prefsOf(wsId); return !!(p && p.locked); };
const ccList = (s) => String(s || '').toUpperCase().split(/[\s,;]+/).filter(x => /^[A-Z]{2}$/.test(x));
function matchFilter(v, f) {
  if (!f) return true;
  if (f.site && !siteOk(v, f.site)) return false;
  const inc = ccList(f.countries), exc = ccList(f.exclude);
  if (inc.length && !inc.includes(v.country)) return false;
  if (exc.length && exc.includes(v.country)) return false;
  if (f.kind === 'residential' && v.kind !== 'residential') return false;
  if (f.kind === 'resmobile' && !(v.kind === 'residential' || v.kind === 'mobile')) return false;
  if (f.kind === 'mobile' && v.kind !== 'mobile') return false;
  if (f.maxMs && num(v.ewmaMs, 9999) > Number(f.maxMs)) return false;
  return true;
}
const mitmHosts = new Set();   // hosts caught intercepting TLS: banned for the session
const isMitm = (v) => !!((v.trust && v.trust.mitm) || mitmHosts.has(v.ip));

function mergeVerified(keep, fresh) {
  const byKey = new Map();
  for (const v of [...fresh, ...keep]) {
    if (byKey.has(keyOf(v))) continue;
    byKey.set(keyOf(v), v);
  }
  return [...byKey.values()].sort(byScore);   // capped by capVerified()
}

// ---- persistence ----
function saveCache() {
  try {
    fs.writeFileSync(cacheFile(), JSON.stringify({
      fetchedAt: st.fetchedAt, candidates: st.candidates.slice(0, 300), verified: st.verified, savedAt: now(),
      userCountry: st.userCountry, geoAt: st.geoAt, srcStats: st.srcStats
    }));
  } catch { }
}
function loadCache() {
  try {
    const raw = JSON.parse(fs.readFileSync(cacheFile(), 'utf8'));
    // a cache written by an earlier build may carry blacklisted exits (RU):
    // they never come back from disk
    if (Array.isArray(raw.verified)) st.verified = raw.verified.filter(v => !blockedCountry(v.country));
    st.fetchedAt = Number(raw.fetchedAt) || 0;
    if (raw.srcStats && typeof raw.srcStats === 'object') st.srcStats = raw.srcStats;
    if (raw.userCountry && now() - (num(raw.geoAt, 0)) < GEO_TTL_MS) setUserCountry(raw.userCountry);
  } catch { }
}

// ---- assignment ----
let hook = { send: () => { }, store: null, sessionForPartition: () => null };
function bind(send, store, sessionForPartition) { hook = { send, store, sessionForPartition }; }

// A network interface just appeared or vanished (VPN, Tailscale, Wi-Fi
// hop). Probes in the next minutes reflect the churn, not exit quality:
// open a churn window - swaps are suppressed, currently-ASSIGNED exits get
// their failure streaks forgiven - and re-verify with an extra sweep once
// the dust has settled.
function onNetworkChurn() {
  if (OFF() || !hook.store) return false;
  st.churnUntil = now() + 90 * 1000;
  const assigned = new Set(hook.store.state.workspaces
    .filter(w => w.proxy && w.proxy.enabled && w.proxy.mode === 'auto')
    .map(w => `${w.proxy.host}:${w.proxy.port}`));
  for (const v of st.verified) {
    if (assigned.has(keyOf(v))) {
      v.failStreak = 0;
      v.pageFails = 0;
      v.lastFailAt = 0;
    }
  }
  setTimeout(() => { sweep().catch(() => { }); }, 9000);   // re-verify after the change settles
  hook.send('pool-churn', { until: st.churnUntil });
  return true;
}

function usedExits() {
  const out = new Set();
  for (const w of hook.store.state.workspaces) {
    if (w.proxy && w.proxy.enabled) out.add(`${w.proxy.host}:${w.proxy.port}`);
  }
  return out;
}

// duplicate-exit census: every proxy-enabled workspace grouped by its exit
// address (scheme + host:port). The pool normally hands out one exit per
// workspace, but pick() shares an exit as a last resort when the pool runs
// dry, and custom configs can point two workspaces at the same proxy. Either
// way those workspaces share one public IP - which is exactly what identity
// separation is supposed to prevent, so the UI warns (nothing is auto-changed:
// the user may have a reason, and rotating on their behalf could break logins).
function exitDupes() {
  const store = hook.store;
  if (!store) return [];
  const groups = new Map();
  for (const w of store.state.workspaces) {
    if (!w.proxy || !w.proxy.enabled || !w.proxy.host || !w.proxy.port) continue;
    if (w.proxy.source === 'tailscale') continue;   // sharing your own exit is the point, not a leak
    const k = `${w.proxy.scheme}://${w.proxy.host}:${w.proxy.port}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push({
      wsId: w.id, num: w.num, name: w.name || `Workspace ${w.num}`,
      mode: w.proxy.mode === 'auto' ? 'auto' : 'custom',
      source: w.proxy.source || null, country: w.proxy.country || ''
    });
  }
  const out = [];
  for (const [exit, members] of groups) {
    if (members.length > 1) out.push({ exit, members });
  }
  return out;
}

// per-workspace route health census for the sidebar status dots:
//   'direct'  no proxy - traffic leaves under the user's real IP
//   'ok'      exit is in the verified pool and answered a probe recently
//   'custom'  user-configured proxy the pool does not monitor (no record,
//             no judgement - the dot stays green, the tooltip is honest)
//   'dead'    the exit stopped answering (probe fail streak hit the dead
//             bar, or the pool dropped it) and the supervisor is finding a
//             replacement; during an interface-churn window probes say
//             nothing, so failures are forgiven and nothing reads dead
//   'unknown' pool-exit route but the pool has not verified anything yet
//             this session (boot grace) - the renderer shows no dot at all
// until the first verdict lands
function exitHealth() {
  const store = hook.store;
  if (!store) return [];
  const inChurn = now() < (st.churnUntil || 0);
  const byKey = new Map(st.verified.map(v => [keyOf(v), v]));
  const out = [];
  for (const w of store.state.workspaces) {
    const p = w.proxy;
    if (!p || !p.enabled || !p.host || !p.port) {
      out.push({ wsId: w.id, state: 'direct' });
      continue;
    }
    const mode = p.mode === 'auto' ? 'auto' : 'custom';
    const v = byKey.get(`${p.host}:${p.port}`);
    if (!v) {
      out.push({
        wsId: w.id,
        state: mode === 'auto' ? (st.fetchedAt ? 'dead' : 'unknown') : 'custom',
        mode
      });
      continue;
    }
    const dead = !inChurn && ((v.failStreak || 0) >= DEAD_AFTER_STREAK || !freshOk(v));
    out.push({
      wsId: w.id,
      state: dead ? 'dead' : 'ok',
      mode,
      country: v.country || p.country || '',
      latencyMs: Math.round(num(v.ewmaMs, 0)) || num(p.latencyMs, 0) || null
    });
  }
  return out;
}

// the assignable pool for a region preference:
//   'any'  -> everything, score-ranked (proximity is already in the score)
//   'near' -> same-region exits when at least 2 exist, else everything
//   'XX'   -> exact country when any exist, else everything
// Only exits proven alive recently (fresh) are assignable; stale ones are
// last-resort so a dead pool-cache from yesterday never silently wins.
function regionPool(region) {
  const fresh = st.verified.filter(v => freshOk(v) && !blockedCountry(v.country));
  const all = fresh.length ? fresh : st.verified.filter(v => !blockedCountry(v.country));
  if (!region || region === 'any') return all;
  if (region === 'near') {
    const near = all.filter(v => clusterOf(v.country) && clusterOf(v.country) === st.userCluster);
    return near.length >= 2 ? near : all;
  }
  const exact = all.filter(v => v.country === region);
  return exact.length ? exact : all;
}

function pick(region, { exclude, wsId } = {}) {
  const used = usedExits();
  // 1.5: exclude the whole HOST, not just ip:port - lists carry the same
  // machine on many ports, and rotating "away" from a dead exit used to land
  // on another port of that same dead machine
  const exIp = exclude ? String(exclude).split(':')[0] : null;
  const pool = regionPool(region)
    .filter(v => !blockedCountry(v.country) && !isMitm(v) && (!exclude || (keyOf(v) !== exclude && v.ip !== exIp)))
    .sort(byScore);
  // free AND real-content-verified: a 204-only exit is a last resort, never
  // a preferred assignment even when it is the only unused one
  const free = pool.filter(v => !used.has(keyOf(v)) && v.tier2 !== false);
  // 1.5: an unused exit that strict sites accept beats a faster one they refuse
  // 1.5: the workspace's own filter first (site / countries / type / speed);
  // with nothing matching, fall back to the general order so a workspace is
  // never left without an exit
  const f = wsId ? (prefsOf(wsId) || {}).filter : null;
  if (f && Object.values(f).some(Boolean)) {
    const fm = free.filter(v => matchFilter(v, f));
    if (fm.length) return fm.filter(trusted)[0] || fm[0];
    st.filterMiss = { wsId, at: now() };
  }
  const freeTrusted = free.filter(trusted);
  return freeTrusted[0] || free[0] || pool[0] || null;    // prefer trusted+unused; share last-resort
}

async function applyExit(wsId, cand, region, { force = false, reload = true, why = 'manual' } = {}) {
  const store = hook.store;
  const ws = store.getWorkspace(wsId);
  if (!ws) throw new Error('no such workspace');
  // race guard: background auto-assigns only ever write over an empty
  // config or another pool exit. If the user configured a custom proxy
  // meanwhile, that wins - unless the caller is an explicit user action
  // (bulk route-all, rotate, re-enable auto, supervisor failover).
  if (!force && ws.proxy && ws.proxy.enabled && ws.proxy.mode !== 'auto') return store.sanitizeProxy(ws.proxy);
  const saved = store.setProxy(wsId, {
    enabled: true,
    scheme: cand.protocol === 'socks5' ? 'socks5' : 'http',
    host: cand.ip, port: cand.port,
    username: cand.username || '', password: cand.password || '',
    bypass: getBypass(),
    mode: 'auto', source: 'pool',
    country: cand.country || '', timezone: cand.tz || '', trust: cand.trust || null, latencyMs: Math.round(num(cand.ewmaMs, cand.ms || 0)), assignedAt: now(),
    prefRegion: region || 'any'
  });
  try {
    const { applyWorkspaceProxy } = require('./proxy');
    await applyWorkspaceProxy(wsId, hook.sessionForPartition('persist:' + wsId));
  } catch { }
  // reload:false = seamless swap: the new route covers new requests while
  // already-rendered pages keep working; nothing reloads under the user.
  hook.send('state-changed', { reason: 'ws-proxy', wsId });
  hook.send('proxy-applied', { wsId, proxy: saved, reload, why });
  return saved;
}

// ensure enough verified exits exist, warming the pool only when needed
async function ensurePool() {
  const freshCount = st.verified.filter(freshOk).length;
  if (freshCount < 4) {
    await refresh().catch(() => { });          // bounded by the check budget
  } else if (now() - st.fetchedAt > STALE_AFTER_MS) {
    refresh().catch(() => { });                // background top-up, no await
  }
}

async function assign(wsId, { region = 'any', force = false } = {}) {
  if (OFF()) throw new Error('pool disabled');
  const ws = hook.store.getWorkspace(wsId);
  if (!ws) throw new Error('no such workspace');
  await ensurePool();
  // idempotent: keep a still-fresh exit unless forced, the region changed,
  // or the exit's country landed on the blacklist (retire it)
  const cur = ws.proxy;
  if (!force && cur && cur.mode === 'auto' && cur.enabled
    && !blockedCountry(cur.country)
    && now() - (cur.assignedAt || 0) < EXIT_FRESH_MS
    && (cur.prefRegion || 'any') === (region || 'any')
    && st.verified.some(v => keyOf(v) === `${cur.host}:${cur.port}` && freshOk(v))) {
    return cur;
  }
  const cand = pick(region, { wsId });
  if (!cand) throw new Error('No verified proxy in the pool right now - try Refresh');
  return applyExit(wsId, cand, region, { force: !!force });
}

// rotate to a different verified exit. reload:true (default) lets the
// renderer reload the workspace's active tab through the new route - right
// for user-initiated rotations. The watchdog heal path passes reload:false:
// IT retries the exact failed page itself, and a proxy-applied reload would
// reload the page the webview still shows instead of the one that failed.
async function rotate(wsId, { reload = true } = {}) {
  if (OFF()) throw new Error('pool disabled');
  const ws = hook.store.getWorkspace(wsId);
  if (!ws) throw new Error('no such workspace');
  await ensurePool();
  const cur = ws.proxy && ws.proxy.enabled ? `${ws.proxy.host}:${ws.proxy.port}` : null;
  const region = (ws.proxy && ws.proxy.prefRegion) || 'any';
  const cand = pick(region, { exclude: cur, wsId });
  if (!cand) throw new Error('No alternative exit in the pool right now');
  return applyExit(wsId, cand, region, { force: true, reload });   // rotate is an explicit user action
}

// A real page in a pool-routed workspace hit a certificate error: with a
// proxy in the path that is almost always the exit intercepting TLS. Ban the
// host and move the workspace off it now (Chromium already refused the page,
// nothing leaked - but the exit is hostile and useless).
async function reportMitm(wsId) {
  const ws = hook.store && hook.store.getWorkspace(wsId);
  if (!ws || !ws.proxy || !ws.proxy.enabled || ws.proxy.mode !== 'auto') return false;
  mitmHosts.add(ws.proxy.host);
  const cur = `${ws.proxy.host}:${ws.proxy.port}`;
  const cand = pick((ws.proxy && ws.proxy.prefRegion) || 'any', { exclude: cur, wsId });
  if (!cand) return false;
  await applyExit(wsId, cand, ws.proxy.prefRegion || 'any', { force: true, reload: true, why: 'mitm' });
  return true;
}

// ---- exit browser (1.5) ----
function list({ limit = 80 } = {}) {
  const usedBy = new Map();
  for (const w of hook.store.state.workspaces) if (w.proxy && w.proxy.enabled) usedBy.set(`${w.proxy.host}:${w.proxy.port}`, w.num);
  return [...st.verified].filter(v => !blockedCountry(v.country) && !isMitm(v)).sort(byScore).slice(0, limit).map(v => ({
    key: keyOf(v), ip: v.ip, port: v.port, protocol: v.protocol, country: v.country || '', kind: v.kind || '',
    ms: Math.round(num(v.ewmaMs, v.ms || 0)), fresh: freshOk(v), cooling: !freshOk(v),
    upMin: Math.max(0, Math.round((num(v.lastOkAt, 0) - num(v.firstOkAt, num(v.lastOkAt, 0))) / 60000)),
    sites: Object.fromEntries(Object.entries(v.sites || {}).map(([k, r]) => [k, r ? r.ok : null])),
    score: scoreOf(v), usedBy: usedBy.get(keyOf(v)) || null
  }));
}
function sites() { return testSites().map(x => ({ id: x.id, label: x.label, short: x.short || x.label.split('.')[0].slice(0, 9), custom: !!x.custom })); }
function addSite(url) {
  const site = screen.siteFromUrl(url);
  if (!site) throw new Error('Not a web address');
  const set = hook.store.state.settings;
  const cur = Array.isArray(set.poolTestSites) ? set.poolTestSites : [];
  if (!cur.some(u => (screen.siteFromUrl(u) || {}).id === site.id)) set.poolTestSites = [...cur, site.url].slice(-4);
  hook.store.save();
  return sites();
}
function removeSite(id) {
  const set = hook.store.state.settings;
  set.poolTestSites = (set.poolTestSites || []).filter(u => (screen.siteFromUrl(u) || {}).id !== id);
  hook.store.save();
  return sites();
}
function getPrefs(wsId) { const p = prefsOf(wsId); return p ? { filter: { ...p.filter }, locked: p.locked, siteWins: { ...p.siteWins } } : null; }
function setPrefs(wsId, patch = {}) {
  const p = prefsOf(wsId);
  if (!p) throw new Error('no such workspace');
  if (patch.filter && typeof patch.filter === 'object') {
    const f = patch.filter;
    p.filter = {
      site: typeof f.site === 'string' ? f.site.slice(0, 80) : '',
      countries: ccList(f.countries).join(','), exclude: ccList(f.exclude).join(','),
      kind: ['residential', 'resmobile', 'mobile'].includes(f.kind) ? f.kind : '',
      maxMs: Number(f.maxMs) > 0 ? Math.min(10000, Number(f.maxMs)) : 0
    };
  }
  if (patch.locked != null) p.locked = !!patch.locked;
  hook.store.save();
  hook.send('state-changed', { reason: 'ws-proxy', wsId });
  return getPrefs(wsId);
}
async function useExit(wsId, key) {
  const v = st.verified.find(x => keyOf(x) === key);
  if (!v) throw new Error('That exit is no longer in the pool');
  const ws = hook.store.getWorkspace(wsId);
  return applyExit(wsId, v, (ws && ws.proxy && ws.proxy.prefRegion) || 'any', { force: true, reload: true, why: 'manual' });
}
// "Find an exit for this site": test candidates against the site in the
// background and switch only once one passes. Results are remembered per
// exit (v.sites) and the winner per workspace + site (exitPrefs.siteWins),
// so nothing is burned by rerolling.
const finding = new Map();
async function findFor(wsId, rawUrl, { max = 30 } = {}) {
  const site = screen.siteFromUrl(rawUrl);
  if (!site) throw new Error('Open a web page first');
  if (finding.has(wsId)) return finding.get(wsId);
  const job = (async () => {
    const ua = require('./trust').CHROME_UA;
    const p = prefsOf(wsId);
    const ws = hook.store.getWorkspace(wsId);
    const used = usedExits();
    const cur = ws && ws.proxy && ws.proxy.enabled ? `${ws.proxy.host}:${ws.proxy.port}` : null;
    const cands = st.verified.filter(v => freshOk(v) && !blockedCountry(v.country) && !isMitm(v) && v.tier2 !== false && (keyOf(v) === cur || !used.has(keyOf(v))));
    const ordered = [];
    const win = p && p.siteWins[site.id] && cands.find(v => keyOf(v) === p.siteWins[site.id]);
    if (win) ordered.push(win);
    ordered.push(...cands.filter(v => v !== win && siteOk(v, site.id)).sort(byScore));
    ordered.push(...cands.filter(v => v !== win && !(v.sites && v.sites[site.id] && v.sites[site.id].ok === false && now() - num(v.sites[site.id].at, 0) < TRUST_TTL_MS) && !siteOk(v, site.id))
      .sort((a, b) => (matchFilter(b, p && p.filter) - matchFilter(a, p && p.filter)) || byScore(a, b)));
    const queue = ordered.slice(0, max);
    let i = 0, tested = 0, found = null;
    await Promise.all(Array.from({ length: 5 }, async (_x, k) => {
      while (!found && i < queue.length) {
        const v = queue[i++];
        const r = await screen.testSite(`pool-find-${k}`, v, site, ua, 12000);
        tested++;
        v.sites = { ...(v.sites || {}), [site.id]: r };
        v.trust = summarize(v);
        if (r.mitm) mitmHosts.add(v.ip);
        if (r.ok === true && !found) found = v;
      }
    }));
    if (!found) return { ok: false, tested, site: site.id };
    if (p) { p.siteWins[site.id] = keyOf(found); hook.store.save(); }
    const saved = keyOf(found) === cur ? ws.proxy : await applyExit(wsId, found, (ws.proxy && ws.proxy.prefRegion) || 'any', { force: true, reload: true, why: 'site' });
    return { ok: true, tested, site: site.id, exit: { host: found.ip, port: found.port, country: found.country, kind: found.kind }, proxy: saved, kept: keyOf(found) === cur };
  })().finally(() => finding.delete(wsId));
  finding.set(wsId, job);
  return job;
}

// ---- real-page feedback (renderer reports load outcomes) ----
// Failures accumulate with timestamps (a failure every second counts just as
// much as three in one instant) and decay once the traffic stops failing.
function notePage(wsId, ok) {
  if (OFF() || !hook.store) return false;
  const ws = hook.store.getWorkspace(wsId);
  if (!ws || !ws.proxy || !ws.proxy.enabled) return false;
  const key = `${ws.proxy.host}:${ws.proxy.port}`;
  const v = st.verified.find(x => keyOf(x) === key);
  if (!v) return false;
  if (ok) { v.pageOks = (v.pageOks || 0) + 1; v.lastPageOkAt = now(); }
  else { v.pageFails = (v.pageFails || 0) + 1; v.lastPageFailAt = now(); v.lastFailAt = now(); }
  return true;
}

// ---- supervisor: continuous monitoring + seamless transitions ----
// Every sweep:
//   0. direct control (is the network up at all? skip silently if not)
//   1. re-probe every ASSIGNED exit (tier-1 always, real-content + throughput
//      periodically) - the exit's score and streak update live
//   2. re-probe the top standbys so a failover target is always pre-warmed
//   3. re-validate a few stale pool entries without a full refresh
//   4. swap exits that are dead (2 failed sweeps) or clearly degraded, with
//      reload:false - pages never notice
async function sweep() {
  if (OFF() || !hook.store) return;
  if (st.supervision.sweeping) return;
  st.supervision.sweeping = true;
  st.phase = 'supervising';
  hook.send('pool-sweep', { phase: 'checking' });   // quiet statusbar indicator
  try {
    st.sweepN++;
    const sup = st.supervision;
    sup.lastSweepAt = now();

    // 0. network control: probe our own check targets directly
    let netUp = await controlOk();
    if (!netUp) { sup.offlineSweeps++; return; }

    const work = hook.store.state.workspaces.filter(w => w.proxy && w.proxy.enabled && w.proxy.mode === 'auto');
    const assigned = [];
    for (const w of work) {
      const key = `${w.proxy.host}:${w.proxy.port}`;
      let v = st.verified.find(x => keyOf(x) === key);
      if (!v) {
        // exit not in the pool (restored cache, manual edit): track it live
        v = {
          ip: w.proxy.host, port: w.proxy.port, protocol: w.proxy.scheme === 'socks5' ? 'socks5' : 'http',
          username: w.proxy.username || '', password: '', country: w.proxy.country || '',
          ms: 0, ewmaMs: 0, okCount: 0, failCount: 0, failStreak: 0, tier2: !!w.proxy.username,
          lastOkAt: num(w.proxy.assignedAt, 0), verifiedAt: num(w.proxy.assignedAt, 0), pageOks: 0, pageFails: 0
        };
        st.verified.push(v);
      }
      assigned.push({ wsId: w.id, ws: w, v });
    }

    // 2. hot standbys: best fresh, unused, real-content-verified exits
    const used = usedExits();
    const standbys = st.verified
      .filter(v => freshOk(v) && !blockedCountry(v.country) && v.tier2 !== false && !used.has(keyOf(v)) && !assigned.some(a => a.v === v))
      .sort(byScore).slice(0, STANDBY_SIZE);

    // 1. probe assigned exits + standbys (and read real-page feedback)
    const probeList = [
      ...assigned.map(a => ({ v: a.v, tier2: true })),
      ...standbys.map(v => ({ v, tier2: false }))
    ];
    let pi = 0;
    const parts = [];
    for (let i = 0; i < TIER2_PARTITIONS; i++) parts.push(`pool-sup-${i}`);
    await Promise.all(parts.map(async (part) => {
      while (pi < probeList.length) {
        const my = pi++;
        const { v, tier2 } = probeList[my];
        const ms = await probe(part, v, getCheckUrl());
        noteProbe(v, ms);
        if (ms == null) continue;
        // standbys get their one-time content check the first time we warm
        // them, so a failover target is always real-world-verified
        if (!tier2 && v.tier2 == null && st.tier2Known && !v.username) {
          const r = await probeContent(part, v, getTier2Url(), { timeoutMs: TIER2_TIMEOUT_MS });
          if (r && (r.code === 200 && r.bytes >= 20)) { v.tier2 = true; v.tier2Ms = r.ms; }
          else if (r && r.code === 407) { v.tier2 = true; v.tier2Ms = r.ms; }
          else if (r) v.tier2 = false;
        }
        // deeper checks on ASSIGNED exits only, not every sweep
        if (tier2 && !v.username) {
          if (st.sweepN % BULK_EVERY_SWEEPS === 0 && st.bulkKnown) {
            const r = await probeContent(part, v, getBulkUrl(), { timeoutMs: BULK_TIMEOUT_MS, wantBytes: 12 * 1024 });
            if (r && r.code === 200 && r.bytes >= 2048) { v.kbps = Math.round((r.bytes / 1024) / Math.max(0.25, r.ms / 1000)); v.kbpsBad = 0; }
            else if (r && r.code !== 407) { v.kbpsBad = (v.kbpsBad || 0) + 1; if (v.kbpsBad >= 2) v.kbps = 0; }   // two strikes
          } else if (st.tier2Known) {
            const r = await probeContent(part, v, getTier2Url(), { timeoutMs: TIER2_TIMEOUT_MS });
            if (r && r.code === 200 && r.bytes >= 20) { v.tier2 = true; v.tier2Ms = r.ms; }
            else if (r && r.code === 407) { v.tier2 = true; v.tier2Ms = r.ms; }
            else if (r) v.tier2 = false;
          }
        }
      }
    }));

    // 3. re-validate a few stale entries (keeps the pool warm between refreshes)
    // 1.5: cooling exits (one failed / overdue probe) are re-checked in
    // parallel and come back when they answer; only an exit that failed
    // DEAD_FOR_GOOD probes in a row and has been silent for hours is forgotten
    const stale = st.verified.filter(v => !freshOk(v) && now() - num(v.lastFailAt, 0) > 60000)
      .sort((a, b) => num(b.lastOkAt, 0) - num(a.lastOkAt, 0)).slice(0, REVALIDATE_MAX);
    let si = 0;
    await Promise.all(Array.from({ length: KEEP_PARTITIONS }, async (_x, p) => {
      while (si < stale.length) { const v = stale[si++]; noteProbe(v, await probe(`pool-keep-${p}`, v, getCheckUrl())); }
    }));
    st.verified = capVerified(st.verified.filter(v => !((v.failStreak || 0) >= DEAD_FOR_GOOD && now() - num(v.lastOkAt, 0) > 3 * 3600000)));

    // 4. decisions
    for (const { wsId, ws, v } of assigned) {
      if (lockedWs(wsId) && !isMitm(v)) continue;   // 1.5: the owner locked this exit
      // page feedback decays one tick per sweep once it stops arriving
      if (now() - num(v.lastPageFailAt, 0) > 45000) v.pageFails = Math.max(0, (v.pageFails || 0) - 1);
      if (now() - num(v.lastPageOkAt, 0) > 45000) v.pageOks = Math.max(0, (v.pageOks || 0) - 1);
      const recentFails = (v.pageFails || 0) >= 3 && (now() - num(v.lastPageFailAt, 0) < 45000);
      // interface churn (VPN/Tailscale just came up or down): probes in
      // this window say nothing about the exit - forgive and hold
      const inChurn = now() < (st.churnUntil || 0);
      // owner policy: a blacklisted-country exit (RU by default) is retired
      // even while alive - every site blocks it, so alive is worthless
      const retired = !inChurn && blockedCountry(v.country || ws.proxy.country);
      const dead = !inChurn && (retired || isMitm(v) || (v.failStreak || 0) >= DEAD_AFTER_STREAK);
      // 1.5: an exit strict sites refuse is degraded too (upgraded when idle)
      const degraded = !inChurn && !!((num(v.ewmaMs, 9999) > DEGRADED_MS) || v.tier2 === false || (v.kbps != null && v.kbps < BULK_MIN_KBPS) || recentFails || (v.trust && v.trust.fail > 0));
      if (!dead && !degraded) continue;

      const region = (ws.proxy && ws.proxy.prefRegion) || 'any';
      const curScore = scoreOf(v);
      const best = pick(region, { exclude: keyOf(v), wsId });
      if (!best) continue;
      const bestScore = scoreOf(best);
      const shared = usedExits().has(keyOf(best));
      const t = now();
      const cooled = !st.lastSwapAt[wsId] || (t - st.lastSwapAt[wsId]) > envMs('PH_POOL_SWAP_COOLDOWN_MS', SWAP_COOLDOWN_MS);
      // dead exits swap immediately (sharing an exit beats no exit at all);
      // degraded exits need a free standby, a clear margin and the cooldown
      if (dead) {
        await swapExit(wsId, ws, v, best, retired ? 'blocked' : 'dead');
      } else if (degraded && cooled && !shared && !inUse(wsId) && bestScore >= curScore + envNum('PH_POOL_UPGRADE_MARGIN', UPGRADE_MARGIN)) {
        await swapExit(wsId, ws, v, best, 'upgrade');
      }
    }
    sup.sweeps++;
    saveCache();
  } catch { /* a sweep never breaks the app */ }
  finally {
    st.supervision.sweeping = false;
    if (!st.inflight) st.phase = 'idle';   // a refresh in flight owns the phase
    hook.send('pool-sweep', { phase: 'idle' });
  }
}

async function controlOk() {
  // direct (unproxied) reachability: check target, then tier-2, then geo.
  // Only when every oracle is down do we call the machine offline and skip.
  for (const url of [getCheckUrl(), getTier2Url(), getGeoUrl()]) {
    if (await fetchOk(url, 5000)) return true;
  }
  return false;
}

async function swapExit(wsId, ws, oldEntry, cand, reason) {
  try {
    const region = (ws.proxy && ws.proxy.prefRegion) || 'any';
    const saved = await applyExit(wsId, cand, region, { force: true, reload: false, why: reason });
    st.lastSwapAt[wsId] = now();
    st.supervision.rotations++;
    // the old exit is retired from the assignable pool until it proves itself
    if (reason !== 'upgrade') oldEntry.failStreak = Math.max(oldEntry.failStreak || 0, DEAD_AFTER_STREAK);
    hook.send('pool-rotation', {
      wsId, reason,
      old: { host: oldEntry.ip, port: oldEntry.port, country: oldEntry.country || '', latencyMs: Math.round(num(oldEntry.ewmaMs, oldEntry.ms || 0)) },
      proxy: saved
    });
    return true;
  } catch { return false; }
}

// watchdog entry: called when a page fails with a network-flavoured error.
// The supervisor usually catches dead exits first; this is the visible-error
// backstop. PROBE-GATED: one quick tier-1 probe of the CURRENT exit decides
// before anything rotates - a page can fail for the site's own reasons
// (timeout, refused, bad DNS), and blindly rotating a healthy exit for a dead
// site churned routes for nothing. Only a probe-dead exit rotates, and the
// page that failed is retried through the new route by the caller.
const healLog = new Map();   // wsId -> {t, n}
async function healInner(wsId) {
  if (OFF()) return { rotated: false };
  const ws = hook.store.getWorkspace(wsId);
  if (!ws || !ws.proxy || !ws.proxy.enabled || ws.proxy.mode !== 'auto') return { rotated: false };
  if (lockedWs(wsId)) return { rotated: false, locked: true };
  const l = healLog.get(wsId) || { t: 0, n: 0 };
  const t = now();
  if (t - l.t > 10 * 60 * 1000) l.n = 0;         // window reset
  if (t - l.t < 12000 || l.n >= 16) return { rotated: false, limited: true };
  l.t = t; l.n += 1; healLog.set(wsId, l);
  // blame-check: is the assigned exit actually dead? The probe feeds the
  // exit's live score either way, so a false alarm still costs nothing.
  try {
    const key = `${ws.proxy.host}:${ws.proxy.port}`;
    const v = st.verified.find(x => keyOf(x) === key);
    if (v) {
      const ms = await probe('pool-heal', v, getCheckUrl(), 4000);
      noteProbe(v, ms);
      if (ms != null) return { rotated: false, exitAlive: true };
    }
  } catch { /* fall through and rotate */ }
  try {
    // reload:false - the page that failed is retried by the renderer's
    // did-fail-load handler itself, at its exact URL
    const proxy = await rotate(wsId, { reload: false });
    return { rotated: true, proxy };
  } catch { return { rotated: false, reason: 'no exit available' }; }
}
// heals are serialized: the probe rides the shared 'pool-heal' scratch
// session, and two failing tabs probing at once would read each other's
// proxy rules and blame the wrong exit
let healChain = Promise.resolve();
function heal(wsId) {
  const run = healChain.then(() => healInner(wsId));
  healChain = run.catch(() => { });
  return run;
}

async function bulk() {
  if (OFF()) return [];
  const ids = hook.store.state.workspaces.map(w => w.id);
  const out = [];
  for (const id of ids) { try { out.push(await assign(id, { force: true })); } catch { } }
  return out;
}

function regions() {
  const counts = new Map();
  for (const v of st.verified) {
    if (!freshOk(v)) continue;
    const c = v.country || '??';
    counts.set(c, (counts.get(c) || 0) + 1);
  }
  return [...counts.entries()].map(([country, count]) => ({ country, count })).sort((a, b) => b.count - a.count);
}

function status() {
  const fresh = st.verified.filter(freshOk);
  const best = [...fresh].sort(byScore)[0] || st.verified[0];
  return {
    phase: st.phase, checking: st.inflight ? (st.checking || 0) : 0, fetchedAt: st.fetchedAt, ageSec: st.fetchedAt ? Math.round((now() - st.fetchedAt) / 1000) : null,
    candidates: st.candidates.length, verified: st.verified.length, usable: fresh.length,
    weak: fresh.filter(v => v.tier2 === false).length,
    trusted: fresh.filter(trusted).length,
    target: envNum('PH_POOL_TARGET', POOL_TARGET), cooling: st.verified.length - fresh.length,
    kinds: { residential: fresh.filter(v => v.kind === 'residential').length, mobile: fresh.filter(v => v.kind === 'mobile').length, datacenter: fresh.filter(v => v.kind === 'datacenter').length },
    refused: fresh.filter(v => v.trust && v.trust.fail).length,
    screen: st.lastScreen || null, lastRefresh: st.lastRefresh || null,
    sourceYield: Object.fromEntries(Object.entries(st.srcStats).map(([k, s]) => [k, { tried: Math.round(s.tried), alive: Math.round(s.alive), trusted: Math.round(s.trusted) }])),
    best: best ? { ...best, password: undefined, score: scoreOf(best) } : null,
    sources: st.sources, regions: regions(),
    userCountry: st.userCountry || null,
    supervision: {
      everyMs: envMs('PH_POOL_SUPERVISE_MS', SUPERVISE_EVERY_MS),
      lastSweepAt: st.supervision.lastSweepAt || null,
      sweeps: st.supervision.sweeps, rotations: st.supervision.rotations,
      offlineSweeps: st.supervision.offlineSweeps, sweeping: st.supervision.sweeping
    }
  };
}

// ---- env (tests override sources/check URLs/timings) ----
function getSources() {
  const env = process.env.PH_POOL_SOURCES;
  if (env) {
    try {
      const arr = JSON.parse(env);
      if (Array.isArray(arr) && arr.length) return arr.map((s, i) => ({
        name: `src-${i}`, url: String(s.url), protocol: s.protocol === 'http' ? 'http' : 'socks5',
        geonode: !!s.geonode, format: s.format === 'scheme' ? 'scheme' : 'plain'
      }));
    } catch { }
  }
  return DEFAULT_SOURCES;
}
function getCheckUrl() { return process.env.PH_POOL_CHECK_URL || 'https://www.gstatic.com/generate_204'; }
function getTier2Url() { return process.env.PH_POOL_TIER2_URL || 'https://www.cloudflare.com/cdn-cgi/trace'; }
function getBulkUrl() { return process.env.PH_POOL_BULK_URL || 'https://speed.cloudflare.com/__down?bytes=25000'; }
function getGeoUrl() { return process.env.PH_POOL_GEO_URL || 'https://www.cloudflare.com/cdn-cgi/trace'; }
function getBypass() { return process.env.PH_POOL_BYPASS || '<local>'; }

let timer = null;
let superviseTimer = null;
let topUpTimer = null;
function init() {
  if (process.env.PH_POOL_OFF) return;      // tests that must not touch the network
  loadCache();
  detectUserCountry().catch(() => { });     // refresh if stale, best effort
  const anyAuto = hook.store && hook.store.state.workspaces.some(w => w.proxy && w.proxy.mode === 'auto');
  const wantAuto = anyAuto || (hook.store && hook.store.state.settings && hook.store.state.settings.poolAutoNewWorkspaces);
  if (wantAuto && (st.verified.filter(freshOk).length < 4 || now() - st.fetchedAt > STALE_AFTER_MS)) refresh().catch(() => { });
  if (!timer) { timer = setInterval(() => { refresh().catch(() => { }); }, REFRESH_EVERY_MS); timer.unref?.(); }
  if (!topUpTimer) { topUpTimer = setInterval(() => { topUp().catch(() => { }); }, TOPUP_EVERY_MS); topUpTimer.unref?.(); }
  // the supervisor: continuous exit monitoring + seamless failover
  if (!superviseTimer) {
    const every = envMs('PH_POOL_SUPERVISE_MS', SUPERVISE_EVERY_MS);
    setTimeout(() => sweep().catch(() => { }), Math.min(3000, every)).unref?.();
    superviseTimer = setInterval(() => { sweep().catch(() => { }); }, every);
    superviseTimer.unref?.();
    st.supervision.everyMs = every;
  }
  // bulk-target control, refreshed lazily (fail-open: unknown = try it)
  if (!st.bulkKnownAt || now() - st.bulkKnownAt > 10 * 60 * 1000) {
    st.bulkKnownAt = now();
    controlTarget(getBulkUrl(), { wantBytes: 4096 }).then(ok => { st.bulkKnown = ok; }).catch(() => { });
  }
}

// one-time upgrade: workspaces that never had a proxy at all get a pool exit
// automatically - the "I expected them to auto enable" behaviour.
async function migrate() {
  if (process.env.PH_POOL_OFF) return 0;
  const store = hook.store;
  if (!store) return 0;
  const settings = store.state.settings || {};
  if (settings.poolMigrated) return 0;
  if (settings.poolAutoNewWorkspaces === false) { store.state.settings.poolMigrated = true; store.save(); return 0; }
  const plain = store.state.workspaces.filter(w => !w.proxy);
  if (!plain.length) { store.state.settings.poolMigrated = true; store.save(); return 0; }
  let n = 0;
  for (const w of plain) {
    try { await assign(w.id); n++; } catch { }
  }
  store.state.settings.poolMigrated = true;
  store.save();
  if (n && hook.send) {
    hook.send('pool-migrated', { count: n });
    for (const w of plain) hook.send('state-changed', { reason: 'ws-proxy', wsId: w.id });
  }
  return n;
}

module.exports = { list, sites, addSite, removeSite, getPrefs, setPrefs, useExit, findFor, topUp, reportMitm, noteActivity, blockedCountry, DEFAULT_BLOCKED, init, bind, refresh, status, assign, rotate, heal, bulk, regions, migrate, notePage, sweep, sweepNow: sweep, exitDupes, exitHealth, _st: st, onNetworkChurn };
