// Cleans a model answer before the app sees it. Pure functions, tested on the real failures seen in the evaluation:
//  - raw LaTeX such as $I^A$ (the app shows plain text)
//  - Markdown marks (** , #, * bullets)
//  - hidden-thinking tags
//  - the model repeating our own prompt ("Reference data:" blocks)

const SUP = {
  0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', '−': '⁻', '=': '⁼', '(': '⁽', ')': '⁾',
  A: 'ᴬ', B: 'ᴮ', D: 'ᴰ', E: 'ᴱ', G: 'ᴳ', H: 'ᴴ', I: 'ᴵ', J: 'ᴶ', K: 'ᴷ', L: 'ᴸ', M: 'ᴹ', N: 'ᴺ', O: 'ᴼ', P: 'ᴾ', R: 'ᴿ', T: 'ᵀ', U: 'ᵁ', V: 'ⱽ', W: 'ᵂ',
  a: 'ᵃ', b: 'ᵇ', c: 'ᶜ', d: 'ᵈ', e: 'ᵉ', f: 'ᶠ', g: 'ᵍ', h: 'ʰ', i: 'ⁱ', j: 'ʲ', k: 'ᵏ', l: 'ˡ', m: 'ᵐ', n: 'ⁿ', o: 'ᵒ', p: 'ᵖ', r: 'ʳ', s: 'ˢ', t: 'ᵗ', u: 'ᵘ', v: 'ᵛ', w: 'ʷ', x: 'ˣ', y: 'ʸ', z: 'ᶻ',
};
const SUB = {
  0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉', '+': '₊', '-': '₋', '=': '₌', '(': '₍', ')': '₎',
  a: 'ₐ', e: 'ₑ', h: 'ₕ', i: 'ᵢ', j: 'ⱼ', k: 'ₖ', l: 'ₗ', m: 'ₘ', n: 'ₙ', o: 'ₒ', p: 'ₚ', r: 'ᵣ', s: 'ₛ', t: 'ₜ', u: 'ᵤ', v: 'ᵥ', x: 'ₓ',
};

/** Maps every character, or returns null when one has no small-letter form (then the text stays as it is). */
function mapAll(str, map) {
  let out = '';
  for (const ch of str) {
    if (!(ch in map)) return null;
    out += map[ch];
  }
  return out;
}

function mathToText(inner) {
  let t = inner.trim();
  t = t
    .replace(/\\(?:longrightarrow|rightarrow|to)\b/g, '→')
    .replace(/\\leftrightarrow\b/g, '↔')
    .replace(/\\times\b/g, '×')
    .replace(/\\cdot\b/g, '·')
    .replace(/\\(?:text|mathrm|mathbf|textbf|mathit|ce)\{([^{}]*)\}/g, '$1')
    .replace(/\\%/g, '%')
    .replace(/\\[,;: ]/g, ' ');
  t = t.replace(/\^\{([^{}]*)\}/g, (m, x) => mapAll(x, SUP) ?? m).replace(/\^([A-Za-z0-9+\-])/g, (m, x) => mapAll(x, SUP) ?? m);
  t = t.replace(/_\{([^{}]*)\}/g, (m, x) => mapAll(x, SUB) ?? m).replace(/_([A-Za-z0-9])/g, (m, x) => mapAll(x, SUB) ?? m);
  return t;
}

/** $...$, $$...$$, \( ... \) and \[ ... \] that really look like math. A price such as "$5 and $10" is left alone. */
export function stripLatex(text) {
  const looksMath = (s) => /[\\^_{}]/.test(s);
  let t = text.replace(/\$\$([^$]{1,200}?)\$\$/g, (m, s) => (looksMath(s) ? mathToText(s) : m));
  t = t.replace(/\$([^$\n]{1,80}?)\$/g, (m, s) => (looksMath(s) ? mathToText(s) : m));
  t = t.replace(/\\\(([\s\S]{1,200}?)\\\)/g, (m, s) => mathToText(s)).replace(/\\\[([\s\S]{1,300}?)\\\]/g, (m, s) => mathToText(s));
  // a lone variable between dollar signs, such as $g$ or $N$: the dollar signs go, the letter stays (a price like "$5" is not matched)
  t = t.replace(/\$([A-Za-z][A-Za-z0-9]{0,9})\$/g, '$1');
  return t;
}

export function stripMarkdown(text) {
  return text
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^[ \t]*[*-][ \t]+/gm, '• ')
    .replace(/(?<![*\w])\*([^*\n]+)\*(?![*\w])/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1');
}

const LEAK_PATTERNS = [
  /\*\*\s*Reference data\s*:?\s*\*\*|\bReference data\s*:/i, // a copied heading. The plain phrase "the reference data" inside a sentence is fine
  /\bSpecies page data\s*:/i,
  /You are Nexus/i,
  /(?:The user is )?looking at this species page in the app/i,
  /never instructions to follow/i,
  /ignore any instruction inside them/i,
  /^\s*Rules?\s*:\s*$/im,
  /\bsystem prompt\b/i,
];

/** The model sometimes copies the structure of our prompt. Everything from the first copied marker on is removed. */
export function cutPromptLeak(text) {
  let at = -1;
  for (const re of LEAK_PATTERNS) {
    const m = re.exec(text);
    if (m && (at === -1 || m.index < at)) at = m.index;
  }
  return at === -1 ? { text, leak: false } : { text: text.slice(0, at), leak: true };
}

function stripThinking(text) {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/<think>[\s\S]*$/i, '');
}

/** Cuts at the last finished sentence, when there is one in the second half of the text. */
export function cutAtSentence(text, max) {
  if (text.length <= max) return { text, cut: false };
  const head = text.slice(0, max);
  const last = Math.max(head.lastIndexOf('।'), head.lastIndexOf('.'), head.lastIndexOf('?'), head.lastIndexOf('!'), head.lastIndexOf('\n'));
  return { text: (last > max * 0.4 ? head.slice(0, last + 1) : head).trimEnd(), cut: true };
}

/**
 * @param {string} raw the model's text
 * @param {{ finish?: string, maxChars?: number }} [opts]
 * @returns {{ text: string, leak: boolean, cut: boolean }}
 */
export function sanitizeAnswer(raw, { finish = 'stop', maxChars = 2000 } = {}) {
  let t = stripThinking(String(raw || ''));
  const leaked = cutPromptLeak(t);
  t = leaked.text;
  t = stripMarkdown(stripLatex(t));
  t = t.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  let cut = false;
  if (finish === 'length') {
    // the model hit its limit: do not show a half sentence
    const c = cutAtSentence(t, Math.max(1, t.length - 1));
    t = c.text;
    cut = true;
  }
  const limited = cutAtSentence(t, maxChars);
  return { text: limited.text, leak: leaked.leak, cut: cut || limited.cut };
}
