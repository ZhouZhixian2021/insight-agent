import { describe, expect, it } from 'vitest'
import type { WebFetchResult } from '@deepseek-ai/dsh-web'
import { discoverOfficialLinks, parseAdvertisedFeeds, parseConferenceNavigationLinks, parseConferenceRelatedLinks,
  parseFeedItems, parseSitemapLocations } from '../src/official-feed.ts'

const fetched = (content: string, statusCode = 200): WebFetchResult => ({ url: 'https://example.com/',
  statusCode, body: { kind: 'html', content }, truncated: false })
const missing = (): WebFetchResult => fetched('', 404)

const atom = `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">
<title><![CDATA[Example Newsroom]]></title>
<entry><updated><![CDATA[2026-11-17T16:59:36.179Z]]></updated><title><![CDATA[Example introduces M6]]></title>
<link href="https://example.com/news/2026/11/m6/"/><content><![CDATA[Press release.]]></content></entry>
<entry><updated><![CDATA[2026-11-10T08:00:00.000Z]]></updated><title>Example ships M6 Ultra</title>
<link rel="alternate" href="/news/2026/11/m6-ultra/"/></entry>
<entry><updated><![CDATA[2026-11-01T08:00:00.000Z]]></updated><title>Example ships M6 Ultra</title>
<link href="https://example.com/news/2026/11/m6-ultra/"/></entry>
</feed>`

const rss = `<?xml version="1.0"?><rss version="2.0"><channel>
<item><title>Specifications</title><link>https://example.com/specs</link><pubDate>Mon, 16 Nov 2026 13:18:00 GMT</pubDate></item>
<item><title>Documentation</title><guid>https://example.com/docs</guid></item>
</channel></rss>`

describe('official feed parsing', () => {
  it('reads Atom entries through CDATA and resolves relative links', () => {
    expect(parseFeedItems(atom, 'https://example.com/newsroom/rss-feed.rss')).toEqual([
      { url: 'https://example.com/news/2026/11/m6/', title: 'Example introduces M6', publishedAt: '2026-11-17T16:59:36.179Z' },
      { url: 'https://example.com/news/2026/11/m6-ultra/', title: 'Example ships M6 Ultra', publishedAt: '2026-11-10T08:00:00.000Z' },
      { url: 'https://example.com/news/2026/11/m6-ultra/', title: 'Example ships M6 Ultra', publishedAt: '2026-11-01T08:00:00.000Z' },
    ])
  })
  it('reads RSS link text and falls back to the guid', () => {
    expect(parseFeedItems(rss, 'https://example.com/feed').map(item => item.url))
      .toEqual(['https://example.com/specs', 'https://example.com/docs'])
  })
  it('rejects non-HTTP links and credentials instead of passing them on', () => {
    const mixed = '<rss><item><link>javascript:alert(1)</link></item><item><link>https://user:key@example.com/a</link></item><item><link>ftp://example.com/b</link></item></rss>'
    expect(parseFeedItems(mixed, 'https://example.com/feed')).toEqual([])
  })
  it('keeps siblings readable after self-closing unknown elements', () => {
    const feed = '<feed><entry><updated>2026-11-17T00:00:00Z</updated><category term="UPDATE"/><title>Launch</title><link href="https://example.com/launch"/></entry></feed>'
    expect(parseFeedItems(feed, 'https://example.com/feed')).toEqual([
      { url: 'https://example.com/launch', title: 'Launch', publishedAt: '2026-11-17T00:00:00Z' },
    ])
  })
  it('advertises feed candidates from the page and ignores unrelated alternates', () => {
    const page = `<head><link rel="alternate" type="application/rss+xml" href="/feed">
      <link rel="alternate" type="application/atom+xml" href="https://example.com/atom.xml">
      <link rel="alternate" hreflang="de" href="/de"></head>`
    expect(parseAdvertisedFeeds(page, 'https://example.com/product')).toEqual([
      'https://example.com/feed', 'https://example.com/atom.xml',
    ])
  })
  it('reads sitemap locations and child sitemap entries', () => {
    const index = '<sitemapindex><sitemap><loc>https://example.com/pages.xml</loc></sitemap></sitemapindex>'
    expect(parseSitemapLocations(index, 'https://example.com/sitemap.xml')).toEqual(['https://example.com/pages.xml'])
    expect(parseSitemapLocations('<urlset><url><loc>/a</loc></url><url><loc>/b</loc></url></urlset>', 'https://example.com/sitemap.xml'))
      .toEqual(['https://example.com/a', 'https://example.com/b'])
  })
  it('reads same-host navigation anchors without requiring article text', () => {
    expect(parseConferenceNavigationLinks('<nav><a href="/events/" aria-label="All events"></a>'
      + '<a href="https://other.example/events/">Other events</a></nav>', 'https://conference.example/'))
      .toEqual([{ url: 'https://conference.example/events/', title: 'All events' }])
  })
  it('retains the entry page URL for cross-site conference links', () => {
    const entry = 'https://conference.example/2025/'
    expect(parseConferenceRelatedLinks('<a href="https://publisher.example/webinar/42">Conference 2025 talks</a>'
      + '<a href="/agenda">Agenda</a><a href="javascript:alert(1)">Ignore</a>', entry))
      .toEqual([{ url: 'https://publisher.example/webinar/42', title: 'Conference 2025 talks', sourceUrl: entry }])
  })
})

