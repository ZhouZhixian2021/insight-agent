/** Structured sources for subjects that publish no feed of their own. */
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { OfficialLink } from './official-feed.ts'

type HtmlNode = DefaultTreeAdapterTypes.Node

function htmlAttribute(node: HtmlNode, name: string): string {
  return 'attrs' in node ? node.attrs.find(item => item.name === name)?.value ?? '' : ''
}

function htmlNodes(node: HtmlNode): HtmlNode[] {
  return [node, ...('childNodes' in node ? node.childNodes.flatMap(htmlNodes) : [])]
}

function htmlText(node: HtmlNode): string {
  if ('value' in node) return node.value
  return 'childNodes' in node ? node.childNodes.map(htmlText).join(' ') : ''
}

function htmlClass(node: HtmlNode, name: string): boolean {
  return htmlAttribute(node, 'class').split(/\s+/u).includes(name)
}

function plainText(node: HtmlNode): string {
  return htmlText(node).replace(/\s+/gu, ' ').replace(/\s*-\s*/gu, '-').trim()
}

/** Structured publisher behind a topic discovery link. */
export type TopicSource = 'arxiv' | 'github' | 'hacker-news'

/** Metadata available for topic review before a page is read. */
export interface TopicReviewLink {
  readonly url: string
  readonly title?: string
  readonly snippet?: string
  /** Provider-reported publication time; absent when the source did not supply one. */
  readonly publishedAt?: string
}

/** Source metadata retained until relevance screening and discovery are recorded. */
export interface TopicSourceLink extends OfficialLink {
  readonly source: TopicSource
  readonly sourceId: string
  readonly snippet?: string
}

/** One source request, including empty and failed responses. */
export interface TopicSourceScan {
  readonly source: TopicSource
  readonly status: 'success' | 'failed'
  /** Exact public endpoint requested, including the source-specific query. */
  readonly requestUrl?: string
  /** Entries in the source response before source-specific eligibility checks. */
  readonly returnedCount: number
  /** Links retained after source-specific eligibility checks. */
  readonly parsedCount: number
  /** GitHub results in response order, including a retained low-star record when review is enabled. */
  readonly githubParse?: readonly GithubParseDecision[]
  readonly error?: string
}

/** Bounded public repository metadata retained to explain GitHub parser losses. */
export interface GithubParseDecision {
  readonly index: number
  readonly url?: string
  readonly fullName?: string
  readonly stars?: number
  readonly pushedAt?: string
  readonly outcome: 'accepted' | 'missing_url' | 'fork' | 'archived' | 'low_stars' | 'missing_name'
}

/** Independent source results for one planned query. */
export interface TopicSourceResult {
  readonly links: readonly TopicSourceLink[]
  readonly scans: readonly TopicSourceScan[]
}

/** Links one question may add from structured sources. */
export const TOPIC_SOURCE_LINKS = 4
/** Stars required for ordinary GitHub inclusion; bounded content review may retain one lower-star result. */
export const GITHUB_MINIMUM_STARS = 5
/** Maximum source-description characters retained in a discovery checkpoint. */
export const TOPIC_SOURCE_SNIPPET_CHARACTERS = 2_000

/** Generic web-search wording does not help the structured source indexes. */
export const TOPIC_QUERY_MODIFIERS = new Set(['new', 'latest', 'recent', 'tool', 'tools', 'release', 'releases',
  'notes', 'update', 'updates', 'research', 'paper', 'papers', 'project', 'projects',
  'open', 'source', 'in', 'for', 'on', 'of', 'the', 'and', 'with'])

/**
 * Keep the topic, not a full web query or its calendar year.
 * @param term - Planner's web query.
 * @param preserveModifiers - Keep short source-specific words as supplied by the planner.
 * @returns All planned topic words after removing generic search wording and the year.
 */
