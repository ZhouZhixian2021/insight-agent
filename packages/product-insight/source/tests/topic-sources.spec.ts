import { describe, expect, it } from 'vitest'
import { arxivUrl, discoverTopicLinks, githubUrl, hackerNewsUrl, parseArxivItems, parseArxivSearchItems,
  parseGithubItems, parseHackerNewsItems, topicSourceTerms } from '../src/topic-sources.ts'

const atom = `<?xml version="1.0"?><feed>
  <entry>
    <id>http://arxiv.org/abs/2608.20628v2</id>
    <title>Behavior Specification-Guided Program
      Understanding</title><summary>Binary decompilation evaluation</summary>
  </entry>
  <entry><id>http://arxiv.org/abs/2403.05286v3</id><title>LLM4Decompile</title></entry>
</feed>`

const arxivSearch = `<html><body>
  <li class="arxiv-result"><a href="https://arxiv.org/abs/2611.38811">arXiv</a>
    <p class="title">Collaborative Verification Across RISC - V Processors</p>
    <span class="abstract-full">Local RL and cloud LLM verification tools.</span>
    <p class="is-size-7">Submitted 28 November, 2026</p></li>
  <li class="arxiv-result"><a href="https://arxiv.org/abs/2611.36857">arXiv</a>
    <p class="title">General RTL Formal Verification</p>
    <span class="abstract-full">Proof automation for hardware.</span>
    <p class="is-size-7">Submitted 26 November, 2026</p></li>
  <li class="arxiv-result"><a href="https://arxiv.org/abs/2607.18727">arXiv</a>
    <p class="title">Formal Verification of a RISC - V Multiprocessor</p>
    <span class="abstract-full">Processor implementation against its weak-memory ISA.</span>
    <p class="is-size-7">Submitted 21 July, 2026</p></li>
  <li class="arxiv-result"><a href="https://arxiv.org/abs/2502.04738">arXiv</a>
    <p class="title">Formal Verification of a RISC-V Processor</p>
    <span class="abstract-full">Earlier processor result.</span>
    <p class="is-size-7">Submitted 20 November, 2026; v1 submitted 11 February, 2025</p></li>
</body></html>`

const githubItems = [
  { html_url: 'https://github.com/neil-wu/OLLVM_Deobfuscation', full_name: 'neil-wu/OLLVM_Deobfuscation', description: 'Binary deobfuscation toolkit', stargazers_count: 120 },
  { html_url: 'https://github.com/sanfengAndroid/AntiOllvm', full_name: 'sanfengAndroid/AntiOllvm', stargazers_count: 40 },
  { html_url: 'https://github.com/noise/GhidraMCP-12', full_name: 'noise/GhidraMCP-12', stargazers_count: 0 },
  { html_url: 'https://github.com/old/archived', full_name: 'old/archived', stargazers_count: 500, archived: true },
  { html_url: 'https://github.com/fork/copy', full_name: 'fork/copy', stargazers_count: 500, fork: true },
  { full_name: 'no-url/entry' },
]
const github = JSON.stringify({ items: githubItems })

const hackerNews = JSON.stringify({ hits: [
  { objectID: '42', url: 'https://blog.example/decompile', title: 'Decompilers in practice', story_text: 'Binary analysis discussion' },
  { title: 'Ask HN: no link' },
] })

