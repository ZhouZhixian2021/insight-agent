import { describe, expect, it } from 'vitest'

import type { ProductDiscoveryResult, ProductPageFetchResult } from '@deepseek-ai/dsh-product-insight-source'

import { productSourceFunnel } from '../src/source-funnel.ts'

describe('source funnel record', () => {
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
