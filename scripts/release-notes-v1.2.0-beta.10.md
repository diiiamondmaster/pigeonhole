Pigeonhole 1.2.0-beta.10 - the "past 9, from the keyboard" release.

The 1.3.0 line opens. First roadmap item shipped, zero regressions: all nine E2E suites green (211 checks).

ADDED

- Workspace quick switcher (Ctrl+P). The same quiet palette style as the Ctrl+K tab switcher, for the workspaces themselves:
    - every workspace listed with its numbered hue chip (like the sidebar tiles) and its active tab as context
    - type to filter by name, position number, or identity email; Enter switches, Esc closes
    - honest keyboard hints: Ctrl+1..9 for the first nine, Ctrl+P beyond, "current" on the one you are in
    - workspaces past 9 finally have a keyboard path - the number keys stop at 9, the palette does not
- Sidebar paging hint. When there are more than nine workspaces, a quiet line under the tiles points at Ctrl+P; it disappears again when the count fits the keys.

FIXED

- Ctrl+K never fired inside guest pages (the guest shortcut mapper had no mapping for it) - both palettes now open from inside pages too.

ALSO ON THIS BUILD

- The stable line's docs and hygiene fixes are synced back into the beta branch (README verification pass, .gitignore for dev/ test pages).

TESTS

- New test-wsswitch suite (20 checks): open/toggle via the real Ctrl+P key path, full ordered list, honest hints, name + number filtering, empty state, arrow/Home/End navigation, Enter switching with the sidebar highlight following, Esc, reopen reset, the tab palette staying untouched, the hint appearing only past nine workspaces, and source-level tripwires for the menu accelerator + guest-page mapping.

FILES

Pigeonhole-1.2.0-beta.10-win-x64.zip - unzip anywhere and run Pigeonhole.exe. Portable; nothing installs, no admin rights needed. Existing workspaces carry over automatically.

Beta channel note: this prerelease replaces 1.2.0-beta.9 (deleted, one live beta at a time). The stable channel stays v1.2.0 - /releases/latest keeps pointing at it.
