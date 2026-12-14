// Trusted-keystroke autofill (1.5). Only used on STRICT sign-in / sign-up
// hosts (AWS, Google, Microsoft, Apple, Proton - see autofill.js): there,
// risk engines reject a form whose text arrived with synthetic, untrusted
// events. Everywhere else autofill fills instantly, as it always did.
//
// beta.5 rework after real-world use:
//  * NO mouse clicks. beta.2 clicked into each field with a real mouse
//    event; when the page shifted between measuring and clicking, the click
//    landed on whatever was there instead (Atomic Mail: the "Forgot
//    password?" link -> straight to recovery). Fields are focused from the
//    isolated world, only the KEYSTROKES go through Chromium's real input.
//  * Fast: ~20-45 ms per key (was 55-150 ms + pauses).
//  * Focus is re-checked every few keys; if the page moved focus away, the
//    field is re-focused, and if that fails the value is set directly - a
//    keystroke never lands in the wrong field.
//  * Consent boxes are ticked with a real Space key on the focused box.
const { webContents } = require('electron');
const { PH_WORLD } = require('./trust');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const jitter = (a, b) => a + Math.random() * (b - a);
const draining = new WeakSet();

const FOCUS = `(() => {
  const q = window.__phTypeQ || [];
  while (q.length && (!q[0].el || !q[0].el.isConnected)) { const d = q.shift(); try { window.__phTypePending.delete(d.el); } catch {} }
  const it = q[0]; if (!it) return null;
  const el = it.el;
  try { el.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch {}
  try { el.focus({ preventScroll: true }); } catch {}
  return { ok: el.ownerDocument.activeElement === el, click: !!it.click, v: it.click ? '' : String(it.v),
           had: (el.value || '').length, checked: !!el.checked };
})()`;

const STILL = `(() => { const it = (window.__phTypeQ || [])[0]; return !!it && it.el.ownerDocument.activeElement === it.el; })()`;

// force=true: typing was interrupted - make the field hold exactly the value
const done = (force) => `(() => { const it = (window.__phTypeQ || []).shift(); if (!it) return null;
  try { window.__phTypePending.delete(it.el); } catch {}
  const el = it.el;
  if (it.click) { if (!el.checked) { try { el.click(); } catch {} return { ok: false, fallback: true }; } return { ok: true }; }
  const want = String(it.v);
  if (el.value === want) return { ok: true };
  if (${force ? 'true' : 'false'} || !el.value) {
    try { const proto = (el instanceof HTMLTextAreaElement) ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, want);
      el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); } catch {}
    return { ok: false, fallback: true };
  }
  return { ok: true, reformatted: true };   // masked inputs (phones, dates) may reformat
})()`;

const run = (wc, code) => wc.executeJavaScriptInIsolatedWorld(PH_WORLD, [{ code }], false);

function key(wc, keyCode, modifiers = []) {
  wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
}

function typeChar(wc, ch) {
  const mods = /[A-Z]/.test(ch) ? ['shift'] : [];
  const ascii = ch.length === 1 && ch.charCodeAt(0) < 128;
  if (ascii) wc.sendInputEvent({ type: 'keyDown', keyCode: ch, modifiers: mods });
  wc.sendInputEvent({ type: 'char', keyCode: ch, modifiers: mods });
  if (ascii) wc.sendInputEvent({ type: 'keyUp', keyCode: ch, modifiers: mods });
}

// returns true when the whole text was typed with focus held throughout
async function typeText(wc, text) {
  const chars = [...text];
  for (let i = 0; i < chars.length; i++) {
    if (i % 4 === 0 && i > 0 && !(await run(wc, STILL))) {
      const f = await run(wc, FOCUS);            // page stole focus: take it back once
      if (!f || !f.ok || !(await run(wc, STILL))) return false;
    }
    typeChar(wc, chars[i]);
    await sleep(jitter(20, 45) + (Math.random() < 0.03 ? jitter(60, 160) : 0));
  }
  return true;
}

async function drain(wc) {
  if (!wc || wc.isDestroyed() || draining.has(wc)) return { typed: 0 };
  draining.add(wc);
  let typed = 0, fallbacks = 0;
  try {
    try { wc.focus(); } catch { }
    for (let guard = 0; guard < 40; guard++) {
      const f = await run(wc, FOCUS);
      if (!f) break;
      let complete = false;
      if (f.ok) {
        await sleep(jitter(40, 90));
        if (f.click) {
          if (!f.checked) { key(wc, 'Space'); await sleep(60); }
          complete = true;
        } else {
          if (f.had) { key(wc, 'a', ['control']); await sleep(30); key(wc, 'Backspace'); await sleep(40); }
          complete = await typeText(wc, f.v);
        }
      }
      const d = await run(wc, done(!complete));
      if (d && d.fallback) fallbacks++;
      typed++;
      await sleep(jitter(80, 180));
    }
  } catch { /* page navigated mid-fill: whatever was typed stays */ }
  finally { draining.delete(wc); }
  return { typed, fallbacks };
}

function drainById(wcId) { return drain(webContents.fromId(wcId)); }

module.exports = { drain, drainById };
