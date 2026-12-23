/** Pool discovery leads from every channel before distributing the approved reading slots. */
import { createCandidatePageId, type CandidatePage, type Product, type ProductPlan,
  type ProductQuestionId } from '@deepseek-ai/dsh-product-insight-model'
import type { WebSearchSource } from '@deepseek-ai/dsh-web'
import { conferenceQuestionMentionsYear, rankConferenceSource } from './conference-sources.ts'
import { conferenceSessionKey } from './conference-language.ts'
import { matchOfficialSite, officialTypesForQuestion, type OfficialSite } from './official-catalog.ts'
import { isReviewArticle, matchReviewSite, reviewMatcher } from './review-catalog.ts'
import { isTopicReviewNearMiss, MINIMUM_QUESTION_TERM_HITS, namesDistinctProductTerm, productModelMatcher,
  questionTermHits, relevanceSignals, scoreCandidateRelevance, scoreTopicRelevance,
  type RelevanceSignals, type RelevanceVerdict } from './relevance.ts'

interface Lead {
  readonly url: string
  readonly channel: string
  readonly titles: Set<string>
  readonly snippets: Set<string>
  readonly questionIds: Set<ProductQuestionId>
  review?: TopicJudgment
  publishedAt?: string
  rank: number
}

/** Metadata judgment used only for subjects without an official site. */
export type TopicJudgment = 'direct' | 'possible' | 'unrelated'

/** One approved question's matching rules: its identity words, material gaps, and planned searches. */
interface TopicRule {
  readonly id: ProductQuestionId
  readonly signals: RelevanceSignals
  readonly intents: MaterialIntent[]
  readonly words: readonly string[]
  readonly years: ReadonlySet<string>
  readonly seeksWinningSolution: boolean
  readonly preferredTypes: readonly OfficialSite['type'][]
  readonly seeksReview: boolean
}

interface RankedPage {
  readonly key: string
  readonly page: CandidatePage
  readonly hits: Map<ProductQuestionId, number>
  readonly score: number
  readonly namesProduct: boolean
  readonly catalogType: OfficialSite['type'] | undefined
  readonly catalogProduct: boolean
  readonly reviewPriority: number
  readonly materialQueries: ReadonlySet<string>
  readonly rank: number
  readonly entry: boolean
  readonly possible: boolean
  readonly direct: boolean
  readonly winnerMaterial: boolean
  readonly agendaPriority: number
  readonly conferencePriority: number
  readonly publishedAt?: string
}

type Decision = Pick<CandidatePage['screening'], 'status' | 'reason'>

interface MaterialIntent {
  readonly query: string
  readonly distinguishingTerms: string[][]
}

/** A publisher's language mirrors of the same dated article share one conference reading slot. */
function conferencePublicationKey(page: CandidatePage): string | undefined {
  let url: URL
  try { url = new URL(page.url) } catch { return }
  const match = /\/(?:newsroom|press|news)\/(?:19|20)\d{2}\/\d{2}\/[^/]+\/?$/iu.exec(url.pathname)
  return match ? `${url.hostname}${match[0].toLowerCase()}` : undefined
}

function withoutConferencePublicationMirrors(rows: readonly RankedPage[]): RankedPage[] {
  const retained = new Map<string, RankedPage>()
  for (const row of rows) {
    const session = conferenceSessionKey(row.key)
    const key = session ?? conferencePublicationKey(row.page) ?? row.key
    const previous = retained.get(key)
    if (!previous || new URL(row.page.url).pathname.length < new URL(previous.page.url).pathname.length
      || new URL(row.page.url).pathname.length === new URL(previous.page.url).pathname.length && row.rank < previous.rank) {
      retained.set(key, row)
    }
    if (session && previous) {
      const chosen = retained.get(key) ?? previous
      const questionIds = [...new Set([...previous.page.questionIds, ...row.page.questionIds])]
      retained.set(key, { ...chosen, page: { ...chosen.page, questionIds } })
    }
  }
  return [...retained.values()]
}

/**
 * Identify equivalent queries for execution and candidate selection.
 * @param query - One approved search.
 * @returns Case- and whitespace-normalized query text.
 */
export function queryKey(query: string): string {
  return query.trim().replace(/\s+/gu, ' ').toLowerCase()
}

/** Terms that distinguish this search from each sibling, including combinations such as GPU + Geekbench. */
function materialIntents(product: Product, queries: readonly string[] = []): MaterialIntent[] {
  const unique = new Map(queries.map(query => [queryKey(query), query]))
  if (unique.size < 2) return []
  const intents = [...unique.values()].map(query => ({ query, terms: relevanceSignals(product, query).questionTerms }))
  return intents.flatMap(({ query, terms }) => {
    const distinguishingTerms: string[][] = []
    for (const other of intents) {
      if (other.query === query) continue
      const distinct = [...terms].filter(term => !other.terms.has(term))
      if (!distinct.length) continue
      const specific = distinct.filter(term => !/^(?:reviews?|tests?|results?|reports?|评测|测评|实测|测试|结果|报告)$/u.test(term))
      distinguishingTerms.push(specific.length ? specific : distinct)
    }
    // A broader query contained in all its siblings still describes material when its own terms match together.
    if (!distinguishingTerms.length) for (const term of terms) distinguishingTerms.push([term])
    return distinguishingTerms.length ? [{ query, distinguishingTerms }] : []
  })
}

