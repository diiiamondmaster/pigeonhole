**Autofill types like a person.** This is the fix for "Something doesn't compute - We couldn't verify your sign up session" on the AWS / Amazon Quick sign-up (and the same family of failures on other strict sign-ups).

Autofill used to write field values with a script and fire fake `input`/`keyup` events. Every one of those events is flagged `isTrusted: false`, and the field receives text without a single real key press or click - which risk engines score as a bot, so the sign-up session was rejected right after the email + name step.

- **Real input, every fill.** Identity fill, the offer bar and the email wizard now click the field and type each character through Chromium's real input pipeline, with human timing. Pages see trusted pointer, focus, keydown, keypress, input and keyup events - the same as you typing.
- **Consent boxes** are ticked with a real click too.
- **Single "Name" fields** (AWS style: label *Name*, an example name as placeholder) are now recognised and filled from the identity.
- A fill now takes a few seconds instead of an instant - that is the typing.

Measured on Windows 11, Direct route, AWS Quick sign-up with Fill identity for email and name: every event the page saw was trusted (34/34 keys for the email, 10/10 for the name) and the flow reached *Verify your email*.
