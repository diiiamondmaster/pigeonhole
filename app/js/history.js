// History manager (1.3.0): per-workspace browsing history with live search,
// range clears and per-entry delete. The store keeps up to 400 entries per
// workspace; the full list is fetched once per open/refresh and filtered
// client-side so typing stays instant.
import { el } from './util.js';
import { icon } from './icons.js';
import * as S from './state.js';
import { PH } from './state.js';
import * as Tabs from './tabs.js';
import { openModal, confirmModal } from './modals.js';
import { toast } from './toasts.js';

const RANGES = [
  ['hour', 'Last hour'],
  ['day', 'Last 24 hours'],
  ['week', 'Last 7 days'],
  ['all', 'Everything']
];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function timeLabel(ts) {
  const d = new Date(ts);
  const now = new Date();
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(d, now)) return hm;
  if (sameDay(d, new Date(now.getTime() - 86400e3))) return `Yesterday ${hm}`;
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${hm}`;
}

const plural = (n) => `${n} entr${n === 1 ? 'y' : 'ies'}`;

export function historyModal(wsId) {
  const ws = S.ws(wsId);
  if (!ws) return;

  const search = el('input', {
    class: 'input hist-search', type: 'text', spellcheck: 'false',
    placeholder: `Search pages visited in ${ws.name}`,
    'aria-label': 'Search history'
  });
  const count = el('span', { class: 'hist-count' });
  const list = el('div', { class: 'hist-list' });
  let entries = [];

  const shown = () => {
    const q = search.value.trim().toLowerCase();
    return q ? entries.filter(e => `${e.title || ''} ${e.url}`.toLowerCase().includes(q)) : entries;
  };

  function render() {
    const rows = shown();
    const filtering = search.value.trim().length > 0;
    count.textContent = entries.length ? `${rows.length} of ${entries.length}` : '';
    delShown.style.display = filtering && rows.length ? '' : 'none';
    if (filtering) delShown.textContent = `Delete shown (${rows.length})`;
    list.replaceChildren();
    if (!entries.length) {
      list.append(el('div', { class: 'hist-empty' },
        el('div', { class: 'hint', text: `Nothing here yet - pages you visit in ${ws.name} show up here.` })));
      return;
    }
    if (!rows.length) {
      list.append(el('div', { class: 'hist-empty' },
        el('div', { class: 'hint', text: `No entries match \u201c${search.value.trim()}\u201d.` })));
      return;
    }
    for (const e of rows) {
      const row = el('div', { class: 'hist-row', title: e.url, role: 'button' },
        el('div', { class: 'hist-main' },
          el('div', { class: 'hist-title', text: e.title || e.url }),
          el('div', { class: 'hist-url', text: e.url })),
        el('div', { class: 'hist-time', text: timeLabel(e.at) }),
        el('button', {
          class: 'hist-del', title: 'Remove this entry', 'aria-label': 'Remove this entry',
          html: icon('close', 13),
          onclick: (ev) => { ev.stopPropagation(); removeEntry(e); }
        }));
      row.addEventListener('click', () => { modal.close(); Tabs.openInWorkspace(wsId, e.url); });
      list.append(row);
    }
  }

  async function refresh() {
    entries = await PH().history.get(wsId).catch(() => []);
    render();
    // keep the address-bar suggestions (fed from the state snapshot) honest
    S.refresh().catch(() => { });
  }

  async function removeEntry(e) {
    try { await PH().history.remove(wsId, { url: e.url, at: e.at }); } catch { }
    await refresh();
  }

  async function removeShown() {
    const rows = shown();
    if (!rows.length) return;
    const q = search.value.trim();
    const ok = await confirmModal({
      title: 'Delete the shown entries?',
      body: `${plural(rows.length)} matching \u201c${q}\u201d will be removed from ${ws.name}\u2019s history. This cannot be undone.`,
      actionLabel: 'Delete', danger: true
    });
    if (!ok) return;
    for (const e of rows) { try { await PH().history.remove(wsId, { url: e.url, at: e.at }); } catch { } }
    await refresh();
    toast({ title: 'History updated', sub: `${plural(rows.length)} removed.`, type: 'ok', ic: 'check', timeout: 2600 });
  }

  const delShown = el('button', {
    class: 'btn btn-sm btn-danger hist-delshown', style: { display: 'none' },
    onclick: removeShown
  });

  const rangeButtons = RANGES.map(([range, label]) => el('button', {
    class: 'btn btn-sm hist-range', text: label,
    onclick: async () => {
      const ok = await confirmModal({
        title: `Clear ${label.toLowerCase()}?`,
        body: range === 'all'
          ? `Every history entry for ${ws.name} will be removed. This cannot be undone.`
          : `Entries from ${label.toLowerCase()} in ${ws.name}\u2019s history will be removed. This cannot be undone.`,
        actionLabel: 'Clear', danger: true
      });
      if (!ok) return;
      let res = { removed: 0 };
      try { res = await PH().history.clear(wsId, range); } catch { }
      await refresh();
      toast({ title: 'History cleared', sub: `${plural(res.removed || 0)} removed.`, type: 'info', ic: 'info', timeout: 2600 });
    }
  }));

  const body = el('div', { class: 'hist-wrap' },
    el('div', { class: 'hist-tools' }, search, count),
    el('div', { class: 'hist-ranges-row' },
      el('div', { class: 'hist-ranges' }, el('span', { class: 'hint', text: 'Clear:' }), ...rangeButtons),
      delShown),
    list);

  search.addEventListener('input', render);

  const modal = openModal({
    title: `History \u2014 ${ws.name}`,
    body,
    footer: [{ label: 'Close' }]
  });
  refresh();
  setTimeout(() => search.focus(), 40);
  return modal;
}
