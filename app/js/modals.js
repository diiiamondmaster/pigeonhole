// Modal system: generic openModal + the Settings and Workspace-settings dialogs.
import { el, qs, escapeHtml, strength, fmtDate } from './util.js';
import { icon } from './icons.js';
import * as S from './state.js';
import { bus, PH } from './state.js';
import * as Tabs from './tabs.js';
import { renderSidebar, applyCollapsed } from './sidebar.js';
import { genPassword } from './wizard.js';
import { toast } from './toasts.js';
import { checkUpdates } from './updates.js';

let openCount = 0;

export function openModal({ title, size = '', body, footer = [], onClose }) {
  const root = qs('#modalRoot');
  const id = ++openCount;
  const overlay = el('div', { class: 'overlay', style: { zIndex: 100 + id } });
  const modal = el('div', { class: `modal ${size}` },
    el('div', { class: 'modal-head' }, el('h2', { text: title })),
    el('div', { class: 'modal-body' }, body));
  if (footer.length) modal.append(el('div', { class: 'modal-foot' },
    footer.map(f => el('button', {
      class: `btn ${f.primary ? 'btn-primary' : ''} ${f.danger ? 'btn-danger' : ''}`,
      text: f.label,
      // every footer button closes the modal; a handler's return value is
      // forwarded to onClose so dialogs like promptModal can capture it.
      // Async handlers are awaited first: an awaited `false` (validation
      // failure) keeps the dialog open, a resolved Promise must not.
      onclick: async () => {
        try {
          const r = f.onClick ? f.onClick() : undefined;
          const val = (r && typeof r.then === 'function') ? await r : r;
          if (val !== false) close(val);
        } catch (err) { console.error('[modal] footer handler failed', err); }
      }
    }))));
  overlay.append(modal);

  const close = (result) => {
    overlay.remove();
    window.removeEventListener('keydown', onKey);
    onClose?.(result);
  };
  const onKey = (e) => { if (e.key === 'Escape') close(undefined); };
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(undefined); });
  window.addEventListener('keydown', onKey);
  root.append(overlay);
  return { close, overlay, modal };
}

export function confirmModal({ title, body, actionLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    openModal({
      title, size: 'sm',
      body: el('p', { style: { fontSize: '12.5px', color: 'var(--text-dim)', lineHeight: '1.6' }, text: body }),
      onClose: () => resolve(false),
      footer: [
        { label: 'Cancel', onClick: () => resolve(false) },
        { label: actionLabel, primary: !danger, danger, onClick: () => resolve(true) }
      ]
    });
  });
}

// =====================================================================
// Settings
// =====================================================================
const TABS_LIST = [
  ['general', 'General'], ['appearance', 'Appearance'], ['network', 'Network'], ['sync', 'Sync'], ['identity', 'Identities'], ['onboarding', 'Onboarding'],
  ['extensions', 'Extensions'], ['privacy', 'Data & privacy'], ['about', 'About']
];

// ---- beta.7: sync + app lock helpers ----
// passphrase prompt: two fields (entry + confirm) when creating, one when
// asking for an existing one
function promptForPassphrase(title, { confirm = false } = {}) {
  return new Promise((resolve) => {
    const a = el('input', { class: 'input mono', type: 'password', placeholder: 'passphrase', style: { width: '100%' } });
    const b = el('input', { class: 'input mono', type: 'password', placeholder: 'repeat passphrase', style: { width: '100%' } });
    const err = el('div', { style: { color: 'var(--danger)', fontSize: '11.5px', minHeight: '14px' }, text: '' });
    const modal = openModal({
      title, size: 'sm',
      body: el('div', {},
        a, confirm ? el('div', { style: { height: '8px' } }) : null, confirm ? b : null, err,
        el('p', { style: { fontSize: '11.5px', color: 'var(--text-faint)', marginTop: '10px' }, text: 'This seals the sync bundle (scrypt + AES-256-GCM). Lose it and the bundle cannot be opened - there is no recovery.' })),
      footer: [
        { label: 'Cancel', onClick: () => { modal.close(); resolve(null); } },
        {
          label: confirm ? 'Seal' : 'Open', primary: true, onClick: () => {
            if (!a.value || a.value.length < 4) { err.textContent = 'At least 4 characters.'; return false; }
            if (confirm && a.value !== b.value) { err.textContent = 'The two passphrases do not match.'; return false; }
            // settle FIRST, then let openModal's footer wrapper close the
            // dialog: closing fires onClose -> resolve(null), and a promise
            // only settles once - resolve(a.value) after close() was a
            // silent no-op, which is exactly why every passphrase button
            // in beta.2 (and the old folder sync) did nothing
            resolve(a.value);
            return true;
          }
        }
      ],
      onClose: () => resolve(null)
    });
    setTimeout(() => a.focus(), 40);
  });
}

// LAN sync section (beta.9): discovery, linking and directional sync.
//
// STABILITY RULE: the skeleton (inputs, buttons, the device list
// container) is built ONCE. Only the rows inside the device list and the
// status line text are refreshed by the poll - a rebuild of the whole
// panel every few seconds is what cleared the address box mid-typing in
// beta.8 (and made the Add button read an input that had just been
// replaced with an empty one).
function buildSyncSection() {
  const box = el('div', { class: 'sync-status' }, el('div', { class: 'hint', text: 'Reading sync status\u2026' }));
  let poll = null;
  const stopPoll = () => { if (poll) clearInterval(poll); poll = null; };
  let lastEnabled = null;

  const render = async () => {
    let st;
    try { st = await PH().lan.status(); } catch (e) {
      box.replaceChildren(el('div', { class: 'hint', text: 'Sync status unavailable: ' + String(e.message || e).slice(0, 60) }));
      return;
    }
    if (!st.enabled) {
      if (lastEnabled === false) return;   // already rendered: never clobber typing
      lastEnabled = false;
      const nameIn = el('input', { class: 'input', value: st.deviceName || '', placeholder: 'e.g. Pigeonhole on the study laptop', maxlength: '40' });
      box.replaceChildren(
        el('div', { class: 'field' },
          field('Device name', nameIn, 'How this device shows up on the others.'),
          el('div', { style: { height: '10px' } }),
          el('button', {
            class: 'btn btn-primary', html: icon('copy', 14) + ' Turn on device discovery\u2026',
            onclick: async () => {
              const pass = await promptForPassphrase('Shared secret for your devices', { confirm: true });
              if (!pass) return;
              try {
                await PH().lan.setup(pass, nameIn.value.trim());
                toast({ title: 'Discovery is on', sub: 'Other devices on this network show up below. Type the secret on their card to link them - nothing syncs until you click a Sync button.', type: 'success', ic: 'check', timeout: 9000 });
                lastEnabled = null; render();
              } catch (e) { toast({ title: 'Could not start', sub: String(e.message || e).slice(0, 90), type: 'error', ic: 'warn' }); }
            }
          }),
          'One shared secret for every device you want in the circle. Devices on this network appear automatically; on Tailscale/VPN add them by address. Nothing is ever transferred until you click Sync.'));
      return;
    }
    if (lastEnabled !== true) {
      // ---- enabled skeleton, built once ----
      lastEnabled = true;
      const nameIn = el('input', { class: 'input', value: st.deviceName, maxlength: '40' });
      const portIn = el('input', { class: 'input mono', value: String(st.port), style: { width: '90px' } });
      const statusLine = el('div', { class: 'hint', style: { minHeight: '15px' }, text: '' });
      const listWrap = el('div', {});
      const addIn = el('input', { class: 'input mono grow', placeholder: '100.84.12.9:47888 (a Tailscale/VPN address)', value: '' });
      box.replaceChildren(
        el('div', { class: 'field' },
          field('This device',
            el('div', { class: 'row', style: { flexWrap: 'wrap', gap: '8px' } },
              nameIn,
              el('button', { class: 'btn', text: 'Rename', onclick: async () => { await PH().lan.setName(nameIn.value.trim() || st.deviceName); toast({ title: 'Device renamed', type: 'success', ic: 'check', timeout: 2000 }); } }),
              portIn,
              el('button', { class: 'btn', text: 'Set port', onclick: async () => { try { await PH().lan.setPort(Number(portIn.value) || st.port); toast({ title: 'Port set', type: 'success', ic: 'check', timeout: 2000 }); } catch (e) { toast({ title: 'Bad port', sub: String(e.message || e).slice(0, 60), type: 'error', ic: 'warn' }); } } })),
            ''),
          statusLine,
          el('div', { style: { height: '8px' } }),
          field('Devices on your network',
            listWrap,
            'Same-network devices appear here on their own (it can take a few seconds). A card is greyed out until you link it with the shared secret - the secret is what seals every transfer.'),
          field('Add a device manually (Tailscale / VPN)',
            el('div', { class: 'row', style: { flexWrap: 'wrap', gap: '8px' } },
              addIn,
              el('button', { class: 'btn btn-primary', text: 'Add device', onclick: async () => {
                try { await PH().lan.addPeer(addIn.value.trim()); toast({ title: 'Device added', sub: 'It will show up in the list above in a moment - link it with the secret next.', type: 'success', ic: 'check', timeout: 5000 }); }
                catch (e) { toast({ title: 'Could not add device', sub: String(e.message || e).slice(0, 90), type: 'error', ic: 'warn' }); }
              } })),
            'For networks without broadcast (Tailscale, ZeroTier, strict Wi-Fi isolation). Use the address shown on the OTHER device.'),
          el('div', { style: { height: '6px' } }),
          el('button', { class: 'btn btn-danger', text: 'Turn discovery off', onclick: async () => { await PH().lan.disable(); lastEnabled = null; render(); } })));
      box._refresh = { statusLine, listWrap, nameIn, portIn };
    }
    // ---- live update of the enabled panel (no DOM replacement) ----
    const { statusLine, listWrap } = box._refresh;
    statusLine.textContent =
      (st.listening ? 'Listening on port ' + st.port : 'Not listening') +
      (st.churn ? ' \u00b7 network just changed - settling' : '') +
      (st.lastError ? ' \u00b7 ' + st.lastError : '');
    const devices = st.devices || [];
    if (!devices.length) {
      listWrap.replaceChildren(el('div', { class: 'hint', text: 'No other devices yet. They appear here within seconds of being opened on this network.' }));
    } else {
      listWrap.replaceChildren(...devices.map(d => deviceCard(d)));
    }
  };

  function deviceCard(d) {
    const connected = d.state === 'connected';
    const canSync = d.linked && connected;
    // secret input for unlinked cards - STABLE: only its visibility flips
    const secretIn = el('input', { class: 'input mono', type: 'password', placeholder: 'shared secret', style: { width: '150px' } });
    const linkBtn = el('button', {
      class: 'btn', text: 'Link',
      onclick: async () => {
        try {
          await PH().lan.link(d.id, secretIn.value);
          toast({ title: `Linked with ${d.name.slice(0, 24)}`, sub: 'The Sync buttons are now live - nothing moves until you click one.', type: 'success', ic: 'check', timeout: 6000 });
        } catch (e) { toast({ title: 'Link failed', sub: String(e.message || e).slice(0, 90), type: 'error', ic: 'warn' }); }
      }
    });
    const fromBtn = el('button', {
      class: 'btn btn-primary', text: '\u2190 Sync FROM this device', title: `Pull ${d.name}'s everything onto THIS device (replaces what is here)`,
      onclick: async () => {
        const ok = await confirmModal({
          title: 'Sync from that device?',
          body: `Everything on ${d.name.slice(0, 30)} - workspaces, identities, passwords, tabs, settings AND website logins - will REPLACE what is on THIS device. Your current workspaces and logins here are overwritten. This cannot be undone.`,
          actionLabel: 'Overwrite this device', danger: true
        });
        if (!ok) return;
        try {
          await PH().lan.syncFrom(d.id);
          toast({ title: 'Pulling from ' + d.name.slice(0, 24), sub: 'The full bundle is on its way - you will get another note when it lands.', type: 'info', ic: 'globe', timeout: 6000 });
        } catch (e) { toast({ title: 'Sync failed', sub: String(e.message || e).slice(0, 90), type: 'error', ic: 'warn' }); }
      }
    });
    const toBtn = el('button', {
      class: 'btn', text: 'Sync TO this device \u2192', title: `Push THIS device's everything onto ${d.name} (replaces what is there)`,
      onclick: async () => {
        const ok = await confirmModal({
          title: 'Sync to that device?',
          body: `Everything on THIS device - workspaces, identities, passwords, tabs, settings AND website logins - will REPLACE what is on ${d.name.slice(0, 30)}. That device's current workspaces and logins are overwritten. This cannot be undone.`,
          actionLabel: 'Overwrite that device', danger: true
        });
        if (!ok) return;
        try {
          await PH().lan.syncTo(d.id);
          toast({ title: 'Pushing to ' + d.name.slice(0, 24), sub: 'The full bundle is on its way - that device will pick it up in a few seconds.', type: 'success', ic: 'globe', timeout: 6000 });
        } catch (e) { toast({ title: 'Sync failed', sub: String(e.message || e).slice(0, 90), type: 'error', ic: 'warn' }); }
      }
    });
    if (!canSync) { fromBtn.disabled = true; toBtn.disabled = true; }
    const unlinkBtn = el('button', {
      class: 'btn btn-sm', text: 'Unlink', title: 'Forget this link (no data is touched)',
      onclick: async () => { await PH().lan.unlink(d.id); toast({ title: 'Device unlinked', type: 'info', timeout: 2500 }); }
    });
    const card = el('div', {
      class: 'row', style: { flexWrap: 'wrap', gap: '8px', alignItems: 'center', padding: '9px 10px', border: '1px solid var(--border)', borderRadius: '10px', marginBottom: '7px', opacity: d.linked || connected ? '1' : '0.7' }
    },
      el('span', { class: 'dot ' + (connected ? 'on' : '') }),
      el('span', { style: { fontWeight: 600, minWidth: '110px' }, text: (d.name || 'Unknown device').slice(0, 26) }),
      el('span', { class: 'mono', style: { fontSize: '11px', color: 'var(--text-faint)' }, text: d.addr || 'address unknown' }),
      el('span', { class: 'pill ' + (d.linked ? 'accent' : 'muted'), text: d.linked ? 'linked' : 'not linked' }),
      el('span', { style: { flex: 1, fontSize: '11px', color: connected ? 'var(--success)' : 'var(--text-faint)' }, text: connected ? 'connected' : (d.state === 'seen' ? 'seen just now' : 'offline') }),
      d.linked
        ? el('div', { class: 'row', style: { gap: '6px' } }, fromBtn, toBtn, unlinkBtn)
        : el('div', { class: 'row', style: { gap: '6px' } }, secretIn, linkBtn));
    return card;
  }

  render();
  poll = setInterval(() => { if (!box.isConnected) { stopPoll(); return; } render(); }, 2000);
  return box;
}

