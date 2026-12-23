import { brandString } from '@deepseek-ai/dsh-brand'
import type { Product, ProductId, ProductPlan, ProductPlanId, ProductQuestionId } from '@deepseek-ai/dsh-product-insight-model'
import type { WebFetchResult } from '@deepseek-ai/dsh-web'
import { describe, expect, it, vi } from 'vitest'
import { discoverCandidatePages, discoverOfficialLinks, isProductGapSearch, searchAppliesToProductQuestion } from '../src/index.ts'
import { matchOfficialSite, productOfficialSites } from '../src/official-catalog.ts'
import { officialQueries } from '../src/official-search.ts'

vi.mock('../src/official-sites.json', () => ({
  default: [{ name: 'Example', aliases: ['示例'], categories: ['Computers/Chips'], sites: [
    { type: 'product', url: 'https://www.example.org/', exact: true },
    { type: 'product', url: 'https://www.example.org/ports' },
    ...Array.from({ length: 9 }, (_, n) => ({ type: 'specs', url: 'https://www.example.org/mac-' + String(n) + '/', keywords: ['M6'] })),
    { type: 'product', url: 'https://www.example.org/phone/', keywords: ['Phone'] },
    { type: 'news', url: 'https://www.example.org/newsroom/' },
    { type: 'support', url: 'https://help.example.org/' },
    { type: 'docs', url: 'https://developer.example.org/api/' },
  ] }],
}))

const now = () => '2026-12-16T00:00:00Z'
const productId = brandString<ProductId>('product')
const product: Product = { productId, schemaVersion: 1, name: 'Example M6', developer: '示例',
  officialUrl: 'https://www.example.org/' }
const id = (n: number) => brandString<ProductQuestionId>('question-' + String(n))
const plan: ProductPlan = { schemaVersion: 1, productId, version: 1, planId: brandString<ProductPlanId>('plan'),
  scope: 'Hardware', focus: { categories: ['performance'] }, limits: { maximumCandidatePages: 30 },
  questions: Array.from({ length: 10 }, (_, i) => ({ questionId: id(i), text: 'M6 specifications',
    searchQueries: ['M6 specs port ' + String(i)], newsSearchPhrase: 'port ' + String(i) })),
  approval: { status: 'approved', approvedPlanVersion: 1, reviewedBy: 'user', reviewedAt: now(), comment: null } }
const html = (url: string, content: string): WebFetchResult => ({ url, statusCode: 200,
  truncated: false, body: { kind: 'html', content } })
const review = { url: 'https://lab.example.org/test', title: 'M6 port speeds measured' }
const specs = 'https://www.example.org/mac-8/specs/'
const article = 'https://help.example.org/guide'

