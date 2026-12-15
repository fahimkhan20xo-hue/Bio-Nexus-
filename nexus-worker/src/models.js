// Workers AI models Nexus may use, with their prices in NEURONS per million tokens.
// Source: developers.cloudflare.com/workers-ai/platform/pricing (page "Last updated Nov 18, 2026").
// Prices and model lists change. Re-check this table before every release.
//
// Cloudflare's free allowance is 10,000 neurons per day for the whole ACCOUNT, and requests above it fail
// (no automatic billing on the Free plan). Our own budget numbers in the Durable Object are self-imposed
// limits below that.

export const MODEL_RATES = {
  '@cf/google/gemma-4-26b-a4b-it': { in: 9091, out: 27273 },
  '@cf/zai-org/glm-4.7-flash': { in: 5500, out: 36400 },
};

// Cloudflare retires models. Calls to these fail ("5028 ... was deprecated"), so they are refused up front.
export const DEPRECATED = {
  '@cf/qwen/qwen3-30b-a3b-fp8': 'deprecated by Cloudflare on 2026-11-20 (seen in the probe: error 5028)',
};

// Per-model request options. Empty on purpose: the probe showed the options belong to a named VARIANT (below),
// chosen per evaluation, not baked into a model.
export const MODEL_OPTIONS = {};

export const DEFAULT_EVAL_MODELS = Object.keys(MODEL_RATES);

/** Cost of one call in neurons, rounded up. Throws for a model we have no price for (never guess a price). */
export function neuronsFor(model, usage) {
  const rate = MODEL_RATES[model];
  if (!rate) throw new Error(`no price known for ${model}`);
  const input = Math.max(0, usage.in || 0);
  const output = Math.max(0, usage.out || 0);
  return Math.ceil((input * rate.in + output * rate.out) / 1_000_000);
}

/**
 * Request variants. The evaluation and probe routes accept only these NAMES; the real parameters live here, on the server.
 *  key        which parameter carries the answer-length limit. Cloudflare's schema marks max_tokens as deprecated in favour
 *             of max_completion_tokens (a limit that, in OpenAI-style APIs, also covers hidden reasoning tokens).
 *  skipModelOptions  do not add the per-model options (to test whether an option itself causes an error).
 */
export const VARIANTS = {
  base: { key: 'max_tokens', maxTokens: 450, extra: {}, skipModelOptions: false },
  plain: { key: 'max_tokens', maxTokens: 450, extra: {}, skipModelOptions: true },
  tokens1500: { key: 'max_completion_tokens', maxTokens: 1500, extra: {}, skipModelOptions: true },
  reasoning_low: { key: 'max_completion_tokens', maxTokens: 1500, extra: { reasoning_effort: 'low' }, skipModelOptions: true },
  kwargs_off: { key: 'max_completion_tokens', maxTokens: 1500, extra: { chat_template_kwargs: { enable_thinking: false } }, skipModelOptions: true },
};

/** The model chosen after the graded evaluation (Gemma 4, thinking off). Changing it needs a new evaluation. */
export const SELECTED_MODEL = '@cf/google/gemma-4-26b-a4b-it';
export const SELECTED_VARIANT = 'kwargs_off';
