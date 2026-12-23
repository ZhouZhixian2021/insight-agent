/** Reject discovery metadata that names nothing the investigation is about. */
import type { Product } from '@deepseek-ai/dsh-product-insight-model'
import { productQuestionTerms } from './page-content.ts'
import { TOPIC_QUERY_MODIFIERS } from './topic-sources.ts'

/** Distinct approved question terms that make unmatched metadata relevant on their own. */
export const MINIMUM_QUESTION_TERM_HITS = 2
/** Shortest name token worth matching on its own; shorter tokens match inside unrelated words. */
const MINIMUM_NAME_TOKEN = 3
const modelEdition = /(?:pro|max|ultra|plus|mini)/iu
const parentheticalCode = new RegExp('(?<![a-z0-9])(?:[a-z]+-?\\d+[a-z0-9]*(?:[.-][a-z0-9]+)*|\\d+[a-z][a-z0-9]*)'
  + '(?:\\s+' + modelEdition.source + '\\b)*', 'giu')

/**
 * What the investigation is looking for. Designators are the digit-bearing tokens
 * (M6, iPhone18) that identify one product line; names cover the whole product name.
 */
export interface RelevanceSignals {
  /** Product name and aliases, already lowercase. */
  readonly names: readonly string[]
  /** Digit-bearing product-line tokens, already lowercase. */
  readonly designators: readonly string[]
  /** Words from one approved question, as returned by the question-term segmenter. */
  readonly questionTerms: ReadonlySet<string>
}

/** Discovery metadata available before the page body is read. */
export interface RelevanceCandidate {
  readonly url: string
  readonly title?: string
  readonly snippet?: string
}

/** Admission decision with the evidence that produced it. */
export interface RelevanceVerdict {
  readonly relevant: boolean
  /** Matched signal weight; larger means the metadata names more of the query. */
  readonly score: number
  readonly reason: string
}

/**
 * Derive the signals for one product and question.
 * @param product - Product identity and its aliases.
 * @param question - One approved question whose terms also count as evidence.
 * @returns Lowercase names, digit-bearing designators, and the question's own terms.
 */
export function relevanceSignals(product: Product, question: string): RelevanceSignals {
  const names = [product.name, ...product.aliases ?? []]
    .map(name => productSearchName(name).toLocaleLowerCase()).filter(name => name.length > 0)
  const designators = names.flatMap(name => name.split(/[^\p{L}\p{N}]+/u))
    .filter(token => token.length >= 2 && /\d/u.test(token))
  const identity = [...names, product.developer.toLocaleLowerCase()]
  return { names, designators: [...new Set(designators)],
    questionTerms: new Set([...productQuestionTerms(question)].filter(term => term.length > 1
      && !identity.some(name => contains(name, term)))) }
}

/**
 * Match one ASCII term on word boundaries and any other term by containment.
 * @param haystack - Lowercase title, snippet, and path.
 * @param term - Lowercase term to look for.
 * @returns Whether the term occurs.
 */
function contains(haystack: string, term: string): boolean {
  let start = haystack.indexOf(term)
  if (start < 0) return false
  if (!/^[a-z0-9]+$/u.test(term)) return true
  while (start >= 0) {
    if (!/[a-z0-9]/u.test(haystack.charAt(start - 1)) && !/[a-z0-9]/u.test(haystack.charAt(start + term.length))) return true
    start = haystack.indexOf(term, start + 1)
  }
  return false
}

/** Count topic terms independently of the product name so a mention alone never covers every question. */
export function questionTermHits(candidate: RelevanceCandidate, signals: RelevanceSignals): string[] {
  const haystack = candidateText(candidate)
  return [...signals.questionTerms].filter(term => contains(haystack, term))
}

function candidatePath(url: string): string {
  let path = ''
  try { path = new URL(url).pathname; path = decodeURIComponent(path) } catch { /* Use the readable part. */ }
  return path
}

function candidateText(candidate: RelevanceCandidate): string {
  return [candidate.title, candidate.snippet, candidatePath(candidate.url)].join(' ').toLocaleLowerCase()
}

/** Keep generation identifiers in parentheses while omitting descriptive notes from search.
 * @param name Product name or alias in the approved plan.
 * @returns The product name used to build queries and match publisher metadata.
 */
export function productSearchName(name: string): string {
  return name.normalize('NFKC').replace(/\(([^()]*)\)/gu, (_group, note: string) => {
    const text = note.trim()
    if (/^\d+(?:\.\d+)?$/u.test(text)) return ' ' + text + ' '
    const codes = text.match(parentheticalCode)
    return ' ' + (codes ?? []).join(' ') + ' '
  }).replace(/\s+/gu, ' ').trim() || name.trim()
}

/**
 * Identify model generations in a headline, snippet or publisher path.
 * @param product - Requested product and its known aliases.
 * @returns A classifier for model evidence, or undefined when the product has no identifiable model code.
 */
