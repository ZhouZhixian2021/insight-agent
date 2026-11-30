/** Structured sources for subjects that publish no feed of their own. */
import type { OfficialLink } from './official-feed.ts'

/** Structured publisher behind a topic discovery link. */
export type TopicSource = 'arxiv' | 'github' | 'hacker-news'

/** Metadata available for topic review before a page is read. */
export interface TopicReviewLink {
  readonly url: string
  readonly title?: string
  readonly snippet?: string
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
  /** Entries in the source response before source-specific eligibility checks. */
  readonly returnedCount: number
  /** Links retained after source-specific eligibility checks. */
  readonly parsedCount: number
  readonly error?: string
}

/** Independent source results for one planned query. */
export interface TopicSourceResult {
  readonly links: readonly TopicSourceLink[]
  readonly scans: readonly TopicSourceScan[]
}

/** Links one question may add from structured sources. */
export const TOPIC_SOURCE_LINKS = 4
/** Stars a repository needs before it counts as a source, which drops name-squatters. */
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
 * @returns All planned topic words after removing generic search wording and the year.
 */
export function topicSourceTerms(term: string): string {
  const tokens = term.match(/[\p{L}\p{N}][\p{L}\p{N}+#.-]*/gu) ?? []
  const words = tokens
    .filter(word => !/^20\d{2}$/u.test(word) && !TOPIC_QUERY_MODIFIERS.has(word.toLowerCase()))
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
 * @returns Source keywords and any source-specific date qualifiers.
 */
export function topicSourceQuery(term: string, source: TopicSource, asOf = new Date()): string {
  const words = topicSourceTerms(term)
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
 * @returns Atom query URL sorted by relevance within the submission window.
 */
export function arxivUrl(term: string, asOf = new Date()): string {
  const url = new URL('https://export.arxiv.org/api/query')
  url.searchParams.set('search_query', topicSourceQuery(term, 'arxiv', asOf))
  url.searchParams.set('sortBy', 'relevance')
  url.searchParams.set('sortOrder', 'descending')
  url.searchParams.set('max_results', String(TOPIC_SOURCE_LINKS))
  return url.href
}

/**
 * Build one GitHub repository search URL.
 * @param term - Planner-chosen search words, already joined.
 * @param asOf - UTC end of the repository activity window.
 * @returns Repository search URL ordered by stars.
 */
export function githubUrl(term: string, asOf = new Date()): string {
  const url = new URL('https://api.github.com/search/repositories')
  url.searchParams.set('q', topicSourceQuery(term, 'github', asOf))
  const phrase = topicSourceTerms(term)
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
 * @returns Algolia story search URL.
 */
export function hackerNewsUrl(term: string, asOf = new Date()): string {
  const url = new URL('https://hn.algolia.com/api/v1/search')
  url.searchParams.set('query', topicSourceQuery(term, 'hacker-news', asOf))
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
 * The search ranks by stars but matches any word of the query, so a repository
 * that merely puts "Ghidra 12" in its name surfaces beside the real tool. Fork
 * and archived copies, and repositories with almost no stars, are the shape
 * that noise takes here.
 * @param body - Decoded GitHub search response.
 * @returns Repositories worth reading, most starred first.
 */
export function parseGithubItems(body: string): TopicSourceLink[] {
  const links: TopicSourceLink[] = []
  for (const item of list(JSON.parse(body), 'items')) {
    const url = field(item, 'html_url')
    if (url === undefined || flag(item, 'fork') || flag(item, 'archived')) continue
    if ((count(item, 'stargazers_count') ?? 0) < GITHUB_MINIMUM_STARS) continue
    const sourceId = field(item, 'full_name')
    if (sourceId === undefined) continue
    const snippet = description(field(item, 'description'))
    links.push({ url, source: 'github', sourceId, title: sourceId,
      ...snippet === undefined ? {} : { snippet } })
  }
  return links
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
 * @returns Parsed links in source order, without duplicate destinations, and source scan outcomes.
 */
export async function discoverTopicLinks(term: string, options: TopicSourceOptions,
  signal?: AbortSignal): Promise<TopicSourceResult> {
  const query = term.trim()
  if (query === '' || topicSourceTerms(query) === '') return { links: [], scans: [] }
  signal?.throwIfAborted()
  const asOf = options.asOf ?? new Date()
  const attempt = async (source: TopicSource, url: string,
    parse: (body: string) => TopicSourceLink[]): Promise<{ links: TopicSourceLink[]; scan: TopicSourceScan }> => {
    try {
      const body = await options.read(url, signal)
      if (body === undefined) throw new Error('Source returned no readable response')
      const received = returnedCount(source, body)
      const links = parse(body)
      return { links, scan: { source, status: 'success', returnedCount: received, parsedCount: links.length } }
    } catch (error) {
      if (signal?.aborted) throw error
      return { links: [], scan: { source, status: 'failed', returnedCount: 0, parsedCount: 0,
        error: error instanceof Error ? error.message : String(error) } }
    }
  }
  const [papers, repositories, discussions] = await Promise.all([
    attempt('arxiv', arxivUrl(query, asOf), parseArxivItems),
    attempt('github', githubUrl(query, asOf), parseGithubItems),
    attempt('hacker-news', hackerNewsUrl(query, asOf), parseHackerNewsItems),
  ])
  const links: TopicSourceLink[] = []
  const seen = new Set<string>()
  for (const link of [...papers.links, ...repositories.links, ...discussions.links]) {
    if (seen.has(link.url)) continue
    seen.add(link.url)
    links.push(link)
  }
  return { links, scans: [papers.scan, repositories.scan, discussions.scan] }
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
