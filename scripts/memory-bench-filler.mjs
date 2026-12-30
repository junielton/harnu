// Filler pages for the memory parity benchmark (spec docs/specs/2026-12-29-memory-parity-proof/spec.md,
// S-2): look-alike pages that compete with a set's own. They are word chains over the set's text,
// one chain per language, so they use its vocabulary; no page holds an answer token or a secret.
// The same set, count and seed give the same bytes.

import { fold } from './memory-bench-corpus.mjs'

const BIG_CHARS = 200_000
const MAX_SENTENCE_WORDS = 18
const KINDS = ['decision', 'gotcha', 'rule', 'concept']
const LANGS = ['en', 'pt']

/** A small seeded generator (mulberry32): the same seed gives the same run. */
function makeRandom(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** The texts a chain learns from. Excluded sessions and anything with a secret stay out. */
function textsOf(set, lang) {
  const secrets = (set.secrets ?? []).map((s) => s.value)
  return [
    ...set.pages.filter((p) => p.lang === lang).flatMap((p) => [p.title, p.body]),
    ...set.sessions
      .filter((s) => s.lang === lang && !s.excluded)
      .flatMap((s) => s.events.filter((e) => e.type !== 'tool').map((e) => e.text))
  ].filter((text) => !secrets.some((value) => text.includes(value)))
}

/** Which word follows which, sentence by sentence; `null` marks the end of one. */
function learn(texts, banned) {
  const starts = []
  const next = new Map()
  for (const sentence of texts.flatMap((t) => t.split(/(?<=[.!?:])\s+|\n+/))) {
    const words = sentence.split(/\s+/).filter((w) => w && !banned(w))
    if (words.length === 0) continue
    starts.push(words[0])
    words.forEach((word, i) => {
      if (!next.has(word)) next.set(word, [])
      next.get(word).push(words[i + 1] ?? null)
    })
  }
  return { starts, next }
}

function walk(chain, random, max) {
  const pick = (list) => list[Math.floor(random() * list.length)]
  const words = []
  for (
    let word = pick(chain.starts);
    word && words.length < max;
    word = pick(chain.next.get(word))
  ) {
    words.push(word)
  }
  return words.join(' ')
}

const sentence = (chain, random) =>
  walk(chain, random, MAX_SENTENCE_WORDS).replace(/[,;:]?$/, (end) => (end ? '.' : ''))

/**
 * `text` without the words that would spell a token. A token of several words can only end in the
 * word being added, so each word is checked once with the few before it, and the loop ends.
 */
function cutTokens(text, leaks, span) {
  if (!leaks(text)) return text
  const kept = []
  for (const word of text.split(' ')) {
    kept.push(word)
    if (leaks(kept.slice(-span).join(' '))) kept.pop()
  }
  return kept.join(' ')
}

/**
 * `count` pages in the shape of a `pages.jsonl` line, the first of them the 200,000-character page
 * `big`. To fill a store up to n pages, ask for `n - set.pages.length`.
 */
export function makeFiller(set, count, { seed = 1 } = {}) {
  const random = makeRandom(seed)
  // Tokens are folded once: thousands of pages are checked against each of them.
  const tokens = [...new Set(set.questions.flatMap((q) => q.answer).map(fold))]
  const leaks = (text) => {
    const folded = fold(text)
    return tokens.some((token) => folded.includes(token))
  }
  const span = Math.max(1, ...tokens.map((token) => token.split(' ').length))
  const clean = (text) => cutTokens(text, leaks, span)
  const taken = new Set(set.pages.map((p) => fold(p.title)))
  const chains = Object.fromEntries(
    LANGS.map((lang) => [lang, learn(textsOf(set, lang), leaks)]).filter(
      ([, chain]) => chain.starts.length > 0
    )
  )
  const langs = Object.keys(chains)
  if (langs.length === 0 && count > 0) throw new Error('no text to make filler from')

  const bodyOf = (lang, chars) => {
    let body = ''
    while (body.length < chars) body += `${sentence(chains[lang], random)} `
    return body
  }
  const pageOf = (i) => {
    if (i === 0) {
      // Longer than needed, since cutting a token takes words away; the dots cover the worst case.
      const long = clean(bodyOf(langs[0], BIG_CHARS * 1.5))
      const body = long.slice(0, BIG_CHARS).padEnd(BIG_CHARS, '.')
      return { id: 'big', kind: 'concept', lang: langs[0], daysAgo: 30, title: 'big', body }
    }
    const lang = langs[Math.floor(random() * langs.length)]
    // Mostly short pages, a few long ones, as in the set.
    const chars = 80 + Math.floor(random() ** 3 * 1400)
    const kind = KINDS[Math.floor(random() * KINDS.length)]
    const daysAgo = 1 + Math.floor(random() * 365)
    let title = walk(chains[lang], random, 3 + Math.floor(random() * 5)).replace(/[.,;:!?]+$/, '')
    if (taken.has(fold(title))) title = `${title} ${i}`
    const body = clean(bodyOf(lang, chars).trim())
    const id = `filler-${String(i).padStart(6, '0')}`
    return { id, kind, lang, daysAgo, title: clean(title), body }
  }

  return Array.from({ length: count }, (_, i) => pageOf(i))
}
