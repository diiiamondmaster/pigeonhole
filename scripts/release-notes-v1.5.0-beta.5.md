**Autofill is fast again, and stops breaking logins.**

beta.2 typed every fill key by key, on every site, and clicked into each field with a real mouse event. That was slow, and when a page shifted between measuring a field and clicking it, the click landed on whatever was there instead - on Atomic Mail's login that was the recovery link.

- **Instant fill everywhere by default** - the way it worked before beta.2.
- **Real keystrokes only on strict sign-in / sign-up pages** (AWS, Google accounts, Microsoft, Apple ID, Proton account, Amazon), where risk engines check how text arrived. About 3x faster than beta.2 (~20-45 ms per key).
- **No more mouse clicks during a fill.** Fields are focused directly; only keystrokes go through real input, so nothing can be clicked by accident.
- **Keystrokes never land in the wrong field.** Focus is re-checked every few keys; if the page moves focus away and it can't be taken back, the value is set directly instead.
- Consent boxes on strict pages are ticked with a real Space key on the box.

Checked on Windows 11: Atomic Mail login fills instantly and stays on the sign-in page; the AWS sign-up email field receives only trusted key events (31 keys in ~1.5 s).
