# Model decision

**Chosen by the owner (Dec 2026): Gemma 4 26B-A4B (`@cf/google/gemma-4-26b-a4b-it`), request variant `kwargs_off` (thinking off).**

## Evidence it rests on
- Full evaluation, 30 Bengali HSC-style questions (6 traps): Gemma off **30/30 valid**, 6.6 s average, **8.6 neurons** per answer, about 840 answers per day within the 7,200-neuron free budget.
- Thinking on (`reasoning_low`) was slower (19.7 s), 3.5x dearer (29.9 neurons) and gave 3 empty answers out of 30 even with a 1,500-token limit.
- GLM 4.7 Flash (off): 30/30 valid but 18.6 neurons, and in a read-through of 18 answers it copied "Reference data" blocks into 9 answers and made terminology mistakes (primer as "printer", antigen as "sperm", Chordata as "quadruped").
- Qwen3 30B was retired by Cloudflare on 2026-11-20.

## Known weak points (handled in the pipeline, not ignored)
| Weak point | Handling |
|---|---|
| One call took 58 s | 15 s timeout, then fallback to the offline Nexus; the call is charged as uncertain (80 units) |
| Raw LaTeX such as `$I^A$` and Markdown in answers | cleaned to plain text (`src/sanitize.js`) |
| English words mixed into Bengali | not changed; the prompt asks for key terms in brackets |
| **Species data in the system message was ignored** (found by the AI smoke test on Dec 20: "Tell me about this animal" got "which animal do you mean?") | the species data now sits in the user's message, right before the question, with a line saying that "this animal" means it. `PROMPT_VERSION` p2. The smoke test now checks this on every run. **Not yet confirmed on the real model**; the unit tests can only prove where the text is, not that Gemma uses it |
| Phone test, Dec 20: tables, `$g$` marks, formal "আপনি" | the app draws tables, the cleaner drops lone `$x$`, prompt p3 asks for "তুমি" and plain text |
| Thinking off may hurt harder questions | not measured beyond the 30 questions. Needs the owner's reading of real use |
| Quality was graded on a small, draft question set | re-run a graded evaluation before any public launch |

Changing the model, the variant, the prompt text or the consent text means: new evaluation, bump `PROMPT_VERSION` / `CONSENT_VERSION` / `CACHE_VERSION`.
