// The CJK font kit, chrome side (v1.4.0).
// The chrome window needs the bundled Noto Sans SC / Noto Sans KR faces so
// tab titles, workspace names, history rows and every other bit of chrome
// text renders CJK even on systems with no CJK fonts. The packaged chrome is
// a file:// document and file:// origins cannot fetch phfont:// URLs, so
// the bytes come over IPC once at boot and are registered as in-memory
// FontFaces: no fetch, so no CSP, no CORS, works identically in dev (http)
// and packaged (asar) builds. The stacks themselves append the kit families
// last (see chrome.css --font), so systems that already render CJK keep
// their own fonts - the kit only answers codepoints nothing else can.
import { PH } from './state.js';

export async function initFonts() {
  try {
    const kit = await PH().fonts.kit();
    for (const f of kit || []) {
      const face = new FontFace(f.family, f.bytes, {
        weight: f.weight,
        unicodeRange: f.unicodeRange
      });
      await face.load();
      document.fonts.add(face);
    }
  } catch (e) {
    console.warn('[fonts] CJK font kit not installed:', e && e.message);
  }
}
