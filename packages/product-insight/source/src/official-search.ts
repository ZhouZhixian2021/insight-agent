/** Select relevant catalog entry points and derive domain searches from uncovered approved queries. */
import type { Product, ProductPlan, ProductQuestionId } from '@deepseek-ai/dsh-product-insight-model'
import type { WebSearchSource } from '@deepseek-ai/dsh-web'
import { candidateKey, queryKey } from './candidate-pool.ts'
import { matchOfficialSite, officialTypesForQuestion, seeksMeasurement, type OfficialSite } from './official-catalog.ts'
import { namesDistinctProductTerm, productModelMatcher, questionTermHits, relevanceSignals } from './relevance.ts'

type Question = ProductPlan['questions'][number]
type Role = OfficialSite['type']

function needs(question: Question, query: string): readonly Role[] {
  const specific = officialTypesForQuestion(query)
  if (specific.length || seeksMeasurement(query)) return specific
  const roles = officialTypesForQuestion(question.text)
  return roles.length || seeksMeasurement(question.text) ? roles : ['product']
}

function relevantSites(sites: readonly OfficialSite[], roles: readonly Role[]): OfficialSite[] {
  const result = new Set<OfficialSite>()
  for (const role of roles) {
    const matching = sites.filter(site => site.type === role)
    if (matching.length) for (const site of matching) result.add(site)
    if (role === 'specs' || (role !== 'community' && !matching.length)) {
      for (const site of sites) if (site.type === 'product') result.add(site)
    }
  }
  return [...result]
}

/**
 * Schedule all relevant entries once. Only the plan's primary address gets the RSS/sitemap probe sequence.
 * @param sites - Manufacturer and product-line matches.
 * @param plan - Approved questions.
 * @param primary - Address already covered by primary discovery.
 * @returns Distinct additional entry URLs.
 */
export function officialEntryUrls(sites: readonly OfficialSite[], plan: ProductPlan, primary: string): string[] {
  const roles = plan.questions.flatMap(question => [question.text, ...question.searchQueries ?? []]
    .flatMap(officialTypesForQuestion))
  // Prefer the product line over a generic catalog. A performance question may not literally ask for "specs".
  const directories = sites.filter(site => site.directory && site.keywords?.length)
  const covered = new Set(directories.map(site => new URL(site.url).hostname))
  const entries = [...directories, ...relevantSites(sites, ['product', ...roles])
    .filter(site => !site.directory || !covered.has(new URL(site.url).hostname))]
  return [...new Set(entries.map(site => site.url).filter(url => candidateKey(url) !== candidateKey(primary)))]
}

/** One request may serve multiple questions, without spending an evidence-gap retry. */
export interface OfficialQuery {
  query: string
  question: Question
  ids: Set<ProductQuestionId>
  host: string
  sites: OfficialSite[]
  community: boolean
}

/**
 * A domain search may find a document outside the navigation section that prompted it.
 * @param url - Resolved publisher URL.
 * @param request - Domain and confirmed same-manufacturer sections for this search.
 * @returns Whether the URL is a possible document, pending ordinary product relevance checks.
 */
export function matchesOfficialQuery(url: URL, request: OfficialQuery): boolean {
  if (url.hostname !== request.host) return false
  const site = matchOfficialSite(url, request.sites)
  return !!site && !site.directory && (site.type !== 'community' || request.community)
}

/**
 * Add the domain operator only to the open-web wording. Keep names, generations, markets and approved phrases intact.
 * @param product - Target identity.
 * @param plan - Original questions and web phrases.
 * @param sites - Confirmed sections of the current manufacturer.
 * @param observed - Eligible official leads from existing channels.
 * @returns Distinct missing queries for all relevant hosts, with the corresponding approved question IDs.
 */
export function officialQueries(product: Product, plan: ProductPlan, sites: readonly OfficialSite[],
  observed: readonly WebSearchSource[]): OfficialQuery[] {
  const matcher = productModelMatcher(product)
  const leads = observed.flatMap((page) => {
    const url = URL.parse(page.url)
    const site = url && matchOfficialSite(url, sites, page.title)
    if (!site || site.directory || (matcher ? matcher(page) !== 'requested' : !namesDistinctProductTerm(page, product))) return []
    return [{ site, page }]
  })
  const planned = new Set(plan.questions.flatMap(question => (question.searchQueries ?? []).map(queryKey)))
  const requests = new Map<string, OfficialQuery>()
  for (const question of plan.questions) {
    for (const text of question.searchQueries ?? []) {
      if (/(?:^|\s)site:/iu.test(text)) continue
      const roles = needs(question, text)
      const terms = relevanceSignals(product, text)
      // A shared document title such as "USB 3 specs" must not suppress an approved "USB 4 specs" search.
      const numbers = text.match(/\b\d+(?:\.\d+)*\b/gu) ?? []
      const missing = roles.filter(role => !leads.some(({ page, site }) => site.type === role
        && numbers.every(number => [page.title, page.snippet, page.url].some(part =>
          part?.match(/\b\d+(?:\.\d+)*\b/gu)?.includes(number)))
        && terms.questionTerms.size > 0 && questionTermHits(page, terms).length === terms.questionTerms.size))
      for (const site of relevantSites(sites, missing)) {
        const host = new URL(site.url).hostname
        const query = 'site:' + host + ' ' + text
        const key = queryKey(query)
        if (planned.has(key)) continue
        const request = requests.get(key) ?? { query, question, ids: new Set<ProductQuestionId>(), host,
          sites: sites.filter(section => new URL(section.url).hostname === host), community: false }
        request.ids.add(question.questionId)
        if (site.type === 'community') request.community = true
        requests.set(key, request)
      }
    }
  }
  return [...requests.values()]
}