describe('official link discovery', () => {
  const options = { maximumLinks: 10, maximumProbes: 6 }

  it('uses a conference entry parser for edition links outside the entry path without changing ordinary probing', async () => {
    const entry = 'https://conference.example/videos/2025/'
    const session = 'https://conference.example/videos/play/2025/42/'
    const requested: string[] = []
    const result = await discoverOfficialLinks(entry, { ...options,
      fetch: async (url) => { requested.push(url); return fetched(`<a href="${session}">Session 42</a>`) },
      entryLinks: (content, sourceUrl) => content.includes('Session 42')
        ? [{ url: new URL('/videos/play/2025/42/', sourceUrl).href, title: 'Session 42' }] : [],
      accept: link => link.url === session,
    })
    expect(requested).toEqual([entry])
    expect(result.links).toEqual([{ url: session, title: 'Session 42' }])
    expect(result.probes?.[0]).toMatchObject({ url: entry, returnedCount: 1, acceptedCount: 1 })
  })

  it('follows a bounded same-site conference directory before sitemap probes', async () => {
    const root = 'https://conference.example/'
    const events = root + 'events/'
    const agenda = root + 'archive/2025/agenda/'
    const requested: string[] = []
    const result = await discoverOfficialLinks(root, { ...options,
      fetch: async (url) => {
        requested.push(url)
        return fetched(url === root ? '<a href="/events/">All events</a>'
          : url === events ? '<a href="/archive/2025/agenda/">Conference 2025 agenda</a>' : '')
      },
      entryLinks: (content, sourceUrl) => [...content.matchAll(/href="([^"]+)"[^>]*>([^<]+)/gu)]
        .map(match => ({ url: new URL(match[1]!, sourceUrl).href, title: match[2]! })),
      entryWaypoints: links => links,
      accept: link => link.url === agenda,
    })
    expect(requested).toEqual([root, events])
    expect(result.links).toEqual([{ url: agenda, title: 'Conference 2025 agenda' }])
    expect(result.probes).toMatchObject([{ returnedCount: 1, acceptedCount: 0 },
      { url: events, returnedCount: 1, acceptedCount: 1 }])
  })

  it('keeps unrelated and off-site navigation out of the probe budget', async () => {
    const root = 'https://conference.example/'
    const events = root + 'events/'
    const requested: string[] = []
    const result = await discoverOfficialLinks(root, { ...options, maximumProbes: 4,
      fetch: async (url) => { requested.push(url); return url === root ? fetched('<main>Conference site</main>') : missing() },
      entryLinks: () => [{ url: 'https://other.example/events/', title: 'External events' },
        { url: events, title: 'All events' }],
      entryWaypoints: links => links,
      accept: () => false,
    })
    expect(requested).toEqual([root, events, root + 'sitemap.xml', root + 'sitemap_index.xml'])
    expect(result.links).toEqual([])
  })

  it('prefers a feed advertised by the page and caps results by newest first', async () => {
    const requested: string[] = []
    const result = await discoverOfficialLinks('https://example.com/product', {
      ...options, maximumLinks: 2,
      fetch: async (url) => {
        requested.push(url)
        if (url === 'https://example.com/product') {
          return fetched('<link rel="alternate" type="application/rss+xml" href="/feed">')
        }
        return url === 'https://example.com/feed' ? fetched(atom) : missing()
      },
    })
    expect(requested).toEqual(['https://example.com/product', 'https://example.com/feed'])
    expect(result.links.map(link => link.url)).toEqual([
      'https://example.com/news/2026/11/m6/', 'https://example.com/news/2026/11/m6-ultra/',
    ])
    expect(result.notes[0]).toContain('2 条')
    expect(result.probes).toMatchObject([
      { url: 'https://example.com/product', status: 'success' },
      { url: 'https://example.com/feed', status: 'success', returnedCount: 3, acceptedCount: 3 },
    ])
  })

  it('keeps the product specifications when dated announcements fill the response window', async () => {
    const result = await discoverOfficialLinks('https://example.com/product', {
      ...options, maximumLinks: 2,
      fetch: async url => url === 'https://example.com/product'
        ? fetched('<a href="/product/specs">M6 specifications</a>') : fetched(atom),
    })
    expect(result.links.map(link => link.url)).toEqual([
      'https://example.com/news/2026/11/m6/', 'https://example.com/product/specs',
    ])
  })

  it('probes well-known feed paths when the page advertises nothing', async () => {
    const requested: string[] = []
    const result = await discoverOfficialLinks('https://example.com/product', {
      ...options,
      fetch: async (url) => {
        requested.push(url)
        return url === 'https://example.com/newsroom/rss-feed.rss' ? fetched(atom) : missing()
      },
    })
    expect(requested).toEqual([
      'https://example.com/product',
      'https://example.com/newsroom/rss-feed.rss',
    ])
    expect(result.links).toHaveLength(2)
  })

  it('falls back to the sitemap and expands one index level', async () => {
    const result = await discoverOfficialLinks('https://example.com/product', {
      ...options, maximumProbes: 8,
      fetch: async (url) => {
        if (url === 'https://example.com/sitemap.xml') {
          return fetched('<sitemapindex><sitemap><loc>https://example.com/pages.xml</loc></sitemap></sitemapindex>')
        }
        if (url === 'https://example.com/pages.xml') {
          return fetched('<urlset><url><loc>https://example.com/a</loc></url><url><loc>https://example.com/b</loc></url></urlset>')
        }
        return missing()
      },
    })
    expect(result.links.map(link => link.url)).toEqual(['https://example.com/a', 'https://example.com/b'])
    expect(result.notes.at(-1)).toContain('站点地图')
  })

  it('falls through to the sitemap when the feed has no product post', async () => {
    const result = await discoverOfficialLinks('https://example.com/product', {
      ...options, maximumProbes: 8,
      accept: link => /m6/u.test(`${link.title ?? ''} ${link.url}`),
      fetch: async (url) => {
        if (url === 'https://example.com/newsroom/rss-feed.rss') {
          return fetched('<feed><entry><title>Company news</title><link href="https://example.com/news/company"/></entry></feed>')
        }
        if (url === 'https://example.com/sitemap.xml') {
          return fetched('<urlset><url><loc>https://example.com/2026/08/apple-introduces-m6</loc></url><url><loc>https://example.com/accessibility</loc></url></urlset>')
        }
        return missing()
      },
    })
    expect(result.links.map(link => link.url)).toEqual(['https://example.com/2026/08/apple-introduces-m6'])
    expect(result.notes.some(note => note.includes('0 条命中产品'))).toBe(true)
    expect(result.notes.at(-1)).toContain('命中 1 条')
  })

  it('recovers a readable product child page when the site has no usable feed or sitemap', async () => {
    const requested: string[] = []
    const result = await discoverOfficialLinks('https://example.com/products/alpha', {
      ...options, maximumProbes: 8,
      accept: link => /alpha/iu.test(link.url) && /plans|features/iu.test(`${link.url} ${link.title ?? ''}`),
      fetch: async (url) => {
        requested.push(url)
        return url === 'https://example.com/products/alpha' ? fetched(`<a href="/products/alpha/plans">Alpha plans</a>
          <a href="/products/alpha/features">Alpha features</a>
          <a href="/products/alpha/plans?locale=en-US">Alpha plans in English</a>
          <a href="/products/beta/plans">Other product</a>
          <a href="https://other.example/products/alpha/plans">External mirror</a>
          <a href="/login">Sign in</a>`) : missing()
      },
    })
    expect(result.links.map(link => link.url)).toEqual([
      'https://example.com/products/alpha/plans', 'https://example.com/products/alpha/features',
    ])
    expect(result.probes?.[0]).toMatchObject({ returnedCount: 2, acceptedCount: 2 })
    expect(requested.filter(url => url === 'https://example.com/products/alpha')).toHaveLength(1)
    expect(result.notes.at(-1)).toContain('官网产品页')
  })

  it('spends no more requests than the caller budget and explains an empty result', async () => {
    let calls = 0
    const result = await discoverOfficialLinks('https://example.com/product', {
      ...options, maximumProbes: 3, maximumLinks: 5,
      fetch: async () => { calls += 1; return missing() },
    })
    expect(calls).toBe(3)
    expect(result.links).toEqual([])
    expect(result.probes).toHaveLength(3)
    expect(result.probes?.every(probe => probe.status === 'failed' && probe.reason === 'HTTP 404')).toBe(true)
    expect(result.notes.at(-1)).toContain('未提供订阅源或站点地图')
  })

  it('survives a transport failure without throwing', async () => {
    const result = await discoverOfficialLinks('https://example.com/product', {
      ...options, maximumProbes: 1, maximumLinks: 5,
      fetch: async () => { throw new Error('fetch failed') },
    })
    expect(result.links).toEqual([])
    expect(result.notes.some(note => note.includes('fetch failed'))).toBe(true)
  })

  it('rejects a URL that is not an official HTTP site', async () => {
    const result = await discoverOfficialLinks('not a url', {
      ...options, fetch: async () => { throw new Error('should not be requested') },
    })
    expect(result).toEqual({ links: [], notes: ['官方站点地址无效'] })
  })
})
