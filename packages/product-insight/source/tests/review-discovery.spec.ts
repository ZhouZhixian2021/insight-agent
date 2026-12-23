import { describe, expect, it, vi } from 'vitest'
import { createProductId, createProductPlanId, createProductQuestionId, type ProductPlan } from '@deepseek-ai/dsh-product-insight-model'
import type { WebFetchResult } from '@deepseek-ai/dsh-web'
import { discoverCandidatePages, fetchProductPages } from '../src/index.ts'
import { matchReviewSite, productReviewSites, reviewMatcher } from '../src/review-catalog.ts'
import { discoverReviews, parseReviewDirectory, parseWordPressPosts, reviewPageReader } from '../src/review-discovery.ts'

const now = () => '2026-12-17T00:00:00Z'
const product = { schemaVersion: 1 as const, productId: createProductId(), name: 'Apple M6',
  developer: 'Apple Inc.', officialUrl: 'https://www.apple.com/' }
const plan: ProductPlan = { schemaVersion: 1, productId: product.productId, version: 1, planId: createProductPlanId(),
  scope: 'M6', focus: { categories: ['performance'] }, limits: { maximumCandidatePages: 3 },
  questions: [{ questionId: createProductQuestionId(), text: 'M6 的跑分和持续负载表现？', searchQueries: ['Apple M6 benchmarks'] }],
  approval: { status: 'approved', approvedPlanVersion: 1, reviewedBy: 'user', reviewedAt: now(), comment: null } }
const directory = 'https://www.notebookcheck.net/Reviews.55.0.html'
const first = 'https://www.notebookcheck.net/Apple-MacBook-Pro-14-M6-Review.1458776.0.html'
const second = 'https://www.notebookcheck.net/Apple-iMac-2026-Review-M6.1466618.0.html'
const index = '<nav><a href="/news">M6 news</a></nav><a href="/Apple-MacBook-Pro-14-M6-Review.1458776.0.html">'
  + '<strong>Apple MacBook Pro 14 M6 Review</strong></a><a href="' + second + '"><img alt="Apple iMac M6 Review"></a>'
  + '<a href="' + first + '#comments">More</a><a href="/chair">AutoFull M6 Ultra+ Gaming Chair</a>'
  + '<a href="/old">Apple MacBook Pro M5 Review</a><a href="//evil.example/page">Apple M6 review</a>'
const endpoint = 'https://sixcolors.com/wp-json/wp/v2/posts'
const link = 'https://sixcolors.com/post/2026/09/m6-mac-mini-review/'
const article = { id: 123, link, title: { rendered: 'M6 Mac mini review &#8211; <em>tested</em>' } }
const response = (url: string, content: string): WebFetchResult =>
  ({ url, statusCode: 200, body: { kind: 'html', content }, truncated: false })