// app lock card: set/change/remove PIN + policies (async status fill)
function buildLockSection() {
  const box = el('div', { class: 'lock-status' }, el('div', { class: 'hint', text: 'Reading lock status\u2026' }));
  (async () => {
    try {
      const st = await PH().lock.status();
      const pinRow = st.hasPin
        ? el('div', { class: 'row', style: { flexWrap: 'wrap', gap: '8px' } },
          el('button', { class: 'btn', text: 'Change PIN\u2026', onclick: () => askPin('Change the app PIN', async (pin) => { try { await PH().lock.setPin(pin); toast({ title: 'PIN updated', type: 'success', ic: 'check' }); settingsModal('privacy'); } catch (e) { toast({ title: 'PIN not changed', sub: String(e.message || e).slice(0, 80), type: 'error', ic: 'warn' }); } }) }),
          el('button', { class: 'btn btn-danger', text: 'Remove PIN', onclick: async () => { await PH().lock.clearPin(); settingsModal('privacy'); } }),
          el('button', { class: 'btn', html: icon('lock', 13) + ' Lock now', onclick: async () => { await PH().lock.lock(); } }))
        : el('div', { class: 'row' },
          el('button', { class: 'btn btn-primary', text: 'Set a PIN\u2026', onclick: () => askPin('Set the app PIN (4-12 digits)', async (pin) => { try { await PH().lock.setPin(pin); toast({ title: 'App lock is on', sub: 'Ctrl+Shift+L locks instantly; the PIN unlocks in place.', type: 'success', ic: 'check' }); settingsModal('privacy'); } catch (e) { toast({ title: 'PIN not set', sub: String(e.message || e).slice(0, 80), type: 'error', ic: 'warn' }); } }) }));
      const idleSeg = el('div', { class: 'seg' }, [[0, 'Off'], [5, '5 min'], [15, '15 min'], [30, '30 min'], [60, '1 h']].map(([m, l]) =>
        el('button', { class: (st.idleMinutes || 0) === m ? 'on accent' : '', text: l, onclick: async () => { await PH().lock.setPolicy({ idleMinutes: m }); settingsModal('privacy'); } })));
      const minToggle = toggleRow('Lock when minimized',
        'The boss key\u2019s passive cousin: hiding the window locks it.', !!st.lockOnMinimize,
        async (v) => { await PH().lock.setPolicy({ lockOnMinimize: v }); });
      box.replaceChildren(
        el('p', { style: { fontSize: '12px', color: 'var(--text-dim)', lineHeight: '1.6' }, text: 'Ctrl+Shift+L (or the Workspaces menu) covers everything - names, tab titles, page content - until the PIN is entered. Sessions stay put: unlock picks up exactly where you left off. The PIN is stored as a scrypt hash, never in plain text.' }),
        pinRow,
        el('div', { style: { height: '10px' } }),
        field('Auto-lock after idle', idleSeg, 'Nothing typed or clicked for that long = locked.'),
        minToggle);
    } catch (e) {
      box.replaceChildren(el('div', { class: 'hint', text: 'Lock status unavailable' }));
    }
  })();
  return box;
}
function askPin(title, onOk) {
  const input = el('input', { class: 'input mono', type: 'password', inputmode: 'numeric', placeholder: '4-12 digits', style: { width: '100%' } });
  const err = el('div', { style: { color: 'var(--danger)', fontSize: '11.5px', minHeight: '14px' } });
  const modal = openModal({
    title, size: 'sm',
    body: el('div', {}, input, err),
    footer: [
      { label: 'Cancel', onClick: () => modal.close() },
      { label: 'Save', primary: true, onClick: () => {
        if (!/^\d{4,12}$/.test(input.value)) { err.textContent = '4 to 12 digits.'; return false; }
        modal.close(); onOk(input.value);
      } }
    ]
  });
  setTimeout(() => input.focus(), 40);
}