const WINNING_SOLUTION = /冠军|获奖方案|获奖队伍|第一名|\b(?:winner(?:s|'s)?|winning (?:team|solution|method)|first[ -]place|1st[ -]place)\b/iu
const EDITION_YEAR = /(?<!\d)20\d{2}(?!\d)/gu

function marketDetails(text: string): boolean {
  return /[售定报報][价價]|[价價]格|地[区區]|[区區]域|[国國]行|港版|美版|市[场場]|港币|台币|幣種|币种/u.test(text)
    || /\b(?:pric(?:e|es|ing)|costs?|markets?|regions?|countries|currenc(?:y|ies))\b/iu.test(text)
}

/** A paper or team repository with an explicit placement; used only to rank candidates for winner questions. */
function isWinnerMaterial(url: URL, title: string, snippet: string): boolean {
  if (!WINNING_SOLUTION.test(title + ' ' + snippet)) return false
  if (arxivPaper(url) || url.hostname === 'doi.org' && url.pathname.startsWith('/10.')) return true
  return url.hostname === 'github.com' && /^\/[^/]+\/[^/]+\/?$/u.test(url.pathname)
    && !/汇总|合集|资料整理|\b(?:awesome|roundup|collection)\b/iu.test(title)
}

function screenLink(parsed: URL | null, titles: readonly string[], verdict: RelevanceVerdict | undefined,
  focusDriven: boolean, trusted: boolean, trustedLead: boolean): Decision {
  if (!parsed) return { status: 'excluded', reason: 'Search result URL is not a valid HTTP(S) URL.' }
  if (isNavigationPage(parsed) || titles.some(isNavigationTitle)) {
    return { status: 'excluded', reason: 'Site navigation offers no product content.' }
  }
  if (!focusDriven && !trusted) return { status: 'excluded', reason: 'Host is not an approved official or external source; not fetched.' }
  if (verdict?.relevant) return { status: 'selected', reason: verdict.reason }
  if (trusted && (!focusDriven || trustedLead)) return { status: 'selected', reason: 'Approved source lead for inspection against the page text.' }
  return { status: 'excluded', reason: verdict?.reason ?? 'No matching topic.' }
}

/** One approved discovery pass. Observation never consumes a reading slot. */
export class ProductCandidatePool {
  private readonly leads = new Map<string, Lead>()
  private readonly topics: readonly TopicRule[]
  private readonly official: URL | undefined
  private readonly identity: RelevanceSignals
  private readonly matchModel: ReturnType<typeof productModelMatcher>
  private readonly sites: readonly OfficialSite[]
  private readonly mergeAnnouncements: boolean
  private readonly matchesReview: ReturnType<typeof reviewMatcher> | undefined

  constructor(private readonly product: Product, private readonly plan: ProductPlan, private readonly now: () => string,
    sites: readonly OfficialSite[] = []) {
    this.official = product.officialUrl ? new URL(product.officialUrl) : undefined
    this.sites = this.official && plan.focus && !plan.conference ? sites : []
    this.matchesReview = this.sites.length ? reviewMatcher(product) : undefined
    this.mergeAnnouncements = this.sites.length > 0 && !plan.sourceCriteria?.region && !plan.focus?.categories.includes('commercial')
      && !marketDetails([plan.scope, plan.userRequest, ...plan.questions.flatMap(q =>
        [q.text, ...q.searchQueries ?? [], ...q.searchTerms ?? []])].join(' '))
    this.identity = relevanceSignals(product, '')
    this.matchModel = this.official !== undefined || plan.questions.some(q => q.newsSearchPhrase) ? productModelMatcher(product) : undefined
    this.topics = plan.questions.map((q) => {
      const words = q.searchQueries ?? q.searchTerms ?? []
      const wording = [q.text, ...words, q.newsSearchPhrase ?? ''].join(' ')
      const seeksWinningSolution = WINNING_SOLUTION.test(wording)
      const years = wording.match(EDITION_YEAR) ?? (seeksWinningSolution ? product.name.match(EDITION_YEAR) : null)
      return { id: q.questionId, intents: materialIntents(product, q.searchQueries),
        seeksReview: /实测|测试|评测|测评|性能|跑分|对比|使用体验|续航|能效|发热|折痕/u.test(wording)
          || /\b(?:review|test|tested|benchmarks?|geekbench|cinebench|performance|comparison|vs)\b/iu.test(wording),
        preferredTypes: this.sites.length ? officialTypesForQuestion(wording) : [],
        signals: relevanceSignals(product, wording), words, years: new Set(years ?? []), seeksWinningSolution }
    })
  }

  /** A product-specific specs link may name the hardware family without naming its chip generation. */
  private catalogSpec(site: OfficialSite | undefined, url: URL): boolean {
    return site?.type === 'specs' && !site.directory && (Boolean(site.keywords?.length) || site.url === url.href)
  }

  /**
   * Use the same topic signals when a bounded feed needs to skip unrelated company-wide posts.
   * @param source - Link metadata from a bounded feed.
   * @param searchWords - Planned queries for the subject, when it has no site of its own.
   * @param reviewed - whether metadata review retained the link despite sparse lexical matches.
   * @returns Whether the link belongs to this investigation.
   */
  matchesFeed(source: WebSearchSource, searchWords?: readonly string[], reviewed = false): boolean {
    const url = candidatePublisherUrl(source.url)
    if (!url || isNavigationPage(url) || (source.title && isNavigationTitle(source.title))) return false
    if (reviewed) return true
    const candidate = { ...source, url: url.href }
    if (this.official === undefined) {
      return scoreTopicRelevance(candidate, searchWords ?? this.topics.flatMap(topic => topic.words)).relevant
    }
    const catalog = matchOfficialSite(url, this.sites, source.title)
    if (catalog?.directory) return false
    return scoreCandidateRelevance(candidate, this.identity).relevant
      || this.topics.some(({ signals }) => questionTermHits(candidate, signals).length >= MINIMUM_QUESTION_TERM_HITS)
      || this.catalogSpec(catalog, url) && this.matchModel?.(candidate) !== 'other'
  }

  /** Check this news observation before pooling it with independently admitted leads. */
  matchesNews(source: WebSearchSource): boolean {
    const publisher = candidatePublisherUrl(source.url)
    if (!publisher) return false
    const candidate = { ...source, url: publisher.href }
    return (!this.matchModel || this.matchModel(candidate) === 'requested') && this.matchesFeed(candidate)
  }

  /**
   * Offer a valid excluded web result one metadata review when it narrowly misses topic admission.
   * @param source - One observed web result.
   * @returns Whether a direct model judgment may reconsider this result.
   */
  reviewableWebNearMiss(source: WebSearchSource): boolean {
    if (this.official !== undefined) return false
    const url = candidatePublisherUrl(source.url)
    if (!url || isNavigationPage(url) || source.title && isNavigationTitle(source.title)) return false
    return this.topics.some(({ words }) => isTopicReviewNearMiss(source, words))
  }

  /** Merge complementary metadata and preserve the originating search questions for a unique destination. */
  observe(source: WebSearchSource & { publishedAt?: string }, rank: number, channel: string,
    questionIds: Iterable<ProductQuestionId> = [],
    review?: TopicJudgment): string {
    const parsed = candidatePublisherUrl(source.url)
    const key = candidateKey(source.url, parsed)
    const lead: Lead = this.leads.get(key) ?? {
      url: parsed ? dedupUrl(parsed) : source.url,
      titles: new Set<string>(), snippets: new Set<string>(), channel, rank, questionIds: new Set<ProductQuestionId>(),
    }
    if (source.title) lead.titles.add(source.title)
    if (source.snippet) lead.snippets.add(source.snippet)
    if (source.publishedAt) lead.publishedAt = source.publishedAt
    for (const id of questionIds) lead.questionIds.add(id)
    if (review !== undefined && (review === 'direct' || lead.review !== 'direct'
      && (review === 'possible' || lead.review === undefined))) {
      lead.review = review
    }
    lead.rank = Math.min(rank, lead.rank)
    this.leads.set(key, lead)
    return key
  }

  /** Apply a metadata judgment to a previously observed lead. */
  judge(url: string, review: TopicJudgment): void {
    const lead = this.leads.get(candidateKey(url))
    if (lead === undefined) return
    if (review === 'direct' || lead.review !== 'direct' && (review === 'possible' || lead.review === undefined)) {
      lead.review = review
    }
  }

  /** Apply the same navigation, product and topic rules to every channel, including historical handoffs. */
  screen(source: WebSearchSource, originIds: ReadonlySet<ProductQuestionId>, channel: string, rank = 0,
    titles: readonly string[] = source.title ? [source.title] : [], review?: TopicJudgment,
    publishedAt?: string, fromAgendaQuery = false, fromConferenceEntry = false): RankedPage {
    const parsed = candidatePublisherUrl(source.url)
    const key = candidateKey(source.url, parsed)
    const catalog = parsed ? matchOfficialSite(parsed, this.sites, source.title) : undefined
    const officialPage = this.sites.length ? catalog !== undefined && catalog.type !== 'community'
      : this.official !== undefined && withinDomain(parsed?.hostname, this.official.hostname)
    const focusDriven = this.plan.focus !== undefined || this.plan.conference !== undefined
    const namedSites = focusDriven ? this.plan.additionalSites : this.plan.sourcePublishers
    const site = namedSites?.find(item => withinDomain(parsed?.hostname, item.domain))
    // A subject without an official site has no identity in its metadata, so the
    // planner's words decide instead: two of them have to appear on the page.
    const topicVerdicts = this.official === undefined
      ? this.topics.map(({ id, words }) => ({ id, verdict: scoreTopicRelevance(source, words) })) : []
    const topicMatch = topicVerdicts.find(entry => entry.verdict.relevant)
    const identity = this.official === undefined
      ? topicMatch?.verdict ?? topicVerdicts[0]?.verdict ?? scoreCandidateRelevance(source, this.identity)
      : scoreCandidateRelevance(source, this.identity)
    const matches = this.topics.map(({ id, signals, intents }) =>
      ({ id, signals, intents, terms: new Set(questionTermHits(source, signals)) }))
    const strongest = matches.toSorted((a, b) => b.terms.size - a.terms.size)[0]
    const best = !identity.relevant && strongest && this.official !== undefined
      ? scoreCandidateRelevance(source, strongest.signals) : identity
    const trusted = officialPage || site !== undefined
    const publication = parsed && this.matchesReview && !officialPage ? matchReviewSite(parsed, this.product) : undefined
    // A specialist test supplies both a question signal and a source signal. Media still need an article-level test signal.
    const reviewPriority = publication && this.matchesReview?.(source, publication) && isReviewArticle(source, publication)
      ? publication.kind === 'media' ? 1 : 2
      : 0
    const questionIds = matches.filter((m, i) => originIds.has(m.id) || m.terms.size >= MINIMUM_QUESTION_TERM_HITS
      || reviewPriority > 0 && this.topics[i]?.seeksReview
      || (m.terms.size > 0 && (identity.relevant || trusted))).map(m => m.id)
    // Older excerpt consumers require an approved reading context even for a general publisher lead.
    if (!focusDriven && !questionIds.length) questionIds.push(...this.plan.questions.map(q => q.questionId))
    const sparse = !source.snippet && (!source.title || /^(specifications?|technical specifications?|技术规格)$/iu.test(source.title))
    const plannedOfficial = this.official && this.official.pathname !== '/' && candidateKey(this.official.href, this.official) === key
    const generation = this.matchModel?.({ ...source, url: parsed?.href ?? source.url })
    const specification = parsed !== null && this.catalogSpec(catalog, parsed)
    const trustedLead = plannedOfficial || sparse || specification || matches.some(m => m.terms.size > 0)
    const screened = catalog?.directory
      ? { status: 'excluded' as const, reason: 'The manufacturer catalog locates documents but is not a product document.' }
      : !plannedOfficial && generation === 'other'
        ? { status: 'excluded' as const, reason: 'Metadata identifies a different product generation.' }
        : screenLink(parsed, titles, best, focusDriven, trusted, trustedLead)
    const validPage = parsed && !isNavigationPage(parsed) && !titles.some(isNavigationTitle)
    const entry = parsed !== null && (isEntryPoint(parsed)
      || this.plan.conference !== undefined && officialPage && this.product.officialUrl !== undefined
        && key === candidateKey(this.product.officialUrl))
    const organiserHost = this.plan.conference?.agendaUrl && parseCandidateUrl(this.plan.conference.agendaUrl)?.hostname
    const organiser = officialPage || Boolean(organiserHost && withinDomain(parsed?.hostname, organiserHost))
    const conference = validPage && this.plan.conference ? rankConferenceSource(this.product, this.plan.conference,
      source.title ?? '', parsed, organiser || fromConferenceEntry, fromAgendaQuery, source.snippet ?? '') : undefined
    const comparisonQuestionIds = conference?.named && conference.conflicting
      ? this.topics.filter(topic => originIds.has(topic.id)
        && conference.otherEditionYears.some(year => topic.years.has(year)
          || topic.words.some(word => conferenceQuestionMentionsYear(this.product, word, year)))).map(topic => topic.id) : []
    const comparisonSelected = comparisonQuestionIds.length > 0
    const conferenceDecision: Decision = !validPage ? screened
      : conference?.editionPage ? { status: 'selected', reason: 'Metadata names the requested conference and edition.' }
        : comparisonSelected ? { status: 'selected', reason: 'Metadata names an earlier edition requested for comparison.' }
          : organiser && !conference?.conflicting && (entry || (conference?.agendaPriority ?? 0) > 0)
            ? { status: 'selected', reason: entry
              ? 'Organiser entry point for locating the requested conference edition; not an edition agenda.'
              : 'Inspect the organiser programme to verify its edition and sessions.' }
            : { status: 'excluded', reason: conference?.named && conference.conflicting
              ? 'Metadata names another conference edition without an approved comparison question.'
              : 'Metadata does not establish the requested conference and edition; generic question terms are insufficient.' }
    const decision: Decision = this.plan.conference ? conferenceDecision
      : this.official === undefined && review === 'unrelated' && validPage
        ? { status: 'excluded', reason: 'Metadata review found this source unrelated to the approved topic.' }
        : this.official === undefined && (review === 'direct' || review === 'possible') && validPage
          ? { status: 'selected', reason: 'Metadata review retained this source for page inspection.' } : screened
    const timestamp = this.now()
    const publisher = officialPage ? this.product.developer : site?.name ?? publication?.name
    const page: CandidatePage = { schemaVersion: 1, candidatePageId: createCandidatePageId(), planId: this.plan.planId,
      productId: this.product.productId, url: parsed ? dedupUrl(parsed) : source.url, ...(source.title && { title: source.title }),
      sourceType: officialPage ? 'official_product_page' : 'other', discoveredAt: timestamp,
      questionIds: comparisonSelected ? comparisonQuestionIds : questionIds,
      screening: { ...decision, screenedAt: timestamp }, ...(publisher && { publisher }), discoveryChannel: channel }
    const materialQueries = new Set<string>()
    if (decision.status === 'selected' && identity.relevant && !entry) {
      for (const { intents, terms } of matches) for (const { query, distinguishingTerms } of intents) {
        if (distinguishingTerms.every(group => group.some(term => terms.has(term)))) materialQueries.add(query)
      }
    }
    return { key, page, rank, reviewPriority, hits: new Map(matches.map(m => [m.id, m.terms.size])), score: best.score,
      catalogType: catalog?.type, catalogProduct: catalog !== undefined && !catalog.directory && catalog.type !== 'community' && generation !== 'other'
        && (specification || generation === 'requested' || !this.matchModel && namesDistinctProductTerm(source, this.product)),
      namesProduct: identity.relevant, materialQueries, entry, agendaPriority: conference?.agendaPriority ?? 0,
      conferencePriority: conference?.materialPriority ?? 0,
      winnerMaterial: parsed !== null && isWinnerMaterial(parsed, source.title ?? '', source.snippet ?? ''),
      possible: this.official === undefined && review === 'possible',
      direct: this.official === undefined && review === 'direct',
      ...(publishedAt && { publishedAt }) }
  }

  /** Reserve the approved agenda, or the best edition-specific programme to inspect for coverage. */
  private agendaLead(rows: readonly RankedPage[]): RankedPage | undefined {
    const conference = this.plan.conference
    if (!conference) return
    if (conference.agendaUrl) {
      const key = candidateKey(conference.agendaUrl)
      return rows.find(row => row.key === key)
    }
    return rows.filter(row => row.agendaPriority > 0)
      .sort((a, b) => b.agendaPriority - a.agendaPriority || a.rank - b.rank)[0]
  }

  /** Rotate across questions and prefer relevant pages on material missing from the current reading list. */
  allocate(maximum: number, agendaSearchKeys?: ReadonlySet<string>,
    linkedConferenceKeys?: ReadonlySet<string>): Map<string, CandidatePage> {
    const rows = [...this.leads.values()].map((lead) => {
      const titles = [...lead.titles]
      const title = titles[0]
      const snippet = [...lead.snippets, ...titles.slice(1)].join(' ')
      return this.screen({ url: lead.url, ...(title && { title }), ...(snippet && { snippet }) },
        lead.questionIds, lead.channel, lead.rank, titles, lead.review, lead.publishedAt,
        agendaSearchKeys?.has(candidateKey(lead.url)), linkedConferenceKeys?.has(candidateKey(lead.url)))
    })
    const screenPage = screenNavigation(rows.map(row => row.page))
    const agenda = this.agendaLead(rows)
    const ranked = rows.filter(row => row !== agenda).map(row => ({ ...row, page: screenPage(row.page) }))
    const agendaSession = this.plan.conference && agenda && conferenceSessionKey(agenda.key)
    const selected = withoutArxivAliases(this.plan.conference
      ? withoutConferencePublicationMirrors(ranked.filter(row => row.page.screening.status === 'selected'
        && (!agendaSession || conferenceSessionKey(row.key) !== agendaSession)))
      : ranked.filter(row => row.page.screening.status === 'selected'))
    const eligible = this.mergeAnnouncements ? mergeLocalizedAnnouncements(selected) : selected
    const byRelevance = (a: RankedPage, b: RankedPage) => Number(a.entry) - Number(b.entry)
      || Number(b.direct) - Number(a.direct) || b.score - a.score || a.rank - b.rank
    const productAndTopic = (row: RankedPage, id: ProductQuestionId) => row.namesProduct && (row.hits.get(id) ?? 0) > 0
    const represented = new Set<string>()
    const retained = new Map<string, CandidatePage>()
    if (agenda && maximum > 0) {
      retained.set(agenda.key, { ...agenda.page, questionIds: this.plan.questions.map(q => q.questionId),
        discoveryChannel: this.plan.conference?.agendaUrl ? 'conference-agenda' : `${agenda.page.discoveryChannel ?? 'web'}:conference-agenda`,
        screening: { status: 'selected', screenedAt: agenda.page.screening.screenedAt,
          reason: this.plan.conference?.agendaUrl ? 'Read the agenda specified in the approved conference plan.'
            : 'Inspect this programme to verify its edition, organiser and scheduled sessions.' } })
    }
    for (const possible of [false, true]) {
      const queues = this.topics.map(({ id, intents, years, seeksWinningSolution, seeksReview, preferredTypes }) => {
        const sourceFit = (row: RankedPage): number => {
          if (seeksWinningSolution) {
            const editions = row.page.title?.match(EDITION_YEAR)
            if (years.size && editions?.length && !editions.some(year => years.has(year))) return -1
            if (productAndTopic(row, id) && (row.winnerMaterial || row.page.sourceType === 'official_product_page')) return 2
            return editions?.some(year => years.has(year)) ? 1 : 0
          }
          if (this.official !== undefined || years.size === 0) return 0
          const year = row.publishedAt?.slice(0, 4)
          return year === undefined ? 0 : years.has(year) ? 1 : -1
        }
        // An on-topic official document wins a close match. The bonus cannot outweigh two additional matching terms.
        const preferred = (row: RankedPage) => row.catalogProduct && row.catalogType !== undefined
          && preferredTypes.includes(row.catalogType) && (productAndTopic(row, id) || row.catalogType === 'specs')
        const reviewFit = (row: RankedPage) => seeksReview && row.reviewPriority > 0
        const hits = (row: RankedPage) => (row.hits.get(id) ?? 0) + (reviewFit(row) ? row.reviewPriority : Number(preferred(row)))
        const pages = eligible.filter(row => row.possible === possible
          && (!row.page.questionIds.length || row.page.questionIds.includes(id)))
          .sort((a, b) => Number(a.entry) - Number(b.entry) || b.conferencePriority - a.conferencePriority || sourceFit(b) - sourceFit(a)
            || Number(productAndTopic(b, id) || reviewFit(b)) - Number(productAndTopic(a, id) || reviewFit(a))
            || hits(b) - hits(a) || Number(reviewFit(b)) - Number(reviewFit(a))
            || Number(preferred(b)) - Number(preferred(a)) || byRelevance(a, b))
        // Prefer a second publisher to repeated vendor coverage. Unrepresented material still takes precedence below.
        const second = pages[1]
        if (pages[0] && preferred(pages[0]) && second && preferred(second)) {
          const other = pages.findIndex(row => row.page.sourceType === 'other' && !row.catalogType
            && !row.entry && productAndTopic(row, id) && hits(row) >= (second.hits.get(id) ?? 0))
          if (other > 1) pages.splice(1, 0, ...pages.splice(other, 1))
        }
        const materialPages = pages.flatMap((row) => {
          const queries = intents.filter(intent => row.materialQueries.has(intent.query)).map(intent => intent.query)
          return queries.length ? [{ row, queries }] : []
        })
        return { ranked: pages.values(), materialPages, preferred }
      })
      while (retained.size < maximum) {
        const before = retained.size
        for (const queue of queues) {
          const missing = queue.materialPages.find(({ queries }) => queries.some(query => !represented.has(query)))
          let chosen = missing?.row
          if (!chosen) {
            queue.materialPages.length = 0
            for (const row of queue.ranked) {
              if (!retained.has(row.key)) { chosen = row; break }
            }
          }
          if (chosen) {
            let page = chosen.page
            if (chosen.catalogType && queue.preferred(chosen)) {
              page = { ...page, screening: { ...page.screening,
                reason: page.screening.reason + ' Priority for a matching manufacturer source (' + chosen.catalogType + ').' } }
            }
            if (missing) {
              const queries = missing.queries.filter(query => !represented.has(query))
              page = { ...page, screening: { ...page.screening,
                reason: `${page.screening.reason} Reading lead for previously unrepresented material (${queries.join(' / ')}).` } }
            }
            retained.set(chosen.key, page)
            for (const query of chosen.materialQueries) represented.add(query)
          }
          if (retained.size >= maximum) break
        }
        if (retained.size === before) break
      }
    }
    for (const row of ranked) {
      if (retained.size >= maximum) break
      if (row.page.screening.status === 'excluded') retained.set(row.key, row.page)
    }
    return retained
  }
}

/**
 * Match a candidate host against a reviewed domain.
 * @param host - Hostname of the candidate URL, when available.
 * @param domain - Domain accepted by the review.
 * @returns Whether the hostname is the domain itself or one of its subdomains.
 */
export function withinDomain(host: string | undefined, domain: string): boolean {
  return host === domain || (host?.endsWith(`.${domain}`) ?? false)
}

/** Parse a public web link before handing it to the guarded transport. */
export function parseCandidateUrl(value: string): URL | null {
  try {
    const url = new URL(value)
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null
    return url
  } catch { return null }
}

/** A locale prefix alone addresses the site root of that market, not a page. */
const LOCALE_ROOT_PATH = /^\/[a-z]{2}(?:[-_][a-z]{2,4})?\/?$/iu
/** Account, cart and search-result hosts never carry product content, whatever their path. */
const ACCOUNT_HOST = /^(?:account|login|signin|cart|checkout)\./iu
/** Account, cart and search-result paths never carry product content, whatever their depth. */
const ACCOUNT_PATH = /^\/(?:account|login|signin|sign-in|cart|checkout|bag|search)(?:\/|$)/iu
/** A store or shop root lists products; a deeper path can describe one configuration. */
const STORE_ROOT_PATH = /^\/(?:store|shop)(?:\/|$)/iu

/**
 * Whether a discovered page can only lead into the site.
 * @param url - Parsed candidate address.
 * @returns Whether the page is account, cart or search navigation that carries no product evidence.
 */
function isNavigationPage(url: URL): boolean {
  return ACCOUNT_HOST.test(url.hostname) || ACCOUNT_PATH.test(url.pathname)
}

/**
 * Whether a page addresses a store or shop root rather than one product configuration.
 * @param url - Parsed candidate address.
 * @returns Whether the page lists products instead of describing one.
 */
function isStoreIndex(url: URL): boolean {
  return STORE_ROOT_PATH.test(url.pathname)
    && url.pathname.split('/').filter(segment => segment.length > 0).length <= 1
}

/**
 * Whether a page only names a site or market entry rather than a product page.
 * @param url - Parsed candidate address.
 * @returns Whether the page is a site root, a locale root, or a store index.
 */
function isEntryPoint(url: URL): boolean {
  return url.pathname === '/' || LOCALE_ROOT_PATH.test(url.pathname) || isStoreIndex(url)
}

/**
 * Exclude site entry points that only duplicate a deeper page on the same host.
 * @param candidates - Final discovery candidates in discovery order.
 * @returns A function that marks each redundant entry point as excluded.
 */
export function screenNavigation(candidates: readonly CandidatePage[]): (page: CandidatePage) => CandidatePage {
  const contentHosts = new Set(candidates
    .map(page => ({ page, url: parseCandidateUrl(page.url) }))
    .filter((entry): entry is { page: CandidatePage; url: URL } => entry.url !== null
      && entry.page.screening.status !== 'excluded' && !isNavigationPage(entry.url) && !isEntryPoint(entry.url))
    .map(entry => entry.url.hostname))
  return (page) => {
    if (page.screening.status === 'excluded') return page
    const url = parseCandidateUrl(page.url)
    if (url === null) return page
    const navigation = isNavigationPage(url)
    const redundant = !navigation && isEntryPoint(url) && contentHosts.has(url.hostname)
    if (!navigation && !redundant) return page
    return { ...page, screening: { ...page.screening, status: 'excluded',
      reason: navigation
        ? 'Search result addresses site navigation; the page carries no product evidence.'
        : 'Site entry point duplicates a deeper page on the same host; the deeper page carries the content.' } }
  }
}

/** Recognize sign-in pages even on an ordinary host and a path such as /home. */
function isNavigationTitle(title: string): boolean {
  return /^(?:sign[ -]?in|log[ -]?in|登录|登入)(?:\s*[|–—:：-]|\s*$)/iu.test(title.trim())
}

function dedupUrl(url: URL): string {
  const normalized = new URL(url)
  if (!/^#(?:!|\/)/u.test(normalized.hash)) normalized.hash = ''
  for (const key of [...normalized.searchParams.keys()]) {
    if (/^utm_/iu.test(key) || key === 'gclid' || key === 'fbclid' || key === 'msclkid') normalized.searchParams.delete(key)
  }
  return normalized.href
}

function arxivPaper(url: URL): { id: string; version?: string } | undefined {
  if (url.hostname !== 'arxiv.org' && url.hostname !== 'www.arxiv.org') return undefined
  const match = /^\/(?:abs|pdf|html)\/([a-z][\w.-]*\/\d{7}|\d{4}\.\d{4,5})(v\d+)?(?:\.pdf)?\/?$/iu.exec(url.pathname)
  return match?.[1] ? { id: match[1], ...(match[2] ? { version: match[2] } : {}) } : undefined
}

/** Only remove a leading locale from a catalogued announcement. The publisher, article path and content parameters must agree. */
function mergeLocalizedAnnouncements(rows: readonly RankedPage[]): RankedPage[] {
  const unique = new Map<string, RankedPage>()
  for (const row of rows) {
    if (row.catalogType !== 'news' || !row.catalogProduct || marketDetails(row.page.title ?? '')) {
      unique.set(row.key, row)
      continue
    }
    const article = new URL(row.key)
    const locale = /^\/[a-z]{2}(?:[-_][a-z]{2,4})?(?=\/(?:newsroom|news|press(?:-releases?)?|announcements?)\/.+)/iu
    article.pathname = article.pathname.replace(locale, '')
    const key = 'announcement:' + article.href
    const previous = unique.get(key)
    if (!previous) {
      unique.set(key, row)
      continue
    }
    // Keep an actual observed URL. Transfer question associations, never the other translation's textual matches.
    const chosen = row.materialQueries.size > previous.materialQueries.size
      || row.materialQueries.size === previous.materialQueries.size && row.rank < previous.rank ? row : previous
    unique.set(key, { ...chosen, page: { ...chosen.page,
      questionIds: [...new Set([...previous.page.questionIds, ...row.page.questionIds])] } })
  }
  return [...unique.values()]
}

/** Drop a versionless alias only when one explicitly versioned lead carries the same paper title and judgment. */
function withoutArxivAliases(rows: readonly RankedPage[]): RankedPage[] {
  const groups = new Map<string, RankedPage[]>()
  for (const row of rows) {
    const url = parseCandidateUrl(row.page.url)
    const paper = url && arxivPaper(url)
    if (!paper) continue
    groups.set(paper.id, [...groups.get(paper.id) ?? [], row])
  }
  const aliases = new Set<string>()
  const merged = new Map<string, RankedPage>()
  for (const group of groups.values()) {
    const explicit = group.filter(row => arxivPaper(new URL(row.page.url))?.version)
    const target = explicit[0]
    if (explicit.length !== 1 || target === undefined) continue
    for (const row of group) {
      if (row === target || arxivPaper(new URL(row.page.url))?.version
        || !target.page.title || !row.page.title
        || new URL(candidateKey(target.page.url)).search !== new URL(candidateKey(row.page.url)).search
        || target.page.title.trim().replace(/\s+/gu, ' ').toLowerCase()
          !== row.page.title.trim().replace(/\s+/gu, ' ').toLowerCase()
        || target.direct !== row.direct || target.possible !== row.possible) continue
      aliases.add(row.key)
      const current = merged.get(target.key) ?? target
      merged.set(target.key, { ...current, page: { ...current.page,
        questionIds: [...new Set([...current.page.questionIds, ...row.page.questionIds])] } })
    }
  }
  return rows.filter(row => !aliases.has(row.key)).map(row => merged.get(row.key) ?? row)
}

/** Keep the publisher's observed address for screening and reading, even when several paths share one key. */
function candidatePublisherUrl(raw: string): URL | null {
  const parsed = parseCandidateUrl(raw)
  if (parsed && ['bing.com', 'www.bing.com'].includes(parsed.hostname) && parsed.pathname.toLowerCase() === '/news/apiclick.aspx') {
    return parseCandidateUrl(parsed.searchParams.get('url') ?? '') ?? parsed
  }
  return parsed
}

/**
 * Identify one destination across channels while preserving article locales, paper revisions and content parameters.
 * @param url - Discovered destination.
 * @param parsed - Parsed destination, when already available.
 * @returns Stable candidate identity for deduplication.
 */
export function candidateKey(url: string, parsed = candidatePublisherUrl(url)): string {
  if (parsed === null) return 'invalid:' + url
  if (parsed.hostname === 'www.msn.com' || parsed.hostname === 'msn.com') {
    const article = /^\/([a-z]{2}-[a-z]{2})\/(?:[^/]+\/)*(ar-AA[a-z0-9]+)\/?$/iu.exec(parsed.pathname)
    if (article?.[1] && article[2]) {
      const canonical = new URL(parsed)
      canonical.hostname = 'www.msn.com'
      canonical.pathname = '/' + article[1] + '/' + article[2]
      return dedupUrl(canonical)
    }
  }
  const paper = arxivPaper(parsed)
  if (paper) {
    const canonical = new URL(parsed)
    canonical.protocol = 'https:'
    canonical.hostname = 'arxiv.org'
    canonical.pathname = `/abs/${paper.id}${paper.version ?? ''}`
    return dedupUrl(canonical)
  }
  const document = productMaterialAddress(parsed.href)
  return dedupUrl(document === parsed.href ? parsed : new URL(document))
}

/**
 * Resolve an arXiv paper or a GitHub PDF viewer to its document, keeping explicit revisions.
 * @param raw - Address observed on the source page.
 * @returns The document URL for a recognized viewer or the supplied address for other links.
 */
export function productMaterialAddress(raw: string): string {
  const url = parseCandidateUrl(raw)
  if (!url) return raw
  const paper = arxivPaper(url)
  if (paper) return 'https://arxiv.org/pdf/' + paper.id + (paper.version ?? '')
  const file = url.hostname === 'github.com' && /^\/([^/]+\/[^/]+)\/(?:blob|raw)\/(.+\.pdf)$/iu.exec(url.pathname)
  if (file) return 'https://raw.githubusercontent.com/' + file.slice(1).join('/')
  return raw
}

/**
 * Identify an observed document while preserving hash routes, editions and non-tracking query parameters.
 * @param raw - Address of the document or its viewer.
 * @returns The key used to deduplicate links to this document.
 */
export function productMaterialKey(raw: string): string {
  const target = productMaterialAddress(raw)
  const url = candidatePublisherUrl(target)
  if (!url) return raw
  return candidateKey(target, url)
}

/**
 * Identify the material a saved capture actually read.
 * @param raw - Address recorded by the capture.
 * @returns A viewer-specific key for a captured landing page, or the document key for a captured document.
 */
export function productCapturedMaterialKey(raw: string): string {
  const url = parseCandidateUrl(raw)
  if (url && productMaterialAddress(raw) !== raw && (arxivPaper(url) && url.pathname.startsWith('/abs/')
    || url.hostname === 'github.com' && url.pathname.includes('/blob/'))) return 'viewer:' + dedupUrl(url)
  return productMaterialKey(raw)
}
