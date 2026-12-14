**Sites trust Pigeonhole like they trust Chrome.** Sign-up and sign-in risk checks (AWS, Google, Microsoft, banks, Cloudflare) were rejecting the browser before they ever looked at the person - on a direct connection too.

- **New engine: Electron 45.7 / Chrome 156** (was Chrome 140, unpatched since March).
- **Pages see a plain Google Chrome.** The user agent no longer names Electron or Pigeonhole; client hints (`navigator.userAgentData`, `Sec-CH-UA`) list Google Chrome in Chrome's own order - in pages, iframes and workers; `window.chrome` looks like Chrome's.
- **No more fingerprints of our own.** Zoom, middle-click, Ad Shield, Video Speed, the consent helper, autofill detection and the CJK probe run in an isolated world - pages can no longer see `window.__ph*` markers.
- **Honest permissions.** A fresh workspace used to report notifications as already *granted*; prompted permissions now read as denied until you allow them.

Measured on Windows 11: bot.sannysoft.com 30/31 (was failing on UA, brands and permissions); the Amazon Quick sign-up loads cleanly on a Direct route. Free pool exits can still be refused outright by strict sites (403) - that is the exit IP's reputation, not the browser; use Direct for those sign-ups.

Back up `%APPDATA%\Pigeonhole` before trying a beta - the engine upgrade migrates the profile.
