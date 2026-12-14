**Tailscale exits: the sign-in actually completes now.**

Two bugs in beta.8-10 broke the Tailscale sign-in:
- **The panel wiped itself every 4 seconds.** The sign-in link, QR code and "waiting" message were repainted away right after the browser opened, so it looked as if nothing had happened.
- **Every click started a brand-new sign-in** (with a reset), which invalidated the link you were approving in the browser at that moment. Clicking again after signing in also waited silently instead of opening anything.

Now:
- The panel shows **"Waiting for you to approve the sign-in..."** with the QR code and link, and moves on by itself once Tailscale confirms - no second click needed.
- Clicking again **reuses the pending link**; *Start over with a new link* is a separate, explicit button.
- Every Tailscale state is handled: **waiting for admin approval** (tailnets that approve new devices - with a button to the admin console), **signed in but disconnected** (*Connect*), connecting, and errors - with a **Details** section showing Tailscale's own health messages and last error.
- Signed in but no exit nodes listed? The panel explains how to enable "Run as exit node" and approve it in the admin console.