describe('product manufacturer discovery', () => {
  it('uses every matching entry and distinct site query without changing web searches, news or the page limit', async () => {
    const entries: string[] = []
    const queries: string[] = []
    const news: string[] = []
    const result = await discoverCandidatePages({ product, plan: { ...plan, limits: { maximumCandidatePages: 3 } },
      maxResultsPerQuery: 60 }, {
      now, officialFeed: async () => ({ links: [], notes: [] }),
      newsFeed: async (query) => { news.push(query); return [] },
      web: {
        fetch: async ({ url }) => {
          entries.push(url)
          if (url.endsWith('/mac-0/')) throw new Error('entry unavailable')
          if (url.endsWith('/mac-1/')) return html('https://other.test/', '<title>M6</title>')
          return html(url, '<a href="/mac-8/specs/">M6 specs port 8 details</a><a href="https://wrong.test">M6</a>')
        },
        search: async ({ query }) => {
          queries.push(query)
          if (!query.startsWith('site:')) return { sources: [review], truncated: false }
          if (query.endsWith(' 1')) throw new Error('engine failed')
          return { sources: [{ url: 'https://fake.example.org/', title: 'M6 specs' },
            { url: 'https://www.example.org/ports', title: 'M6 specs port list' }], truncated: false }
        },
      },
    })
    expect(entries).toHaveLength(10)
    expect(entries.at(-1)).toContain('/mac-8/')
    expect(result.feedAttempts?.filter(row => row.status === 'failed')).toHaveLength(2)
    expect(queries.filter(query => !query.startsWith('site:'))).toEqual(plan.questions.map(q => q.searchQueries?.[0]))
    expect(news).toHaveLength(11)
    expect(news.some(q => q.includes('site:'))).toBe(false)
    const targeted = result.searches.filter(row => row.officialSearch)
    expect(targeted.length).toBeGreaterThan(8)
    expect(targeted.at(-1)?.query).toEqual('site:www.example.org M6 specs port 9')
    expect(targeted.some(attempt => attempt.status === 'failed')).toBe(true)
    expect(targeted.some(isProductGapSearch)).toBe(false)
    expect(targeted.at(-1)).toMatchObject({ returnedCount: 2, officialSearch: { matchedCount: 1 } })
    const pages = result.candidates.items
    expect(pages.map(page => page.url).sort()).toEqual([specs, review.url, 'https://www.example.org/ports'].sort())
    expect(targeted.at(-1)?.officialSearch?.selectedPageIds).toEqual([pages.find(p => p.url.endsWith('/ports'))?.candidatePageId])
  })

  it('merges approved questions sharing one domain query and rejects an out-of-section or impersonating result', async () => {
    const questions = [1, 2].map(n => ({ questionId: id(n), text: 'API documentation', searchQueries: ['M6 API docs'] }))
    const attempts = await discoverCandidatePages({ product, plan: { ...plan, questions }, maxResultsPerQuery: 60 }, {
      now, web: { search: async ({ query }) => ({ sources: query.startsWith('site:') ? [
        { url: 'https://developer.example.org/api/intro', title: 'M6 API docs' },
        { url: 'https://developer.example.org/apix/intro', title: 'M6 API docs' },
        { url: 'https://developer.example.org.evil.test/api/', title: 'M6 API docs' },
      ] : [], truncated: false }) },
    })
    expect(attempts.searches).toHaveLength(2)
    const targeted = attempts.searches[1]!
    expect(targeted.officialSearch?.matchedCount).toBe(1)
    expect(questions.every(question => searchAppliesToProductQuestion(targeted, question))).toBe(true)
    expect(attempts.candidates.items).toMatchObject([{ questionIds: [id(1), id(2)], sourceType: 'official_product_page' }])
  })

  it('uses only applicable sources and leaves technical, legacy and mismatched plans alone', () => {
    const sites = productOfficialSites(product, plan)
    expect(sites.some(site => site.url.endsWith('/phone/'))).toBe(false)
    expect(matchOfficialSite(new URL('https://www.example.org/tw/newsroom/post'), sites)?.type).toBe('news')
    expect(matchOfficialSite(new URL('https://www.example.org/user/project'), sites)).toBeUndefined()
    expect(matchOfficialSite(new URL('https://www.example.org/phone/model'), sites)).toBeUndefined()
    expect(productOfficialSites({ ...product, developer: 'Other' }, plan)).toEqual([])
    expect(productOfficialSites({ ...product, officialUrl: 'https://fake.test/' }, plan)).toEqual([])
    const { officialUrl: _url, ...topic } = product
    const { focus: _focus, ...legacy } = plan
    expect(productOfficialSites(topic, plan)).toEqual([])
    expect(productOfficialSites(product, legacy)).toEqual([])
    expect(productOfficialSites(product, { ...plan, conference: { edition: '2026' } })).toEqual([])
  })

  it('does not treat community-created paths under a verified home page as official', async () => {
    const result = await discoverCandidatePages({ product, plan, maxResultsPerQuery: 60 }, {
      now, web: { search: async () => ({ truncated: false, sources: [
        { title: 'Example M6 specifications', url: 'https://www.example.org/user/project' },
      ] }) },
    })
    expect(result.candidates.items).toMatchObject([{ sourceType: 'other' }])
  })

  it('supplements only missing material, with no vendor searches for benchmarks', () => {
    const sites = productOfficialSites(product, plan)
    const questions = ['M6 compatibility', 'M6 Geekbench benchmark', 'M6 API guide', 'M6 持续负载 降频 温度 测试'].map((text, n) =>
      ({ questionId: id(n), text, searchQueries: [text] }))
    const queries = officialQueries(product, { ...plan, questions }, sites,
      [{ url: article, title: 'M6 compatibility' }, { url: 'https://developer.example.org/api/old', title: 'M5 API guide' }])
    expect(queries.map(item => item.query)).toEqual(['site:developer.example.org M6 API guide'])
  })

  it('keeps discovered specifications alongside the first successful RSS feed', async () => {
    const result = await discoverOfficialLinks('https://www.example.org/mac-8/', {
      maximumLinks: 60, maximumProbes: 16,
      fetch: async url => html(url, url.endsWith('/mac-8/') ? '<a href="/mac-8/specs/">M6 specifications</a>'
        : '<rss><item><title>New M6</title><link>https://www.example.org/newsroom/new</link></item></rss>'),
    })
    expect(result.links.map(item => item.url)).toContain(specs)
    expect(result.links).toHaveLength(2)
  })
})
