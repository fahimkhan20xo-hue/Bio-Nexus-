// The key of a cached answer. Only a plain question with no history and no species text may be cached,
// so a cached answer never contains anything about a particular user or screen.

export const CACHE_MAX_QUESTION_CHARS = 300;

export function normalizeQuestion(q) {
  return String(q)
    .normalize('NFC')
    .toLowerCase()
    .replace(/[?!।.,;:'"“”‘’()\[\]\-–—]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isCacheable(body) {
  if (body.history && body.history.length) return false;
  if (body.species) return false;
  const n = normalizeQuestion(body.question);
  return n.length >= 3 && n.length <= CACHE_MAX_QUESTION_CHARS;
}

/** SHA-256 of everything that changes the answer: model, variant, prompt version, cache version, language, question. */
export async function cacheKey({ model, variant, promptVersion, cacheVersion, lang, question }) {
  const data = new TextEncoder().encode([model, variant, promptVersion, cacheVersion, lang, normalizeQuestion(question)].join('|'));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}
