# The AI pipeline (Phase 3B, step 2): one request, step by step

`POST /v1/ask` (AI is OFF by default: with `AI_ENABLED=false` a request is checked and answered `503 ai_disabled`, nothing is sent anywhere, and even a cached answer is not served.)

1. **Authenticate and validate**: token, `X-Request-Id`, `X-Timestamp`, strict body schema.
2. **Consent**: `consentVersion` in the body must equal the server's `CONSENT_VERSION` (see `GET /v1/consent`), otherwise `403 consent_required`. The server stores nothing about the user: the app keeps the choice. Change the text, bump the version, everyone is asked again.
3. **One atomic step in the Durable Object**: replay check, IP rate, IP daily cap, the installation's daily limit (15 on free), then:
   - **cache hit** (plain question, no history, no species text, same model, variant, prompt version, cache version, language): returns the stored answer. No model call, no budget used, **but it still counts as one of the 15** and every check above still applied;
   - **cache miss**: one request in flight per installation, global budget check (free stops at 80%), reservation.
4. **Model call**: Gemma 4, thinking off, 600-token cap, **15 s timeout**.
   - timeout or failure: `504 ai_timeout` / `502 ai_failed` with `fallback: true` (the app answers with the offline Nexus). The call is **charged as uncertain** (80 units), because Cloudflare may still run it.
5. **Charge the real cost** (neurons from the reported token usage).
6. **Clean the text**: LaTeX to plain symbols, Markdown marks removed, hidden-thinking tags removed, anything copied from our prompt cut off, cut at a finished sentence when the limit was hit. Nothing left: `502 empty_answer` / `unsafe_answer` with `fallback: true`.
7. **Cache** a complete, clean answer to a plain question (7 days, 2,000 rows). Only a hash of the question and the answer text are stored, never the question.
8. **Reply**: answer, `cached`, `truncated`, remaining and daily limit, the disclaimer in English and Bengali.

## Where the species data goes
With a species page open, the app sends the species' names, ranks and short description. The model receives them **in the user's message, right before the question**, with one line saying "this animal / this species / it" means this species. (In the system message the real model ignored them.) A question with species data is never cached.

## What never happens
No AI in production (`ALLOW_PRODUCTION_AI` guard, no AI binding there), no secret in the app, no question/answer/history in logs, no cache of anything user-specific, no spending past the budget, no AI answer written into the species database.

## Cloudflare's stated data handling (Aug 2026, Workers AI "data usage" page)
Processes content only as long as needed to answer, does not use it to train models. Our cache is separate and is ours to describe: it is in the consent text.

## Changing things that the cache cannot see
A cached answer is stored **after** cleaning and is keyed by model, variant, prompt version, **cache version** and language.
- Changed the model, the variant or the prompt text: bump `PROMPT_VERSION` (or change the variant): old answers are no longer found.
- Changed the **cleaner** (`src/sanitize.js`) or the answer-length limit: the key does **not** change, so old answers stay for up to 7 days. **Bump `CACHE_VERSION`** (a var in `wrangler.toml`) to drop them at once.
- The cache is shared by everybody and survives deployments. A test that needs a fresh model call must ask a question nobody asked before: the smoke scripts add a random tag to every question for that reason.