describe('topic sources', () => {
  it('retains the planned topic across structured-source queries and applies each source window', () => {
    const asOf = new Date('2026-11-26T12:00:00Z')
    expect(topicSourceTerms('2026 binary decompiler new tool deobfuscation')).toBe('binary decompiler deobfuscation')
    expect(topicSourceTerms('2026 firmware reverse engineering new tool embedded')).toBe('firmware reverse engineering embedded')
    expect(topicSourceTerms('LLM decompilation symbol recovery 2026')).toBe('LLM decompilation symbol recovery')
    expect(topicSourceTerms('graph neural network protein folding 2025'))
      .toBe('graph neural network protein folding')
    expect(topicSourceTerms('long graph neural network structure protein folding 2025'))
      .toBe('long graph neural network structure protein folding')
    expect(topicSourceTerms('solid state sodium ion battery electrolyte 2025'))
      .toBe('solid state sodium ion battery electrolyte')
    expect(new URL(arxivUrl('2026 binary decompiler new tool deobfuscation', asOf))
      .searchParams.get('search_query'))
      .toBe('all:binary AND all:decompiler AND all:deobfuscation AND submittedDate:[202601010000 TO 202611261200]')
    expect(new URL(arxivUrl('graph neural network protein folding 2025', asOf)).searchParams.get('sortBy'))
      .toBe('relevance')
    const github = new URL(githubUrl('LLM decompilation symbol recovery 2026', asOf))
    expect(github.searchParams.get('q'))
      .toBe('LLM decompilation symbol recovery fork:false archived:false pushed:>=2026-01-01')
    expect(['updated', 'stars']).toContain(github.searchParams.get('sort'))
    expect(new URL(githubUrl('firmware reverse engineering', asOf)).searchParams.get('sort')).toBe('stars')
    const hackerNews = new URL(hackerNewsUrl('firmware reverse engineering', asOf))
    expect(hackerNews.searchParams.get('query')).toBe('firmware reverse engineering')
    expect(hackerNews.searchParams.get('numericFilters'))
      .toBe(`created_at_i>=${Date.parse('2025-11-26T12:00:00Z') / 1000}`)
  })

  it('reads arXiv entries with their abstract URL and a single-line title', () => {
    const links = parseArxivItems(atom)
    expect(links).toEqual([
      { url: 'https://arxiv.org/abs/2608.20628v2', source: 'arxiv', sourceId: '2608.20628v2',
        title: 'Behavior Specification-Guided Program Understanding', snippet: 'Binary decompilation evaluation' },
      { url: 'https://arxiv.org/abs/2403.05286v3', source: 'arxiv', sourceId: '2403.05286v3', title: 'LLM4Decompile' },
    ])
  })

  it('ranks dated arXiv search results and records the API 403 before one HTML fallback', async () => {
    const asOf = new Date('2026-12-02T01:29:00Z')
    expect(parseArxivSearchItems(arxivSearch, 'RISC-V formal verification 2026', asOf)).toMatchObject({
      returnedCount: 4,
      links: [{ sourceId: '2607.18727', title: 'Formal Verification of a RISC-V Multiprocessor',
        publishedAt: '2026-07-21T00:00:00.000Z' },
      { sourceId: '2611.38811' }, { sourceId: '2611.36857' }],
    })
    const requested: string[] = []
    const result = await discoverTopicLinks('RISC-V formal verification 2026', {
      asOf, read: async (url) => {
        requested.push(url)
        if (url.includes('/api/query')) throw new Error('arXiv source returned HTTP 403')
        return arxivSearch
      },
    }, undefined, 'arxiv')
    expect(requested).toHaveLength(2)
    expect(requested[1]).toContain('arxiv.org/search/')
    expect(result.links[0]?.sourceId).toBe('2607.18727')
    expect(result.scans).toMatchObject([
      { status: 'failed', returnedCount: 0, parsedCount: 0, error: 'arXiv source returned HTTP 403' },
      { status: 'success', returnedCount: 4, parsedCount: 3 },
    ])
  })

  it('drops name-squatting, forked and archived repositories', () => {
    expect(parseGithubItems(github).map(link => link.title)).toEqual([
      'neil-wu/OLLVM_Deobfuscation',
      'sanfengAndroid/AntiOllvm',
    ])
    expect(parseGithubItems(github)[0]).toMatchObject({ source: 'github', sourceId: 'neil-wu/OLLVM_Deobfuscation',
      snippet: 'Binary deobfuscation toolkit' })
    expect(parseHackerNewsItems(hackerNews)).toEqual([
      { url: 'https://blog.example/decompile', source: 'hacker-news', sourceId: '42',
        title: 'Decompilers in practice', snippet: 'Binary analysis discussion' },
    ])
  })

  it('records each GitHub parser decision without changing retained links', async () => {
    const body = JSON.stringify({ items: [
      ...githubItems,
      { html_url: 'https://github.com/no-name/repo', stargazers_count: 8, pushed_at: '2026-11-30T00:00:00Z' },
    ] })
    const result = await discoverTopicLinks('decompiler 2026', { read: async () => body }, undefined, 'github')
    expect(result.links.map(link => link.url)).toEqual(parseGithubItems(body).map(link => link.url))
    expect(result.scans[0]).toMatchObject({ source: 'github', returnedCount: 7, parsedCount: 2,
      githubParse: [
        { index: 0, outcome: 'accepted', stars: 120 },
        { index: 1, outcome: 'accepted', stars: 40 },
        { index: 2, outcome: 'low_stars', stars: 0 },
        { index: 3, outcome: 'archived', stars: 500 },
        { index: 4, outcome: 'fork', stars: 500 },
        { index: 5, outcome: 'missing_url' },
        { index: 6, outcome: 'missing_name', stars: 8, pushedAt: '2026-11-30T00:00:00Z' },
      ] })
  })

  it('checks one low-star README and matching result record only when review is enabled', async () => {
    const body = JSON.stringify({ items: [
      { html_url: 'https://github.com/example/other', full_name: 'example/other', description: 'Other topic',
        stargazers_count: 100, default_branch: 'main' },
      { html_url: 'https://github.com/example/empty', full_name: 'example/empty',
        stargazers_count: 0, default_branch: 'main' },
      { html_url: 'https://github.com/example/subject', full_name: 'example/subject',
        description: 'RISC-V formal checks', stargazers_count: 1, default_branch: 'main' },
    ] })
    const requested: string[] = []
    const read = async (url: string) => {
      requested.push(url)
      if (url.includes('/search/repositories')) return body
      if (url.endsWith('/README.md')) return '| riscv-formal | [stage 1](research/results/0026-stage1.md), '
        + '[stage 2](research/results/0031-stage2.md) |'
      if (url.endsWith('/0031-stage2.md')) return '# Results\nDate: 2026-11-11\n89/89 checks at depth 20; three faults missed.'
      throw new Error('Unexpected source read')
    }
    const plain = await discoverTopicLinks('riscv formal verification 2026', { read }, undefined, 'github')
    expect(plain.links.map(link => link.sourceId)).toEqual(['example/other'])
    expect(requested).toHaveLength(1)
    const enriched = await discoverTopicLinks('riscv formal verification 2026',
      { read, reviewLowStarGithub: true }, undefined, 'github')
    expect(enriched.links.map(link => link.sourceId)).toEqual(['example/other', 'example/subject'])
    expect(enriched.links[1]?.url).toBe('https://raw.githubusercontent.com/example/subject/main/research/results/0031-stage2.md')
    expect(enriched.links[1]?.snippet).toContain('89/89 checks at depth 20')
    expect(enriched.scans[0]).toMatchObject({ returnedCount: 3, parsedCount: 2,
      githubParse: [{ outcome: 'accepted' }, { outcome: 'low_stars' }, { outcome: 'accepted', stars: 1 }] })
    expect(requested).toHaveLength(4)
  })

  it('keeps ordinary GitHub results when low-star content cannot be read', async () => {
    const body = JSON.stringify({ items: [
      { html_url: 'https://github.com/example/subject', full_name: 'example/subject',
        description: 'RISC-V formal checks', stargazers_count: 1, default_branch: 'main' },
      { html_url: 'https://github.com/example/ordinary', full_name: 'example/ordinary',
        stargazers_count: 20, default_branch: 'main' },
    ] })
    const result = await discoverTopicLinks('riscv formal verification 2026',
      { read: async url => url.includes('/search/repositories') ? body : undefined,
        reviewLowStarGithub: true }, undefined, 'github')
    expect(result.links.map(link => link.sourceId)).toEqual(['example/ordinary'])
    expect(result.scans[0]).toMatchObject({ status: 'success', returnedCount: 2, parsedCount: 1,
      githubParse: [{ outcome: 'low_stars' }, { outcome: 'accepted' }] })
  })

  it('uses the readable README when its linked result record fails', async () => {
    const body = JSON.stringify({ items: [{ html_url: 'https://github.com/example/subject',
      full_name: 'example/subject', description: 'RISC-V formal checks',
      stargazers_count: 1, default_branch: 'main' }] })
    const requested: string[] = []
    const result = await discoverTopicLinks('RISC-V formal 2026', { reviewLowStarGithub: true,
      read: async (url) => {
        requested.push(url)
        if (url.includes('/search/repositories')) return body
        if (url.endsWith('/README.md')) return '# RISC-V formal checks\nriscv-formal [Results](research/results/formal.md)'
        throw new Error('Detailed record unavailable')
      } }, undefined, 'github')
    expect(result.links).toMatchObject([{ url: 'https://raw.githubusercontent.com/example/subject/main/README.md',
      sourceId: 'example/subject' }])
    expect(result.links[0]?.snippet).toContain('RISC-V formal checks')
    expect(result.scans[0]).toMatchObject({ status: 'success', parsedCount: 1 })
    expect(requested.at(-1)).toContain('research/results/formal.md')
  })

  it('keeps accepted links from every source and drops duplicates', async () => {
    const read = async (url: string) => url.includes('arxiv') ? atom : url.includes('github') ? github : hackerNews
    const result = await discoverTopicLinks('decompiler', { read })
    expect(result.links.map(link => link.url)).toEqual([
      'https://arxiv.org/abs/2608.20628v2',
      'https://arxiv.org/abs/2403.05286v3',
      'https://github.com/neil-wu/OLLVM_Deobfuscation',
      'https://github.com/sanfengAndroid/AntiOllvm',
      'https://blog.example/decompile',
    ])
    expect(result.scans.map(scan => [scan.source, scan.status, scan.returnedCount, scan.parsedCount])).toEqual([
      ['arxiv', 'success', 2, 2], ['github', 'success', 6, 2], ['hacker-news', 'success', 2, 1],
    ])
  })

  it('keeps the other sources when one read fails', async () => {
    const read = async (url: string) => {
      if (url.includes('arxiv')) throw new Error('arxiv down')
      return url.includes('github') ? github : hackerNews
    }
    const result = await discoverTopicLinks('decompiler', { read })
    expect(result.links).toHaveLength(3)
    expect(result.scans[0]).toMatchObject({ source: 'arxiv', status: 'failed', returnedCount: 0,
      parsedCount: 0, error: 'arxiv down' })
  })

  it('records an invalid source response separately from a valid empty result', async () => {
    const result = await discoverTopicLinks('decompiler', { read: async url =>
      url.includes('github') ? '{"message":"rate limit"}' : url.includes('algolia') ? '{"hits":[]}' : atom })
    expect(result.scans).toMatchObject([
      { source: 'arxiv', status: 'success', returnedCount: 2, parsedCount: 2 },
      { source: 'github', status: 'failed', returnedCount: 0, parsedCount: 0,
        error: 'Source response lacks items' },
      { source: 'hacker-news', status: 'success', returnedCount: 0, parsedCount: 0 },
    ])
    expect(result.scans.every(scan => scan.requestUrl?.startsWith('https://'))).toBe(true)
  })

  it('returns nothing for an empty query', async () => {
    expect(await discoverTopicLinks('  ', { read: async () => atom })).toEqual({ links: [], scans: [] })
  })

  it('requests only the selected structured source', async () => {
    const requested: string[] = []
    const result = await discoverTopicLinks('decompiler tools', { read: async (url) => {
      requested.push(url)
      return '{"hits":[]}'
    } }, undefined, 'hacker-news')
    expect(requested).toHaveLength(1)
    expect(requested[0]).toContain('hn.algolia.com')
    expect(new URL(requested[0]!).searchParams.get('query')).toBe('decompiler tools')
    expect(result.scans.map(scan => scan.source)).toEqual(['hacker-news'])
  })
})