export function topicSourceTerms(term: string, preserveModifiers = false): string {
  const tokens = term.match(/[\p{L}\p{N}][\p{L}\p{N}+#.-]*/gu) ?? []
  const words = tokens
    .filter(word => !/^20\d{2}$/u.test(word)
      && (preserveModifiers || !TOPIC_QUERY_MODIFIERS.has(word.toLowerCase())))
  const selected = words.length ? words : tokens.filter(word => !/^20\d{2}$/u.test(word))
  return selected.join(' ')
}

/** Use a requested year when present, otherwise a rolling source window. */
function since(term: string, asOf: Date, months: number): Date {
  const year = /\b(20\d{2})\b/u.exec(term)?.[1]
  if (year !== undefined && Number(year) <= asOf.getUTCFullYear()) {
    return new Date(`${year}-01-01T00:00:00.000Z`)
  }
  const date = new Date(asOf)
  date.setUTCMonth(date.getUTCMonth() - months)
  return date
}

function arxivDate(date: Date): string {
  return `${date.toISOString().slice(0, 10).replace(/-/gu, '')}${date.toISOString().slice(11, 16).replace(':', '')}`
}

/**
 * Build the source search expression for a planned web query.
 * @param term - Planner's web query.
 * @param source - Structured source to search.
 * @param asOf - UTC end of the search window.
 * @param preserveModifiers - Keep short source-specific words as supplied by the planner.
 * @returns Source keywords and any source-specific date qualifiers.
 */
export function topicSourceQuery(term: string, source: TopicSource, asOf = new Date(), preserveModifiers = false): string {
  const words = topicSourceTerms(term, preserveModifiers)
  if (source === 'arxiv') {
    return `${words.split(' ').map(word => `all:${word}`).join(' AND ')} AND submittedDate:[${arxivDate(since(term, asOf, 24))} TO ${arxivDate(asOf)}]`
  }
  if (source === 'github') {
    return `${words} fork:false archived:false pushed:>=${since(term, asOf, 12).toISOString().slice(0, 10)}`
  }
  return words
}

/**
 * Build one arXiv query URL.
 * @param term - Planner-chosen search words, already joined.
 * @param asOf - UTC end of the submission window.
 * @param preserveModifiers - Keep short source-specific words as supplied by the planner.
 * @returns Atom query URL sorted by relevance within the submission window.
 */
export function arxivUrl(term: string, asOf = new Date(), preserveModifiers = false): string {
  const url = new URL('https://export.arxiv.org/api/query')
  url.searchParams.set('search_query', topicSourceQuery(term, 'arxiv', asOf, preserveModifiers))
  url.searchParams.set('sortBy', 'relevance')
  url.searchParams.set('sortOrder', 'descending')
  url.searchParams.set('max_results', String(TOPIC_SOURCE_LINKS))
  return url.href
}

/** One public search page used only when the Atom endpoint returns HTTP 403. */
export function arxivSearchUrl(term: string): string {
  const url = new URL('https://arxiv.org/search/')
  url.searchParams.set('query', topicSourceTerms(term, true))
  url.searchParams.set('searchtype', 'all')
  url.searchParams.set('abstracts', 'show')
  url.searchParams.set('order', '-announced_date_first')
  url.searchParams.set('size', '50')
  return url.href
}

/** Parse bounded search HTML and rank by query coverage before the four-link review limit. */
export function parseArxivSearchItems(body: string, term: string, asOf: Date): {
  readonly links: TopicSourceLink[]
  readonly returnedCount: number
} {
  const terms = topicSourceTerms(term, true).toLowerCase().split(' ')
    .filter(word => word !== '' && !/^20\d{2}$/u.test(word))
  const start = since(term, asOf, 24).getTime()
  const entries = htmlNodes(parse(body)).filter(node => htmlClass(node, 'arxiv-result'))
  const ranked: { link: TopicSourceLink; score: number; rank: number }[] = []
  for (const [rank, entry] of entries.entries()) {
    const nodes = htmlNodes(entry)
    const anchor = nodes.find(node => node.nodeName === 'a'
      && /^https:\/\/arxiv\.org\/abs\/\d{4}\.\d{4,5}(?:v\d+)?$/u.test(htmlAttribute(node, 'href')))
    const title = nodes.find(node => node.nodeName === 'p' && htmlClass(node, 'title'))
    const abstract = nodes.find(node => node.nodeName === 'span' && htmlClass(node, 'abstract-full'))
    const submitted = nodes.find(node => node.nodeName === 'p' && htmlClass(node, 'is-size-7')
      && /Submitted/u.test(htmlText(node)))
    if (!anchor || !title || !abstract || !submitted) continue
    const submittedText = plainText(submitted)
    const submittedDate = /v1 submitted\s+(\d{1,2}\s+\p{L}+,\s+\d{4})/iu.exec(submittedText)?.[1]
      ?? /Submitted\s+(\d{1,2}\s+\p{L}+,\s+\d{4})/u.exec(submittedText)?.[1]
    const time = submittedDate === undefined ? NaN : Date.parse(`${submittedDate} GMT`)
    if (!Number.isFinite(time) || time < start || time > asOf.getTime()) continue
    const href = htmlAttribute(anchor, 'href')
    const heading = plainText(title)
    const snippet = description(plainText(abstract))
    const bodyText = `${heading} ${snippet ?? ''}`.toLowerCase()
    const headingText = heading.toLowerCase()
    const score = terms.reduce((count, word) => count + (headingText.includes(word) ? 2 : bodyText.includes(word) ? 1 : 0), 0)
    ranked.push({ link: { url: href, source: 'arxiv', sourceId: href.split('/').at(-1) ?? href,
      title: heading, ...snippet === undefined ? {} : { snippet }, publishedAt: new Date(time).toISOString() },
    score, rank })
  }
  if (entries.length === 0 && !/No results found|No results for/iu.test(body)) {
    throw new TypeError('arXiv search response has no recognizable results')
  }
  ranked.sort((left, right) => right.score - left.score || left.rank - right.rank)
  return { links: ranked.slice(0, TOPIC_SOURCE_LINKS).map(item => item.link), returnedCount: entries.length }
}

/**
 * Build one GitHub repository search URL.
 * @param term - Planner-chosen search words, already joined.
 * @param asOf - UTC end of the repository activity window.
 * @param preserveModifiers - Keep short source-specific words as supplied by the planner.
 * @returns Repository search URL ordered by stars.
 */
export function githubUrl(term: string, asOf = new Date(), preserveModifiers = false): string {
  const url = new URL('https://api.github.com/search/repositories')
  url.searchParams.set('q', topicSourceQuery(term, 'github', asOf, preserveModifiers))
  const phrase = topicSourceTerms(term, preserveModifiers)
  let rotation = 0
  for (let index = 0; index < phrase.length; index += 1) rotation += phrase.charCodeAt(index)
  url.searchParams.set('sort', rotation % 2 === 0 ? 'stars' : 'updated')
  url.searchParams.set('order', 'desc')
  url.searchParams.set('per_page', String(TOPIC_SOURCE_LINKS))
  return url.href
}

/**
 * Build one Hacker News search URL.
 * @param term - Planner-chosen search words, already joined.
 * @param asOf - UTC end of the story window.
 * @param preserveModifiers - Keep short source-specific words as supplied by the planner.
 * @returns Algolia story search URL.
 */
export function hackerNewsUrl(term: string, asOf = new Date(), preserveModifiers = false): string {
  const url = new URL('https://hn.algolia.com/api/v1/search')
  url.searchParams.set('query', topicSourceQuery(term, 'hacker-news', asOf, preserveModifiers))
  url.searchParams.set('tags', 'story')
  url.searchParams.set('numericFilters', `created_at_i>=${Math.floor(since(term, asOf, 12).getTime() / 1000)}`)
  url.searchParams.set('hitsPerPage', String(TOPIC_SOURCE_LINKS))
  return url.href
}

/** Read one string field without trusting the shape of a decoded response. */
function field(value: unknown, key: string): string | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const entry: unknown = Reflect.get(value, key)
  return typeof entry === 'string' ? entry : undefined
}

/** Read one numeric field without trusting the shape of a decoded response. */
function count(value: unknown, key: string): number | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const entry: unknown = Reflect.get(value, key)
  return typeof entry === 'number' && Number.isFinite(entry) ? entry : undefined
}

