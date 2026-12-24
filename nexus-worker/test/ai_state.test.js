import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { waitForAiState } from '../scripts/ai-state.mjs';

function server(answers) {
  const t0 = Date.now();
  const s = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, aiEnabled: answers(Date.now() - t0) }));
  });
  return new Promise((resolve) => s.listen(0, '127.0.0.1', () => resolve(s)));
}
const base = (s) => `http://127.0.0.1:${s.address().port}`;
const fast = { intervalMs: 50, need: 5, maxMs: 4000 };

test('stable from the start: ok at once, no flips', async () => {
  const s = await server(() => true);
  try {
    const r = await waitForAiState(base(s), true, fast);
    assert.equal(r.ok, true);
    assert.equal(r.flips, 0);
  } finally {
    s.close();
  }
});

test('flipping between two versions first: waits until the answer is steady, and counts the flips', async () => {
  const s = await server((t) => (t < 700 ? Math.floor(t / 100) % 2 === 0 : true));
  try {
    const r = await waitForAiState(base(s), true, fast);
    assert.equal(r.ok, true);
    assert.ok(r.flips >= 2, `flips ${r.flips}`);
    assert.ok(r.waitedMs >= 700, 'it must not stop at the first matching answer');
  } finally {
    s.close();
  }
});

test('never steady: reports failure with the flips seen', async () => {
  const s = await server((t) => Math.floor(t / 120) % 2 === 0);
  try {
    const r = await waitForAiState(base(s), true, { intervalMs: 50, need: 5, maxMs: 1500 });
    assert.equal(r.ok, false);
    assert.ok(r.flips >= 3);
  } finally {
    s.close();
  }
});

test('the wrong steady state is not ok', async () => {
  const s = await server(() => false);
  try {
    assert.equal((await waitForAiState(base(s), true, { intervalMs: 30, need: 3, maxMs: 500 })).ok, false);
    assert.equal((await waitForAiState(base(s), false, { intervalMs: 30, need: 3, maxMs: 500 })).ok, true);
  } finally {
    s.close();
  }
});