describe('review discovery for an approved product', () => {
  it('admits the registered domain only and keeps two genuine M6 reviews from raw directory HTML', () => {
    const site = matchReviewSite(new URL(first), product)
    expect(site?.name).toBe('Notebookcheck')
    expect(matchReviewSite(new URL('https://www.notebookcheck.net.fake.example/'), product)).toBeUndefined()
    expect(productReviewSites({ ...product, officialUrl: 'https://impostor.example' })).toEqual([])
    const matches = reviewMatcher(product)
    const accessory = { url: 'https://9to5mac.com/dock-review/', title: 'Review: CubeDock pairs perfectly with the new M6 Mac mini' }
    const media = matchReviewSite(new URL(accessory.url), product)
    expect(media && matches(accessory, media)).toBe(false)
    expect(parseReviewDirectory(index, directory).filter(row => site && matches(row, site)).map(row => row.url))
      .toEqual([first, second])
    expect(parseWordPressPosts(JSON.stringify([article, { ...article, link: first }, { ...article, status: 'private' }]), endpoint))
      .toEqual([{ title: 'M6 Mac mini review – tested', url: link, postId: 123 }])
  })

  it('screens before counting, isolates a bad API and merges new links with history and web under the approved limit', async () => {
    const requests: string[] = []
    const result = await discoverCandidatePages({ product, plan, maxResultsPerQuery: 60 }, {
      now, historicalSources: [{ url: second, title: 'Apple iMac M6 Review' }],
      web: { search: async () => ({ sources: [{ url: first, title: 'MacBook Pro M6 Review' }], truncated: false }),
        fetch: async ({ url }) => {
          requests.push(url)
          if (url === directory) return response(url, index)
          if (url.startsWith(endpoint)) return response(url, JSON.stringify([article,
            { ...article, link: link + 'sale', title: { rendered: 'Black Friday deals: M6 Mac mini' } }]))
          if (url.startsWith('https://9to5mac.com/wp-json')) return response(url, '<title>Verification</title>')
          return response(url, '<html></html>')
        } },
    })
    expect(requests.filter(url => url.startsWith(endpoint)).map(url => new URL(url).searchParams.get('search'))).toEqual(['M6'])
    expect(result.feedAttempts).toContainEqual(expect.objectContaining({ source: 'review-directory',
      requestUrl: directory, acceptedCount: 2, selectedCount: 2 }))
    expect(result.feedAttempts).toContainEqual(expect.objectContaining({ source: 'review-wordpress',
      returnedCount: 2, acceptedCount: 1, selectedCount: 1 }))
    expect(result.feedAttempts).toContainEqual(expect.objectContaining({ source: 'review-wordpress', status: 'failed' }))
    expect(result.history?.selectedPageIds).toHaveLength(1)
    expect(result.candidates.items.map(page => page.url).sort()).toEqual([first, second, link].sort())
    expect(result.candidates.items.every(page => page.sourceType === 'other' && !!page.publisher)).toBe(true)
  })

  it('ranks a matching independent test ahead of a generic mention when the reading list is full', async () => {
    const result = await discoverCandidatePages({ product, plan: { ...plan, limits: { maximumCandidatePages: 1 } },
      maxResultsPerQuery: 60 }, { now, historicalSources: [{ url: first, title: 'Apple MacBook Pro 14 M6 review' }],
      web: { search: async () => ({ sources: [{ url: 'https://example.org/blog', title: 'Apple M6 benchmarks' }], truncated: false }) } })
    expect(result.candidates.items.map(page => page.url)).toEqual([first])
  })

  it('prepares only the matching public article as evidence, preserving the original permalink', async () => {
    const fallback = vi.fn(async () => response(link, 'unexpected'))
    const read = reviewPageReader(product, async ({ url }) => {
      expect(new URL(url).searchParams.get('slug')).toBe('m6-mac-mini-review')
      return response(url, JSON.stringify([{ ...article, content: { protected: false,
        rendered: '<p>We ran the M6 Mac mini sustained performance test under identical conditions.</p>' } }]))
    }, fallback, vi.fn())
    const discovery = await discoverCandidatePages({ product, plan, maxResultsPerQuery: 60 }, { now,
      historicalSources: [{ url: link, title: 'M6 Mac mini review' }],
      web: { search: async () => ({ sources: [], truncated: false }) } })
    const saved: string[] = []
    const result = await fetchProductPages(discovery.candidates.items, { now, web: { fetch: read },
      saveText: async (page, text) => { expect(page.url).toBe(link); saved.push(text); return 'ref' } })
    expect(result.snapshots.items[0]?.status).toBe('available')
    expect(saved[0]).toContain('identical conditions')
    expect(fallback).not.toHaveBeenCalled()
  })

  it('uses the canonical page when a post is protected, incomplete, redirected, mismatched or unavailable', async () => {
    const fallback = vi.fn(async () => response(link, 'public page'))
    const post = { ...article, content: { rendered: 'wrong', protected: false } }
    for (const reply of [response(endpoint, JSON.stringify([{ ...post, link: first }])),
      response(endpoint, JSON.stringify([{ ...post, content: { ...post.content, protected: true } }])),
      { ...response(endpoint, JSON.stringify([post])), truncated: true }, response(first, JSON.stringify([post])),
      response(endpoint, 'invalid')]) {
      const reader = reviewPageReader(product, async () => reply, fallback, vi.fn())
      expect((await reader({ url: link })).body).toEqual({ kind: 'html', content: 'public page' })
    }
    expect(fallback).toHaveBeenCalledTimes(5)
  })

  it('does not start requests after cancellation or fall back to a live article after abort', async () => {
    const fetch = vi.fn(async () => response(link, ''))
    const signal = AbortSignal.abort()
    expect(await discoverReviews(product, { fetch, shouldStop: () => signal.aborted, maximumLinks: 60, signal })).toEqual([])
    await expect(reviewPageReader(product, fetch, fetch, vi.fn())({ url: link }, signal)).rejects.toThrow()
    expect(fetch).not.toHaveBeenCalled()
  })
})
