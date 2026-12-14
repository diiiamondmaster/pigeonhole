**Route a workspace through your own Tailscale exit - without routing your PC.**

### Tailscale exits (Workspace settings -> Network -> Tailscale exit)
- Pigeonhole runs its **own private Tailscale device** ("pigeonhole-<pc name>"): proxy-only (userspace networking + a local SOCKS5 port), its own state, "shields up" so nothing can connect in. Only the workspaces you route here use it - **your PC's own connection and its Tailscale stay exactly as they are**.
- First time: **Sign in Pigeonhole's Tailscale device** opens the Tailscale sign-in page in your normal browser (a QR code is shown too). Approve it once.
- Then pick any **exit node** in your tailnet (phone on mobile data, home server, ...) - online/offline shown live. The top bar shows `Tailscale <exit name>`, and pages get the exit's timezone automatically.
- Needs the free Tailscale app installed (Pigeonhole uses its program files only). One exit at a time is shared by all Tailscale-routed workspaces. Windows only.
- Exit nodes must be enabled on the device ("Run as exit node") and approved in the Tailscale admin console.

### Sign-up pages that add the domain themselves (Proton)
- **Copy box in the email wizard** - Username, full address, password and name, one click each. Proton keeps its username box inside a protected frame that no autofill can reach: copy the username, paste it there.
- **Vault -> Username** copies just the part before the @.
- When a username box already shows the provider's domain, Identity fill now enters only the username (it used to type the full address, e.g. `fox@proton.me@proton.me`).
- A linked email reuses the primary identity's name instead of a random one.
