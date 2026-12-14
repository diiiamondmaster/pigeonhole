// Pigeonhole - self-update from GitHub Releases.
// The app ships as a portable zip: the program lives in one folder, every bit
// of user data (workspaces, vault, settings, per-workspace browser profiles)
// lives in the OS app-data folder. Swapping the program folder therefore never
// touches user data - that is the entire data-safety story.
//
// Flow: check the GitHub Releases feed (stable channel = /releases/latest,
// beta channel = the newest release of any kind, prereleases included) ->
// semver compare (with prerelease ordering) -> background download into
// %TEMP% -> the update "applies on quit": when the user quits (or clicks
// Restart & update) a detached PowerShell helper waits for this process to
// exit, unzips the new build over the program folder and relaunches it.
const { app, net } = require('electron');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const RELEASES_LATEST_API = process.env.PH_UPDATE_API ||
  'https://api.github.com/repos/diiiamondmaster/pigeonhole/releases/latest';
const RELEASES_LIST_API = process.env.PH_UPDATE_LIST_API ||
  'https://api.github.com/repos/diiiamondmaster/pigeonhole/releases?per_page=50';
// matches Pigeonhole-1.0.6-win-x64.zip and Pigeonhole-1.1.0-beta.1-win-x64.zip
const ASSET_RE = /^pigeonhole-(\d+(?:\.\d+)*(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?)-win-x64\.zip$/i;

// "1.2.3" or "1.2.3-beta.1" -> { core:[1,2,3], pre:['beta',1] | null }
function parseVer(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(String(v || '').trim());
  if (!m) return { core: [0, 0, 0], pre: null };
  return {
    core: [Number(m[1]), Number(m[2]), Number(m[3])],
    pre: m[4] ? m[4].split('.').map(x => /^\d+$/.test(x) ? Number(x) : x) : null
  };
}
// full semver ordering, prereleases included:
// 1.0.5 < 1.1.0-beta.1 < 1.1.0-beta.2 < 1.1.0-rc.1 < 1.1.0
function isNewer(a, b) {
  const x = parseVer(a), y = parseVer(b);
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] > y.core[i];
  const px = x.pre, py = y.pre;
  if (!px && !py) return false;            // 1.1.0 vs 1.1.0
  if (!px) return true;                    // a plain release beats any prerelease
  if (!py) return false;
  for (let i = 0; i < Math.min(px.length, py.length); i++) {
    const p = px[i], q = py[i];
    if (p === q) continue;
    const pn = typeof p === 'number', qn = typeof q === 'number';
    if (pn && qn) return p > q;            // numeric identifiers compare numerically
    if (pn !== qn) return qn;              // ...and always beat alphanumeric ones
    return String(p) > String(q);          // alphanumeric compare lexically
  }
  return px.length > py.length;            // more identifiers = higher precedence
}
const psq = (s) => String(s).replace(/'/g, "''");   // powershell single-quote escape

// zip magic: every release asset is a zip. Captive portals and broken
// proxies happily answer HTTP 200 with an HTML page, and a truncated
// download can still end with a clean stream 'end' - so anything that is
// about to be armed for install must at least LOOK like a zip.
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);   // "PK\x03\x04"
function looksLikeZip(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(4);
    const n = fs.readSync(fd, buf, 0, 4, 0);
    fs.closeSync(fd);
    return n === 4 && buf.equals(ZIP_MAGIC);
  } catch { return false; }
}

