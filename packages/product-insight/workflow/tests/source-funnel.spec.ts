import { describe, expect, it } from 'vitest'

import { createCandidatePageId, createProductBatchResult, createProductId, createProductPlanId, createProductQuestionId,
  createSourceSnapshotId, type CandidatePage, type ProductPlan, type SourceSnapshot } from '@deepseek-ai/dsh-product-insight-model'
import { discoverCandidatePages, fetchProductPages } from '@deepseek-ai/dsh-product-insight-source'
import type { ProductDiscoveryResult, ProductPageFetchResult } from '@deepseek-ai/dsh-product-insight-source'

import { assessProductSource } from '../src/claim-verification.ts'
import { productSourceFunnel } from '../src/source-funnel.ts'

describe('source funnel record', () => {
  it('counts overlap between a review directory and history without inflating reads or citations', () => {
    const now = '2026-12-22T00:00:00Z'
    const candidatePageId = createCandidatePageId()
    const page: CandidatePage = { schemaVersion: 1, candidatePageId, url: 'https://example.org/m6-review',
      planId: createProductPlanId(), productId: createProductId(), questionIds: [createProductQuestionId()],
      sourceType: 'other', discoveredAt: now, discoveryChannel: 'review-directory',
      screening: { status: 'selected', reason: 'M6 review', screenedAt: now } }
    const discovery: ProductDiscoveryResult = { candidates: createProductBatchResult([page], []), searches: [], cancelled: false,
      feedAttempts: [{ source: 'review-directory', requestUrl: 'https://example.org/reviews', status: 'success', probes: [],
        returnedCount: 23, acceptedCount: 1, pooledCount: 1, selectedCount: 1, attributedCount: 1, selectedPageIds: [candidatePageId] }],
      history: { returnedCount: 3, acceptedCount: 1, selectedPageIds: [candidatePageId] } }
    const snapshot: SourceSnapshot = { schemaVersion: 1, sourceSnapshotId: createSourceSnapshotId(), candidatePageId,
      observedAt: now, status: 'available', contentRef: 'review', contentHash: 'hash' }
    const pages: ProductPageFetchResult = { snapshots: createProductBatchResult([snapshot], []), cancelled: false }
    expect(productSourceFunnel('p', 'r', discovery, pages, '[1](' + page.url + ') [2](' + page.url + ')').reviewSources)
      .toEqual([{ source: 'review-directory', requestUrl: 'https://example.org/reviews', returned: 23,
        matched: 1, selected: 1, read: 1, cited: 1 },
      { source: 'history', returned: 3, matched: 1, selected: 1, read: 1, cited: 1 }])
  })

  it('joins site results to captured pages and deduplicated citations under one manufacturer', async () => {
    const now = () => '2026-12-16T00:00:00Z'
    const product = { schemaVersion: 1 as const, productId: createProductId(), name: 'Apple M6', developer: 'Apple',
      officialUrl: 'https://www.apple.com/' }
    const plan: ProductPlan = { schemaVersion: 1, planId: createProductPlanId(), version: 1, productId: product.productId,
      scope: 'Mac displays', focus: { categories: ['performance'] },
      questions: [{ questionId: createProductQuestionId(), text: 'M6 compatibility', searchQueries: ['M6 compatibility'] }],
      approval: { status: 'approved', approvedPlanVersion: 1, reviewedBy: 'user', reviewedAt: now(), comment: null } }
    const guide = 'https://support.apple.com/mac/guide'
    const discovery = await discoverCandidatePages({ product, plan, maxResultsPerQuery: 60 }, {
      now, web: { search: async ({ query }) => ({ truncated: false, sources: query.startsWith('site:support.apple.com ')
        ? [{ url: guide, title: 'M6 compatibility' }, { url: 'https://external.example/post', title: 'M6' }] : [] }) },
    })
    const pages = await fetchProductPages(discovery.candidates.items, { now, saveText: async () => 'ref',
      web: { fetch: async ({ url }) => ({ url, statusCode: 200, truncated: false,
        body: { kind: 'html', content: '<article>M6 compatibility guide and display information</article>' } }) } })
    const page = discovery.candidates.items.find(item => item.url === guide)
    expect(assessProductSource(product, plan, page && { ...page, sourceType: 'other', publisher: 'Help desk' },
      pages.snapshots.items.find(snapshot => snapshot.candidatePageId === page?.candidatePageId)).publisher).toBe('Apple')
    const result = productSourceFunnel(plan.planId, 'run', discovery, pages, '[1](' + guide + ') [2](' + guide + ')')
    expect(result.officialSearches).toContainEqual({ query: 'site:support.apple.com M6 compatibility',
      returned: 2, matched: 1, selected: 1, read: 1, cited: 1 })
  })

  it('counts a cited source once and keeps a failed web fetch visible', () => {
    const paper = { candidatePageId: 'paper', url: 'https://arxiv.org/abs/2601.12345',
      screening: { status: 'selected' }, discoveryChannel: 'topic-feed:arxiv' }
    const web = { candidatePageId: 'web', url: 'https://example.org/article',
      screening: { status: 'selected' }, discoveryChannel: 'web:duckduckgo' }
    const discovery = { candidates: { items: [paper, web] }, searches: [{ returnedCount: 4 }],
      topicSourceAttempts: [{ source: 'arxiv', returnedCount: 2, parsedCount: 2, acceptedCount: 1,
        pooledCount: 1, selectedCount: 1, reviewStatus: 'failed',
        rejections: [{ url: 'https://arxiv.org/abs/2601.99999', reason: 'metadata' }] }],
      topicSourceLinks: [{ questionId: 'q', link: { source: 'arxiv', url: paper.url } }] } as unknown as ProductDiscoveryResult
    const pages = { snapshots: { items: [
      { candidatePageId: 'paper', status: 'available' },
      { candidatePageId: 'web', status: 'failed' },
    ] } } as unknown as ProductPageFetchResult
    const record = productSourceFunnel('plan', 'run', discovery, pages,
      `[paper](${paper.url}) and [again](${paper.url})`)

    expect(record.sources[0]).toMatchObject({ source: 'arxiv', returned: 2, parsed: 2, accepted: 1,
      selected: 1, read: 1, cited: 1, reviewFailed: 1, rejectedMetadata: 1 })
    expect(record.sources[3]).toMatchObject({ source: 'web', selected: 1, read: 0, cited: 0 })
  })
})
