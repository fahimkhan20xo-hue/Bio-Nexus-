import test from 'node:test';
import assert from 'node:assert/strict';
import { runIsValid, shouldSkipModel, shouldStopRun, statusOf, summarize } from '../scripts/eval_lib.mjs';

test('only a 200 with outcome valid is an answer; empty and cut-off are NOT (the bug of the first run)', () => {
  assert.equal(statusOf(200, { ok: true, outcome: 'valid' }), 'valid');
  assert.equal(statusOf(200, { ok: true, outcome: 'empty' }), 'empty');
  assert.equal(statusOf(200, { ok: true, outcome: 'truncated' }), 'truncated');
  assert.equal(statusOf(200, { ok: true }), 'error'); // an old Worker that does not say: never count it as good
  assert.equal(statusOf(502, { ok: false, error: { code: 'model_error' } }), 'error');
  assert.equal(statusOf(503, { ok: false, error: { code: 'ai_unavailable' } }), 'budget');
  assert.equal(statusOf(0, null), 'error');
});

test('circuit breaker: three failures in a row skip the model, one success resets it', () => {
  assert.equal(shouldSkipModel(['error', 'empty']), false);
  assert.equal(shouldSkipModel(['error', 'empty', 'truncated']), true);
  assert.equal(shouldSkipModel(['error', 'valid', 'error', 'error']), false);
  assert.equal(shouldSkipModel(['error', 'error', 'error', 'skipped', 'skipped']), true);
});

test('two budget refusals in a row stop the run', () => {
  assert.equal(shouldStopRun(['valid', 'budget']), false);
  assert.equal(shouldStopRun(['budget', 'budget']), true);
  assert.equal(shouldStopRun(['budget', 'valid', 'budget']), false);
});

test('the first real run would have been reported as INVALID (28 empty, 7 empty, 55 errors, nothing valid)', () => {
  const rec = [];
  for (let i = 0; i < 28; i++) rec.push({ model: 'gemma', status: 'empty', neurons: 16 });
  for (let i = 0; i < 2; i++) rec.push({ model: 'gemma', status: 'budget' });
  for (let i = 0; i < 28; i++) rec.push({ model: 'qwen', status: 'error' });
  const s = summarize(rec, ['gemma', 'qwen']);
  assert.equal(s[0].valid, 0);
  assert.equal(s[0].empty, 28);
  assert.equal(s[0].spentNeurons, 448);
  assert.equal(runIsValid(s), false);
});

test('summary arithmetic: valid answers per day uses only valid answers', () => {
  const rec = [
    { model: 'a', status: 'valid', neurons: 20, ms: 1000 },
    { model: 'a', status: 'valid', neurons: 40, ms: 3000 },
    { model: 'a', status: 'empty', neurons: 16 },
  ];
  const s = summarize(rec, ['a'], 7200)[0];
  assert.equal(s.valid, 2);
  assert.equal(s.avgNeurons, 30);
  assert.equal(s.avgMs, 2000);
  assert.equal(s.answersPerDay, 240);
  assert.equal(s.spentNeurons, 76);
  assert.equal(runIsValid([s]), true);
});
