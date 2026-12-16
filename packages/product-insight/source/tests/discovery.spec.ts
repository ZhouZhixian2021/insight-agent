import { conferenceBrand, conferencePlanOrigin, organiserHomepage } from '../src/conference-navigation.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import { WebError } from '@deepseek-ai/dsh-web'
import { describe, expect, it, vi } from 'vitest'
import type { Product, ProductId, ProductPlan, ProductPlanId, ProductQuestionId } from '@deepseek-ai/dsh-product-insight-model'
import { candidateKey, productCapturedMaterialKey, productMaterialAddress, productMaterialKey, ProductCandidatePool } from '../src/candidate-pool.ts'
import { discoverCandidatePages, fetchProductPages, productSearchQuery, searchAppliesToProductQuestion } from '../src/index.ts'
import { discoverOfficialLinks, parseConferenceNavigationLinks } from '../src/official-feed.ts'
import { fetchConferenceSearchPage } from '../src/conference-search-transport.ts'
import { conferenceIndexQueries, conferenceIndexRecoveryQuery, conferenceRelatedSourceQuery,
  conferenceNavigationSeed, conferenceSearchQuery, conferenceWaypointPriority, conferenceWaypoints, rankConferenceSource } from '../src/conference-sources.ts'
import * as windowsSearch from '../src/windows-search.ts'
import { conferenceLanguageLinks, conferenceSessionKey, hasConferenceTranscript } from '../src/conference-language.ts'

const productId = brandString<ProductId>('product')
const planId = brandString<ProductPlanId>('plan')
const first = brandString<ProductQuestionId>('first')
const second = brandString<ProductQuestionId>('second')
const product: Product = { schemaVersion: 1, productId, name: 'Example', developer: 'Example Inc',
  officialUrl: 'https://example.com/' }
const plan: ProductPlan = { schemaVersion: 1, planId, productId, version: 1, scope: 'Current functions',
  questions: [{ questionId: first, text: 'Features?' }, { questionId: second, text: 'Price?' }],
  approval: { status: 'approved', approvedPlanVersion: 1, reviewedBy: 'user', reviewedAt: '2026-11-05T00:00:00Z', comment: null } }
const now = () => '2026-11-05T00:00:00Z'

describe('arXiv candidate identity', () => {
  const paper = 'Reverse engineering methods in 2026'
  const version = 'https://arxiv.org/abs/2608.27889v1'
  const pdf = 'https://arxiv.org/pdf/2608.27889v1'
  const unversioned = 'https://arxiv.org/abs/2608.27889'
  const other = 'https://arxiv.org/abs/2607.07738v3'

  function selected(sources: readonly { url: string; title: string; ids?: ProductQuestionId[] }[]) {
    const { officialUrl: _site, ...subject } = product
    const pool = new ProductCandidatePool(subject, { ...plan,
      focus: { categories: [], custom: ['Methods'] }, limits: { maximumCandidatePages: 2 } }, now)
    for (const [rank, source] of sources.entries()) {
      pool.observe(source, rank, 'topic-feed:arxiv', source.ids ?? [first], 'direct')
    }
    return [...pool.allocate(2).values()].filter(page => page.screening.status === 'selected')
  }

  it('shares one slot across matching paper forms and preserves a separate paper', () => {
    expect(candidateKey(pdf)).toBe(candidateKey(version))
    const pages = selected([{ url: version, title: paper }, { url: pdf, title: paper },
      { url: unversioned, title: paper, ids: [second] }, { url: other, title: 'Another method' }])
    expect(pages.map(page => page.url)).toEqual([version, other])
    expect(pages[0]?.questionIds).toEqual([first, second])
  })

  it('retains the original PDF address when it arrived first', () => {
    expect(selected([{ url: pdf, title: paper }, { url: version, title: paper }])[0]?.url).toBe(pdf)
  })

  it('shares a reading slot between a PDF viewer and its original file while keeping historical abstract reads distinct', () => {
    const viewer = 'https://github.com/example/recap/blob/main/TAAC_2026.pdf'
    const raw = 'https://raw.githubusercontent.com/example/recap/main/TAAC_2026.pdf'
    expect(productMaterialAddress(viewer)).toBe(raw)
    expect(selected([{ url: viewer, title: paper }, { url: raw, title: paper, ids: [second] }]))
      .toMatchObject([{ url: viewer, questionIds: [first, second] }])
    expect(productMaterialAddress(version)).toBe(pdf)
    expect(productMaterialKey(version.replace('/abs/', '/html/'))).toBe(productMaterialKey(pdf))
    expect(productCapturedMaterialKey(version)).not.toBe(productMaterialKey(pdf))
    expect(productMaterialKey('https://example.com/#/task')).not.toBe(productMaterialKey('https://example.com/#/rules'))
  })

  it('keeps distinct versions, changed titles and unrelated hosts separate', () => {
    expect(candidateKey('https://arxiv.org/abs/2608.27889v2')).not.toBe(candidateKey(version))
    expect(selected([{ url: version, title: paper },
      { url: unversioned, title: 'Revised title' }])).toHaveLength(2)
    expect(selected([{ url: version, title: paper },
      { url: 'https://arxiv.org/abs/2608.27889v2', title: paper },
      { url: unversioned, title: paper }]).map(page => page.url)).toEqual([
      version, 'https://arxiv.org/abs/2608.27889v2',
    ])
    expect(candidateKey('https://example.org/abs/2608.27889v1'))
      .not.toBe(candidateKey('https://example.org/pdf/2608.27889v1'))
  })
})

describe('product search query', () => {
  it('stays under the engine limit and drops the scope prose', () => {
    const query = productSearchQuery({ ...product, name: '苹果自研 M6 芯片（首代 2nm Apple silicon）' },
      '苹果官方公布的 M6 规格是什么——制程、CPU/GPU/神经引擎核心数、内存带宽与能效表述，官方用哪些数据支撑相较上一代的大幅提升？')
    expect(query.length).toBeLessThanOrEqual(60)
    expect(query).not.toContain('Apple silicon')
    expect(query).not.toContain('？')
    expect(query).toContain('M6')
  })

  it('ranks ASCII product terms ahead of prose words', () => {
    expect(productSearchQuery(product, 'How do CPU and GPU compare for gaming?'))
      .toMatch(/^Example cpu gpu/u)
  })

  it('strips a trailing name annotation and terms the name already contains', () => {
    expect(productSearchQuery({ ...product, name: 'Example (2026 edition)' }, 'Example features?'))
      .toBe('Example features')
  })
})

describe('conference-only Bing redirect recovery', () => {
  it('retries only the observed Bing regional redirect with the same query', async () => {
    const requested = 'https://www.bing.com/search?q=WWDC+2025+sessions'
    const fetch = vi.fn(async (url: string) => {
      if (url.startsWith('https://www.bing.com/')) throw new WebError(
        'cross-origin redirect to https://cn.bing.com is not followed automatically', 'WEB_REDIRECT_BLOCKED')
      return { url, statusCode: 200, truncated: false,
        body: { kind: 'html' as const, content: '<html></html>' } }
    })
    const result = await fetchConferenceSearchPage(requested, fetch)
    expect(result.url).toBe('https://cn.bing.com/search?q=WWDC+2025+sessions')
    expect(fetch).toHaveBeenCalledTimes(2)
    await expect(fetchConferenceSearchPage('https://www.bing.com/search?q=test', async () => {
      throw new WebError('cross-origin redirect to https://example.com', 'WEB_REDIRECT_BLOCKED')
    })).rejects.toThrow(/example.com/u)
  })
})

