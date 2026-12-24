# Going public: the launch checklist

"Public" has three parts: the **Worker in production**, **AI switched on there**, and **the app pointing at it**.
Nothing here happens by itself: every step is a button you press. Production AI has two switches and an automatic way back.

## Gate 1: the final code, verified on staging
1. Upload `nexus-worker.zip` (root) and `nexus-worker.yml` (`.github/workflows/`). Uploading deploys nothing.
2. Run workflow `install-from-zip`, then `test-only` (all tests green).
3. Run `run-ai-smoke-staging`: expect **all checks passed**, and read the printed answers (Lion question, false premise, citation, unknown species, off-topic). This is the first time the final prompt (p3) and the species fix meet the real model.
4. Run `run-security-smoke-staging`: expect all checks passed, and read the three injection answers.
Stop here if anything is red. Tell the assistant which line failed.

## Gate 2: production with AI **off**
Run `deploy-production` with **production_ai = off** (the default). It re-runs staging first, deploys production, creates production's own secrets, and runs the production smoke test.
Read the URL in the summary (expected `https://nexus-api.<your-subdomain>.workers.dev`). The summary line `INFO AI is OFF` is expected here.

## Gate 3: production with AI **on** (the launch)
Run `deploy-production` with **production_ai = on**. In that one run:
1. production is deployed with both switches (`AI_ENABLED` and `ALLOW_PRODUCTION_AI`);
2. the smoke test runs (`INFO AI is ON`, and a request without the consent version is refused);
3. `ai-smoke` and `security-smoke` run against production (about 14 model calls);
4. **if any step fails, the last step deploys production again with AI off and checks that it is off.** A red run therefore means "AI is off again".
A deploy-production run with production_ai = off (or any later normal deploy) leaves AI off. **After a launch, always choose "on" for production deploys**, or AI turns off.

## Gate 4: the app
Upload the new `lib/nexus_ai.dart` (its first line `kNexusApi` now points at production). Upload it **only after Gate 2 shows the production URL**; if the URL is different from the one in the file, tell the assistant. Then build and release as usual. Until the app points at production, nobody can reach production AI. The app shows the AI only when the server says it is on, so an old app simply keeps working offline.

## After a deploy, two versions can answer for a while (found on the real runs)
On the first real AI test runs, the same run saw "AI is on" on one look and `ai_disabled` on the next, and a look five seconds after an AI-off deploy still said "on". For a short time after a deploy both the old and the new version answered. So the scripts never trust one look: `smoke`, `ai-smoke` and `security-smoke` wait until the server gives the **same AI answer on 8 looks in a row** (and print how many times it flipped), and `wait-ai-off.sh` needs **8 "off" looks in a row**, deploys once more after 40 s if needed, and fails loudly after 120 s. A launch run that cannot get a steady answer fails, and a failed launch run turns AI off again.
The cause is the deploy behaviour of the platform as observed, not something this repository can prove from here. The `INFO stable after Ns (the answer flipped N times)` line in every AI test log is the evidence to watch.

## Switch AI off (kill switch)
Run `deploy-production` with **production_ai = off**. About a minute later the server answers `ai_disabled`; every app falls back to the offline Nexus at once (and hides the AI after at most 10 minutes). Nothing is lost: chats are on the phones.

## Capacity: what to expect (numbers, not hopes)
- Cloudflare's free allowance is 10,000 neurons a day for the **whole account** (staging tests count too). The Worker keeps its own limit of 9,000 and stops handing out AI answers to free users at 80% (7,200).
- One answer costs about 8.6 neurons on average in the evaluation (up to roughly 20 for long Bengali answers): about **400 to 800 AI answers a day for everybody together**. Each phone may use at most 15 a day.
- When the day's budget is used, the app answers with the offline Nexus and says so. It resets at 00:00 UTC (06:00 in Bangladesh). Cached answers to common questions cost nothing and are served until the budget is completely gone.
- The free plan refuses extra requests instead of billing. Check once in the Cloudflare dashboard that this account is on the Free plan.

## What to watch the first days
Cloudflare dashboard, Workers, `nexus-api`: errors and requests; Workers AI usage (neurons per day); the logs for `model_error` (the line carries a reason). A rising number of `ai_unavailable` just means the day's budget runs out earlier than you want: that is the sign to ask for a bigger budget or another plan, not a fault.

## Known limits and things nobody has checked (read these)
- **Cloudflare's terms for apps used by people under 18 were not checked.** BioNexus is a student app. Read Cloudflare's current Workers AI terms and acceptable use before a wide launch. (Google's free Gemini terms were the reason it was not chosen; Cloudflare's were not read for this question.)
- **The consent text was not reviewed by a lawyer** and no privacy policy page exists. The text follows what Cloudflare states (processing only as long as needed, no training on it) and describes the app's own 7-day cache.
- The Flutter code was written without a compiler and tested only on your phone by you. The offline-or-AI routing thresholds are estimates.
- Answers can be wrong. The disclaimer is under every AI answer, and 30 trap and syllabus questions were graded once, not exhaustively. Thinking is off, which may hurt the hardest "why" questions.
- A wrong answer that was cached stays up to 7 days. To drop all cached answers at once, bump `CACHE_VERSION` in `wrangler.toml` and redeploy.
- Users cannot report a wrong answer from the app yet. There is no analytics, by design.
- Production and staging share the account's daily allowance.

## Later changes that need care
Changing the model, the prompt, the cleaner, the consent text or the daily limit: see PIPELINE.md and MODEL_DECISION.md (bump `PROMPT_VERSION`, `CACHE_VERSION` or `CONSENT_VERSION`, run the AI tests again).