function get(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = net.request({ url });
    for (const [k, v] of Object.entries(headers)) req.setHeader(k, v);
    const chunks = [];
    req.on('response', (res) => {
      // a response stream that errors without a listener re-throws into the
      // main process (the boot/random "A JavaScript error occurred" dialogs:
      // ERR_TUNNEL_CONNECTION_FAILED behind a broken system proxy is the
      // classic trigger for a self-update check)
      res.on('error', (e) => reject(e));
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

// streamed download with progress (no full-file buffering: the zip is ~130 MB)
function downloadFile(url, dest, onProgress) {
  return new Promise((resolve, reject) => {
    const req = net.request({ url });
    req.setHeader('User-Agent', 'pigeonhole-updater');
    const out = fs.createWriteStream(dest);
    let received = 0, total = 0, done = false;
    const bail = (err) => {
      if (done) return; done = true;
      try { out.close(); } catch { }
      try { fs.unlinkSync(dest); } catch { }   // never keep a partial zip
      reject(err);
    };
    req.on('response', (res) => {
      total = Number(res.headers['content-length'] || 0);
      if (res.statusCode !== 200) {
        try { res.destroy(); } catch { }
        bail(new Error('Download answered HTTP ' + res.statusCode));
        return;
      }
      res.on('data', (c) => {
        received += c.length;
        out.write(c);
        if (total && onProgress) onProgress(Math.min(100, Math.round(received / total * 100)));
      });
      // same guarantee as get(): an unlistened stream error is a dialog
      res.on('error', (e) => bail(e));
      res.on('aborted', () => bail(new Error('Download interrupted')));
      res.on('end', () => out.end(() => {
        // a body shorter than the announced content-length is a truncated
        // download: refuse it, never arm a half zip for install
        if (total && received !== total) return bail(new Error(`Download truncated: got ${received} of ${total} bytes`));
        if (!done) { done = true; resolve({ bytes: received }); }
      }));
    });
    req.on('error', bail);
    req.end();
  });
}

function createUpdater(send, hooks = {}) {
  const st = {
    phase: 'idle', current: app.getVersion(), channel: 'stable',
    latest: null, hasUpdate: false, size: 0, isPrerelease: false, isDowngrade: false,
    assetName: '', assetUrl: '', zipPath: null, error: null, _applied: false
  };
  const pendingFile = () => path.join(app.getPath('userData'), 'pending-update.json');
  const snap = () => ({ current: st.current, latest: st.latest, hasUpdate: st.hasUpdate, size: st.size, channel: st.channel, prerelease: st.isPrerelease, downgrade: st.isDowngrade, phase: st.phase, error: st.error, zipReady: !!(st.zipPath && fs.existsSync(st.zipPath)) });
  const GH_HEADERS = { 'User-Agent': 'pigeonhole-updater', 'Accept': 'application/vnd.github+json' };

  // ---- detached helper: waits for exit, unzips over the program folder ----
  function spawnHelper(appDir, zip, relaunch, pid) {
    // unpredictable names + exclusive create: a predictable helper path in
    // the shared temp dir is a code-exec vector on multi-user machines
    const uniq = crypto.randomBytes(6).toString('hex');
    const scriptPath = path.join(os.tmpdir(), `pigeonhole-update-${uniq}.cmd`);
    const log = path.join(os.tmpdir(), `pigeonhole-update-${uniq}.log`);
    const exe = path.join(appDir, 'Pigeonhole.exe');
    const ps =
      `$p=${pid}; $log='${psq(log)}'; $zip='${psq(zip)}'; $dir='${psq(appDir)}'; ` +
      `try { while (Get-Process -Id $p -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 700 }; ` +
      `$ok=$false; foreach ($i in 1..5) { try { Expand-Archive -LiteralPath $zip -DestinationPath $dir -Force; $ok=$true; break } catch { Start-Sleep -Seconds 2 } }; ` +
      `if ($ok) { Set-Content $log ('updated to ${psq(String(st.latest || ''))} at ' + (Get-Date)); Remove-Item $zip -ErrorAction SilentlyContinue; ` +
      `${relaunch ? `Start-Process -FilePath '${psq(exe)}'; ` : ''}` +
      `} else { Set-Content $log 'extract failed after 5 attempts' } ` +
      `} catch { Set-Content $log $_.Exception.Message }`;
    const cmd = [
      '@echo off',
      `powershell -NoProfile -ExecutionPolicy Bypass -Command "${ps.replace(/"/g, '')}"`,
      '(goto) 2>nul & del "%~f0"'
    ].join('\r\n') + '\r\n';
    fs.writeFileSync(scriptPath, cmd, 'utf8');
    const child = spawn('cmd.exe', ['/c', scriptPath], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    return scriptPath;
  }

  // ---- check GitHub for a newer release ----
  // stable channel: the latest regular release (/releases/latest).
  // beta channel: the newest release of ANY kind - prereleases included, but
  // a newer stable release also qualifies, so the beta user never lags behind.
  async function check({ silent = false, channel } = {}) {
    st.phase = 'checking'; st.error = null; st.isDowngrade = false;
    try {
      const ch = channel || (typeof hooks.getChannel === 'function' ? hooks.getChannel() : null) || 'stable';
      st.channel = ch;
      let rel = null;
      if (ch === 'beta') {
        const res = await get(RELEASES_LIST_API, GH_HEADERS);
        if (res.status !== 200) throw new Error('GitHub answered HTTP ' + res.status + (res.status === 403 ? ' (rate limited?)' : ''));
        const rels = JSON.parse(res.body.toString('utf8'));
        if (!Array.isArray(rels)) throw new Error('Unexpected release feed');
        // the NEWEST by version, not the first in GitHub's list: GitHub sorts
        // tags as text, so "beta.11" came after "beta.9" and beta users were
        // offered beta.9 forever (1.5.1 fix)
        const ok = rels.filter(r => !r.draft && (r.assets || []).some(a => ASSET_RE.test(a.name || '')) && String(r.tag_name || '').replace(/^v/, ''));
        rel = ok.reduce((best, r) => !best || isNewer(String(r.tag_name).replace(/^v/, ''), String(best.tag_name).replace(/^v/, '')) ? r : best, null);
        if (!rel) throw new Error('No release with a Windows zip asset is available');
      } else {
        const res = await get(RELEASES_LATEST_API, GH_HEADERS);
        if (res.status !== 200) throw new Error('GitHub answered HTTP ' + res.status + (res.status === 403 ? ' (rate limited?)' : ''));
        rel = JSON.parse(res.body.toString('utf8'));
      }
      const tag = String(rel.tag_name || '').replace(/^v/, '');
      const asset = (rel.assets || []).find(a => ASSET_RE.test(a.name || ''));
      if (!tag || !asset) throw new Error('The latest release has no Windows zip asset');
      st.latest = tag;
      st.isPrerelease = !!rel.prerelease;
      st.assetName = asset.name;
      st.assetUrl = asset.browser_download_url;
      st.size = asset.size || 0;
      st.hasUpdate = isNewer(tag, st.current);
      // settling back on stable: the running build is NEWER than the latest
      // stable release (a beta with the toggle now off). Offer the step
      // DOWN as a deliberate choice - it applies exactly like an update.
      st.isDowngrade = !st.hasUpdate && ch === 'stable' && isNewer(st.current, tag);
      if (st.hasUpdate || st.isDowngrade) {
        st.hasUpdate = true;
        send('update-available', { current: st.current, latest: st.latest, size: st.size, channel: st.channel, prerelease: st.isPrerelease, downgrade: st.isDowngrade });
      }
    } catch (e) {
      st.error = e.message; st.hasUpdate = false;
      if (!silent) send('update-error', { message: e.message });
    }
    st.phase = 'idle';
    return snap();
  }

  // ---- background download; arms apply-on-quit ----
  async function download() {
    if (st.phase === 'downloading') return snap();
    if (st.zipPath && fs.existsSync(st.zipPath)) return snap();
    if (!st.hasUpdate || !st.assetUrl) { st.error = 'Nothing to download'; return snap(); }
    st.phase = 'downloading'; st.error = null;
    const dest = path.join(os.tmpdir(), 'pigeonhole-' + st.assetName);
    try {
      send('update-download-progress', { pct: 0 });
      await downloadFile(st.assetUrl, dest, (pct) => send('update-download-progress', { pct }));
      // hardening: the bytes are on disk but not yet trusted. A zip-magic and
      // an API-size check catch captive portals, proxy junk and truncation
      // BEFORE anything is armed for install.
      if (!looksLikeZip(dest)) throw new Error('The downloaded file is not a zip - a proxy or portal may have interfered');
      if (st.size > 0) {
        const got = fs.statSync(dest).size;
        if (got !== st.size) throw new Error(`Download size mismatch: got ${got} bytes, expected ${st.size}`);
      }
      st.zipPath = dest; st.phase = 'ready';
      fs.writeFileSync(pendingFile(), JSON.stringify({ zip: dest, version: st.latest, size: st.size, at: Date.now(), downgrade: !!st.isDowngrade }), 'utf8');
      send('update-ready', { current: st.current, latest: st.latest, size: st.size });
    } catch (e) {
      try { fs.rmSync(dest, { force: true }); } catch { }   // never keep a rejected download
      st.phase = 'idle'; st.error = e.message;
      send('update-error', { message: e.message });
    }
    return snap();
  }

  // ---- apply: write helper script, spawn it detached, exit (restart mode) ----
  function install(mode = 'restart') {
    if (st._applied) return { ok: true };
    let zip = st.zipPath;
    if (!zip || !fs.existsSync(zip)) {
      try {
        const p = JSON.parse(fs.readFileSync(pendingFile(), 'utf8'));
        if (p.zip && fs.existsSync(p.zip) && looksLikeZip(p.zip)) { zip = p.zip; st.latest = st.latest || p.version; }
      } catch { }
    }
    if (!zip) return { ok: false, error: 'No update has been downloaded yet' };
    if (!app.isPackaged) return { ok: false, error: 'Dev builds do not self-install - download the release zip instead' };
    if (process.platform !== 'win32') return { ok: false, error: 'Self-update currently supports Windows only' };
    const appDir = path.dirname(process.execPath);
    try { fs.accessSync(appDir, fs.constants.W_OK); } catch {
      return { ok: false, error: 'No write access to the program folder - extract the release zip by hand' };
    }
    st._applied = true;
    try { hooks.beforeExit?.(); } catch { }        // flush the store before exit
    spawnHelper(appDir, zip, mode === 'restart', process.pid);
    try { fs.rmSync(pendingFile(), { force: true }); } catch { }
    if (mode === 'restart') app.exit(0);
    return { ok: true };
  }

  // boot: a pending update from an earlier session (crash / quit never ran)
  function reconcilePending() {
    try {
      if (!fs.existsSync(pendingFile())) return;
      const p = JSON.parse(fs.readFileSync(pendingFile(), 'utf8'));
      const badFile = !p.zip || !fs.existsSync(p.zip)
        || !looksLikeZip(p.zip)
        || (Number.isFinite(p.size) && p.size > 0 && (() => { try { return fs.statSync(p.zip).size !== p.size; } catch { return true; } })());
      if (badFile || (!isNewer(p.version, st.current) && !p.downgrade)) {
        fs.rmSync(pendingFile(), { force: true });   // already applied, zip gone, or not a zip we trust
        return;
      }
      st.zipPath = p.zip; st.latest = p.version; st.size = p.size || 0; st.hasUpdate = true; st.phase = 'ready';
      send('update-ready', { current: st.current, latest: st.latest, size: st.size });
    } catch { try { fs.rmSync(pendingFile(), { force: true }); } catch { } }
  }

  // quit path: apply quietly, no relaunch (the user is leaving anyway)
  function applyPendingOnQuit() {
    if (st._applied) return;
    try {
      if (!fs.existsSync(pendingFile())) return;
      const p = JSON.parse(fs.readFileSync(pendingFile(), 'utf8'));
      if (p.zip && fs.existsSync(p.zip)) install('quit');
      else fs.rmSync(pendingFile(), { force: true });
    } catch { }
  }

  async function autoCheck() {
    try { const r = await check({ silent: true }); if (r.hasUpdate && !r.downgrade) await download(); } catch { }
  }

  return { check, download, install, autoCheck, reconcilePending, applyPendingOnQuit, snap };
}

module.exports = { createUpdater, parseVer, isNewer };
