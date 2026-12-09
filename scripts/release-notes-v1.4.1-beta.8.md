# Pigeonhole 1.4.1-beta.8

The keyboard now means the same thing everywhere: the guest key table
answers every shortcut the README promises, and the chrome table stops
contradicting it.

## Ctrl+Tab: one key, one meaning

beta.7 moved the chrome's Ctrl+Tab to workspace cycling (MRU order), but
the guest table - the one that answers while focus is inside a web page -
kept the old semantics. Pressing Ctrl+Tab in the toolbar cycled
workspaces; pressing it inside a page cycled tabs. Both tables now cycle
workspaces; in-workspace tab cycling stays on Ctrl+PageUp/PageDown, the
same on both sides.

## Page tools and tiles reach inside pages

The README promises "every shortcut above also works while focus is
inside a web page", with one documented exception (Ctrl+B, which pages
keep for bold). Five advertised keys were chrome-only anyway:

- Ctrl+Alt+R (reader view) and Ctrl+Alt+P (picture-in-picture) - the
  README's page tools row never worked from a page,
- Ctrl+1..9 (jump to a workspace tile) - only Alt+N answered in pages,
- Ctrl+Shift+E (extensions panel) - chrome-only, now answered on both
  sides (still unadvertised).

Ctrl+B stays deliberately unbound inside pages: pages keep it for
text-editor bold. That exception is documented and now also pinned by a
test.

## Zoom keys answer chrome-wide; Ctrl+0 stops inventing a workspace

The chrome table sent Ctrl+0 to "workspace 10" through a [0-9] digit
rule - a tile that does not exist, contradicting the README's zoom row.
Ctrl+0 now resets zoom, Ctrl+= / Ctrl+- work while the chrome has focus
(previously the zoom keys only answered inside pages), and Alt+0 keeps
jumping to workspace 10.

## Tests

A U9 shortcut-parity block joins the uifix suite: mapShortcut is
extracted from the main-process source and driven with real input
objects, so the checks exercise the actual dispatch logic. 12 checks pin
the parity contract, including the Ctrl+B exception and the Ctrl+0 fix.
uifix suite: 23 -> 35 checks; the full gate - sixteen suites, 419 checks
- is green before and after.