/** Read one boolean field without trusting the shape of a decoded response. */
function flag(value: unknown, key: string): boolean {
  if (value === null || typeof value !== 'object') return false
  return Reflect.get(value, key) === true
}

/** Read one array field without trusting the shape of a decoded response. */
function list(value: unknown, key: string): readonly unknown[] {
  if (value === null || typeof value !== 'object') throw new TypeError(`Source response lacks ${key}`)
  const entry: unknown = Reflect.get(value, key)
  if (!Array.isArray(entry)) throw new TypeError(`Source response lacks ${key}`)
  return entry
}

/** Keep source descriptions bounded and remove markup before metadata screening. */
function description(value: string | undefined): string | undefined {
  const text = value?.replace(/<[^>]*>/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, TOPIC_SOURCE_SNIPPET_CHARACTERS)
  return text || undefined
}

/** Count raw entries so scan records separate provider volume from parsed links. */
function returnedCount(source: TopicSource, body: string): number {
  if (source === 'arxiv') return [...body.matchAll(/<entry(?:\s|>)/gu)].length
  return list(JSON.parse(body), source === 'github' ? 'items' : 'hits').length
}

/**
 * Read GitHub repository results.
 *
 * The ordinary path excludes forks, archives and repositories below five stars.
 * Optional low-star review runs separately after this parser.
 * @param body - Decoded GitHub search response.
 * @returns Ordinary repositories in provider response order.
 */
