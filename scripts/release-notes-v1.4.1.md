Pigeonhole 1.4.1 - a quieter tab strip and honest memory use.

WHAT THIS IS

A lightweight multi-identity workspace browser: isolated Chromium
workspaces, per-workspace proxy routing, a shared credential vault, and
built-in extensions. This release is the 1.4.1 line promoted to stable:
five beta cuts of tab-strip and resource-integrity work, each soak-
verified on the beta channel before this promotion.

WHAT CHANGED

1. The lazy wake (beta.1). Hidden workspaces sleep after five idle
minutes so long sessions stay light. Waking one used to rebuild every
guest renderer at once - the exact memory spike that sleeping exists to
prevent. Now only the tab you return to re-attaches; the rest attach
when you first click them.

2. The drag engine (beta.2). Dropping a tab at the end of an overflowed
strip works, pinned tabs reorder only among themselves, middle-click no
longer closes a pin, and releasing the drag outside the strip ends it
cleanly instead of leaving a half-dragged tab behind.

3. Pins keep their spot (beta.3). A closed pinned tab reopens pinned,
in its old position. Menu moves clamp at the pinned-block boundary
instead of mixing pins into the unpinned tabs.

4. The overflowed strip stays put (beta.4). The strip rebuilds on every
render - favicons, titles, loading spinners - and every rebuild used to
reset its scroll to the far left. The scroll position now survives
every render, switching (or reopening) a tab scrolls it into view, and
the mouse wheel scrolls the strip horizontally (the scrollbar is hidden
by design, so the wheel is the affordance).

5. Opening a tab never breaks the lazy wake (beta.5). The first Ctrl+T
in a freshly restored workspace used to spawn EVERY suspended tab's
guest renderer at once - a memory spike right after the machine had
just been un-burdened. The new tab gets its renderer and keeps loading
(a background open too - browser parity); the suspended siblings stay
asleep until you first open them.

VERIFIED

The gate runs sixteen end-to-end suites - 410 checks - against the real
app; the tab-strip regression suite grew to 51 checks across this line
(model-only restore records, one-guest wake baselines, active and
background create paths, sibling suspension, reopen and move clamping,
strip scroll and wheel behavior). Each beta cut shipped only after the
full gate was green on the exact shipped tree, and the final beta rode
the beta channel through a soak period before this promotion.

HOW TO UPDATE

Nothing to do: Pigeonhole updates itself from GitHub Releases
(Settings -> About -> Check for updates, or it notices on its own at
startup), and the update never touches workspaces, vault or settings.
Riding the beta line? You are already on this code - the stable
promotion offers the same build by version, no downgrade. New machine
instead? Download Pigeonhole-1.4.1-win-x64.zip from the Releases page,
extract anywhere, double-click Pigeonhole.exe.
