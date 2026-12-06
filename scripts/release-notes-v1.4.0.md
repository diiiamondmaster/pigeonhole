Pigeonhole 1.4.0 - CJK-safe rendering.

WHAT THIS IS

A lightweight multi-identity workspace browser: isolated Chromium
workspaces, per-workspace proxy routing, a shared credential vault, and
built-in extensions. This release makes Chinese, Japanese and Korean
text render even when the operating system has no CJK fonts at all.

WHY THIS MATTERS

Stripped-down Windows images (LTSC and Server SKUs, clean VMs, old
English installs without the East Asian language pack) ship with no CJK
fonts. On those machines every han character, every kana and every
hangul syllable renders as an empty box - tofu - in every
Chromium-based browser, in every app UI, everywhere. Until now the only
fix was installing the OS language pack.

WHAT 1.4.0 ADDS

- The bundled font kit: Noto Sans SC (variable weight, ~30k glyphs:
  han, kana, bopomofo, CJK punctuation and radicals) plus a
  hangul-only slice of Noto Sans KR. Both SIL OFL; the license rides
  along in app/fonts/OFL.txt. ~8.7 MB total.
- Served from phfont://, a dedicated internal scheme registered with
  bypassCSP, so even pages with strict Content-Security-Policies
  (font-src 'self') load the kit. Deliberately its own scheme, NOT
  pigeonhole://, so the internal pages keep their own CSP enforcement.
- Every guest page gets the kit injected at dom-ready (the same wiring
  as the built-in extensions), re-applied per navigation and after
  idle-suspension re-attach.
- Pages that NAME a system CJK font ("Microsoft YaHei", "MS Gothic",
  "Malgun Gothic", "PingFang SC", "Hiragino Kaku Gothic", ~60 names)
  get the kit too - but only on machines a canvas tofu probe proves
  cannot render CJK. Healthy machines keep their real fonts and never
  change by a pixel.
- The chrome, new tab page, error page and reader view carry the kit
  as the LAST family of every font stack; the chrome window loads the
  font bytes as in-memory FontFaces over a one-shot IPC at boot.

THE HONEST LIMIT

A page whose font stack is generic-only (plain sans-serif, no CJK
family named anywhere) still shows tofu on a CJK-blind OS: Chromium
resolves generic families against the OS font set, and a webfont
cannot claim generic family names. CJK-facing sites overwhelmingly
name their CJK fonts, so those are covered; the generic-only tail is
closed by installing the OS language pack.

VERIFIED

The new 29-check cjkfonts suite boots the real app under a fontconfig
that hides every CJK font (a faithful stand-in for the stripped-down
OS) and proves zh/ja/ko named stacks, the kit by name, the strict-CSP
twin page, the new tab page and the chrome itself all render real
glyphs - while the healthy leg proves the system keeps its own fonts
and the aliases stay out. Regression suites green on the same tree:
inject 8/8, theme 24/24, wsswitch 30/30, history 26/26,
extensions 31/31.

HOW TO UPDATE

Nothing to do: Pigeonhole updates itself from GitHub Releases
(Settings -> About -> Check for updates, or it notices on its own at
startup), and the update never touches workspaces, vault or settings.
New machine instead? Download Pigeonhole-1.4.0-win-x64.zip from the
Releases page, extract anywhere, double-click Pigeonhole.exe.
