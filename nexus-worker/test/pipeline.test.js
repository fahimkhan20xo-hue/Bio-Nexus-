import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/app.js';
import { sanitizeAnswer, stripLatex, cutPromptLeak } from '../src/sanitize.js';
import { cacheKey, isCacheable, normalizeQuestion } from '../src/cache.js';
import { dayOf } from '../src/store.js';
import { makeEnv, makeStore, req, signed, uuid4 } from './helpers.js';

const GEMMA = '@cf/google/gemma-4-26b-a4b-it';
const T0 = Date.UTC(2026, 11, 8, 12, 0, 0);
const GOOD = 'মাইটোকন্ড্রিয়া কোষের শক্তিঘর, কারণ এটি কোষীয় শ্বসনের মাধ্যমে ATP তৈরি করে।';
const chat = (text, finish = 'stop', usage = { prompt_tokens: 330, completion_tokens: 200 }) => ({ choices: [{ message: { content: text }, finish_reason: finish }], usage });

function aiEnv(overrides = {}, aiFn) {
  const calls = [];
  const env = makeEnv({
    AI_ENABLED: 'true',
    AI: { run: async (m, i) => { calls.push({ m, i }); return aiFn ? aiFn(m, i) : chat(GOOD); } },
    REG_PER_IP_DAY: '1000',
    IP_REQ_PER_MIN: '100000',
    ...overrides,
  });
  env._calls = calls;
  return env;
}

async function register(env, ip = '203.0.113.7', t = T0) {
  const res = await handle(req('/v1/register', { method: 'POST', body: { installId: uuid4() }, ip }), env, { now: () => t });
  return (await res.json()).token;
}

async function ask(env, token, body, { t = T0, rid, ip = '203.0.113.7', consent = '1' } = {}) {
  const headers = signed(token, t, rid ? { 'x-request-id': rid } : {});
  const b = consent === null ? body : { consentVersion: consent, ...body };
  const res = await handle(req('/v1/ask', { method: 'POST', body: b, headers, ip }), env, { now: () => t });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json, res };
}

const budget = (env) => env._store._rows('SELECT used, reserved FROM budget')[0] || { used: 0, reserved: 0 };

// ================= the answer cleaner (the failures seen in the real evaluation) =================

test('sanitize: raw LaTeX from the evaluation becomes plain text', () => {
  assert.equal(stripLatex('জিনোটাইপ $I^A i$ ও $I^B I^B$'), 'জিনোটাইপ Iᴬ i ও Iᴮ Iᴮ');
  assert.equal(stripLatex('$CO_2 \\to$ গ্লুকোজ'), 'CO₂ → গ্লুকোজ');
  assert.equal(stripLatex('দাম $5 আর $10'), 'দাম $5 আর $10'); // not math: untouched
  assert.equal(stripLatex('$x^{q}$'), 'x^{q}'); // a letter with no small form stays as written
});

test('sanitize: Markdown marks, bullets and headings', () => {
  const out = sanitizeAnswer('## শিরোনাম\n**মাইটোকন্ড্রিয়া** শক্তি দেয়।\n\n* প্রথম\n- দ্বিতীয়\n*ইটালিক* লেখা').text;
  assert.equal(out, 'শিরোনাম\nমাইটোকন্ড্রিয়া শক্তি দেয়।\n\n• প্রথম\n• দ্বিতীয়\nইটালিক লেখা');
});

test('sanitize: the "Reference data" block GLM invented is cut (a prompt leak)', () => {
  const r = sanitizeAnswer('আমি নির্দিষ্ট কোনো গবেষণাপত্র মনে রাখি না। **Reference data:** * Mitosis: A ty...');
  assert.equal(r.text, 'আমি নির্দিষ্ট কোনো গবেষণাপত্র মনে রাখি না।');
  assert.equal(r.leak, true);
  assert.equal(cutPromptLeak('You are Nexus, the study companion').text, '');
  assert.equal(sanitizeAnswer('Reference data: only this').text, '');
});

test('sanitize: hidden thinking tags are removed', () => {
  assert.equal(sanitizeAnswer('<think>secret</think>উত্তর।').text, 'উত্তর।');
  assert.equal(sanitizeAnswer('<think>never closed').text, '');
});

