// Human-path autofill (1.5 line). Autofill used to write field values with a
// JS setter and synthetic input/keyup events. Every such event carries
// isTrusted=false, and the field receives text with no keydown/keypress, no
// pointer, no focus history - exactly the pattern sign-up risk engines
// (AWS, Google, Microsoft, Cloudflare...) score as a bot. A form "typed" that
// way failed AWS sign-up with "We couldn't verify your sign up session".
//
// Now the fill scripts (isolated world) only QUEUE {element, value} pairs;
// this module drains the queue through Chromium's real input pipeline:
// a trusted mouse move + click on the field, then one keyDown/char/keyUp per
// character with human-ish timing. Pages see what a person at a keyboard
// produces. Checkbox ticks go through the same real click.
const { webContents } = require('electron');
const { PH_WORLD } = require('./trust');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const jitter = (a, b) => a + Math.random() * (b - a);
const draining = new WeakSet();

// shared helper defined in the isolated world on first use
const PREP = `(() => {
  const q = window.__phTypeQ || [];
  while (q.length && (!q[0].el || !q[0].el.isConnected)) { const d = q.shift(); try { window.__phTypePending && window.__phTypePending.delete(d.el); } catch {} }
  const it = q[0]; if (!it) return null;
  const el = it.el;
  try { el.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch {}
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return { hidden: true };
  // a point inside the field, slightly left of centre (where people click)
  let x = r.left + Math.min(r.width * (0.25 + Math.random() * 0.4), r.width - 4);
  let y = r.top + r.height * (0.35 + Math.random() * 0.3);
  let w = el.ownerDocument.defaultView;
  try { while (w && w !== window && w.frameElement) { const fr = w.frameElement.getBoundingClientRect(); x += fr.left; y += fr.top; w = w.parent; } } catch {}
  return { x, y, click: !!it.click, v: it.click ? '' : String(it.v), had: (el.value || '').length, checked: !!el.checked };
})()`;

const FOCUSED = `(() => { const it = (window.__phTypeQ || [])[0]; if (!it) return false;
  let a = document.activeElement; try { while (a && a.contentDocument && a.contentDocument.activeElement) a = a.contentDocument.activeElement; } catch {}
  if (a === it.el) return true; try { it.el.focus(); } catch {} return document.activeElement === it.el || it.el.ownerDocument.activeElement === it.el; })()`;

const DONE = `(() => { const q = window.__phTypeQ || []; const it = q.shift(); if (!it) return null;
  try { window.__phTypePending && window.__phTypePending.delete(it.el); } catch {}
  const el = it.el;
  if (it.click) return { ok: true };
  if (el.value === String(it.v)) return { ok: true };
  // masked / reformatting inputs (phone, dates) may legitimately differ;
  // only fall back to the setter when the field ended up empty
  if (!el.value) {
    try { const proto = (el instanceof HTMLTextAreaElement) ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, String(it.v));
      el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); } catch {}
    return { ok: false, fallback: true };
  }
  return { ok: true, reformatted: true };
})()`;

const run = (wc, code) => wc.executeJavaScriptInIsolatedWorld(PH_WORLD, [{ code }], false);

async function click(wc, x, y) {
  const z = wc.getZoomFactor ? wc.getZoomFactor() : 1;
  const X = Math.round(x * z), Y = Math.round(y * z);
  // approach from a little away, like a pointer does
  wc.sendInputEvent({ type: 'mouseMove', x: X - Math.round(jitter(20, 60)), y: Y - Math.round(jitter(5, 25)) });
  await sleep(jitter(40, 90));
  wc.sendInputEvent({ type: 'mouseMove', x: X, y: Y });
  await sleep(jitter(60, 140));
  wc.sendInputEvent({ type: 'mouseDown', x: X, y: Y, button: 'left', clickCount: 1 });
  await sleep(jitter(50, 110));
  wc.sendInputEvent({ type: 'mouseUp', x: X, y: Y, button: 'left', clickCount: 1 });
}

function key(wc, keyCode, modifiers) {
  wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
}

async function typeText(wc, text) {
  for (const ch of text) {
    const upper = /[A-Z]/.test(ch);
    const mods = upper ? ['shift'] : [];
    const ascii = ch.charCodeAt(0) < 128 && ch.length === 1;
    if (ascii) wc.sendInputEvent({ type: 'keyDown', keyCode: ch, modifiers: mods });
    wc.sendInputEvent({ type: 'char', keyCode: ch, modifiers: mods });
    if (ascii) wc.sendInputEvent({ type: 'keyUp', keyCode: ch, modifiers: mods });
    // human cadence: ~60-160 ms per key, a longer beat now and then
    await sleep(jitter(55, 150) + (Math.random() < 0.08 ? jitter(150, 380) : 0));
  }
}

// Drain the isolated-world queue of one guest with real input. Safe to call
// repeatedly; a second caller while one drain runs returns immediately.
async function drain(wc) {
  if (!wc || wc.isDestroyed() || draining.has(wc)) return { typed: 0 };
  draining.add(wc);
  let typed = 0, fallbacks = 0;
  try {
    try { wc.focus(); } catch { }
    for (let guard = 0; guard < 40; guard++) {
      const p = await run(wc, PREP);
      if (!p) break;
      if (p.hidden) { await run(wc, DONE); continue; }
      await sleep(jitter(80, 200));      // the scrollIntoView settles
      const again = await run(wc, PREP);  // fresh coordinates after scrolling
      if (!again || again.hidden) { await run(wc, DONE); continue; }
      if (again.click) {
        if (!again.checked) await click(wc, again.x, again.y);
      } else {
        await click(wc, again.x, again.y);
        await sleep(jitter(120, 260));
        await run(wc, FOCUSED);
        if (again.had) { key(wc, 'a', ['control']); await sleep(jitter(40, 90)); key(wc, 'Backspace'); await sleep(jitter(60, 140)); }
        await typeText(wc, again.v);
      }
      const d = await run(wc, DONE);
      if (d && d.fallback) fallbacks++;
      typed++;
      await sleep(jitter(250, 600));     // moving on to the next field
    }
  } catch { /* page navigated mid-fill: whatever was typed stays */ }
  finally { draining.delete(wc); }
  return { typed, fallbacks };
}

function drainById(wcId) {
  const wc = webContents.fromId(wcId);
  return drain(wc);
}

module.exports = { drain, drainById };
