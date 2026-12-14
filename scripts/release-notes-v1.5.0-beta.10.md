**Privacy, round two: tracking tags, plain HTTP on free exits, third-party cookies.**

- **Tracking tags removed from links** (on by default). `utm_*`, `fbclid`, `gclid`, `msclkid`, `ttclid`, `igshid`, `srsltid`, Mailchimp/HubSpot/Marketo/Olytics ids and ~30 more are dropped from page addresses before the request is sent - the page loads the same. Checked: `?utm_source=..&fbclid=..&keep=1` arrives at the site as `?keep=1`.
- **HTTPS only on free-pool exits** (on by default). In a workspace on the free community pool, `http://` is upgraded to `https://` - a volunteer exit operator could read and rewrite unencrypted pages. Direct, Tailscale and custom routes are unchanged; local addresses are never touched. A site with no HTTPS won't load on a pool exit: **Workspace settings -> Device profile -> Allow plain HTTP for <site>**, or use Direct.
- **Block third-party cookies** (per workspace, off by default). Embedded trackers and ad frames get no cookie jar to follow you with inside that workspace. Checked: a cookie set by a third-party frame never reached the jar. Some "Sign in with..." pop-ins need third-party cookies - that's why it's opt-in.
- **Settings -> Data & privacy -> Privacy protections** - global switches for device profiles, tracking-tag removal and HTTPS-only.
- The exit-timezone lookup now goes over HTTPS.
- "What Pigeonhole stores" now lists every service the app itself talks to (GitHub, the proxy lists and their test targets, ip-api.com for proxy locations, Tailscale).

Network audit, measured on Windows 11: the page saw the proxy's IP; DNS resolution through SOCKS5/HTTP exits happens on the proxy side by design (Chromium sends host names to the proxy), and WebRTC is held to the proxy route (since 1.2). The DNS-leak test site could not tell the routes apart on this test network (both resolved via Google Public DNS), so that part is by design rather than by measurement.
