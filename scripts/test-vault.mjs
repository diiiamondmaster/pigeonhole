#!/usr/bin/env node
// v1.2.0-beta.9 E2E suite: vault import (JSON), the counterpart to export.
// Boots the app pool-less and drives the import through the same channel the
// file dialog ends in (payload.data), proving:
//   V1  a workspace matched BY NAME gets its empty identity filled and its
//       accounts added, with an exact report
//   V2  a second import never overwrites the live identity, and re-importing
//       the same origin+email UPDATES the stored password (upsert, not dup)
//   V3  a file entry naming an unknown workspace is counted, not guessed
//   V4  a password-less account entry is skipped - an empty string can never
//       clobber a stored secret
//   V5  a non-vault JSON is rejected with a readable error
//   V6  the imported secret round-trips: the vault hands back exactly the
//       password that the file carried
import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_PORT = 8191;
const CDP_PORT = 9245;
const CFG = '/tmp/vault-cfg';

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? '  [' + String(detail).slice(0, 300) + ']' : ''}`); }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const staticSrv = http.createServer((req, res) => {
  try {
    let rel = decodeURIComponent((req.url || '/').split('?')[0]);
    if (rel === '/') rel = '/index.html';
    const file = path.join(ROOT, 'app', path.normalize(rel));
    if (!file.startsWith(path.join(ROOT, 'app'))) { res.statusCode = 403; return res.end(); }
    res.setHeader('content-type', MIME[path.extname(file)] || 'application/octet-stream');
    res.end(fs.readFileSync(file));
  } catch { res.statusCode = 404; res.end('nf'); }
});

let APP = null;
const ev = (fn, ...args) => APP.page.evaluate(fn, ...args);
const snap = async () => (await ev(() => window.pigeonhole.state()));

async function bootApp() {
  const env = {
    ...process.env,
    PH_E2E: '1', PH_POOL_OFF: '1', PH_APP_URL: `http://127.0.0.1:${APP_PORT}/index.html`,
    XDG_CONFIG_HOME: CFG, DISPLAY: process.env.DISPLAY || ':96', ELECTRON_ENABLE_LOGGING: '1',
    PH_UPDATE_DELAY: '999999'
  };
  const errLog = fs.createWriteStream(CFG + '-electron.log');
  const elec = spawn(path.join(ROOT, 'node_modules/electron/dist/electron'),
    [ROOT, '--serve-dev', `--remote-debugging-port=${CDP_PORT}`, '--no-sandbox', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
    { env, stdio: ['ignore', 'ignore', 'pipe'] });
  elec.stderr.on('data', d => errLog.write(d));
  const t0 = Date.now();
  let browser = null;
  while (!browser) {
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`); }
    catch { if (Date.now() - t0 > 40000) throw new Error('electron never came up'); await sleep(400); }
  }
  let page = null;
  while (!page) {
    for (const ctx of browser.contexts()) for (const p of ctx.pages()) if (p.url().startsWith(`http://127.0.0.1:${APP_PORT}`)) page = p;
    if (!page) await sleep(300);
  }
  await sleep(2000);
  return { page, elec, browser };
}

