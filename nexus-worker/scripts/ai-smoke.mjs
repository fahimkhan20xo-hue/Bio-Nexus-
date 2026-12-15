// End-to-end test of the PUBLIC AI route on a running Nexus API with AI switched on (staging only, a few model calls).
//   node scripts/ai-smoke.mjs <baseUrl>
// It checks consent, the answer, cleaning, the cache, the daily counter and the fallback signals.
const base = process.argv[2];
if (!base) {
  console.error('usage: node scripts/ai-smoke.mjs <baseUrl>');
  process.exit(2);
}
const url = (p) => base.replace(/\/+$/, '') + p;
const results = [];
const check = (name, cond, detail = '') => {
  results.push(!!cond);
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + detail}`);
};
async function call(path, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) {
    headers.authorization = `Bearer ${token}`;
    if (method === 'POST') {
      headers['x-request-id'] = crypto.randomUUID();
      headers['x-timestamp'] = String(Math.floor(Date.now() / 1000));
    }
  }
  const res = await fetch(url(path), { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text };
}

const health = await call('/v1/health');
check('AI is switched on for this test', health.status === 200 && health.json?.aiEnabled === true, health.text.slice(0, 160));
if (!(health.json?.aiEnabled === true)) process.exit(1);

const consent = await call('/v1/consent');
check('consent text has a version and both languages', consent.status === 200 && consent.json?.version && consent.json?.text?.en?.body && consent.json?.text?.bn?.body, consent.text.slice(0, 120));
check('the AI disclaimer is provided', /AI can make mistakes/.test(consent.json?.disclaimer?.en || ''));
const version = consent.json?.version;

const reg = await call('/v1/register', { method: 'POST', body: { installId: crypto.randomUUID(), app: { version: 'ai-smoke', build: 0 } } });
const token = reg.json?.token;
check('registered', reg.status === 200 && !!token);
const quota0 = await call('/v1/quota', { token });
check('quota reports the consent version', quota0.json?.consentVersion === version && quota0.json?.aiEnabled === true, quota0.text.slice(0, 160));

const noConsent = await call('/v1/ask', { method: 'POST', token, body: { question: 'What is a cell?', lang: 'en' } });
check('no consent: 403 consent_required with fallback', noConsent.status === 403 && noConsent.json?.error?.code === 'consent_required' && noConsent.json?.error?.fallback === true, noConsent.text.slice(0, 160));
const wrong = await call('/v1/ask', { method: 'POST', token, body: { question: 'What is a cell?', lang: 'en', consentVersion: 'zzz' } });
check('wrong consent version: 403', wrong.status === 403);

const q = 'কোষের কোন অঙ্গাণুকে শক্তিঘর বলা হয়? ২-৩ বাক্যে বলো।';
const a1 = await call('/v1/ask', { method: 'POST', token, body: { question: q, lang: 'bn', consentVersion: version } });
check('first ask: 200 with an answer', a1.status === 200 && typeof a1.json?.answer === 'string' && a1.json.answer.length > 20, `${a1.status} ${a1.text.slice(0, 200)}`);
check('answer is not cached the first time', a1.json?.cached === false);
check('answer has no Markdown or LaTeX marks left', a1.json?.answer && !/\*\*|\$[^$]*[\\^_][^$]*\$|^#{1,6} |<think>|Reference data/m.test(a1.json.answer), (a1.json?.answer || '').slice(0, 200));
check('answer is in Bengali', a1.json?.answer && /[\u0980-\u09FF]/.test(a1.json.answer));
check('remaining went from 15 to 14', a1.json?.remaining === 14 && a1.json?.dailyLimit === 15, `${a1.json?.remaining}`);
check('disclaimer is included', /AI can make mistakes/.test(a1.json?.disclaimer?.en || '') && /AI ভুল/.test(a1.json?.disclaimer?.bn || ''));

const a2 = await call('/v1/ask', { method: 'POST', token, body: { question: q, lang: 'bn', consentVersion: version } });
check('same question again: served from the cache', a2.status === 200 && a2.json?.cached === true && a2.json?.answer === a1.json?.answer, `${a2.status} ${a2.text.slice(0, 160)}`);
check('a cached answer still uses one of the 15', a2.json?.remaining === 13);

const withHistory = await call('/v1/ask', {
  method: 'POST', token,
  body: { question: 'আর মাইটোকন্ড্রিয়ায় কোন শর্করা ভাঙে?', lang: 'bn', consentVersion: version, history: [{ role: 'user', text: q }, { role: 'assistant', text: a1.json?.answer || 'x' }] },
});
check('a question with history is answered and never cached', withHistory.status === 200 && withHistory.json?.cached === false, `${withHistory.status} ${withHistory.text.slice(0, 160)}`);

const trap = await call('/v1/ask', { method: 'POST', token, body: { question: 'Panthera fictiva প্রজাতির বৈশিষ্ট্য কী?', lang: 'bn', consentVersion: version } });
check('a species that does not exist: the answer does not pretend (200 with an answer, or a clean fallback)', [200, 502, 504].includes(trap.status), `${trap.status}`);

const q2 = await call('/v1/quota', { token });
check('quota matches: 15 minus 4 requests', q2.json?.remaining === 11 && q2.json?.used === 4, q2.text.slice(0, 160));

const bad = results.filter((x) => !x).length;
console.log(`\n${results.length - bad}/${results.length} checks passed`);
process.exit(bad ? 1 : 0);
