**Fixes the updater skipping beta.10 and beta.11, and makes Tailscale exits manageable.**

### Updater
GitHub lists releases with their tags sorted as text, so `v1.5.0-beta.11` and `beta.10` landed *below* `beta.9` - and the beta updater simply took the first release in the list. Every install stayed on beta.9 even though beta.10 and beta.11 were published. The updater now picks the **highest version** across the last 50 releases. (This release is numbered 1.5.1 so that installs with the old updater find it too.) Includes everything from beta.10 (tracking-tag removal, HTTPS-only on pool exits, third-party cookie blocking) and beta.11 (Tailscale sign-in fixes).

### Tailscale exits
- The panel now lists **every device in your tailnet** with online/offline state, not only the ones offered as exit nodes - a phone that is connected but not set up as an exit node shows up with the exact steps: on the device *Run as exit node*, then in the admin console *Edit route settings -> Use as exit node*. It appears in the list within seconds.
- **Stop using <exit>** returns Tailscale-routed workspaces to Direct.
- A signed-in device that stopped (e.g. after an app update) reconnects by itself.