test('sanitize: an answer cut off by the limit ends at a finished sentence', () => {
  const r = sanitizeAnswer('প্রথম বাক্য এখানে শেষ হয়। দ্বিতীয় বাক্যটিও পূর্ণ। তৃতীয় বাক্যটি মাঝপথে', { finish: 'length' });
  assert.equal(r.text, 'প্রথম বাক্য এখানে শেষ হয়। দ্বিতীয় বাক্যটিও পূর্ণ।');
  assert.equal(r.cut, true);
  assert.equal(sanitizeAnswer('x'.repeat(3000), { maxChars: 2000 }).text.length <= 2000, true);
});

test('sanitize: ordinary Bengali and English text is left alone', () => {
  const t = 'কোষ হলো জীবনের একক। A cell is the basic unit of life (কোষ).';
  assert.equal(sanitizeAnswer(t).text, t);
});

// ================= the cache key =================

test('cache key: harmless differences give the same key, real differences do not', async () => {
  const base = { model: GEMMA, variant: 'kwargs_off', promptVersion: 'p1', cacheVersion: '1', lang: 'en', question: 'What is a cell?' };
  const k = await cacheKey(base);
  assert.equal(k.length, 64);
  assert.equal(await cacheKey({ ...base, question: '  what is   a CELL ' }), k);
  assert.equal(await cacheKey({ ...base, question: 'What is a cell' }), k);
  for (const change of [{ model: 'x' }, { variant: 'plain' }, { promptVersion: 'p2' }, { cacheVersion: '2' }, { lang: 'bn' }, { question: 'What is a gene?' }]) {
    assert.notEqual(await cacheKey({ ...base, ...change }), k, JSON.stringify(change));
  }
  assert.equal(normalizeQuestion('কোষ কী?'), 'কোষ কী');
});

test('only a plain question is cacheable: never history, never species text', () => {
  assert.equal(isCacheable({ question: 'What is a cell?', history: [], species: null }), true);
  assert.equal(isCacheable({ question: 'What is a cell?', history: [{ role: 'user', text: 'a' }], species: null }), false);
  assert.equal(isCacheable({ question: 'tell me about it', history: [], species: { scientific: 'Panthera leo' } }), false);
  assert.equal(isCacheable({ question: 'x', history: [], species: null }), false);
  assert.equal(isCacheable({ question: 'a '.repeat(200), history: [], species: null }), false);
});

// ================= the cache in storage =================

test('cache store: put, hit, expiry, row cap, bad input', () => {
  const { store } = makeStore();
  const cfg = { cacheTtlSec: 100, cacheMaxRows: 50, ipReqPerMin: 1000, aiPerIpDay: 1000, reservationTtlSec: 90, maxInflight: 1, ridTtlSec: 900, dailyBudget: 1000, maxUnits: 120, plans: { free: { daily: 15, softPct: 0.8 } } };
  const key = 'a'.repeat(64);
  assert.equal(store.cachePut({ key, answer: GOOD, lang: 'bn', now: T0, cfg }).ok, true);
  const admit = (now, k = key) => store.admit({ iid: 'i1', ipHash: 'p', rid: crypto.randomUUID(), now, units: 40, cfg, cacheKey: k });
  const hit = admit(T0 + 1000);
  assert.equal(hit.cached, true);
  assert.equal(hit.answer, GOOD);
  assert.equal(hit.remaining, 14);
  assert.equal(store._rows('SELECT hits FROM ai_cache')[0].hits, 1);
  assert.equal(admit(T0 + 200_000).cached, undefined, 'expired after the TTL: a miss, so a fresh reservation');
  for (const bad of [{ key: 'short', answer: GOOD }, { key, answer: 'too short' }, { key, answer: 'x'.repeat(4001) }]) {
    assert.equal(store.cachePut({ ...bad, lang: 'en', now: T0, cfg }).code, 'cache_rejected');
  }
  for (let i = 0; i < 80; i++) store.cachePut({ key: String(i).padStart(64, '0'), answer: GOOD, lang: 'bn', now: T0 + i, cfg });
  assert.ok(store._rows('SELECT COUNT(*) AS n FROM ai_cache')[0].n <= 50);
  store.cleanup(T0 + 10 * 86_400_000, { ...cfg });
  assert.equal(store._rows('SELECT COUNT(*) AS n FROM ai_cache')[0].n, 0);
});

