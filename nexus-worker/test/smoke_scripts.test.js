import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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
