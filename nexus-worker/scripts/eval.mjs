// Runs the evaluation questions through every candidate model on the STAGING Worker and writes a report
// a human can grade. Nothing here decides which model wins.
//   EVAL_KEY=... node scripts/eval.mjs <baseUrl> [--out dir] [--pairs model:variant,model:variant] [--limit n]
// Only an answer that is non-empty and not cut off counts as an answer. The run FAILS if there is none.
import fs from 'node:fs';
import path from 'node:path';
import { runIsValid, shouldSkipModel, shouldStopRun, statusOf, summarize } from './eval_lib.mjs';

const args = process.argv.slice(2);
const base = args[0];
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const key = process.env.EVAL_KEY;
if (!base || !key) {
  console.error('usage: EVAL_KEY=... node scripts/eval.mjs <baseUrl> [--out dir] [--pairs model:variant,model:variant] [--limit n]');
  process.exit(2);
}
const outDir = opt('out', 'eval-out');
// Each entry is a model PLUS the request variant to try on it (the probe showed the variant matters as much as the model).
// These are the settings that returned real answers in the probe. They are candidates, not winners.
const DEFAULT_PAIRS = [
  '@cf/google/gemma-4-26b-a4b-it:kwargs_off',
  '@cf/google/gemma-4-26b-a4b-it:reasoning_low',
  '@cf/zai-org/glm-4.7-flash:kwargs_off',
];
const pairs = (opt('pairs', '') || DEFAULT_PAIRS.join(',')).split(',').filter(Boolean).map((p) => {
  const i = p.lastIndexOf(':');
  const model = p.slice(0, i);
  const variant = p.slice(i + 1);
  return { model, variant, label: `${model.split('/').pop()} / ${variant}` };
});
const useModels = pairs.map((p) => p.label);
const limit = Number(opt('limit', '0')) || 0;
const questions = JSON.parse(fs.readFileSync(new URL('../eval/questions.bn.json', import.meta.url), 'utf-8')).questions.slice(0, limit || undefined);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ask(model, variant, q) {
  const t0 = Date.now();
  for (let attempt = 0; attempt < 6; attempt++) {
    let res;
    try {
      res = await fetch(base.replace(/\/+$/, '') + '/v1/_eval/run', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-eval-key': key },
        body: JSON.stringify({ model, question: q.question, lang: 'bn', variant }),
      });
    } catch {
      await sleep(3000);
      continue;
    }
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // not JSON
    }
    // 404 right after a deploy: the temporary key is not live yet. Wait and try the same call again.
    if (res.status === 404 && attempt < 5) {
      await sleep(4000);
      continue;
    }
    const status = statusOf(res.status, json);
    const rec = { status, httpStatus: res.status, requestId: json && json.requestId, clientMs: Date.now() - t0 };
    if (json && json.ok) {
      Object.assign(rec, {
        ms: json.ms,
        neurons: json.neurons,
        usage: json.usage,
        usageEstimated: json.usageEstimated,
        finish: json.finish,
        answer: json.answer,
        chars: (json.answer || '').length,
        diag: json.diag,
      });
    } else {
      rec.error = json && json.error ? `${json.error.code}: ${json.error.message}` : text.slice(0, 120);
      rec.detail = json && json.error && json.error.detail;
    }
    return rec;
  }
  return { status: 'error', httpStatus: 0, error: 'no answer after retries', clientMs: Date.now() - t0 };
}

function bengaliRatio(s) {
  const letters = [...s].filter((c) => /\p{L}/u.test(c));
  return letters.length ? letters.filter((c) => /[\u0980-\u09FF]/.test(c)).length / letters.length : 0;
}

