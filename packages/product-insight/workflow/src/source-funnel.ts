import type { CandidatePage } from '@deepseek-ai/dsh-product-insight-model'
import { candidateKey, type ProductDiscoveryResult, type ProductPageFetchResult,
  type TopicSource } from '@deepseek-ai/dsh-product-insight-source'

/** Final source counts retain the selected page IDs so repeated citations cannot inflate evidence. */
export interface ProductSourceFunnel {
  readonly schemaVersion: 1
  readonly planId: string
  readonly runId: string
  /** Each row counts its own matching URLs, even if another channel found them too. */
  readonly reviewSources?: readonly {
    readonly source: string
    readonly requestUrl?: string
    readonly returned: number
    readonly matched: number
    readonly selected: number
    readonly read: number
    readonly cited: number
  }[]
  /** The same destination can answer more than one query. Never sum these rows for unique page totals. */
  readonly officialSearches?: readonly {
    readonly query: string
    readonly returned: number
    readonly matched: number
    readonly selected: number
    readonly read: number
    readonly cited: number
  }[]
  readonly sources: readonly {
    readonly source: TopicSource | 'web'
    readonly attempts: number
    readonly returned: number
    readonly parsed: number | null
    readonly accepted: number | null
    readonly pooled: number | null
    readonly selected: number
    readonly read: number
    readonly cited: number
    readonly reviewFailed: number
    readonly skips: readonly { readonly questionId: string; readonly reason: string }[]
    readonly rejectedUnrelated: number
    readonly rejectedMetadata: number
    readonly pages: readonly {
      readonly candidatePageId: string
      readonly url: string
      readonly read: boolean
      readonly cited: boolean
    }[]
  }[]
}

/** Join durable discovery, fetch and report events without changing source allocation. */
export function productSourceFunnel(planId: string, runId: string, discovery: ProductDiscoveryResult,
  pages: ProductPageFetchResult, markdown: string | undefined): ProductSourceFunnel {
  const citedUrls = new Set([...markdown?.matchAll(/https?:\/\/[^\s)>]+/gu) ?? []]
    .map(match => candidateKey(match[0])))
  const snapshots = new Map(pages.snapshots.items.map(snapshot => [snapshot.candidatePageId, snapshot]))
  const acceptedSources = new Map<string, Set<TopicSource>>()
  for (const { link } of discovery.topicSourceLinks ?? []) {
    const key = candidateKey(link.url)
    const sources = acceptedSources.get(key) ?? new Set<TopicSource>()
    sources.add(link.source)
    acceptedSources.set(key, sources)
  }
  const selected = discovery.candidates.items.filter(page => page.screening.status === 'selected')
  const belongs = (page: CandidatePage, source: TopicSource | 'web'): boolean => source === 'web'
    ? page.discoveryChannel?.startsWith('web:') === true
    : page.discoveryChannel === `topic-feed:${source}`
      || acceptedSources.get(candidateKey(page.url))?.has(source) === true
  const sources = (['arxiv', 'github', 'hacker-news', 'web'] as const).map((source) => {
    const attempts = source === 'web' ? discovery.searches : (discovery.topicSourceAttempts ?? [])
      .filter(attempt => attempt.source === source)
    const sourcePages = selected.filter(page => belongs(page, source)).map(page => ({
      candidatePageId: page.candidatePageId,
      url: page.url,
      read: snapshots.get(page.candidatePageId)?.status === 'available',
      cited: citedUrls.has(candidateKey(page.url)),
    }))
    const topicAttempts = source === 'web' ? [] : discovery.topicSourceAttempts?.filter(item => item.source === source) ?? []
    return { source, attempts: attempts.length,
      returned: attempts.reduce((count, attempt) => count + (attempt.returnedCount ?? 0), 0),
      parsed: source === 'web' ? null : topicAttempts.reduce((count, attempt) => count + attempt.parsedCount, 0),
      accepted: source === 'web' ? null : topicAttempts.reduce((count, attempt) => count + attempt.acceptedCount, 0),
      pooled: source === 'web' ? null : topicAttempts.reduce((count, attempt) => count + attempt.pooledCount, 0),
      selected: sourcePages.length,
      read: sourcePages.filter(page => page.read).length,
      cited: sourcePages.filter(page => page.cited).length,
      reviewFailed: topicAttempts.filter(attempt => attempt.reviewStatus === 'failed').length,
      skips: source === 'web' ? [] : (discovery.topicSourceSkips ?? [])
        .filter(item => item.source === source).map(item => ({ questionId: item.questionId, reason: item.reason })),
      rejectedUnrelated: topicAttempts.flatMap(attempt => attempt.rejections ?? [])
        .filter(item => item.reason === 'unrelated').length,
      rejectedMetadata: topicAttempts.flatMap(attempt => attempt.rejections ?? [])
        .filter(item => item.reason === 'metadata').length,
      pages: sourcePages,
    }
  })
  const byId = new Map(selected.map(page => [page.candidatePageId, page]))
  const counts = (ids: readonly CandidatePage['candidatePageId'][]) => {
    const read = ids.filter(id => snapshots.get(id)?.status === 'available')
    const cited = read.filter((id) => {
      const page = byId.get(id)
      return page && citedUrls.has(candidateKey(page.url))
    })
    return { selected: ids.length, read: read.length, cited: cited.length }
  }
  const officialSearches = discovery.searches.flatMap(({ query, returnedCount, officialSearch }) => {
    if (!officialSearch) return []
    return [{ query, returned: returnedCount ?? 0, matched: officialSearch.matchedCount,
      ...counts(officialSearch.selectedPageIds) }]
  })
  const history = discovery.history
  const reviewSources = [
    ...discovery.feedAttempts?.flatMap(item => item.selectedPageIds ? [{
      source: item.source, requestUrl: item.requestUrl, returned: item.returnedCount ?? 0,
      matched: item.acceptedCount ?? 0, ...counts(item.selectedPageIds),
    }] : []) ?? [],
    ...history ? [{ source: 'history', returned: history.returnedCount, matched: history.acceptedCount,
      ...counts(history.selectedPageIds) }] : [],
  ]
  return { schemaVersion: 1, planId, runId, sources, ...(officialSearches.length && { officialSearches }),
    ...(reviewSources.length && { reviewSources }) }
}
