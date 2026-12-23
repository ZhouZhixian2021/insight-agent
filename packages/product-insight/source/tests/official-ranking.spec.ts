import { brandString } from '@deepseek-ai/dsh-brand'
import type { Product, ProductId, ProductPlan, ProductPlanId, ProductQuestionId } from '@deepseek-ai/dsh-product-insight-model'
import { describe, expect, it } from 'vitest'
import { ProductCandidatePool } from '../src/candidate-pool.ts'
import type { OfficialSite } from '../src/official-catalog.ts'

const productId = brandString<ProductId>('product')
const first = brandString<ProductQuestionId>('first')
const second = brandString<ProductQuestionId>('second')
const now = () => '2026-12-12T00:00:00Z'
const product: Product = { productId, schemaVersion: 1, name: 'Example M6', developer: 'Example', officialUrl: 'https://example.com/' }
const plan: ProductPlan = { schemaVersion: 1, productId, version: 1, planId: brandString<ProductPlanId>('plan'),
  scope: 'Hardware', focus: { categories: ['performance'] }, questions: [{ questionId: first, text: 'M6 memory bandwidth?' }],
  approval: { status: 'approved', approvedPlanVersion: 1, reviewedBy: 'user', reviewedAt: now(), comment: null } }
const sites: OfficialSite[] = [
  { url: 'https://www.example.com/mac/', type: 'product', keywords: ['Mac', 'M6'] },
  { url: 'https://www.example.com/newsroom/', type: 'news' },
  { url: 'https://forum.example.com/', type: 'community' },
  { url: 'https://support.example.net/', type: 'support' },
]
const specs = 'https://www.example.com/mac/specs/'
const review = 'https://lab.test/results'
const support = 'https://support.example.net/12345'
const press = 'https://www.example.com/newsroom/2026/08/introducing-m6/'
const regional = (code: string) => press.replace('/newsroom/', '/' + code + '/newsroom/')

function poolFor(overrides: Partial<ProductPlan> = {}) {
  return new ProductCandidatePool(product, { ...plan, ...overrides }, now, sites)
}

function read(pool: ProductCandidatePool, count = 10) {
  return [...pool.allocate(count).values()].filter(page => page.screening.status === 'selected')
}