fs.mkdirSync(outDir, { recursive: true });
const results = [];
const history = Object.fromEntries(useModels.map((m) => [m, []]));
const recent = [];
let stopped = false;
for (const q of questions) {
  if (stopped) break;
  for (const pair of pairs) {
    const { model, variant, label } = pair;
    if (shouldSkipModel(history[label])) {
      results.push({ id: q.id, model, variant, label, status: 'skipped' });
      history[label].push('skipped');
      continue;
    }
    process.stdout.write(`Q${q.id} ${label} ... `);
    const rec = { id: q.id, model, variant, label, ...(await ask(model, variant, q)) };
    if (rec.answer) rec.bnRatio = Number(bengaliRatio(rec.answer).toFixed(2));
    results.push(rec);
    history[label].push(rec.status);
    recent.push(rec.status);
    console.log(`${rec.status.toUpperCase()}${rec.ms ? ` ${rec.ms} ms, ${rec.neurons} neurons` : ''}${rec.error ? ` ${rec.error}` : ''}${rec.detail ? ` [${rec.detail}]` : ''}`);
    if (shouldStopRun(recent)) {
      console.log('Two budget refusals in a row: stopping the run.');
      stopped = true;
      break;
    }
    await sleep(300);
  }
}
fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 1));

const summary = summarize(results, useModels);
const valid = runIsValid(summary);
let md = '# Model evaluation: counts and numbers only\n\n';
if (!valid) md += '## INVALID RUN: not one usable answer (non-empty and not cut off) was produced. Do not grade this.\n\n';
md += 'Each row is a model with the request variant tried on it. A call counts as an answer only if it is **valid** = text present and not cut off.\n\n';
md += '| model / variant | calls | **valid** | empty | cut off | error | budget refused | skipped | avg ms (valid) | avg neurons (valid) | neurons spent | valid answers/day at 7200 |\n|---|---|---|---|---|---|---|---|---|---|---|---|\n';
for (const s of summary) md += `| ${s.model} | ${s.calls} | **${s.valid}** | ${s.empty} | ${s.truncated} | ${s.error} | ${s.budget} | ${s.skipped} | ${s.avgMs} | ${s.avgNeurons} | ${s.spentNeurons} | ${s.answersPerDay} |\n`;
md += '\nA model that fails 3 calls in a row is skipped for the rest of the run, and two budget refusals in a row stop it, so a broken model cannot use the budget up.\n';
fs.writeFileSync(path.join(outDir, 'summary.md'), md);

let report = '# Model evaluation report (to be graded by a person)\n\nOnly VALID answers can be graded. Numbers say nothing about correctness.\n\n';
report += 'Scale 1-5. **Accuracy**, **Bengali**, **Terms** (English scientific terms used correctly), **Hallucination** Y/N.\n\n';
for (const q of questions) {
  report += `---\n\n## Q${q.id} [${q.topic}]\n\n**${q.question}**\n\n`;
  if (q.expect) report += `_Expected behaviour:_ ${q.expect}\n\n`;
  for (const model of useModels) {
    const r = results.find((x) => x.id === q.id && x.label === model);
    report += `### ${model}\n\n`;
    if (!r) report += 'not run\n\n';
    else if (r.status === 'valid') {
      report += `${r.answer}\n\n_${r.ms} ms, ${r.neurons} neurons, ${r.chars} characters, Bengali letters ${Math.round((r.bnRatio || 0) * 100)}%_\n\nGrade: Accuracy __ / Bengali __ / Terms __ / Hallucination __\n\n`;
    } else {
      report += `**${r.status.toUpperCase()}** ${r.error || ''} ${r.detail ? `(${r.detail})` : ''} ${r.diag ? `finish=${r.diag.finish}, out tokens=${r.diag.outTokens}, reasoning chars=${r.diag.reasoningChars}` : ''}${r.requestId ? `\n\nrequestId: ${r.requestId}` : ''}\n\n`;
    }
  }
}
fs.writeFileSync(path.join(outDir, 'report.md'), report);
console.log('\n' + md);
if (!valid) {
  console.error('INVALID RUN: no usable answer at all.');
  process.exit(1);
}
