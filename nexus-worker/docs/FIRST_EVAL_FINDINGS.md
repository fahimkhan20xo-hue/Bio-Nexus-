# Findings of the first evaluation run (Nov 27, 2026): invalid

Evidence is from the artifact (`results.json`, `summary.md`, `report.md`), the source code and one pair of Cloudflare log lines.

| What | Evidence | Status |
|---|---|---|
| Gemma 4 and GLM 4.7 returned empty text with `finish: length` | 28/28 and 7/7 had **exactly 450 output tokens** (our `max_tokens`) and 0 characters. Neurons (16, 19) match 450 output tokens to the unit. The answer shape was parsed correctly (a wrong shape would have been an error). | **Measured.** |
| Why: hidden reasoning used the limit | Cloudflare lists Gemma 4 as "Reasoning: Yes"; its schema marks `max_tokens` deprecated in favour of `max_completion_tokens`. | **Likely, not proven.** The raw response was not kept, so the field that holds the reasoning is unknown. The probe measures it. |
| One 502 was our own timeout | Cloudflare log: `detail: "model timeout"`, request took **25,229 ms** (limit 25,000). | **Measured, for that one request.** The log had no model name and the script had not saved request ids, so it cannot be matched to a model. |
| The other 502s (GLM 21, Qwen 28) | Successful GLM calls took 14.9 to 20.5 s, close to the 25 s limit. | **Unknown.** Probably timeouts for GLM; Qwen unexplained. The probe asks the Worker for the exact error. |
| 503s at Q29 and Q30 | Recomputing the budget from the results reproduces **exactly the 6 observed 503s**. Evaluation share 4,500; real cost only 581 neurons; 49 failed calls x 80 uncertain units = 3,920. | **Proven.** The budget logic worked as designed. Failures used 87% of the share. |
| Empty answers counted as success | `eval.mjs` accepted any HTTP 200 with `ok:true`; the Worker never checked for text. | **Bug, fixed.** |

## What changed (no model chosen, no deployment, public AI still off)
1. **A valid answer = text present and not cut off.** The Worker classifies each call `valid`, `empty` or `truncated`; the script counts only `valid`, and **fails the run when there is none** (checked against fake models that reproduce the real failure).
2. **Diagnostics:** every call now reports the response shape, message field names, answer length, reasoning length (never the reasoning text), finish reason and output tokens. Errors carry the reason (this route needs the secret key). Log lines carry the request id and model. The script saves request ids for errors too.
3. **Circuit breaker:** 3 bad calls in a row skip a model for the rest of the run; 2 budget refusals stop the run.
4. **Probe** (`run-probe-staging`): 8 calls, one short Bengali question, to find which settings give a real answer: `max_completion_tokens` 1500, `reasoning_effort: low`, `chat_template_kwargs.enable_thinking: false`, and Qwen with and without its current option. Waits up to 60 s. Expected cost: a few hundred neurons.
5. Tests: 82 to 96 (empty, truncated, reasoning-only, variants, circuit breaker, log correlation).

Still unverified: whether any of the probe settings work, the real Bengali quality, and the real cost of reasoning answers.