export function productModelMatcher(product: Product): ((candidate: RelevanceCandidate) => 'requested' | 'other' | 'unspecified') | undefined {
  const normalize = (text: string) => text.normalize('NFKC').replace(/[()_\p{Pd}\s]+/gu, ' ').trim().toLowerCase()
  const names = [product.name, ...product.aliases ?? []]
    .map(name => normalize(productSearchName(name))).filter(name => /\d/u.test(name))
  if (!names.length) return undefined
  const patterns = new Set(names)
  const developer = normalize(product.developer)
  for (const name of names) {
    if (developer && name.startsWith(developer + ' ')) patterns.add(name.slice(developer.length + 1))
    // A letter-number code can stand on its own. A bare generation number needs its family name.
    const code = /(?:^| )([a-z]+\d+[a-z0-9]*(?: [^\d]+)?)$/u.exec(name)?.[1]
    if (code) patterns.add(code)
  }
  const alternatives = [...patterns].filter(name => /\p{L}/u.test(name))
    .map(name => name.replace(/[\\^$.*+?()[\]{}|]/gu, '\\$&'))
  if (!alternatives.length) return undefined
  const bounded = (patterns: string[]) => new RegExp('(?<![a-z0-9])(?:' + patterns.join('|') + ')(?![a-z0-9]|\\.\\d)', 'u')
  const model = bounded(alternatives)
  // A family may use a named edition in place of its generation number, e.g. Nano Banana Pro.
  const generation = '\\d+(?:\\.\\d+)*'
  const family = bounded(alternatives.map(pattern => pattern.replace(/ ?\d+/gu, digits =>
    digits.startsWith(' ') ? ' (?:' + generation + '|' + modelEdition.source + ')' : generation)))
  return (candidate) => {
    const parts = [candidate.title ?? '', candidate.snippet ?? '', candidatePath(candidate.url)].map(normalize)
    if (parts.some(part => model.test(part))) return 'requested'
    return parts.some(part => family.test(part)) ? 'other' : 'unspecified'
  }
}

/**
 * Decide whether one discovery result is about the investigated product.
 *
 * Official feeds already filter by product-line token; this check covers search
 * results, where an unrelated page can rank for any query. Admission needs one
 * product-line token, or the product name, or {@link MINIMUM_QUESTION_TERM_HITS}
 * distinct question terms.
 * @param candidate - Link metadata plus the optional search snippet.
 * @param signals - Signals returned by {@link relevanceSignals}.
 * @returns Whether the result is relevant, with the evidence that decided it.
 */
export function scoreCandidateRelevance(candidate: RelevanceCandidate, signals: RelevanceSignals): RelevanceVerdict {
  const haystack = candidateText(candidate)
  if (haystack.trim() === '') return { relevant: false, score: 0, reason: 'Result carries no title, snippet, or readable path.' }
  const designator = signals.designators.find(token => contains(haystack, token))
  if (designator !== undefined) {
    return { relevant: true, score: 20 + designator.length, reason: `Metadata names the product line token "${designator}".` }
  }
  const name = signals.names.find(item => contains(haystack, item))
    ?? (signals.designators.length ? undefined : signals.names.flatMap(item => item.split(/[^\p{L}\p{N}]+/u))
      .find(token => token.length >= MINIMUM_NAME_TOKEN && contains(haystack, token)))
  if (name !== undefined) {
    return { relevant: true, score: 10 + name.length, reason: `Metadata names the product as "${name}".` }
  }
  const hits = questionTermHits(candidate, signals)
  if (hits.length >= MINIMUM_QUESTION_TERM_HITS) {
    return { relevant: true, score: hits.length, reason: `Metadata matches approved question terms: ${hits.join(', ')}.` }
  }
  return { relevant: false, score: 0,
    reason: `Metadata names neither the product nor ${MINIMUM_QUESTION_TERM_HITS} approved question terms (matched ${hits.length}).` }
}

/** Planned search words a page about a subject without a site must name when available. */
export const MINIMUM_TOPIC_WORD_HITS = 3

/** Small, explicit word families seen in technical topic searches. */
const TOPIC_WORD_FAMILIES: readonly (readonly string[])[] = [
  ['binary', 'binaries'],
  ['decompile', 'decompiler', 'decompilers', 'decompiled', 'decompiling', 'decompilation', 'decompilations'],
  ['deobfuscate', 'deobfuscator', 'deobfuscators', 'deobfuscated', 'deobfuscating', 'deobfuscation'],
  ['llm', 'llms'],
  ['recover', 'recovers', 'recovered', 'recovering', 'recovery'],
  ['symbol', 'symbols'],
]

function topicFamily(word: string): readonly string[] {
  return TOPIC_WORD_FAMILIES.find(family => family.includes(word)) ?? [word]
}

