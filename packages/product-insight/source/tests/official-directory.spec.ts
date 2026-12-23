import { brandString } from '@deepseek-ai/dsh-brand'
import type { Product, ProductId, ProductPlan, ProductPlanId, ProductQuestionId } from '@deepseek-ai/dsh-product-insight-model'
import type { WebFetchResult } from '@deepseek-ai/dsh-web'
import { describe, expect, it } from 'vitest'
import { ProductCandidatePool } from '../src/candidate-pool.ts'
import { matchOfficialSite, productOfficialSites } from '../src/official-catalog.ts'
import { discoverOfficialEntry } from '../src/official-feed.ts'
import { matchesOfficialQuery, officialEntryUrls, officialQueries } from '../src/official-search.ts'

const now = () => '2026-12-17T00:00:00Z'
const productId = brandString<ProductId>('apple-chip')
const product: Product = { schemaVersion: 1, productId, name: 'Apple M6', developer: 'Apple', officialUrl: 'https://www.apple.com/' }
const plan: ProductPlan = { schemaVersion: 1, productId, planId: brandString<ProductPlanId>('plan'), version: 1,
  scope: 'Apple chip specifications', focus: { categories: ['performance'] },
  questions: [{ questionId: brandString<ProductQuestionId>('specs'), text: 'M6 技术规格', searchQueries: ['M6 specifications'] }],
  approval: { status: 'approved', approvedPlanVersion: 1, reviewedBy: 'user', reviewedAt: now(), comment: null } }
const sites = productOfficialSites(product, plan)
const support = 'https://support.apple.com/zh-cn/'
const directory = support + 'docs/mac'
const models = [
  ['301341', 'iMac（24 英寸，M6，两个端口）', '148298'],
  ['301342', 'iMac（24 英寸，M6，四个端口）', '148299'],
  ['301315', 'Mac mini（M6 或 M5 Pro）', '128108'],
  ['301340', 'MacBook Pro（14 英寸，M6）', '148300'],
] as const
const cards = models.map(([id, title]) => `<a href="${directory}/${id}"><div>${title}</div></a>`).join('')
const html = (url: string, content: string): WebFetchResult => ({ url, statusCode: 200, body: { kind: 'html', content },
  truncated: false })

function optionsFor(fetch: (url: string) => Promise<WebFetchResult>) {
  const pool = new ProductCandidatePool(product, plan, now, sites)
  return { product, sites, fetch, accept: pool.matchesFeed.bind(pool), maximumLinks: 60, visited: new Set<string>(),
    shouldStop: () => false }
}

describe('manufacturer directories and sibling documents', () => {
  it('allows verified document paths outside the prompting directory without trusting a different host or user space', () => {
    const request = officialQueries(product, plan, sites, []).find(query => query.host === 'support.apple.com')!
    for (const [, title, id] of models) {
      const url = new URL(support + id)
      expect(matchesOfficialQuery(url, request)).toBe(true)
      expect(matchOfficialSite(url, sites, title + ' - 技术规格')?.type).toBe('specs')
    }
    for (const url of [directory, directory + '/301340', support + 'users/148300', support + 'community/posts/1',
      'https://www.apple.com/mac/', 'https://support.apple.com.example.org/148300', 'https://user@support.apple.com/148300',
      'https://support.apple.com:8080/148300', 'http://support.apple.com/148300']) {
      expect(matchesOfficialQuery(new URL(url), request)).toBe(false)
    }
  })

  it('follows each matching model once, skipping navigation, different generations, other hosts and non-spec links', async () => {
    expect(officialEntryUrls(sites, plan, product.officialUrl!)[0]).toBe(directory)
    expect(productOfficialSites({ ...product, name: 'iPhone 17' }, plan).some(site => site.url === directory)).toBe(false)
    const reads: string[] = []
    const options = optionsFor(async (url) => {
      reads.push(url)
      if (url === directory) return html(url, cards + cards + `<a href="${directory}/old">M5</a>
        <a href="${directory}/other">M60</a><a href="${directory}/nested/child">M6</a>
        <a href="https://evil.test/301340">M6</a>`)
      const id = models.find(([model]) => url.endsWith('/' + model))![2]
      return html(url, `<a href="${support}${id}"><span>技术规格</span></a>
        <a href="${support}${id}#duplicate">技术规格</a><a href="${support}article">用户手册</a>
        <a href="${support}older">M5 技术规格</a><a href="https://evil.test/specs">技术规格</a>`)
    })
    const result = await discoverOfficialEntry(directory, options)
    await discoverOfficialEntry(directory, options)
    expect(reads).toEqual([directory, ...models.map(([id]) => directory + '/' + id)])
    expect(result.links).toEqual(models.map(([, title, id]) => ({ url: support + id, title: title + ' · 技术规格' })))
    const pool = new ProductCandidatePool(product, plan, now, sites)
    pool.observe({ url: directory, title: 'M6 技术规格' }, 0, 'web')
    result.links.forEach((link, rank) => pool.observe(link, rank, 'official-feed'))
    const selected = [...pool.allocate(4).values()].filter(page => page.screening.status === 'selected')
    expect(selected.map(page => page.url).sort()).toEqual(models.map(([, , id]) => support + id).sort())
  })

  it('records individual failures and stops before the next model when cancelled', async () => {
    let count = 0
    const options = optionsFor(async (url) => {
      if (url === directory) return html(url, cards)
      if (++count === 1) throw new Error('unavailable')
      if (count === 2) return html(directory + '/301315', '<a href="/bad">技术规格</a>')
      return html(url, '<a href="/zh-cn/128108">技术规格</a>')
    })
    const result = await discoverOfficialEntry(directory, { ...options, shouldStop: () => count >= 3 })
    expect(count).toBe(3)
    expect(result.probes?.map(item => item.status)).toEqual(['success', 'failed', 'failed', 'success'])
    expect(result.links).toMatchObject([{ url: support + '128108' }])
  })

  it('uses the requested device and generation when several devices share a chip', async () => {
    const target = { ...product, name: 'Mac mini M5 Pro' }
    const reads: string[] = []
    const options = optionsFor(async (url) => {
      reads.push(url)
      return html(url, url === directory ? cards + `<a href="${directory}/other">MacBook Pro (M5 Pro)</a>`
        : '<a href="/zh-cn/128108">技术规格</a>')
    })
    const result = await discoverOfficialEntry(directory, { ...options, product: target,
      sites: productOfficialSites(target, plan), accept: () => true })
    expect(reads).toEqual([directory, directory + '/301315'])
    expect(result.links).toMatchObject([{ url: support + '128108' }])
  })

  it('uses the visible specs body for model matching when the title only names the device family', async () => {
    const url = 'https://www.apple.com/mac-mini/specs/'
    const inspect = (name: string) => discoverOfficialEntry(url, optionsFor(async () => html(url,
      `<title>Mac mini</title><main><script>M6</script><nav>M6</nav><a href="/other">M6</a>
      <p>${'x'.repeat(700)} Apple ${name} chip</p></main>`)))
    expect((await inspect('M6')).links.find(link => link.url === url)?.snippet).toContain('Apple M6 chip')
    expect((await inspect('M5')).links.some(link => link.url === url)).toBe(false)
  })
})