async function main() {
  await new Promise(r => staticSrv.listen(APP_PORT, '127.0.0.1', r()));
  fs.rmSync(CFG, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  APP = await bootApp();
  console.log('[suite] app up');

  // a target workspace with a known name and an empty vault
  const ws2 = (await ev(async () => (await window.pigeonhole.workspaces.create({})).id));
  await ev(async ([id]) => { await window.pigeonhole.workspaces.rename(id, 'Import Target'); }, [ws2]);
  const target = (await snap()).workspaces.find(w => w.id === ws2);
  check('setup: the target workspace exists, unnamed identity, no accounts', !!target && target.name === 'Import Target' && !target.identity && target.accountCount === 0, JSON.stringify(target && { name: target.name, id: !!target.identity, a: target.accountCount }));

  const vaultFile = (identity, accounts) => ({
    exportedAt: new Date().toISOString(),
    warning: 'plain text',
    workspaces: [{ name: 'Import Target', identity, accounts }]
  });

  // ============ V1: matched by name, empty vault filled ============
  {
    const data = vaultFile(
      { email: 'import.target@example.com', password: 'pw-alpha-1', displayName: 'Import Target', provider: 'atomic' },
      [
        { origin: 'https://site-a.example', email: 'import.target@example.com', password: 'acct-a-pw', title: 'Site A' },
        { origin: 'https://site-b.example/', email: 'import.target@example.com', password: 'acct-b-pw', title: '' }
      ]);
    const r = await ev(async (d) => await window.pigeonhole.vault.importVault({ data: d }), data);
    check('V1: the import reports 1 identity + 2 accounts', !!r?.ok && r.report.identitiesSet === 1 && r.report.accountsAdded === 2, JSON.stringify(r));
    const after = (await snap()).workspaces.find(w => w.id === ws2);
    check('V1: the identity landed on the matched workspace', after.identity && after.identity.email === 'import.target@example.com', JSON.stringify(after.identity));
    const accts = await ev(async ([id]) => await window.pigeonhole.vault.accounts(id), [ws2]);
    check('V1: both accounts are listed (trailing slash normalized)', accts.length === 2 && accts.every(a => /^https:\/\/site-[ab]\.example$/.test(a.origin)), JSON.stringify(accts));
  }

  // ============ V2: re-import never overwrites the identity; upsert updates ============
  {
    const data = vaultFile(
      { email: 'someone-else@example.com', password: 'never-applied', displayName: 'Nope', provider: 'other' },
      [{ origin: 'https://site-a.example', email: 'import.target@example.com', password: 'acct-a-pw-ROTATED', title: 'Site A renamed' }]);
    const r = await ev(async (d) => await window.pigeonhole.vault.importVault({ data: d }), data);
    check('V2: the live identity is skipped, not overwritten', !!r?.ok && r.report.identitiesSkipped === 1 && r.report.identitiesSet === 0, JSON.stringify(r));
    check('V2: the same origin+email counts as an update', r.report.accountsUpdated === 1 && r.report.accountsAdded === 0, JSON.stringify(r.report));
    const after = (await snap()).workspaces.find(w => w.id === ws2);
    check('V2: the identity email is untouched', after.identity.email === 'import.target@example.com', after.identity.email);
    const pw = await ev(async ([id]) => await window.pigeonhole.vault.secret(id, 'account', { origin: 'https://site-a.example', email: 'import.target@example.com' }), [ws2]);
    check('V2: the rotated password is stored', pw === 'acct-a-pw-ROTATED', `got: ${JSON.stringify(pw)}`);
  }

  // ============ V3: unknown workspace names are counted ============
  {
    const data = { exportedAt: new Date().toISOString(), workspaces: [{ name: 'No Such Workspace', identity: { email: 'x@y.example', password: 'p' }, accounts: [] }] };
    const r = await ev(async (d) => await window.pigeonhole.vault.importVault({ data: d }), data);
    check('V3: the unknown name is counted, nothing else happens', !!r?.ok && r.report.unknownWorkspaces === 1 && r.report.matched === 0, JSON.stringify(r));
  }

  // ============ V4: password-less account entries are skipped ============
  {
    const data = vaultFile(null, [
      { origin: 'https://site-c.example', email: 'import.target@example.com', password: '', title: 'empty pw' },
      { origin: 'https://site-d.example', email: 'import.target@example.com', password: 'acct-d-pw', title: '' }
    ]);
    const r = await ev(async (d) => await window.pigeonhole.vault.importVault({ data: d }), data);
    check('V4: the password-less entry is skipped, the good one added', !!r?.ok && r.report.accountsSkipped === 1 && r.report.accountsAdded === 1, JSON.stringify(r.report));
    const after = (await snap()).workspaces.find(w => w.id === ws2);
    check('V4: the stored secret for site-a survived (no empty clobber)', after.accountCount === 3, JSON.stringify(after.accountCount));
    const pw = await ev(async ([id]) => await window.pigeonhole.vault.secret(id, 'account', { origin: 'https://site-a.example', email: 'import.target@example.com' }), [ws2]);
    check('V4: site-a still holds the rotated password', pw === 'acct-a-pw-ROTATED', `got: ${JSON.stringify(pw)}`);
  }

  // ============ V5: not-a-vault JSON is rejected ============
  {
    const r = await ev(async () => await window.pigeonhole.vault.importVault({ data: { hello: 'world' } }));
    check('V5: a non-vault JSON is rejected with a readable error', !!r && r.ok === false && /vault export/i.test(r.error || ''), JSON.stringify(r));
  }

  // ============ V6: the identity secret round-trips ============
  {
    const pw = await ev(async ([id]) => await window.pigeonhole.vault.secret(id, 'identity'), [ws2]);
    check('V6: the imported identity password decrypts back exactly', pw === 'pw-alpha-1', `got: ${JSON.stringify(pw)}`);
  }

  // ============ V7: the vault panel carries the Import button ============
  {
    const r = await ev(async ([id]) => {
      const V = await import('/js/vault.js');
      V.openVault(id);
      await new Promise(r2 => setTimeout(r2, 600));
      const btn = [...document.querySelectorAll('#vaultPanel .panel-head .icon-btn')]
        .find(b => (b.title || '').startsWith('Import a vault export'));
      return { found: !!btn, title: btn ? btn.title : '', head: document.querySelector('#vaultPanel .panel-head')?.children.length || 0 };
    }, [ws2]);
    check('V7: the vault header shows the Import button next to Export', r.found && r.head >= 3, JSON.stringify(r));
    await ev(async () => { document.querySelector('#vaultPanel .panel-head .icon-btn:last-child')?.click(); await new Promise(r2 => setTimeout(r2, 100)); });
  }

  console.log(`\n==== vault suite: ${pass} passed, ${fail} failed ====`);
  APP.elec.kill('SIGTERM');
  process.exit(fail ? 1 : 0);
}

main().catch(e => {
  console.error('[suite] crashed:', e);
  try { APP?.elec.kill('SIGKILL'); } catch { }
  process.exit(1);
});