export async function settingsModal(activeTab = 'general') {
  // settings replaces itself on tab switches - never stack overlays
  qs('#modalRoot').replaceChildren();
  const st = S.settings();
  const appInfo = await PH().app.info();
  const exts = PH().extensions ? await PH().extensions.list() : [];

  const tabContent = {
    general: () => el('div', {},
      section('Search engine',
        field('What the address bar falls back to',
          el('div', { class: 'seg' }, ['google', 'duckduckgo', 'bing'].map(en =>
            el('button', { class: st.searchEngine === en ? 'on accent' : '', text: en[0].toUpperCase() + en.slice(1), onclick: async () => { await PH().settings.set({ searchEngine: en }); await S.refresh(); settingsModal('general'); } }))))),
      section('Downloads',
        field('Save files to',
          el('div', { class: 'row' },
            el('input', { class: 'input grow', readonly: '', value: st.downloadsDir || '(system Downloads folder)' }),
            el('button', { class: 'btn', text: 'Browse…', onclick: async () => { const dir = await PH().app.pickDownloadsDir(); if (dir) { await PH().settings.set({ downloadsDir: dir }); await S.refresh(); settingsModal('general'); } } })))),
    ),

    identity: () => {
      const sharedPw = el('input', { class: 'input mono grow', type: 'password', placeholder: st.hasSharedPassword ? '••••••••••••' : 'Type a shared password' });
      const meter = el('div', { class: 'meter' }, el('i', { id: 'sharedMeter' }));
      sharedPw.addEventListener('input', () => { const s = strength(sharedPw.value); const i = qs('#sharedMeter'); i.style.width = sharedPw.value ? s.pct + '%' : '0'; i.className = s.cls; });
      return el('div', {},
        section('Generated addresses',
          field('Base handle (your usual username)', el('input', { class: 'input mono', value: st.identityBase, placeholder: 'e.g. yourhandle', oninput: (e) => { PH().settings.set({ identityBase: e.target.value.replace(/[^a-zA-Z0-9._-]/g, '') }); } })),
          field('Default address style',
            el('div', { class: 'seg' }, [['numbered', 'Numbered'], ['human', 'Human name'], ['words', 'Word pair'], ['custom', 'Custom']].map(([k, l]) =>
              el('button', { class: st.identityMode === k ? 'on accent' : '', text: l, onclick: async () => { await PH().settings.set({ identityMode: k }); await S.refresh(); settingsModal('identity'); } })))),
          field('Zero padding', el('div', { class: 'seg' }, [1, 2, 3, 4].map(p =>
            el('button', { class: st.identityPadding === p ? 'on accent' : '', text: String(p), onclick: async () => { await PH().settings.set({ identityPadding: p }); await S.refresh(); settingsModal('identity'); } }))),
            `${st.identityBase || 'yourhandle'}00${st.identityStart} style addresses`)),
        section('Shared password',
          el('p', { style: { fontSize: '11.5px', color: 'var(--text-faint)', lineHeight: '1.55', marginBottom: '10px' }, text: 'One password for every mailbox you create - convenient, but a single leak exposes all of them. The choice is yours.' }),
          field('', el('div', { class: 'row' },
            sharedPw,
            el('button', { class: 'btn', text: 'Save', onclick: async () => { if (sharedPw.value.length >= 6) { await PH().settings.setSharedPassword(sharedPw.value); await S.refresh(); toast({ title: 'Shared password saved', type: 'success', ic: 'check' }); settingsModal('identity'); } } }),
            st.hasSharedPassword ? el('button', { class: 'btn btn-danger', text: 'Remove', onclick: async () => { await PH().settings.setSharedPassword(null); await S.refresh(); settingsModal('identity'); } }) : null), ''),
          field('Generator length', el('div', { class: 'row' },
            el('input', { class: 'input', type: 'range', min: 10, max: 32, value: st.pwLength, style: { flex: 1, padding: 0, background: 'none', border: 'none' }, oninput: async (e) => { await PH().settings.set({ pwLength: Number(e.target.value) }); qs('#pwLenVal').textContent = e.target.value + ' chars'; } }),
            el('span', { id: 'pwLenVal', style: { fontSize: '11.5px', color: 'var(--text-dim)', minWidth: '56px', textAlign: 'right' }, text: st.pwLength + ' chars' })), '')),
      );
    },

    appearance: () => el('div', {},
      section('Theme',
        field('Color scheme',
          el('div', { class: 'seg' }, [['system', 'System'], ['dark', 'Dark'], ['light', 'Light']].map(([k, l]) =>
            el('button', { class: st.theme === k ? 'on accent' : '', text: l, onclick: async () => { await PH().settings.set({ theme: k }); await S.refresh(); applyUiFromChrome(); settingsModal('appearance'); } }))),
          'System follows your OS and flips live. Chrome, sidebar, modals, the new tab page and error pages all follow.'),
        el('p', { style: { fontSize: '11.5px', color: 'var(--text-faint)', lineHeight: '1.55' }, text: 'Pages on the web are never recolored - only Pigeonhole\u2019s own chrome and internal pages.' })),
      section('Scale',
        field('Interface scale',
          el('div', { class: 'seg' }, [['compact', 'Compact'], ['normal', 'Normal'], ['large', 'Large']].map(([k, l]) =>
            el('button', { class: st.uiScale === k ? 'on accent' : '', text: l, onclick: async () => { await PH().settings.set({ uiScale: k }); await S.refresh(); applyUiFromChrome(); settingsModal('appearance'); } })))),
        field('Workspace tiles',
          el('div', { class: 'seg' }, [['small', 'Small'], ['normal', 'Normal'], ['large', 'Large']].map(([k, l]) =>
            el('button', { class: st.tileSize === k ? 'on accent' : '', text: l, onclick: async () => { await PH().settings.set({ tileSize: k }); await S.refresh(); applyUiFromChrome(); settingsModal('appearance'); } }))))),
      section('Workspace switching',
        toggleRow('Recency switch bars',
          'The active tile carries a full bar on its right edge in its colour; tiles you switch away from fade one step per later switch. Drag tiles (or right-click \u2192 Move up/down) to reorder - numbers follow the order.',
          st.wsAnim !== false, async (v) => { await PH().settings.set({ wsAnim: v }); await S.refresh(); }),
        el('p', { style: { fontSize: '11.5px', color: 'var(--text-faint)', lineHeight: '1.55' }, text: 'The active workspace is also called out three more ways, always on: the hue line under the top bar, the highlighted tile, and the status bar text.' }))),

    network: () => el('div', {},
      section('Free proxy pool',
        el('p', { style: { fontSize: '12px', color: 'var(--text-dim)', lineHeight: '1.6', marginBottom: '12px' }, text: 'The pool turns workspaces into routed exits without you owning a proxy: Pigeonhole fetches public community proxy lists, verifies each candidate with a real content fetch (not just a ping), and hands the best exits to workspaces - one per workspace, ranked by measured latency, reliability and distance from you. A supervisor keeps watching every assigned exit and swaps dead or degraded ones in the background, without reloading your pages.' })),
      ...(() => {
        const stat = el('div', { class: 'hint', style: { minHeight: '16px', marginBottom: '10px' }, text: '…' });
        const renderStat = async () => {
          try {
            const s = await PH().pool.status();
            const age = s.ageSec == null ? 'never' : (s.ageSec > 90 ? Math.round(s.ageSec / 60) + ' min ago' : 'fresh');
            const mon = s.supervision || {};
            const monTxt = mon.sweeps > 0
              ? `monitoring every ${Math.max(1, Math.round((mon.everyMs || 45000) / 1000))}s · ${mon.rotations} auto-swap${mon.rotations === 1 ? '' : 's'} this session`
              : 'monitoring warming up…';
            stat.textContent = `${s.usable != null ? s.usable + ' ready' : s.verified} of ${s.verified} verified exits · fetched ${age} · ${monTxt}` +
              (s.userCountry ? ` · you: ${s.userCountry}` : '') +
              (s.phase && s.phase !== 'idle' ? ' · checking now…' : '');
          } catch { stat.textContent = ''; }
        };
        renderStat();
        const refreshBtn = el('button', {
          class: 'btn btn-sm', text: 'Refresh the pool now',
          onclick: async () => {
            stat.textContent = 'Checking community proxies… (this takes up to a minute)';
            refreshBtn.disabled = true;
            try {
              const s = await PH().pool.refresh();
              stat.textContent = `${s.verified} verified exits · fetched fresh`;
              toast({ title: 'Free pool refreshed', sub: `${s.verified} verified exits available`, type: 'success', ic: 'check' });
            } catch (e) { stat.textContent = 'Refresh failed - ' + String(e.message || e).slice(0, 80); }
            refreshBtn.disabled = false;
            renderStat();
          }
        });
        const bulkBtn = el('button', {
          class: 'btn btn-sm', text: 'Route every workspace through the pool',
          onclick: async () => {
            bulkBtn.disabled = true;
            stat.textContent = 'Assigning exits to all workspaces…';
            const n = await PH().pool.bulk();
            await S.refresh();
            renderSidebar();
            stat.textContent = `${n.length} workspace(s) now exit through the free pool.`;
            toast({ title: 'All workspaces routed', sub: `${n.length} exits assigned from the free pool`, type: 'success', ic: 'check' });
            bulkBtn.disabled = false;
          }
        });
        return [
          el('div', { class: 'row', style: { flexWrap: 'wrap', gap: '8px' } }, refreshBtn, bulkBtn),
          stat,
          toggleRow('New workspaces get an automatic exit',
            'Every workspace you create routes through the free pool right away. You can always switch one back to Direct or Custom in its settings.',
            st.poolAutoNewWorkspaces !== false, async (v) => { await PH().settings.set({ poolAutoNewWorkspaces: v }); await S.refresh(); }),
          el('div', { class: 'hint', style: { marginTop: '6px' }, text: 'Honest bit: community exits are run by volunteers. HTTPS traffic stays end-to-end encrypted, but the operator can see plain-HTTP requests and the exit IP is theirs. The supervisor self-heals - a dead or degraded exit is replaced in the background, and your pages keep working through the swap.' })
        ];
      })(),
      section('What this costs',
        el('p', { style: { fontSize: '12px', color: 'var(--text-dim)', lineHeight: '1.65' }, text: 'Nothing, and no accounts: the lists come from public aggregators (monosans, Geonode, ProxyScrape, TheSpeedX, Proxifly) refreshed every ~10-30 minutes, and the app re-verifies everything itself before handing an exit to a workspace - including a real-page check that filters out proxies that can answer a ping but not carry actual traffic. Exits near you are preferred when they are fast; the Test exit IP button in each workspace proves what you got.' }))),

    onboarding: () => el('div', {},
      section('Wizard behaviour',
        toggleRow('Autofill the signup form automatically',
          'As soon as the provider\u2019s form appears, Pigeonhole fills it. You still review and submit.',
          st.autoFillOnLoad, async (v) => { await PH().settings.set({ autoFillOnLoad: v }); await S.refresh(); }),
        toggleRow('Detect account creation automatically',
          'When the signup page moves on to the inbox, the wizard advances by itself.',
          st.autoDetectSuccess, async (v) => { await PH().settings.set({ autoDetectSuccess: v }); await S.refresh(); })),
      section('Email providers',
        el('p', { style: { fontSize: '11.5px', color: 'var(--text-dim)', lineHeight: '1.6' }, text: 'The wizard shows a provider table every time. Current favourites: Proton Mail, Tuta and Mailfence - none require a phone number. Full notes: ' },
          el('span', {
            class: 'link-btn', text: 'docs/email-providers.md',
            onclick: () => PH().app.open('docs-providers')
          })))),

    extensions: () => el('div', {},
      section('Built-in extensions',
        el('p', { style: { fontSize: '12px', color: 'var(--text-dim)', lineHeight: '1.6', marginBottom: '12px' }, text: 'Extensions are small features that run inside Pigeonhole and apply to every workspace. Each one is switched on or off individually, takes effect immediately, and there are no installs or external stores - everything ships with the app. The puzzle button in the top bar opens the same list as a quick panel.' })),
      ...exts.map(x => extCard(x, st))),

    sync: () => el('div', {},
      section('Your Pigeonhole, on every device',
        el('p', { style: { fontSize: '12px', color: 'var(--text-dim)', lineHeight: '1.65' }, text: 'Devices running Pigeonhole on the same network find each other and show up below - nothing is transferred automatically. Type the shared secret on a device\u2019s card to link it; then Sync TO or Sync FROM moves EVERYTHING in the direction you choose: workspaces, identities, vault passwords, accounts, tabs, history, mail backups, settings, deletion tombstones and the website logins themselves (cookies) - pages come back already signed in. The transfer is sealed end to end (scrypt + AES-256-GCM); a device without the secret cannot even handshake.' }),
        el('p', { style: { fontSize: '11.5px', color: 'var(--text-faint)', lineHeight: '1.6' }, text: 'Sync is directional and total: the receiving device is REPLACED with the sender\u2019s state after an \u201care you sure\u201d confirmation. For Tailscale or any VPN with direct addressing, add the other device by address once. First run may ask the firewall to let Pigeonhole listen.' }),
        buildSyncSection())),

    privacy: () => el('div', {},
      section('Privacy protections',
        toggleRow('Device profiles (fingerprint protection)', 'Every workspace looks like its own ordinary computer to sites - and the same one on every visit. Per-workspace switches and per-site exceptions live in each workspace\u2019s settings.', st.fpProtect !== false, async (v) => { await PH().settings.set({ fpProtect: v }); }),
        toggleRow('Remove tracking tags from links', 'Drops click and campaign identifiers (utm_\u2026, fbclid, gclid, msclkid, \u2026) from page addresses before they are sent. Pages load the same.', st.stripTracking !== false, async (v) => { await PH().settings.set({ stripTracking: v }); }),
        toggleRow('HTTPS only on free proxy exits', 'Plain http:// pages are upgraded to https:// in workspaces on the free pool - a volunteer exit operator could read and change unencrypted pages. A site with no HTTPS will not load there; allow it per workspace or use Direct.', st.httpsOnlyPool !== false, async (v) => { await PH().settings.set({ httpsOnlyPool: v }); })),
      section('What Pigeonhole stores',
        el('p', { style: { fontSize: '12px', color: 'var(--text-dim)', lineHeight: '1.65' }, text: 'Everything lives on this computer, in the app data folder: one state file (workspaces, settings, vault) plus one isolated browser profile per workspace. No telemetry, no analytics, no account. Besides the pages you visit, the app itself talks to: GitHub (update checks and downloads), the public proxy lists and their test targets (Google, Cloudflare, AWS sign-up/sign-in pages) when the free pool is in use - from your own connection, so those sites see that you test proxies - ip-api.com (country/timezone of candidate proxies, plain HTTP, no browsing data), and Tailscale\u2019s servers when you use a Tailscale exit.' }),
        st.vaultEncrypted
          ? el('div', { class: 'pill success', text: 'Passwords encrypted with the OS credential store' })
          : el('div', { class: 'pill danger', text: 'OS credential store unavailable - vault stored in plain text' })),
      section('Data tools',
        field('', el('div', { class: 'row' },
          el('button', { class: 'btn', html: icon('docs', 14) + ' Open data folder', onclick: () => PH().app.open('userData') }),
          el('button', { class: 'btn', html: icon('download', 14) + ' Export all vaults', title: 'Plain text - handle with care', onclick: async () => { const r = await PH().vault.exportVault(null); if (r?.ok) toast({ title: 'Vault exported', sub: 'Plain text file - store it safely and delete it when done', type: 'success', ic: 'check' }); } })), 'Exports include passwords in plain text.')),
      section('App lock (PIN)',
        buildLockSection()),
    ),

    about: () => el('div', { style: { textAlign: 'center', padding: '18px 6px' } },
      el('div', { style: { color: 'var(--accent)', display: 'flex', justifyContent: 'center', marginBottom: '10px' }, html: icon('logo', 54) }),
      el('h2', { style: { fontSize: '19px', marginBottom: '4px' }, text: 'Pigeonhole' }),
      el('div', { style: { color: 'var(--text-faint)', fontSize: '12px', marginBottom: '14px' }, text: `v${appInfo.version} · Electron ${appInfo.electron} · Chromium ${appInfo.chrome}` }),
      el('div', { class: 'row', style: { justifyContent: 'center', gap: '8px', flexWrap: 'wrap' } },
        el('button', { class: 'btn btn-sm', html: icon('download', 13) + ' Check for updates', onclick: () => checkUpdates({ manual: true }) })),
      el('div', { style: { marginTop: '10px', textAlign: 'left', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: '10px', padding: '4px 12px', marginBottom: '2px' } },
        toggleRow('Beta updates',
          'Ride pre-release builds: checks include GitHub releases marked as pre-release (e.g. v1.1.0-beta.1). Turn it off any time to settle back on stable.',
          !!st.betaUpdates, async (v) => {
            await PH().settings.set({ betaUpdates: v });
            await S.refresh();
            toast({ title: v ? 'Beta updates on' : 'Beta updates off', sub: v ? 'The next check looks at pre-release builds too.' : 'Checking stable releases only from now on.', type: 'info', ic: 'check', timeout: 4000 });
            checkUpdates({ manual: true });
          })),
      el('p', { style: { marginTop: '8px', fontSize: '11px', color: 'var(--text-faint)', lineHeight: '1.55', marginBottom: '16px' }, text: 'Updates pull from GitHub Releases automatically: the app checks on its own, downloads in the background and installs itself when you quit. Workspaces, vault and settings are never touched.' }),
      el('p', { style: { fontSize: '12.5px', color: 'var(--text-dim)', lineHeight: '1.6', marginBottom: '18px' }, text: 'A lightweight multi-identity workspace browser. Every account gets its own clean room - separate cookies, cache and storage - under one roof.' }),
      el('div', { class: 'row', style: { justifyContent: 'center', gap: '8px', flexWrap: 'wrap' } },
        el('button', { class: 'btn btn-sm', html: icon('docs', 13) + ' Documentation', onclick: () => PH().app.open('docs') }),
        el('button', { class: 'btn btn-sm', html: icon('download', 13) + ' Releases', onclick: () => PH().app.open('releases') }),
        el('button', { class: 'btn btn-sm', html: icon('external', 13) + ' GitHub', onclick: () => PH().app.open('repo') })),
      el('p', { style: { marginTop: '18px', fontSize: '11px', color: 'var(--text-faint)' }, text: 'MIT licensed. Built on Electron and Chromium.' }))
  };

  const tabsNav = el('div', { class: 'modal-tabs' }, TABS_LIST.map(([k, l]) =>
    el('button', { class: k === activeTab ? 'on' : '', text: l, onclick: () => settingsModal(k) })));

  openModal({
    title: 'Settings', size: 'lg',
    body: el('div', {}, tabsNav, el('div', { style: { paddingTop: '16px' } }, tabContent[activeTab]?.() || tabContent.general()))
  });
}

