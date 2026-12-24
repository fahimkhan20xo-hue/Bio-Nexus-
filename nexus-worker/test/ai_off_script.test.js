import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// The script that confirms "AI is off" after a deploy: the safety net of the staging AI tests and of the production launch.
// After a deploy the old and the new version can both answer for a while, so it needs several "off" answers in a row.
const cwd = fileURLToPath(new URL('..', import.meta.url));

/** answers(elapsedMs) decides what the fake server says at that moment: true, false, or 'html' */
function server(answers) {
  const t0 = Date.now();
  const s = http.createServer((req, res) => {
    const a = answers(Date.now() - t0);
    if (a === 'html') return res.end('<html>maintenance</html>');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, aiEnabled: a }));
  });
  return new Promise((resolve) => s.listen(0, '127.0.0.1', () => resolve(s)));
}

function run(url, env = {}) {
  return new Promise((resolve) => {
    const child = spawn('bash', ['scripts/wait-ai-off.sh', url, '--env staging'], {
      cwd,
      env: { ...process.env, WAIT_STEP: '1', WAIT_CONSECUTIVE: '3', WAIT_REDEPLOY_AT: '4', WAIT_MAX: '9', WRANGLER_CMD: 'echo REDEPLOY-CALLED', ...env },
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('exit', (code) => resolve({ code, out }));
  });
}
const url = (s) => `http://127.0.0.1:${s.address().port}`;

test('already off: needs 3 looks in a row, then succeeds, no redeploy', async () => {
  const s = await server(() => false);
  try {
    const r = await run(url(s));
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /AI is OFF \(3 looks in a row/);
    assert.doesNotMatch(r.out, /REDEPLOY/);
  } finally {
    s.close();
  }
});

test('still on for a while (a new version still spreading): waits, then succeeds', async () => {
  const s = await server((t) => t < 2500);
  try {
    const r = await run(url(s));
    assert.equal(r.code, 0, r.out);
  } finally {
    s.close();
  }
});

test('FLIPPING between off and on (two versions answering, as seen on the first real run): one "off" look is NOT enough', async () => {
  // off, on, off, on ... for 4 seconds, then off for good. The old script (one look after 5 s) would have believed the first "off".
  const s = await server((t) => (t < 4000 ? Math.floor(t / 700) % 2 === 1 : false));
  try {
    const r = await run(url(s), { WAIT_REDEPLOY_AT: '60' });
    assert.equal(r.code, 0, r.out);
    const m = /after (\d+)s/.exec(r.out);
    assert.ok(m && Number(m[1]) >= 4, `it must not accept an "off" look while the server was still flipping: ${r.out}`);
  } finally {
    s.close();
  }
});

test('never switches off: deploys once more, then FAILS loudly (never a false all-good)', async () => {
  const s = await server(() => true);
  try {
    const r = await run(url(s));
    assert.equal(r.code, 1, r.out);
    assert.equal(r.out.split('REDEPLOY-CALLED').length - 1, 1, 'exactly one extra deploy is tried');
    assert.match(r.out, /NOT confirmed off/);
  } finally {
    s.close();
  }
});

test('no answer at all counts as NOT confirmed off', async () => {
  const s = await server(() => false);
  const port = s.address().port;
  await new Promise((resolve) => s.close(resolve)); // nothing listens on that port now
  const r = await run(`http://127.0.0.1:${port}`);
  assert.equal(r.code, 1, r.out);
});

test('an answer that is not JSON is never accepted as off', async () => {
  const s = await server(() => 'html');
  try {
    const r = await run(url(s));
    assert.equal(r.code, 1, r.out);
  } finally {
    s.close();
  }
});