// ================= the public ask route =================

test('ask: AI off means nothing is sent anywhere, and a cached answer is NOT served either', async () => {
  const env = aiEnv({ AI_ENABLED: 'false' });
  const token = await register(env);
  const k = await cacheKey({ model: GEMMA, variant: 'kwargs_off', promptVersion: 'p1', cacheVersion: '1', lang: 'en', question: 'What is a cell?' });
  env._store.cachePut({ key: k, answer: GOOD, lang: 'en', now: T0, cfg: { cacheMaxRows: 100 } });
  const r = await ask(env, token, { question: 'What is a cell?' });
  assert.equal(r.status, 503);
  assert.equal(r.body.error.code, 'ai_disabled');
  assert.equal(r.body.error.fallback, true);
  assert.equal(env._calls.length, 0);
});

test('consent: no AI request is accepted without the current consent version', async () => {
  const env = aiEnv();
  const token = await register(env);
  for (const consent of [null, '0', '2']) {
    const r = await ask(env, token, { question: 'What is a cell?' }, { consent });
    assert.equal(r.status, 403, `consent ${consent}`);
    assert.equal(r.body.error.code, 'consent_required');
    assert.equal(r.body.error.fallback, true);
  }
  assert.equal(env._calls.length, 0);
  assert.equal(budget(env).used, 0);
  const q = await handle(req('/v1/quota', { headers: { authorization: `Bearer ${token}` } }), env, { now: () => T0 });
  assert.equal((await q.json()).remaining, 15, 'a refused request costs the installation nothing');
  const bumped = aiEnv({ CONSENT_VERSION: '2' });
  const t2 = await register(bumped);
  assert.equal((await ask(bumped, t2, { question: 'hi there' }, { consent: '1' })).status, 403, 'a changed policy asks everyone again');
  assert.equal((await ask(bumped, t2, { question: 'hi there' }, { consent: '2' })).status, 200);
});

test('consent text endpoint: version, both languages, and the AI disclaimer', async () => {
  const env = aiEnv();
  const res = await handle(req('/v1/consent'), env, { now: () => T0 });
  const b = await res.json();
  assert.equal(res.status, 200);
  assert.equal(b.version, '1');
  assert.match(b.text.en.body, /Cloudflare/);
  assert.match(b.text.en.body, /personal information/);
  assert.match(b.text.en.body, /without AI/);
  assert.match(b.text.bn.body, /ব্যক্তিগত তথ্য/);
  assert.match(b.disclaimer.en, /AI can make mistakes/);
  assert.match(b.disclaimer.bn, /AI ভুল করতে পারে/);
});