// =====================================================================
// Workspace settings
// =====================================================================
// opts.focusNetwork: scroll the modal straight to the Network (proxy) section
// and highlight it briefly - used by the net chip and net menu so proxy
// settings are impossible to miss.
export async function wsSettingsModal(wsId, opts = {}) {
  const w = S.ws(wsId);
  if (!w) return;
  qs('#modalRoot').replaceChildren();
  const nameInput = el('input', { class: 'input', value: /^Workspace \d+$/.test(w.name) ? '' : w.name, placeholder: `Workspace ${w.num} (default name)` });

  const hues = [36, 12, 350, 320, 262, 220, 190, 160, 90, 45];
  const colorDots = el('div', { class: 'row', style: { flexWrap: 'wrap', gap: '8px' } },
    hues.map(h => el('button', {
      style: {
        width: '30px', height: '30px', borderRadius: '9px', cursor: 'pointer',
        background: `hsl(${h} var(--h-tile-bg-s) var(--h-tile-bg-l))`, border: w.hue === h ? `2px solid hsl(${h} var(--h-tile-active-border-s) var(--h-tile-active-border-l))` : '1px solid var(--border-strong)',
        boxShadow: w.hue === h ? `0 0 0 3px hsl(${h} var(--h-tile-ring-s) var(--h-tile-ring-l) / .25)` : 'none'
      },
      title: 'Tile colour', onclick: async () => { await PH().workspaces.setHue(w.id, h); await S.refresh(); renderSidebar(); wsSettingsModal(wsId); }
    })));

  // ---------- per-workspace proxy routing ----------
  const p = w.proxy || { enabled: false, scheme: 'socks5', host: '', port: '', username: '', hasPassword: false, bypass: '' };
  // three routing modes: direct (own IP), auto (free pool exit, managed by
  // Pigeonhole), custom (user-supplied proxy). Legacy configs without a mode
  // field count as custom.
  let mode = p.mode === 'auto' ? 'auto' : (p.enabled && p.source === 'tailscale' ? 'tailscale' : (p.enabled ? 'custom' : 'direct'));
  let scheme = p.scheme === 'http' ? 'http' : 'socks5';
  const hostIn = el('input', { class: 'input mono', placeholder: 'proxy host, e.g. 127.0.0.1 or nl.proxy.io', value: p.host || '' });
  const portIn = el('input', { class: 'input mono', placeholder: '1080', value: p.port || '' });
  const userIn = el('input', { class: 'input mono', placeholder: 'username (optional)', value: p.username || '' });
  const passIn = el('input', { class: 'input mono', type: 'password', placeholder: p.hasPassword ? 'saved - type to replace' : 'password (optional)' });
  const bypassIn = el('input', { class: 'input mono span2', placeholder: 'bypass list, e.g. *.company.com;<local>', value: p.bypass || '' });

  // duplicate-exit warning, two layers: two workspaces on one exit address
  // share one public IP - which defeats identity separation.
  //   typed - editing custom fields that collide with ANY other workspace's
  //           exit (custom or pool-assigned alike)
  //   live  - this workspace's CURRENT exit is shared right now: the pool
  //           can hand one exit to two workspaces when it runs dry, a
  //           supervisor swap can land on a taken exit, and two custom
  //           configs can point at the same proxy. Nothing auto-rotates -
  //           the user may have a reason; the warning just says it.
  const dupOf = () => S.workspaces().find(x =>
    x.id !== w.id && x.proxy && x.proxy.enabled &&
    String(x.proxy.host || '').toLowerCase() === String(hostIn.value || '').trim().toLowerCase() &&
    Number(x.proxy.port) === Number(portIn.value) &&
    (x.proxy.scheme === 'socks5') === (scheme === 'socks5'));
  const dupWarn = el('div', { class: 'pill danger', style: { display: 'none', marginTop: '10px' } });
  const wsLabel = (x) => `Workspace ${x.num}${x.name && !/^Workspace \d+$/.test(x.name) ? ` (${x.name})` : ''}`;
  const syncDup = () => {   // typed collision in the custom fields
    const o = (mode === 'custom') ? dupOf() : null;
    if (o) {
      dupWarn.style.display = '';
      dupWarn.textContent = `${wsLabel(o)} already exits through this exact proxy - both would share one IP.`;
      return true;
    }
    dupWarn.style.display = 'none';
    return false;
  };
  const syncLiveDup = async () => {   // live collision on the saved exit
    try {
      const dupes = await PH().pool.dupes();
      const grp = (dupes || []).find(g => g.members.some(m => m.wsId === w.id));
      const others = grp ? grp.members.filter(m => m.wsId !== w.id) : [];
      if (!others.length) { dupWarn.style.display = 'none'; return; }
      dupWarn.style.display = '';
      dupWarn.textContent = others.length === 1
        ? `${wsLabel(others[0])} also exits through ${grp.exit} - these two identities share one public IP.`
        : `${others.map(m => wsLabel(m)).join(', ')} also exit through ${grp.exit} - these identities share one public IP.`;
    } catch { dupWarn.style.display = 'none'; }
  };
  const refreshDupWarn = async () => { if (!syncDup()) await syncLiveDup(); };
  hostIn.addEventListener('input', syncDup);
  portIn.addEventListener('input', syncDup);

  // live exit-IP probe: fetches an IP service through THIS workspace's session
  const ipOut = el('div', { class: 'hint', style: { marginTop: '8px', minHeight: '14px' }, text: '' });
  const testIpBtn = el('button', {
    class: 'btn btn-sm', html: icon('globe', 13) + ' Test exit IP', title: 'Asks an IP service through this workspace\u2019s connection',
    onclick: async () => {
      ipOut.textContent = 'Testing…';
      const r = await PH().workspaces.testProxy(w.id);
      if (r?.ok) ipOut.textContent = `Exit IP: ${r.ip} · ${r.ms || 0} ms · via ${r.via}`;
      else ipOut.textContent = `Test failed - ${r?.error || 'no answer'}`;
    }
  });

  // ---- auto (free pool) panel ----
  const exitChip = el('span', { class: 'net-chip ' + (mode === 'auto' ? 'proxy' : 'direct') }, el('span', { class: 'dot' }), el('span', { text: '…' }));
  const poolStat = el('div', { class: 'hint', style: { marginTop: '6px', minHeight: '14px' }, text: '…' });
  const regionSel = el('select', { class: 'input', style: { width: 'auto', minWidth: '140px' } });
  const renderExit = async () => {
    await S.refresh();
    const cur = (S.workspaces().find(x => x.id === w.id) || {}).proxy;
    exitChip.className = 'net-chip ' + (cur && cur.enabled ? 'proxy' : 'direct');
    if (cur && cur.enabled && cur.mode === 'auto') {
      const t = cur.trust;
      const trustTxt = !t ? ' · reputation not checked yet'
        : (t.aws === false || t.google === false) ? ` · refused by ${[t.aws === false && 'AWS', t.google === false && 'Google'].filter(Boolean).join(' & ')}`
        : (t.aws || t.google) ? ` · trusted by ${[t.aws && 'AWS', t.google && 'Google'].filter(Boolean).join(' & ')}` : ' · reputation unknown (slow exit)';
      exitChip.lastChild.textContent = (cur.country
        ? `Auto exit · ${cur.country} · ${cur.scheme.toUpperCase()} ${cur.host}:${cur.port} · ${cur.latencyMs || '?'} ms`
        : `Auto exit · ${cur.scheme.toUpperCase()} ${cur.host}:${cur.port} · ${cur.latencyMs || '?'} ms`) + trustTxt;
    } else if (cur && cur.enabled && cur.source === 'tailscale') {
      exitChip.lastChild.textContent = `Tailscale exit \u00b7 ${cur.exitName || 'your device'}`;
    } else if (cur && cur.enabled) {
      exitChip.lastChild.textContent = `Routed via ${cur.scheme.toUpperCase()} ${cur.host}:${cur.port}`;
    } else {
      exitChip.lastChild.textContent = 'Direct connection - your own IP';
    }
    refreshDupWarn();   // the exit just changed - re-check who shares it
  };
  const renderPoolStat = async () => {
    try {
      const s = await PH().pool.status();
      const age = s.ageSec == null ? 'never' : (s.ageSec > 90 ? Math.round(s.ageSec / 60) + ' min ago' : 'fresh');
      const mon = s.supervision || {};
      const monTxt = mon.sweeps > 0
        ? `monitoring every ${Math.max(1, Math.round((mon.everyMs || 45000) / 1000))}s · ${mon.rotations} auto-swap${mon.rotations === 1 ? '' : 's'} this session`
        : 'monitoring warming up…';
      poolStat.textContent = `Free pool: ${s.usable != null ? s.usable + ' ready' : s.verified} of ${s.verified} verified exits${s.trusted != null ? ` (${s.trusted} trusted by strict sites)` : ''} · ${age} · ${monTxt}` +
        (s.phase && s.phase !== 'idle' ? ' · checking…' : '');
    } catch { poolStat.textContent = ''; }
  };
  const loadRegions = async () => {
    try {
      const s = await PH().pool.status();
      const regs = await PH().pool.regions();
      regionSel.replaceChildren(
        el('option', { value: 'any', text: 'Smart pick (fastest + nearby)' }),
        el('option', { value: 'near', text: 'Nearby region only' }),
        ...regs.filter(r => r.country && r.country !== '??').slice(0, 30).map(r =>
          el('option', { value: r.country, text: `${r.country} (${r.count})` })));
      const pref = p.prefRegion || 'any';
      regionSel.value = ['any', 'near'].includes(pref) || regs.some(r => r.country === pref) ? pref : 'any';
      regionSel.title = s.userCountry ? `You appear to be in ${s.userCountry} - Smart pick prefers exits near it.` : 'Smart pick ranks exits by speed and distance from you.';
    } catch { }
  };
  const goAuto = async (region) => {
    exitChip.lastChild.textContent = 'Finding an exit…';
    poolStat.textContent = 'Warming the free pool…';
    try {
      const saved = await PH().workspaces.setProxyMode(w.id, 'auto', region || regionSel.value || 'any');
      await renderExit();
      toast({
        title: `Workspace ${w.num} exits through the free pool`,
        sub: saved && saved.country ? `${saved.scheme.toUpperCase()} ${saved.host}:${saved.port} · ${saved.country} · ${saved.latencyMs || '?'} ms - automatic, self-healing.` : `${saved.scheme.toUpperCase()} ${saved.host}:${saved.port} - automatic, self-healing.`,
        type: 'success', ic: 'check', timeout: 6000
      });
    } catch (e) {
      exitChip.lastChild.textContent = 'No exit available yet';
      poolStat.textContent = `The pool could not verify an exit just now (${String(e.message || e).slice(0, 80)}) - try Refresh in Settings → Network.`;
    }
    renderPoolStat();
  };
  const rotateBtn = el('button', {
    class: 'btn btn-sm', html: icon('globe', 13) + ' New exit', title: 'Swap to another verified exit from the free pool',
    onclick: async () => {
      exitChip.lastChild.textContent = 'Rotating…';
      try {
        const saved = await PH().pool.rotate(w.id);
        await renderExit();
        toast({ title: `Workspace ${w.num} rotated`, sub: `Now exiting via ${saved.scheme.toUpperCase()} ${saved.host}:${saved.port}`, type: 'success', ic: 'check', timeout: 5000 });
      } catch (e) { exitChip.lastChild.textContent = 'No alternative exit right now'; }
    }
  });
  regionSel.addEventListener('change', () => { if (mode === 'auto') goAuto(regionSel.value); });

  // ---- 1.5: lock, find-for-site, exit browser ----
  const KIND_TXT = { residential: 'Home', mobile: 'Mobile', datacenter: 'Datacenter' };
  const lockBox = el('input', { type: 'checkbox' });
  const lockRow = el('label', { class: 'row', style: { gap: '6px', alignItems: 'center', fontSize: '12px', cursor: 'pointer', marginBottom: '6px' }, title: 'While locked, Pigeonhole never swaps this exit on its own - use it for sign-ups and other sessions that must keep one IP. A hostile exit is still replaced.' },
    lockBox, el('span', { text: 'Lock this exit - no automatic swaps (sign-ups, banking, anything session-sensitive)' }));
  lockBox.addEventListener('change', async () => {
    await PH().pool.setPrefs(w.id, { locked: lockBox.checked });
    toast({ title: lockBox.checked ? 'Exit locked' : 'Exit unlocked', sub: lockBox.checked ? 'This workspace keeps its exit until you change it.' : 'Pigeonhole may swap the exit again when it dies or a better one shows up.', ic: 'check', timeout: 4000 });
  });
  const findOut = el('div', { class: 'hint', style: { marginTop: '4px', minHeight: '14px' } });
  const findBtn = el('button', {
    class: 'btn btn-sm accent', html: icon('globe', 13) + ' Find an exit for this site',
    title: 'Tests exits against the page open in this workspace, in the background, and switches only to one the site accepts. The winner is remembered for next time.',
    onclick: async () => {
      const url = Tabs.currentTab(w.id)?.url || '';
      if (!/^https?:/i.test(url)) { findOut.textContent = 'Open the site in this workspace first, then try again.'; return; }
      let host = ''; try { host = new URL(url).hostname; } catch { }
      findBtn.disabled = true; findOut.textContent = `Testing exits against ${host}\u2026 your current page is untouched until one passes.`;
      try {
        const r = await PH().pool.find(w.id, url);
        if (r.ok) {
          findOut.textContent = r.kept ? `Your current exit already works for ${host}.` : `Found one after ${r.tested} test${r.tested === 1 ? '' : 's'}: ${r.exit.country || '??'} ${KIND_TXT[r.exit.kind] || ''} ${r.exit.host} - switched and remembered for ${host}.`;
          await renderExit(); renderBrowser();
        } else findOut.textContent = `None of the ${r.tested} exits tested were accepted by ${host}. Try again in a few minutes - the pool keeps topping up.`;
      } catch (e) { findOut.textContent = String(e.message || e).slice(0, 120); }
      findBtn.disabled = false;
    }
  });

  // exit browser: filters (saved per workspace) + a ranked, clickable list
  const fSite = el('select', { class: 'input', style: { width: 'auto' } });
  const fCountries = el('input', { class: 'input mono', placeholder: 'only: US,CA', title: 'Only these countries (ISO codes)', style: { width: '120px' } });
  const fExclude = el('input', { class: 'input mono', placeholder: 'never: IN,BR', title: 'Never these countries (ISO codes)', style: { width: '120px' } });
  const fKind = el('select', { class: 'input', style: { width: 'auto' } },
    ...[['', 'Any type'], ['resmobile', 'Home + mobile'], ['residential', 'Home only'], ['mobile', 'Mobile only']].map(([v, t]) => el('option', { value: v, text: t })));
  const fSpeed = el('select', { class: 'input', style: { width: 'auto' } },
    ...[[0, 'Any speed'], [600, '< 600 ms'], [1200, '< 1.2 s'], [2500, '< 2.5 s']].map(([v, t]) => el('option', { value: String(v), text: t })));
  const addSiteIn = el('input', { class: 'input mono', placeholder: '+ test another site, e.g. reddit.com (Enter)', style: { flex: '1', minWidth: '220px' } });
  const listBox = el('div', { class: 'exit-list', style: { maxHeight: '260px', overflowY: 'auto', marginTop: '8px', border: '1px solid var(--border, rgba(127,127,127,.25))', borderRadius: '8px' } });
  const listHint = el('div', { class: 'hint', style: { marginTop: '4px' } });
  let siteDefs = [];
  const mark = (ok) => ok === true ? '\u2713' : ok === false ? '\u2717' : '\u00b7';
  const markColor = (ok) => ok === true ? 'var(--success)' : ok === false ? 'var(--danger)' : 'var(--text-faint)';
  const saveFilter = async () => {
    await PH().pool.setPrefs(w.id, { filter: { site: fSite.value, countries: fCountries.value, exclude: fExclude.value, kind: fKind.value, maxMs: Number(fSpeed.value) } });
    renderBrowser();
  };
  [fSite, fKind, fSpeed].forEach(x => x.addEventListener('change', saveFilter));
  [fCountries, fExclude].forEach(x => x.addEventListener('change', saveFilter));
  addSiteIn.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter' || !addSiteIn.value.trim()) return;
    try { siteDefs = await PH().pool.addSite(addSiteIn.value.trim()); addSiteIn.value = ''; await loadSites(); toast({ title: 'Site added to the exit tests', sub: 'Exits are tested against it as the pool refreshes.', ic: 'check', timeout: 4000 }); }
    catch (err) { toast({ title: 'Could not add that site', sub: String(err.message || err), ic: 'warn' }); }
  });
  const loadSites = async () => {
    siteDefs = await PH().pool.sites();
    const keep = fSite.value;
    fSite.replaceChildren(el('option', { value: '', text: 'Works for: any site' }), ...siteDefs.map(x => el('option', { value: x.id, text: 'Works for: ' + x.label })));
    fSite.value = keep;
  };
  const passesFilter = (x) => {
    const inc = fCountries.value.toUpperCase().split(/[\s,;]+/).filter(Boolean), exc = fExclude.value.toUpperCase().split(/[\s,;]+/).filter(Boolean);
    if (fSite.value && x.sites[fSite.value] !== true) return false;
    if (inc.length && !inc.includes(x.country)) return false;
    if (exc.length && exc.includes(x.country)) return false;
    if (fKind.value === 'residential' && x.kind !== 'residential') return false;
    if (fKind.value === 'resmobile' && !['residential', 'mobile'].includes(x.kind)) return false;
    if (fKind.value === 'mobile' && x.kind !== 'mobile') return false;
    if (Number(fSpeed.value) && x.ms > Number(fSpeed.value)) return false;
    return true;
  };
  const renderBrowser = async () => {
    let rows = [];
    try { rows = await PH().pool.list(); } catch { }
    const cur = (S.workspaces().find(x => x.id === w.id) || {}).proxy;
    const curKey = cur && cur.enabled ? `${cur.host}:${cur.port}` : '';
    const shown = rows.filter(passesFilter).slice(0, 60);
    const head = el('div', { class: 'exit-row exit-head' }, ...['', 'Type', 'Speed', 'Up', ...siteDefs.map(x => x.short || x.label), 'Used by', ''].map(t => el('span', { text: t })));
    listBox.style.setProperty('--exit-sites', String(siteDefs.length || 1));
    listBox.replaceChildren(head, ...shown.map(x => el('div', { class: 'exit-row' + (x.key === curKey ? ' current' : '') + (x.cooling ? ' cooling' : ''), title: `${x.protocol.toUpperCase()} ${x.key}${x.cooling ? ' - cooling (missed a check, re-testing)' : ''}` },
      el('span', { class: 'mono', text: x.country || '??' }),
      el('span', { text: KIND_TXT[x.kind] || '?' }),
      el('span', { text: x.ms ? x.ms + ' ms' : '?' }),
      el('span', { text: x.upMin >= 60 ? Math.round(x.upMin / 60) + ' h' : x.upMin + ' m' }),
      ...siteDefs.map(sd => el('span', { text: mark(x.sites[sd.id]), style: { color: markColor(x.sites[sd.id]), fontWeight: 600 } })),
      el('span', { text: x.key === curKey ? 'this one' : (x.usedBy ? 'Ws ' + x.usedBy : '') }),
      x.key === curKey || x.usedBy ? el('span') : el('button', {
        class: 'btn btn-sm', text: 'Use', onclick: async () => {
          try { await PH().pool.use(w.id, x.key); await renderExit(); renderBrowser(); toast({ title: `Workspace ${w.num} now exits via ${x.country || '??'} ${KIND_TXT[x.kind] || ''}`, sub: x.key, ic: 'check', type: 'success', timeout: 4000 }); }
          catch (e) { toast({ title: 'Could not switch', sub: String(e.message || e), ic: 'warn' }); renderBrowser(); }
        }
      }))));
    listHint.textContent = `${shown.length} of ${rows.length} exits match \u00b7 \u2713 accepted \u00b7 \u2717 refused \u00b7 \u00b7 not tested yet \u00b7 filters are saved for this workspace and steer automatic picks too.`;
  };
  const browser = el('div', { style: { display: 'none', marginTop: '8px' } },
    el('div', { class: 'row', style: { flexWrap: 'wrap', gap: '6px', alignItems: 'center' } }, fSite, fKind, fSpeed),
    el('div', { class: 'row', style: { flexWrap: 'wrap', gap: '6px', alignItems: 'center', marginTop: '6px' } }, fCountries, fExclude, addSiteIn),
    listBox, listHint);
  const browseBtn = el('button', {
    class: 'btn btn-sm', html: icon('search', 13) + ' Browse exits',
    onclick: async () => {
      const open = browser.style.display === 'none';
      browser.style.display = open ? '' : 'none';
      if (open) { await loadSites(); await renderBrowser(); }
    }
  });
  (async () => {
    try {
      const pr = await PH().pool.prefs(w.id);
      lockBox.checked = !!(pr && pr.locked);
      const f = (pr && pr.filter) || {};
      await loadSites();
      fSite.value = f.site || ''; fCountries.value = f.countries || ''; fExclude.value = f.exclude || '';
      fKind.value = f.kind || ''; fSpeed.value = String(f.maxMs || 0);
    } catch { }
  })();
  const autoPanel = el('div', { style: { display: mode === 'auto' ? '' : 'none', marginTop: '10px' } },
    el('div', { class: 'row', style: { marginBottom: '8px', flexWrap: 'wrap', gap: '8px', alignItems: 'center' } },
      exitChip, rotateBtn),
    el('div', { class: 'row', style: { marginBottom: '6px', flexWrap: 'wrap', gap: '8px', alignItems: 'center' } },
      el('span', { class: 'hint', style: { margin: '0' }, text: 'Prefer a region:' }), regionSel),
    lockRow,
    el('div', { class: 'row', style: { flexWrap: 'wrap', gap: '8px', alignItems: 'center' } }, findBtn, browseBtn),
    findOut,
    browser,
    poolStat,
    el('div', { class: 'hint', style: { marginTop: '6px' }, text: 'Pigeonhole picks a verified community proxy, watches it continuously (latency, reliability and your own page loads feed its score) and swaps it in the background when it dies or a clearly better one shows up - pages never reload mid-swap. Community exits are run by volunteers: HTTPS stays end-to-end encrypted, but the operator sees plain-HTTP traffic and the exit IP.' }));

  // ---- 1.5 Tailscale panel: one of your own exit nodes, PC untouched ----
  const tsBody = el('div', {});
  let tsTimer = null, tsSig = '', tsPending = null;   // pending sign-in link survives re-renders
  const tsHint = (t) => el('div', { class: 'hint', text: t });
  const tsAdmin = () => el('button', { class: 'btn btn-sm btn-ghost', text: 'Open Tailscale admin console', onclick: () => PH().tailscale.openExternal('https://login.tailscale.com/admin/machines') });
  const tsDetails = (st) => {
    const lines = [st.backendState ? 'State: ' + st.backendState : '', ...(st.health || []).map(h => 'Tailscale says: ' + h), st.lastError ? 'Last error: ' + st.lastError : ''].filter(Boolean);
    return lines.length ? el('details', { style: { marginTop: '8px' } }, el('summary', { class: 'hint', style: { cursor: 'pointer' }, text: 'Details' }),
      el('div', { class: 'hint mono', style: { whiteSpace: 'pre-wrap', userSelect: 'text' }, text: [...lines, ...(st.log || []).map(l => '  ' + l)].join('\n') })) : null;
  };
  const tsSignIn = async (fresh) => {
    const r = await PH().tailscale.login(!!fresh);
    if (r.url) { tsPending = { url: r.url, qr: r.qr || '', at: Date.now() }; PH().tailscale.openExternal(r.url); }
    else if (r.error) tsPending = { error: r.error, at: Date.now() };
    tsSig = ''; tsRender();
  };
  const tsRender = async () => {
    let st;
    try { st = await PH().tailscale.status(); } catch (e) { st = { installed: true, phase: 'error', error: String(e.message || e) }; }
    const cur = (S.workspaces().find(x => x.id === w.id) || {}).proxy;
    const routed = !!(cur && cur.enabled && cur.source === 'tailscale');
    // re-render only when something visible changed (the old 4-second
    // repaint wiped the sign-in link and made it look like nothing happened)
    const sig = JSON.stringify([st.phase, st.backendState, st.health, st.lastError, routed, (st.devices || []).map(x => [x.name, x.online, x.active, x.exitOption]), tsPending && (tsPending.url || tsPending.error)]);
    if (sig === tsSig) return;
    tsSig = sig;
    if (st.phase !== 'needs-login') tsPending = null;
    if (!st.installed) {
      tsBody.replaceChildren(tsHint(st.phase === 'unsupported' ? 'Tailscale exits are Windows-only for now.' : 'Tailscale is not installed on this PC. Install it (free) - Pigeonhole only borrows its program files; your PC does not have to be connected or routed.'),
        st.phase === 'unsupported' ? null : el('button', { class: 'btn btn-sm accent', style: { marginTop: '8px' }, text: 'Get Tailscale', onclick: () => PH().tailscale.openExternal('https://tailscale.com/download/windows') }));
      return;
    }
    if (st.phase === 'needs-login') {
      const kids = [tsHint('Pigeonhole runs its own private Tailscale device ("pigeonhole-\u2026"), proxy-only: only workspaces you route here use it, your PC\u2019s connection stays as it is, and nothing can connect in to it. Sign it in to your tailnet once.')];
      if (tsPending && tsPending.url) {
        kids.push(el('div', { class: 'ts-wait' },
          el('div', { style: { fontWeight: 600, fontSize: '12.5px' }, text: 'Waiting for you to approve the sign-in\u2026' }),
          tsHint('The Tailscale page opened in your normal browser. Sign in there and press Connect. This panel moves on by itself within a few seconds - no need to click again. On a phone? Scan the code.'),
          tsPending.qr ? el('img', { src: tsPending.qr, width: 128, height: 128, style: { marginTop: '6px', imageRendering: 'pixelated', background: '#fff', borderRadius: '6px' } }) : null,
          el('div', { class: 'hint mono', style: { marginTop: '4px', userSelect: 'text', wordBreak: 'break-all' }, text: tsPending.url }),
          el('div', { class: 'row', style: { gap: '6px', marginTop: '6px' } },
            el('button', { class: 'btn btn-sm', text: 'Open the sign-in page again', onclick: () => PH().tailscale.openExternal(tsPending.url) }),
            el('button', { class: 'btn btn-sm btn-ghost', text: 'Start over with a new link', onclick: () => tsSignIn(true) }))));
      } else {
        if (tsPending && tsPending.error) kids.push(el('div', { class: 'pill danger', style: { marginTop: '8px' }, text: tsPending.error }));
        kids.push(el('button', { class: 'btn btn-sm accent', style: { marginTop: '8px' }, text: 'Sign in Pigeonhole\u2019s Tailscale device', onclick: async (e) => { e.currentTarget.disabled = true; e.currentTarget.textContent = 'Asking Tailscale for a sign-in link\u2026'; await tsSignIn(false); } }));
      }
      kids.push(tsDetails(st));
      tsBody.replaceChildren(...kids);
      return;
    }
    if (st.phase === 'needs-approval') {
      tsBody.replaceChildren(
        el('div', { class: 'pill accent', text: 'Signed in - waiting for approval in your tailnet' }),
        tsHint(`Your tailnet requires new devices to be approved. In the Tailscale admin console -> Machines, find "${st.self && st.self.name || 'pigeonhole-\u2026'}" and choose Approve. This panel continues by itself.`),
        el('div', { class: 'row', style: { gap: '6px', marginTop: '6px' } }, tsAdmin()), tsDetails(st));
      return;
    }
    if (st.phase === 'stopped') {
      tsBody.replaceChildren(tsHint('Pigeonhole\u2019s Tailscale device is signed in but not connected.'),
        el('button', { class: 'btn btn-sm accent', style: { marginTop: '8px' }, text: 'Connect', onclick: async (e) => { e.currentTarget.disabled = true; await PH().tailscale.connect(); tsSig = ''; tsRender(); } }), tsDetails(st));
      return;
    }
    if (st.phase !== 'running') {
      tsBody.replaceChildren(tsHint(st.phase === 'error' ? `Tailscale could not start: ${st.error || 'unknown error'}` : 'Connecting to your tailnet\u2026'), tsDetails(st));
      return;
    }
    const exits = st.exits || [];
    const list = exits.length ? exits.map(x => el('div', { class: 'ts-exit' + (x.active && routed ? ' current' : '') },
      el('span', { class: 'ts-dot ' + (x.online ? 'on' : 'off') }),
      el('span', { class: 'grow', text: x.name }),
      el('span', { class: 'hint', style: { margin: 0 }, text: [x.os, x.online ? '' : 'offline'].filter(Boolean).join(' \u00b7 ') }),
      x.active && routed ? el('span', { class: 'pill success', text: 'In use' }) : el('button', {
        class: 'btn btn-sm', text: 'Use', disabled: !x.online, onclick: async (e) => {
          e.currentTarget.disabled = true;
          try {
            await PH().tailscale.use(w.id, x.ip, x.name);
            await S.refresh(); bus.emit('chrome-updated'); renderExit();
            toast({ title: `Workspace ${w.num} now exits through ${x.name}`, sub: 'Through Pigeonhole\u2019s private Tailscale device - your PC\u2019s own route is unchanged.' + (exits.length > 1 ? ' Other Tailscale workspaces share this exit.' : ''), type: 'success', ic: 'check', timeout: 6000 });
          } catch (err) { toast({ title: 'Could not use that exit', sub: String(err.message || err).slice(0, 160), ic: 'warn', timeout: 8000 }); }
          tsSig = ''; tsRender();
        }
      }))) : [tsHint('Signed in, but no device in your tailnet offers itself as an exit node yet. On the phone or server: Tailscale -> "Run as exit node", then approve it in the admin console (Machines -> \u2026 -> Edit route settings -> Use as exit node).'), el('div', { style: { marginTop: '6px' } }, tsAdmin())];
    // every device in the tailnet, so a phone that is online but not offered
    // as an exit node is visible (and explained) instead of just missing
    const others = (st.devices || []).filter(d => !d.exitOption);
    const devList = others.length ? el('details', { style: { marginTop: '8px' }, open: !exits.length },
      el('summary', { class: 'hint', style: { cursor: 'pointer' }, text: `Other devices in your tailnet (${others.length}) - not available as exit nodes` }),
      ...others.map(d => el('div', { class: 'ts-exit', style: { opacity: 0.75 } },
        el('span', { class: 'ts-dot ' + (d.online ? 'on' : 'off') }), el('span', { class: 'grow', text: d.name }),
        el('span', { class: 'hint', style: { margin: 0 }, text: [d.os, d.online ? 'online' : 'offline'].filter(Boolean).join(' \u00b7 ') }))),
      tsHint('To use one of these: on that device turn on Tailscale \u2192 "Run as exit node" (Android: Exit node \u2192 Run as exit node), then in the admin console \u2192 Machines \u2192 \u2026 \u2192 Edit route settings \u2192 tick "Use as exit node". It appears above within seconds.'),
      el('div', { style: { marginTop: '4px' } }, tsAdmin())) : null;
    tsBody.replaceChildren(
      el('div', { class: 'pill success', style: { marginBottom: '6px' }, text: `Connected as ${st.self ? st.self.name : 'Pigeonhole'}${st.tailnet ? ' \u00b7 ' + st.tailnet : ''}` }),
      tsHint(exits.length ? 'Pick an exit node:' : 'Exit nodes:'),
      ...list,
      devList,
      st.current ? el('button', { class: 'btn btn-sm btn-ghost', style: { marginTop: '6px' }, text: `Stop using ${st.current.name}`, title: 'Tailscale-routed workspaces go back to Direct', onclick: async () => { await PH().tailscale.clearExit(); await S.refresh(); bus.emit('chrome-updated'); renderExit(); tsSig = ''; tsRender(); } }) : null,
      tsHint('One exit at a time is shared by all Tailscale-routed workspaces. Exits on a phone use its mobile data.'),
      el('button', { class: 'btn btn-sm btn-ghost', style: { marginTop: '6px' }, text: 'Sign Pigeonhole\u2019s device out', onclick: async () => { await PH().tailscale.logout(); tsSig = ''; tsRender(); } }),
      tsDetails(st));
  };
  const tsPanel = el('div', { style: { display: mode === 'tailscale' ? '' : 'none', marginTop: '10px' } }, tsBody);
  const tsWatch = () => { clearInterval(tsTimer); if (mode === 'tailscale') { tsSig = ''; tsRender(); tsTimer = setInterval(() => { if (!document.body.contains(tsPanel)) { clearInterval(tsTimer); return; } tsRender(); }, 3000); } };

  // ---- custom panel (the classic fields) ----
  const schemeSeg = el('div', { class: 'seg span2' }, [['socks5', 'SOCKS5'], ['http', 'HTTP']].map(([k, l]) =>
    el('button', {
      class: scheme === k ? 'on accent' : '', text: l,
      onclick: () => { scheme = k; [...schemeSeg.children].forEach((b, i) => b.classList.toggle('on', i === (k === 'socks5' ? 0 : 1))); [...schemeSeg.children].forEach(b => b.classList.toggle('accent', b.classList.contains('on'))); refreshDupWarn(); }
    })));
  const proxyFields = el('div', { class: 'proxy-grid', style: { display: mode === 'custom' ? '' : 'none' } }, schemeSeg, hostIn, portIn, userIn, passIn, bypassIn);

  // ---- mode segment ----
  const modeSeg = el('div', { class: 'seg', style: { marginBottom: '12px' } }, [['direct', 'Direct'], ['auto', 'Auto (free pool)'], ['tailscale', 'Tailscale exit'], ['custom', 'Custom']].map(([k, l]) =>
    el('button', {
      id: 'mode-' + k, class: mode === k ? 'on accent' : '', text: l,
      onclick: async () => {
        if (mode === k) return;
        mode = k;
        [...modeSeg.children].forEach(b => { b.classList.toggle('on', b.id === 'mode-' + k); b.classList.toggle('accent', b.classList.contains('on')); });
        proxyFields.style.display = mode === 'custom' ? '' : 'none';
        autoPanel.style.display = mode === 'auto' ? '' : 'none';
        tsPanel.style.display = mode === 'tailscale' ? '' : 'none';
        tsWatch();
        refreshDupWarn();
        if (k === 'auto') { await goAuto(); }
        if (k === 'direct') {
          await PH().workspaces.setProxyMode(w.id, 'direct');
          await renderExit();
          toast({ title: `Workspace ${w.num} is back on a direct connection`, type: 'success', ic: 'check' });
        }
      }
    })));

  const netSection = section('Network',
    el('div', { style: { fontWeight: 550, fontSize: '12.5px', marginBottom: '2px' }, text: 'Route this workspace' }),
    el('div', { style: { fontSize: '11px', color: 'var(--text-faint)', marginBottom: '10px' }, text: 'Direct keeps your own IP. Auto exits through a free community proxy that Pigeonhole picks, verifies and heals. Custom routes through your own proxy.' }),
    modeSeg,
    autoPanel,
    tsPanel,
    proxyFields,
    el('div', { class: 'row', style: { marginTop: '10px', flexWrap: 'wrap', gap: '8px', alignItems: 'center' } },
      testIpBtn,
      el('span', { class: 'hint', style: { margin: '0' }, text: 'Proves the real exit IP this workspace uses right now.' })),
    ipOut,
    dupWarn,
    el('div', { class: 'hint', style: { marginTop: '8px' }, text: 'Applies immediately and reloads the open tab. Custom proxies: SOCKS5 or HTTP, credentials stored encrypted like the vault; bypass list follows Chromium rules (leave empty for just <local>).' }));
  if (mode === 'auto') { renderExit(); }
  tsWatch();
  renderPoolStat();
  loadRegions();
  refreshDupWarn();
  if (mode !== 'custom') {
    proxyFields.querySelectorAll('input, button, select').forEach(x => { x.disabled = mode === 'custom'; });
  }

  // ---------- per-workspace user agent override (1.3.0) ----------
  const uaOriginal = typeof w.userAgent === 'string' ? w.userAgent : '';
  const uaIn = el('input', { class: 'input mono', maxlength: 500, placeholder: 'empty = the default Chromium identity', value: uaOriginal });
  const uaReset = el('button', {
    class: 'btn btn-sm', text: 'Reset to default',
    title: 'Clears the override and reloads this workspace on the default identity',
    onclick: async () => {
      uaIn.value = '';
      await PH().workspaces.setUserAgent(w.id, '');
      await S.refresh();
      toast({ title: `Workspace ${w.num} is back on the default user agent`, type: 'success', ic: 'check' });
    }
  });
  const uaSection = section('User agent',
    el('div', { style: { fontSize: '11px', color: 'var(--text-faint)', marginBottom: '10px' }, text: 'Optional: send a different browser identity from this workspace only. Sites see the string you paste instead of Pigeonhole\u2019s Chromium signature - handy when a provider distrusts unusual browsers. Cookies, storage and every other isolation layer are unaffected.' }),
    uaIn,
    el('div', { class: 'row', style: { marginTop: '8px', flexWrap: 'wrap', gap: '8px', alignItems: 'center' } },
      uaReset,
      el('span', { class: 'hint', style: { margin: '0' }, text: 'Applies on Save - the open tab reloads so the new identity is sent immediately.' })));

  // ---------- 1.5 mobile mode ----------
  const mobBox = el('input', { type: 'checkbox' });
  mobBox.checked = !!w.mobile;
  mobBox.addEventListener('change', async () => {
    await PH().workspaces.setMobile(w.id, mobBox.checked);
    await S.refresh(); bus.emit('chrome-updated');
    try { Tabs.reload(w.id); } catch { }
    toast({ title: mobBox.checked ? `Workspace ${w.num} now presents as a phone` : `Workspace ${w.num} is back to desktop`, sub: mobBox.checked ? 'Android Chrome identity, mobile client hints, phone-sized touch screen. The open tab reloaded.' : 'The open tab reloaded with the desktop identity.', type: 'success', ic: 'check', timeout: 5000 });
  });
  // 1.5 device profile
  const fpBox = el('input', { type: 'checkbox' });
  fpBox.checked = !(w.fp && w.fp.on === false);
  const fpOffList = el('div', { style: { marginTop: '6px' } });
  const curHost = (() => { try { const u = Tabs.currentTab(w.id)?.url || ''; return /^https?:/i.test(u) ? new URL(u).hostname.replace(/^www\./, '') : ''; } catch { return ''; } })();
  const renderFpOff = (off) => {
    fpOffList.replaceChildren(
      ...(off || []).map(h => el('span', { class: 'pill', style: { marginRight: '6px', display: 'inline-flex', gap: '4px', alignItems: 'center' } }, el('span', { text: 'off on ' + h }),
        el('button', { class: 'icon-btn sm', html: icon('close', 11), title: 'Protect this site again', onclick: async () => { const r = await PH().workspaces.fingerprint(w.id, { removeOff: h }); renderFpOff(r.off); try { Tabs.reload(w.id); } catch { } } }))),
      curHost && !(off || []).includes(curHost) ? el('button', { class: 'btn btn-sm btn-ghost', text: `Turn off for ${curHost}`, title: 'If this site misbehaves with the device profile, show it the real values instead', onclick: async () => { const r = await PH().workspaces.fingerprint(w.id, { addOff: curHost }); renderFpOff(r.off); try { Tabs.reload(w.id); } catch { } } }) : null);
  };
  renderFpOff(w.fp && w.fp.off);
  fpBox.addEventListener('change', async () => {
    await PH().workspaces.fingerprint(w.id, { on: fpBox.checked });
    try { Tabs.reload(w.id); } catch { }
    toast({ title: fpBox.checked ? 'Device profile on' : 'Device profile off', sub: fpBox.checked ? 'Sites see this workspace as its own computer again.' : 'Sites see the real canvas, graphics and audio values of this PC - the same in every workspace.', ic: 'check', timeout: 5000 });
  });
  const fpNew = el('button', { class: 'btn btn-sm btn-ghost', text: 'New device profile', title: 'Sites will see a different computer from now on - remembered-device sign-ins may ask you to verify again',
    onclick: async () => { await PH().workspaces.fingerprint(w.id, { regenerate: true }); try { Tabs.reload(w.id); } catch { } toast({ title: 'New device profile', sub: 'Sites now see a different computer in this workspace. Expect "new device" checks on sign-ins.', ic: 'check', timeout: 6000 }); } });
  // 1.5 third-party cookies + plain-HTTP exceptions (per workspace)
  const tpBox = el('input', { type: 'checkbox' });
  tpBox.checked = !!w.block3pCookies;
  tpBox.addEventListener('change', async () => {
    await PH().workspaces.privacy(w.id, { block3pCookies: tpBox.checked });
    try { Tabs.reload(w.id); } catch { }
    toast({ title: tpBox.checked ? 'Third-party cookies blocked' : 'Third-party cookies allowed', sub: tpBox.checked ? 'Embedded trackers get no cookies in this workspace. If a "Sign in with\u2026" button or an embedded login stops working, turn this off.' : 'Embedded content can use cookies again, as in Chrome.', ic: 'check', timeout: 6000 });
  });
  const httpList = el('div', { style: { marginTop: '4px' } });
  const renderHttp = (list) => httpList.replaceChildren(...(list || []).map(h => el('span', { class: 'pill', style: { marginRight: '6px', display: 'inline-flex', gap: '4px', alignItems: 'center' } }, el('span', { text: 'http ok: ' + h }),
    el('button', { class: 'icon-btn sm', html: icon('close', 11), onclick: async () => { const r = await PH().workspaces.privacy(w.id, { disallowHttp: h }); renderHttp(r.httpAllow); } }))),
    curHost && !(list || []).includes(curHost) && /^http:/i.test(Tabs.currentTab(w.id)?.url || '') ? el('button', { class: 'btn btn-sm btn-ghost', text: `Allow plain HTTP for ${curHost}`, onclick: async () => { const r = await PH().workspaces.privacy(w.id, { allowHttp: curHost }); renderHttp(r.httpAllow); } }) : null);
  renderHttp(w.httpAllow);
  const fpSection = section('Device profile (fingerprint protection)',
    el('label', { class: 'row', style: { gap: '8px', alignItems: 'center', cursor: 'pointer', fontSize: '12.5px', fontWeight: 550 } }, fpBox, el('span', { text: 'Give this workspace its own device fingerprint' })),
    el('div', { style: { fontSize: '11px', color: 'var(--text-faint)', marginTop: '6px' }, text: 'Sites can recognise a computer from how it draws graphics, plays audio and what its graphics card reports - the same in every workspace, so they could tell your workspaces apart from each other only by cookies and IP. With this on, each workspace looks like its own ordinary computer, and the SAME one on every visit (changing on every visit would look like a bot). Nothing visible changes.' }),
    fpOffList,
    el('div', { class: 'row', style: { marginTop: '8px', gap: '8px' } }, fpNew),
    el('label', { class: 'row', style: { gap: '8px', alignItems: 'center', cursor: 'pointer', fontSize: '12.5px', fontWeight: 550, marginTop: '12px' } }, tpBox, el('span', { text: 'Block third-party cookies' })),
    el('div', { style: { fontSize: '11px', color: 'var(--text-faint)', marginTop: '4px' }, text: 'Stops embedded trackers and ad frames from recognising you across sites within this workspace. Some embedded logins (\u201cSign in with\u2026\u201d pop-ins) need them.' }),
    httpList);

  const mobileSection = section('Device',
    el('label', { class: 'row', style: { gap: '8px', alignItems: 'center', cursor: 'pointer', fontSize: '12.5px', fontWeight: 550 } }, mobBox, el('span', { text: 'Mobile mode - present this workspace as a phone' })),
    el('div', { style: { fontSize: '11px', color: 'var(--text-faint)', marginTop: '6px' }, text: 'The opposite of Chrome\u2019s \u201cDesktop site\u201d switch: sites see Android Chrome (user agent, client hints, touch, a phone-sized screen). Some sites are simply easier from a phone - sign-ups included. Applies immediately; the open tab reloads.' }));

  // ---------- mail backup files captured for this workspace ----------
  const fmtBytes = (b) => b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : (b >= 1024 ? Math.round(b / 1024) + ' KB' : b + ' B');
  const backupsSection = section('Mail backup files',
    el('div', { style: { fontSize: '11px', color: 'var(--text-faint)', marginBottom: '10px' }, text: 'Backup and recovery files your mail provider hands out are kept here instead of cluttering the Downloads folder - tied to this workspace, ready if the account ever needs restoring. Files from the Downloads folder that match this workspace are imported automatically.' }),
    ...(() => {
      const list = (w.backups || []);
      if (!list.length) {
        return [el('div', { class: 'hint', text: 'No backup files yet. When ' + (w.identity ? w.identity.email : 'this workspace\u2019s mailbox') + ' exports one, it lands here automatically.' })];
      }
      return list.map(b => el('div', {
        class: 'row', style: { flexWrap: 'nowrap', gap: '8px', padding: '7px 9px', marginBottom: '6px', background: 'var(--surface-2)', borderRadius: '7px', alignItems: 'center' }
      },
        el('span', { style: { flex: '1', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '12px' }, title: b.name, text: b.name }),
        el('span', { class: 'pill muted', text: fmtBytes(b.bytes) }),
        b.provider ? el('span', { class: 'pill muted', text: b.provider }) : null,
        el('span', { class: 'pill muted', title: b.capturedAt ? new Date(b.capturedAt).toLocaleString() : '', text: b.source === 'legacy' ? 'from Downloads' : fmtDate(b.capturedAt) }),
        el('button', {
          class: 'btn btn-sm', text: 'Show in folder',
          onclick: async () => {
            try { await PH().backups.open(w.id, b.name); }
            catch (e) { toast({ title: 'Backup file not found', sub: String(e.message || e).slice(0, 80), type: 'error', ic: 'warn' }); }
          }
        })
      ));
    })(),
    el('div', { class: 'row', style: { marginTop: '4px', flexWrap: 'wrap', gap: '8px' } },
      el('button', {
        class: 'btn btn-sm', text: 'Scan Downloads for more',
        title: 'Looks through the Downloads folder for backup files matching this workspace (and others)',
        onclick: async () => {
          toast({ title: 'Scanning the Downloads folder…', type: 'info', ic: 'clock', timeout: 2200 });
          try {
            const r = await PH().backups.rescan();
            await S.refresh();
            wsSettingsModal(wsId);
            toast({ title: r.imported ? `Imported ${r.imported} backup file${r.imported === 1 ? '' : 's'}` : 'Nothing new found', sub: r.imported ? `Moved into the matching workspaces - ignored ${r.ignored} unrelated file${r.ignored === 1 ? '' : 's'}.` : `${r.ignored} unrelated file${r.ignored === 1 ? '' : 's'} left alone.`, type: r.imported ? 'success' : 'info', ic: 'check', timeout: 5000 });
          } catch (e) { toast({ title: 'Scan failed', sub: String(e.message || e).slice(0, 80), type: 'error', ic: 'warn' }); }
        }
      }),
      el('span', { class: 'hint', style: { margin: '0', fontSize: '11px' }, text: 'A backup file is only claimed when its name ties it to a workspace mailbox.' })));

  openModal({
    title: `Workspace ${w.num} settings`, size: '',
    body: el('div', {},
      section('Name', nameInput,
        `Shown in the sidebar tooltip and the top bar. Default: “Workspace ${w.num}”${w.identity ? ` - currently named after ${w.identity.email}` : ''}.`),
      section('Tile colour', colorDots),
      netSection,
      fpSection,
      mobileSection,
      uaSection,
      backupsSection,
      section('Danger zone',
        el('div', { class: 'row', style: { flexWrap: 'wrap', gap: '8px' } },
          el('button', {
            class: 'btn', text: 'Clear browsing data', onclick: async () => {
              const ok = await confirmModal({ title: 'Clear workspace data?', body: `Wipes cookies, cache, local storage and service workers for workspace ${w.num}. Vault entries stay.`, actionLabel: 'Clear data' });
              if (ok) { await PH().workspaces.clearData(w.id); toast({ title: `Workspace ${w.num} data cleared`, type: 'success', ic: 'check' }); }
            }
          }),
          el('button', {
            class: 'btn btn-danger', text: 'Delete workspace', onclick: async () => {
              const ok = await confirmModal({ title: `Delete workspace ${w.num}?`, body: 'Removes the workspace, its isolated profile and its vault. This cannot be undone.', actionLabel: 'Delete workspace', danger: true });
              if (ok) {
                Tabs.destroyWorkspace(w.id);
                await PH().workspaces.remove(w.id);
                await S.refresh();
                const next = S.workspaces()[0];
                if (next) Tabs.switchWorkspace(next.id, { fromBoot: true });
                renderSidebar();
              }
            }
          })))
    ),
    footer: [
      { label: 'Close' },
      {
        label: 'Save', primary: true, onClick: async () => {
          if (nameInput.value.trim()) { await PH().workspaces.rename(w.id, nameInput.value.trim().slice(0, 80)); }
          // per-workspace proxy: 'auto' and 'direct' were applied the moment
          // the segment was clicked; 'custom' saves here
          if (mode === 'custom') {
            const host = hostIn.value.trim();
            const port = Number(portIn.value);
            if (!host || !Number.isFinite(port) || port < 1 || port > 65535) {
              toast({ title: 'Proxy not saved', sub: 'A host and a port between 1 and 65535 are required.', type: 'error', ic: 'warn', timeout: 6000 });
              return false;   // keep the dialog open so the fields can be fixed
            }
            await PH().workspaces.setProxy(w.id, {
              enabled: true, scheme, host, port,
              username: userIn.value.trim(),
              password: passIn.value,
              keepPassword: !passIn.value && !!p.hasPassword,
              bypass: bypassIn.value.trim()
            });
            await S.refresh();
            const other = S.workspaces().find(x => x.id !== w.id && x.proxy && x.proxy.enabled && x.proxy.mode !== 'auto' &&
              String(x.proxy.host).toLowerCase() === host.toLowerCase() && Number(x.proxy.port) === port &&
              x.proxy.scheme === scheme);
            toast({
              title: other ? `Workspace ${w.num} routed - but so is ${other.num}` : `Workspace ${w.num} routed`,
              sub: other ? 'Both exit through the same proxy, so those accounts share one IP. Change one of them if that was not the plan.' : `${scheme.toUpperCase()} ${host}:${port} - the open tab reloads through it.`,
              type: other ? 'warn' : 'success', ic: other ? 'warn' : 'check', timeout: other ? 8000 : 5000
            });
          } else if (mode === 'auto') {
            // make sure an exit actually landed even if the panel's first try
            // failed while the modal was open
            try { await PH().workspaces.setProxyMode(w.id, 'auto', regionSel.value || 'any'); } catch { }
          }
          // per-workspace user agent: saved only when the field changed
          // (the Reset button applies its clear immediately)
          const uaVal = uaIn.value.replace(/[\r\n\0]/g, '').trim().slice(0, 500);
          if (uaVal !== uaOriginal) {
            await PH().workspaces.setUserAgent(w.id, uaVal);
            toast({
              title: uaVal ? `Workspace ${w.num} now sends a custom user agent` : `Workspace ${w.num} is back on the default user agent`,
              sub: uaVal ? 'The open tab reloads so the new identity is sent right away.' : undefined,
              type: 'success', ic: 'check', timeout: 5000
            });
          }
          await S.refresh(); renderSidebar(); bus.emit('chrome-updated');
        }
      }
    ]
  });

  // proxy entry points: land the view on the Network section with a short
  // highlight so the toggle is impossible to miss
  if (opts.focusNetwork) {
    const body = qs('#modalRoot .modal-body');
    const secs = [...(body ? body.querySelectorAll('.section') : [])];
    const net = secs.find(s => s.querySelector('h3')?.textContent === 'Network');
    if (net) {
      net.scrollIntoView({ block: 'start' });
      if (body) body.scrollTop = Math.max(0, body.scrollTop - 6);
      net.classList.add('flash');
      setTimeout(() => net.classList.remove('flash'), 1600);
      if (mode === 'custom') setTimeout(() => hostIn.focus(), 60);
    }
  }
}

