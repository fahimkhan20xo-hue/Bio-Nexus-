// The pure rules of the evaluation scripts, kept apart so they can be tested.

/** What happened to one call. Only 'valid' counts as an answer. */
export function statusOf(httpStatus, json) {
  if (httpStatus === 200 && json && json.ok) {
    return ['valid', 'empty', 'truncated'].includes(json.outcome) ? json.outcome : 'error';
  }
  const code = json && json.error && json.error.code;
  if (code === 'ai_unavailable' || code === 'rate_limited') return 'budget';
  return 'error';
}

/** A model that failed (error, empty or cut off) this many times in a row is not called again in this run. */
export const SKIP_AFTER = 3;
export function shouldSkipModel(history) {
  const real = history.filter((s) => s !== 'skipped');
  if (real.length < SKIP_AFTER) return false;
  return real.slice(-SKIP_AFTER).every((s) => s === 'empty' || s === 'truncated' || s === 'error');
}

/** Two budget refusals in a row stop the whole run: more calls would only be refused too. */
export function shouldStopRun(recent) {
  return recent.length >= 2 && recent.slice(-2).every((s) => s === 'budget');
}

export function summarize(records, models, softBudget = 7200) {
  return models.map((model) => {
    const mine = records.filter((r) => r.model === model);
    const n = (s) => mine.filter((r) => r.status === s).length;
    const valid = mine.filter((r) => r.status === 'valid');
    const avg = (f) => (valid.length ? valid.reduce((a, r) => a + f(r), 0) / valid.length : 0);
    const avgNeurons = avg((r) => r.neurons);
    return {
      model,
      calls: mine.length,
      valid: valid.length,
      empty: n('empty'),
      truncated: n('truncated'),
      error: n('error'),
      budget: n('budget'),
      skipped: n('skipped'),
      avgMs: Math.round(avg((r) => r.ms)),
      avgNeurons: Number(avgNeurons.toFixed(1)),
      spentNeurons: mine.reduce((a, r) => a + (r.neurons || 0), 0),
      answersPerDay: avgNeurons ? Math.floor(softBudget / avgNeurons) : 0,
    };
  });
}

/** The run is invalid when no model produced a single usable answer. */
export function runIsValid(summary) {
  return summary.some((s) => s.valid > 0);
}