export function parseGithubItems(body: string): TopicSourceLink[] {
  return inspectGithubItems(body).links
}

function inspectGithubItems(body: string): {
  links: TopicSourceLink[]
  decisions: GithubParseDecision[]
  lowStar?: { link: TopicSourceLink; branch: string; index: number }
} {
  const links: TopicSourceLink[] = []
  const decisions: GithubParseDecision[] = []
  let lowStar: { link: TopicSourceLink; branch: string; index: number } | undefined
  for (const [index, item] of list(JSON.parse(body), 'items').entries()) {
    const url = field(item, 'html_url')
    const fullName = field(item, 'full_name')
    const stars = count(item, 'stargazers_count')
    const pushedAt = field(item, 'pushed_at')
    const outcome = url === undefined ? 'missing_url' : flag(item, 'fork') ? 'fork'
      : flag(item, 'archived') ? 'archived' : (stars ?? 0) < GITHUB_MINIMUM_STARS ? 'low_stars'
        : fullName === undefined ? 'missing_name' : 'accepted'
    decisions.push({ index, ...url === undefined ? {} : { url },
      ...fullName === undefined ? {} : { fullName }, ...stars === undefined ? {} : { stars },
      ...pushedAt === undefined ? {} : { pushedAt }, outcome })
    if (outcome === 'low_stars' && lowStar === undefined && url !== undefined && fullName !== undefined) {
      const snippet = description(field(item, 'description'))
      const branch = field(item, 'default_branch')
      if (snippet !== undefined && branch !== undefined) lowStar = {
        link: { url, source: 'github', sourceId: fullName, title: fullName, snippet }, branch, index }
    }
    if (outcome !== 'accepted' || url === undefined || fullName === undefined) continue
    const snippet = description(field(item, 'description'))
    links.push({ url, source: 'github', sourceId: fullName, title: fullName,
      ...snippet === undefined ? {} : { snippet } })
  }
  return { links, decisions, ...lowStar === undefined ? {} : { lowStar } }
}

