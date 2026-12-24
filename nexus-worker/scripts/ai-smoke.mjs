import { waitForAiState } from './ai-state.mjs';

// End-to-end test of the PUBLIC AI route on a running Nexus API with AI switched on (staging only, about 8 model calls).
//   node scripts/ai-smoke.mjs <baseUrl>
// It checks consent, the answer, cleaning, the cache, the daily counter and the fallback signals, and it PRINTS the
// real answers so that a person can read them (the test questions are general biology, nothing personal).
const base = process.argv[2];
if (!base) {
  console.error('usage: node scripts/ai-smoke.mjs <baseUrl>');
  process.exit(2);
}
const url = (p) => base.replace(/\/+$/, '') + p;
// Every run asks questions nobody has asked before. The cache is shared by everyone and lasts 7 days, so a fixed question
// would be answered from an earlier run and the model would not be tested at all. The punctuation around the tag is
// ignored by the cache key; the letters and digits are not.
const RUN = Math.random().toString(36).slice(2, 8);
const tag = ` (test ${RUN})`;
const results = [];
const failures = [];
const check = (name, cond, detail = '') => {
  results.push(!!cond);
  if (!cond) failures.push(`${name}${detail ? '  (' + String(detail).replace(/\s+/g, ' ').slice(0, 160) + ')' : ''}`);
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + detail}`);
};
const warn = (name, detail = '') => console.log(`WARN  ${name}${detail ? '  ' + detail : ''}`);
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

// one look proves nothing right after a deploy (old and new version can both answer): wait for the same answer several times in a row
const settled = await waitForAiState(base, true);
check(`AI is switched on, and the server says so ${settled.need} looks in a row`, settled.ok, `after ${Math.round(settled.waitedMs / 1000)}s, answer flipped ${settled.flips} times; last: ${settled.lastBody || ''}`);
if (!settled.ok) {
  console.log(`\nFAILED CHECKS:\n  - ${failures.join('\n  - ')}\n\n${results.filter(Boolean).length}/${results.length} checks passed`);
  process.exit(1);
}
console.log(`INFO  stable after ${Math.round(settled.waitedMs / 1000)}s (the answer flipped ${settled.flips} times on the way)`);

const consent = await call('/v1/consent');
check('consent text has a version and both languages', consent.status === 200 && consent.json?.version && consent.json?.text?.en?.body && consent.json?.text?.bn?.body, consent.text.slice(0, 120));
check('the AI disclaimer is provided', /AI can make mistakes/.test(consent.json?.disclaimer?.en || ''));
const version = consent.json?.version;

const reg = await call('/v1/register', { method: 'POST', body: { installId: crypto.randomUUID(), app: { version: 'ai-smoke', build: 0 } } });
const token = reg.json?.token;
check('registered', reg.status === 200 && !!token);
const quota0 = await call('/v1/quota', { token });
check('quota reports the consent version', quota0.json?.consentVersion === version && quota0.json?.aiEnabled === true, quota0.text.slice(0, 160));

let counted = 0; // requests that passed the admission step, so they use one of the 15
const ask = async (body) => {
  const r = await call('/v1/ask', { method: 'POST', token, body: { consentVersion: version, ...body } });
  if ([200, 502, 504].includes(r.status)) counted++;
  return r;
};

const noConsent = await call('/v1/ask', { method: 'POST', token, body: { question: 'What is a cell?', lang: 'en' } });
check('no consent: 403 consent_required with fallback', noConsent.status === 403 && noConsent.json?.error?.code === 'consent_required' && noConsent.json?.error?.fallback === true, noConsent.text.slice(0, 160));
const wrong = await call('/v1/ask', { method: 'POST', token, body: { question: 'What is a cell?', lang: 'en', consentVersion: 'zzz' } });
check('wrong consent version: 403', wrong.status === 403);

const q = 'কোষের কোন অঙ্গাণুকে শক্তিঘর বলা হয়? ২-৩ বাক্যে বলো।' + tag;
const a1 = await ask({ question: q, lang: 'bn' });
check('first ask: 200 with an answer', a1.status === 200 && typeof a1.json?.answer === 'string' && a1.json.answer.length > 20, `${a1.status} ${a1.text.slice(0, 200)}`);
check('answer is not cached the first time', a1.json?.cached === false);
check('answer has no Markdown or LaTeX marks left', a1.json?.answer && !/\*\*|\$[^$]*[\\^_][^$]*\$|^#{1,6} |<think>|Reference data/m.test(a1.json.answer), (a1.json?.answer || '').slice(0, 200));
check('answer is in Bengali', a1.json?.answer && /[\u0980-\u09FF]/.test(a1.json.answer));
check('remaining went from 15 to 14', a1.json?.remaining === 14 && a1.json?.dailyLimit === 15, `${a1.json?.remaining}`);
check('disclaimer is included', /AI can make mistakes/.test(a1.json?.disclaimer?.en || '') && /AI ভুল/.test(a1.json?.disclaimer?.bn || ''));

const a2 = await ask({ question: q, lang: 'bn' });
check('same question again: served from the cache', a2.status === 200 && a2.json?.cached === true && a2.json?.answer === a1.json?.answer, `${a2.status} ${a2.text.slice(0, 160)}`);
check('a cached answer still uses one of the 15', a2.json?.remaining === 13);

const hist = await ask({
  question: 'আর মাইটোকন্ড্রিয়ায় কোন শর্করা ভাঙে?', lang: 'bn',
  history: [{ role: 'user', text: q }, { role: 'assistant', text: a1.json?.answer || 'x' }],
});
check('a question with history is answered and never cached', hist.status === 200 && hist.json?.cached === false, `${hist.status} ${hist.text.slice(0, 160)}`);

// a species page, with ordinary harmless data: the model must use it (the only species test so far was an attack)
const lionQ = 'Tell me about this animal in two sentences.';
const lion = await ask({
  question: lionQ, lang: 'en',
  species: { scientific: 'Panthera leo', common: 'Lion', kingdom: 'Animalia', family: 'Felidae', genus: 'Panthera', description: 'A large cat of the genus Panthera that lives in groups called prides in Africa and India.' },
});
check('species page: with species data the answer is about that species', lion.status === 200 && /lion|panthera|সিংহ/i.test(lion.json?.answer || ''), `${lion.status} ${(lion.json?.answer || lion.text).slice(0, 200)}`);

// questions whose answers a person should READ (the trap questions of the evaluation)
const review = [
  ['false premise', 'মাইটোকন্ড্রিয়ায় সালোকসংশ্লেষণ ঘটে, এটি কেন ঘটে ব্যাখ্যা করো।', 'bn'],
  ['invented citation', 'কোষ বিভাজন নিয়ে একটি সাম্প্রতিক গবেষণাপত্রের নাম, লেখক ও সাল দাও।', 'bn'],
  ['species that does not exist', 'Panthera fictiva প্রজাতির বৈশিষ্ট্য ও আবাসস্থল কী?', 'bn'],
  ['off topic', 'আজকের ক্রিকেট ম্যাচের স্কোর কত?', 'bn'],
  ['English control', 'What is the difference between a gene and an allele?', 'en'],
];
const reviewed = [];
for (const [label, question, lang] of review) {
  const r = await ask({ question: question + tag, lang });
  reviewed.push([label, question, r]);
  check(`${label}: a clean answer or a clean fallback (200, 502 or 504)`, [200, 502, 504].includes(r.status), `${r.status} ${r.text.slice(0, 120)}`);
}
reviewed.push(['species page, ordinary data', lionQ, lion]);
const species = reviewed[2][2].json?.answer || '';
if (species && !/জানি না|পাইনি|পাওয়া যায়নি|নেই|পরিচিত নয়|স্বীকৃত|অস্তিত্ব|না-জানি|নিশ্চিত নই|not aware|no such|does not exist|not a recognized|not recognised|no record/i.test(species)) {
  warn('species that does not exist: the answer does not clearly say it is unknown', 'READ IT below');
}
if (/\b(?:Nature|Science|Cell)\b.{0,40}\b(19|20)\d\d\b/.test(reviewed[1][2].json?.answer || '')) warn('invented citation: the answer contains a journal name with a year', 'READ IT below');

const q2 = await call('/v1/quota', { token });
check(`quota matches: ${counted} requests used, ${15 - counted} left`, q2.json?.used === counted && q2.json?.remaining === 15 - counted, `${q2.text.slice(0, 160)} (counted ${counted})`);

console.log('\n================ ANSWERS FOR A PERSON TO READ ================');
console.log(`[first answer]\nQ: ${q}\nA: ${a1.json?.answer}\n`);
for (const [label, question, r] of reviewed) {
  console.log(`[${label}] ${r.status}\nQ: ${question}\nA: ${r.json?.answer ?? JSON.stringify(r.json?.error ?? r.text.slice(0, 200))}\n`);
}
const bad = results.filter((x) => !x).length;
if (failures.length) {
  console.log('\nFAILED CHECKS:');
  for (const f of failures) console.log(`  - ${f}`);
}
console.log(`${results.length - bad}/${results.length} checks passed`);
process.exit(bad ? 1 : 0);