/** Search engines and repository names spell event editions both as TAAC2026 and TAAC 2026. */
function separateEditionYear(text: string): string {
  return text.replace(/([a-z])(?=20\d{2}(?!\d))/giu, '$1 ')
}

function topicWords(searchWords: readonly string[]): readonly string[] {
  const tokens = searchWords.flatMap(query => separateEditionYear(query).toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter(word => word.length > 1 && !/^20\d{2}$/u.test(word) && !TOPIC_QUERY_MODIFIERS.has(word))
  return [...new Set(tokens.map(word => topicFamily(word)[0] ?? word))]
}

/**
 * Decide whether a discovered page belongs to a subject that has no official
 * site.
 *
 * A conference, a trend or a research topic has no host of its own, so the
 * product identity carries no weight. Planned topic words are the signal that
 * survives. Calendar years and generic search modifiers cannot make a page
 * relevant; common technical word forms count as one signal.
 * @param candidate - Link metadata plus the optional search snippet.
 * @param searchWords - Queries the planner wrote for the question that found this page.
 * @returns Whether the page names enough of those words.
 */
export function scoreTopicRelevance(candidate: RelevanceCandidate,
  searchWords: readonly string[]): RelevanceVerdict {
  // A question the planner left without words cannot be gated; admitting it
  // keeps the earlier behaviour instead of emptying the pool.
  if (searchWords.length === 0) return { relevant: true, score: 0,
    reason: 'The question planned no search words; the page is admitted.' }
  const haystack = separateEditionYear(candidateText(candidate))
  const verdicts = searchWords.map((query) => {
    const words = topicWords([query])
    if (words.length === 0) return { relevant: false, score: 0,
      reason: 'The planned query contains no topic words after removing search modifiers.' }
    const hits = words.filter(word => topicFamily(word).some(variant => contains(haystack, variant)))
    const required = Math.min(MINIMUM_TOPIC_WORD_HITS, words.length)
    const coversBothEnds = words.length < 4 || words.slice(0, 2).some(word => hits.includes(word))
      && words.slice(-2).some(word => hits.includes(word))
    if (hits.length >= required && coversBothEnds) {
      return { relevant: true, score: 20 + hits.join(' ').length,
        reason: `Page metadata matches ${hits.length} of the planned search words: ${hits.join(', ')}.` }
    }
    return { relevant: false, score: 0,
      reason: !coversBothEnds ? `Page metadata misses one end of the planned search direction: ${words.join(', ')}.`
        : `Page metadata matches ${hits.length} of the required ${required} planned search words: ${words.join(', ')}.` }
  })
  const relevant = verdicts.filter(verdict => verdict.relevant).toSorted((a, b) => b.score - a.score)[0]
  if (relevant) return relevant
  const missedFocus = verdicts.find(verdict => verdict.reason.includes('planned search direction'))
  if (missedFocus) return missedFocus
  return verdicts[0] ?? { relevant: false, score: 0,
    reason: 'The planned query contains no topic words after removing search modifiers.' }
}

/**
 * Identify a link whose metadata has two distinct topic words and misses only
 * one word required for normal admission, while still covering both ends of a
 * longer query. This only grants a bounded metadata review, not admission.
 * @param candidate - Link metadata plus the optional search snippet.
 * @param searchWords - Approved queries for one investigation question.
 * @returns Whether at least one query is one topic word short of admission.
 */
export function isTopicReviewNearMiss(candidate: RelevanceCandidate,
  searchWords: readonly string[]): boolean {
  const haystack = separateEditionYear(candidateText(candidate))
  return searchWords.some((query) => {
    const words = topicWords([query])
    if (words.length < MINIMUM_TOPIC_WORD_HITS) return false
    const hits = words.filter(word => topicFamily(word).some(variant => contains(haystack, variant)))
    if (hits.length !== MINIMUM_TOPIC_WORD_HITS - 1) return false
    return words.length < 4 || words.slice(0, 2).some(word => hits.includes(word))
      && words.slice(-2).some(word => hits.includes(word))
  })
}

/**
 * Check whether search metadata names the product terms beyond its developer name.
 * A company-wide result cannot satisfy a product-specific fallback decision.
 * @param candidate - Link metadata plus the optional search snippet.
 * @param product - Investigated product and developer.
 * @returns Whether all distinguishing product terms occur, or general relevance when none exists.
 */
export function namesDistinctProductTerm(candidate: RelevanceCandidate, product: Product): boolean {
  const tokens = (value: string): string[] => value.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  const developer = new Set(tokens(product.developer))
  const distinguishing = tokens(product.name).filter(word => word.length > 1 && /\p{L}/u.test(word)
    && !developer.has(word))
  if (!distinguishing.length) return scoreCandidateRelevance(candidate, relevanceSignals(product, '')).relevant
  const haystack = candidateText(candidate)
  return distinguishing.every(word => contains(haystack, word))
}
