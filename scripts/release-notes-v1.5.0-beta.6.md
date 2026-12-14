**The free pool, overhauled: bigger, longer-lived, and you choose.**

### Scale - exits stop running out
- **No more early retirement.** The pool used to forget a working exit after 15 minutes without a fresh probe and after every refresh. Now an exit that misses a check only *cools* (greyed out, re-tested in parallel every sweep) and comes back when it answers; it is forgotten only after 4 failed checks in a row and hours of silence. Swapping away from a slow exit no longer retires it either.
- **Always topping up.** Instead of one batch every 12 minutes, the pool screens the next slice of the source lists every 3 minutes until it holds 150 fresh exits. Measured on Windows 11: **120 verified exits after ~7 minutes** (beta.4: 61-72, beta.3: 22).
- **Exit type.** Every exit is labelled **Home** (residential ISP), **Mobile** (carrier) or **Datacenter**; home and mobile exits rank higher, and so do exits that have stayed up for hours.

### Per-site results - not one trust score
- Each exit keeps a ✓/✗ table per site: **AWS sign-up**, **AWS sign-in** (refused separately and more often than sign-up), **Google**, and up to 4 sites of your own (type one into the exit browser). Results expire and get re-tested.

### Picking and filtering (Workspace settings -> Network -> Auto)
- **Browse exits** - a ranked table: country, type, speed, uptime, a ✓/✗ column per tested site, which workspace uses it, and a **Use** button.
- **Filters, saved per workspace** - works for a site, home / mobile only, max latency, only-these / never-these countries. Automatic picks and swaps follow the filter too.
- **Find an exit for this site** - tests exits against the page open in the workspace *in the background* and switches only when one is accepted; the winner is remembered for that site. No more rerolling and burning exits.
- **Lock this exit** - no automatic swaps at all while locked (sign-ups, logins). A hostile exit is still replaced.
