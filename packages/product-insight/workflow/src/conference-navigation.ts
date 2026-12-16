import type { Product, ProductPlan } from '@deepseek-ai/dsh-product-insight-model'
import { conferenceBrand, conferencePlanOrigin, organiserHost, rankConferenceSource } from '@deepseek-ai/dsh-product-insight-source'
import type { ProductInvestigationResult } from './index.ts'
import { conferenceEvidenceLabels } from './conference-evidence.ts'

// Each session service owns a bounded, short-lived set of origins. No page text or approvals are shared.
const origins = new WeakMap<object, Map<string, { origin: string; expires: number }>>()

export function conferenceNavigation(product: Product, plan: ProductPlan, markdown: string,
  scope: object | undefined, now: () => string) {
  const conference = plan.conference
  const brand = conferenceBrand(product.developer)
  if (!conference || !brand) return
  const key = JSON.stringify([brand, product.name.normalize('NFKC').trim().toLowerCase(), conference.edition, conference.track])
  const cache = scope ? (origins.get(scope) ?? new Map<string, { origin: string; expires: number }>()) : undefined
  if (scope && cache) origins.set(scope, cache)
  const cached = cache?.get(key)
  if (cached && cached.expires <= Date.parse(now())) cache?.delete(key)
  const planOrigin = conferencePlanOrigin(product.developer, markdown)
  const origin = planOrigin ?? cache?.get(key)?.origin
  const hint = origin && !product.officialUrl && !conference.agendaUrl
    ? { origin, source: planOrigin ? 'plan' as const : 'cache' as const } : undefined

  function remember(result: ProductInvestigationResult) {
    if (!cache || !conference || !brand || result.pages.cancelled || result.discovery.cancelled) return
    const reviewed = new Set(result.pageSummaries?.filter(note => note.paragraphs.some(p =>
      p.trimStart().startsWith(conferenceEvidenceLabels.agenda))).map(note => note.candidatePageId))
    const available = new Set(result.pages.snapshots.items.filter(s => s.status === 'available').map(s => s.candidatePageId))
    for (const page of result.discovery.candidates.items) {
      if (!reviewed.has(page.candidatePageId) || !available.has(page.candidatePageId)
        || page.screening.status !== 'selected' || !URL.canParse(page.url)) continue
      const url = new URL(page.url)
      if (url.protocol !== 'https:' || url.username || url.password || url.port || !organiserHost(url.hostname, brand)) continue
      const known = [product.officialUrl, conference.agendaUrl].some(entry => entry && new URL(entry).origin === url.origin)
        || result.discovery.feedAttempts?.some(feed => feed.source === 'official-feed' && feed.status === 'success'
          && feed.requestUrl && new URL(feed.requestUrl).origin === url.origin && (feed.acceptedCount ?? 0) > 0)
      if (!known) continue
      const rank = rankConferenceSource(product, conference, page.title ?? '', url, false, true)
      if (!rank.editionPage || rank.conflicting || !rank.agendaPriority) continue
      cache.delete(key)
      cache.set(key, { origin: url.origin + '/', expires: Date.parse(now()) + 24 * 60 * 60 * 1000 })
      if (cache.size > 64) {
        const oldest = cache.keys().next()
        if (!oldest.done) cache.delete(oldest.value)
      }
      return
    }
    // Discard stale hints only when a completed probe actually failed to provide a directory.
    if (hint?.source === 'cache' && cache.get(key) === cached && result.discovery.feedAttempts?.some(feed =>
      feed.requestUrl === hint.origin && (feed.acceptedCount ?? 0) === 0)) cache.delete(key)
  }
  return { hint, remember }
}
