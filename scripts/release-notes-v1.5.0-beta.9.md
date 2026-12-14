**Every workspace looks like its own computer - the same computer on every visit.**

### Device profiles (fingerprint protection), on by default
Sites can recognise a computer by *how* it draws and plays things, not just by cookies. Measured before this release with two workspaces on one PC: the canvas drawing, WebGL output, audio output and graphics card were **byte-identical in every workspace** - a site could link "different" identities through different proxies at a glance.

- Each workspace now gets a small, **stable** device profile, created once and kept: tiny invisible per-workspace differences in canvas, WebGL and audio output, and a graphics-card model swapped within the same vendor (an NVIDIA stays an NVIDIA). Measured: different fingerprints per workspace, **unchanged across reloads and app restarts**.
- Deliberately *not* scrambled per visit - a fingerprint that changes all the time looks like a bot and breaks remembered-device sign-ins.
- Also applied inside iframes (including script-created ones), where trackers go to read the real values.
- **Undetected by the lie tests we ran:** CreepJS gives Pigeonhole exactly the same headless / stealth / resistance verdicts as Microsoft Edge on the same machine (0% headless, 0% stealth); bot.sannysoft.com 31/31 (beta.8: 30/31).
- Workspace settings -> **Device profile**: on/off, **Turn off for <this site>** if a site misbehaves, and **New device profile**.

### Fewer giveaways
- **Fixed: the Chrome identity script only reached the first page of each tab** (Chromium 156 needs the page domain enabled). Every page gets it now - and scripts no longer pile up on every navigation, a small long-session drag.
- Permissions read like a fresh Chrome profile (`default` / `prompt`) instead of Electron's `denied` - a classic headless-browser tell.
- `navigator.share` exists, as on Chrome for Windows.
- Ad Shield's cosmetic rules are now invisible to pages (no `<style id="ph-adshield">` element anymore).
- The CJK font kit is injected only on systems that actually lack CJK fonts - it used to add "Noto Sans SC/KR" to every page, the same marker for every Pigeonhole user.
- Errors thrown through patched functions carry no extra stack frames.
