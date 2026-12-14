// Privacy helpers (1.5): link-tracking removal, plain-HTTP upgrade on free
// community exits, third-party cookie blocking. Pure functions + the small
// policy lookups the request hooks need.
const { store } = require('./store');

// ---- tracking parameters ----
// Click / campaign identifiers that exist only to follow you from one site to
// the next. Removing them changes nothing about the page you land on.
const TRACK_EXACT = new Set([
  'fbclid', 'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'yclid', 'twclid', 'ttclid', 'li_fat_id',
  'igshid', 'igsh', 'mc_eid', 'mc_cid', '_hsenc', '_hsmi', '__hssc', '__hstc', '__hsfp', 'hsctatracking',
  'mkt_tok', 'oly_anon_id', 'oly_enc_id', 'vero_id', 'vero_conv', 'rb_clickid', 's_cid', 'epik', 'srsltid',
  'ncid', 'wickedid', 'irclickid', 'sc_cid', '_openstat', 'ef_id', 'cvid', 'oicd', 'spm', 'scm', 'yclid'
]);
const TRACK_PREFIX = ['utm_', 'pk_', 'mtm_', 'hsa_', 'ga_'];
const isTrackParam = (k) => { const l = k.toLowerCase(); return TRACK_EXACT.has(l) || TRACK_PREFIX.some(p => l.startsWith(p)); };

// sites whose own flows need these on their own pages (ad dashboards, analytics)
const TRACK_KEEP_HOSTS = /(^|\.)(google\.com|googleadservices\.com|doubleclick\.net|facebook\.com|analytics\.google\.com|ads\.microsoft\.com|ads\.tiktok\.com)$/i;

function stripTracking(rawUrl) {
  let u;
  try { u = new URL(rawUrl); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || !u.search || TRACK_KEEP_HOSTS.test(u.hostname)) return null;
  const keys = [...u.searchParams.keys()];
  const bad = keys.filter(isTrackParam);
  if (!bad.length) return null;
  for (const k of new Set(bad)) u.searchParams.delete(k);
  let out = u.toString();
  if (!u.searchParams.toString()) out = out.replace(/\?(?=#|$)/, '');
  return out;
}

// ---- plain HTTP on community exits ----
const LOCALISH = /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|\[?::1\]?|[^.]+|.+\.(local|lan|home|internal|localhost))$/i;
function httpsUpgrade(rawUrl, wsId) {
  if (!wsId || !/^http:\/\//i.test(rawUrl)) return null;
  const s = store.state.settings;
  if (s.httpsOnlyPool === false) return null;
  const ws = store.getWorkspace(wsId);
  if (!ws || !ws.proxy || !ws.proxy.enabled || ws.proxy.mode !== 'auto') return null;   // free pool only
  let u;
  try { u = new URL(rawUrl); } catch { return null; }
  if (LOCALISH.test(u.hostname)) return null;
  if ((ws.httpAllow || []).includes(u.hostname)) return null;
  u.protocol = 'https:';
  if (u.port === '80') u.port = '';
  return u.toString();
}

// ---- third-party cookies ----
// registrable domain, close enough without the full public-suffix list
const SLD2 = new Set(['co', 'com', 'net', 'org', 'gov', 'ac', 'edu', 'ltd', 'plc', 'or', 'ne', 'go', 'mil', 'nom', 'sch', 'me']);
function siteOf(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':')) return h;
  const p = h.split('.');
  if (p.length <= 2) return h;
  const tld = p[p.length - 1], sld = p[p.length - 2];
  return (tld.length === 2 && SLD2.has(sld)) ? p.slice(-3).join('.') : p.slice(-2).join('.');
}
const block3p = (wsId) => { const ws = wsId && store.getWorkspace(wsId); return !!(ws && ws.block3pCookies); };
function isThirdParty(details) {
  if (details.resourceType === 'mainFrame') return false;
  let top = '';
  try { top = details.webContents ? details.webContents.getURL() : ''; } catch { }
  if (!top) { try { top = details.referrer || ''; } catch { } }
  let a, b;
  try { a = new URL(details.url).hostname; b = new URL(top).hostname; } catch { return false; }
  return !!b && siteOf(a) !== siteOf(b);
}

module.exports = { stripTracking, httpsUpgrade, siteOf, block3p, isThirdParty, isTrackParam };