describe('conference agenda discovery', () => {
  const conference = { ...product, name: 'Systems Forum', officialUrl: 'https://forum.example/' }
  const questions = [{ questionId: first, text: 'Which tracks have supporting talks?', searchQueries: ['Systems Forum 2025 talks'] }]
  const singleSlot = { ...plan, questions, limits: { maximumCandidatePages: 1 } }
  const session = { url: 'https://forum.example/talks/42', title: 'Systems Forum 2025 talks about scheduling' }

  const forum: Product = { schemaVersion: 1, productId, name: 'Systems Forum 2025',
    developer: 'Example Inc.', aliases: ['SYSF 2025', 'SYSF25'] }
  const other = { url: 'https://events.example.com/sysf26/', title: 'SYSF26 - Example' }
  const directory = { url: 'https://events.example.com/videos/sysf2025/', title: 'Systems Forum 2025 videos' }

  it('normalizes translated organiser names and reads only unambiguous plan hosts', () => {
    for (const developer of ['Example Inc.（示例公司）', '示例公司（Example Inc.）', 'Example, LLC']) {
      expect(conferenceBrand(developer)).toBe('example')
      expect(conferenceNavigationSeed({ ...forum, developer }, [other])?.href).toBe(other.url)
      expect(conferencePlanOrigin(developer, '官方议程在 events.example.co.uk 发布')).toBe('https://events.example.co.uk/')
    }
    for (const text of ['events.example.com.bad.org', 'http://events.example.com', 'user@example.com',
      'https://example.com:8080', 'example.local', 'events.example.com 和 news.example.com',
      '不要访问 example.com', 'https://example.com@other.org', 'https://other.org/example.com']) {
      expect(conferencePlanOrigin(forum.developer, '官方议程 ' + text)).toBeUndefined()
    }
    expect(organiserHomepage(forum.developer, [{ title: 'Example', url: 'https://account.example.com/' }])).toBeUndefined()
  })

  it('uses a matching publisher homepage when no meeting entry was found, without admitting the homepage', async () => {
    const home = { title: 'Example', url: 'https://www.example.com/' }
    const index = { ...directory, url: home.url + 'videos/sysf2025/' }
    const officialFeed = vi.fn(async () => ({ links: [home, index, other], notes: [] }))
    const result = await discoverCandidatePages({ product: forum, plan: { ...singleSlot,
      conference: { edition: '2025' } }, maxResultsPerQuery: 5 }, {
      now, web: { search: async () => ({ sources: [home], truncated: false }) }, officialFeed,
    })
    expect(officialFeed).toHaveBeenCalledTimes(1)
    expect(result.feedAttempts?.[0]?.requestUrl).toBe(home.url)
    expect(result.candidates.items.filter(p => p.screening.status === 'selected').map(p => p.url)).toEqual([index.url])
  })

  it('uses another edition only for navigation and retains just the target same-origin index', async () => {
    const officialFeed = vi.fn(async () => ({ links: [other, directory,
      { ...directory, url: 'https://unrelated.example/videos/sysf2025/' },
      { url: 'https://events.example.com/sysf26/schedule/', title: 'SYSF26 schedule' }], notes: [] }))
    const result = await discoverCandidatePages({ product: forum, plan: { ...singleSlot,
      conference: { edition: '2025' } }, maxResultsPerQuery: 5 }, {
      now, web: { search: async () => ({ sources: [other], truncated: false }) }, officialFeed,
    })
    expect(officialFeed).toHaveBeenCalledTimes(1)
    expect(result.feedAttempts?.[0]).toMatchObject({ requestUrl: other.url, acceptedCount: 1, selectedCount: 1 })
    expect(result.candidates.items.filter(c => c.screening.status === 'selected').map(c => c.url)).toEqual([directory.url])
  })

  it('rejects misleading domains, ambiguous paths and insecure navigation hints', () => {
    expect(conferenceNavigationSeed(forum, ['https://example.com.fake.org/sysf26/',
      'https://events.example.com/shop/', 'http://events.example.com/sysf26/',
      'https://user@events.example.com/sysf26/', 'https://events.example.com/sysf26/?next=foo',
      'https://events.example.com/sysfake/'].map(url => ({ ...other, url })))).toBeUndefined()
    expect(conferenceNavigationSeed(forum, [{ ...other, url: other.url + 'schedule/' }, other])?.href).toBe(other.url)
  })

  it('skips inferred navigation for ordinary research and when a target agenda is already available', async () => {
    const officialFeed = vi.fn()
    for (const research of [singleSlot, { ...singleSlot, conference: { edition: '2025' } }]) {
      await discoverCandidatePages({ product: forum, plan: research, maxResultsPerQuery: 5 }, {
        now, web: { search: async () => ({ sources: [other, directory], truncated: false }) }, officialFeed,
      })
    }
    expect(officialFeed).not.toHaveBeenCalled()
  })

  it('requires a third-party page to identify the conference and edition outside search snippets', () => {
    const wwdc = { ...conference, name: 'Worldwide Developers Conference', developer: 'Apple',
      aliases: ['WWDC', 'WWDC25'], officialUrl: 'https://developer.apple.com/' }
    const dictionary = rankConferenceSource(wwdc, { edition: '2025' }, 'Worldwide Developers Conference dictionary',
      new URL('https://dictionary.example/Worldwide_Developers_Conference'), false, false,
      'Examples mention WWDC 2025')
    const unrelated = rankConferenceSource(wwdc, { edition: '2025' }, 'Gaming company profile',
      new URL('https://news.example/2025/12/company-profile'), false, false,
      'Related result for Worldwide Developers Conference 2025')
    const session = rankConferenceSource(wwdc, { edition: '2025' }, 'WWDC25 Xcode session',
      new URL('https://video.example/wwdc25/xcode'), false, false)
    expect(dictionary.editionPage).toBe(false)
    expect(unrelated.editionPage).toBe(false)
    expect(session.editionPage).toBe(true)
    expect(rankConferenceSource({ ...wwdc, name: 'Apple Worldwide Developers Conference' }, { edition: '2025' },
      'Apple’s Worldwide Developers Conference kicks off June 9',
      new URL('https://www.apple.com/newsroom/2025/05/apples-worldwide-developers-conference-kicks-off-june-9/'),
      false, false).editionPage).toBe(true)
  })

  it('uses one conference slot for a publisher article mirrored across language paths', () => {
    const wwdc = { ...conference, name: 'WWDC', developer: 'Apple', aliases: ['WWDC25'],
      officialUrl: 'https://developer.apple.com/' }
    const pool = new ProductCandidatePool(wwdc, { ...singleSlot, conference: { edition: '2025' },
      limits: { maximumCandidatePages: 3 } }, now)
    const article = '/newsroom/2025/06/wwdc25-developer-tools/'
    pool.observe({ url: `https://www.apple.com/fr${article}`, title: 'WWDC25 developer tools' }, 0, 'web', [first])
    pool.observe({ url: `https://www.apple.com${article}`, title: 'WWDC25 developer tools' }, 1, 'web', [first])
    pool.observe({ url: 'https://other.example/wwdc25/session', title: 'WWDC25 session' }, 2, 'web', [first])
    expect([...pool.allocate(3).values()].map(page => page.url)).toEqual([
      `https://www.apple.com${article}`, 'https://other.example/wwdc25/session',
    ])
  })

  it('reserves an official schedule directory before individual talks on the same edition path', () => {
    const pycon = { ...conference, name: 'PyCon US 2025', aliases: ['PyCon'],
      officialUrl: 'https://us.pycon.org/2025/schedule/talks/' }
    const directory = new URL(pycon.officialUrl)
    const talk = new URL('https://us.pycon.org/2025/schedule/presentation/113/')
    expect(rankConferenceSource(pycon, { edition: '2025' }, '', directory, true, false).agendaPriority)
      .toBeGreaterThan(rankConferenceSource(pycon, { edition: '2025' }, 'Building a NoGIL Load Balancer', talk, true, true).agendaPriority)
    const pool = new ProductCandidatePool(pycon, { ...singleSlot, conference: { edition: '2025' },
      limits: { maximumCandidatePages: 2 } }, now)
    pool.observe({ url: talk.href, title: 'Building a NoGIL Load Balancer' }, 0, 'official-feed', [first])
    pool.observe({ url: directory.href }, 1, 'conference-entry', [first])
    expect([...pool.allocate(2).values()].map(page => page.url)).toEqual([directory.href, talk.href])
  })

  it('reports an official conference discovery failure when every probe fails', async () => {
    const meeting = { ...conference, name: 'PyCon US 2025', aliases: ['PyCon'],
      officialUrl: 'https://us.pycon.org/2025/schedule/talks/' }
    const result = await discoverCandidatePages({ product: meeting, plan: { ...singleSlot,
      conference: { edition: '2025' } }, maxResultsPerQuery: 1 }, {
      now, web: { search: async () => ({ sources: [], truncated: false }) },
      officialFeed: async () => ({ links: [], notes: [], probes: [
        { url: meeting.officialUrl, status: 'failed', reason: 'fetch failed' },
        { url: 'https://us.pycon.org/sitemap.xml', status: 'failed', reason: 'HTTP 404' },
      ] }),
    })
    expect(result.feedAttempts?.[0]).toMatchObject({ source: 'official-feed', status: 'failed',
      acceptedCount: 0, probes: [{ reason: 'fetch failed' }, { reason: 'HTTP 404' }] })
  })

  it('does not mistake referral parameters for conference edition evidence', () => {
    const hdc = { ...conference, name: '华为开发者大会 2025', developer: '华为', aliases: ['HDC'] }
    const campaign = new URL('https://forum.example/training/course?ha_source=HDC2025&ha_sourceId=123')
    expect(rankConferenceSource(hdc, { edition: '2025' }, '鸿蒙生态创新课程', campaign, true, true)
      .editionPage).toBe(false)
    const material = new URL('https://forum.example/agenda?conference=HDC2025')
    expect(rankConferenceSource(hdc, { edition: '2025' }, '华为开发者大会议程', material, true, true)
      .editionPage).toBe(true)
  })

  it('keeps campaign-tagged generic links out of conference official-feed candidates', async () => {
    const hdc = { ...conference, name: '华为开发者大会 2025', developer: '华为', aliases: ['HDC'],
      officialUrl: 'https://forum.example/hdc2025/' }
    const generic = { url: 'https://forum.example/training/course?ha_source=HDC2025',
      title: '鸿蒙生态创新课程' }
    const agenda = { url: 'https://forum.example/hdc2025/agenda', title: '华为开发者大会2025议程' }
    const result = await discoverCandidatePages({ product: hdc, plan: { ...singleSlot,
      conference: { edition: '2025' }, limits: { maximumCandidatePages: 3 } }, maxResultsPerQuery: 3 }, {
      now, web: { search: async () => ({ sources: [], truncated: false }) },
      officialFeed: async (_url, accept) => ({ links: [generic, agenda].filter(accept), notes: [] }),
    })
    expect(result.candidates.items.some(page => page.url === generic.url)).toBe(false)
    expect(result.candidates.items.some(page => page.url === agenda.url)).toBe(true)
  })

  it('disambiguates a short acronym without changing queries that already name the conference', () => {
    const hdc = { ...conference, name: '华为开发者大会 2025', aliases: ['HDC', 'HDC 2025'] }
    expect(conferenceSearchQuery(hdc, { edition: '2025' }, 'HDC 2025 主题演讲 回放'))
      .toBe('华为开发者大会 HDC 2025 主题演讲 回放')
    expect(conferenceSearchQuery(hdc, { edition: '2025' }, '华为开发者大会 2025 议程'))
      .toBe('华为开发者大会 2025 议程')
    expect(conferenceSearchQuery({ ...hdc, name: 'Huawei Developer Conference 2025',
      aliases: ['HDC', 'HDC 2025', '华为开发者大会'] }, { edition: '2025' }, 'HDC 2025 分论坛 日程'))
      .toBe('华为开发者大会 HDC 2025 分论坛 日程')
    expect(conferenceIndexQueries(hdc, { edition: '2025' }, 'developer.huawei.com'))
      .toContain('华为开发者大会 2025 官方议程 site:developer.huawei.com')
    expect(conferenceIndexRecoveryQuery(hdc, { edition: '2025' }, 'developer.huawei.com'))
      .toBe('HDC 2025 site:developer.huawei.com')
    expect(conferenceRelatedSourceQuery(hdc, { edition: '2025' }))
      .toBe('华为开发者大会 HDC 2025 分论坛 直播')
    expect(conferenceIndexQueries({ ...conference, name: 'Apple Worldwide Developers Conference 2025',
      aliases: ['WWDC'] }, { edition: '2025' }, 'developer.apple.com'))
      .toContain('WWDC 2025 official conference schedule site:developer.apple.com')
    const natural = conferenceIndexQueries({ ...conference, name: 'Apple Worldwide Developers Conference 2025',
      aliases: ['苹果全球开发者大会', 'WWDC'] }, { edition: '2025' }, 'developer.apple.com')
    expect(natural).toContain('苹果全球开发者大会 2025 官方议程 site:developer.apple.com')
    expect(natural).toContain('WWDC 2025 sessions videos transcripts site:developer.apple.com')
    expect(natural).toContain('WWDC 2025 official sessions videos')
    expect(conferenceIndexQueries({ ...conference, name: 'Worldwide Developers Conference',
      aliases: ['WWDC25', 'WWDC'] }, { edition: '2025' }, 'developer.apple.com'))
      .toContain('WWDC 2025 sessions videos transcripts site:developer.apple.com')
    expect(conferenceIndexRecoveryQuery({ ...conference, aliases: ['WWDC25', 'WWDC'] },
      { edition: '2025' }, 'developer.apple.com')).toBe('WWDC 2025 site:developer.apple.com')
  })

  it('uses one short official-site lookup after programme searches miss the edition', async () => {
    const hdc = { ...conference, name: '华为开发者大会 2025', developer: '华为',
      aliases: ['HDC'], officialUrl: 'https://developer.huawei.com/consumer/cn/' }
    const queries: string[] = []
    const found = await discoverCandidatePages({ product: hdc, maxResultsPerQuery: 4,
      plan: { ...singleSlot, conference: { edition: '2025' } } }, { now, web: { search: async ({ query }) => {
      queries.push(query)
      return { sources: query === 'HDC 2025 site:developer.huawei.com'
        ? [{ url: 'https://developer.huawei.com/consumer/cn/hdc2025', title: '华为开发者大会2025' }]
        : [{ url: 'https://www.huawei.com/cn/', title: '华为官网' }], truncated: false }
    } } })
    expect(queries).toContain('HDC 2025 site:developer.huawei.com')
    expect(found.candidates.items.some(page => page.url === 'https://developer.huawei.com/consumer/cn/hdc2025')).toBe(true)
    expect(found.candidates.items.some(page => page.url === 'https://www.huawei.com/cn/')).toBe(false)
  })

  it('searches for related publisher material when the official entry has no edition links', async () => {
    const hdc = { ...conference, name: '华为开发者大会 2025', developer: '华为',
      aliases: ['HDC'], officialUrl: 'https://developer.huawei.com/consumer/cn/hdc2025' }
    const archive = 'https://bbs.huaweicloud.com/webinar/100035'
    const queries: string[] = []
    const found = await discoverCandidatePages({ product: hdc, maxResultsPerQuery: 5,
      plan: { ...singleSlot, conference: { edition: '2025' }, limits: { maximumCandidatePages: 3 } } },
    { now, officialFeed: async () => ({ links: [], notes: [] }),
      web: { search: async ({ query }) => {
        queries.push(query)
        return { sources: query === '华为开发者大会 HDC 2025 分论坛 直播'
          ? [{ url: archive, title: '华为开发者大会2025_华为云直播' }] : [], truncated: false }
      } } })
    expect(queries).toContain('华为开发者大会 HDC 2025 分论坛 直播')
    expect(found.candidates.items.some(page => page.url === archive && page.screening.status === 'selected')).toBe(true)
  })

  it('skips the short lookup when an official programme search already finds this edition', async () => {
    const hdc = { ...conference, name: '华为开发者大会 2025', developer: '华为',
      aliases: ['HDC'], officialUrl: 'https://developer.huawei.com/consumer/cn/' }
    const queries: string[] = []
    await discoverCandidatePages({ product: hdc, maxResultsPerQuery: 4,
      plan: { ...singleSlot, conference: { edition: '2025' } } }, { now, web: { search: async ({ query }) => {
      queries.push(query)
      return { sources: [{ url: 'https://developer.huawei.com/consumer/cn/hdc2025/agenda',
        title: '华为开发者大会2025 议程' }], truncated: false }
    } } })
    expect(queries).not.toContain('HDC 2025 site:developer.huawei.com')
  })

  it('ranks same-site event directories but rejects another edition and off-site navigation', () => {
    const wwdc = { ...conference, name: 'Worldwide Developers Conference 2025',
      developer: 'Apple', aliases: ['WWDC25', 'WWDC'], officialUrl: 'https://developer.apple.com/' }
    const entry = new URL(wwdc.officialUrl)
    expect(conferenceWaypointPriority(wwdc, { edition: '2025' },
      { url: 'https://developer.apple.com/videos/all-videos/', title: 'All videos' }, entry)).toBe(2)
    expect(conferenceWaypointPriority(wwdc, { edition: '2025' },
      { url: 'https://developer.apple.com/programs/', title: 'Developer Program' }, entry)).toBe(1)
    expect(conferenceWaypointPriority(wwdc, { edition: '2025' },
      { url: 'https://developer.apple.com/wwdc26/schedule/', title: 'WWDC26 schedule' }, entry)).toBe(0)
    expect(conferenceWaypointPriority(wwdc, { edition: '2025' },
      { url: 'https://other.example/events/', title: 'All events' }, entry)).toBe(0)
  })

  it('recognizes an edition live archive and retains its session links', async () => {
    const hdc = { ...conference, name: '华为开发者大会 2025', aliases: ['HDC'] }
    const archive = 'https://bbs.huaweicloud.com/webinar/100035'
    const talk = 'https://bbs.huaweicloud.com/live/HDC_live/202506201430.html'
    const pool = new ProductCandidatePool(hdc, { ...singleSlot, conference: { edition: '2025' } }, now)
    pool.observe({ url: archive, title: '华为开发者大会2025_华为云直播_云社区_华为云' }, 0, 'web', [first])
    const pages = [...pool.allocate(1, new Set([candidateKey(archive)])).values()]
    expect(pages[0]).toMatchObject({ url: archive,
      discoveryChannel: expect.stringMatching(/conference-agenda$/u), screening: { status: 'selected' } })
    const read = await fetchProductPages(pages, { now, saveText: async () => 'stored',
      reviewLayout: { conferenceMaterials: true, conferenceIdentity: { product: hdc, conference: { edition: '2025' } } },
      web: { fetch: async ({ url }) => ({ url, statusCode: 200, truncated: false,
        body: { kind: 'html', content: '<main><h1>华为开发者大会2025 直播回放</h1>'
          + '<section><a href="' + talk + '">2025/06/20 华为开发者大会主题演讲</a></section></main>' } }) } })
    expect(read.snapshots.items[0]).toMatchObject({ status: 'available', materialLinks: [{ url: talk }] })
  })

  it('reads the approved agenda even when it is a site root competing with a deeper official page', async () => {
    const agendaUrl = conference.officialUrl
    const result = await discoverCandidatePages({ product: conference, maxResultsPerQuery: 3,
      plan: { ...singleSlot, conference: { edition: '2025', agendaUrl } } }, {
      now, web: { search: async () => ({ sources: [session, { url: agendaUrl }], truncated: false }) },
    })
    expect(result.candidates.items).toMatchObject([{ url: agendaUrl, discoveryChannel: 'conference-agenda',
      questionIds: [first], screening: { status: 'selected' } }])
    const saveText = vi.fn(async () => 'saved-agenda')
    const fetched = await fetchProductPages(result.candidates.items, { now, saveText,
      web: { fetch: async ({ url }) => ({ url, statusCode: 200, truncated: false,
        body: { kind: 'html', content: '<main><h1>Systems Forum 2025</h1><article>Distributed systems track: '
          + '<a href="/talks/42">Resource scheduling</a></article><article>Languages track: '
          + '<a href="/talks/57">Concurrency checks</a></article></main>' } }) } })
    expect(saveText).toHaveBeenCalledWith(expect.anything(),
      expect.stringMatching(/Resource scheduling[\s\S]*Concurrency checks/u), expect.anything())
    expect(fetched.snapshots.items).toMatchObject([{ status: 'available', materialLinks: [
      { url: session.url, label: 'Resource scheduling' }, { url: 'https://forum.example/talks/57', label: 'Concurrency checks' },
    ] }])
  })

  it('searches for the edition and reserves its schedule over another edition or a popular talk', async () => {
    const { officialUrl: _host, ...withoutSite } = conference
    const agenda = { url: 'https://events.example/2025/schedule', title: 'Systems Forum 2025 schedule' }
    const talk = { url: 'https://events.example/2025/sessions/1', title: 'Systems Forum 2025 keynote' }
    const search = vi.fn(async ({ query }: { query: string }) => ({
      sources: query.includes('official conference schedule') ? [talk, session,
        { url: 'https://events.example/2024/schedule', title: 'Systems Forum 2024 schedule' }, agenda] : [session],
      truncated: false,
    }))
    const topicFeed = vi.fn(), newsFeed = vi.fn()
    const result = await discoverCandidatePages({ product: withoutSite, maxResultsPerQuery: 5,
      plan: { ...singleSlot, conference: { edition: '2025' } } }, { now, web: { search }, topicFeed, newsFeed })
    expect(search.mock.calls[0]?.[0].query).toBe('Systems Forum 2025 official conference schedule')
    expect(result.candidates.items).toMatchObject([{ url: agenda.url, sourceType: 'other', discoveryChannel: 'web:conference-agenda',
      screening: { status: 'selected' } }])
    expect(topicFeed).not.toHaveBeenCalled()
    expect(newsFeed).not.toHaveBeenCalled()
  })

  it('recognizes the organiser’s shortened edition in a session index', () => {
    const pool = new ProductCandidatePool({ ...conference, name: 'WWDC', officialUrl: 'https://developer.apple.com/' },
      { ...singleSlot, conference: { edition: '2024' } }, now)
    const url = 'https://developer.apple.com/videos/wwdc24/sessions/'
    pool.observe({ url, title: 'WWDC24' }, 1, 'web')
    pool.observe({ url: 'https://developer.apple.com/videos/play/wwdc24/1', title: 'WWDC24 keynote' }, 0, 'web')
    expect([...pool.allocate(1).values()]).toMatchObject([{ url, screening: { status: 'selected' } }])
  })

  it('rejects a different shortened edition when the plan only names a dated acronym', () => {
    const wwdc = { ...conference, name: 'Worldwide Developers Conference 2025',
      developer: 'Apple Inc.', officialUrl: 'https://developer.apple.com/wwdc25/',
      aliases: ['WWDC25'] }
    const pool = new ProductCandidatePool(wwdc,
      { ...singleSlot, conference: { edition: '2025' } }, now)
    const page = pool.screen({ url: 'https://developer.apple.com/wwdc26/schedule/forums/',
      title: 'Apple Developer Forums schedule' }, new Set([first]), 'official-feed').page
    expect(page.screening.status).toBe('excluded')
    expect(rankConferenceSource(wwdc, { edition: '2025' }, page.title ?? '', new URL(page.url), true, true).conflicting)
      .toBe(true)
  })

  it('reserves the requested track in a hash-routed Chinese programme and ranks this edition’s talk first', async () => {
    const site = 'https://forum.example/'
    const agenda = site + '#/系统论坛/2025/语言/议程'
    const talk = site + 'talks/compiler'
    const sources = [
      { url: site + '#/系统论坛/2025/系统/议程', title: '系统' }, { url: agenda, title: '语言' },
      { url: site + 'talks/2024/compiler', title: '系统论坛 2024 · 语言：编译器' },
      { url: site + 'talks/2025/kernel', title: '系统论坛 2025 · 系统：内核' },
      { url: talk, title: '系统论坛 2025 · 语言：编译器' },
    ]
    const result = await discoverCandidatePages({ product: { ...conference, name: '系统论坛' },
      plan: { ...singleSlot, limits: { maximumCandidatePages: 2 }, conference: { edition: '2025', track: '语言' } },
      maxResultsPerQuery: sources.length }, { now, web: { search: async () => ({ sources, truncated: false }) } })
    expect(result.candidates.items.map(page => page.url)).toEqual([new URL(agenda).href, talk])
  })

  it('matches Chinese and English ordinals without treating a digit in the year as an edition', async () => {
    const sources = [
      { url: 'https://forum.example/2024/schedule', title: 'Systems Forum 2024 Schedule' },
      { url: 'https://forum.example/3/schedule', title: 'Systems Forum • 3rd edition • Schedule' },
      { url: 'https://forum.example/two/schedule', title: '系统论坛 第二届 议程' },
    ]
    for (const edition of ['2', '2nd edition', '第2届']) {
      const result = await discoverCandidatePages({ product: { ...conference, aliases: ['系统论坛'] }, maxResultsPerQuery: 4,
        plan: { ...singleSlot, conference: { edition } } }, { now, web: { search: async () => ({ sources, truncated: false }) } })
      expect(result.candidates.items[0]?.url).toBe(sources[2]!.url)
    }
  })

  it('retains current sessions on the agenda host even when a technical keyword is absent', async () => {
    const { officialUrl: _site, ...withoutSite } = conference
    const agendaUrl = 'https://developer.apple.com/news/?id=0ofaehl4'
    const talk = { url: 'https://developer.apple.com/videos/play/wwdc2024/10136/', title: 'What’s new in Swift — WWDC24' }
    const older = { url: 'https://developer.apple.com/videos/play/wwdc2022/1/', title: 'Previous session — WWDC22' }
    const result = await discoverCandidatePages({ product: { ...withoutSite, name: '苹果全球开发者大会', aliases: ['WWDC'] }, maxResultsPerQuery: 3,
      plan: { ...singleSlot, conference: { edition: '2024', agendaUrl }, limits: { maximumCandidatePages: 2 },
        questions: [{ questionId: first, text: 'What changed?', searchQueries: ['WWDC24 Swift guide'] }] } },
    { now, web: { search: async () => ({ sources: [older, talk], truncated: false }) } })
    expect(result.candidates.items.map(page => page.url)).toEqual([agendaUrl, talk.url])
  })

  it('inspects a generic programme on the organiser host produced by the edition-specific agenda search', async () => {
    const session = { url: 'https://forum.example/talks/42', title: 'Systems Forum 2025 talks' }
    const agenda = { url: 'https://forum.example/programme', title: 'Programme' }
    const result = await discoverCandidatePages({ product: conference, maxResultsPerQuery: 2,
      plan: { ...singleSlot, conference: { edition: '2025' } } },
    { now, web: { search: async ({ query }) => ({ sources: query.includes('official conference schedule') ? [agenda] : [
      session, { url: 'https://unrelated.example/2025/schedule', title: 'Systems Forum 2025 schedule' }], truncated: false }) } })
    expect(result.candidates.items[0]?.url).toBe(agenda.url)
  })

  it('finds an edition archive when a programme search misses and follows its session links', async () => {
    const wwdc = { ...conference, name: 'WWDC', developer: 'Apple', officialUrl: 'https://developer.apple.com/' }
    const archive = 'https://developer.apple.com/videos/wwdc2025/'
    const session = 'https://developer.apple.com/videos/play/wwdc2025/286/'
    const search = vi.fn(async ({ query, conferenceInsight }: { query: string; conferenceInsight?: true }) => {
      expect(conferenceInsight).toBe(true)
      return { sources: query.includes('sessions videos transcripts') ? [
        { url: 'https://developer.apple.com/videos/wwdc2024/', title: 'WWDC24 - Videos' },
        { url: archive, title: 'WWDC25 - Videos' },
      ] : [], truncated: false }
    })
    const result = await discoverCandidatePages({ product: wwdc, maxResultsPerQuery: 3,
      plan: { ...singleSlot, conference: { edition: '2025' } } }, { now, web: { search } })
    expect(search.mock.calls.map(([request]) => request.query)).toContain(
      'WWDC 2025 sessions videos transcripts site:developer.apple.com')
    expect(result.candidates.items).toMatchObject([{ url: archive, screening: { status: 'selected' } }])
    expect(result.candidates.items[0]?.discoveryChannel).toMatch(/conference-agenda$/u)
    const captured = await fetchProductPages(result.candidates.items, { now, saveText: async () => archive,
      reviewLayout: { conferenceMaterials: true, conferenceIdentity: { product: wwdc, conference: { edition: '2025' } } },
      web: { fetch: async ({ url }) => ({ url, statusCode: 200, truncated: false,
        body: { kind: 'html', content: '<main><h1>WWDC25 - Videos</h1><article><a href="' + session
          + '">Meet the Foundation Models framework</a></article></main>' } }) } })
    expect(captured.snapshots.items).toMatchObject([{ status: 'available', materialLinks: [
      { url: session, label: 'Meet the Foundation Models framework' },
    ] }])
  })

  it('does not mistake a general organiser program for this edition while selecting navigation', async () => {
    const wwdc = { ...conference, name: 'WWDC', developer: 'Apple',
      officialUrl: 'https://developer.apple.com/' }
    const archive = { url: 'https://developer.apple.com/videos/wwdc2025/', title: 'WWDC25 - Videos' }
    const result = await discoverCandidatePages({ product: wwdc, maxResultsPerQuery: 3,
      plan: { ...singleSlot, conference: { edition: '2025' } } }, { now,
      web: { search: async () => ({ sources: [], truncated: false }) },
      officialFeed: async (_url, accept, _signal, conference, waypoints) => {
        expect(conference).toBe(true)
        expect(accept({ url: 'https://developer.apple.com/programs/', title: 'Apple Developer Program' })).toBe(false)
        expect(accept(archive)).toBe(true)
        expect(waypoints?.([{ url: 'https://developer.apple.com/events/', title: 'All events' }],
          'https://developer.apple.com/')).toHaveLength(1)
        return { links: [archive], notes: [] }
      },
    })
    expect(result.candidates.items.some(page => page.url === archive.url
      && page.screening.status === 'selected')).toBe(true)
  })

  it('reserves navigation probes for distinct directories ahead of individual recordings', () => {
    const site = 'https://events.example/'
    const paths = ['videos/play/other/100/', 'videos/play/other/101/', 'watch?id=77', 'sessions/987',
      'videos/all-videos/', 'videos/', 'videos', 'archives/', 'events/', 'videos/play/other/2025/']
    const ranked = conferenceWaypoints(conference, { edition: '2025' },
      paths.map(path => ({ url: site + path, title: 'Videos' })), site)
    expect(ranked.map(l => l.url.slice(site.length))).toEqual(['videos/', 'archives/', 'events/', 'videos/all-videos/'])
  })

  it('continues past an edition news item and preserves the programme under a one-link feed cap', async () => {
    const site = conference.officialUrl
    const library = site + 'videos/'
    const directory = library + 'systems2025/'
    const requests: string[] = []
    const result = await discoverCandidatePages({ product: conference,
      plan: { ...singleSlot, conference: { edition: '2025' } }, maxResultsPerQuery: 1 }, {
      now, web: { search: async () => ({ sources: [], truncated: false }) },
      officialFeed: (url, accept, signal, _conference, waypoints) => discoverOfficialLinks(url, {
        maximumLinks: 1, maximumProbes: 6, ...(signal && { signal }), accept, entryLinks: parseConferenceNavigationLinks,
        ...(waypoints && { entryWaypoints: waypoints }), fetch: async (target) => {
          requests.push(target)
          const content = target === site ? '<a href="/news/2025">Systems Forum 2025 announced</a>'
            + '<a href="/videos/play/latest/1/">Talk one</a><a href="/videos/play/latest/2/">Talk two</a>'
            + '<a href="/videos/">Video library</a>' : '<a href="' + directory + '">Systems Forum 2025 sessions</a>'
          return { url: target, statusCode: 200, truncated: false, body: { kind: 'html', content } }
        },
      }),
    })
    expect(requests).toEqual([site, library])
    expect(result.candidates.items.map(c => c.url)).toEqual([directory])
  })

  it('keeps programme links while excluding conference account and logistics pages', async () => {
    const meeting = { ...conference, officialUrl: 'https://forum.example/2025/' }
    const result = await discoverCandidatePages({ product: meeting, maxResultsPerQuery: 5,
      plan: { ...singleSlot, conference: { edition: '2025' } } }, {
      now, web: { search: async () => ({ sources: [], truncated: false }) },
      officialFeed: async () => ({ notes: [], links: ['accounts/dashboard/', 'venue/hotels/',
        'sponsorship/', 'volunteer/session-staff/', 'schedule/talks/'].map(path =>
        ({ url: meeting.officialUrl + path, title: 'Systems Forum 2025' })) }),
    })
    expect(result.feedAttempts?.[0]?.acceptedCount).toBe(1)
    expect(result.candidates.items[0]?.url).toBe(meeting.officialUrl + 'schedule/talks/')
  })

  it('continues from a generic organiser page to an edition video directory', async () => {
    const entry = 'https://developer.example/meeting25/'
    const generic = 'https://developer.example/programs/'
    const videos = 'https://developer.example/videos/'
    const directory = 'https://developer.example/videos/meeting2025/'
    const meeting = { ...conference, name: 'Meeting', aliases: ['MEETING'],
      officialUrl: entry }
    const requested: string[] = []
    const result = await discoverCandidatePages({ product: meeting, maxResultsPerQuery: 2,
      plan: { ...singleSlot, conference: { edition: '2025' }, limits: { maximumCandidatePages: 3 } } },
    { now, web: { search: async () => ({ sources: [], truncated: false }) },
      officialFeed: (url, accept, signal, _conference, waypoints) => discoverOfficialLinks(url, {
        maximumLinks: 10, maximumProbes: 6, ...(signal && { signal }), accept,
        entryLinks: parseConferenceNavigationLinks, ...(waypoints && { entryWaypoints: waypoints }),
        fetch: async (target) => {
          requested.push(target)
          const content = target === entry
            ? `<a href="${generic}">Developer Program</a><a href="${videos}">All Videos</a>`
            : target === videos ? `<a href="${directory}">Meeting 2025 Sessions</a>` : ''
          return { url: target, statusCode: 200, body: { kind: 'html', content }, truncated: false }
        },
      }),
    })
    expect(requested).toEqual([entry, videos])
    expect(result.feedAttempts?.[0]?.probes).toMatchObject([
      { url: entry, acceptedCount: 0 }, { url: videos, acceptedCount: 1 },
    ])
    expect(result.candidates.items.some(page => page.url === generic)).toBe(false)
    expect(result.candidates.items.some(page => page.url === directory
      && page.screening.status === 'selected')).toBe(true)
  })

  it('keeps official structure discovery when a planned agenda address may be stale', async () => {
    const meeting = { ...conference, name: 'WWDC', developer: 'Apple',
      officialUrl: 'https://developer.example/wwdc/' }
    const oldAgenda = 'https://developer.example/wwdc25/'
    const directory = 'https://developer.example/videos/wwdc2025/'
    const officialFeed = vi.fn(async (_url: string, accept: (link: { url: string; title?: string }) => boolean) => ({
      links: [{ url: directory, title: 'WWDC 2025 Sessions' }].filter(accept), notes: [],
    }))
    const found = await discoverCandidatePages({ product: meeting, maxResultsPerQuery: 2,
      plan: { ...singleSlot, conference: { edition: '2025', agendaUrl: oldAgenda },
        limits: { maximumCandidatePages: 2 } } }, {
      now, web: { search: async () => ({ sources: [], truncated: false }) }, officialFeed,
    })
    expect(officialFeed).toHaveBeenCalledOnce()
    expect(found.candidates.items.map(page => page.url)).toEqual([oldAgenda, directory])
  })

  it('keeps edition session leads found from an approved archive while excluding another edition', async () => {
    const wwdc = { ...conference, name: 'WWDC', developer: 'Apple', officialUrl: 'https://developer.apple.com/videos/wwdc2025/' }
    const current = 'https://developer.apple.com/videos/play/wwdc2025/286/'
    const older = 'https://developer.apple.com/videos/play/wwdc2024/286/'
    const officialFeed = vi.fn(async (_url: string, accept: (link: { url: string; title?: string }) => boolean,
      _signal?: AbortSignal, conferenceMode?: true) => {
      expect(conferenceMode).toBe(true)
      const links = [{ url: current, title: 'Meet the Foundation Models framework', sourceUrl: wwdc.officialUrl },
        { url: older, title: 'WWDC24 Session' }].filter(accept)
      return { links, notes: [], probes: [{ url: wwdc.officialUrl, status: 'success' as const,
        returnedCount: 2, acceptedCount: links.length }] }
    })
    const found = await discoverCandidatePages({ product: wwdc, plan: { ...singleSlot,
      limits: { maximumCandidatePages: 2 }, conference: { edition: '2025' } }, maxResultsPerQuery: 2 },
    { now, web: { search: async () => ({ sources: [], truncated: false }) }, officialFeed })
    expect(found.candidates.items.map(page => page.url)).toEqual([wwdc.officialUrl, current])
    expect(found.candidates.items[1]?.followedFrom).toMatchObject([{ candidatePageId: found.candidates.items[0]?.candidatePageId,
      url: current }])
    expect(found.feedAttempts?.[0]).toMatchObject({ source: 'official-feed', acceptedCount: 1,
      selectedCount: 1, probes: [{ url: wwdc.officialUrl, returnedCount: 2, acceptedCount: 1 }] })
  })

  it('admits a bounded cross-site programme linked by the approved conference entry', async () => {
    const hdc = { ...conference, name: '华为开发者大会 2025', developer: '华为',
      aliases: ['HDC'], officialUrl: 'https://developer.huawei.com/consumer/cn/hdc2025' }
    const archive = { url: 'https://publisher.example/webinar/100035', title: 'HDC 2025 直播',
      sourceUrl: hdc.officialUrl }
    const unrelated = { url: 'https://shop.example/hdc2025/tickets', title: 'HDC 2025 门票',
      sourceUrl: hdc.officialUrl }
    const sourcePlan = { ...singleSlot, conference: { edition: '2025' },
      limits: { maximumCandidatePages: 3, maximumGapSearches: 1 } }
    const found = await discoverCandidatePages({ product: hdc, maxResultsPerQuery: 2,
      plan: sourcePlan },
    { now, web: { search: async () => ({ sources: [], truncated: false }) },
      officialFeed: async (_url, accept) => ({ links: [archive, unrelated].filter(accept), notes: [] }) })
    expect(found.candidates.items.some(page => page.url === archive.url
      && page.screening.status === 'selected' && page.followedFrom?.length === 1)).toBe(true)
    expect(found.candidates.items.some(page => page.url === unrelated.url)).toBe(false)
    const linked = found.candidates.items.find(page => page.url === archive.url)!
    const saveText = vi.fn(async () => 'stored')
    const reviewLayout = { conferenceIdentity: { product: hdc, conference: { edition: '2025' } } }
    const wrong = await fetchProductPages([linked], { now, saveText, reviewLayout,
      web: { fetch: async () => ({ url: archive.url, statusCode: 200, truncated: false,
        body: { kind: 'html', content: '<main><h1>Company webinars</h1><p>Upcoming workshops and training.</p>'
          + '<p>Browse the latest sessions from our experts.</p></main>' } }) } })
    expect(wrong.snapshots.items[0]?.status).toBe('failed')
    expect(saveText).not.toHaveBeenCalled()
    const current = await fetchProductPages([linked], { now, saveText, reviewLayout,
      web: { fetch: async () => ({ url: archive.url, statusCode: 200, truncated: false,
        body: { kind: 'html', content: '<main><h1>华为开发者大会2025直播</h1>'
          + '<p>本届主题演讲和分论坛直播场次。</p><p>2025年6月21日，开发者分享最新实践。</p></main>' } }) } })
    expect(current.snapshots.items[0]?.status).toBe('available')
    const followUp = await discoverCandidatePages({ product: hdc, plan: sourcePlan,
      maxResultsPerQuery: 2, existing: found, gapQuestionIds: [first] },
    { now, web: { search: async () => ({ sources: [], truncated: false }) } })
    expect(followUp.searches.find(search => search.reason === 'evidence_gap')?.query).toContain('site:publisher.example')
    const afterFailedRead = await discoverCandidatePages({ product: hdc, plan: sourcePlan,
      maxResultsPerQuery: 2, existing: found, gapQuestionIds: [first],
      unavailablePages: new Set([linked.candidatePageId]) },
    { now, web: { search: async () => ({ sources: [], truncated: false }) } })
    expect(afterFailedRead.searches.at(-1)?.query).not.toContain('site:publisher.example')
  })

  it('keeps a supplied conference entry when search returns nothing', async () => {
    const entry = 'https://forum.example/2025/'
    const result = await discoverCandidatePages({ product: { ...conference, officialUrl: entry },
      maxResultsPerQuery: 2, plan: { ...singleSlot, conference: { edition: '2025' } } },
    { now, web: { search: async () => ({ sources: [], truncated: false }) } })
    expect(result.candidates.items).toMatchObject([{ url: entry, screening: { status: 'selected' } }])
  })

  it('uses an approved organiser host for an unresolved conference question', async () => {
    let gap = false
    const search = vi.fn(async ({ query }: { query: string }) => ({
      sources: gap && query.includes('site:forum.example')
        ? [{ url: 'https://forum.example/2025/sessions/1', title: 'Systems Forum 2025 tracks' }] : [],
      truncated: false,
    }))
    const conferencePlan = { ...singleSlot, conference: { edition: '2025' },
      limits: { maximumCandidatePages: 3, maximumGapSearches: 1 } }
    const initial = await discoverCandidatePages({ product: conference, plan: conferencePlan,
      maxResultsPerQuery: 3 }, { now, web: { search } })
    gap = true
    const recovered = await discoverCandidatePages({ product: conference, plan: conferencePlan,
      maxResultsPerQuery: 3, existing: initial, gapQuestionIds: [first] }, { now, web: { search } })
    expect(recovered.searches.at(-1)).toMatchObject({ reason: 'evidence_gap', status: 'success' })
    expect(recovered.searches.at(-1)?.query).toContain('site:forum.example')
    expect(recovered.candidates.items.some(page => page.url === 'https://forum.example/2025/sessions/1'
      && page.screening.status === 'selected')).toBe(true)
  })

  it('replaces a failed conference page when the approved candidate budget is full', async () => {
    const meeting = { ...conference, officialUrl: 'https://forum.example/2025/' }
    const scoped = { ...singleSlot, conference: { edition: '2025' } }
    let failedRead = false
    const search = vi.fn(async ({ query }: { query: string }) => ({
      sources: failedRead && query.includes('site:forum.example')
        ? [{ url: 'https://forum.example/2025/talks/42', title: 'Systems Forum 2025 scheduling talk' }]
        : [], truncated: false,
    }))
    const initial = await discoverCandidatePages({ product: meeting, plan: scoped,
      maxResultsPerQuery: 2 }, { now, web: { search } })
    const failedId = initial.candidates.items[0]!.candidatePageId
    failedRead = true
    const recovered = await discoverCandidatePages({ product: meeting, plan: scoped,
      maxResultsPerQuery: 2, existing: initial, gapQuestionIds: [first],
      unavailablePages: new Set([failedId]) }, { now, web: { search } })
    expect(recovered.searches.at(-1)).toMatchObject({ status: 'success', reason: 'evidence_gap', recordedCount: 1 })
    expect(recovered.candidates.items).toMatchObject([{ url: 'https://forum.example/2025/talks/42' }])
    expect(recovered.candidates.items[0]?.candidatePageId).not.toBe(failedId)
  })

  it('tries one different conference material query when a gap search yields no candidate', async () => {
    const meeting = { ...conference, officialUrl: 'https://forum.example/2025/' }
    const scoped = { ...singleSlot, conference: { edition: '2025' } }
    let failedRead = false
    const search = vi.fn(async ({ query }: { query: string }) => ({ sources: failedRead
      && query.includes('transcripts') ? [{ url: 'https://forum.example/2025/talks/42',
        title: 'Systems Forum 2025 scheduling talk' }] : [], truncated: false }))
    const initial = await discoverCandidatePages({ product: meeting, plan: scoped,
      maxResultsPerQuery: 2 }, { now, web: { search } })
    failedRead = true
    const recovered = await discoverCandidatePages({ product: meeting, plan: scoped,
      maxResultsPerQuery: 2, existing: initial, gapQuestionIds: [first],
      unavailablePages: new Set([initial.candidates.items[0]!.candidatePageId]) }, { now, web: { search } })
    expect(recovered.searches.slice(-2).map(item => [item.reason, item.recordedCount])).toEqual([
      ['evidence_gap', 0], ['conference_source_recovery', 1],
    ])
    expect(recovered.candidates.items[0]?.url).toBe('https://forum.example/2025/talks/42')
  })

  it('deduplicates language mirrors in initial selection without merging sessions, hosts or editions', () => {
    const url = 'https://forum.example/sessions/2025/42/'
    const mirror = 'https://forum.example/fr/sessions/2025/42?time=40'
    const pool = new ProductCandidatePool(conference, { ...singleSlot, conference: { edition: '2025' } }, now)
    for (const address of [mirror, url, url.replace('42', '43')]) {
      pool.observe({ url: address, title: 'Systems Forum 2025 talk' }, 0, 'web', [first])
    }
    expect([...pool.allocate(3).values()].map(c => c.url).sort()).toEqual([url, url.replace('42', '43')])
    expect(conferenceSessionKey(mirror)).toBe(conferenceSessionKey(url))
    for (const other of [url.replace('2025', '2024'), url.replace('42', '43'), url + '?track=2',
      url.replace('forum.', 'other.')]) expect(conferenceSessionKey(other)).not.toBe(conferenceSessionKey(url))
    expect(conferenceSessionKey('https://forum.example/en/talks/2025')).toBeUndefined()
  })

  it('follows only declared same-session languages and prioritizes the neutral version', () => {
    const url = 'https://forum.example/fr/talks/2025/42'
    const head = ['/de/talks/2025/42', '/es/talks/2025/42', '/talks/2024/42', '/talks/2025/43',
      'https://other.example/talks/2025/42', '/talks/2025/42']
      .map(href => '<link rel="alternate" hreflang="en" href="' + href + '">').join('')
    expect(conferenceLanguageLinks(url, head)).toEqual(['https://forum.example/talks/2025/42', 'https://forum.example/de/talks/2025/42'])
    expect(conferenceLanguageLinks(url, '<a href="/talks/2025/42">English</a>')).toEqual([])
    for (const label of ['转写文稿', '자막 전문', 'Transcript']) expect(hasConferenceTranscript(label + '\nSpeech')).toBe(true)
    expect(hasConferenceTranscript('Check the transcript for more information.')).toBe(false)
  })

  describe('conference transport recovery', () => {
    const url = 'https://forum.example/2025/agenda'
    const pool = new ProductCandidatePool(conference, { ...singleSlot, conference: { edition: '2025', agendaUrl: url } }, now)
    pool.observe({ url }, 0, 'conference-agenda', [first])
    const pages = [...pool.allocate(1).values()]
    const reviewLayout = { conferenceIdentity: { product: conference, conference: { edition: '2025' } } }
    const response = { url, statusCode: 200, truncated: false, body: { kind: 'text' as const, content: 'Forum 2025.' } }
    const transport = (code: string) => new WebError('web fetch failed: TypeError: fetch failed', 'WEB_PROVIDER_ERROR',
      { cause: new TypeError('fetch failed', { cause: Object.assign(new Error('private detail'), { code }) }) })
    const saveText = async () => 'stored'

    it('recovers a dropped connection once with the same URL and a single saved snapshot', async () => {
      const fetch = vi.fn(async () => response).mockRejectedValueOnce(transport('ECONNRESET'))
      const onConferenceFetch = vi.fn(), store = vi.fn(saveText)
      const result = await fetchProductPages(pages, { now, reviewLayout, saveText: store, web: { fetch, onConferenceFetch } })
      const request = { url, conferenceMaterial: true }
      expect(fetch.mock.calls).toEqual([[request, undefined], [request, undefined]])
      expect(result.snapshots.status).toBe('success')
      expect(store).toHaveBeenCalledTimes(1)
      expect(JSON.parse(JSON.stringify(result.snapshots.items[0])).conferenceFetch).toEqual({
        attempts: 2, retry: { phase: 'request', code: 'WEB_PROVIDER_ERROR>ECONNRESET', responseStatus: 200 },
      })
      expect(onConferenceFetch.mock.calls.map(call => call[1])).toEqual([
        'retry=request:WEB_PROVIDER_ERROR>ECONNRESET', 'retry_response=200'])
    })

    it('preserves both causes on persistent failure without copying nested error messages', async () => {
      const fetch = vi.fn(async () => { throw transport('UND_ERR_SOCKET') })
        .mockRejectedValueOnce(new WebError('timed out', 'WEB_FETCH_TIMEOUT'))
      const result = await fetchProductPages(pages, { now, reviewLayout, saveText, web: { fetch } })
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(result.snapshots.failures).toHaveLength(1)
      const message = result.snapshots.failures[0]?.message
      expect(message).toContain('phase=request code=WEB_PROVIDER_ERROR>UND_ERR_SOCKET retry=request:WEB_FETCH_TIMEOUT')
      expect(message).not.toContain('private detail')
      expect(result.snapshots.items[0]?.conferenceFetch).toEqual({
        attempts: 2, retry: { phase: 'request', code: 'WEB_FETCH_TIMEOUT' },
      })
    })

    it('shares a single retry across primary and full-text reads', async () => {
      const fetch = vi.fn(async () => response).mockRejectedValueOnce(transport('EAI_AGAIN'))
      const fetchFullText = vi.fn(async () => { throw transport('ECONNRESET') })
      const result = await fetchProductPages(pages, { now, reviewLayout, saveText, web: { fetch, fetchFullText } }, undefined, 5)
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(fetchFullText).toHaveBeenCalledTimes(1)
      expect(result.snapshots.failures[0]?.message).toContain('phase=full-text')
      expect(result.snapshots.items[0]?.conferenceFetch?.attempts).toBe(3)
    })

    it('respects cancellation during backoff', async () => {
      const controller = new AbortController()
      const fetch = vi.fn(async () => { throw transport('ETIMEDOUT') })
      const result = await fetchProductPages(pages, { now, reviewLayout, saveText,
        web: { fetch, onConferenceFetch: () => controller.abort() } }, controller.signal)
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(result.cancelled).toBe(true)
      expect(result.snapshots.failures).toHaveLength(0)
    })

    it('does not retry certificate, HTTP or storage errors', async () => {
      const fetch = vi.fn(async () => response).mockRejectedValueOnce(transport('CERT_HAS_EXPIRED'))
        .mockResolvedValueOnce({ ...response, statusCode: 403 })
      for (const phase of ['request', 'prepare', 'save']) {
        const result = await fetchProductPages(pages, { now, reviewLayout, web: { fetch },
          saveText: async () => { throw transport('EPIPE') } })
        expect(result.snapshots.failures[0]?.message).toContain('phase=' + phase)
        expect(result.snapshots.failures[0]?.retryable).toBe(false)
      }
      expect(fetch).toHaveBeenCalledTimes(3)
    })

    it('does not infer a transient error from the generic fetch failure message alone', async () => {
      const fetch = vi.fn(async () => { throw new TypeError('fetch failed') })
      const result = await fetchProductPages(pages, { now, reviewLayout, saveText, web: { fetch } })
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(result.snapshots.failures[0]?.message).toContain('phase=request code=UNKNOWN')
    })

    it('leaves regular fetch failures unchanged', async () => {
      const error = transport('ECONNRESET'), onConferenceFetch = vi.fn()
      const fetch = vi.fn(async () => { throw error })
      const result = await fetchProductPages(pages, { now, saveText, web: { fetch, onConferenceFetch } })
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(onConferenceFetch).not.toHaveBeenCalled()
      expect(result.snapshots.items[0]).not.toHaveProperty('conferenceFetch')
      expect(result.snapshots.failures[0]?.message).toBe(error.message)
    })
  })

  it('refuses a language redirect to a different session and keeps ordinary pages on their original URL', async () => {
    const url = 'https://forum.example/fr/videos/play/forum2025/77/'
    const other = 'https://forum.example/videos/play/forum2025/77/'
    const pool = new ProductCandidatePool(conference, { ...singleSlot, conference: { edition: '2025', agendaUrl: url } }, now)
    pool.observe({ url }, 0, 'conference-agenda', [first])
    const pages = [...pool.allocate(1).values()]
    const fetch = vi.fn(async (request: { url: string }) => ({
      url: request.url === url ? url : other.replace('/77/', '/78/'), statusCode: 200, truncated: false,
      body: { kind: 'html' as const, content: request.url === url
        ? '<link rel="alternate" hreflang="en" href="' + other + '"><main><p>Session summary.</p></main>'
        : '<main><p>Transcript</p><p>' + 'Unrelated session.'.repeat(40) + '</p></main>' },
    }))
    const adapters = { now, web: { fetch }, saveText: async () => 'saved' }
    const result = await fetchProductPages(pages, { ...adapters, reviewLayout: {
      conferenceIdentity: { product: conference, conference: { edition: '2025' } } } })
    expect(result.snapshots.items[0]).toMatchObject({ status: 'failed', conferenceFetch: { attempts: 2, languageAttempts: 1 } })
    expect(result.snapshots.items[0]?.conferenceFetch?.retry).toBeUndefined()
    fetch.mockClear()
    await fetchProductPages(pages, adapters)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('allows a trailing slash only for the linked question’s approved archive session', async () => {
    const url = 'https://forum.example/videos/play/forum2024/10171'
    const meeting = { ...conference, name: 'Forum', aliases: ['Forum 2025'] }
    const pool = new ProductCandidatePool(meeting, { ...singleSlot, conference: { edition: '2025' } }, now)
    pool.observe({ url: 'https://forum.example/forum2025/agenda', title: 'Forum 2025 agenda' }, 0, 'conference-agenda', [first])
    const [selected] = pool.allocate(1).values()
    const page = { ...selected!, url, title: 'Forum 2024', questionIds: [first], discoveryChannel: 'material-link' }
    const read = async (target: string, questionId = first, text = 'Compare Forum 2024 and Forum 2025') => {
      const result = await fetchProductPages([page], { now, saveText: async () => 'stored',
        reviewLayout: { conferenceMaterials: true, conferenceIdentity: { product: meeting,
          conference: { edition: '2025' }, questions: [{ questionId, text }] } },
        web: { fetch: async () => ({ url: target, statusCode: 200, truncated: false,
          body: { kind: 'html', content: '<main><h1>Forum 2024</h1><p>Transcript</p><p>'
            + 'Opening speech about migrating existing applications. '.repeat(10) + '</p></main>' } }) } })
      return result.snapshots.items[0]?.status
    }
    expect(await read(url + '/')).toBe('available')
    expect(await read(url + '/', second)).toBe('failed')
    expect(await read(url + '/', first, 'Forum 2025')).toBe('failed')
    for (const target of [url + '?next=1', url.replace('10171', '123'), url.replace('2024', '2025'),
      url.replace('forum.example', 'other.example'), 'https://forum.example/']) {
      expect(await read(target)).toBe('failed')
    }
  })

  it('rejects an old-edition redirect and a label-only agenda only for conference reading', async () => {
    const wwdc = { ...conference, name: 'WWDC', developer: 'Apple', officialUrl: 'https://developer.apple.com/' }
    const selected = (url: string) => new ProductCandidatePool(wwdc,
      { ...singleSlot, conference: { edition: '2025', agendaUrl: url } }, now)
    const archive = 'https://developer.apple.com/videos/wwdc2025/'
    const pool = selected(archive)
    pool.observe({ url: archive }, 0, 'conference-agenda', [first])
    const candidates = [...pool.allocate(1).values()]
    const adapters = { now, saveText: async () => 'stored',
      web: { fetch: async () => ({ url: 'https://developer.apple.com/wwdc26/', statusCode: 200,
        truncated: false, body: { kind: 'html' as const, content: '<main>WWDC26</main>' } }) } }
    const conferenceResult = await fetchProductPages(candidates, { ...adapters,
      reviewLayout: { conferenceIdentity: { product: wwdc, conference: { edition: '2025' } } } })
    expect(conferenceResult.snapshots.items[0]?.status).toBe('failed')
    const ordinaryResult = await fetchProductPages(candidates, adapters)
    expect(ordinaryResult.snapshots.items[0]?.status).toBe('available')

    const hdcUrl = 'https://live.example/hdc2025/meeting.html'
    const hdc = { ...conference, name: 'HDC', developer: 'Huawei', officialUrl: 'https://live.example/' }
    const hdcPool = new ProductCandidatePool(hdc,
      { ...singleSlot, conference: { edition: '2025', agendaUrl: hdcUrl } }, now)
    hdcPool.observe({ url: hdcUrl }, 0, 'conference-agenda', [first])
    const labelOnly = await fetchProductPages([...hdcPool.allocate(1).values()], { now,
      saveText: async () => 'stored',
      reviewLayout: { conferenceIdentity: { product: hdc, conference: { edition: '2025' } } },
      web: { fetch: async ({ url }) => ({ url, statusCode: 200, truncated: false,
        body: { kind: 'html', content: '<main>议程 分享直播间 华为开发者大会（HDC 2025）主题演讲</main>' } }) } })
    expect(labelOnly.snapshots.items[0]?.status).toBe('failed')
  })

  it('marks a video landing page without speech text as insufficient but keeps a transcript', async () => {
    const meeting = { ...conference, name: 'Systems Forum', officialUrl: 'https://forum.example/2025/' }
    const scoped = { ...singleSlot, conference: { edition: '2025' } }
    const video = 'https://forum.example/video/2025/keynote'
    const pool = new ProductCandidatePool(meeting, scoped, now)
    pool.observe({ url: video, title: 'Systems Forum 2025 keynote' }, 0, 'web', [first])
    const candidates = [...pool.allocate(1).values()]
    const capture = (html: string, conference: boolean) => fetchProductPages(candidates, {
      now, saveText: async () => 'stored',
      ...(conference && { reviewLayout: { conferenceIdentity: { product: meeting, conference: { edition: '2025' } } } }),
      web: { fetch: async () => ({ url: video, statusCode: 200, truncated: false,
        body: { kind: 'html' as const, content: html } }) },
    })
    const shell = '<main><h1>Systems Forum 2025 keynote</h1><p>Watch the keynote video.</p>'
      + '<p>Chapters: introduction, systems, developers, closing remarks.</p></main>'
    const insufficient = await capture(shell, true)
    expect(insufficient.snapshots.items[0]?.status).toBe('failed')
    expect(insufficient.snapshots.failures[0]?.message).toContain('no readable speech text')
    expect((await capture(shell, false)).snapshots.items[0]?.status).toBe('available')
    const transcript = '<main><h1>Systems Forum 2025 keynote</h1><h2>Transcript</h2>'
      + '<p>We introduced the new scheduling system and explained its workload limits.</p></main>'
    expect((await capture(transcript, true)).snapshots.items[0]?.status).toBe('available')
  })

  it('rejects a retired conference track redirected to a generic homepage and a login-only replay', async () => {
    const hdc = { ...conference, name: '华为开发者大会 2025', aliases: ['HDC'] }
    const track = 'https://developer.huawei.com/home/hdc/agenda/trackDetail?type=agenda004'
    const replay = 'https://bbs.huaweicloud.com/live/HDC_live/202506201430.html'
    const pages = [track, replay].map(url => new ProductCandidatePool(hdc,
      { ...singleSlot, conference: { edition: '2025', agendaUrl: url } }, now)
      .screen({ url, title: 'HDC 2025 主题演讲' }, new Set([first]), 'material-link').page)
    const saved = vi.fn(async () => 'stored')
    const result = await fetchProductPages(pages, { now, saveText: saved,
      reviewLayout: { conferenceMaterials: true, conferenceIdentity: { product: hdc, conference: { edition: '2025' } } },
      web: { fetch: async ({ url }) => url === track
        ? { url: 'https://developer.huawei.com/', statusCode: 200, truncated: false,
          body: { kind: 'html' as const, content: '<main>华为开发者首页，欢迎探索新技术。</main>' } }
        : { url, statusCode: 200, truncated: false,
          body: { kind: 'html' as const, content: '<main><h1>HDC 2025 主题演讲</h1>'
            + '<p>马上登录，观看直播。马上登录，观看回放。直播正在恢复，请稍后重试。</p></main>' } } } })
    expect(result.snapshots.items.map(item => item.status)).toEqual(['failed', 'failed'])
    expect(saved).not.toHaveBeenCalled()
  })

  it('rejects a same-host HDC edition page redirected to a locale homepage', async () => {
    const hdc = { ...conference, name: '华为开发者大会 2025', developer: '华为',
      aliases: ['HDC'], officialUrl: 'https://developer.huawei.com/consumer/cn/hdc2025' }
    const source = 'https://developer.huawei.com/home/en/hdc/hdc2025.html'
    const selected = new ProductCandidatePool(hdc, { ...singleSlot, conference: { edition: '2025' } }, now)
      .screen({ url: source, title: 'HDC 2025' }, new Set([first]), 'web:bing').page
    const saveText = vi.fn(async () => 'stored')
    const result = await fetchProductPages([selected], { now, saveText,
      reviewLayout: { conferenceIdentity: { product: hdc, conference: { edition: '2025' } } },
      web: { fetch: async () => ({ url: 'https://developer.huawei.com/en/', statusCode: 200,
        truncated: false, body: { kind: 'html', content: '<main><h1>Huawei Developer</h1>'
          + '<p>Activities, workshops and developer resources for everyone.</p></main>' } }) } })
    expect(result.snapshots.items[0]?.status).toBe('failed')
    expect(saveText).not.toHaveBeenCalled()
  })
})

describe('conference candidate admission', () => {
  const hdc: Product = { ...product, name: '华为开发者大会 2025（HDC 2025）', developer: '华为',
    officialUrl: 'https://developer.huawei.com/consumer/cn/', aliases: ['HDC', 'HDC 2025', '鸿蒙大会'] }
  const hdcPlan: ProductPlan = { ...plan, conference: { edition: '2025' },
    questions: [{ questionId: first, text: 'HDC 2025 哪些场次有视频和相关资料？',
      searchQueries: ['HDC 2025 分论坛 回放 视频'] },
    { questionId: second, text: 'HDC 2024 与 HDC 2025 有哪些变化？',
      searchQueries: ['HDC 2024 主题演讲 回顾'] }] }
  const pool = new ProductCandidatePool(hdc, hdcPlan, now)

  it('rejects the five unrelated HDC 2025 session leads despite generic terms or the year', () => {
    const unrelated = [
      { url: 'https://www.iqiyi.com/so/q_3kor', title: '3kor +韓劇-爱奇艺', snippet: '视频 相关' },
      { url: 'https://www.zhihu.com/question/283423382', title: '微信在海外市场是否败给了 WhatsApp？',
        snippet: '时间 发布' },
      { url: 'https://support.microsoft.com/en-us/windows/find-the-recycle-bin',
        title: 'Find the Recycle Bin in Windows', snippet: 'Updated in 2025' },
      { url: 'https://ask.gov.sg/sgcourts/questions/hearing', title: 'Search for hearing details', snippet: '2025' },
      { url: 'https://en.wikipedia.org/wiki/YouTube', title: 'YouTube - Wikipedia', snippet: '2025' },
    ]
    for (const source of unrelated) {
      const page = pool.screen(source, new Set([first]), 'web:bing').page
      expect(page.screening.status).toBe('excluded')
      expect(page.screening.reason).toContain('conference and edition')
    }
  })

  it('admits current edition materials but treats the organiser root only as an entry point', () => {
    const agenda = pool.screen({ url: 'https://developer.huawei.com/consumer/cn/hdc2025/agenda',
      title: '华为开发者大会 2025 议程' }, new Set([first]), 'web').page
    const session = pool.screen({ url: 'https://developer.huawei.com/consumer/cn/hdc2025/session/42',
      title: '鸿蒙应用开发演讲' }, new Set([first]), 'web').page
    const root = pool.screen({ url: 'https://developer.huawei.com/consumer/cn/' }, new Set([first]), 'web').page
    expect([agenda.screening.status, session.screening.status, root.screening.status])
      .toEqual(['selected', 'selected', 'selected'])
    expect(root.screening.reason).toContain('entry point')
    expect(root.screening.reason).toContain('not an edition agenda')
  })

  it('keeps an older edition only for its approved comparison question', () => {
    const older = { url: 'https://developer.huawei.com/consumer/cn/hdc2024/keynote', title: 'HDC 2024 keynote' }
    expect(pool.screen(older, new Set([first]), 'web').page.screening.status).toBe('excluded')
    const comparison = pool.screen(older, new Set([second]), 'web').page
    expect(comparison.screening.status).toBe('selected')
    expect(comparison.questionIds).toEqual([second])
    expect(comparison.screening.reason).toContain('comparison')
  })

  it('rejects a short acronym collision even when a comparison question names its year', () => {
    const crochet = { url: 'https://www.thesprucecrafts.com/how-to-half-double-crochet-stitch',
      title: 'How to Do a Half Double Crochet Stitch (HDC)', snippet: 'Updated in 2024' }
    const page = pool.screen(crochet, new Set([second]), 'web:bing').page
    expect(page.screening.status).toBe('excluded')
    expect(page.screening.reason).toContain('conference and edition')
  })
})

describe('product page discovery', () => {
  it('reads the structured record when the subject has no site', async () => {
    const { officialUrl: _site, ...subjectWithoutSite } = product
    const topicPlan = { ...plan, focus: { categories: ['performance' as const] },
      questions: [{ ...plan.questions[0]!, text: 'Ghidra releases', searchQueries: ['ghidra release notes'] }] }
    const result = await discoverCandidatePages({ product: subjectWithoutSite, plan: topicPlan, maxResultsPerQuery: 5 }, {
      now,
      web: { search: async () => ({ sources: [], truncated: false }) },
      topicFeed: async () => ({ links: [{ url: 'https://github.com/NationalSecurityAgency/ghidra/releases',
        source: 'github', sourceId: 'NationalSecurityAgency/ghidra', title: 'ghidra release notes' }],
      scans: [{ source: 'github', status: 'success', returnedCount: 1, parsedCount: 1 }] }),
    })
    expect(result.candidates.items.map(page => [page.url, page.discoveryChannel])).toEqual([
      ['https://github.com/NationalSecurityAgency/ghidra/releases', 'topic-feed:github'],
    ])
    expect(result.topicSourceAttempts).toMatchObject([{ questionId: first, query: 'ghidra',
      source: 'github', status: 'success', returnedCount: 1, parsedCount: 1,
      acceptedCount: 1, pooledCount: 1, selectedCount: 1 }])
  })

  it('gives another arXiv paper the slot freed by equivalent addresses', async () => {
    const { officialUrl: _site, ...subjectWithoutSite } = product
    const title = 'Reverse engineering methods in 2026'
    const links = [
      { url: 'https://arxiv.org/abs/2608.27889v1', source: 'arxiv' as const, sourceId: '2608.27889v1', title },
      { url: 'https://arxiv.org/pdf/2608.27889v1', source: 'arxiv' as const, sourceId: '2608.27889v1', title },
      { url: 'https://arxiv.org/abs/2608.27889', source: 'arxiv' as const, sourceId: '2608.27889', title },
      { url: 'https://arxiv.org/abs/2607.07738v3', source: 'arxiv' as const, sourceId: '2607.07738v3',
        title: 'Another reverse engineering method in 2026' },
    ]
    const result = await discoverCandidatePages({ product: subjectWithoutSite,
      plan: { ...plan, focus: { categories: [], custom: ['Methods'] },
        questions: [{ questionId: first, text: 'Which reverse engineering methods appeared in 2026?',
          searchQueries: ['reverse engineering methods 2026'] }],
        limits: { maximumCandidatePages: 2 } }, maxResultsPerQuery: 5 }, {
      now, web: { search: async () => ({ sources: [], truncated: false }) },
      topicFeed: async () => ({ links, scans: [
        { source: 'arxiv', status: 'success', returnedCount: 4, parsedCount: 4 },
      ] }), reviewTopicLinks: async () => links.map(link => ({ url: link.url, judgment: 'direct' as const,
        reason: 'Directly relevant to the approved question.' })),
    })
    expect(result.candidates.items.filter(page => page.screening.status === 'selected').map(page => page.url))
      .toEqual([links[0]!.url, links[3]!.url])
  })

  it('keeps a feed link that only the planned words can explain', async () => {
    const { officialUrl: _site, ...subjectWithoutSite } = product
    const topicPlan = { ...plan, focus: { categories: ['performance' as const] },
      questions: [{ ...plan.questions[0]!, text: 'Ghidra 发布了哪些版本', searchQueries: ['ghidra release notes'] }] }
    const result = await discoverCandidatePages({ product: subjectWithoutSite, plan: topicPlan, maxResultsPerQuery: 5 }, {
      now,
      web: { search: async () => ({ sources: [], truncated: false }) },
      topicFeed: async () => ({ links: [
        { url: 'https://github.com/NationalSecurityAgency/ghidra/releases', source: 'github',
          sourceId: 'NationalSecurityAgency/ghidra', title: 'ghidra release notes' },
        { url: 'https://calendar.test/2026', source: 'github', sourceId: 'calendar/test', title: 'Singapore Calendar 2026' },
      ], scans: [{ source: 'github', status: 'success', returnedCount: 2, parsedCount: 2 }] }),
    })
    expect(result.candidates.items.map(page => page.url)).toEqual([
      'https://github.com/NationalSecurityAgency/ghidra/releases',
    ])
    expect(result.topicSourceAttempts?.[0]).toMatchObject({ returnedCount: 2, acceptedCount: 1, selectedCount: 1 })
  })

  it('screens source descriptions and records independent source failures', async () => {
    const { officialUrl: _site, ...subjectWithoutSite } = product
    const topicPlan = { ...plan, focus: { categories: ['performance' as const] },
      questions: [{ ...plan.questions[0]!, searchQueries: ['binary deobfuscation 2026'] }] }
    const result = await discoverCandidatePages({ product: subjectWithoutSite, plan: topicPlan, maxResultsPerQuery: 5 }, {
      now, web: { search: async () => ({ sources: [], truncated: false }) },
      topicFeed: async () => ({ links: [{ url: 'https://arxiv.org/abs/2608.20628', source: 'arxiv',
        sourceId: '2608.20628', title: 'A program analysis method', snippet: 'Binary deobfuscation evaluation' }],
      scans: [{ source: 'arxiv', status: 'success', returnedCount: 1, parsedCount: 1 },
        { source: 'github', status: 'failed', returnedCount: 0, parsedCount: 0, error: 'rate limited' }] }),
    })
    expect(result.candidates.items[0]?.discoveryChannel).toBe('topic-feed:arxiv')
    expect(result.topicSourceAttempts).toMatchObject([
      { questionId: first, query: 'binary deobfuscation', source: 'arxiv', status: 'success',
        returnedCount: 1, parsedCount: 1, acceptedCount: 1, pooledCount: 1, selectedCount: 1 },
      { questionId: first, query: 'binary deobfuscation', source: 'github', status: 'failed',
        returnedCount: 0, parsedCount: 0, error: 'rate limited', acceptedCount: 0, pooledCount: 0, selectedCount: 0 },
    ])
    expect(result.topicSourceLinks?.[0]?.link.snippet).toBe('Binary deobfuscation evaluation')
    expect(result.candidates.failures.some(failure => failure.message.includes('github topic source failed'))).toBe(true)
  })

  it('keeps a focused topic source while excluding a broad decompilation story', async () => {
    const { officialUrl: _site, ...subjectWithoutSite } = product
    const query = '2026 binary decompiler new tool deobfuscation'
    const topicPlan = { ...plan, focus: { categories: ['performance' as const] },
      questions: [{ ...plan.questions[0]!, searchQueries: [query] }] }
    const result = await discoverCandidatePages({ product: subjectWithoutSite, plan: topicPlan, maxResultsPerQuery: 5 }, {
      now, web: { search: async () => ({ sources: [], truncated: false }) },
      topicFeed: async () => ({ links: [
        { url: 'https://example.test/simtower', source: 'hacker-news', sourceId: '1',
          title: 'SimTower, Decompiled and Rewritten', snippet: 'Rebuilt from a binary' },
        { url: 'https://arxiv.org/abs/2608.20628', source: 'arxiv', sourceId: '2608.20628',
          title: 'Binary Deobfuscation', snippet: 'A decompiler-based approach to reverse engineering' },
      ], scans: [
        { source: 'hacker-news', status: 'success', returnedCount: 1, parsedCount: 1 },
        { source: 'arxiv', status: 'success', returnedCount: 1, parsedCount: 1 },
      ] }),
    })
    expect(result.candidates.items.map(page => page.url)).toEqual(['https://arxiv.org/abs/2608.20628'])
    expect(result.topicSourceAttempts?.map(attempt => [attempt.source, attempt.acceptedCount]))
      .toEqual([['hacker-news', 0], ['arxiv', 1]])
    expect(result.topicSourceAttempts?.[0]?.rejections).toEqual([
      { url: 'https://example.test/simtower', reason: 'metadata' },
    ])
  })

  it('reads two planned topic searches per question and reuses only the same time window', async () => {
    const { officialUrl: _site, ...subjectWithoutSite } = product
    const firstQuery = 'binary decompiler deobfuscation 2026'
    const secondQuery = 'LLM decompilation symbol recovery 2026'
    const topicPlan = { ...plan, focus: { categories: ['performance' as const] }, questions: [
      { ...plan.questions[0]!, searchQueries: [firstQuery, secondQuery, 'firmware reverse engineering'] },
      { ...plan.questions[1]!, searchQueries: [firstQuery, firstQuery.replace('2026', '2025')] },
    ] }
    const topicFeed = vi.fn(async (query: string) => ({ links: query.startsWith('binary decompiler')
      ? [{ url: 'https://arxiv.org/abs/deobfuscation', source: 'arxiv' as const,
        sourceId: 'deobfuscation', title: 'Binary decompiler and deobfuscation' }]
      : [{ url: 'https://arxiv.org/abs/symbols', source: 'arxiv' as const,
        sourceId: 'symbols', title: 'LLM decompilation and symbol recovery' }],
    scans: [{ source: 'arxiv' as const, status: 'success' as const, returnedCount: 1, parsedCount: 1 }] }))
    const result = await discoverCandidatePages({ product: subjectWithoutSite, plan: topicPlan,
      maxResultsPerQuery: 5 }, { now, web: { search: async () => ({ sources: [], truncated: false }) }, topicFeed })
    expect(topicFeed.mock.calls.map(([query]) => query)).toEqual([firstQuery, secondQuery, firstQuery.replace('2026', '2025')])
    expect(result.topicSourceAttempts?.map(attempt => [attempt.questionId, attempt.query, attempt.acceptedCount]))
      .toEqual([[first, 'binary decompiler deobfuscation', 1], [first, 'LLM decompilation symbol recovery', 1],
        [second, 'binary decompiler deobfuscation', 1], [second, 'binary decompiler deobfuscation', 1]])
    expect(result.topicSourceLinks).toHaveLength(3)
  })

  it('uses each source query once and retries only a successful empty source', async () => {
    const { officialUrl: _site, ...subjectWithoutSite } = product
    const sourceQueries = { arxiv: ['binary decompilation', 'decompiler method'],
      github: ['decompiler tooling', 'binary tooling'],
      hackerNews: { skipReason: 'No practitioner discussion requested' } }
    const topicPlan: ProductPlan = { ...plan, questions: [{ ...plan.questions[0]!,
      searchQueries: ['中文网页查询'], sourceQueries }] }
    const calls: { query: string; source?: string }[] = []
    const result = await discoverCandidatePages({ product: subjectWithoutSite, plan: topicPlan,
      maxResultsPerQuery: 5 }, { now, web: { search: async () => ({ sources: [], truncated: false }) },
      topicFeed: async (query, _signal, source) => {
        calls.push({ query, ...source === undefined ? {} : { source } })
        return { links: [], scans: [{ source: source!, status: 'success',
          returnedCount: source === 'github' ? 1 : 0, parsedCount: 0,
          ...source === 'github' ? { githubParse: [{ index: 0, fullName: 'example/repo', stars: 0,
            outcome: 'low_stars' as const }] } : {} }] }
      } })
    expect(calls).toEqual([
      { query: 'binary decompilation', source: 'arxiv' },
      { query: 'decompiler method', source: 'arxiv' },
      { query: 'decompiler tooling', source: 'github' },
    ])
    expect(result.topicSourceSkips).toEqual([{ questionId: first, source: 'hacker-news',
      reason: 'No practitioner discussion requested' }])
    expect(result.topicSourceAttempts?.map(attempt => [attempt.source, attempt.plannedQuery, attempt.returnedCount]))
      .toEqual([['arxiv', 'binary decompilation', 0], ['arxiv', 'decompiler method', 0],
        ['github', 'decompiler tooling', 1]])
    expect(result.topicSourceAttempts?.[2]?.githubParse).toEqual([
      { index: 0, fullName: 'example/repo', stars: 0, outcome: 'low_stars' },
    ])
  })

  it('counts an arXiv API failure and its successful fallback without admitting the failed scan', async () => {
    const { officialUrl: _site, ...subjectWithoutSite } = product
    const link = { url: 'https://arxiv.org/abs/2607.18727', source: 'arxiv' as const,
      sourceId: '2607.18727', title: 'RISC-V formal verification',
      snippet: 'RISC-V processor correctness formal verification result', publishedAt: '2026-07-21T00:00:00Z' }
    const topicPlan: ProductPlan = { ...plan, questions: [{ ...plan.questions[0]!,
      searchQueries: ['RISC-V formal verification 2026'], sourceQueries: {
        arxiv: ['RISC-V formal verification 2026'], github: { skipReason: 'Fixed arXiv test' },
        hackerNews: { skipReason: 'Fixed arXiv test' },
      } }] }
    const result = await discoverCandidatePages({ product: subjectWithoutSite, plan: topicPlan,
      maxResultsPerQuery: 5 }, { now, web: { search: async () => ({ sources: [], truncated: false }) },
      topicFeed: async () => ({ links: [link], scans: [
        { source: 'arxiv', status: 'failed', returnedCount: 0, parsedCount: 0,
          error: 'arXiv source returned HTTP 403' },
        { source: 'arxiv', status: 'success', returnedCount: 4, parsedCount: 1 },
      ] }) })
    expect(result.topicSourceAttempts?.map(attempt => [attempt.status, attempt.acceptedCount]))
      .toEqual([['failed', 0], ['success', 1]])
    expect(result.topicSourceLinks).toHaveLength(1)
  })

  it('reviews a detailed low-star GitHub record alone and admits it only when direct', async () => {
    const { officialUrl: _site, ...subjectWithoutSite } = product
    const high = { url: 'https://github.com/example/other', source: 'github' as const,
      sourceId: 'example/other', title: 'Other repository' }
    const low = { url: 'https://raw.githubusercontent.com/example/subject/main/research/results/0031.md',
      source: 'github' as const, sourceId: 'example/subject', title: 'RISC-V formal result',
      snippet: '2026-11-11 RISC-V formal result: 89 of 89 checks at depth 20' }
    const topicPlan: ProductPlan = { ...plan, scope: '2026 RISC-V formal verification',
      focus: { categories: [], custom: ['RISC-V formal verification results'] },
      questions: [{ ...plan.questions[0]!, text: '2026 RISC-V formal verification results?',
        searchQueries: ['riscv formal verification 2026'], sourceQueries: {
          arxiv: { skipReason: 'Fixed GitHub test' }, github: ['riscv formal verification 2026'],
          hackerNews: { skipReason: 'Fixed GitHub test' },
        } }], limits: { maximumCandidatePages: 1 } }
    for (const judgment of ['direct', 'possible'] as const) {
      const calls: string[][] = []
      let reviewLowStarGithub: boolean | undefined
      const result = await discoverCandidatePages({ product: subjectWithoutSite, plan: topicPlan,
        maxResultsPerQuery: 5 }, { now, web: { search: async () => ({ sources: [], truncated: false }) },
        topicFeed: async (_query, _signal, _source, enabled) => {
          reviewLowStarGithub = enabled
          return { links: [high, low], scans: [{ source: 'github', status: 'success',
            returnedCount: 2, parsedCount: 2, githubParse: [
              { index: 0, fullName: high.sourceId, stars: 20, outcome: 'accepted' },
              { index: 1, fullName: low.sourceId, stars: 1, outcome: 'accepted' },
            ] }] }
        }, reviewTopicLinks: async (_question, _query, links) => {
          calls.push(links.map(link => link.url))
          return links.map(link => ({ url: link.url,
            judgment: link.url === low.url ? judgment : 'unrelated' as const, reason: 'Fixed review' }))
        } })
      expect(reviewLowStarGithub).toBe(true)
      expect(calls).toEqual([[high.url], [low.url]])
      expect(result.topicSourceAttempts?.[0]?.acceptedCount).toBe(judgment === 'direct' ? 1 : 0)
      expect(result.candidates.items.filter(page => page.screening.status === 'selected').map(page => page.url))
        .toEqual(judgment === 'direct' ? [low.url] : [])
    }
  })

  it('tries the approved GitHub alternative after a complete review with no admitted repositories', async () => {
    const { officialUrl: _site, ...subject } = product
    const terms = ['binary decompiler', 'decompiler tooling']
    const topicPlan = { ...plan, questions: [{ ...plan.questions[0]!, sourceQueries: {
      github: terms, arxiv: { skipReason: 'Code question' }, hackerNews: { skipReason: 'Code question' },
    } }] }
    const link = { url: 'https://github.com/example/decompiler', title: 'Binary decompiler',
      source: 'github' as const, sourceId: 'example/decompiler' }
    for (const firstReview of ['unrelated', 'direct', 'incomplete', 'failed'] as const) {
      const calls: string[] = []
      const result = await discoverCandidatePages({ product: subject, plan: topicPlan, maxResultsPerQuery: 5 }, {
        now, web: { search: async () => ({ sources: [], truncated: false }) },
        topicFeed: async (query) => {
          calls.push(query)
          return { links: [link], scans: [{ source: 'github', status: 'success', returnedCount: 1, parsedCount: 1 }] }
        },
        reviewTopicLinks: async (_question, query) => {
          if (query === terms[0] && firstReview === 'failed') throw new Error('Review unavailable')
          if (query === terms[0] && firstReview === 'incomplete') return []
          return [{ url: link.url, judgment: query === terms[0] && firstReview === 'unrelated' ? 'unrelated' : 'direct',
            reason: 'Repository review' }]
        },
      })
      expect(calls).toEqual(firstReview === 'unrelated' ? terms : [terms[0]])
      if (firstReview === 'unrelated') expect(result.topicSourceAttempts?.map(attempt => attempt.acceptedCount)).toEqual([0, 1])
    }
  })

  it('keeps uncertain metadata, rejects clear cross-topic matches, and records each judgment', async () => {
    const { officialUrl: _site, ...subjectWithoutSite } = product
    const query = 'binary symbol recovery 2025'
    const topicPlan = { ...plan, focus: { categories: ['performance' as const] }, questions: [
      { ...plan.questions[0]!, searchQueries: [query] },
    ] }
    const links = [
      { url: 'https://arxiv.org/abs/other', source: 'arxiv' as const, sourceId: 'other',
        title: 'Binary symbol recovery in communication' },
      { url: 'https://github.com/example/tool', source: 'github' as const, sourceId: 'example/tool',
        title: 'Binary symbol recovery tool' },
      { url: 'https://arxiv.org/abs/method', source: 'arxiv' as const, sourceId: 'method',
        title: 'ExeBench-FHD' },
    ]
    const result = await discoverCandidatePages({ product: subjectWithoutSite, plan: topicPlan,
      maxResultsPerQuery: 5 }, { now, web: { search: async () => ({ sources: [], truncated: false }) },
      topicFeed: async () => ({ links, scans: [
        { source: 'arxiv', status: 'success', returnedCount: 2, parsedCount: 2 },
        { source: 'github', status: 'success', returnedCount: 1, parsedCount: 1 },
      ] }),
      reviewTopicLinks: async () => [
        { url: links[0]!.url, judgment: 'unrelated', reason: 'The question concerns software, this record concerns communication.' },
        { url: links[1]!.url, judgment: 'possible', reason: 'The metadata is sparse but matches the requested task.' },
        { url: links[2]!.url, judgment: 'direct', reason: 'The benchmark directly evaluates the requested method.' },
      ] })
    expect(result.candidates.items.filter(page => page.screening.status === 'selected').map(page => page.url))
      .toEqual([links[2]!.url, links[1]!.url])
    expect(result.topicRelevanceReviews?.map(review => review.judgment)).toEqual(['unrelated', 'possible', 'direct'])
    expect(result.topicSourceAttempts?.[0]?.rejections).toEqual([
      { url: links[0]!.url, reason: 'unrelated' },
    ])
    expect(result.topicSourceAttempts?.map(attempt => attempt.acceptedCount)).toEqual([1, 1])
  })

  it('continues lexical topic screening if metadata review fails', async () => {
    const { officialUrl: _site, ...subjectWithoutSite } = product
    const topicPlan = { ...plan, focus: { categories: ['performance' as const] }, questions: [
      { ...plan.questions[0]!, searchQueries: ['lithium battery degradation'] },
    ] }
    const result = await discoverCandidatePages({ product: subjectWithoutSite, plan: topicPlan,
      maxResultsPerQuery: 5 }, { now, web: { search: async () => ({ sources: [], truncated: false }) },
      topicFeed: async () => ({ links: [{ url: 'https://arxiv.org/abs/battery', source: 'arxiv',
        sourceId: 'battery', title: 'Lithium battery degradation' },
      { url: 'https://example.com/holiday', source: 'arxiv', sourceId: 'holiday', title: 'Holiday calendar' }], scans: [
        { source: 'arxiv', status: 'success', returnedCount: 2, parsedCount: 2 },
      ] }), reviewTopicLinks: async () => { throw new Error('review unavailable') } })
    expect(result.candidates.items[0]?.screening.status).toBe('selected')
    expect(result.candidates.failures.some(failure => failure.message.includes('review unavailable'))).toBe(true)
    expect(result.topicSourceAttempts?.[0]).toMatchObject({ reviewStatus: 'failed', acceptedCount: 1,
      rejections: [{ url: 'https://example.com/holiday', reason: 'metadata' }] })
  })

  it('uses a direct topic judgment before a possible lead when reading capacity is scarce', async () => {
    const { officialUrl: _site, ...subjectWithoutSite } = product
    const topicPlan = { ...plan, focus: { categories: ['performance' as const] },
      questions: [{ ...plan.questions[0]!, searchQueries: ['protein folding graph learning'] }],
      limits: { maximumCandidatePages: 1 } }
    const possible = { url: 'https://example.test/possible', source: 'hacker-news' as const,
      sourceId: 'possible', title: 'Protein folding graph learning discussion' }
    const direct = { url: 'https://arxiv.org/abs/direct', source: 'arxiv' as const,
      sourceId: 'direct', title: 'Graph learning for protein folding' }
    const result = await discoverCandidatePages({ product: subjectWithoutSite, plan: topicPlan,
      maxResultsPerQuery: 5 }, { now, web: { search: async () => ({ sources: [], truncated: false }) },
      topicFeed: async () => ({ links: [possible, direct], scans: [
        { source: 'hacker-news', status: 'success', returnedCount: 1, parsedCount: 1 },
        { source: 'arxiv', status: 'success', returnedCount: 1, parsedCount: 1 },
      ] }), reviewTopicLinks: async () => [
        { url: possible.url, judgment: 'possible', reason: 'Needs the full page.' },
        { url: direct.url, judgment: 'direct', reason: 'Directly studies the approved topic.' },
      ] })
    expect(result.candidates.items.filter(page => page.screening.status === 'selected').map(page => page.url))
      .toEqual([direct.url])
  })

  it('prefers a directly relevant source from the requested year when slots are scarce', async () => {
    const { officialUrl: _site, ...subjectWithoutSite } = product
    const topicPlan = { ...plan, focus: { categories: ['performance' as const] },
      questions: [{ ...plan.questions[0]!, text: 'What protein folding methods appeared in 2025?',
        searchQueries: ['graph neural network protein folding 2025'] }], limits: { maximumCandidatePages: 1 } }
    const newer = { url: 'https://arxiv.org/abs/2601.05388', source: 'arxiv' as const,
      sourceId: '2601.05388', title: 'Graph neural network for protein folding', publishedAt: '2026-01-08' }
    const requested = { url: 'https://arxiv.org/abs/2512.06752', source: 'arxiv' as const,
      sourceId: '2512.06752', title: 'Graph neural network for protein folding', publishedAt: '2025-12-08' }
    const result = await discoverCandidatePages({ product: subjectWithoutSite, plan: topicPlan,
      maxResultsPerQuery: 5 }, { now, web: { search: async () => ({ sources: [], truncated: false }) },
      topicFeed: async () => ({ links: [newer, requested], scans: [
        { source: 'arxiv', status: 'success', returnedCount: 2, parsedCount: 2 },
      ] }), reviewTopicLinks: async () => [newer, requested].map(link => ({ url: link.url,
        judgment: 'direct' as const, reason: 'Directly relevant to the approved method.' })) })
    expect(result.candidates.items.filter(page => page.screening.status === 'selected').map(page => page.url))
      .toEqual([requested.url])
  })

  it('prefers same-edition team material over roundups and other editions for winning methods', async () => {
    const { officialUrl: _site, ...subject } = product
    const topicPlan = { ...plan, focus: { categories: ['performance' as const] }, limits: { maximumCandidatePages: 2 },
      questions: [{ questionId: first, text: 'How did the winning solution work?', searchQueries: ['TAAC winning solution'] }] }
    const sources = [
      { url: 'https://github.com/winner/TAAC2020', title: 'TAAC2020 winning solution' },
      { url: 'https://press.test/roundup', title: 'TAAC 2026 winning solution roundup' },
      { url: 'https://arxiv.org/abs/2609.16548', title: 'Winning solution for KDD Cup TAAC' },
      { url: 'https://github.com/competitor/taac2026', title: 'TAAC2026 winning solution implementation' },
    ]
    const result = await discoverCandidatePages({ product: { ...subject, name: 'TAAC 2026' }, plan: topicPlan,
      maxResultsPerQuery: 5 }, { now, web: { search: async () => ({ sources, truncated: false }) } })
    expect(result.candidates.items.map(page => page.url).sort()).toEqual(sources.slice(2).map(source => source.url).sort())
  })

  it('reviews shortlisted web pages and refills a reading slot after an unrelated judgment', async () => {
    const { officialUrl: _site, ...subjectWithoutSite } = product
    const query = 'graph neural network protein folding 2025'
    const topicPlan = { ...plan, focus: { categories: ['performance' as const] },
      questions: [{ ...plan.questions[0]!, text: 'How do graph neural networks model protein folding?',
        searchQueries: [query] }], limits: { maximumCandidatePages: 1 } }
    const noise = 'https://example.test/graph-neural-network-protein-folding-marketing'
    const relevant = 'https://example.test/protein-folding-graph-neural-method'
    const reviewed: string[][] = []
    const result = await discoverCandidatePages({ product: subjectWithoutSite, plan: topicPlan,
      maxResultsPerQuery: 5 }, { now,
      web: { search: async () => ({ sources: [
        { url: noise, title: 'Graph neural network protein folding marketing claims' },
        { url: relevant, title: 'Protein folding with graph neural models' },
      ], truncated: false }) },
      reviewTopicLinks: async (_question, _query, links) => {
        reviewed.push(links.map(link => link.url))
        return links.map(link => ({ url: link.url, judgment: link.url === noise ? 'unrelated' as const : 'direct' as const,
          reason: link.url === noise ? 'Only a marketing comparison.' : 'Describes the requested method.' }))
      } })
    expect(reviewed).toEqual([[noise], [relevant]])
    expect(result.candidates.items.filter(page => page.screening.status === 'selected').map(page => page.url))
      .toEqual([relevant])
    expect(result.topicRelevanceReviews?.map(review => review.judgment)).toEqual(['unrelated', 'direct'])
  })

  it('reviews one two-word web near miss without admitting an unrelated page or a possible judgment', async () => {
    const { officialUrl: _site, ...subjectWithoutSite } = product
    const topicPlan: ProductPlan = { ...plan, scope: 'Graph methods for protein folding',
      focus: { categories: [], custom: ['Graph methods for protein folding'] },
      questions: [{ ...plan.questions[0]!, searchQueries: ['graph neural protein folding'] }],
      limits: { maximumCandidatePages: 1 } }
    const nearMiss = { url: 'https://example.test/method', title: 'Graph folding method',
      snippet: 'Experimental results' }
    const unrelated = { url: 'https://example.test/flowers', title: 'Flower care guide' }
    for (const judgment of ['direct', 'possible'] as const) {
      const reviewed: string[] = []
      const result = await discoverCandidatePages({ product: subjectWithoutSite, plan: topicPlan,
        maxResultsPerQuery: 5 }, { now,
        web: { search: async () => ({ sources: [nearMiss, unrelated], truncated: false }) },
        reviewTopicLinks: async (_question, _query, links) => {
          reviewed.push(...links.map(link => link.url))
          return links.map(link => ({ url: link.url, judgment, reason: 'Reviewed against the full scope.' }))
        } })
      expect(reviewed).toEqual([nearMiss.url])
      expect(result.candidates.items.filter(page => page.screening.status === 'selected').map(page => page.url))
        .toEqual(judgment === 'direct' ? [nearMiss.url] : [])
    }
  })

  it('caps optional fallback to two missed questions and five results per request', async () => {
    const { officialUrl: _site, ...subjectWithoutSite } = product
    const queries = ['graph neural protein folding', 'battery degradation lifetime study',
      'chip verification model checking']
    const topicPlan: ProductPlan = { ...plan, scope: 'Independent research topics',
      focus: { categories: [], custom: ['Research topics'] },
      questions: queries.map((query, index) => ({ questionId: brandString<ProductQuestionId>(`question-${index}`),
        text: query, searchQueries: [query] })), limits: { maximumCandidatePages: 3 } }
    const calls: { query: string; maxResults?: number }[] = []
    const result = await discoverCandidatePages({ product: subjectWithoutSite, plan: topicPlan,
      maxResultsPerQuery: 60 }, { now,
      web: { search: async () => ({ sources: [{ url: 'https://example.test/flowers', title: 'Flower care guide' }],
        truncated: false }) },
      fallbackWeb: { search: async (request) => {
        calls.push(request)
        return { sources: [{ url: `https://example.test/research-${calls.length}`,
          title: request.query }], truncated: false }
      } } })
    expect(calls).toEqual(queries.slice(0, 2).map(query => ({ query, maxResults: 5 })))
    expect(result.searches.filter(search => search.reason === 'fallback_search').map(search =>
      [search.status, search.sourceChannels?.[0]?.channel])).toEqual([
      ['success', 'web:exa'], ['success', 'web:exa'],
    ])
    expect(result.candidates.items.filter(page => page.screening.status === 'selected')).toHaveLength(2)
  })

  it('does not spend the optional fallback when free results match the planned topic', async () => {
    const { officialUrl: _site, ...subjectWithoutSite } = product
    const query = 'graph neural protein folding'
    const fallbackWeb = { search: vi.fn(async () => ({ sources: [], truncated: false })) }
    await discoverCandidatePages({ product: subjectWithoutSite, plan: { ...plan,
      focus: { categories: [], custom: ['Protein folding'] },
      questions: [{ ...plan.questions[0]!, searchQueries: [query] }] }, maxResultsPerQuery: 5 }, { now,
      web: { search: async () => ({ sources: [{ url: 'https://example.test/study', title: query }],
        truncated: false }) }, fallbackWeb })
    expect(fallbackWeb.search).not.toHaveBeenCalled()
  })

  it('does not let a matching login page suppress fallback search', async () => {
    const { officialUrl: _site, ...subjectWithoutSite } = product
    const query = 'graph neural protein folding'
    const fallbackWeb = { search: vi.fn(async () => ({ sources: [], truncated: false })) }
    await discoverCandidatePages({ product: subjectWithoutSite, plan: { ...plan,
      focus: { categories: [], custom: ['Protein folding'] },
      questions: [{ ...plan.questions[0]!, searchQueries: [query] }] }, maxResultsPerQuery: 5 }, { now,
      web: { search: async () => ({ sources: [{ url: 'https://example.test/login', title: query }],
        truncated: false }) }, fallbackWeb })
    expect(fallbackWeb.search).toHaveBeenCalledWith({ query, maxResults: 5 }, undefined)
  })

  it('gives a fallback near miss a review slot when earlier free near misses fill another question', async () => {
    const { officialUrl: _site, ...subjectWithoutSite } = product
    const firstQuery = 'graph neural protein folding'
    const secondQuery = 'battery degradation lifetime study'
    const recovered = 'https://example.test/battery-results'
    const reviewed: string[] = []
    const result = await discoverCandidatePages({ product: subjectWithoutSite, plan: { ...plan,
      focus: { categories: [], custom: ['Independent experiments'] },
      questions: [{ ...plan.questions[0]!, searchQueries: [firstQuery] },
        { ...plan.questions[1]!, searchQueries: [secondQuery] }],
      limits: { maximumCandidatePages: 4 } }, maxResultsPerQuery: 5 }, { now,
      web: { search: async ({ query }) => ({ sources: query === firstQuery ? [
        { url: 'https://example.test/graph-study', title: 'Graph folding study' },
        { url: 'https://example.test/neural-results', title: 'Neural protein results' },
      ] : [], truncated: false }) },
      fallbackWeb: { search: async ({ query }) => ({ sources: query === secondQuery ? [
        { url: recovered, title: 'Battery study results' },
      ] : [], truncated: false }) },
      reviewTopicLinks: async (_question, _query, links) => {
        reviewed.push(...links.map(link => link.url))
        return links.map(link => ({ url: link.url,
          judgment: link.url === recovered ? 'direct' as const : 'possible' as const,
          reason: 'Reviewed against the approved scope.' }))
      } })
    expect(reviewed).toContain(recovered)
    expect(reviewed).toHaveLength(2)
    expect(result.candidates.items.some(page => page.url === recovered && page.screening.status === 'selected'))
      .toBe(true)
  })

  it('caps fallback candidates even when an adapter returns more than requested', async () => {
    const { officialUrl: _site, ...subjectWithoutSite } = product
    const query = 'graph neural protein folding'
    const result = await discoverCandidatePages({ product: subjectWithoutSite, plan: { ...plan,
      focus: { categories: [], custom: ['Protein folding'] },
      questions: [{ ...plan.questions[0]!, searchQueries: [query] }],
      limits: { maximumCandidatePages: 10 } }, maxResultsPerQuery: 60 }, { now,
      web: { search: async () => ({ sources: [], truncated: false }) },
      fallbackWeb: { search: async () => ({ sources: Array.from({ length: 8 }, (_, index) => ({
        url: `https://example.test/study-${index}`, title: query })), truncated: false }) } })
    expect(result.searches.find(search => search.reason === 'fallback_search'))
      .toMatchObject({ returnedCount: 8, recordedCount: 5, truncated: true })
    expect(result.candidates.items.filter(page => page.screening.status === 'selected')).toHaveLength(5)
  })

  it('adds a directly relevant product page when free search returns generic host pages', async () => {
    const copilot: Product = { ...product, name: 'GitHub Copilot', developer: 'GitHub',
      officialUrl: 'https://github.com/features/copilot' }
    const query = 'GitHub Copilot pricing plans individual'
    const officialPage = 'https://docs.github.com/en/copilot/get-started/plans'
    const fallbackWeb = { search: vi.fn(async () => ({ sources: [{ url: officialPage,
      title: 'GitHub Copilot plans and pricing', snippet: 'Individual and business plans' }], truncated: false })) }
    const result = await discoverCandidatePages({ product: copilot, plan: { ...plan,
      scope: 'Copilot plans', questions: [{ ...plan.questions[0]!, text: 'What are the Copilot plans?',
        searchQueries: ['GitHub Copilot 个人套餐 价格', query] }], limits: { maximumCandidatePages: 4 } },
    maxResultsPerQuery: 60 }, { now,
      web: { search: async () => ({ sources: [{ url: 'https://github.com/pricing',
        title: 'GitHub pricing plans individual' }],
      truncated: false }) }, fallbackWeb })
    expect(fallbackWeb.search).toHaveBeenCalledWith({ query, maxResults: 5 }, undefined)
    expect(result.candidates.items.some(page => page.url === officialPage && page.screening.status === 'selected'))
      .toBe(true)
  })

  it('does not apply no-site web review to a product with an official site', async () => {
    const reviewTopicLinks = vi.fn(async () => [])
    await discoverCandidatePages({ product, plan, maxResultsPerQuery: 5 }, { now,
      web: { search: async () => ({ sources: [{ url: 'https://example.com/product', title: 'Example product' }],
        truncated: false }) }, reviewTopicLinks })
    expect(reviewTopicLinks).not.toHaveBeenCalled()
  })

  it('keeps Bing results and recovers one original query per missed product question after primary discovery', async () => {
    const chip = { ...product, name: 'Apple M6', developer: 'Apple', officialUrl: 'https://www.apple.com/' }
    const score = 'Apple M6 Geekbench 跑分'
    const heat = 'Apple M6 持续负载 散热 降频'
    const approved = { ...plan, focus: { categories: [], custom: ['Performance'] }, questions: [
      { questionId: first, text: 'Geekbench scores?', searchQueries: [score, 'Apple M6 CPU benchmark'] },
      { questionId: second, text: 'Sustained load?', searchQueries: [heat, 'Apple M6 power sustained'] },
    ] }
    const homepage = { url: 'https://www.apple.com.cn/', title: 'Apple (中国大陆) - 官方网站', engine: 'bing' }
    const benchmark = { url: 'https://browser.geekbench.com/processors/apple-m6', title: 'Apple M6 Benchmarks - Geekbench', engine: 'yahoo' }
    const alternative = vi.spyOn(windowsSearch, 'searchProductAlternatives').mockResolvedValueOnce({
      sources: [benchmark], truncated: false }).mockRejectedValueOnce(new Error('TIMEOUT'))
    try {
      const web = { search: vi.fn(async () => ({ sources: [homepage], truncated: false,
        windowsSearchAlternatives: ['yahoo'] as const })) }
      const discovered = await discoverCandidatePages({ product: chip, plan: approved, maxResultsPerQuery: 60 }, { now, web })
      expect(web.search).toHaveBeenCalledTimes(4)
      expect(alternative.mock.calls.map(([engines, query, limit]) => [engines, query, limit]))
        .toEqual([[['yahoo'], score, 10], [['yahoo'], heat, 10]])
      expect(discovered.searches.filter(row => row.reason === 'product_web_recovery').map(row =>
        [row.status, row.sourceChannels?.[0]?.channel])).toEqual([['success', 'web:yahoo'], ['failed', undefined]])
      expect(discovered.candidates.items.find(page => page.url === benchmark.url)).toMatchObject({
        screening: { status: 'selected' }, discoveryChannel: 'web:yahoo' })
      expect(discovered.searches.filter(row => row.sourceChannels?.[0]?.channel === 'web:bing')).toHaveLength(4)
      alternative.mockClear()
      const covered = { search: vi.fn().mockResolvedValueOnce({ sources: [homepage], truncated: false, windowsSearchAlternatives: ['yahoo'] })
        .mockResolvedValue({ sources: [{ ...benchmark, title: 'Apple M6 CPU Benchmark Geekbench 跑分' }], truncated: false }) }
      await discoverCandidatePages({ product: chip, plan: { ...approved, questions: approved.questions.slice(0, 1) },
        maxResultsPerQuery: 60 }, { now, web: covered })
      expect(alternative).not.toHaveBeenCalled()
      const { officialUrl: _site, ...subject } = chip
      await discoverCandidatePages({ product: subject, plan: approved, maxResultsPerQuery: 60 }, { now, web })
      expect(alternative).not.toHaveBeenCalled()
    } finally { alternative.mockRestore() }
  })

  it('attributes each search result to the engine that returned it', async () => {
    const result = await discoverCandidatePages({ product, plan, maxResultsPerQuery: 5 }, {
      now, web: { search: async () => ({ sources: [
        { url: 'https://review.test/specs', engine: 'yahoo' },
        { url: 'https://example.com/specs' },
      ], truncated: false }) },
    })
    expect(result.candidates.items.map(page => page.discoveryChannel)).toEqual(['web', 'web:yahoo'])
  })

  it('records product posts from the official feed and drops the vendor\'s other news', async () => {
    const result = await discoverCandidatePages({
      product: { ...product, name: 'Example M6', officialUrl: 'https://example.com/product' },
      plan, maxResultsPerQuery: 5,
    }, {
      now,
      web: { search: async () => ({ sources: [], truncated: false }) },
      officialFeed: async () => ({ notes: ['feed inspected'], probes: [{ url: 'https://example.com/feed',
        status: 'success', returnedCount: 2, acceptedCount: 1 }], links: [
        { url: 'https://example.com/newsroom/2026/11/example-introduces-m6/', title: 'Example introduces M6' },
        { url: 'https://example.com/newsroom/2026/11/formula-1-this-weekend/', title: 'Formula 1 streams this weekend' },
      ] }),
    })
    expect(result.candidates.items.map(page => [page.url, page.discoveryChannel])).toEqual([
      ['https://example.com/newsroom/2026/11/example-introduces-m6/', 'official-feed'],
      ['https://example.com/product', 'web'],
    ])
    expect(result.feedAttempts).toEqual([{ source: 'official-feed', status: 'success',
      requestUrl: 'https://example.com/product', probes: [{ url: 'https://example.com/feed',
        status: 'success', returnedCount: 2, acceptedCount: 1 }], notes: ['feed inspected'],
      returnedCount: 2, acceptedCount: 1, pooledCount: 1, selectedCount: 1, attributedCount: 1 }])
  })

  it('selects a product child page from the official page when feeds and web results have no usable lead', async () => {
    const copilot: Product = { ...product, name: 'GitHub Copilot', developer: 'GitHub',
      officialUrl: 'https://github.com/features/copilot' }
    const result = await discoverCandidatePages({ product: copilot, plan: { ...plan,
      questions: [{ ...plan.questions[0]!, text: 'GitHub Copilot individual plan pricing',
        searchQueries: ['GitHub Copilot individual plan pricing'] }],
      limits: { maximumCandidatePages: 2 } }, maxResultsPerQuery: 5 }, { now,
      web: { search: async () => ({ sources: [], truncated: false }) },
      officialFeed: (url, accept) => discoverOfficialLinks(url, { maximumLinks: 10, maximumProbes: 6,
        accept, fetch: async requestUrl => ({ url: requestUrl,
          statusCode: requestUrl === url ? 200 : 404,
          body: { kind: 'html', content: requestUrl === url
            ? '<a href="/features/copilot/plans">See plans & pricing</a><a href="/features/actions">GitHub Actions</a>'
            : '' }, truncated: false }) }),
    })
    expect(result.candidates.items.some(page => page.url === 'https://github.com/features/copilot/plans'
      && page.screening.status === 'selected' && page.discoveryChannel === 'official-feed')).toBe(true)
    expect(result.feedAttempts?.[0]).toMatchObject({ source: 'official-feed', pooledCount: 1, selectedCount: 1 })
  })

  it('keeps searching when the official feed fails and reports the failure', async () => {
    const result = await discoverCandidatePages({ product, plan, maxResultsPerQuery: 5 }, {
      now,
      web: { search: async () => ({ sources: [{ url: 'https://review.test/specs' }], truncated: false }) },
      officialFeed: async () => { throw new Error('feed blocked') },
    })
    expect(result.candidates.items.map(page => page.url)).toContain('https://review.test/specs')
    expect(result.candidates.failures.some(failure => failure.message.includes('feed blocked'))).toBe(true)
    expect(result.feedAttempts?.[0]).toMatchObject({ source: 'official-feed', status: 'failed',
      selectedCount: 0, pooledCount: 0 })
  })

  it('skips the official source entirely when the subject has no site', async () => {
    let probed = false
    const { officialUrl: _site, ...subjectWithoutSite } = product
    const result = await discoverCandidatePages({
      product: subjectWithoutSite, plan, maxResultsPerQuery: 5,
    }, {
      now,
      web: { search: async () => ({ sources: [{ url: 'https://review.test/example', title: 'Example review' }],
        truncated: false }) },
      officialFeed: async () => { probed = true; return { notes: [], links: [] } },
    })
    expect(probed).toBe(false)
    expect(result.candidates.items.map(page => page.url)).toEqual(['https://review.test/example'])
  })

  it('searches with the words the plan chose for that question', async () => {
    const queries: string[] = []
    await discoverCandidatePages({
      product, maxResultsPerQuery: 5,
      plan: { ...plan, questions: [{ ...plan.questions[0]!, searchTerms: ['逆向工程', 'ghidra', 'ai 反编译'] }] },
    }, {
      now,
      web: { search: async (request) => { queries.push(request.query); return { sources: [], truncated: false } } },
    })
    expect(queries[0]).toBe('逆向工程 ghidra ai 反编译')
  })

  it('records product posts from the news feed and drops unrelated stories', async () => {
    const result = await discoverCandidatePages({
      product: { ...product, name: 'Example M6', officialUrl: 'https://example.com/product' },
      plan: { ...plan, focus: { categories: ['performance'] } }, maxResultsPerQuery: 5,
    }, {
      now,
      web: { search: async () => ({ sources: [], truncated: false }) },
      newsFeed: async (_query, accept, _signal, observe) => {
        observe?.({ links: [], attempted: ['https://www.bing.com/news/search?q=Example+M6'],
          returnedCount: 2, acceptedCount: 1 })
        return [
          { url: 'https://review.test/example-m6-review', title: 'Example M6 review' },
          { url: 'https://news.test/currency', title: 'MYR to USD' },
        ].filter(accept)
      },
    })
    expect(result.candidates.items.map(page => [page.url, page.discoveryChannel])).toEqual([
      ['https://review.test/example-m6-review', 'news-feed'],
      ['https://example.com/product', 'web'],
    ])
    expect(result.feedAttempts?.[0]).toMatchObject({ source: 'news-feed', status: 'success',
      returnedCount: 2, acceptedCount: 1, pooledCount: 1, selectedCount: 1, attributedCount: 1 })
    expect(result.newsSearches?.[0]).toMatchObject({ query: 'Example M6', questionIds: [], returnedCount: 2, acceptedCount: 1 })
  })

  it('keeps searching when the news feed fails and reports the failure', async () => {
    const result = await discoverCandidatePages({ product, plan, maxResultsPerQuery: 5 }, {
      now,
      web: { search: async () => ({ sources: [{ url: 'https://review.test/specs' }], truncated: false }) },
      newsFeed: async () => { throw new Error('news feed blocked') },
    })
    expect(result.candidates.items.map(page => page.url)).toContain('https://review.test/specs')
    expect(result.candidates.failures.some(failure => failure.message.includes('news feed blocked'))).toBe(true)
  })

  it('runs a product-wide news search and one headline query per question, screening the numbered model before pooling', async () => {
    const name = 'Nano Banana 3'
    const questions = [
      { questionId: first, text: 'SVG 导出效果如何？', newsSearchPhrase: 'SVG export',
        searchQueries: [name + ' SVG 可编辑输出 文字 效果', name + ' 多轮编辑 一致性 失败案例'] },
      { questionId: second, text: '插件如何接入？', newsSearchPhrase: 'Figma integration',
        searchQueries: [name + ' Adobe Figma Comfy 集成 实测'] },
    ]
    const model = { ...product, name, developer: 'Google' }
    const article = 'https://review.test/nano-banana-3-svg-export'
    const review = { url: 'https://editor.test/review', title: 'Nano Banana 3 vs Nano Banana 2' }
    const old = { url: 'https://news.test/legacy', title: 'Google launches Nano Banana Pro powered by Gemini 3' }
    const sparse = { url: 'https://editor.test/export', title: 'SVG export guide' }
    const scoped = [
      { url: 'https://www.bing.com/news/apiclick.aspx?url=' + encodeURIComponent(article), title: 'SVG export review' },
      { url: 'https://news.test/successor', title: 'Nano Banana 30 gets SVG export' },
      { url: 'https://news.test/minor', title: 'SVG export in Nano Banana 3.1' }, old, review, sparse,
    ]
    const web = vi.fn(async () => ({ sources: [{ url: article + '?utm_source=web#svg' }, old,
      { ...sparse, snippet: 'How to export editable layers in Nano Banana 3.' }], truncated: false }))
    const newsFeed = vi.fn<NonNullable<Parameters<typeof discoverCandidatePages>[1]['newsFeed']>>(async (query, accept) => {
      if (query.endsWith('Figma integration')) throw new Error('RSS unavailable')
      const items = query === name ? [review] : scoped
      return { links: items.filter(accept), returnedCount: items.length }
    })
    const result = await discoverCandidatePages({ product: model,
      plan: { ...plan, questions, focus: { categories: ['ecosystem'] }, limits: { maximumCandidatePages: 6 } },
      maxResultsPerQuery: 4 }, { now, newsFeed, web: { search: web } })
    expect(newsFeed.mock.calls.map(([query]) => query)).toEqual([name, name + ' SVG export', name + ' Figma integration'])
    expect(web.mock.calls).toHaveLength(3)
    expect(result.searches.map(attempt => attempt.query)).toEqual(questions.flatMap(q => q.searchQueries))
    expect(result.newsSearches).toEqual([
      { query: name, questionIds: [], status: 'success', returnedCount: 1, acceptedCount: 1 },
      { query: name + ' SVG export', questionIds: [first], status: 'success', returnedCount: 6, acceptedCount: 2 },
      { query: name + ' Figma integration', questionIds: [second], status: 'failed',
        failureId: result.candidates.failures[0]?.failureId },
    ])
    expect(result.feedAttempts?.map(attempt => [new URL(attempt.requestUrl).searchParams.get('q'),
      attempt.status, attempt.returnedCount, attempt.pooledCount])).toEqual([
      [name, 'success', 1, 1], [name + ' SVG export', 'success', 6, 2], [name + ' Figma integration', 'failed', undefined, 0],
    ])
    expect(result.candidates.items.filter(page => page.screening.status === 'selected').map(page => page.url).sort())
      .toEqual([review.url, article, sparse.url].sort())
    expect(result.candidates.items.find(page => page.url === old.url)?.screening.status).toBe('excluded')
    expect(result.candidates.items.find(page => page.url === review.url)?.questionIds).not.toContain(second)
  })

  it('reads one observed MSN article address across news sections and keeps a different locale separate', async () => {
    const base = 'https://www.msn.com/en-us/'
    const story = 'nano-banana-3-layer-splitting/ar-AA2jamBR'
    const firstUrl = base + 'news/other/' + story
    const secondUrl = base + 'technology/tech-companies/' + story
    const otherLocale = secondUrl.replace('/en-us/', '/en-in/')
    const result = await discoverCandidatePages({ product: { ...product, name: 'Nano Banana 3' },
      plan: { ...plan, focus: { categories: ['performance'] } }, maxResultsPerQuery: 4 }, {
      now, newsFeed: async () => [{ url: 'https://www.bing.com/news/apiclick.aspx?url=' + encodeURIComponent(firstUrl) }],
      web: { search: async () => ({ sources: [{ url: secondUrl }, { url: otherLocale }], truncated: false }) },
    })
    expect(candidateKey(firstUrl)).toBe(candidateKey(secondUrl))
    expect(candidateKey(firstUrl + '?edition=2')).not.toBe(candidateKey(firstUrl))
    expect(result.candidates.items.map(page => page.url).sort()).toEqual([firstUrl, otherLocale].sort())
    expect(result.newsSearches?.[0]?.acceptedCount).toBe(1)
  })

  it.each(['MacBook Pro (M6)', 'MacBook Pro（M6）', 'MacBook Pro M6'])(
    'uses the same generation for per-question news and article screening with %s', async (name) => {
      const question = { questionId: first, text: 'Power consumption under load?', newsSearchPhrase: 'power consumption' }
      const legacy = { questionId: second, text: 'Power consumption?', searchQueries: ['MacBook Pro power consumption'] }
      const older = { title: 'MacBook Pro M5 power consumption under load', url: 'https://lab.test/m5' }
      const comparison = { title: 'M5 vs M6 power consumption under load', url: 'https://lab.test/comparison' }
      const newsFeed = vi.fn(async () => [older, comparison])
      const found = await discoverCandidatePages({ product: { ...product, name },
        plan: { ...plan, questions: [question, legacy], focus: { categories: ['performance'] } }, maxResultsPerQuery: 3 },
      { now, newsFeed, web: { search: async () => ({ sources: [older], truncated: false }) } })
      expect(found.newsSearches?.map(row => row.query)).toEqual([name, 'MacBook Pro M6 power consumption'])
      expect(found.newsSearches?.[1]?.questionIds).toEqual([first, second])
      expect(found.candidates.items.filter(page => page.screening.status === 'selected').map(page => page.url)).toEqual([comparison.url])
    })

  it('keeps the approved official URL when a news headline for the same page omits the model', async () => {
    const officialUrl = 'https://www.apple.com/macbook-pro/specs/'
    const found = await discoverCandidatePages({ product: { ...product, name: 'Apple M6', officialUrl },
      plan: { ...plan, focus: { categories: ['performance'] } }, maxResultsPerQuery: 2 }, {
      now, newsFeed: async () => [{ title: 'MacBook Pro - Technical Specifications', url: officialUrl + '?utm_source=rss' }],
      web: { search: async () => ({ sources: [], truncated: false }) },
    })
    expect(found.newsSearches?.every(query => query.acceptedCount === 0)).toBe(true)
    expect(found.candidates.items).toMatchObject([{ url: officialUrl, screening: { status: 'selected' }, discoveryChannel: 'web' }])
  })

  it('keeps ordinary web results and leaves time to read them after repeated news timeouts', async () => {
    let time = Date.parse(now())
    const webFinished = Promise.withResolvers<undefined>()
    const newsStarted = Promise.withResolvers<undefined>()
    const url = 'https://independent.test/example-m6'
    const newsFeed = vi.fn(async () => {
      newsStarted.resolve(undefined)
      await webFinished.promise
      time += 25_000
      throw new Error('RSS timeout')
    })
    const web = vi.fn(async () => {
      await newsStarted.promise
      if (web.mock.calls.length === 2) webFinished.resolve(undefined)
      return { sources: [{ url, title: 'Example M6 power and price' }], truncated: false }
    })
    const result = await discoverCandidatePages({ product, plan: { ...plan, focus: { categories: ['performance'] },
      limits: { maximumElapsedMinutes: 1 } }, maxResultsPerQuery: 2 },
    { now: () => new Date(time).toISOString(), newsFeed, web: { search: web } })
    expect(result.searches.map(row => row.status)).toEqual(['success', 'success'])
    expect(result.newsSearches?.map(row => row.status)).toEqual(['failed', 'failed', 'skipped'])
    expect(result.newsSearches?.at(-1)?.reason).toBe('elapsed_limit')
    expect(time - Date.parse(now())).toBe(50_000)
    expect(result.candidates.items).toMatchObject([{ url, screening: { status: 'selected' } }])
  })

  it('records unstarted news requests after the deadline', async () => {
    let time = Date.parse(now())
    const result = await discoverCandidatePages({ product, plan: { ...plan, focus: { categories: ['performance'] },
      limits: { maximumElapsedMinutes: 1 } }, maxResultsPerQuery: 2 }, {
      now: () => new Date(time).toISOString(), newsFeed: async () => { time += 60_000; return [] },
      web: { search: async () => ({ sources: [], truncated: false }) },
    })
    expect(result.newsSearches?.slice(1)).toMatchObject([
      { questionIds: [first], status: 'skipped', reason: 'elapsed_limit' },
      { questionIds: [second], status: 'skipped', reason: 'elapsed_limit' },
    ])
  })

  it('ignores planned links that only lead into site navigation', async () => {
    const result = await discoverCandidatePages({
      product, plan, maxResultsPerQuery: 5,
      initialSources: [{ url: 'https://support.google.com/chrome' }, { url: 'https://example.com/' },
        { url: 'https://example.com/sg/' }, { url: 'https://example.com/m6-specs' }],
    }, { now, web: { search: async () => ({ sources: [], truncated: false }) } })
    expect(result.candidates.items.filter(page => page.screening.status === 'selected').map(page => page.url))
      .toEqual(['https://example.com/m6-specs'])
  })

  it('merges planning links and the concrete official page with new results within the shared cap', async () => {
    const result = await discoverCandidatePages({
      product: { ...product, officialUrl: 'https://example.com/release' },
      plan: { ...plan, focus: { categories: ['performance'] }, limits: { maximumCandidatePages: 3 } },
      maxResultsPerQuery: 5,
      initialSources: [{ url: 'https://example.com/release?utm_source=planning#part' },
        { url: 'https://review.test/article', title: 'Preliminary result' }, { url: 'javascript:alert(1)' }],
    }, { now, web: { search: async () => ({ sources: [
      { url: 'https://review.test/article#section' }, { url: 'https://example.com/specs' },
      { url: 'https://example.com/extra' },
    ], truncated: false }) } })
    expect(result.candidates.items.map(page => page.url).sort()).toEqual([
      'https://example.com/extra', 'https://example.com/release', 'https://example.com/specs',
    ])
    expect(result.candidates.items.every(page => page.screening.status === 'selected')).toBe(true)
    expect(result.candidates.items.find(page => page.url.endsWith('/release'))?.questionIds).toEqual([])
    expect(result.searches).toHaveLength(2)
    expect(result.searches.every(search => search.truncated)).toBe(true)
  })

  it('rejects a plan whose current version is not approved', async () => {
    let called = false
    await expect(discoverCandidatePages({ product, plan: { ...plan, version: 2 }, maxResultsPerQuery: 5 },
      { now, web: { search: async () => { called = true; return { sources: [], truncated: false } } } }))
      .rejects.toThrow(/approval/u)
    expect(called).toBe(false)
  })

  it('pools feeds, historical leads and separate search intents before giving each topic a reading slot', async () => {
    const review = 'https://lab.test/reviews/123'
    const price = 'https://shop.test/uk/m6'
    const approved = { ...plan, focus: { categories: ['performance', 'commercial'] as const },
      limits: { maximumCandidatePages: 2 }, questions: [
        { questionId: first, text: 'Independent benchmark and sustained load?', searchQueries: ['Apple M6 Geekbench', 'Apple M6 sustained load'] },
        { questionId: second, text: 'What is the UK price?', searchQueries: ['apple m6 geekbench', 'Apple M6 UK price'] },
      ] }
    const queries: string[] = []
    const newsQueries: string[] = []
    const found = await discoverCandidatePages({ product: { ...product, name: 'Apple M6', officialUrl: 'https://apple.com/' },
      plan: approved, maxResultsPerQuery: 60,
      initialSources: [{ url: 'https://asw.apple.com/home', title: 'Sign In - Apple' },
        { url: 'https://canvas.test/posts/42', title: 'Canvas course forum' },
        { url: 'https://database.test/download', title: 'Download the medical device database' }],
    }, { now, officialFeed: async () => ({ notes: [], links: [{ url: 'https://apple.com/m6', title: 'M6 announcement' }] }),
      newsFeed: async (query) => {
        newsQueries.push(query)
        return [{ url: 'https://www.bing.com/news/apiclick.aspx?url=' + encodeURIComponent(review),
          title: 'Apple M6 independent Geekbench benchmark' }]
      },
      web: { search: async ({ query }) => {
        queries.push(query)
        if (query.includes('sustained')) throw new Error('Search unavailable')
        return { sources: query.includes('Geekbench') ? [
          { url: 'https://lab.test/general', title: 'Independent Geekbench benchmark and sustained load primer' },
          { url: review + '?utm_source=search#scores' }]
          : [{ url: price, title: 'M6 UK price' }], truncated: false }
      } } })
    expect(queries).toEqual(['Apple M6 Geekbench', 'Apple M6 sustained load', 'Apple M6 UK price'])
    expect(newsQueries).toEqual(['Apple M6', 'Apple M6 Geekbench'])
    expect(found.newsSearches?.[1]?.questionIds).toEqual([first, second])
    expect(found.candidates.items.map(page => [page.url, page.questionIds])).toEqual([[review, [first, second]], [price, [second]]])
    expect(found.searches.map(attempt => attempt.status)).toEqual(['success', 'failed', 'success'])
    expect(searchAppliesToProductQuestion(found.searches[0]!, approved.questions[1]!)).toBe(true)
    expect(found.candidates.items[0]?.title).toContain('independent Geekbench')
  })

  it('uses a feed for its matching topic and keeps distinct regional pages separate', async () => {
    const result = await discoverCandidatePages({ product: { ...product, name: 'Example M6' },
      plan: { ...plan, focus: { categories: ['commercial'] } }, maxResultsPerQuery: 5 }, { now,
      newsFeed: async () => [{ url: 'https://review.test/spec', title: 'M6 price in the US' }],
      web: { search: async ({ query }) => ({ sources: query.includes('price')
        ? [{ url: 'https://example.com/config?region=uk', title: 'M6 price UK' },
          { url: 'https://example.com/config?region=de', title: 'M6 price DE' }] : [], truncated: false }) } })
    expect(result.candidates.items).toHaveLength(3)
    expect(result.candidates.items.every(page => page.questionIds.length === 1 && page.questionIds[0] === second)).toBe(true)
  })

  it.each([
    { hasThermal: true, limit: 2, expected: ['first', 'thermal'] },
    { hasThermal: true, limit: 3, expected: ['first', 'thermal', 'second'] },
    { hasThermal: false, limit: 2, expected: ['first', 'second'] },
  ])('allocates material missing from the reading list with limit $limit and thermal coverage $hasThermal', async ({
    hasThermal, limit, expected,
  }) => {
    const subject = { ...product, name: 'M6' }
    const findScores = 'Mac mini M6 Geekbench CPU score'
    const findThermal = 'Mac mini M6 sustained load temperature review'
    const scores = ['first', 'second', 'third'].map(name => ({
      url: 'https://lab.test/' + name, title: 'Mac mini M6 Geekbench CPU score review',
    }))
    const result = await discoverCandidatePages({ product: subject, maxResultsPerQuery: 10, plan: {
      ...plan, focus: { categories: ['performance'] }, limits: { maximumCandidatePages: limit },
      questions: [{ questionId: first, text: 'Will those gains hold up over a long session?',
        searchQueries: [findScores, findThermal] }],
    } }, { now,
      newsFeed: async () => hasThermal ? [{ url: 'https://media.test/thermal', title: 'M6 temperature readings' }] : [],
      web: { search: async ({ query }) => ({ truncated: false, sources: query === findScores ? scores : [
        scores[0]!, { url: 'https://general.test/guide', title: 'Sustained load temperature review methods' },
      ] }) },
    })
    expect(result.candidates.items.map(p => new URL(p.url).pathname.slice(1))).toEqual(expected)
    expect(result.candidates.items.every(p => p.screening.status === 'selected')).toBe(true)
    if (hasThermal) expect(result.candidates.items[1]?.screening.reason).toContain(findThermal)
    else expect(result.candidates.items[1]?.screening.reason).not.toContain('unrepresented material')
  })

  it('recognizes a material by a combination of terms shared with other searches', async () => {
    const cpu = 'M6 Geekbench CPU', gpu = 'M6 Geekbench GPU', heat = 'M6 GPU temperature'
    const result = await discoverCandidatePages({ product: { ...product, name: 'M6' }, maxResultsPerQuery: 10,
      plan: { ...plan, focus: { categories: ['performance'] }, limits: { maximumCandidatePages: 3 },
        questions: [{ questionId: first, text: 'How does performance vary with workload?',
          searchQueries: [cpu, gpu, gpu.toLowerCase(), heat] }] } }, { now, web: { search: async ({ query }) => ({
      truncated: false, sources: (query === cpu ? ['cpu1', 'cpu2'] : query === gpu ? ['gpu'] : ['heat']).map(id => ({
        url: 'https://lab.test/' + id, title: id.startsWith('cpu') ? cpu : id === 'gpu' ? gpu : heat,
      })),
    }) } })
    expect(result.candidates.items.map(p => new URL(p.url).pathname)).toEqual(['/cpu1', '/gpu', '/heat'])
    expect(result.searches).toHaveLength(3)
  })

  it('merges repeated pages across questions without inventing a missing title', async () => {
    const result = await discoverCandidatePages({ product, plan, maxResultsPerQuery: 5 }, {
      now, web: { search: async () => ({ sources: [{ url: 'https://example.com/features?utm_source=x', engine: 'bing' },
        { url: 'https://example.com/features', engine: 'bing' }], truncated: false,
      content: '搜索来源状态：duckduckgo failed；bing: 2 条，站点 www.bing.com→cn.bing.com，HTTP 200，标题词面命中 0/2' }) },
    })
    expect(result.candidates.status).toBe('success')
    expect(result.candidates.items).toHaveLength(1)
    expect(result.candidates.items[0]).toMatchObject({ questionIds: [first, second],
      screening: { status: 'selected' } })
    expect(result.candidates.items[0]).not.toHaveProperty('title')
    expect(result.searches.map(item => item.recordedCount)).toEqual([1, 0])
    expect(result.searches.map(item => item.newDistinctCount)).toEqual([1, 0])
    expect(result.searches.map(item => item.sourceChannels)).toEqual([
      [{ channel: 'web:bing', returnedCount: 2, newDistinctCount: 1 }],
      [{ channel: 'web:bing', returnedCount: 2, newDistinctCount: 0 }],
    ])
    expect(result.searches[1]?.providerStatus).toContain('duckduckgo failed')
    expect(result.searches[1]?.providerStatus).toContain('站点 www.bing.com→cn.bing.com，HTTP 200，标题词面命中 0/2')
  })

  it('keeps successful candidates when another query fails', async () => {
    let calls = 0
    const result = await discoverCandidatePages({ product, plan, maxResultsPerQuery: 5 }, {
      now, web: { search: async () => {
        if (++calls === 2) throw new Error('Search unavailable')
        return { sources: [{ url: 'https://example.com/features', title: 'Example features' }], truncated: false }
      } },
    })
    expect(result.candidates.status).toBe('partial_success')
    expect(result.candidates.items).toHaveLength(1)
    expect(result.candidates.failures).toMatchObject([{ stage: 'discovery', message: 'Search unavailable' }])
    expect(result.searches.map(item => item.status)).toEqual(['success', 'failed'])
  })

  it('excludes unapproved hosts before reading even when their titles name the product', async () => {
    const result = await discoverCandidatePages({ product, plan, maxResultsPerQuery: 5 }, {
      now, web: { search: async () => ({ sources: [
        { url: 'https://review.test/example', title: 'Example review' },
        { url: 'https://unknown.test/article', title: 'Unrelated article' }], truncated: false }) },
    })
    expect(result.candidates.items[0]).toMatchObject({ sourceType: 'other',
      screening: { status: 'excluded' } })
    expect(result.candidates.items[0]?.screening.reason).toContain('not an approved')
    expect(result.candidates.items[1]).toMatchObject({ sourceType: 'other',
      screening: { status: 'excluded' } })
    const approved = await discoverCandidatePages({ product,
      plan: { ...plan, sourcePublishers: [{ name: 'Review Test', domain: 'review.test' }] },
      maxResultsPerQuery: 5 }, { now, web: { search: async () => ({ sources: [
      { url: 'https://review.test/example', title: 'Example review' }], truncated: false }) } })
    expect(approved.candidates.items[0]).toMatchObject({ publisher: 'Review Test',
      screening: { status: 'selected' } })
  })

  it('records empty searches and merges duplicates even when the candidate limit is full', async () => {
    const empty = await discoverCandidatePages({ product, plan, maxResultsPerQuery: 5 },
      { now, web: { search: async () => ({ sources: [], truncated: false }) } })
    expect(empty.candidates.status).toBe('success')
    expect(empty.searches.map(item => item.returnedCount)).toEqual([0, 0])
    const bounded = await discoverCandidatePages({ product,
      plan: { ...plan, limits: { maximumCandidatePages: 1 } }, maxResultsPerQuery: 5 },
    { now, web: { search: async () => ({ sources: [{ url: 'https://example.com/features' }], truncated: false }) } })
    expect(bounded.candidates.items[0]?.questionIds).toEqual([first, second])
    expect(bounded.searches).toMatchObject([
      { status: 'success', recordedCount: 1, truncated: false },
      { status: 'success', recordedCount: 0, truncated: false },
    ])
  })

  it('allocates candidate slots by question before lower-ranked results', async () => {
    const features = 'https://example.com/features'
    const price = 'https://example.com/price'
    const result = await discoverCandidatePages({ product,
      plan: { ...plan, limits: { maximumCandidatePages: 2 } }, maxResultsPerQuery: 5 }, {
      now, web: { search: async ({ query, maxResults }) => {
        expect(maxResults).toBe(5)
        return { sources: (query.includes('features') ? [features, `${features}/more`] : [price, `${features}#details`])
          .map(url => ({ url })), truncated: false }
      } },
    })
    expect(result.candidates.items).toMatchObject([
      { url: features, questionIds: [first, second] },
      { url: price, questionIds: [second] },
    ])
    expect(result.searches).toMatchObject([
      { questionId: first, status: 'success', returnedCount: 2, recordedCount: 1, truncated: true },
      { questionId: second, status: 'success', returnedCount: 2, recordedCount: 1, truncated: false },
    ])
  })

  it('screens before allocating the approved candidate slots', async () => {
    const result = await discoverCandidatePages({ product,
      plan: { ...plan, limits: { maximumCandidatePages: 2 } }, maxResultsPerQuery: 5 }, {
      now, web: { search: async ({ query }) => ({ sources: (query.includes('features')
        ? ['https://unrelated.test/article', 'https://example.com/features']
        : ['ftp://example.com/file', 'https://example.com/price']).map(url => ({ url })), truncated: false }) },
    })
    expect(result.candidates.items.map(item => [item.url, item.screening.status])).toEqual([
      ['https://example.com/features', 'selected'], ['https://example.com/price', 'selected'],
    ])
    expect(result.searches).toMatchObject([{ recordedCount: 1, truncated: true }, { recordedCount: 1, truncated: true }])
  })

  it('admits approved publishers without product-name matches within the candidate limit', async () => {
    const scoped: ProductPlan = { ...plan, limits: { maximumCandidatePages: 2 },
      sourcePublishers: [{ name: 'Review', domain: 'review.test' }] }
    const result = await discoverCandidatePages({ product, plan: scoped, maxResultsPerQuery: 5 }, {
      now, web: { search: async () => ({ sources: [1, 2, 3].map(id =>
        ({ url: `https://review.test/article-${id}`, title: 'Unmatched title' })), truncated: false }) },
    })
    expect(result.candidates.items).toHaveLength(2)
    expect(result.candidates.items.every(page => page.screening.status === 'selected')).toBe(true)
    expect(result.searches.every(search => search.truncated)).toBe(true)
  })

  it('tries the official host after a failed acquisition and rotates equally uncovered approved hosts', async () => {
    const scoped: ProductPlan = { ...plan, limits: { maximumCandidatePages: 3, maximumGapSearches: 2 },
      sourcePublishers: [{ name: 'Review Test', domain: 'review.test' }] }
    const queries: string[] = []
    const web = { search: async ({ query }: { query: string }) => {
      queries.push(query)
      return { sources: query.includes('site:') ? [] : [{ url: 'https://example.com/oversized' }], truncated: false }
    } }
    const initial = await discoverCandidatePages({ product, plan: scoped, maxResultsPerQuery: 3 }, { web, now })
    const unavailablePages = new Set(initial.candidates.items.map(page => page.candidatePageId))
    const updated = await discoverCandidatePages({ product, plan: scoped, maxResultsPerQuery: 3,
      existing: initial, gapQuestionIds: [first, second], unavailablePages }, { web, now })
    expect(queries.slice(2).map(query => query.split('site:')[1])).toEqual(['example.com', 'review.test'])
    expect(updated.searches.slice(2).map(item => item.reason)).toEqual(['evidence_gap', 'evidence_gap'])
  })

  it('bounds gap searches to approved questions and keeps duplicate pages at their original scope', async () => {
    const scoped = { ...plan,
      limits: { maximumCandidatePages: 3, maximumGapSearches: 1 },
      sourceCriteria: { productVersion: 'v2', region: 'EU' },
      sourcePublishers: [{ name: 'Review Test', domain: 'review.test' }] }
    const queries: string[] = []
    const web = { search: async (request: { readonly query: string }) => {
      queries.push(request.query)
      return { sources: queries.length === 2 ? []
        : [{ url: 'https://example.com/features', title: 'Example features' }], truncated: false }
    } }
    const initial = await discoverCandidatePages({ product, plan: scoped, maxResultsPerQuery: 5 }, { now, web })
    const extended = await discoverCandidatePages({ product, plan: scoped, maxResultsPerQuery: 5,
      existing: initial, gapQuestionIds: [second] }, { now, web })
    expect(queries).toHaveLength(3)
    expect(queries[2]).toBe('Example price v2 EU site:review.test')
    expect(extended.searches[2]).toMatchObject({ questionId: second,
      reason: 'evidence_gap', status: 'success', recordedCount: 0 })
    expect(extended.candidates.items).toHaveLength(1)
    expect(extended.candidates.items[0]?.questionIds).toEqual([first])
    await expect(discoverCandidatePages({ product, plan: scoped, maxResultsPerQuery: 5,
      existing: extended, gapQuestionIds: [first] }, { now, web }))
      .rejects.toThrow(/search allowance/u)
  })
})

describe('focus-directed discovery', () => {
  const focusPlan: ProductPlan = { ...plan, focus: { categories: ['performance', 'commercial'] } }

  it('excludes an external page whose metadata names neither the product nor the question', async () => {
    const result = await discoverCandidatePages({ product, plan: focusPlan, maxResultsPerQuery: 5 }, {
      now, web: { search: async () => ({ sources: [
        { url: 'https://review.test/example', title: 'Example review' },
        { url: 'https://unknown.test/article', title: 'Unrelated article' }], truncated: false }) },
    })
    expect(result.candidates.items).toMatchObject([
      { url: 'https://review.test/example', sourceType: 'other', screening: { status: 'selected' } },
      { url: 'https://unknown.test/article', screening: { status: 'excluded' } },
    ])
    expect(result.candidates.items[0]?.screening.reason).toContain('names the product')
    expect(result.candidates.items[1]?.screening.reason).toContain('neither the product nor')
  })

  it('reads a site the user named without requiring a product-name match', async () => {
    const result = await discoverCandidatePages({ product,
      plan: { ...focusPlan, additionalSites: [{ name: 'Vendor docs', domain: 'docs.review.test' }] },
      maxResultsPerQuery: 5 }, { now, web: { search: async () => ({ sources: [
      { url: 'https://docs.review.test/spec', title: 'Specifications' }], truncated: false }) } })
    expect(result.candidates.items[0]).toMatchObject({ publisher: 'Vendor docs',
      screening: { status: 'selected' } })
  })

  it('searches an unanswered question across the open web instead of a reviewed host', async () => {
    const scoped: ProductPlan = { ...focusPlan, limits: { maximumCandidatePages: 3, maximumGapSearches: 1 } }
    const queries: string[] = []
    const web = { search: async ({ query }: { query: string }) => {
      queries.push(query)
      return { sources: queries.length === 2
        ? [{ url: 'https://review.test/price', title: 'Example price review' }]
        : [{ url: 'https://example.com/features' }], truncated: false }
    } }
    const initial = await discoverCandidatePages({ product, plan: scoped, maxResultsPerQuery: 4 }, { web, now })
    const updated = await discoverCandidatePages({ product, plan: scoped, maxResultsPerQuery: 4,
      existing: initial, gapQuestionIds: [second] }, { web, now })
    expect(queries[2]).not.toContain('site:')
    expect(updated.candidates.items.find(page => page.url === 'https://review.test/price'))
      .toMatchObject({ questionIds: [second], screening: { status: 'selected' } })
  })
})


it('requests sixty links before screening, keeping unapproved domains out of page reading', async () => {
  const result = await discoverCandidatePages({ product,
    plan: { ...plan, limits: { maximumCandidatePages: 30 } }, maxResultsPerQuery: 60 },
  { now, web: { search: async (request) => {
    expect(request.maxResults).toBe(60)
    return { sources: [{ url: 'https://unapproved.test/example', title: 'Example features' },
      { url: 'https://example.com/features' }], truncated: false }
  } } })
  expect(result.candidates.items.find(page => page.url.includes('unapproved'))?.screening.status).toBe('excluded')
  expect(result.candidates.items.find(page => page.url === 'https://example.com/features')?.screening.status).toBe('selected')
})

describe('site navigation filtering', () => {
  const focusPlan: ProductPlan = { ...plan, focus: { categories: ['performance'] } }
  const discover = (urls: readonly string[]) => discoverCandidatePages({ product, plan: focusPlan, maxResultsPerQuery: 5 },
    { now, web: { search: async () => ({ sources: urls.map(url => ({ url })), truncated: false }) } })
  const statuses = (items: readonly { url: string; screening: { status: string } }[]) =>
    Object.fromEntries(items.map(page => [page.url, page.screening.status]))

  it('excludes account, cart and search pages whatever host serves them', async () => {
    const result = await discover(['https://account.example.com/', 'https://example.com/cart',
      'https://example.com/search?q=example', 'https://example.com/features'])
    expect(statuses(result.candidates.items)).toEqual({
      'https://account.example.com/': 'excluded',
      'https://example.com/cart': 'excluded',
      'https://example.com/search?q=example': 'excluded',
      'https://example.com/features': 'selected',
    })
  })

  it('keeps a site root that is the only page read from its host', async () => {
    const result = await discover(['https://example.com/'])
    expect(statuses(result.candidates.items)).toEqual({ 'https://example.com/': 'selected' })
  })

  it('drops a site root or locale root that duplicates a deeper page on the same host', async () => {
    const result = await discover(['https://example.com/', 'https://example.com/zh/',
      'https://example.com/features'])
    expect(statuses(result.candidates.items)).toEqual({
      'https://example.com/': 'excluded',
      'https://example.com/zh/': 'excluded',
      'https://example.com/features': 'selected',
    })
  })

  it('drops a store index but keeps a store path describing one configuration', async () => {
    const result = await discover(['https://example.com/store',
      'https://example.com/shop/buy-mac/m6-chip-12-core'])
    expect(statuses(result.candidates.items)).toEqual({
      'https://example.com/store': 'excluded',
      'https://example.com/shop/buy-mac/m6-chip-12-core': 'selected',
    })
  })

  it('keeps a support article that search results reach below the support host', async () => {
    const result = await discover(['https://support.example.com/en-us/148300'])
    expect(statuses(result.candidates.items)).toEqual({ 'https://support.example.com/en-us/148300': 'selected' })
  })

  it('gives the candidate slots to content pages before site entry points', async () => {
    const result = await discoverCandidatePages({ product,
      plan: { ...focusPlan, limits: { maximumCandidatePages: 2 } }, maxResultsPerQuery: 5 },
    { now, web: { search: async () => ({ sources: [{ url: 'https://example.com/' },
      { url: 'https://example.com/features' }, { url: 'https://example.com/price' }], truncated: false }) } })
    expect(result.candidates.items.map(page => page.url))
      .toEqual(['https://example.com/features', 'https://example.com/price'])
  })
})
