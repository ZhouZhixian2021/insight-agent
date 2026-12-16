import { describe, expect, it, vi } from 'vitest'
import { WebError, type WebFetchResult } from '@deepseek-ai/dsh-web'
import { parseSearchResults, rotationOf, SearchEngineHealth, searchMultiple, type SearchObservation } from '../src/multi-search.ts'

const response = (content: string, statusCode = 200): WebFetchResult => ({ url: 'https://example.com',
  statusCode, body: { kind: 'html', content }, truncated: false })
const bing = (url: string) => `<li class="b_algo"><h2><a href="${url}">Product</a></h2><p>Official features</p></li>`
const yahoo = '<div class="algo-sr"><h3><a aria-label="Permissions" href="https://r.search.yahoo.com/_ylt=x/RU=https%3A%2F%2Fexample.org%2Fpermissions/RK=2/RS=x">Permissions</a></h3><div class="compText">Access details</div></div>'
const ddg = '<div class="result"><a class="result__a" href="https://example.com/spec?utm_source=ddg">Product</a></div>'

describe('direct multiple-engine product search', () => {
  it('excludes So hosts from conference searches only, including results from Bing', async () => {
    const url = 'https://www.so.com/article'
    const other = 'https://example.org/product'
    const fetch = async () => response(bing(url) + bing(other))
    const regular = await searchMultiple('Product', 2, ['bing'], fetch)
    const meeting = await searchMultiple('Product', 2, ['bing'], fetch, undefined, undefined, undefined, undefined, true)
    expect(regular.sources.map(source => source.url)).toEqual([url, other])
    expect(meeting.sources.map(source => source.url)).toEqual([other])
  })

  it('reads public So result targets without following engine redirect links or ads', () => {
    const html = '<li class="res-list" data-result-type="normal"><h3 class="res-title">'
      + '<a href="https://www.so.com/link?m=one" data-mdurl="https://bbs.example/webinar/42">'
      + 'Conference 2025 直播</a></h3><p>本届场次回放</p></li>'
      + '<li class="res-list" data-result-type="ad"><h3><a data-mdurl="https://shop.example/ad">'
      + 'Conference 2025</a></h3></li>'
      + '<li class="res-list" data-result-type="normal"><h3><a href="https://www.so.com/link?m=two">'
      + 'Unresolved redirect</a></h3></li>'
    expect(parseSearchResults('so', response(html), 5)).toEqual({ sources: [{
      url: 'https://bbs.example/webinar/42', title: 'Conference 2025 直播', snippet: '本届场次回放',
    }], truncated: false })
    expect(() => parseSearchResults('so', response('<main>Changed layout</main>'), 5))
      .toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_LAYOUT_CHANGED' }))
  })
  it('reports the final Bing host and separates returned results from title overlap without screening them', async () => {
    const observations: SearchObservation[] = []
    const query = 'RISC-V 形式化验证 2026 公开研究'
    const result = await searchMultiple(query, 10, ['bing'], async () => ({
      url: `https://cn.bing.com/search?q=${encodeURIComponent(query)}`, statusCode: 200, truncated: false,
      body: { kind: 'html', content: [
        '<li class="b_algo"><h2><a href="https://example.org/intro">RISC-V 入门</a></h2></li>',
        '<li class="b_algo"><h2><a href="https://example.org/proof">RISC-V 形式化验证研究</a></h2></li>',
      ].join('') },
    }), undefined, undefined, undefined, entry => observations.push(entry))
    expect(result.sources).toHaveLength(2)
    expect(observations).toEqual([{ engine: 'bing', requestedHost: 'www.bing.com', finalHost: 'cn.bing.com',
      redirected: true, statusCode: 200, resultCount: 2, matchingTitleCount: 1, queryTermCount: 3,
      suspectedOffTopic: false }])
    expect(result.content).toContain('bing: 2 条，站点 www.bing.com→cn.bing.com，HTTP 200，标题词面命中 1/2')
  })
  it('flags a full off-topic result page in diagnostics while retaining its original discovery behavior', async () => {
    const observations: SearchObservation[] = []
    const cards = ['Power Query shortcuts', 'Excel Query Editor', 'Spreadsheet formulas']
      .map((title, index) => `<li class="b_algo"><h2><a href="https://example.org/${index}">${title}</a></h2></li>`).join('')
    const result = await searchMultiple('RISC-V 形式化验证 2026 公开研究', 10, ['bing'],
      async url => ({ ...response(cards), url }), undefined, undefined, undefined, entry => observations.push(entry))
    expect(result.sources).toHaveLength(3)
    expect(observations[0]).toMatchObject({ resultCount: 3, matchingTitleCount: 0, suspectedOffTopic: true,
      finalHost: 'www.bing.com', redirected: false })
    expect(result.content).toContain('标题词面命中 0/3，疑似错题')
  })
  it('excludes a clearly off-topic engine only for conference search and cools it down', async () => {
    const query = '华为开发者大会 HDC 2025 议程'
    const unrelated = ['Windows shortcuts', 'Spreadsheet formulas', 'Weather today']
      .map((title, index) => `<li class="b_algo"><h2><a href="https://unrelated.example/${index}">${title}</a></h2></li>`).join('')
    const relevant = '<li class="res-list" data-result-type="normal"><h3><a '
      + 'data-mdurl="https://conference.example/2025/agenda">HDC 2025 议程</a></h3></li>'
    const health = new SearchEngineHealth({ failureThreshold: 1, cooldownMs: 60_000 }, () => 0)
    const result = await searchMultiple(query, 5, ['bing', 'so'], async url => ({
      ...response(url.includes('bing.com') ? unrelated : relevant), url,
    }), undefined, undefined, health, undefined, true)
    expect(result.sources.map(source => source.url)).toEqual(['https://conference.example/2025/agenda'])
    expect(result.content).toContain('bing: 3 条')
    expect(result.content).toContain('疑似错题，已排除')
    expect(health.skips('bing')).toBe(true)
    expect(health.skips('so')).toBe(false)
  })
  it('decodes engine redirects and strips tracking while keeping citations usable', () => {
    const encoded = 'a1' + Buffer.from('https://example.com/spec?utm_source=bing').toString('base64url')
    expect(parseSearchResults('bing', response(bing(`https://www.bing.com/ck/a?u=${encoded}`)), 10).sources[0]?.url).toBe('https://example.com/spec')
    expect(parseSearchResults('yahoo', response(yahoo), 10).sources[0]).toEqual({ url: 'https://example.org/permissions', title: 'Permissions', snippet: 'Access details' })
  })
  it('drops promoted result containers that reuse the organic markup', () => {
    const page = `<ul>
      <li class="b_algo"><h2><a href="https://example.com/spec">Product</a></h2><p>Official features</p></li>
      <li class="b_algo b_ad"><h2><a href="https://shop.example/promo">Sponsored</a></h2><p>Buy now</p></li>
      <li class="b_adBlock"><ul><li class="b_algo"><h2><a href="https://ads.example/nested">Nested ad</a></h2><p>Offer</p></li></ul></li>
    </ul>`
    expect(parseSearchResults('bing', response(page), 10).sources.map(source => source.url))
      .toEqual(['https://example.com/spec'])
  })
  it('accepts usable result content on non-200 responses across engines', () => {
    for (const status of [202, 403, 429, 503]) {
      expect(parseSearchResults('bing', response(bing('https://example.com/spec'), status), 5).sources).toHaveLength(1)
      expect(parseSearchResults('yahoo', response(yahoo, status), 5).sources).toHaveLength(1)
    }
    expect(() => parseSearchResults('bing', response('<p>Verify you are human</p>', 202), 5))
      .toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_CHALLENGE' }))
  })
  it('merges sources by rank, deduplicates links and preserves the exact query', async () => {
    const fetch = vi.fn(async (url: string) => ({ ...response(url.includes('duckduckgo') ? ddg : url.includes('bing')
      ? bing('https://example.com/spec') + bing('https://example.net/other') : yahoo), url }))
    const result = await searchMultiple('Notion team permissions', 2, ['duckduckgo', 'bing', 'yahoo'], fetch)
    expect(result.sources.map(source => source.url)).toEqual(['https://example.com/spec', 'https://example.org/permissions'])
    expect(result.sources.map(source => 'engine' in source ? source.engine : undefined)).toEqual(['duckduckgo', 'yahoo'])
    expect(result.sources[0]?.snippet).toBe('Official features')
    expect(result.truncated).toBe(true)
    expect(result.content).toContain('合并去重 3 条，保留 2 条')
    expect(result).toMatchSnapshot()
    expect(fetch.mock.calls).toHaveLength(3)
    for (const [url] of fetch.mock.calls) expect(new URL(url).searchParams.get(url.includes('yahoo') ? 'p' : 'q')).toBe('Notion team permissions')
  })
  it('retains another engine after rate limiting and reports incomplete coverage', async () => {
    const result = await searchMultiple('permissions', 10, ['bing', 'yahoo'], async url => response(url.includes('bing') ? '' : yahoo, url.includes('bing') ? 429 : 200))
    expect(result.sources).toHaveLength(1)
    expect(result.truncated).toBe(true)
    expect(result.content).toContain('bing: WEB_RATE_LIMITED')
  })
  it('distinguishes empty results, unknown layout, challenges and total failure', async () => {
    expect(parseSearchResults('bing', response('<li class="b_no">No results found</li>'), 5).sources).toEqual([])
    expect(() => parseSearchResults('yahoo', response('<p>New layout</p>'), 5)).toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_LAYOUT_CHANGED' }))
    expect(() => parseSearchResults('bing', response('<p>Verify you are human</p>'), 5)).toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_CHALLENGE' }))
    await expect(searchMultiple('q', 5, ['bing', 'yahoo'], async () => { throw new WebError('Unavailable', 'WEB_PROVIDER_FAILED') })).rejects.toThrow('搜索来源均失败')
  })
  it('does not convert user cancellation to partial success', async () => {
    const controller = new AbortController()
    const reason = new Error('Cancelled')
    await expect(searchMultiple('q', 5, ['bing'], async () => { controller.abort(reason); return response(bing('https://example.com')) }, controller.signal)).rejects.toBe(reason)
  })
  it('takes a failing engine out of the rotation until its cooldown ends', async () => {
    let clock = 1_000
    const health = new SearchEngineHealth({ failureThreshold: 2, cooldownMs: 60_000 }, () => clock)
    expect(health.skips('bing')).toBe(false)
    health.record('bing', false)
    expect(health.skips('bing')).toBe(false)
    health.record('bing', false)
    expect(health.skips('bing')).toBe(true)
    clock += 60_000
    expect(health.skips('bing')).toBe(false)
  })
  it('clears the failure streak when an engine answers again', () => {
    const health = new SearchEngineHealth({ failureThreshold: 2, cooldownMs: 60_000 }, () => 0)
    health.record('yahoo', false)
    health.record('yahoo', true)
    health.record('yahoo', false)
    expect(health.skips('yahoo')).toBe(false)
  })
  it('queries every engine again when the whole rotation is cooling down', () => {
    const health = new SearchEngineHealth({ failureThreshold: 1, cooldownMs: 60_000 }, () => 0)
    health.record('bing', false)
    health.record('yahoo', false)
    expect(rotationOf(['bing', 'yahoo'], health)).toEqual({ active: ['bing', 'yahoo'], skipped: [] })
  })
  it('reports the engines it skipped and queries the rest', async () => {
    const health = new SearchEngineHealth({ failureThreshold: 1, cooldownMs: 60_000 }, () => 0)
    health.record('yahoo', false)
    const requested: string[] = []
    const result = await searchMultiple('q', 5, ['bing', 'yahoo'], async (url) => {
      requested.push(new URL(url).hostname)
      return response(bing('https://example.com/spec'))
    }, undefined, undefined, health)
    expect(requested).toEqual(['www.bing.com'])
    expect(result.sources).toHaveLength(1)
    expect(result.content).toContain('冷却中跳过：yahoo')
  })
})
