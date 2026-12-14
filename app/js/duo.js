// Dual identity badge (1.5) - "a trusted face, a private backbone".
// Two stacked provider cards: the mailbox autofill uses right now sits in
// front, the linked one peeks out behind it. Click to swap which one is
// active - the chip, the offer bar and every fill follow immediately.
import { el } from './util.js';
import { PROVIDERS } from './providers.js';
import * as S from './state.js';
import { bus, PH } from './state.js';

// provider marks: a letter + a hue, so the two cards read at a glance
const MARKS = {
  atomic: { l: 'A', h: 158 }, proton: { l: 'P', h: 262 }, mailfence: { l: 'M', h: 212 },
  tuta: { l: 'T', h: 356 }, other: { l: '@', h: 32 }
};

export function providerKey(rec) {
  if (!rec) return 'other';
  const name = String(rec.provider || '').toLowerCase();
  const dom = String(rec.email || '').split('@')[1] || '';
  const p = PROVIDERS.find(x => name && (x.name.toLowerCase() === name || x.id === name))
    || PROVIDERS.find(x => (x.domains || []).some(d => dom === d || dom.endsWith('.' + d)));
  return p ? p.id : 'other';
}
export const providerShort = (rec) => {
  const k = providerKey(rec);
  if (k !== 'other') return k;
  return (String(rec && rec.email || '').split('@')[1] || 'mail').split('.')[0].replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mail';
};

const card = (rec, cls) => {
  const m = MARKS[providerKey(rec)] || MARKS.other;
  return el('span', { class: 'duo-card ' + cls, style: { '--ph': m.h }, text: m.l });
};

// size: '' (top bar) | 'lg' (vault). Returns null when there is no identity.
export function duoBadge(w, { size = '', solo = false } = {}) {
  const idn = w && w.identity;
  if (!idn) return null;
  const front = idn.active === 'linked' ? idn.linked : idn.primary || idn;
  const back = idn.active === 'linked' ? idn.primary : idn.linked;
  if (!back && !solo) return null;
  const node = el('span', {
    class: `id-duo ${size} ${back ? '' : 'solo'}`,
    title: back ? `Using ${front.email}\nLinked: ${back.email}\nClick to switch - autofill follows` : front.email
  }, back ? card(back, 'back') : null, card(front, 'front'));
  if (back) {
    node.addEventListener('click', async (e) => {
      e.stopPropagation();
      node.classList.add('flip');
      try { await PH().vault.setActive(w.id, idn.active === 'linked' ? 'primary' : 'linked'); } catch { }
      await S.refresh();
      setTimeout(() => bus.emit('chrome-updated'), 220);   // let the flip play
    });
  }
  return node;
}
