// A SMALL probe (8 calls) to find which request settings make each model return a real answer.
// It does not grade quality and does not choose a model.
//   EVAL_KEY=... node scripts/probe.mjs <baseUrl> [--out dir]
import fs from 'node:fs';
import path from 'node:path';
import { statusOf } from './eval_lib.mjs';

const args = process.argv.slice(2);
const base = args[0];
const key = process.env.EVAL_KEY;
const oi = args.indexOf('--out');
const outDir = oi >= 0 ? args[oi + 1] : 'probe-out';
if (!base || !key) {
  console.error('usage: EVAL_KEY=... node scripts/probe.mjs <baseUrl> [--out dir]');
  process.exit(2);
}
const QUESTION = 'কোষের কোন অঙ্গাণুকে শক্তিঘর বলা হয়? ২-৩ বাক্যে উত্তর দাও।';
const MATRIX = [
  ['@cf/google/gemma-4-26b-a4b-it', ['tokens1500', 'reasoning_low', 'kwargs_off']],
  ['@cf/zai-org/glm-4.7-flash', ['tokens1500', 'kwargs_off']],
  ['@cf/qwen/qwen3-30b-a3b-fp8', ['plain', 'base', 'kwargs_off']],
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(model, variant) {
  const t0 = Date.now();
  for (let attempt = 0; attempt < 6; attempt++) {
    let res;
    try {
      res = await fetch(base.replace(/\/+$/, '') + '/v1/_eval/run', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-eval-key': key },
        body: JSON.stringify({ model, question: QUESTION, lang: 'bn', variant }),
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
    if (res.status === 404 && attempt < 5) {
      await sleep(4000); // the temporary key is not live yet
      continue;
    }
    const rec = { model, variant, status: statusOf(res.status, json), httpStatus: res.status, clientMs: Date.now() - t0, requestId: json && json.requestId };
    if (json && json.ok) Object.assign(rec, { ms: json.ms, neurons: json.neurons, usage: json.usage, diag: json.diag, answer: json.answer });
    else {
      rec.error = json && json.error ? `${json.error.code}: ${json.error.message}` : text.slice(0, 120);
      rec.detail = json && json.error && json.error.detail;
    }
    return rec;
  }
  return { model, variant, status: 'error', error: 'no answer after retries', clientMs: Date.now() - t0 };
}

fs.mkdirSync(outDir, { recursive: true });
const rows = [];
for (const [model, variants] of MATRIX) {
  for (const variant of variants) {
    process.stdout.write(`${model.split('/').pop()} / ${variant} ... `);
    const r = await call(model, variant);
    rows.push(r);
    console.log(`${r.status.toUpperCase()} ${r.ms || r.clientMs} ms${r.detail ? ` [${r.detail}]` : ''}${r.error && !r.detail ? ` ${r.error}` : ''}`);
    await sleep(500);
  }
}
fs.writeFileSync(path.join(outDir, 'probe.json'), JSON.stringify(rows, null, 1));

const cell = (v) => (v === undefined || v === null || v === '' ? '' : String(v));
let md = '# Probe: which settings give a real answer?\n\nOne short Bengali question, 8 calls. **valid** = text present and not cut off.\n\n';
md += '| model | variant | outcome | ms | out tokens | answer chars | reasoning chars (field) | finish | message keys | neurons | error / detail |\n|---|---|---|---|---|---|---|---|---|---|---|\n';
for (const r of rows) {
  const d = r.diag || {};
  md += `| ${r.model.split('/').pop()} | ${r.variant} | **${r.status}** | ${cell(r.ms || r.clientMs)} | ${cell(d.outTokens)} | ${cell(d.contentChars)} | ${cell(d.reasoningChars)}${d.reasoningField ? ` (${d.reasoningField})` : ''} | ${cell(d.finish)} | ${cell((d.messageKeys || []).join(','))} | ${cell(r.neurons)} | ${cell(r.detail || r.error)} |\n`;
}
md += '\n## First 160 characters of each valid answer\n\n';
for (const r of rows.filter((x) => x.status === 'valid')) md += `- **${r.model.split('/').pop()} / ${r.variant}**: ${r.answer.replace(/\n/g, ' ').slice(0, 160)}\n`;
fs.writeFileSync(path.join(outDir, 'probe.md'), md);
console.log('\n' + md);
if (!rows.some((r) => r.status === 'valid')) {
  console.error('No setting produced a valid answer.');
  process.exit(1);
}
