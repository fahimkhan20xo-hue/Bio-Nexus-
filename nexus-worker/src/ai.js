// Calls a Workers AI chat model and turns its answer into one safe, simple shape.
import { MODEL_OPTIONS, VARIANTS, neuronsFor } from './models.js';

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('model timeout')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Workers AI answers in two shapes: OpenAI-style { choices: [...] } or { response: "..." }.
 * Returns { text, finish, usage: {in, out} | null }.
 */
export function parseChat(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('empty model response');
  let text = '';
  let finish = 'stop';
  const meta = { shape: '', messageKeys: [], contentChars: 0, reasoningField: '', reasoningChars: 0 };
  const choice = Array.isArray(raw.choices) ? raw.choices[0] : null;
  if (choice && choice.message) {
    meta.shape = 'choices';
    meta.messageKeys = Object.keys(choice.message).slice(0, 12);
    const c = choice.message.content;
    text = typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : p && p.text) || '').join('') : '';
    finish = choice.finish_reason || 'stop';
    // where did hidden reasoning go? Only its LENGTH is recorded, never its text.
    for (const f of REASONING_FIELDS) {
      if (typeof choice.message[f] === 'string' && choice.message[f].length > meta.reasoningChars) {
        meta.reasoningField = f;
        meta.reasoningChars = choice.message[f].length;
      }
    }
  } else if (typeof raw.response === 'string') {
    meta.shape = 'response';
    meta.messageKeys = Object.keys(raw).slice(0, 12);
    text = raw.response;
  } else {
    throw new Error('unknown model response shape');
  }
  meta.contentChars = text.trim().length;
  const u = raw.usage;
  const usage =
    u && Number.isFinite(u.prompt_tokens) && Number.isFinite(u.completion_tokens) ? { in: u.prompt_tokens, out: u.completion_tokens } : null;
  return { text: text.trim(), finish, usage, meta };
}

const REASONING_FIELDS = ['reasoning_content', 'reasoning', 'thinking', 'reasoning_text'];

/**
 * A model answer is only an answer if it has text and was not cut off.
 *  empty     = HTTP 200 but no text (typically: hidden reasoning used up the whole token limit)
 *  truncated = text exists but stopped at the limit
 */
export function classifyAnswer({ text, finish }) {
  if (!text || !String(text).trim()) return 'empty';
  if (finish === 'length') return 'truncated';
  return 'valid';
}

/**
 * A model call that failed. modelMayHaveRun tells the budget what to do:
 *  true  = the call started, so Cloudflare may have run (and billed) it: a timeout, a rejection, an unreadable answer.
 *          We cannot cancel a call, so this is charged as an uncertain cost.
 *  false = it provably never started.
 */
export class ModelError extends Error {
  constructor(message, modelMayHaveRun) {
    super(message);
    this.modelMayHaveRun = modelMayHaveRun;
  }
}

/**
 * Runs one chat completion. When the model reports no token usage we estimate it from the text,
 * generously (Bengali needs many tokens per character), and say so, because budget must fail safe.
 * Any failure after the call started is a ModelError with modelMayHaveRun = true.
 */
export async function runChat(env, model, messages, { variant = 'base', maxTokens, temperature = 0.3, timeoutMs }) {
  if (!env.AI || typeof env.AI.run !== 'function') throw new ModelError('AI binding is missing', false);
  const v = VARIANTS[variant];
  if (!v) throw new ModelError(`unknown variant ${String(variant).slice(0, 30)}`, false);
  const started = Date.now();
  const input = {
    messages,
    [v.key]: Number.isFinite(maxTokens) ? maxTokens : v.maxTokens,
    temperature,
    ...(v.skipModelOptions ? {} : MODEL_OPTIONS[model] || {}),
    ...v.extra,
  };
  try {
    const raw = await withTimeout(env.AI.run(model, input), timeoutMs);
    const parsed = parseChat(raw);
    let estimated = false;
    let usage = parsed.usage;
    if (!usage) {
      estimated = true;
      const promptChars = messages.reduce((n, m) => n + m.content.length, 0);
      usage = { in: Math.ceil(promptChars / 1.5), out: Math.ceil(parsed.text.length / 1.5) };
    }
    return {
      text: parsed.text,
      finish: parsed.finish,
      outcome: classifyAnswer(parsed),
      meta: parsed.meta,
      variant,
      usage,
      estimated,
      neurons: neuronsFor(model, usage),
      ms: Date.now() - started,
    };
  } catch (e) {
    throw new ModelError(String((e && e.message) || e), true);
  }
}