// =====================================================================
// small helpers
// =====================================================================
function section(title, ...children) {
  return el('div', { class: 'section' }, el('h3', { text: title }), ...children);
}
function field(label, control, hint = '') {
  return el('div', { class: 'field' },
    label ? el('label', { text: label }) : null,
    control,
    hint ? el('div', { class: 'hint', text: hint }) : null);
}
function toggleRow(label, sub, value, onChange) {
  const input = el('input', { type: 'checkbox' });
  input.checked = !!value;
  input.addEventListener('change', () => onChange(input.checked));
  return el('label', { class: 'row between', style: { padding: '9px 0', borderBottom: '1px solid var(--border)', cursor: 'pointer' } },
    el('span', { class: 'grow', style: { paddingRight: '12px' } },
      el('div', { style: { fontWeight: 550, fontSize: '12.5px' }, text: label }),
      el('div', { style: { fontSize: '11px', color: 'var(--text-faint)', marginTop: '2px' }, text: sub })),
    el('span', { class: 'switch' }, input, el('i', {})));
}

// a bare switch for cards (the same .switch component, without a wrapping row)
function switchEl(value, onChange) {
  const input = el('input', { type: 'checkbox' });
  input.checked = !!value;
  input.addEventListener('change', () => onChange(input.checked));
  return el('span', { class: 'switch' }, input, el('i', {}));
}