/** Select one detailed Markdown record linked from a low-star repository README. */
function githubResultPath(readme: string, term: string): string | undefined {
  const tokens = (text: string): Set<string> => new Set((text.toLowerCase()
    .match(/[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu) ?? [])
    .flatMap(word => word.includes('-') ? [word.replaceAll('-', ''), ...word.split('-')] : [word]))
  const words = [...tokens(topicSourceTerms(term, true))].filter(word => !/^20\d{2}$/u.test(word))
  const matches: { path: string; score: number }[] = []
  for (const line of readme.split(/\r?\n/u)) {
    for (const match of line.matchAll(/\]\(([^\s)#?]+\.md)(?:#[^)]*)?\)/giu)) {
      const path = match[1]
      if (!path || path.startsWith('/') || path.includes('..') || path.includes('://')
        || !/^[\p{L}\p{N}._/-]+$/u.test(path)) continue
      const haystack = tokens(`${line} ${path}`)
      const hits = words.filter(word => haystack.has(word)).length
      if (hits < Math.min(2, words.length)) continue
      const evidence = /(?:^|\/)(?:results?|benchmarks?|evaluations?|experiments?)(?:\/|[._-])/iu.test(path)
      if (!evidence) continue
      matches.push({ path, score: hits })
    }
  }
  return matches.toSorted((a, b) => b.score - a.score || b.path.localeCompare(a.path))[0]?.path
}

/** Fetch bounded published text for one low-star candidate; failed reads do not affect ordinary GitHub results. */
async function githubLowStarEvidence(candidate: { link: TopicSourceLink; branch: string }, term: string,
  read: TopicSourceOptions['read'], signal?: AbortSignal): Promise<TopicSourceLink | undefined> {
  const name = candidate.link.sourceId
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(name)
    || !/^[A-Za-z0-9_.-]+$/u.test(candidate.branch)) return undefined
  const base = `https://raw.githubusercontent.com/${name}/${candidate.branch}/`
  const readBounded = async (url: string): Promise<string | undefined> => {
    const active = signal === undefined ? AbortSignal.timeout(5_000)
      : AbortSignal.any([signal, AbortSignal.timeout(5_000)])
    const text = await read(url, active)
    return text !== undefined && text.length <= 100_000 ? text : undefined
  }
  try {
    const readme = await readBounded(`${base}README.md`)
    if (!readme) return undefined
    const path = githubResultPath(readme, term)
    let url = `${base}README.md`
    let excerpt = readme.length <= 1_700 ? readme : `${readme.slice(0, 850)}\n${readme.slice(-850)}`
    if (path) {
      const detailUrl = `${base}${path}`
      let detail: string | undefined
      try { detail = await readBounded(detailUrl) }
      catch (error) { if (signal?.aborted) throw error }
      if (detail) { url = detailUrl; excerpt = detail.slice(0, 1_750) }
    }
    const snippet = description(`${candidate.link.snippet ?? ''}\nSource: ${url}\n${excerpt}`)
    return { ...candidate.link, url, ...snippet === undefined ? {} : { snippet } }
  } catch (error) {
    if (signal?.aborted) throw error
    return undefined
  }
}

/**
 * Read Hacker News story results.
 * @param body - Decoded Algolia search response.
 * @returns One link per story that carries an external URL.
 */
export function parseHackerNewsItems(body: string): TopicSourceLink[] {
  const links: TopicSourceLink[] = []
  for (const hit of list(JSON.parse(body), 'hits')) {
    const url = field(hit, 'url')
    if (url === undefined) continue
    const sourceId = field(hit, 'objectID')
    if (sourceId === undefined) continue
    const title = field(hit, 'title')
    const snippet = description(field(hit, 'story_text'))
    const publishedAt = field(hit, 'created_at')
    links.push({ url, source: 'hacker-news', sourceId, ...title === undefined ? {} : { title },
      ...snippet === undefined ? {} : { snippet },
      ...publishedAt === undefined ? {} : { publishedAt } })
  }
  return links
}

/** Transport used by the structured topic sources. */
export interface TopicSourceOptions {
  /** Reads one URL as text; `undefined` when the response is not a document. */
  readonly read: (url: string, signal?: AbortSignal) => Promise<string | undefined>
  /** Fixed clock for a discovery batch; defaults to the current UTC time. */
  readonly asOf?: Date
  /** Give one low-star GitHub repository a bounded README and result-record check before model review. */
  readonly reviewLowStarGithub?: boolean
}

/**
 * Read arXiv, GitHub and Hacker News for one question, retaining independent outcomes.
 *
 * A subject without a site has no authoritative host to crawl, and the three
 * engines only return what their ranking decides. These three answer the same
 * question from the record instead: published papers, released code, and what
 * practitioners discussed. Each source fails on its own.
 * @param term - Planner-chosen search words for the question.
 * @param options - Transport and cancellation.
 * @param signal - Optional cancellation propagated to every read.
 * @param onlySource - Structured source selected by a source-specific query.
 * @returns Parsed links in source order, without duplicate destinations, and source scan outcomes.
 */
export async function discoverTopicLinks(term: string, options: TopicSourceOptions,
  signal?: AbortSignal, onlySource?: TopicSource): Promise<TopicSourceResult> {
  const query = term.trim()
  if (query === '' || topicSourceTerms(query) === '') return { links: [], scans: [] }
  signal?.throwIfAborted()
  const asOf = options.asOf ?? new Date()
  const preserveModifiers = onlySource !== undefined
  const attempt = async (source: TopicSource, url: string,
    parse: (body: string) => TopicSourceLink[]): Promise<{ links: TopicSourceLink[]; scans: TopicSourceScan[] }> => {
    try {
      const body = await options.read(url, signal)
      if (body === undefined) throw new Error('Source returned no readable response')
      const received = returnedCount(source, body)
      const github = source === 'github' ? inspectGithubItems(body) : undefined
      const links = github?.links ?? parse(body)
      if (options.reviewLowStarGithub && github?.lowStar && links.length < TOPIC_SOURCE_LINKS) {
        const detail = await githubLowStarEvidence(github.lowStar, term, options.read, signal)
        const decision = github.decisions[github.lowStar.index]
        if (detail !== undefined && decision !== undefined) {
          links.push(detail)
          github.decisions[github.lowStar.index] = { ...decision, outcome: 'accepted' }
        }
      }
      return { links, scans: [{ source, status: 'success', requestUrl: url,
        returnedCount: received, parsedCount: links.length,
        ...github === undefined ? {} : { githubParse: github.decisions } }] }
    } catch (error) {
      if (signal?.aborted) throw error
      const failure: TopicSourceScan = { source, status: 'failed', requestUrl: url,
        returnedCount: 0, parsedCount: 0, error: error instanceof Error ? error.message : String(error) }
      if (source !== 'arxiv' || failure.error !== 'arXiv source returned HTTP 403') {
        return { links: [], scans: [failure] }
      }
      const fallbackUrl = arxivSearchUrl(query)
      try {
        const html = await options.read(fallbackUrl, signal)
        if (html === undefined) throw new Error('arXiv search returned no readable response')
        const fallback = parseArxivSearchItems(html, query, asOf)
        return { links: fallback.links, scans: [failure, { source, status: 'success', requestUrl: fallbackUrl,
          returnedCount: fallback.returnedCount, parsedCount: fallback.links.length }] }
      } catch (fallbackError) {
        if (signal?.aborted) throw fallbackError
        return { links: [], scans: [failure, { source, status: 'failed', requestUrl: fallbackUrl,
          returnedCount: 0, parsedCount: 0,
          error: fallbackError instanceof Error ? fallbackError.message : String(fallbackError) }] }
      }
    }
  }
  const sources = onlySource === undefined ? ['arxiv', 'github', 'hacker-news'] as const : [onlySource]
  const results = await Promise.all(sources.map(source => source === 'arxiv'
    ? attempt(source, arxivUrl(query, asOf, preserveModifiers), parseArxivItems)
    : source === 'github' ? attempt(source, githubUrl(query, asOf, preserveModifiers), parseGithubItems)
      : attempt(source, hackerNewsUrl(query, asOf, preserveModifiers), parseHackerNewsItems)))
  const links: TopicSourceLink[] = []
  const seen = new Set<string>()
  for (const link of results.flatMap(result => result.links)) {
    if (seen.has(link.url)) continue
    seen.add(link.url)
    links.push(link)
  }
  return { links, scans: results.flatMap(result => result.scans) }
}

/**
 * Read arXiv Atom entries, which publish the abstract URL as the entry id.
 * @param body - Decoded Atom response.
 * @returns One link per entry, newest first.
 */
export function parseArxivItems(body: string): TopicSourceLink[] {
  if (!/<feed(?:\s|>)/u.test(body)) throw new TypeError('arXiv response has no Atom feed')
  const links: TopicSourceLink[] = []
  for (const match of body.matchAll(/<entry>([\s\S]*?)<\/entry>/gu)) {
    const entry = match[1] ?? ''
    const title = /<title>([\s\S]*?)<\/title>/u.exec(entry)?.[1]?.replace(/\s+/gu, ' ').trim()
    const id = /<id>\s*([^<\s]+)\s*<\/id>/u.exec(entry)?.[1]
    if (id === undefined || !/^https?:/u.test(id)) continue
    const snippet = description(/<summary>([\s\S]*?)<\/summary>/u.exec(entry)?.[1])
    const publishedAt = /<published>([^<]+)<\/published>/u.exec(entry)?.[1]
    const url = id.replace(/^http:\/\/arxiv\.org\/abs\//u, 'https://arxiv.org/abs/')
    links.push({ url, source: 'arxiv', sourceId: url.split('/').at(-1) ?? url,
      ...title === undefined || title === '' ? {} : { title },
      ...snippet === undefined || snippet === '' ? {} : { snippet },
      ...publishedAt === undefined ? {} : { publishedAt } })
  }
  return links
}