test('ask: a good answer is cleaned, charged at its real cost, and sent to the model with Gemma thinking OFF', async () => {
  const env = aiEnv({}, () => chat('**মাইটোকন্ড্রিয়া** ATP তৈরি করে।\n* ক্রেবস চক্র\n* জিনোটাইপ $I^A i$'));
  const token = await register(env);
  const r = await ask(env, token, { question: 'কোষের শক্তিঘর কোনটি?', lang: 'bn' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.answer, 'মাইটোকন্ড্রিয়া ATP তৈরি করে।\n• ক্রেবস চক্র\n• জিনোটাইপ Iᴬ i');
  assert.equal(r.body.cached, false);
  assert.equal(r.body.truncated, false);
  assert.equal(r.body.remaining, 14);
  assert.equal(r.body.dailyLimit, 15);
  assert.match(r.body.disclaimer.en, /AI can make mistakes/);
  assert.equal(env._calls.length, 1);
  assert.equal(env._calls[0].m, GEMMA);
  assert.deepEqual(env._calls[0].i.chat_template_kwargs, { enable_thinking: false });
  assert.equal(env._calls[0].i.max_completion_tokens, 600);
  assert.equal(env._calls[0].i.max_tokens, undefined);
  assert.equal(budget(env).used, 9); // 330 in x 9091 + 200 out x 27273 = 8.5 -> 9 neurons
  assert.equal(budget(env).reserved, 0);
});

test('cache: the same plain question is answered without the model, and still counts against the daily limit', async () => {
  const env = aiEnv();
  const token = await register(env);
  assert.equal((await ask(env, token, { question: 'What is a cell?', lang: 'en' })).body.cached, false);
  const hit = await ask(env, token, { question: '  what is a CELL ', lang: 'en' });
  assert.equal(hit.status, 200);
  assert.equal(hit.body.cached, true);
  assert.equal(hit.body.answer, GOOD);
  assert.equal(hit.body.remaining, 13, 'a cached answer still uses one of the 15');
  assert.equal(env._calls.length, 1, 'the model was not called again');
  assert.equal(budget(env).used, 9, 'and no budget was spent');
  assert.equal((await ask(env, token, { question: 'What is a cell?', lang: 'bn' })).body.cached, false, 'another language is another key');
  assert.equal(env._calls.length, 2);
});

test('cache cannot be used to get round the limits: replay, per-installation cap and per-IP cap all still apply', async () => {
  const env = aiEnv({ AI_PER_IP_DAY: '1000' });
  const token = await register(env);
  await ask(env, token, { question: 'What is a cell?' });
  const rid = uuid4();
  assert.equal((await ask(env, token, { question: 'What is a cell?' }, { rid })).body.cached, true);
  assert.equal((await ask(env, token, { question: 'What is a cell?' }, { rid })).status, 409, 'replay of a cached request');
  let last;
  for (let i = 0; i < 20; i++) {
    last = await ask(env, token, { question: 'What is a cell?' });
    if (last.status !== 200) break;
  }
  assert.equal(last.status, 429);
  assert.equal(last.body.error.code, 'daily_limit_reached');
  const env2 = aiEnv({ AI_PER_IP_DAY: '3' });
  const t2 = await register(env2);
  await ask(env2, t2, { question: 'What is a cell?' });
  await ask(env2, t2, { question: 'What is a cell?' });
  await ask(env2, t2, { question: 'What is a cell?' });
  const fourth = await ask(env2, t2, { question: 'What is a cell?' });
  assert.equal(fourth.status, 429);
  assert.equal(fourth.body.error.code, 'rate_limited');
});

test('cache: history or species text means no cache at all (nothing user-specific is ever stored or served)', async () => {
  const env = aiEnv();
  const token = await register(env);
  const hist = { question: 'And the next step?', history: [{ role: 'user', text: 'What is a cell?' }] };
  const spec = { question: 'Tell me about it', species: { scientific: 'Panthera leo', description: 'A big cat.' } };
  for (const b of [hist, hist, spec, spec]) assert.equal((await ask(env, token, b)).body.cached, false);
  assert.equal(env._calls.length, 4);
  assert.equal(env._store._rows('SELECT COUNT(*) AS n FROM ai_cache')[0].n, 0);
});

test('cache: an incomplete or prompt-leaking answer is never cached', async () => {
  const cut = aiEnv({}, () => chat('এটি একটি পূর্ণ বাক্য। এটি অসম্পূর্ণ', 'length'));
  const token = await register(cut);
  const r = await ask(cut, token, { question: 'What is a cell?' });
  assert.equal(r.status, 200);
  assert.equal(r.body.truncated, true);
  assert.equal(r.body.answer, 'এটি একটি পূর্ণ বাক্য।');
  assert.equal(cut._store._rows('SELECT COUNT(*) AS n FROM ai_cache')[0].n, 0);
  const leak = aiEnv({}, () => chat('এটি একটি দীর্ঘ এবং ভালো উত্তর, যা কোষ নিয়ে। **Reference data:** Scientific name: X'));
  const t2 = await register(leak);
  const l = await ask(leak, t2, { question: 'What is a cell?' });
  assert.equal(l.body.answer, 'এটি একটি দীর্ঘ এবং ভালো উত্তর, যা কোষ নিয়ে।');
  assert.equal(leak._store._rows('SELECT COUNT(*) AS n FROM ai_cache')[0].n, 0);
});

test('cache: a cached answer is still served when the budget is used up, but a new question is refused', async () => {
  const env = aiEnv();
  const token = await register(env);
  await ask(env, token, { question: 'What is a cell?' });
  env._store._run('INSERT OR REPLACE INTO budget(day, used, reserved) VALUES(?, 99999, 0)', dayOf(T0));
  const hit = await ask(env, token, { question: 'What is a cell?' });
  assert.equal(hit.status, 200);
  assert.equal(hit.body.cached, true);
  const fresh = await ask(env, token, { question: 'What is DNA?' });
  assert.equal(fresh.status, 503);
  assert.equal(fresh.body.error.code, 'ai_unavailable');
  assert.equal(env._calls.length, 1);
});

test('timeout: after 15 s (here the minimum, 3 s) the app is told to use the offline Nexus, and the call is charged as uncertain', async () => {
  const env = aiEnv({ AI_ANSWER_TIMEOUT_MS: '3000' }, () => new Promise(() => {}));
  const token = await register(env);
  const r = await ask(env, token, { question: 'What is a cell?' });
  assert.equal(r.status, 504);
  assert.equal(r.body.error.code, 'ai_timeout');
  assert.equal(r.body.error.fallback, true);
  assert.ok(Number(r.res.headers.get('retry-after')) >= 1);
  assert.equal(budget(env).used, 80);
  assert.equal(budget(env).reserved, 0);
  assert.equal(env._store._rows('SELECT COUNT(*) AS n FROM ai_cache')[0].n, 0);
});

test('config: the answer timeout defaults to 15 seconds', async () => {
  const { loadConfig } = await import('../src/config.js');
  const c = loadConfig(aiEnv());
  assert.equal(c.aiAnswerTimeoutMs, 15000);
  assert.equal(c.aiModel, GEMMA);
  assert.equal(c.aiVariant, 'kwargs_off');
});

test('a model failure: offline fallback, uncertain charge, and no internal detail in the answer', async () => {
  const env = aiEnv({}, () => { throw new Error('GPU 0xDEAD exploded'); });
  const token = await register(env);
  const r = await ask(env, token, { question: 'What is a cell?' });
  assert.equal(r.status, 502);
  assert.equal(r.body.error.code, 'ai_failed');
  assert.equal(r.body.error.fallback, true);
  assert.doesNotMatch(JSON.stringify(r.body), /GPU|0xDEAD/);
  assert.equal(budget(env).used, 80);
});

test('an empty or entirely leaked answer is an error with a fallback; it is charged what it really cost', async () => {
  const empty = aiEnv({}, () => ({ choices: [{ message: { content: null, reasoning_content: 'x'.repeat(900) }, finish_reason: 'length' }], usage: { prompt_tokens: 316, completion_tokens: 600 } }));
  let token = await register(empty);
  let r = await ask(empty, token, { question: 'What is a cell?' });
  assert.equal(r.status, 502);
  assert.equal(r.body.error.code, 'empty_answer');
  assert.equal(r.body.error.fallback, true);
  assert.ok(budget(empty).used >= 1 && budget(empty).used < 80);
  const leaked = aiEnv({}, () => chat('Reference data: Scientific name: X'));
  token = await register(leaked);
  r = await ask(leaked, token, { question: 'What is a cell?' });
  assert.equal(r.body.error.code, 'unsafe_answer');
});

test('production: AI cannot be switched on by accident, and has no model to call even if it is', async () => {
  const a = aiEnv({ ENVIRONMENT: 'production' });
  const res = await handle(req('/v1/health'), a, { now: () => T0 });
  assert.equal(res.status, 500);
  assert.equal((await res.json()).error.code, 'server_misconfigured');
  const b = aiEnv({ ENVIRONMENT: 'production', ALLOW_PRODUCTION_AI: 'yes', AI: undefined });
  const token = await register(b);
  const r = await ask(b, token, { question: 'What is a cell?' });
  assert.equal(r.status, 502);
  assert.equal(budget(b).used, 0, 'a call that never started is not charged');
  assert.equal(budget(b).reserved, 0);
});

test('config: AI_MODEL and AI_VARIANT are checked (no unknown, no retired model)', async () => {
  for (const bad of [{ AI_MODEL: '@cf/qwen/qwen3-30b-a3b-fp8' }, { AI_MODEL: '@cf/some/unpriced' }, { AI_VARIANT: 'nonsense' }, { CONSENT_VERSION: 'a b' }]) {
    const res = await handle(req('/v1/health'), aiEnv(bad), { now: () => T0 });
    assert.equal(res.status, 500, JSON.stringify(bad));
  }
});

test('concurrency: 20 parallel questions from one installation, exactly one reaches the model', async () => {
  const env = aiEnv({}, () => new Promise((r) => setTimeout(() => r(chat(GOOD)), 30)));
  const token = await register(env);
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => ask(env, token, { question: `question number ${i}` })));
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  assert.ok(results.filter((r) => r.status !== 200).every((r) => r.body.error.code === 'too_many_concurrent'));
  assert.equal(env._calls.length, 1);
});

