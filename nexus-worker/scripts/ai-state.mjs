// After a deploy, two versions of the Worker can answer for a while: one request is served by the old version, the next by the
// new one (seen on the first real runs: "AI is on" on one look, "ai_disabled" on the next, in the same test run).
// A single look at /v1/health therefore proves nothing. This waits until the server has given the SAME answer for `need`
// looks in a row, and says how many times the answer flipped on the way.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function waitForAiState(base, want, opts = {}) {
  const need = opts.need ?? Number(process.env.AI_STATE_NEED || 8);
  const intervalMs = opts.intervalMs ?? Number(process.env.AI_STATE_INTERVAL_MS || 1000);
  const maxMs = opts.maxMs ?? Number(process.env.AI_STATE_MAX_MS || 120000);
  const url = base.replace(/\/+$/, '') + '/v1/health';
  const t0 = Date.now();
  let streak = 0;
  let flips = 0;
  let last = null;
  let lastBody = '';
  while (Date.now() - t0 < maxMs) {
    let seen = null;
    try {
      const res = await fetch(url);
      lastBody = await res.text();
      const j = JSON.parse(lastBody);
      if (res.status === 200 && typeof j.aiEnabled === 'boolean') seen = j.aiEnabled;
    } catch {
      seen = null; // no answer, or not JSON: never counts as the state we want
    }
    if (seen === want) streak++;
    else streak = 0;
    if (seen !== null) {
      if (last !== null && seen !== last) flips++;
      last = seen;
    }
    if (streak >= need) return { ok: true, waitedMs: Date.now() - t0, flips, need };
    await sleep(intervalMs);
  }
  return { ok: false, waitedMs: Date.now() - t0, flips, need, lastBody: lastBody.slice(0, 200) };
}
