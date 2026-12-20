# Android: Nexus AI in the app (Phase 3E, first version)

**Status: written, NOT compiled.** The assistant has no Flutter or Dart here, so the code was only read through carefully
(brackets checked, the two compile risks found by reading were fixed). The first GitHub build is the real compile test.
If it fails, send the error lines and it is fixed.

## Files (upload to `lib/`)
| file | what changed |
|---|---|
| `lib/nexus_ai.dart` | **new**: the client (install id, token, consent, quota, ask), the Gemini-style page, the consent sheet |
| `lib/nexus.dart` | 22 lines: imports the new file, an "AI" button in the Nexus chat window header (shown only when AI is available), the floating bubble hides on the AI page |
| `lib/main.dart` | 19 lines: imports the new file, loads the AI choices at start, one Settings switch "AI answers (online)" (shown only when the server has AI on) |
No new packages: it uses `http` and `path_provider`, which the app already has.
`whats_new.dart` is deliberately **not** changed: AI is not announced because it is not launched.

## How it behaves
- **Nothing is sent unless all four are true:** the server says AI is on (`GET /v1/health`), the user has not turned it off in Settings, the user accepted the current notice, and the user pressed send.
- **AI off on the server (today's default):** the "AI" button and the Settings switch are not shown at all. Shipping the app launches nothing.
- **Consent:** one bottom sheet before the first AI question, with the text from `GET /v1/consent` (so the app and the server never disagree). If the notice changes, the server answers `consent_required` and the sheet appears again.
- **Failure of any kind** (offline, slow, busy, empty answer, budget used up): the offline Nexus answers, with one quiet line saying so. The daily limit shows the offline answer and says when AI returns.
- **The chat stays on the phone.** Only the last 4 messages (400 characters each) go with a question, and only the species data of the page you are on (and you can remove that with the small chip).
- **No secret in the app.** Only the address of the Nexus API (`kNexusApi`, top of `nexus_ai.dart`). The install id and the 30-day token live in the app's private folder.

## The address
`kNexusApi` points at **staging** (`nexus-api-staging...workers.dev`) because production has not been deployed. When production is deployed and approved, change that one line.

## Testing AI on your phone (time-boxed)
AI is off in staging. To try the app with AI:
1. Actions, Nexus API (Cloudflare Worker), Run workflow, **`run-staging-ai-window`**, minutes `20` (5 to 60).
2. While the run is on its waiting step, use the app: open the Nexus bubble, tap **AI**, accept the notice, ask.
3. When the time is up, or if you cancel the run, AI is switched **off again** and the run checks it (`aiEnabled:false`).
Staging then answers `ai_disabled` and the app hides the AI button by itself.

## Not covered yet
Chat history is not saved between visits (on purpose, privacy). No microphone, no attachments, no side menu. Japanese users see the English notice text (the server has English and Bengali). A user-facing "report a wrong answer" is not built.