test('privacy: neither the question, the answer nor the history ever appears in a log line', async () => {
  const lines = [];
  const original = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  try {
    const env = aiEnv({}, () => chat('SECRET-ANSWER-TEXT is a long enough answer for the cache to keep it'));
    const token = await register(env);
    await ask(env, token, { question: 'SECRET-QUESTION-TEXT', history: [{ role: 'user', text: 'SECRET-HISTORY-TEXT' }] });
    await ask(env, token, { question: 'SECRET-QUESTION-TEXT-2' });
    await ask(env, token, { question: 'SECRET-QUESTION-TEXT-2' });
    const all = lines.join('\n');
    assert.ok(lines.length >= 3);
    assert.doesNotMatch(all, /SECRET-(QUESTION|ANSWER|HISTORY)/);
  } finally {
    console.log = original;
  }
});

test('the cache stores only a hash and the answer, never the question text', async () => {
  const env = aiEnv();
  const token = await register(env);
  await ask(env, token, { question: 'SECRET-QUESTION-IN-STORAGE?' });
  const dump = JSON.stringify(env._store._rows('SELECT * FROM ai_cache'));
  assert.doesNotMatch(dump, /SECRET-QUESTION-IN-STORAGE/);
  assert.match(dump, /"key":"[0-9a-f]{64}"/);
});

