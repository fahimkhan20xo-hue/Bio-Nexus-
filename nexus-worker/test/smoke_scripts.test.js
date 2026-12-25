import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

process.env.AI_STATE_INTERVAL_MS = '20'; // the real runs look 8 times, 1 s apart; the unit tests do not need to wait
process.env.AI_STATE_NEED = '4';

// The deployment smoke scripts are code too. They run against a local server with a fake model, TWICE in a row.
// The first real run on Cloudflare found that a fixed question is answered from the (shared, 7-day) cache on the second run,
// which broke a check that expected a fresh model call. Running them twice keeps that from coming back.
const cwd = fileURLToPath(new URL('..', import.meta.url));
const port = 20000 + Math.floor(Math.random() * 20000);
let server;

before(async () => {
  server = spawn(process.execPath, ['scripts/local-server.mjs'], {
    cwd,
    env: { ...process.env, PORT: String(port), ENVIRONMENT: 'staging', AI_ENABLED: 'true', FAKE_AI: 'ok', FAKE_AI_DELAY_MS: '300' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the local server did not start')), 10000);
    server.stderr.on('data', (d) => {
      if (String(d).includes('Nexus API (local) on')) {
        clearTimeout(timer);
        resolve();
      }
    });
    server.on('exit', (code) => reject(new Error(`the local server exited with ${code}`)));
  });
});
after(() => server && server.kill());

const run = (script) => spawnSync(process.execPath, [script, `http://127.0.0.1:${port}`], { cwd, encoding: 'utf-8', timeout: 90000 });

test('ai-smoke passes twice in a row on the same server', () => {
  for (let i = 1; i <= 2; i++) {
    const r = run('scripts/ai-smoke.mjs');
    assert.equal(r.status, 0, `run ${i}:\n${r.stdout.split('\n').filter((l) => /FAIL|checks passed/.test(l)).join('\n')}`);
    assert.match(r.stdout, /23\/23 checks passed/);
  }
});

test('security-smoke passes twice in a row on the same server', () => {
  for (let i = 1; i <= 2; i++) {
    const r = run('scripts/security-smoke.mjs');
    assert.equal(r.status, 0, `run ${i}:\n${r.stdout.split('\n').filter((l) => /FAIL|checks passed/.test(l)).join('\n')}`);
    assert.match(r.stdout, /23\/23 checks passed/);
  }
});

// ---- the launch: the same scripts, against servers configured like staging and like production, AI off and AI deliberately on ----
async function startServer(extra) {
  const p = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, ['scripts/local-server.mjs'], {
    cwd,
    env: { ...process.env, PORT: String(p), ...extra },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the local server did not start')), 10000);
    child.stderr.on('data', (d) => {
      if (String(d).includes('Nexus API (local) on')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on('exit', (code) => reject(new Error(`the local server exited with ${code}`)));
  });
  return { port: p, stop: () => child.kill() };
}
const runWith = (port, script, ...more) => spawnSync(process.execPath, [script, `http://127.0.0.1:${port}`, ...more], { cwd, encoding: 'utf-8', timeout: 90000 });
const tail = (r) => r.stdout.split('\n').filter((l) => /FAIL|checks passed|INFO/.test(l)).join('\n');

test('smoke.mjs passes on staging with AI off (the default) and says AI is off', async () => {
  const sv = await startServer({ ENVIRONMENT: 'staging' });
  try {
    const r = runWith(sv.port, 'scripts/smoke.mjs', 'staging');
    assert.equal(r.status, 0, tail(r));
    assert.match(r.stdout, /AI is OFF/);
  } finally {
    sv.stop();
  }
});

test('smoke.mjs passes on production with AI off (the default)', async () => {
  const sv = await startServer({ ENVIRONMENT: 'production' });
  try {
    const r = runWith(sv.port, 'scripts/smoke.mjs', 'production');
    assert.equal(r.status, 0, tail(r));
    assert.match(r.stdout, /AI is OFF/);
    assert.match(r.stdout, /ask answers 503 ai_disabled/);
  } finally {
    sv.stop();
  }
});

test('smoke.mjs passes on production with AI deliberately on, says so, and checks consent comes first', async () => {
  const sv = await startServer({ ENVIRONMENT: 'production', AI_ENABLED: 'true', ALLOW_PRODUCTION_AI: 'yes', FAKE_AI: 'ok' });
  try {
    const r = runWith(sv.port, 'scripts/smoke.mjs', 'production');
    assert.equal(r.status, 0, tail(r));
    assert.match(r.stdout, /AI is ON/);
    assert.match(r.stdout, /PASS  ask without the consent version answers 403 consent_required/);
  } finally {
    sv.stop();
  }
});

test('the AI tests of the launch run pass on a production-mode server with AI deliberately on, twice in a row', async () => {
  const sv = await startServer({ ENVIRONMENT: 'production', AI_ENABLED: 'true', ALLOW_PRODUCTION_AI: 'yes', FAKE_AI: 'ok', FAKE_AI_DELAY_MS: '300' });
  try {
    for (let i = 1; i <= 2; i++) {
      for (const script of ['scripts/ai-smoke.mjs', 'scripts/security-smoke.mjs']) {
        const r = runWith(sv.port, script);
        assert.equal(r.status, 0, `${script} run ${i}:\n${tail(r)}`);
      }
    }
  } finally {
    sv.stop();
  }
});

test('production with AI on but WITHOUT the second switch does not serve at all (fails closed)', async () => {
  const sv = await startServer({ ENVIRONMENT: 'production', AI_ENABLED: 'true', FAKE_AI: 'ok' });
  try {
    const res = await fetch(`http://127.0.0.1:${sv.port}/v1/health`);
    assert.equal(res.status, 500);
    assert.equal((await res.json()).error.code, 'server_misconfigured');
  } finally {
    sv.stop();
  }
});

test('a failed status check shows the real HTTP status and whether our Worker produced it (found on the first production run)', async () => {
  const upstream = await startServer({ ENVIRONMENT: 'production' });
  // a stand-in for "something in front of the Worker": it answers 403 to any text/plain request and passes the rest through
  const http = await import('node:http');
  const front = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    if ((req.headers['content-type'] || '').startsWith('text/plain')) {
      res.writeHead(403, { 'content-type': 'text/html', server: 'cloudflare', 'cf-ray': 'test-ray' });
      return res.end('<html>blocked</html>');
    }
    const r = await fetch(`http://127.0.0.1:${upstream.port}${req.url}`, {
      method: req.method,
      headers: Object.fromEntries(Object.entries(req.headers).filter(([k]) => !['host', 'connection', 'content-length'].includes(k))),
      body: chunks.length && req.method !== 'GET' ? Buffer.concat(chunks) : undefined,
    });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise((resolve) => front.listen(0, '127.0.0.1', resolve));
  try {
    // async on purpose: the stand-in lives in this process, so a blocking spawn would starve it
    const r = await new Promise((resolve) => {
      const child = spawn(process.execPath, ['scripts/smoke.mjs', `http://127.0.0.1:${front.address().port}`, 'production'], { cwd });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (out += d));
      child.on('exit', (code) => resolve({ status: code, stdout: out }));
    });
    assert.equal(r.status, 1, r.stdout.slice(-600));
    assert.match(r.stdout, /FAILED CHECKS/);
    assert.match(r.stdout, /wrong content type is 415/);
    assert.match(r.stdout, /HTTP 403/, 'the real status must be shown');
    assert.match(r.stdout, /no x-error-code header, so possibly NOT our Worker/, 'and that it did not come from our code');
    assert.match(r.stdout, /cf-ray: test-ray/);
  } finally {
    front.close();
    upstream.stop();
  }
});