describe('manufacturer-specific product ranking', () => {
  it('promotes a close specs match and keeps a competing publisher ahead of repeated official coverage', () => {
    const pool = poolFor()
    pool.observe({ url: review, title: 'M6 memory bandwidth' }, 0, 'web')
    pool.observe({ url: specs + 'detailed', title: 'M6 memory' }, 9, 'web')
    pool.observe({ url: specs, title: 'M6 memory bandwidth' }, 10, 'web')
    const pages = read(pool)
    expect(pages.map(page => page.url)).toEqual([specs, review, specs + 'detailed'])
    expect(pages[0]?.screening.reason).toContain('matching manufacturer source (specs)')
    expect(pages[1]?.screening.reason).not.toContain('manufacturer')
  })

  it('prioritizes matching non-numbered products but not a name or a release notice alone', () => {
    const pool = new ProductCandidatePool({ ...product, name: 'Example Slate' }, plan, now, sites)
    pool.observe({ url: specs, title: 'Slate' }, 0, 'web')
    pool.observe({ url: press, title: 'Slate memory bandwidth' }, 1, 'web')
    pool.observe({ url: review, title: 'Slate memory bandwidth' }, 2, 'web')
    pool.observe({ url: specs + 'details', title: 'Slate memory bandwidth' }, 3, 'web')
    expect(read(pool, 1)[0]?.url).toBe(specs + 'details')
  })

  it('retains more relevant material ahead of a marginal official match and rejects a different generation', () => {
    const pool = poolFor({ questions: [{ questionId: first, text: 'M6 memory bandwidth configuration?' }] })
    pool.observe({ url: specs + 'old', title: 'M5 memory bandwidth configuration' }, 0, 'web')
    pool.observe({ url: specs, title: 'M6 memory' }, 1, 'web')
    pool.observe({ url: review, title: 'M6 memory bandwidth configuration' }, 10, 'web')
    expect(read(pool).map(page => page.url)).toEqual([review, specs])
  })

  it('admits a linked product-family specs page even when the name omits the chip generation', () => {
    const pool = poolFor()
    const child = { url: specs, title: 'MacBook Pro — Technical Specifications' }
    expect(pool.matchesFeed(child)).toBe(true)
    expect(pool.matchesFeed({ ...child, title: 'M5 Technical Specifications' })).toBe(false)
    pool.observe({ url: press, title: 'Explore M6' }, 0, 'web')
    pool.observe(child, 5, 'official-feed')
    expect(read(pool, 1)).toMatchObject([{ url: specs, sourceType: 'official_product_page' }])
    pool.observe({ url: review, title: 'M6 memory bandwidth' }, 10, 'web')
    expect(read(pool, 1)[0]?.url).toBe(review)
  })

  it('recognizes another verified host, without promoting the vendor forum or a user-supplied site', () => {
    const pool = poolFor({ additionalSites: [{ name: 'Lab', domain: 'lab.test' }],
      questions: [{ questionId: first, text: 'M6 support for external displays?' }] })
    const title = 'M6 external displays'
    pool.observe({ url: review, title }, 0, 'web')
    pool.observe({ url: 'https://forum.example.com/m6', title }, 1, 'web')
    pool.observe({ url: support, title }, 10, 'web')
    expect(read(pool)).toMatchObject([
      { url: support, sourceType: 'official_product_page', publisher: 'Example' },
      { url: review, sourceType: 'other', publisher: 'Lab' },
      { url: 'https://forum.example.com/m6', sourceType: 'other' },
    ])
  })

  it('does not promote the manufacturer above independent measurements', () => {
    const pool = poolFor({ questions: [{ questionId: first, text: 'M6 memory benchmark?' }] })
    const title = 'M6 memory benchmark'
    pool.observe({ url: specs, title }, 4, 'web')
    pool.observe({ url: review, title }, 0, 'web')
    expect(read(pool, 1)[0]?.url).toBe(review)
  })

  it('prioritizes distinct approved material over a second document on the same subject', () => {
    const pool = poolFor({ questions: [{ questionId: first, text: 'M6 memory bandwidth and battery specifications?',
      searchQueries: ['M6 memory bandwidth', 'M6 battery'] }] })
    pool.observe({ url: specs, title: 'M6 memory bandwidth' }, 0, 'web')
    pool.observe({ url: review, title: 'M6 memory bandwidth' }, 1, 'web')
    pool.observe({ url: specs + 'battery', title: 'M6 battery' }, 2, 'web')
    expect(read(pool, 2).map(page => page.url)).toEqual([specs, specs + 'battery'])
  })

  it('does not activate the catalog on legacy, technical or conference investigations', () => {
    const { focus: _focus, ...legacy } = plan
    const { officialUrl: _url, ...topic } = product
    for (const pool of [new ProductCandidatePool(product, legacy, now, sites),
      new ProductCandidatePool(topic, plan, now, sites), poolFor({ conference: { edition: '2026' } })]) {
      expect(pool.screen({ url: support, title: 'M6 memory' }, new Set(), 'web').page.sourceType).toBe('other')
    }
  })
})

describe('translated official announcements', () => {
  it('merges only a repeated article, carries its questions and reads the observed URL', () => {
    const pool = poolFor({ questions: [...plan.questions, { questionId: second, text: 'GPU speed?' }] })
    pool.observe({ url: regional('tw'), title: 'Example 推出 M6' }, 2, 'web', [first])
    pool.observe({ url: regional('hk'), title: 'Example 推出 M6' }, 0, 'web', [second])
    pool.observe({ url: press + '?edition=pro', title: 'Example launches M6 Pro' }, 3, 'web')
    pool.observe({ url: press.replace('introducing', 'cost-of'), title: 'M6 costs' }, 4, 'web')
    expect(read(pool)).toMatchObject([{ url: regional('hk'), questionIds: [first, second] },
      { url: press + '?edition=pro' }, { url: press.replace('introducing', 'cost-of') }])
  })

  it('keeps regional price notices, explicit region comparisons and non-catalog URLs separate', () => {
    for (const pool of [poolFor({ sourceCriteria: { region: 'HK' } }), poolFor({ scope: '比较各地售价' }),
      poolFor({ questions: [{ questionId: first, text: 'Price by market?' }] }), new ProductCandidatePool(product, plan, now)]) {
      pool.observe({ url: regional('tw') }, 0, 'web')
      pool.observe({ url: regional('hk') }, 1, 'web')
      expect(read(pool)).toHaveLength(2)
    }
  })

  it('keeps titles about market pricing and URLs with different article paths', () => {
    const pool = poolFor()
    pool.observe({ url: regional('tw'), title: 'M6 價格' }, 0, 'web')
    pool.observe({ url: regional('hk'), title: 'M6 price' }, 1, 'web')
    pool.observe({ url: regional('us').replace('introducing-m6', 'introducing-m6-pro'), title: 'M6 Pro' }, 2, 'web')
    expect(read(pool)).toHaveLength(3)
  })
})