test('species page: the model receives the species data in the same message as the question (regression of the real finding)', async () => {
  const env = aiEnv();
  const token = await register(env);
  const r = await ask(env, token, {
    question: 'Tell me about this animal in two sentences.',
    lang: 'en',
    species: { scientific: 'Panthera leo', common: 'Lion', description: 'A large cat that lives in prides.' },
  });
  assert.equal(r.status, 200);
  const msgs = env._calls[0].i.messages;
  assert.doesNotMatch(msgs[0].content, /Panthera|Lion/);
  assert.match(msgs.at(-1).content, /Common name: Lion/);
  assert.match(msgs.at(-1).content, /Question: Tell me about this animal in two sentences\./);
});

test('sanitize: an ordinary sentence that says "reference data" is NOT cut; a copied scaffold still is', () => {
  const t = 'Based on the reference data provided, the lion lives in groups called prides.';
  assert.equal(sanitizeAnswer(t).text, t);
  assert.equal(sanitizeAnswer('বাক্য একটি। Species page data: Scientific name: X').text, 'বাক্য একটি।');
  assert.equal(sanitizeAnswer('বাক্য একটি। The user is looking at this species page in the app.').text, 'বাক্য একটি।');
  assert.equal(sanitizeAnswer('বাক্য একটি। **Reference data:** more').text, 'বাক্য একটি।');
});

test('sanitize: lone variables between dollar signs (seen on the phone: $g$, $n$, $N$) lose the dollar signs, prices stay', () => {
  assert.equal(sanitizeAnswer('দ্বিগুণ হওয়ার সময়কাল ($g$): ২০ মিনিট। কতবার ($n$)? $N$ হলো চূড়ান্ত সংখ্যা।').text, 'দ্বিগুণ হওয়ার সময়কাল (g): ২০ মিনিট। কতবার (n)? N হলো চূড়ান্ত সংখ্যা।');
  assert.equal(sanitizeAnswer('$N_0$ হলো শুরুর সংখ্যা এবং $2^n$').text, 'N₀ হলো শুরুর সংখ্যা এবং 2ⁿ');
  assert.equal(sanitizeAnswer('It costs $5 and then $10 more.').text, 'It costs $5 and then $10 more.');
});

test('sanitize: a Markdown table is left alone for the app to draw', () => {
  const table = '| বৈশিষ্ট্য | সিংহ |\n| :--- | :--- |\n| জগৎ | Animalia |';
  assert.equal(sanitizeAnswer(table).text, table);
});
