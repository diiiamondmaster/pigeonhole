**Tailscale sign-in fixed for real.**

The log line `client disconnected ... disconnecting` was the cause. On Windows, Tailscale throws away a pending sign-in - and takes the device offline (`NoState`) - the moment the program that started the sign-in closes, unless the device runs in *unattended* mode. Pigeonhole's private device didn't, so by the time you approved the link in your browser, the link was already dead and nothing happened.

- Pigeonhole's Tailscale device now runs **unattended**: the sign-in link stays valid while you approve it, and the device stays connected without a window or client attached. Checked in the VM: with the sign-in client force-closed, the device keeps waiting on the same link (before: link gone).
- The pending link is read back from Tailscale itself, so it survives an app restart too.
- A device signed in by an older build is switched to unattended automatically.

If you tried with beta.11 or 1.5.1-beta.1: click *Start over with a new link* once (the old link is dead), approve it, and the panel moves on by itself.