// extension card for Settings > Extensions (+ quick panel)
function extCard(x, st = {}) {
  const card = el('div', { class: 'ext-card' },
    el('div', { class: 'row between', style: { alignItems: 'flex-start', gap: '10px' } },
      el('div', { class: 'grow' },
        el('div', { class: 'row', style: { gap: '6px', alignItems: 'center', flexWrap: 'wrap' } },
          el('b', { style: { fontSize: '12.5px', fontWeight: 600 }, text: x.name }),
          el('span', { class: 'pill muted', text: 'v' + x.version }),
          el('span', { class: 'pill muted', text: 'Built-in' })),
        el('p', { style: { fontSize: '11.5px', color: 'var(--text-dim)', marginTop: '5px', lineHeight: '1.5' }, text: x.description })),
      switchEl(x.enabled, async (v) => {
        try {
          await PH().extensions.setEnabled(x.id, v);
          toast({ title: `${x.name} ${v ? 'on' : 'off'}`, sub: v ? 'Applies to every workspace right away.' : 'Off everywhere until you switch it back on.', type: 'info', ic: 'check', timeout: 3500 });
        } catch (e) {
          toast({ title: 'Could not switch the extension', sub: String(e?.message || e), type: 'error', ic: 'warn' });
        }
      })));

  if (x.id === 'adshield') {
    const level = st.adshield?.level || x.config?.level || 'standard';
    const sites = st.adshield?.sites || {};
    const n = Object.keys(sites).length;
    card.append(el('div', { class: 'row', style: { flexWrap: 'wrap', gap: '8px', alignItems: 'center', marginTop: '9px' } },
      el('div', { class: 'seg' }, [['basic', 'Basic'], ['standard', 'Standard'], ['strict', 'Strict']].map(([k, l]) =>
        el('button', { class: k === level ? 'on accent' : '', text: l, onclick: async () => { await PH().extensions.setConfig({ level: k }); await S.refresh(); settingsModal('extensions'); } }))),
      n ? el('span', { class: 'pill muted', text: `${n} site rule${n > 1 ? 's' : ''}` }) : null,
      n ? el('button', { class: 'btn btn-sm', text: 'Reset site rules', onclick: async () => { await PH().extensions.setConfig({ resetSites: true }); await S.refresh(); settingsModal('extensions'); } }) : null));
  }
  if (x.id === 'videospeed') {
    card.append(el('div', { class: 'hint', style: { marginTop: '8px' }, text: 'S slower · D faster · R reset · V show/hide · Z/X seek ±10s · G remember speed for this site' }));
  }
  return card;
}

// appearance changes re-apply live: the chrome listens on the bus
function applyUiFromChrome() { bus.emit('chrome-updated'); }
