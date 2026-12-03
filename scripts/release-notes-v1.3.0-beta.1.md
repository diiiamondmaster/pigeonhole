# Pigeonhole v1.3.0-beta.1

**Per-workspace user-agent override - the second 1.3.0 item.**

Every workspace can now send its own browser identity. Workspace settings
gains a **User agent** section: paste a different identity string and every
page in that workspace sends it instead of Pigeonhole's Chromium signature -
handy when a provider distrusts unusual browsers. Clear it, or hit
**Reset to default**, to return to the stock identity.

- Applies live: the open tab reloads and the new identity is sent from the
  very next navigation
- Cookies, storage and every other isolation layer stay untouched
- Values are capped at 500 characters, control characters stripped,
  non-strings are rejected loudly
- Workspaces without an override keep the default identity, unchanged

Also in the beta line so far (v1.2.0-beta.10): the `Ctrl+P` workspace quick
switcher for more than nine workspaces, with a sidebar paging hint and
guest-page palette support.

Quality bar: ten E2E suites green - 232 checks (the new 21-check
user-agent suite included).

**Windows x64:** download `Pigeonhole-1.3.0-beta.1-win-x64.zip`, extract,
run `Pigeonhole.exe`. No installer, no git needed.
