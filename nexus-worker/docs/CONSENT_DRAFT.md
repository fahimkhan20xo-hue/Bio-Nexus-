# AI consent text

The live text and its version are in `src/consent.js` and are served by `GET /v1/consent`; the app shows exactly that text (it is not copied into the app).
The wording follows Cloudflare's Workers AI data-usage page (Aug 2026) and describes our own cache honestly. Changing it: edit `src/consent.js`, bump `CONSENT_VERSION` in `wrangler.toml` (set it as a var), and everyone is asked again.

Not yet reviewed by a lawyer or against Bangladesh's rules for a student app. Check before a public launch.
