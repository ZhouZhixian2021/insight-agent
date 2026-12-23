/** Bounded product-page discovery over the provider-neutral DSH Web search API. */
import { createProductBatchResult, createProductFailureId,
  isExecutableProductPlan, type CandidatePage, type Product, type ProductBatchResult,
  type ProductFailure, type ProductFailureId, type ProductPlan, type ProductQuestionId,
} from '@deepseek-ai/dsh-product-insight-model'
import type { WebFetchRequest, WebFetchResult, WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web'
import { productQuestionTerms } from './page-content.ts'
import { namesDistinctProductTerm, productSearchName, questionTermHits, scoreTopicRelevance } from './relevance.ts'
import { searchProductAlternatives } from './windows-search.ts'
import { candidateKey, parseCandidateUrl, ProductCandidatePool, queryKey, screenNavigation, withinDomain } from './candidate-pool.ts'
import { conferenceBrand, organiserHomepage, organiserHost } from './conference-navigation.ts'
export { conferenceBrand, conferencePlanOrigin, organiserHost } from './conference-navigation.ts'
import { conferenceIndexQueries, conferenceIndexRecoveryQuery, conferenceRelatedMaterialLink, conferenceMaterialKey,
  conferenceRelatedSourceQuery, conferenceTextMaterialQuery,
  conferenceNavigationSeed, conferenceSearchQuery, conferenceWaypoints, rankConferenceSource } from './conference-sources.ts'
import { discoverOfficialEntry, type OfficialFeedProbe, type OfficialFeedResult, type OfficialLink } from './official-feed.ts'
import { matchOfficialSite, productOfficialSites } from './official-catalog.ts'
import { matchesOfficialQuery, officialEntryUrls, officialQueries, type OfficialQuery } from './official-search.ts'
import type { NewsFeedResult } from './news-feed.ts'
import { newsFeedUrl } from './news-feed.ts'
import { discoverReviews, type ReviewResult } from './review-discovery.ts'
import type { TopicReviewLink, TopicSource, TopicSourceLink, TopicSourceResult, TopicSourceScan } from './topic-sources.ts'
import { GITHUB_MINIMUM_STARS, topicSourceTerms } from './topic-sources.ts'

export { name, inject, Config, apply } from './web-provider.ts'
export type { SearchObservation } from './search-recovery.ts'
export { productTextMaterialLinks } from './material-links.ts'
export { productCapturedMaterialKey, productMaterialAddress, productMaterialKey, withinDomain } from './candidate-pool.ts'

export { prepareProductPage, extractProductPageEvidence, productTextRange, selectProductGapFragment,
  rankProductPageFragments, splitProductPageText, splitFailedProductFragment,
  PRODUCT_PAGE_FRAGMENT_CHARACTERS, PRODUCT_PAGE_FRAGMENT_OVERLAP_CHARACTERS } from './page-content.ts'
export type { ProductPageImage, PreparedProductPage, ProductEvidenceDraft, ProductEvidenceExtractionResult,
  ProductPageFragment, RejectedProductEvidenceDraft } from './page-content.ts'
export { fetchProductImage } from './web-provider.ts'
export { cropProductImageDetail, type FigureDetailRegion } from './article-image.ts'
export { fetchProductPages, PRODUCT_PAGE_FETCH_CONCURRENCY, sameProductPageFacts } from './page-fetch.ts'
export type { ProductPageFetchAdapters, ProductPageFetchResult } from './page-fetch.ts'
export { discoverOfficialLinks, parseConferenceNavigationLinks, parseConferenceRelatedLinks, OFFICIAL_FEED_PATHS } from './official-feed.ts'
export { matchOfficialSite, productOfficialSites } from './official-catalog.ts'
export { isReviewArticle, matchReviewSite, reviewMatcher } from './review-catalog.ts'
export { reviewPageReader } from './review-discovery.ts'
export { productModelMatcher } from './relevance.ts'
export type { OfficialFeedOptions, OfficialFeedProbe, OfficialFeedResult, OfficialLink } from './official-feed.ts'
export { MINIMUM_QUESTION_TERM_HITS, relevanceSignals, questionTermHits, scoreCandidateRelevance } from './relevance.ts'
export type { RelevanceCandidate, RelevanceSignals, RelevanceVerdict } from './relevance.ts'
export { BING_NEWS_MARKET, BING_NEWS_RSS, discoverNewsLinks, newsFeedUrl } from './news-feed.ts'
export { candidateKey } from './candidate-pool.ts'
export { conferenceMaterialKey, rankConferenceSource } from './conference-sources.ts'
export { arxivUrl, discoverTopicLinks, githubUrl, hackerNewsUrl, parseArxivItems, parseGithubItems,
  parseHackerNewsItems, topicSourceQuery, topicSourceTerms, GITHUB_MINIMUM_STARS, TOPIC_SOURCE_LINKS } from './topic-sources.ts'
export type { GithubParseDecision, TopicReviewLink, TopicSource, TopicSourceLink, TopicSourceOptions,
  TopicSourceResult, TopicSourceScan } from './topic-sources.ts'
export { rotationOf, SearchEngineHealth, searchMultiple } from './multi-search.ts'
export { searchTechnicalDuckDuckGo, searchTechnicalYahoo } from './windows-search.ts'
export type { SearchHealthOptions } from './multi-search.ts'
export type { NewsFeedOptions, NewsFeedResult } from './news-feed.ts'

/** One query and its observed outcome, including empty searches and unstarted queries. */
export interface ProductSearchAttempt {
  readonly questionId: ProductQuestionId
  /** A dedicated manufacturer query, including overlapping selections attributed to an earlier channel. */
  readonly officialSearch?: {
    readonly questionIds: readonly ProductQuestionId[]
    readonly matchedCount: number
    readonly selectedPageIds: readonly CandidatePage['candidatePageId'][]
  }
  readonly query: string
  readonly status: 'success' | 'failed' | 'cancelled' | 'skipped'
  readonly returnedCount?: number
  readonly recordedCount?: number
  /** Distinct returned URLs first seen in this discovery pass, before candidate screening. */
  readonly newDistinctCount?: number
  /** Per-channel counts after the search provider's combined result cap. */
  readonly sourceChannels?: readonly {
    readonly channel: string
    readonly returnedCount: number
    readonly newDistinctCount: number
  }[]
  /** Bounded provider outcome text, including failed or cooled search engines when supplied. */
  readonly providerStatus?: string
  readonly truncated: boolean
  readonly failureId?: ProductFailureId
  readonly reason?: string
}

/** Candidate list and the per-query record needed to explain incomplete discovery. */
export interface ProductDiscoveryResult {
  readonly candidates: ProductBatchResult<CandidatePage>
  readonly searches: readonly ProductSearchAttempt[]
  /** One entry per distinct news query, including the product-wide query with no question IDs. */
  readonly newsSearches?: readonly ProductNewsSearchAttempt[]
  /** Conference-only yield after acquisition; returned counts can include repeat URLs across queries. */
  readonly conferenceChannelOutcomes?: readonly {
    readonly channel: string
    readonly returnedCount: number
    readonly selectedCount: number
    readonly availableCount: number
    readonly failedCount: number
  }[]
  /** Product-site and news-feed outcomes before the common candidate allocation. */
  readonly feedAttempts?: readonly ProductFeedAttempt[]
  /** Previous public links rechecked against this plan, including overlap with new discoveries. */
  readonly history?: {
    readonly returnedCount: number
    readonly acceptedCount: number
    readonly selectedPageIds: readonly CandidatePage['candidatePageId'][]
  }
  /** Per-question structured-source results retained in durable investigation checkpoints. */
  readonly topicSourceAttempts?: readonly ProductTopicSourceAttempt[]
  /** Explicitly unsuitable sources on a source-specific approved plan. */
  readonly topicSourceSkips?: readonly {
    readonly questionId: ProductQuestionId
    readonly source: TopicSource
    readonly reason: string
  }[]
  /** Accepted source metadata retained alongside screened candidates for diagnosis. */
  readonly topicSourceLinks?: readonly { readonly questionId: ProductQuestionId; readonly link: TopicSourceLink }[]
  /** Metadata-only judgments, including rejected links, for audit and recovery. */
  readonly topicRelevanceReviews?: readonly ProductTopicRelevanceReview[]
  readonly cancelled: boolean
}

/** News discovery counts destinations after screening separately from the number of parsed feed items. */
export interface ProductNewsSearchAttempt {
  readonly query: string
  readonly questionIds: readonly ProductQuestionId[]
  readonly status: ProductSearchAttempt['status']
  readonly returnedCount?: number
  readonly acceptedCount?: number
  readonly failureId?: ProductFailureId
  readonly reason?: 'elapsed_limit' | 'cancelled'
}

/** The feed request and its contribution to the investigation reading list. */
export interface ProductFeedAttempt {
  readonly source: 'official-feed' | 'news-feed' | ReviewResult['source']
  readonly status: 'success' | 'failed'
  readonly requestUrl: string
  readonly probes: readonly OfficialFeedProbe[]
  readonly returnedCount?: number
  readonly acceptedCount?: number
  readonly pooledCount: number
  readonly selectedCount: number
  readonly attributedCount: number
  /** Reading-list matches from publisher indexes, including shared URLs. */
  readonly selectedPageIds?: readonly CandidatePage['candidatePageId'][]
  readonly notes?: readonly string[]
  readonly failureId?: ProductFailureId
}

/** A topic-neutral assessment of one discovered record against an approved question. */
export interface ProductTopicRelevanceReview {
  readonly questionId: ProductQuestionId
  readonly query: string
  readonly url: string
  readonly judgment: 'direct' | 'possible' | 'unrelated'
  readonly reason: string
}

/** One structured-source outcome through candidate allocation. */
export interface ProductTopicSourceAttempt extends TopicSourceScan {
  readonly questionId: ProductQuestionId
  readonly query: string
  /** Search wording in the approved plan, before source normalization. */
  readonly plannedQuery?: string
  readonly reviewStatus?: 'not_requested' | 'completed' | 'failed'
  readonly rejections?: readonly { readonly url: string; readonly reason: 'unrelated' | 'metadata' }[]
  readonly acceptedCount: number
  readonly pooledCount: number
  readonly selectedCount: number
}

/** Approved plan input and deployment-owned per-request result bound. */
export interface ProductDiscoveryInput {
  /** Only for navigation. Never grants an official source role or a candidate slot. */
  readonly conferenceNavigation?: { origin: string; source: 'plan' | 'cache' }
  readonly product: Product
  readonly plan: ProductPlan
  readonly maxResultsPerQuery: number
  /** Observed planning-search links; screened and deduplicated with background results. */
  readonly initialSources?: WebSearchResult['sources']
  /** A completed first pass whose candidates and queries remain within the same approved plan. */
  readonly existing?: ProductDiscoveryResult
  /** Approved questions selected for one additional search each. */
  readonly gapQuestionIds?: readonly ProductQuestionId[]
  /** One explicitly listed conference subject missing after first-pass review. */
  readonly conferenceGapTopic?: string
  /** Previously selected pages that could not be acquired and do not count toward host coverage. */
  readonly unavailablePages?: ReadonlySet<CandidatePage['candidatePageId']>
  /** Key sources for gap searches that require a different approved publisher and site. */
  readonly corroborationFor?: ReadonlyMap<ProductQuestionId, CandidatePage['candidatePageId']>
}

/**
 * The two follow-up reasons share one approved allowance and one attempt per question.
 * @param search Observed search attempt.
 * @returns Whether this attempt used the shared follow-up allowance.
 */
export function isProductGapSearch(search: ProductSearchAttempt): boolean {
  return search.reason === 'evidence_gap' || search.reason === 'corroboration_gap'
}

/**
 * Match a search attempt to the approved question it helps answer.
 * @param search - Recorded discovery or follow-up search.
 * @param question - Approved question and its standalone queries.
 * @returns Whether the question owns this attempt or shares its original discovery query.
 */
export function searchAppliesToProductQuestion(search: ProductSearchAttempt, question: ProductPlan['questions'][number]): boolean {
  return search.questionId === question.questionId || search.officialSearch?.questionIds.includes(question.questionId) === true
    || (!isProductGapSearch(search)
    && (question.searchQueries?.some(query => queryKey(query) === queryKey(search.query)) ?? false))
}

/** Discovery link a provider may attribute to the anonymous engine that returned it. */
export interface ProductSearchSource extends WebSearchSource {
  readonly engine?: string
}

/** Search provider adapter; a DSH WebRuntime satisfies this interface. */
export interface ProductSearchAdapter {
  /** Guarded reader used to inspect the verified entry pages, when available. */
  fetch?(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult>
  /** Prefer original markup over reader-mode conversions for directories and public APIs. */
  fetchFullText?(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult>
  search(request: WebSearchRequest & { readonly conferenceInsight?: true }, signal?: AbortSignal):
  Promise<WebSearchResult & { readonly sources: readonly ProductSearchSource[]
    /** Offered only by the Windows free provider when its configured rotation returned solely Bing results. */
    readonly windowsSearchAlternatives?: readonly ('duckduckgo' | 'yahoo')[] }>
}

/** Clock injected by the caller so screening times follow the owning run. */
export interface ProductDiscoveryAdapters {
  readonly web: ProductSearchAdapter
  /** Public permalinks previously read and cited, subject to fresh screening and acquisition. */
  readonly historicalSources?: readonly WebSearchSource[]
  /** Optional, separately authorized search when free results miss a question's planned topic words. */
  readonly fallbackWeb?: ProductSearchAdapter
  readonly now: () => string
  /** Reads links the official site publishes; omission keeps discovery limited to search. */
  readonly officialFeed?: (url: string, accept: (link: OfficialLink) => boolean,
    signal?: AbortSignal, conference?: true,
    waypoints?: (links: readonly OfficialLink[], sourceUrl: string) => readonly OfficialLink[]) => Promise<OfficialFeedResult>
  /** Reads a news query. Adapters that return raw item counts make empty and fully screened feeds distinguishable. */
  readonly newsFeed?: (query: string, accept: (link: OfficialLink) => boolean,
    signal?: AbortSignal, observe?: (result: NewsFeedResult) => void) => Promise<readonly OfficialLink[] | Pick<NewsFeedResult, 'links' | 'returnedCount'>>
  /** Reads the structured record (papers, repositories, discussions) for a subject without a site. */
  readonly topicFeed?: (query: string, signal?: AbortSignal, source?: TopicSource,
    reviewLowStarGithub?: boolean) => Promise<TopicSourceResult>
  /** Optional metadata-only relevance review; failure keeps the established lexical screening. */
  readonly reviewTopicLinks?: (question: string, query: string, links: readonly TopicReviewLink[],
    signal?: AbortSignal) => Promise<readonly { readonly url: string; readonly judgment: 'direct' | 'possible' | 'unrelated'; readonly reason: string }[]>
}

/**
 * Resolve the reviewed per-page source bound before any fetch or model work.
 * @param plan - Approved plan, including its optional expanded page allowance.
 * @returns Maximum complete canonical text characters per selected page.
 */
export function resolveProductPageCharacterLimit(plan: ProductPlan): number {
  const maximum = plan.limits?.maximumPageCharacters ?? Number.MAX_SAFE_INTEGER
  if (!Number.isSafeInteger(maximum) || maximum < 1) {
    throw new RangeError('maximumPageCharacters must be a positive safe integer')
  }
  return maximum
}

/** Character budget of one first-pass query; longer sentences make engines match rare words. */
const PRODUCT_SEARCH_QUERY_CHARACTERS = 60
/** Approved-question terms kept in one first-pass query. */
const PRODUCT_SEARCH_QUERY_TERMS = 4

/**
 * Build the first-pass query of one approved question from the product name and its strongest question terms.
 * Plan scope stays out of the query: engines match its prose instead of the product and return unrelated pages.
 * @param product - Investigated product, including its model or generation.
 * @param question - Approved question whose distinctive terms are ranked.
 * @param searchTerms - Words the planner chose for this question; they replace the derived ones when present.
 * @returns A keyword query of at most {@link PRODUCT_SEARCH_QUERY_CHARACTERS} characters.
 */
export function productSearchQuery(product: Product, question: string,
  searchTerms?: readonly string[]): string {
  // A planner-chosen list knows what a source page prints; derived keywords fall
  // back to the question's own wording, which carries filler no page contains.
  if (searchTerms !== undefined && searchTerms.length > 0) {
    return capSearchQuery(searchTerms.join(' '), PRODUCT_SEARCH_QUERY_CHARACTERS)
  }
  const name = productSearchName(product.name)
  const lowered = name.toLowerCase()
  const terms = [...productQuestionTerms(question)]
    .map((term, index) => ({ term, index, score: searchTermScore(term) }))
    .filter(candidate => !lowered.includes(candidate.term))
    .sort((left, right) => right.score - left.score || right.term.length - left.term.length
      || left.index - right.index)
    .slice(0, PRODUCT_SEARCH_QUERY_TERMS)
    .sort((left, right) => left.index - right.index)
    .map(candidate => candidate.term)
  return capSearchQuery([name, ...terms].join(' '), PRODUCT_SEARCH_QUERY_CHARACTERS)
}

function searchTermScore(term: string): number {
  const ascii = /^[a-z0-9]+$/u.test(term) ? 3 : 0
  const digit = /\d/u.test(term) ? 2 : 0
  const length = term.length >= 3 ? 1 : 0
  return ascii + digit + length
}

function capSearchQuery(query: string, maximum: number): string {
  const text = query.trim()
  if (text.length <= maximum) return text
  const boundary = text.lastIndexOf(' ', maximum)
  return (boundary > 0 ? text.slice(0, boundary) : text.slice(0, maximum)).trim()
}

/** Keep one product-wide feed and at most one distinct headline query per approved product question. */
function productNewsQueries(product: Product, plan: ProductPlan): { query: string; questionIds: ProductQuestionId[] }[] {
  const general = { query: product.name, questionIds: [] as ProductQuestionId[] }
  const queries = new Map([[queryKey(general.query), general]])
  if (!plan.focus) return [general]
  const name = productSearchName(product.name)
  const nameWords = queryKey(name).split(' ')
  for (const question of plan.questions) {
    if (!product.officialUrl && !question.newsSearchPhrase) continue
    const phrase = question.newsSearchPhrase ?? question.searchQueries?.[0]
      ?? productSearchQuery(product, question.text, question.searchTerms)
    const trimmed = phrase.trim()
    const words = (trimmed.toLowerCase().startsWith(product.name.toLowerCase() + ' ')
      ? name + trimmed.slice(product.name.length) : trimmed).split(/\s+/u)
    let prefix = 0
    while (prefix < nameWords.length && words[prefix]?.toLowerCase() === nameWords[prefix]) prefix++
    let terms = words.slice(prefix)
    if (question.newsSearchPhrase === undefined) {
      // Older detailed searches can use a platform-specific name such as "Mac mini M6 Geekbench scores".
      const modelIndex = terms.findIndex(word => /\d/u.test(word) && nameWords.includes(word.toLowerCase()))
      if (modelIndex >= 0) terms = [...terms.slice(modelIndex + 1), ...terms.slice(0, modelIndex)]
      terms = terms.slice(0, 2)
    }
    if (!terms.length) continue
    const query = capSearchQuery([name, ...terms].join(' '), PRODUCT_SEARCH_QUERY_CHARACTERS)
    const key = queryKey(query)
    if (key === queryKey(general.query)) continue
    const group = queries.get(key) ?? { query, questionIds: [] }
    group.questionIds.push(question.questionId)
    queries.set(key, group)
  }
  return [...queries.values()]
}

/**
 * Run the approved search intents and allocate reading slots after screening all discovery channels.
 * An optional follow-up searches approved unresolved questions within the remaining candidate allowance.
 * @param input - Product, exact approved plan, and explicit result bound.
 * @param adapters - Provider-neutral Web search and the run clock.
 * @param signal - Optional cancellation propagated to the Web provider.
 * @returns Screened pages, per-query outcomes, and cancellation state.
 */
export async function discoverCandidatePages(input: ProductDiscoveryInput,
  adapters: ProductDiscoveryAdapters, signal?: AbortSignal): Promise<ProductDiscoveryResult> {
  const { product, plan, maxResultsPerQuery } = input
  if (!isExecutableProductPlan(plan)) throw new RangeError('Product discovery requires approval of the current plan version')
  if (product.productId !== plan.productId) throw new RangeError('Product does not match the approved plan')
  if (!Number.isSafeInteger(maxResultsPerQuery) || maxResultsPerQuery < 1) {
    throw new RangeError('maxResultsPerQuery must be a positive integer')
  }
  const maximum = plan.limits?.maximumCandidatePages
  if (maximum !== undefined && (!Number.isSafeInteger(maximum) || maximum < 1)) {
    throw new RangeError('maximumCandidatePages must be a positive integer')
  }
  const limit = maxResultsPerQuery
  const gap = input.gapQuestionIds
  const attempts = input.existing?.searches.filter(isProductGapSearch) ?? []
  const triedDomains = new Set(attempts.flatMap(({ query }) => query.match(/ site:([a-z0-9.-]+)$/iu)?.slice(1) ?? []))
  if ((gap === undefined) !== (input.existing === undefined)
    || gap !== undefined && (new Set(gap).size !== gap.length
      || gap.some(questionId => !plan.questions.some(question => question.questionId === questionId))
      || gap.some(questionId => attempts.some(search => search.questionId === questionId))
      || gap.length + attempts.length > (plan.limits?.maximumGapSearches ?? (plan.conference ? 1 : 0)))
    || [...input.corroborationFor?.keys() ?? []].some(id => !gap?.includes(id))) {
    throw new RangeError('Product gap search exceeds the approved questions or search allowance')
  }
  let candidates = new Map(input.existing?.candidates.items.map(page => [candidateKey(page.url), page]))
  const failures: ProductFailure[] = [...input.existing?.candidates.failures ?? []]
  const searches: ProductSearchAttempt[] = [...input.existing?.searches ?? []]
  const newsSearches: ProductNewsSearchAttempt[] = [...input.existing?.newsSearches ?? []]
  const feedAttempts: ProductFeedAttempt[] = [...input.existing?.feedAttempts ?? []]
  const feedAttemptKeys = new Map<number, Set<string>>()
  const historyKeys = new Set<string>()
  const topicSourceAttempts: ProductTopicSourceAttempt[] = [...input.existing?.topicSourceAttempts ?? []]
  const topicSourceSkips = [...input.existing?.topicSourceSkips ?? []]
  const topicSourceLinks = [...input.existing?.topicSourceLinks ?? []]
  const topicRelevanceReviews: ProductTopicRelevanceReview[] = [...input.existing?.topicRelevanceReviews ?? []]
  const topicAttemptKeys = new Map<number, Set<string>>()
  const topicSourceCache = new Map<string, Promise<TopicSourceResult>>()
  const topicLinkKeys = new Set(topicSourceLinks.map(({ questionId, link }) => `${questionId}:${candidateKey(link.url)}`))
  const sites = productOfficialSites(product, plan)
  const pool = new ProductCandidatePool(product, plan, adapters.now, sites)
  const observed: WebSearchSource[] = [...input.initialSources ?? []]
  const webReviewContexts = new Map<string, {
    question: ProductPlan['questions'][number]
    query: string
    source: WebSearchSource
  }>()
  const batches: {
    search: { recordedCount: number; truncated: boolean }
    keys: Set<string>
    selectedPageIds?: CandidatePage['candidatePageId'][]
  }[] = []
  const seenSearchKeys = new Set<string>()
  const webTopicHits = new Set<ProductQuestionId>()
  const fallbackKeys = new Set<string>()
  const agendaSearchKeys = new Set<string>()
  const conferenceEntryParents = new Map<string, string>()
  const conferenceLinkedKeys = new Set<string>()
  const conferenceRelatedHosts = new Set<string>()
  const official = product.officialUrl === undefined ? undefined : new URL(product.officialUrl)
  const startedAt = Date.parse(adapters.now())
  const maximumElapsedMinutes = plan.limits?.maximumElapsedMinutes
  if (maximumElapsedMinutes !== undefined && (!Number.isFinite(maximumElapsedMinutes) || maximumElapsedMinutes <= 0)) {
    throw new RangeError('maximumElapsedMinutes must be positive')
  }
  const remainingTimeMs = () => maximumElapsedMinutes === undefined ? Infinity
    : maximumElapsedMinutes * 60_000 - (Date.parse(adapters.now()) - startedAt)
  if (official !== undefined && official.protocol !== 'https:' && official.protocol !== 'http:') {
    throw new RangeError('Product officialUrl must be HTTP(S)')
  }
  if (plan.conference && official && input.existing) {
    const byId = new Map(input.existing.candidates.items.map(page => [page.candidatePageId, page]))
    for (const page of input.existing.candidates.items) {
      if (page.screening.status !== 'selected' || input.unavailablePages?.has(page.candidatePageId)
        || conferenceRelatedHosts.size >= 2) continue
      const url = parseCandidateUrl(page.url)
      const host = url?.hostname
      if (!url || !host || withinDomain(host, official.hostname)) continue
      if (page.followedFrom?.some((ref) => {
        const parentHost = parseCandidateUrl(byId.get(ref.candidatePageId)?.url ?? '')?.hostname
        return withinDomain(parentHost, official.hostname)
      }) || rankConferenceSource(product, plan.conference, page.title ?? '',
        url, false, true).agendaPriority > 0) conferenceRelatedHosts.add(host)
    }
  }
  const candidateLimit = maximum ?? Number.POSITIVE_INFINITY
  /** Plans that carry confirmed focus directions search every site, not a reviewed host list. */
  const focusDriven = plan.focus !== undefined || plan.conference !== undefined
  function recordGap(page: CandidatePage, questionId: ProductQuestionId): 'recorded' | 'ignored' | 'limit' {
    const key = candidateKey(page.url)
    const prior = candidates.get(key)
    if (prior && (prior.screening.status === 'selected' || page.screening.status !== 'selected')) return 'ignored'
    if (!prior && candidates.size >= candidateLimit) {
      if (page.screening.status !== 'selected') return 'limit'
      const replaced = [...candidates].findLast(([, entry]) => plan.conference
        && input.unavailablePages?.has(entry.candidatePageId))
        ?? [...candidates].findLast(([, entry]) => entry.screening.status !== 'selected')
      if (!replaced) return 'limit'
      candidates.delete(replaced[0])
    }
    candidates.set(key, {
      ...page,
      ...(prior && {
        candidatePageId: prior.candidatePageId, url: prior.url, discoveredAt: prior.discoveredAt, title: page.title ?? prior.title,
      }),
      questionIds: [...new Set([...(prior?.questionIds ?? []), questionId])],
    })
    return prior ? 'ignored' : 'recorded'
  }
  if (gap === undefined && !signal?.aborted) {
    if (plan.conference?.agendaUrl) {
      pool.observe({ url: plan.conference.agendaUrl }, 0, 'conference-agenda', plan.questions.map(q => q.questionId))
    } else if (plan.conference && product.officialUrl) {
      // A user-approved conference URL is an entry to inspect, even when search misses it.
      pool.observe({ url: product.officialUrl }, 0, 'conference-entry', plan.questions.map(q => q.questionId))
    }
    // A concrete official page is an explicit reading lead, not only a host identity.
    const seeds = [
      ...official !== undefined && official.pathname !== '/' && product.officialUrl !== undefined
        ? [{ url: product.officialUrl }] : [],
      ...input.initialSources ?? [],
    ]
    seeds.forEach((seed, rank) => {
      const key = pool.observe(seed, rank, 'web')
      const question = plan.questions[0]
      if (question) webReviewContexts.set(key, { question, query: question.searchQueries?.join(' | ') ?? question.text,
        source: seed })
    })
  }
  // Skip unrelated entries when a provider reads a bounded feed. Retained links still compete in the common pool.
  const acceptFeedLink = (link: OfficialLink): boolean => {
    if (!plan.conference) return pool.matchesFeed(link)
    const url = parseCandidateUrl(link.url)
    if (!url) return false
    if (/\/(?:accounts?|login|sign-in|signup|cart|checkout|volunteer|sponsorship|sponsors|hotels|travel|transit|donate)(?:\/|$)/iu
      .test(url.pathname)
      && !/\/(?:schedule|agenda|sessions|talks|presentations|videos)(?:\/|$)/iu.test(url.pathname)) return false
    if (official && !withinDomain(url.hostname, official.hostname)
      && (!link.sourceUrl || !withinDomain(parseCandidateUrl(link.sourceUrl)?.hostname, official.hostname)
        || !conferenceRelatedMaterialLink(link))) return false
    const ranked = rankConferenceSource(product, plan.conference, link.title ?? '', url,
      withinDomain(url.hostname, official?.hostname ?? '')
        || Boolean(link.sourceUrl && official && withinDomain(parseCandidateUrl(link.sourceUrl)?.hostname, official.hostname)), true)
    const entryEdition = official && rankConferenceSource(product, plan.conference, '', official, true, false).editionPage
    const programmeLink = /议程|日程|分论坛|场次|演讲|回放|\b(?:agenda|schedule|sessions|talks|videos|transcripts)\b/iu
      .test(`${link.title ?? ''} ${url.pathname}`)
    return !ranked.conflicting && (ranked.editionPage || Boolean(entryEdition && programmeLink
      && ranked.agendaPriority > 0))
  }
  const readFeed = async (requestUrl: string, hint?: URL, hintSource = '搜索结果推断') => {
    if (signal?.aborted || !adapters.officialFeed) return
    const accept = hint ? (link: OfficialLink) => {
      const url = parseCandidateUrl(link.url)
      return url?.origin === hint.origin && !url.username && !url.password
        && candidateKey(link.url) !== candidateKey(hint.href) && acceptFeedLink(link)
    } : acceptFeedLink
    const conference = plan.conference
    const feed = adapters.officialFeed
    const read = () => feed(requestUrl, accept, signal,
      conference ? true : undefined,
      conference ? (links, sourceUrl) => conferenceWaypoints(product, conference, links, sourceUrl) : undefined)
    await collectOfficial(requestUrl, read, accept, hint ? hintSource : undefined)
  }
  async function collectOfficial(requestUrl: string, read: () => Promise<OfficialFeedResult>,
    accept = acceptFeedLink, hintSource?: string): Promise<void> {
    if (signal?.aborted || !plan.conference && remainingTimeMs() <= 0) return
    try {
      const feed = await read()
      const accepted = feed.links.filter(accept)
      if (!plan.conference) observed.push(...accepted)
      const keys = new Set(accepted.map((link, rank) => pool.observe(link, rank, 'official-feed')))
      if (plan.conference) for (const link of accepted) {
        const key = candidateKey(link.url)
        agendaSearchKeys.add(key)
        if (link.sourceUrl) conferenceEntryParents.set(key, candidateKey(link.sourceUrl))
        const host = parseCandidateUrl(link.url)?.hostname
        if (host && official && !withinDomain(host, official.hostname) && link.sourceUrl
          && withinDomain(parseCandidateUrl(link.sourceUrl)?.hostname, official.hostname)) {
          conferenceLinkedKeys.add(key)
          if (conferenceRelatedHosts.size < 2) conferenceRelatedHosts.add(host)
        }
      }
      feedAttemptKeys.set(feedAttempts.length, keys)
      const allConferenceProbesFailed = Boolean(plan.conference && feed.probes?.length
        && feed.probes.every(probe => probe.status === 'failed'))
      feedAttempts.push({ source: 'official-feed', status: allConferenceProbesFailed ? 'failed' : 'success', requestUrl,
        probes: feed.probes ?? [], notes: hintSource ? [hintSource + '的会议导航入口，仅用于寻找目标届次材料。', ...feed.notes] : feed.notes,
        ...feed.probes ? { returnedCount: feed.probes.reduce((sum, probe) => sum + (probe.returnedCount ?? 0), 0) } : {},
        acceptedCount: accepted.length, pooledCount: keys.size, selectedCount: 0, attributedCount: 0 })
    } catch (error: unknown) {
      if (signal?.aborted) return
      const failure = productFailure('discovery', errorCategory(error), errorMessage(error), adapters.now())
      failures.push(failure)
      feedAttempts.push({ source: 'official-feed', status: 'failed', requestUrl,
        probes: [], pooledCount: 0, selectedCount: 0, attributedCount: 0, failureId: failure.failureId })
    }
  }
  if (gap === undefined && plan.conference && product.officialUrl !== undefined) await readFeed(product.officialUrl)
  // The approved prose and verified cache can bootstrap navigation even when no web provider works.
  if (gap === undefined && plan.conference && !product.officialUrl && !plan.conference.agendaUrl && input.conferenceNavigation) {
    const { origin, source } = input.conferenceNavigation
    const brand = conferenceBrand(product.developer)
    const entry = parseCandidateUrl(origin)
    if (brand && entry?.protocol === 'https:' && !entry.port && origin === entry.origin + '/' && organiserHost(entry.hostname, brand)) {
      await readFeed(entry.href, entry, source === 'plan' ? '获批计划正文提及' : '已核验议程缓存提供')
    }
  }
  const readIndex = adapters.web.fetchFullText?.bind(adapters.web) ?? adapters.web.fetch?.bind(adapters.web)
  async function readManufacturer(): Promise<void> {
    if (gap !== undefined || signal?.aborted || plan.conference || !official) return
    const feed = matchOfficialSite(official, sites)?.directory ? undefined : adapters.officialFeed
    if (feed) await collectOfficial(official.href, () => feed(official.href, acceptFeedLink, signal))
    if (!readIndex || !sites.length) return
    const entries = officialEntryUrls(sites, plan, official.href)
    if (!feed && matchOfficialSite(official, sites)) entries.unshift(official.href)
    const visited = new Set<string>()
    for (const url of entries) {
      if (signal?.aborted || remainingTimeMs() <= 0) break
      await collectOfficial(url, () => discoverOfficialEntry(url, { product, sites, accept: acceptFeedLink,
        maximumLinks: limit, fetch: target => readIndex({ url: target }, signal),
        shouldStop: () => !!signal?.aborted || remainingTimeMs() <= 0, visited }))
    }
  }
  if (!sites.length) await readManufacturer()
  const newsLeads: { link: OfficialLink; rank: number }[] = []
  async function searchNews(): Promise<void> {
    if (plan.conference || gap !== undefined || !adapters.newsFeed) return
    const acceptNews = (link: OfficialLink) => pool.matchesNews(link)
    let lastFailureMs = 0
    for (const request of productNewsQueries(product, plan)) {
      const remaining = remainingTimeMs()
      if (signal?.aborted || remaining <= lastFailureMs) {
        newsSearches.push({ ...request, status: 'skipped', reason: signal?.aborted ? 'cancelled' : 'elapsed_limit' })
        continue
      }
      try {
        let observed: NewsFeedResult | undefined
        const result = await adapters.newsFeed(request.query, acceptNews, signal, (report) => { observed = report })
        lastFailureMs = 0
        const links = 'links' in result ? result.links : result
        const accepted = links.filter(acceptNews)
        const keys = new Set(accepted.map((link, rank) => {
          if (!sites.length) return pool.observe(link, rank, 'news-feed')
          newsLeads.push({ link, rank })
          return candidateKey(link.url)
        }))
        const returnedCount = observed?.returnedCount ?? ('returnedCount' in result ? result.returnedCount : undefined)
        const counts = returnedCount === undefined ? {} : { returnedCount }
        const acceptedCount = observed?.acceptedCount ?? accepted.length
        newsSearches.push({ ...request, status: 'success', acceptedCount: keys.size, ...counts })
        feedAttemptKeys.set(feedAttempts.length, keys)
        feedAttempts.push({ source: 'news-feed', status: 'success', requestUrl: observed?.attempted[0] ?? newsFeedUrl(request.query),
          probes: observed?.attempted.map(url => ({ url, status: 'success' as const, ...counts,
            ...(observed?.acceptedCount !== undefined ? { acceptedCount: observed.acceptedCount } : {}) })) ?? [],
          ...counts, acceptedCount, pooledCount: keys.size, selectedCount: 0, attributedCount: 0 })
      } catch (error: unknown) {
        if (signal?.aborted) {
          newsSearches.push({ ...request, status: 'cancelled', reason: 'cancelled' })
        } else {
          if (Number.isFinite(remaining)) lastFailureMs = Math.max(0, remaining - remainingTimeMs())
          const failure = productFailure('discovery', errorCategory(error), errorMessage(error), adapters.now())
          failures.push(failure)
          newsSearches.push({ ...request, status: 'failed', failureId: failure.failureId })
          feedAttempts.push({ source: 'news-feed', status: 'failed', requestUrl: newsFeedUrl(request.query),
            probes: [], pooledCount: 0, selectedCount: 0, attributedCount: 0, failureId: failure.failureId })
        }
      }
    }
  }
  // A subject with no site has no host to crawl, so the record supplies what the
  // engines only rank: published papers, released code, and what practitioners said.
  const topicFeed = gap === undefined && !official && !plan.conference ? adapters.topicFeed : undefined
  if (topicFeed) await searchNews()
  if (topicFeed && !signal?.aborted) {
    for (const question of plan.questions) {
      const runTopic = async (term: string, source?: TopicSource): Promise<boolean> => {
        const phrase = topicSourceTerms(term, source !== undefined)
        const year = /\b(20\d{2})\b/u.exec(term)?.[1] ?? ''
        const requestKey = `${source ?? 'all'}:${phrase.toLowerCase()}:${year}`
        if (!phrase) return false
        try {
          const accept = (link: OfficialLink): boolean => pool.matchesFeed(link, [term])
          let request = topicSourceCache.get(requestKey)
          if (request === undefined) {
            request = topicFeed(term, signal, source, adapters.reviewTopicLinks !== undefined)
            topicSourceCache.set(requestKey, request)
          }
          const result = await request
          const lowStarNames = new Set(result.scans.flatMap(scan => scan.githubParse ?? [])
            .filter(item => item.outcome === 'accepted' && item.stars !== undefined
              && item.stars < GITHUB_MINIMUM_STARS)
            .map(item => item.fullName).filter((name): name is string => name !== undefined))
          const isLowStar = (link: TopicSourceLink): boolean => link.source === 'github'
            && lowStarNames.has(link.sourceId)
          let reviews: ReadonlyMap<string, ProductTopicRelevanceReview> | undefined
          let reviewStatus: 'not_requested' | 'completed' | 'failed' = 'not_requested'
          if (adapters.reviewTopicLinks && result.links.length) {
            const regular = result.links.filter(link => !isLowStar(link))
            const low = result.links.filter(isLowStar)
            const valid: ProductTopicRelevanceReview[] = []
            reviewStatus = 'completed'
            for (const group of [regular, ...low.map(link => [link])].filter(group => group.length)) {
              try {
                const proposed = await adapters.reviewTopicLinks(question.text, term, group, signal)
                const known = new Set(group.map(link => candidateKey(link.url)))
                valid.push(...proposed.filter(item => known.has(candidateKey(item.url)))
                  .map(item => ({ ...item, questionId: question.questionId, query: term })))
              } catch (error: unknown) {
                reviewStatus = 'failed'
                failures.push(productFailure('discovery', errorCategory(error), errorMessage(error), adapters.now()))
              }
            }
            topicRelevanceReviews.push(...valid)
            reviews = new Map(valid.map(item => [candidateKey(item.url), item]))
          }
          let trySecondQuery = false
          for (const scan of result.scans) {
            const rejections: { url: string; reason: 'unrelated' | 'metadata' }[] = []
            const accepted = (scan.status === 'failed' ? [] : result.links).filter((link) => {
              if (link.source !== scan.source) return false
              const review = reviews?.get(candidateKey(link.url))
              if (isLowStar(link) && review?.judgment !== 'direct') {
                rejections.push({ url: link.url, reason: review?.judgment === 'unrelated' ? 'unrelated' : 'metadata' })
                return false
              }
              if (review?.judgment === 'unrelated') {
                rejections.push({ url: link.url, reason: 'unrelated' })
                return false
              }
              const keep = review === undefined ? accept(link) : pool.matchesFeed(link, [term], true)
              if (!keep) rejections.push({ url: link.url, reason: 'metadata' })
              return keep
            })
            if (scan.source === source && scan.status === 'success') {
              const reviewedWithoutMatch = source === 'github' && accepted.length === 0
                && reviewStatus === 'completed' && result.links.length > 0
                && result.links.every(link => reviews?.has(candidateKey(link.url)))
              if (scan.returnedCount === 0 || reviewedWithoutMatch) trySecondQuery = true
            }
            const keys = new Set<string>()
            accepted.forEach((link, rank) => {
              const key = pool.observe(link, rank, `topic-feed:${link.source}`, [question.questionId],
                reviews?.get(candidateKey(link.url))?.judgment)
              keys.add(key)
              const linkKey = `${question.questionId}:${key}`
              if (topicLinkKeys.has(linkKey)) return
              topicLinkKeys.add(linkKey)
              topicSourceLinks.push({ questionId: question.questionId, link })
            })
            topicAttemptKeys.set(topicSourceAttempts.length, keys)
            topicSourceAttempts.push({ ...scan, questionId: question.questionId, query: phrase, plannedQuery: term,
              reviewStatus: scan.status === 'success' && result.links.some(link => link.source === scan.source)
                ? reviewStatus : 'not_requested',
              rejections,
              acceptedCount: accepted.length, pooledCount: keys.size, selectedCount: 0 })
            if (scan.status === 'failed') failures.push(productFailure('discovery', 'upstream_error',
              `${scan.source} topic source failed: ${scan.error ?? 'Unknown error'}`, adapters.now()))
          }
          return trySecondQuery
        } catch (error: unknown) {
          failures.push(productFailure('discovery', errorCategory(error), errorMessage(error), adapters.now()))
          return false
        }
      }
      if (question.sourceQueries !== undefined) {
        const sources: readonly { key: keyof typeof question.sourceQueries; source: TopicSource }[] = [
          { key: 'arxiv', source: 'arxiv' }, { key: 'github', source: 'github' },
          { key: 'hackerNews', source: 'hacker-news' },
        ]
        for (const { key, source } of sources) {
          const spec = question.sourceQueries[key]
          if ('skipReason' in spec) {
            topicSourceSkips.push({ questionId: question.questionId, source, reason: spec.skipReason })
            continue
          }
          const [firstQuery, secondQuery] = spec
          if (firstQuery === undefined) continue
          const trySecondQuery = await runTopic(firstQuery, source)
          if (trySecondQuery && secondQuery !== undefined && secondQuery !== firstQuery && !signal?.aborted) {
            await runTopic(secondQuery, source)
          }
        }
      } else {
        /** Earlier approved plans retain their two-query, all-source behavior. */
        const seenPhrases = new Set<string>()
        for (const term of question.searchQueries ?? question.searchTerms ?? []) {
          const phrase = topicSourceTerms(term)
          const year = /\b(20\d{2})\b/u.exec(term)?.[1] ?? ''
          const key = `${phrase.toLowerCase()}:${year}`
          if (!phrase || seenPhrases.has(key)) continue
          if (seenPhrases.size >= 2) break
          seenPhrases.add(key)
          await runTopic(term)
        }
      }
    }
  }
  type PlannedSearch = {
    query: string
    question: ProductPlan['questions'][number]
    ids: Set<ProductQuestionId>
    alternatives?: readonly ('duckduckgo' | 'yahoo')[]
    indexRecovery?: boolean
    conferenceRecovery?: boolean
    targeted?: OfficialQuery
  }
  const queryGroups = new Map<string, PlannedSearch>()
  const firstQuestion = plan.questions[0]
  let agendaQuery: string | undefined
  let indexRecoveryQuery: string | undefined
  let relatedSourceQuery: string | undefined
  if (gap === undefined && plan.conference && !plan.conference.agendaUrl && firstQuestion) {
    const indexQueries = conferenceIndexQueries(product, plan.conference, official?.hostname)
    agendaQuery = indexQueries[0]
    for (const query of indexQueries) {
      queryGroups.set(`query:${queryKey(query)}`, { query, question: firstQuestion,
        ids: new Set(plan.questions.map(q => q.questionId)) })
    }
    if (!feedAttempts.some(attempt => attempt.source === 'official-feed' && (attempt.acceptedCount ?? 0) > 0)) {
      relatedSourceQuery = conferenceRelatedSourceQuery(product, plan.conference)
      queryGroups.set(`query:${queryKey(relatedSourceQuery)}`, { query: relatedSourceQuery,
        question: firstQuestion, ids: new Set(plan.questions.map(q => q.questionId)) })
    }
    indexRecoveryQuery = conferenceIndexRecoveryQuery(product, plan.conference, official?.hostname)
    if (indexRecoveryQuery && !indexQueries.includes(indexRecoveryQuery)) {
      queryGroups.set(`query:${queryKey(indexRecoveryQuery)}`, { query: indexRecoveryQuery,
        question: firstQuestion, ids: new Set(plan.questions.map(q => q.questionId)), indexRecovery: true })
    }
  }
  const conferenceIndexSearches = new Set(plan.conference && !plan.conference.agendaUrl
    ? [...conferenceIndexQueries(product, plan.conference, official?.hostname),
      ...(relatedSourceQuery ? [relatedSourceQuery] : []),
      ...(indexRecoveryQuery ? [indexRecoveryQuery] : [])] : [])
  for (const question of plan.questions.filter(item => gap === undefined || gap.includes(item.questionId))) {
    const fallback = productSearchQuery(product, question.text, question.searchTerms)
    for (const original of gap === undefined && question.searchQueries?.length ? question.searchQueries : [fallback]) {
      const query = plan.conference ? conferenceSearchQuery(product, plan.conference, original) : original
      const key = gap === undefined && question.searchQueries?.length ? `query:${queryKey(query)}` : `question:${question.questionId}`
      const group = queryGroups.get(key) ?? { query, question, ids: new Set<ProductQuestionId>() }
      group.ids.add(question.questionId)
      queryGroups.set(key, group)
    }
  }
  // Deferred alternatives run after every primary query, when coverage across each question is known.
  const queries = [...queryGroups.values()]
  const retriedQuestions = new Set<ProductQuestionId>()
  let alternativeSearchCount = 0
  let indexCandidateFound = false
  const webLeads: { source: ProductSearchSource; rank: number; ids: ReadonlySet<ProductQuestionId> }[] = []
  const webFailures: ProductFailure[] = []
  async function searchWeb({ question, query: firstPassQuery, ids, alternatives, targeted, indexRecovery,
    conferenceRecovery }: PlannedSearch): Promise<void> {
    if (indexRecovery && indexCandidateFound) return
    if (alternatives && (alternativeSearchCount >= 4
      || [...ids].every(id => webTopicHits.has(id) || retriedQuestions.has(id)))) return
    const primaryId = input.corroborationFor?.get(question.questionId)
    const retained = [...candidates.values()]
    const primary = primaryId === undefined ? undefined : retained.find(page => page.candidatePageId === primaryId)
    const primaryHost = primary === undefined ? undefined : parseCandidateUrl(primary.url)?.hostname
    // A focus plan searches the open web; only a legacy plan searches inside its reviewed hosts.
    const domains = plan.conference && primaryId === undefined ? [...new Set([
      ...conferenceRelatedHosts,
      ...official ? [official.hostname] : [],
      ...plan.conference.agendaUrl ? [new URL(plan.conference.agendaUrl).hostname] : [],
      ...plan.additionalSites?.map(site => site.domain) ?? [],
    ])] : focusDriven ? []
      : primaryId === undefined ? [
        ...official === undefined ? [] : [official.hostname],
        ...plan.sourcePublishers?.map(item => item.domain) ?? [],
      ]
        : primary === undefined ? [] : productCorroborationDomains(product, plan, primary)
    const available = retained.filter(page => !input.unavailablePages?.has(page.candidatePageId))
    const readableRelatedHost = plan.conference && primaryId === undefined
      ? [...conferenceRelatedHosts].find(host => available.some(page =>
        page.screening.status === 'selected' && withinDomain(parseCandidateUrl(page.url)?.hostname, host))
        && (!conferenceRecovery || !triedDomains.has(host)))
      : undefined
    const failedHosts = new Map<string, number>()
    if (plan.conference) for (const page of retained) if (input.unavailablePages?.has(page.candidatePageId)) {
      const host = parseCandidateUrl(page.url)?.hostname
      if (host) failedHosts.set(host, (failedHosts.get(host) ?? 0) + 1)
    }
    const viableRelatedHost = readableRelatedHost && (failedHosts.get(readableRelatedHost) ?? 0) < 2
      ? readableRelatedHost : undefined
    const eligibleDomains = plan.conference ? domains.filter(host =>
      (failedHosts.get(host) ?? 0) < 2 && (!conferenceRecovery || !triedDomains.has(host))) : domains
    const domain = gap === undefined ? undefined : viableRelatedHost
      ?? gapSearchDomain(eligibleDomains, available, triedDomains)
    if (gap !== undefined && domain === undefined && !focusDriven) return
    if (primaryId !== undefined && primary === undefined) return
    const reason = targeted ? 'official_site' : conferenceRecovery ? 'conference_source_recovery' : alternatives ? 'product_web_recovery'
      : primaryId === undefined ? 'evidence_gap' : 'corroboration_gap'
    const selectedPageIds: CandidatePage['candidatePageId'][] = []
    const attempt = targeted ? { officialSearch: { questionIds: [...ids], matchedCount: 0, selectedPageIds } } : {}
    const terms = domain === undefined ? [] : [...productQuestionTerms(question.text)]
    const topic = plan.conference && gap && input.conferenceGapTopic
      && question.text.normalize('NFKC').includes(input.conferenceGapTopic) ? input.conferenceGapTopic : undefined
    const query = topic && plan.conference
      ? [conferenceRecovery ? conferenceTextMaterialQuery(product, plan.conference)
        : conferenceRelatedSourceQuery(product, plan.conference), topic, domain && 'site:' + domain].filter(Boolean).join(' ')
      : plan.conference && gap !== undefined && conferenceRecovery
        ? [conferenceTextMaterialQuery(product, plan.conference), domain && `site:${domain}`]
          .filter(Boolean).join(' ')
        : plan.conference && gap !== undefined && domain === undefined
          ? conferenceRelatedSourceQuery(product, plan.conference)
          : domain === undefined ? firstPassQuery
            : plan.conference ? `${conferenceRelatedSourceQuery(product, plan.conference)} site:${domain}`
              : [product.name, terms.join(' ') || question.text, plan.sourceCriteria?.productVersion,
                plan.sourceCriteria?.region, `site:${domain}`].filter(Boolean).join(' ').trim()
    const remainingMs = remainingTimeMs()
    const elapsed = remainingMs <= 0
    if (signal?.aborted || elapsed || gap !== undefined && !hasProductCandidateCapacity(
      plan.conference ? retained.filter(page => !input.unavailablePages?.has(page.candidatePageId)) : retained,
      candidateLimit)) {
      searches.push({ ...attempt, questionId: question.questionId, query, status: 'skipped', truncated: true,
        reason: signal?.aborted ? 'cancelled' : elapsed ? 'elapsed_limit' : 'candidate_limit' })
      return
    }
    try {
      if (domain !== undefined) triedDomains.add(domain)
      let result: Awaited<ReturnType<ProductSearchAdapter['search']>>
      if (alternatives) {
        alternativeSearchCount++
        for (const id of ids) retriedQuestions.add(id)
        const timeout = AbortSignal.timeout(Math.ceil(Math.min(20_000, remainingMs)))
        result = await searchProductAlternatives(alternatives, query, Math.min(limit, 10),
          signal ? AbortSignal.any([signal, timeout]) : timeout)
      } else {
        result = await adapters.web.search({ query, maxResults: limit,
          ...(plan.conference && { conferenceInsight: true }) }, signal)
        if (!targeted && gap === undefined && official && result.windowsSearchAlternatives?.length) {
          queries.push({ question, query, ids, alternatives: result.windowsSearchAlternatives })
        }
      }
      const channels = new Map<string, { returnedCount: number; newDistinctCount: number }>()
      const queryKeys = new Set<string>()
      const sources = targeted ? result.sources.filter((source) => {
        const url = parseCandidateUrl(source.url)
        return url !== null && matchesOfficialQuery(url, targeted)
          && pool.matchesFeed(source)
      }) : result.sources
      if (attempt.officialSearch) attempt.officialSearch.matchedCount = sources.length
      for (const source of sources) {
        const channel = searchChannel(source)
        const counts = channels.get(channel) ?? { returnedCount: 0, newDistinctCount: 0 }
        counts.returnedCount++
        const key = candidateKey(source.url)
        if (!seenSearchKeys.has(key) && !queryKeys.has(key)) counts.newDistinctCount++
        queryKeys.add(key)
        channels.set(channel, counts)
      }
      const newDistinctCount = [...queryKeys].filter(key => !seenSearchKeys.has(key)).length
      for (const key of queryKeys) seenSearchKeys.add(key)
      if (conferenceIndexSearches.has(query)) {
        indexCandidateFound ||= result.sources.some((source) => {
          const url = parseCandidateUrl(source.url)
          if (!url || !plan.conference || !official || !withinDomain(url.hostname, official.hostname)) return false
          const ranked = rankConferenceSource(product, plan.conference, source.title ?? '', url, true, true,
            source.snippet ?? '')
          return ranked.editionPage && ranked.agendaPriority > 0
        })
      }
      const search = { ...attempt, questionId: question.questionId, query, status: 'success' as const,
        returnedCount: result.sources.length, recordedCount: 0, newDistinctCount,
        sourceChannels: [...channels].map(([channel, counts]) => ({ channel, ...counts })),
        ...(result.content ? { providerStatus: result.content.slice(0, 1200) } : {}),
        truncated: result.truncated,
        ...gap === undefined && !alternatives && !targeted ? {} : { reason } }
      if (gap === undefined) {
        const keys = new Set(sources.map((source, rank) => {
          if (pool.matchesFeed(source, [query]) && scoreTopicRelevance(source, [query]).relevant
            && (official === undefined || namesDistinctProductTerm(source, product))) {
            for (const id of ids) webTopicHits.add(id)
          }
          webLeads.push({ source, rank, ids })
          const key = candidateKey(source.url)
          if (conferenceIndexSearches.has(query)) agendaSearchKeys.add(key)
          if (!webReviewContexts.has(key)) webReviewContexts.set(key, { question, query, source })
          return key
        }))
        batches.push({ search, keys, ...(targeted && { selectedPageIds }) })
      } else {
        const pages = result.sources.map(source => pool.screen(source, ids, searchChannel(source)).page)
        const knownMaterials = topic ? new Set([...candidates.keys()].map(conferenceMaterialKey)) : undefined
        for (const page of pages.toSorted((a, b) => Number(b.screening.status === 'selected') - Number(a.screening.status === 'selected'))) {
          const host = parseCandidateUrl(page.url)?.hostname
          if (domain !== undefined && !withinDomain(host, domain)) continue
          if (focusDriven && primaryHost !== undefined && !distinctHosts(primaryHost, host)) continue
          if (topic && plan.conference) {
            const url = parseCandidateUrl(page.url)
            const title = (page.title ?? '').normalize('NFKC')
            if (!url || page.screening.status !== 'selected' || knownMaterials?.has(conferenceMaterialKey(candidateKey(page.url)))
              || /\.ics\/?$/iu.test(url.pathname)
              || !questionTermHits({ url: '', title }, { names: [], designators: [],
                questionTerms: new Set([topic.toLowerCase()]) }).length
              || !rankConferenceSource(product, plan.conference, title, url,
                !!official && withinDomain(url.hostname, official.hostname), false).editionPage) continue
            const outcome = recordGap({ ...page, discoveryChannel: (page.discoveryChannel ?? 'web') + ':conference-gap' },
              question.questionId)
            if (outcome === 'recorded') search.recordedCount++
            if (outcome !== 'ignored') break
            continue
          }
          const outcome = recordGap(page, question.questionId)
          if (outcome === 'limit') { search.truncated = true; break }
          if (outcome === 'recorded') search.recordedCount += 1
        }
      }
      searches.push(search)
      if (plan.conference && gap !== undefined && !conferenceRecovery && !alternatives
        && search.recordedCount === 0) {
        queries.push({ query: firstPassQuery, question, ids, conferenceRecovery: true })
      }
    } catch (error) {
      if (signal?.aborted) {
        searches.push({ ...attempt, questionId: question.questionId, query, status: 'cancelled', truncated: false,
          ...gap === undefined && !alternatives && !targeted ? {} : { reason } })
        return
      }
      const failure = productFailure('discovery', errorCategory(error), errorMessage(error), adapters.now())
      webFailures.push(failure)
      searches.push({ ...attempt, questionId: question.questionId, query, status: 'failed',
        truncated: false, failureId: failure.failureId,
        ...gap === undefined && !alternatives && !targeted ? {} : { reason } })
      if (plan.conference && gap !== undefined && !conferenceRecovery && !alternatives) {
        queries.push({ query: firstPassQuery, question, ids, conferenceRecovery: true })
      }
    }
  }
  async function searchWebQueue(): Promise<void> {
    for (const query of queries) await searchWeb(query)
  }
  // Start independent channels together. Allocate in source order so arrival time never decides a reading slot.
  const [reviews] = await Promise.all([
    gap === undefined && sites.length && readIndex ? discoverReviews(product, { fetch: readIndex,
      maximumLinks: limit, shouldStop: () => !!signal?.aborted || remainingTimeMs() <= 0, ...signal && { signal } }) : [],
    searchWebQueue(), topicFeed ? undefined : searchNews(), sites.length ? readManufacturer() : undefined,
  ])
  for (const { link, rank } of newsLeads) pool.observe(link, rank, 'news-feed')
  for (const result of reviews) {
    const { source, requestUrl, returnedCount } = result
    const accepted = result.links.filter(acceptFeedLink)
    const keys = new Set(accepted.map((link, rank) => pool.observe(link, rank, source)))
    const failure = result.failure === undefined ? undefined
      : productFailure('discovery', errorCategory(result.failure), result.failure.message, adapters.now())
    if (failure) failures.push(failure)
    feedAttemptKeys.set(feedAttempts.length, keys)
    feedAttempts.push({ source, requestUrl, status: failure ? 'failed' : 'success', probes: [],
      returnedCount, acceptedCount: accepted.length, pooledCount: keys.size, selectedCount: 0, attributedCount: 0,
      ...failure && { failureId: failure.failureId } })
  }
  if (sites.length && gap === undefined && !signal?.aborted) {
    for (const { source } of webLeads) if (pool.matchesFeed(source)) observed.push(source)
    for (const { link } of newsLeads) observed.push(link)
    for (const targeted of officialQueries(product, plan, sites, observed)) {
      if (signal?.aborted) break
      await searchWeb({ ...targeted, targeted })
    }
  }
  for (const { source, rank, ids } of webLeads) pool.observe(source, rank, searchChannel(source), ids)
  if (gap === undefined && plan.focus && official && !plan.conference && !signal?.aborted) {
    adapters.historicalSources?.forEach((source, rank) => {
      if (pool.matchesFeed(source)) historyKeys.add(pool.observe(source, rank, 'history'))
    })
  }
  failures.push(...webFailures)
  if (gap === undefined && adapters.fallbackWeb && !signal?.aborted) {
    let fallbackCount = 0
    for (const question of plan.questions) {
      if (fallbackCount >= 2 || signal?.aborted) break
      if (webTopicHits.has(question.questionId)) continue
      if (maximumElapsedMinutes !== undefined
        && Date.parse(adapters.now()) - startedAt >= maximumElapsedMinutes * 60_000) break
      const planned = question.searchQueries ?? []
      const query = (question === firstQuestion ? agendaQuery : undefined)
        ?? planned.find(item => /[a-z]/iu.test(item) && !/\p{Script=Han}/u.test(item))
        ?? planned[0] ?? productSearchQuery(product, question.text, question.searchTerms)
      if (!query) continue
      fallbackCount++
      try {
        const result = await adapters.fallbackWeb.search({ query, maxResults: Math.min(limit, 5) }, signal)
        const sources = result.sources.slice(0, Math.min(limit, 5))
        const ids = new Set([question.questionId])
        const keys = new Set(sources.map((source, rank) => {
          const engine = 'engine' in source && typeof source.engine === 'string' ? source.engine : 'exa'
          const attributed = { ...source, engine }
          const key = pool.observe(attributed, rank, searchChannel(attributed), ids)
          if (conferenceIndexSearches.has(query)) agendaSearchKeys.add(key)
          fallbackKeys.add(key)
          webReviewContexts.set(key, { question, query, source: attributed })
          return key
        }))
        const newDistinctCount = [...keys].filter(key => !seenSearchKeys.has(key)).length
        const search = { questionId: question.questionId, query, status: 'success' as const,
          returnedCount: result.sources.length, recordedCount: 0,
          newDistinctCount,
          sourceChannels: [{ channel: 'web:exa', returnedCount: result.sources.length,
            newDistinctCount }],
          truncated: result.truncated || sources.length < result.sources.length, reason: 'fallback_search' }
        searches.push(search)
        for (const key of keys) seenSearchKeys.add(key)
        batches.push({ search, keys })
      } catch (error) {
        if (signal?.aborted) {
          searches.push({ questionId: question.questionId, query, status: 'cancelled', truncated: false,
            reason: 'fallback_search' })
          break
        }
        const failure = productFailure('discovery', errorCategory(error), errorMessage(error), adapters.now())
        failures.push(failure)
        searches.push({ questionId: question.questionId, query, status: 'failed', truncated: false,
          failureId: failure.failureId, reason: 'fallback_search' })
      }
    }
  }
  if (gap === undefined) {
    if (product.officialUrl === undefined && adapters.reviewTopicLinks) {
      const reviewedWeb = new Set<string>()
      const reviewLimit = Math.min(Number.isFinite(candidateLimit) ? candidateLimit * 2 : 24, 24)
      const nearMissLimit = Math.min(2, Math.ceil(reviewLimit / 4))
      const reviewable: { key: string; page: CandidatePage; questionId: ProductQuestionId }[] = []
      for (const [key, context] of webReviewContexts) {
        if (!pool.reviewableWebNearMiss(context.source)) continue
        const page = pool.screen(context.source, new Set([context.question.questionId]), 'web').page
        if (page.screening.status === 'excluded') reviewable.push({ key, page,
          questionId: context.question.questionId })
      }
      const ordered = reviewable.toSorted((a, b) => Number(fallbackKeys.has(b.key)) - Number(fallbackKeys.has(a.key)))
      const nearMisses: typeof reviewable = []
      const representedQuestions = new Set<ProductQuestionId>()
      for (const item of ordered) {
        if (nearMisses.length >= nearMissLimit) break
        if (representedQuestions.has(item.questionId)) continue
        nearMisses.push(item)
        representedQuestions.add(item.questionId)
      }
      for (const item of ordered) {
        if (nearMisses.length >= nearMissLimit) break
        if (!nearMisses.includes(item)) nearMisses.push(item)
      }
      const nearMissKeys = new Set(nearMisses.map(({ key }) => key))
      while (reviewedWeb.size < reviewLimit) {
        const provisional = pool.allocate(candidateLimit, agendaSearchKeys, conferenceLinkedKeys)
        const pending = [...nearMisses.map(({ page }) => page),
          ...[...provisional.values()].filter(page => page.screening.status === 'selected')].filter(page =>
          webReviewContexts.has(candidateKey(page.url)) && !reviewedWeb.has(candidateKey(page.url)))
          .slice(0, reviewLimit - reviewedWeb.size)
        if (!pending.length) break
        const groups = new Map<ProductQuestionId, CandidatePage[]>()
        for (const page of pending) {
          const context = webReviewContexts.get(candidateKey(page.url))
          if (!context) continue
          groups.set(context.question.questionId, [...groups.get(context.question.questionId) ?? [], page])
          reviewedWeb.add(candidateKey(page.url))
        }
        for (const pages of groups.values()) {
          const context = webReviewContexts.get(candidateKey(pages[0]?.url ?? ''))
          if (!context) continue
          const links = pages.map((page) => {
            const source = webReviewContexts.get(candidateKey(page.url))?.source
            return { url: page.url, ...(source?.title && { title: source.title }),
              ...(source?.snippet && { snippet: source.snippet }),
              ...(source?.publishedAt && { publishedAt: source.publishedAt }) }
          })
          try {
            const proposed = await adapters.reviewTopicLinks(context.question.text, context.query, links, signal)
            const known = new Set(links.map(link => candidateKey(link.url)))
            for (const item of proposed.filter(item => known.has(candidateKey(item.url)))) {
              topicRelevanceReviews.push({ ...item, questionId: context.question.questionId, query: context.query })
              pool.judge(item.url, nearMissKeys.has(candidateKey(item.url)) && item.judgment !== 'direct'
                ? 'unrelated' : item.judgment)
            }
          } catch (error: unknown) {
            failures.push(productFailure('discovery', errorCategory(error), errorMessage(error), adapters.now()))
          }
        }
      }
    }
    const conference = plan.conference
    if (conference && !product.officialUrl && !conference.agendaUrl && adapters.officialFeed
      && !signal?.aborted && ![...webReviewContexts.values()].some(({ source }) => {
      const url = parseCandidateUrl(source.url)
      if (!url) return false
      const rank = rankConferenceSource(product, conference, source.title ?? '', url, false, true)
      return rank.editionPage && rank.agendaPriority > 0
    })) {
      const sources = [...webReviewContexts.values()].map(item => item.source)
      const hint = conferenceNavigationSeed(product, sources)
      const homepage = hint ?? organiserHomepage(product.developer, sources)
      if (homepage && !feedAttempts.some(item => item.source === 'official-feed'
        && (item.requestUrl === homepage.href || (item.acceptedCount ?? 0) > 0))) {
        await readFeed(homepage.href, homepage, hint ? '搜索结果推断' : '搜索结果中主办方首页提供')
      }
    }
    candidates = pool.allocate(candidateLimit, agendaSearchKeys, conferenceLinkedKeys)
    if (plan.conference) for (const [key, parentKey] of conferenceEntryParents) {
      const page = candidates.get(key), parent = candidates.get(parentKey)
      if (!page || !parent || page.screening.status !== 'selected') continue
      candidates.set(key, { ...page, followedFrom: [...page.followedFrom ?? [], {
        candidatePageId: parent.candidatePageId, url: page.url,
        reason: official ? 'Conference material link found on the approved entry page.'
          : 'Conference material link found through a navigation hint.',
      }] })
    }
    for (const [index, keys] of feedAttemptKeys) {
      const attempt = feedAttempts[index]
      const selectedPageIds = [...keys].flatMap((key) => {
        const page = candidates.get(key)
        return page?.screening.status === 'selected' ? [page.candidatePageId] : []
      })
      if (attempt) feedAttempts[index] = { ...attempt,
        selectedCount: selectedPageIds.length,
        ...attempt.source.startsWith('review-') && { selectedPageIds },
        attributedCount: [...keys].filter(key => candidates.get(key)?.discoveryChannel === attempt.source).length }
    }
    for (const [index, keys] of topicAttemptKeys) {
      const attempt = topicSourceAttempts[index]
      if (attempt) topicSourceAttempts[index] = { ...attempt,
        selectedCount: [...keys].filter(key => candidates.get(key)?.screening.status === 'selected').length }
    }
    const counted = new Set<string>()
    for (const { search, keys, selectedPageIds } of batches) for (const key of keys) {
      const candidate = candidates.get(key)
      if (candidate?.screening.status === 'selected') selectedPageIds?.push(candidate.candidatePageId)
      if (!candidate) search.truncated = true
      else if (!counted.has(key)) { search.recordedCount++; counted.add(key) }
    }
  }
  const pages = [...candidates.values()]
  const history = input.existing?.history ?? (adapters.historicalSources?.length && gap === undefined && plan.focus
    && official && !plan.conference ? { returnedCount: adapters.historicalSources.length, acceptedCount: historyKeys.size,
      selectedPageIds: pages.filter(page => page.screening.status === 'selected' && historyKeys.has(candidateKey(page.url)))
        .map(page => page.candidatePageId) } : undefined)
  return { candidates: createProductBatchResult(gap === undefined ? pages : pages.map(screenNavigation(pages)), failures), searches,
    ...history && { history },
    ...(newsSearches.length ? { newsSearches } : {}),
    ...(feedAttempts.length ? { feedAttempts } : {}),
    ...(topicSourceAttempts.length ? { topicSourceAttempts, topicSourceLinks } : {}),
    ...(topicSourceSkips.length ? { topicSourceSkips } : {}),
    ...(topicRelevanceReviews.length ? { topicRelevanceReviews } : {}),
    cancelled: input.existing?.cancelled || signal?.aborted || false }
}

/**
 * Decide whether a follow-up can add an eligible page within the candidate limit.
 * @param candidates - Retained discovery results. A follow-up may replace unselected candidates.
 * @param maximum - Approved candidate-page limit.
 * @returns Whether there is room for one more selected page.
 */
export function hasProductCandidateCapacity(candidates: readonly CandidatePage[], maximum: number): boolean {
  return candidates.filter(page => page.screening.status !== 'excluded').length < maximum
}

/**
 * Find eligible search domains outside the key source's approved publisher and site.
 * Legacy plans only: a focus plan corroborates across any other site instead.
 * @param product Product identity and official website.
 * @param plan Approved plan defining eligible external publisher domains.
 * @param primary Candidate page supplying the key statement.
 * @returns Approved search domains whose publisher and site differ from the key source.
 */
export function productCorroborationDomains(product: Product, plan: ProductPlan, primary: CandidatePage): readonly string[] {
  const host = parseCandidateUrl(primary.url)?.hostname
  if (host === undefined || primary.publisher === undefined) return []
  const publisher = primary.publisher.toLocaleLowerCase()
  const approved = [
    ...product.officialUrl === undefined ? [] : [{ name: product.developer, domain: new URL(product.officialUrl).hostname }],
    ...plan.sourcePublishers ?? [],
  ]
  return approved.filter(({ name, domain }) => name.toLocaleLowerCase() !== publisher
    && !withinDomain(host, domain) && !withinDomain(domain, host)).map(({ domain }) => domain)
}

/** Prefer an approved host with the fewest selected pages, breaking ties in favor of untried hosts. */
function gapSearchDomain(domains: readonly string[], candidates: readonly CandidatePage[],
  tried: ReadonlySet<string>): string | undefined {
  let best: string | undefined
  let fewest = Number.POSITIVE_INFINITY
  for (const domain of domains) {
    const count = candidates.filter((page) => {
      const host = parseCandidateUrl(page.url)?.hostname
      return page.screening.status !== 'excluded' && withinDomain(host, domain)
    }).length
    if (count < fewest || count === fewest && best !== undefined && tried.has(best) && !tried.has(domain)) {
      best = domain
      fewest = count
    }
  }
  return best
}

/** Engine that returned one search source, when the provider attributes it; planning links carry none. */
function searchChannel(source: ProductSearchSource): string {
  return source.engine ? `web:${source.engine}` : 'web'
}

/** Two hosts are distinct sites when neither names the other as a parent domain. */
function distinctHosts(left: string | undefined, right: string | undefined): boolean {
  if (left === undefined || right === undefined) return false
  return left !== right && !left.endsWith(`.${right}`) && !right.endsWith(`.${left}`)
}

function productFailure(stage: ProductFailure['stage'], category: ProductFailure['category'],
  message: string, occurredAt: string): ProductFailure {
  return { schemaVersion: 1, failureId: createProductFailureId(), stage, category,
    message, retryable: category === 'timeout' || category === 'rate_limited' || category === 'network_error', occurredAt }
}

function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error) }

function errorCategory(error: unknown): ProductFailure['category'] {
  const code = error instanceof Error && 'code' in error ? String(error.code) : ''
  if (/TIMEOUT/iu.test(code)) return 'timeout'
  if (/RATE_LIMIT/iu.test(code)) return 'rate_limited'
  if (/NETWORK/iu.test(code)) return 'network_error'
  if (/PROVIDER/iu.test(code)) return 'upstream_error'
  return 'unknown'
}
