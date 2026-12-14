**Dual identities and Mobile mode.**

### Dual identities - a trusted face, a private backbone
Some sites refuse a provider outright (AWS refuses Atomic Mail). A workspace identity can now carry a **second, linked mailbox**:

- **Vault -> Add a linked email** opens the email wizard in *linked* mode, Proton Mail preselected. The address is named after the primary one with a provider tag, so it is far less likely to be taken: `fox001@atomicmail.io` -> **`fox-atomic001@proton.me`** (each provider's own separator - providers without "-" get `fox.atomic001`). Edit it freely before signing up.
- **The dual badge** - two stacked provider cards in the top bar: the mailbox in use sits in front, the linked one peeks out behind. **Click it to switch.** The vault shows both mailboxes side by side with *In use* / *Use this*, copy/show password and *Unlink*.
- **Everything follows the active mailbox** - autofill, the "Sign in as ..." offer, the offer bar, the top bar and the status bar.
- Linked mailboxes ride along in LAN sync and the vault export.

### Mobile mode (Workspace settings -> Device)
The opposite of Chrome's "Desktop site" switch: the workspace presents itself as **Android Chrome on a phone** - mobile user agent, mobile client hints (`Sec-CH-UA-Mobile: ?1`, platform Android), touch input, a 412 px phone screen at phone pixel density. Pages show in a centred phone-width frame. Per workspace; applies immediately.

### Also
- The browser identity is re-asserted on every new page, so it can never silently fall back.
