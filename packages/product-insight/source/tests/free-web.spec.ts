import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import WebRuntime, { WebError, type WebFetchResult } from '@deepseek-ai/dsh-web'
import { HttpFetchProvider } from '@deepseek-ai/dsh-web-fetch-http'
import * as provider from '../src/web-provider.ts'
import { parseDuckDuckGoResults, parseDuckDuckGoLiteResults } from '../src/free-search.ts'

const result = (content: string, statusCode = 200): WebFetchResult => ({ url: 'https://html.duckduckgo.com/html/',
  statusCode, body: { kind: 'html', content }, truncated: false })
const html = '<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fspec">Example &amp; specs</a><a class="result__snippet">Version 2 features</a></div>'

describe('free product search', () => {
  it('adds So only to conference searches and retains its original destination URL', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { searchProvider: 'product-free-search' })
    await ctx.plugin(provider, { ...provider.Config(), searchEngines: ['bing'], browserEnabled: false })
    const so = '<li class="res-list" data-result-type="normal"><h3><a '
      + 'href="https://www.so.com/link?m=one" data-mdurl="https://bbs.example/webinar/42">'
      + 'Conference 2025 直播</a></h3></li>'
    const mock = vi.spyOn(HttpFetchProvider.prototype, 'fetch').mockImplementation(async ({ url }) => ({
      ...result(url.includes('so.com') ? so : '<li class="b_algo"><h2><a href="https://example.com/other">'
        + 'Other result</a></h2></li>'), url,
    }))
    try {
      await ctx.web.search({ query: 'Conference 2025', maxResults: 5 })
      expect(mock.mock.calls.some(([request]) => request.url.includes('so.com'))).toBe(false)
      const conferenceRequest = { query: 'Conference 2025', maxResults: 5, conferenceInsight: true as const }
      const found = await ctx.web.search(conferenceRequest)
      expect(found.sources[0]).toMatchObject({ url: 'https://bbs.example/webinar/42', engine: 'so' })
      expect(mock.mock.calls.some(([request]) => request.url.startsWith('https://www.so.com/s?'))).toBe(true)
    } finally { mock.mockRestore(); await ctx.fiber.dispose() }
  })
  it('retries Bing regional redirects for conference requests without changing ordinary searches', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { searchProvider: 'product-free-search' })
    await ctx.plugin(provider, { ...provider.Config(), searchEngines: ['bing'], browserEnabled: false })
    const mock = vi.spyOn(HttpFetchProvider.prototype, 'fetch').mockImplementation(async ({ url }) => {
      if (url.startsWith('https://www.bing.com/')) throw new WebError(
        'cross-origin redirect to https://cn.bing.com is not followed automatically', 'WEB_REDIRECT_BLOCKED')
      return { ...result('<li class="b_algo"><h2><a href="https://developer.apple.com/videos/wwdc2025/">WWDC25 Videos</a></h2></li>'), url }
    })
    try {
      await expect(ctx.web.search({ query: 'WWDC 2025', maxResults: 5 })).rejects.toThrow(/WEB_REDIRECT_BLOCKED/u)
      const conferenceRequest = { query: 'WWDC 2025', maxResults: 5, conferenceInsight: true as const }
      const found = await ctx.web.search(conferenceRequest)
      expect(found.sources).toMatchObject([{ url: 'https://developer.apple.com/videos/wwdc2025/', engine: 'bing' }])
      expect(mock.mock.calls.at(-1)?.[0].url).toContain('https://cn.bing.com/search?')
    } finally { mock.mockRestore(); await ctx.fiber.dispose() }
  })

  it('offers only configured Windows alternatives when Bing is the sole source', async () => {
    for (const searchEngines of [['bing', 'yahoo'], ['bing']] as const) {
      const ctx = new Context()
      await ctx.plugin(WebRuntime, { searchProvider: 'product-free-search' })
      const config = provider.Config()
      config.searchEngines = [...searchEngines]
      config.browserEnabled = false
      await ctx.plugin(provider, config)
      const mock = vi.spyOn(HttpFetchProvider.prototype, 'fetch').mockImplementation(async ({ url }) => {
        if (!url.includes('www.bing.com')) throw new Error('No search page')
        return { ...result('<li class="b_algo"><h2><a href="https://www.apple.com.cn/">Apple</a></h2></li>'), url }
      })
      try {
        const found = await ctx.web.search({ query: 'Apple M6 Geekbench 跑分', maxResults: 5 })
        expect(found.sources).toMatchObject([{ engine: 'bing' }])
        if (process.platform === 'win32' && searchEngines.length > 1) {
          expect(found).toHaveProperty('windowsSearchAlternatives', ['yahoo'])
        } else {
          expect(found).not.toHaveProperty('windowsSearchAlternatives')
        }
      } finally { mock.mockRestore(); await ctx.fiber.dispose() }
    }
  })

  it('reads lite search links and their own snippets without admitting a challenge page', () => {
    const lite = `<table><tr><td><a class='result-link' href='//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fpaper'>Formal &amp; RISC-V</a></td></tr>
      <tr><td class='result-snippet'>Verified an <b>ISA</b> core</td></tr>
      <tr><td><a class='result-link' href='https://example.org/other'>Other result</a></td></tr>
      <tr><td class='result-snippet'>Other snippet</td></tr></table>`
    expect(parseDuckDuckGoLiteResults(result(lite), 5).sources).toEqual([
      { url: 'https://example.org/paper', title: 'Formal & RISC-V', snippet: 'Verified an ISA core' },
      { url: 'https://example.org/other', title: 'Other result', snippet: 'Other snippet' },
    ])
    expect(() => parseDuckDuckGoLiteResults(result('<form id="challenge-form"></form>', 202), 5))
      .toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_CHALLENGE' }))
  })
  it('uses result content regardless of HTTP status and still rejects challenge pages', () => {
    for (const status of [202, 403, 429, 503]) {
      expect(parseDuckDuckGoResults(result(html, status), 5).sources).toHaveLength(1)
    }
    expect(() => parseDuckDuckGoResults(result('<form id="challenge-form"></form>', 202), 5))
      .toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_CHALLENGE' }))
    expect(() => parseDuckDuckGoResults(result('<p>Service unavailable</p>', 202), 5))
      .toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_LAYOUT_CHANGED' }))
  })
  it('retains decoded links and snippets without promoting them to evidence', () => {
    expect(parseDuckDuckGoResults(result(html + html), 5)).toEqual({ truncated: false,
      sources: [{ url: 'https://example.com/spec', title: 'Example & specs', snippet: 'Version 2 features' }] })
    expect(parseDuckDuckGoResults(result(html), 5)).toMatchSnapshot()
    expect(parseDuckDuckGoResults(result('<div class="no-results">No results found</div>'), 5).sources).toEqual([])
  })
  it('distinguishes challenge, rate limiting and changed layouts from no results', () => {
    expect(() => parseDuckDuckGoResults(result('<form id="challenge-form"></form>'), 5)).toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_CHALLENGE' }))
    expect(() => parseDuckDuckGoResults(result('', 429), 5)).toThrow(expect.objectContaining({ code: 'WEB_RATE_LIMITED' }))
    expect(() => parseDuckDuckGoResults(result('<p>Unknown page</p>'), 5)).toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_LAYOUT_CHANGED' }))
  })
  it('registers isolated readers without keys and removes them on disposal', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { searchProvider: 'product-free-search', fetchProvider: 'product-public-page' })
    const fiber = await ctx.plugin(provider, {
      searchHttp1Only: true,
      browserEnabled: false, browserChannel: 'msedge', browserTimeoutMs: 30000,
      browserMaximumRequests: 60, browserMinimumTextCharacters: 300, followPageRedirects: true,
      searchEngineFailureThreshold: 3, searchEngineCooldownMs: 600000,
      timeoutMs: 25000, maximumResponseBytes: 5_000_000,
      maximumBodyCharacters: 500_000, maximumSearchResults: 10,
    })
    const mock = vi.spyOn(HttpFetchProvider.prototype, 'fetch').mockImplementation(async request =>
      request.url.startsWith('https://html.duckduckgo.com/') ? result(html)
        : { ...result('<article>Product specifications.</article>'), url: request.url })
    try {
      expect((await ctx.web.search({ query: 'Example specs', maxResults: 3 })).sources).toHaveLength(1)
      expect(mock.mock.calls[0]?.[0].url).toContain('q=Example+specs')
      expect((await ctx.web.fetch({ url: 'https://example.com/spec' })).body.kind).toBe('html')
      await fiber.dispose()
      await expect(ctx.web.search({ query: 'Example' })).rejects.toThrow()
    } finally { mock.mockRestore(); await ctx.fiber.dispose() }
  })

  it('retries one blocked page with a browser-like agent and keeps the blocked status when it stays blocked', async () => {
    for (const retryStatus of [200, 403]) {
      const ctx = new Context()
      await ctx.plugin(WebRuntime, { searchProvider: 'product-free-search', fetchProvider: 'product-public-page' })
      const fiber = await ctx.plugin(provider, {
        searchHttp1Only: true,
        browserEnabled: false, browserChannel: 'msedge', browserTimeoutMs: 30000,
        browserMaximumRequests: 60, browserMinimumTextCharacters: 300, followPageRedirects: true,
        searchEngineFailureThreshold: 3, searchEngineCooldownMs: 600000,
        timeoutMs: 25000, maximumResponseBytes: 5_000_000,
        maximumBodyCharacters: 500_000, maximumSearchResults: 10,
      })
      let calls = 0
      const mock = vi.spyOn(HttpFetchProvider.prototype, 'fetch').mockImplementation(async (request) => {
        calls += 1
        const statusCode = calls === 1 ? 403 : retryStatus
        return { ...result(statusCode === 200 ? '<article>Product specifications.</article>' : '<p>blocked</p>',
          statusCode), url: request.url }
      })
      try {
        const fetched = await ctx.web.fetch({ url: 'https://example.com/spec' })
        expect(calls).toBe(2)
        expect(fetched.statusCode).toBe(retryStatus)
      } finally { mock.mockRestore(); await fiber.dispose(); await ctx.fiber.dispose() }
    }
  })

  it('rejects the OpenReview challenge landing page before browser rendering', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { fetchProvider: 'product-public-page' })
    const fiber = await ctx.plugin(provider, {
      searchHttp1Only: true, browserEnabled: true, browserChannel: 'msedge', browserTimeoutMs: 30000,
      browserMaximumRequests: 60, browserMinimumTextCharacters: 300, followPageRedirects: true,
      searchEngineFailureThreshold: 3, searchEngineCooldownMs: 600000,
      timeoutMs: 25000, maximumResponseBytes: 5_000_000, maximumBodyCharacters: 500_000, maximumSearchResults: 10,
    })
    const mock = vi.spyOn(HttpFetchProvider.prototype, 'fetch').mockResolvedValue({
      ...result('<title>Verifying your browser | OpenReview</title>'), url: 'https://openreview.net/challenge?redirect=%2Fpdf',
    })
    try {
      await expect(ctx.web.fetch({ url: 'https://openreview.net/pdf?id=paper' }))
        .rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_CHALLENGE' }))
      expect(mock).toHaveBeenCalledTimes(1)
    } finally { mock.mockRestore(); await fiber.dispose(); await ctx.fiber.dispose() }
  })

  it('retries once when the site answers with no usable content type', async () => {
    for (const retrySucceeds of [true, false]) {
      const ctx = new Context()
      await ctx.plugin(WebRuntime, { searchProvider: 'product-free-search', fetchProvider: 'product-public-page' })
      const fiber = await ctx.plugin(provider, {
        searchHttp1Only: true,
        browserEnabled: false, browserChannel: 'msedge', browserTimeoutMs: 30000,
        browserMaximumRequests: 60, browserMinimumTextCharacters: 300, followPageRedirects: true,
        searchEngineFailureThreshold: 3, searchEngineCooldownMs: 600000,
        timeoutMs: 25000, maximumResponseBytes: 5_000_000,
        maximumBodyCharacters: 500_000, maximumSearchResults: 10,
      })
      let calls = 0
      const mock = vi.spyOn(HttpFetchProvider.prototype, 'fetch').mockImplementation(async (request) => {
        calls += 1
        if (calls === 1 || !retrySucceeds) throw new WebError('unsupported content type "unknown"',
          'WEB_UNSUPPORTED_CONTENT_TYPE')
        return { ...result('<article>Product specifications.</article>'), url: request.url }
      })
      try {
        if (retrySucceeds) {
          expect((await ctx.web.fetch({ url: 'https://example.com/spec' })).statusCode).toBe(200)
        } else {
          await expect(ctx.web.fetch({ url: 'https://example.com/spec' }))
            .rejects.toThrow(expect.objectContaining({ code: 'WEB_UNSUPPORTED_CONTENT_TYPE' }))
        }
        expect(calls).toBe(2)
      } finally { mock.mockRestore(); await fiber.dispose(); await ctx.fiber.dispose() }
    }
  })
})
