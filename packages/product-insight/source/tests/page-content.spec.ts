import { createHash } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import { describe, expect, it, vi } from 'vitest'
import type { AvailableSourceSnapshot, CandidatePage, CandidatePageId, ProductId,
  ProductPlanId, ProductQuestionId, SourceSnapshotId } from '@deepseek-ai/dsh-product-insight-model'
import { extractProductPageEvidence, fetchProductPages, prepareProductPage, productTextMaterialLinks, rankProductPageFragments,
  sameProductPageFacts, splitFailedProductFragment, splitProductPageText,
  PRODUCT_PAGE_FRAGMENT_OVERLAP_CHARACTERS } from '../src/index.ts'

const candidatePageId = brandString<CandidatePageId>('candidate')
const questionId = brandString<ProductQuestionId>('question')
const candidate: CandidatePage = { schemaVersion: 1, candidatePageId,
  planId: brandString<ProductPlanId>('plan'), productId: brandString<ProductId>('product'),
  url: 'https://example.com/features', sourceType: 'official_product_page',
  discoveredAt: '2026-11-06T00:00:00Z', questionIds: [questionId],
  screening: { status: 'selected', reason: 'official', screenedAt: '2026-11-06T00:00:00Z' } }
const fetched = { url: candidate.url, statusCode: 200, truncated: false,
  body: { kind: 'html' as const, content: '<article><h1>Features</h1><p>Fast search &amp; export.</p><script>ignore</script></article>' } }

describe('product page evidence', () => {
  it('previews only named metadata local to a conference card without changing the canonical page', () => {
    const page = { ...fetched, body: { kind: 'html' as const, content: '<main><h1>Conference catalogue</h1>'
      + '<a href="/sessions/10" data-category="Systems">Storage<span hidden data-filter-platform="Alpha|Beta"'
      + ' data-filter-description="A Beta case study" data-filter-keywords="cache" data-key="private"></span></a>'
      + '<article><h3><a href="/sessions/11">Compute</a></h3><span itemprop="performer">Lin</span>'
      + '<p class="session-abstract">Parallel algorithms</p></article>'
      + '<li><a href="/one">First talk</a><a href="/two">Second talk</a><span class="speaker">Ambiguous</span></li>'
      + '</main>' } }
    const ordinary = prepareProductPage(page, 10000, { conferenceAgenda: true })
    const meeting = prepareProductPage(page, 10000, { conferenceAgenda: true, conferenceMaterial: true })
    expect(meeting.contentHash).toBe(ordinary.contentHash)
    expect(ordinary.materialLinks.every(link => !link.conferencePreview)).toBe(true)
    expect(meeting.materialLinks.map(link => link.conferencePreview)).toEqual([
      { platform: 'Alpha|Beta', topic: 'Systems', description: 'A Beta case study', keywords: 'cache' },
      { speaker: 'Lin', description: 'Parallel algorithms' }, undefined, undefined,
    ])
  })

  it('keeps the programme track beside each talk and follows links from a labelled track menu', async () => {
    const page = { ...fetched, body: { kind: 'html' as const, content: '<main><h1>本届议程</h1>'
      + '<header><nav aria-label="分会场"><a href="/tracks/languages">语言分会场</a></nav></header>'
      + '<nav><a href="/about">关于主办方</a></nav><nav aria-label="会议议程" hidden><a href="/old">旧菜单</a></nav>'
      + '<section><h2>系统分会场</h2><article><h3>内核</h3><a href="/a">演讲材料</a></article></section>'
      + '<section><h2>语言分会场</h2><article><h3>编译器</h3><a href="/b">演讲材料</a></article></section></main>' } }
    const old = prepareProductPage(page, Number.MAX_SAFE_INTEGER, {})
    const read = async (previousHash?: string) => {
      const saveText = vi.fn(async () => 'stored')
      const previousSnapshots: AvailableSourceSnapshot[] = previousHash ? [{ schemaVersion: 1, status: 'available',
        sourceSnapshotId: brandString<SourceSnapshotId>('old'), candidatePageId, observedAt: candidate.discoveredAt,
        contentRef: 'old-text', contentHash: previousHash }] : []
      const capture = await fetchProductPages([{ ...candidate, discoveryChannel: 'material-link' }], {
        now: () => candidate.discoveredAt, web: { fetch: async () => page }, saveText,
        reviewLayout: { conferenceMaterials: true, previousSnapshots },
      }, undefined, Number.MAX_SAFE_INTEGER)
      return { capture, saveText }
    }
    const { capture, saveText } = await read()
    expect(capture.snapshots.items).toMatchObject([{ status: 'available', materialLinks: [
      { label: '语言分会场', url: 'https://example.com/tracks/languages' },
      { label: '演讲材料', context: '本届议程 / 系统分会场 / 内核 — 演讲材料', url: 'https://example.com/a' },
      { label: '演讲材料', context: '本届议程 / 语言分会场 / 编译器 — 演讲材料', url: 'https://example.com/b' },
    ] }])
    expect(saveText).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('编译器'), expect.anything())
    expect(old.text).not.toContain('编译器')
    expect((await read(old.contentHash)).saveText).toHaveBeenCalledWith(expect.anything(), old.text, old.contentHash)
    const oldProgramme = prepareProductPage({ ...page, body: { ...page.body,
      content: page.body.content.replace('aria-label="分会场"', 'aria-label="站点导航"') } },
    Number.MAX_SAFE_INTEGER, { conferenceAgenda: true })
    expect(oldProgramme.text).toContain('编译器')
    expect((await read(oldProgramme.contentHash)).saveText)
      .toHaveBeenCalledWith(expect.anything(), oldProgramme.text, oldProgramme.contentHash)
  })

  it('retains a linked session transcript preceding related articles and leaves ordinary captures on their own layout', async () => {
    const page = { ...fetched, body: { kind: 'html' as const, content: '<main><p>分会场讲稿：编译器会检查共享状态。</p>'
      + '<article class="related-articles">推荐入口</article></main>' } }
    const linked = { ...candidate, discoveryChannel: 'material-link' }
    const searched = { ...candidate, candidatePageId: brandString<CandidatePageId>('search-result'), discoveryChannel: 'web' }
    const saveText = vi.fn(async () => 'saved')
    const adapters = { now: () => candidate.discoveredAt, web: { fetch: async () => page }, saveText }
    await fetchProductPages([linked, searched], { ...adapters, reviewLayout: { conferenceMaterials: true } },
      undefined, Number.MAX_SAFE_INTEGER)
    expect(saveText).toHaveBeenCalledWith(linked, expect.stringContaining('分会场讲稿'), expect.anything())
    expect(saveText).toHaveBeenCalledWith(searched, '推荐入口', expect.anything())
    saveText.mockClear()
    await fetchProductPages([linked], { ...adapters, reviewLayout: {} }, undefined, Number.MAX_SAFE_INTEGER)
    expect(saveText).toHaveBeenCalledWith(linked, '推荐入口', expect.anything())
  })

  it('uses the printed destination of a signed conference homepage link only when both addresses agree', () => {
    const wrapper = '/redirect/?url=http%3A//project.example%3A' + 'a'.repeat(43)
    const unchanged = '/redirect/?url=https%3A//elsewhere.example%3A' + 'b'.repeat(43)
    const page = { ...fetched, body: { kind: 'html' as const, content: '<article>'
      + '<a href="' + wrapper + '">project.example</a><a href="' + unchanged + '">project.example</a>'
      + '<a href="https://other.example' + wrapper + '">project.example</a></article>' } }
    expect(prepareProductPage(page).materialLinks.map(link => link.url)).toEqual([
      'http://project.example/', new URL(unchanged, page.url).href, 'https://other.example' + wrapper,
    ])
  })

  it('keeps identified article resources on the saved snapshot, independently of prose and navigation', async () => {
    const html = '<nav><a href="https://github.com/menu/noise">Code</a></nav><article>'
      + '<p>赛事资料：<a href="/competition#intro">大赛主页</a></p>'
      + '<p><a href="https://github.com/team/project/blob/main/paper/report.pdf">赛后综述</a></p>'
      + '<p><a href="https://huggingface.co/datasets/team/test">样例数据</a></p>'
      + '<p><a href="https://github.com/team/project">实现</a></p>'
      + '<p>原始评测记录在<a href="https://team.example/run/7">这里</a>。</p>'
      + '<p><a href="https://team.example/chart.svg">实验</a><a href="/login">账户</a></p>'
      + '<p><a href="javascript:alert(1)">代码仓库</a><a href="http://127.0.0.1/secret">官网</a></p>'
      + '<aside><a href="https://arxiv.org/abs/2001.00001">猜你喜欢</a></aside></article>'
    const page = { ...fetched, body: { kind: 'html' as const, content: html } }
    const result = await fetchProductPages([candidate], { now: () => candidate.discoveredAt,
      web: { fetch: async () => page }, saveText: async () => 'saved' })
    expect((result.snapshots.items[0] as AvailableSourceSnapshot).materialLinks?.map(link => [link.kind, link.url])).toEqual([
      ['official', 'https://example.com/competition#intro'], ['paper', 'https://github.com/team/project/blob/main/paper/report.pdf'],
      ['dataset', 'https://huggingface.co/datasets/team/test'], ['code', 'https://github.com/team/project'],
      ['document', 'https://team.example/run/7'],
    ])
  })

  it('recovers visible publication links and the competition site from saved text without extending the URL into the next title', () => {
    const text = '官方综述：https: //github.com/team/repo/blob/main/paper/TAAC_2026.pdf中文解读\n'
      + 'Other：https: //arxiv.org/ abs/ 2609.01655QueryFormer: Winning Solution：https: //arxiv.org/ abs/ 2609.16548，'
      + '\nQueryFormer (arXiv:2609.16548)\nhttps://algo.qq.com/#intro 大赛主页。'
    const links = productTextMaterialLinks(text, candidate.url)
    expect(links.map(link => link.url)).toEqual(['https://github.com/team/repo/blob/main/paper/TAAC_2026.pdf',
      'https://arxiv.org/abs/2609.01655', 'https://arxiv.org/abs/2609.16548', 'https://algo.qq.com/#intro'])
    expect(links[2]).toMatchObject({ label: 'QueryFormer: Winning Solution', kind: 'paper' })
    expect(links[3]?.kind).toBe('official')
    const markdown = prepareProductPage({ ...fetched, body: { kind: 'text', content: 'Visit [大赛主页](/competition).' } })
    expect(markdown.text).toBe('Visit 大赛主页.')
    expect(markdown.materialLinks[0]?.url).toBe('https://example.com/competition')
  })
  it('retains article figure context without changing the saved text', async () => {
    const content = '<article><h2>Benchmark</h2><p>Three runs.</p><figure><img src="/chart.png">'
      + '<figcaption>Seconds</figcaption></figure><nav><img src="/menu.png"></nav></article>'
    const page = { ...fetched, body: { kind: 'html' as const, content } }
    let saved = ''
    const result = await fetchProductPages([candidate], { web: { fetch: async () => page },
      now: () => candidate.discoveredAt, saveText: async (_page, text) => { saved = text; return 'stored' } })
    expect(saved).toBe(prepareProductPage(page).text)
    expect(result.images).toEqual([{ candidatePageId, pageUrl: candidate.url, imageUrl: 'https://example.com/chart.png',
      caption: 'Seconds', context: 'Benchmark\nThree runs.' }])
  })

  it('retains an uncaptioned editorial image and excludes neighbouring recommendation and app cards', async () => {
    const { productPageImages } = await import('../src/page-content.ts')
    const html = '<main><div class="post_body"><p>Measurements</p><img src="/diagram.png">'
      + '<section class="related-posts"><img src="/teaser.png"></section></div>'
      + '<div class="post_recommends"><img src="/cover.png"></div><div class="app-download"><img src="/qr.png"></div></main>'
    expect(productPageImages(html, candidate.url)).toEqual([{ pageUrl: candidate.url,
      imageUrl: 'https://example.com/diagram.png', caption: '', context: 'Measurements' }])
  })

  it('decodes a GitHub file only for its observed path and Git object hash, and retains a self-contained PNG', async () => {
    const { fetchProductImage } = await import('../src/article-image.ts')
    const { HttpFetchProvider } = await import('@deepseek-ai/dsh-web-fetch-http')
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="24"><text x="1" y="18">score</text></svg>')
    const sha = createHash('sha1').update(`blob ${svg.length}\0`).update(svg).digest('hex')
    const api = 'https://api.github.com/repos/example/repo/contents/figures/results.svg?ref=main'
    const fetch = vi.spyOn(HttpFetchProvider.prototype, 'fetch').mockResolvedValue({ url: api, statusCode: 200, truncated: false,
      body: { kind: 'text', content: JSON.stringify({ type: 'file', path: 'figures/results.svg', encoding: 'base64',
        size: svg.length, sha, content: svg.toString('base64') }) } })
    try {
      const image = await fetchProductImage('https://github.com/example/repo/raw/main/figures/results.svg')
      expect(fetch.mock.calls[0]?.[0].url).toBe(api)
      expect(image.mediaType).toBe('image/png')
      expect([...image.data.slice(0, 8)]).toEqual([137,80,78,71,13,10,26,10])
    } finally { fetch.mockRestore() }
  })

  it('rotates ranked windows across approved questions and leaves unmatched text in source order', () => {
    const windows = ['General context.', 'Export settings.', '价格为十元。', 'Export formats and settings.', 'Other details.']
      .map((text, index) => ({ start: index * 100, end: index * 100 + text.length, text }))
    const result = rankProductPageFragments(windows, ['Export formats and settings?', '价格是多少？'])
    expect(result.map(window => window.start)).toEqual([300, 200, 100, 0, 400])
    for (const window of result) expect(window).toBe(windows[window.start / 100])
    expect(rankProductPageFragments(windows, ['What is it?'])).toEqual(windows)
  })

  it('keeps long-page fragment offsets contiguous without splitting a surrogate pair', () => {
    const text = `${'a'.repeat(11_999)}😀${'b'.repeat(13_000)}`
    const fragments = splitProductPageText(text)
    expect(fragments.map(item => item.text).join('')).toBe(text)
    expect(fragments.map(item => item.text.length)).toEqual([11_999, 12_000, 1_002])
    expect(fragments.map(item => item.start)).toEqual([0, 11_999, 23_999])
  })

  it('repeats enough context to contain a boundary excerpt without splitting Unicode characters', () => {
    const excerpt = 'Example supports export across this boundary.'
    const text = `${'a'.repeat(11_990)}${excerpt}${'😀'.repeat(7_000)}`
    const fragments = splitProductPageText(text, PRODUCT_PAGE_FRAGMENT_OVERLAP_CHARACTERS)
    expect(fragments).toHaveLength(3)
    expect(fragments.every(item => item.text.length <= 12_000
      && item.text === text.slice(item.start, item.end))).toBe(true)
    expect(fragments[1]?.start).toBe(10_501)
    expect(fragments.some(item => item.text.includes(excerpt))).toBe(true)
    expect(fragments.every(item => item.start === 0 || text.charCodeAt(item.start) < 0xdc00
      || text.charCodeAt(item.start) > 0xdfff)).toBe(true)
    expect(splitProductPageText('x'.repeat(48_000), PRODUCT_PAGE_FRAGMENT_OVERLAP_CHARACTERS))
      .toHaveLength(5)
    const pairedStart = splitProductPageText(`${'a'.repeat(10_500)}😀${'b'.repeat(13_000)}`,
      PRODUCT_PAGE_FRAGMENT_OVERLAP_CHARACTERS)
    expect(pairedStart[1]?.start).toBe(10_500)
    expect(pairedStart[1]?.text.startsWith('😀')).toBe(true)
    expect(() => splitProductPageText(text, 1_500)).toThrow(/overlap/u)
  })

  it('splits a failed model window into smaller overlapping source ranges', () => {
    const excerpt = 'Example supports export across a recovery edge.'
    const text = `${'a'.repeat(5_990)}${excerpt}${'😀'.repeat(2_980)}`
    const children = splitFailedProductFragment({ start: 100, end: 100 + text.length, text })
    expect(children).not.toBeNull()
    if (children === null) return
    expect(children.every(item => item.text.length < text.length
      && item.text === text.slice(item.start - 100, item.end - 100))).toBe(true)
    expect(children.some(item => item.text.includes(excerpt))).toBe(true)
    expect(children[0].end - children[1].start).toBeGreaterThanOrEqual(1_499)
    expect(splitFailedProductFragment({ start: 0, end: 2_999, text: 'x'.repeat(2_999) })).toBeNull()
    expect(() => splitFailedProductFragment({ start: 0, end: 1, text })).toThrow(/offsets/u)
  })

  it('retains only bounded source declarations from HTML metadata', () => {
    const page = prepareProductPage({ ...fetched, body: { kind: 'html', content: `<head>
      <meta content="Review &amp; Test" name="publisher">
      <meta name="article:published_time" content="2026-10-01">
      <meta name="article:modified_time" content="2026-11-01">
      <meta name="product:version" content="v1"><meta name="product:region" content="US">
      </head><article>Example supports export.</article>` } })
    expect(page.text).toBe('Example supports export.')
    expect(page).toMatchObject({ declaredPublisher: 'Review & Test',
      sourcePublishedAt: '2026-10-01T00:00:00.000Z', sourceUpdatedAt: '2026-11-01T00:00:00.000Z',
      productVersionLabel: 'v1', sourceRegionLabel: 'US' })
    const unknown = prepareProductPage({ ...fetched, body: { kind: 'html',
      content: '<meta name="article:modified_time" content="not a date"><article>Example</article>' } })
    expect(unknown.sourceUpdatedAt).toBeUndefined()
    const impossible = prepareProductPage({ ...fetched, body: { kind: 'html',
      content: '<meta name="article:modified_time" content="2026-02-30"><article>Example</article>' } })
    expect(impossible.sourceUpdatedAt).toBeUndefined()
  })

  it('fetches legacy needs-review candidates but never excluded pages', async () => {
    const requested: string[] = []
    const result = await fetchProductPages([
      { ...candidate, screening: { ...candidate.screening, status: 'needs_review' } },
      { ...candidate, candidatePageId: brandString<CandidatePageId>('excluded'),
        url: 'https://example.com/excluded', screening: { ...candidate.screening, status: 'excluded' } },
    ], { now: () => '2026-11-06T00:00:00Z',
      web: { fetch: async ({ url }) => { requested.push(url); return fetched } },
      saveText: async () => 'store:legacy' })
    expect(requested).toEqual([candidate.url])
    expect(result.snapshots.items).toMatchObject([{ candidatePageId, status: 'available' }])
  })

  it('persists complete page text before publishing a source snapshot', async () => {
    const saved: string[] = []
    const result = await fetchProductPages([candidate], { now: () => '2026-11-06T00:00:00Z',
      web: { fetch: async () => fetched },
      saveText: async (_page, text) => { saved.push(text); return 'store:1' } })
    expect(saved).toEqual(['Features\nFast search & export.'])
    expect(result.snapshots.status).toBe('success')
    const snapshot = result.snapshots.items[0] as AvailableSourceSnapshot
    expect(snapshot.contentRef).toBe('store:1')
    expect(sameProductPageFacts(snapshot, { ...snapshot,
      sourceSnapshotId: brandString<SourceSnapshotId>('fresh'), observedAt: '2026-11-07T00:00:00Z' })).toBe(true)
    expect(sameProductPageFacts(snapshot, { ...snapshot, sourceUpdatedAt: '2026-11-07T00:00:00Z' })).toBe(false)
    const extraction = extractProductPageEvidence(candidate, snapshot, saved[0] ?? '', [
      { verbatimExcerpt: 'Fast search & export.', sourcedStatement: 'The product supports export.', questionIds: [questionId] },
      { verbatimExcerpt: 'unseen feature', sourcedStatement: 'Unsupported.', questionIds: [questionId] },
    ], { name: 'review', version: '1' })
    expect(extraction.evidence).toMatchObject([{ sourceSnapshotId: snapshot.sourceSnapshotId,
      locator: { kind: 'text_range', start: 9, end: 30 } }])
    expect(extraction.rejected).toEqual([{ draftIndex: 1, reason: 'excerpt_not_found' }])
    expect(() => extractProductPageEvidence(candidate, snapshot, 'changed', [], { name: 'review', version: '1' }))
      .toThrow(/saved snapshot/u)
  })

  it('decodes fallback HTML references once and can revalidate earlier encoded table rows', () => {
    const html = '<body><table><tr><td>RTL</td><td>&#x9A8C;&#35777;</td></tr></table>'
      + '<p>&lt;tag&gt; &amp;#x9A8C; &copy;</p></body>'
    const response = { ...fetched, body: { kind: 'html' as const, content: html } }
    const limit = Number.MAX_SAFE_INTEGER
    const current = prepareProductPage(response, limit, {})
    expect(current.text).toBe('RTL | 验证\n<tag> &#x9A8C; ©')
    const previousRows = 'RTL | &#x9A8C;&#35777;\n<tag> &#x9A8C; &copy;'
    const previousHash = 'sha256:' + createHash('sha256').update(previousRows).digest('hex')
    expect(prepareProductPage(response, limit, { previousHash })).toMatchObject({ text: previousRows, contentHash: previousHash })
    const changed = { ...response, body: { ...response.body, content: html.replace('RTL', 'ISA') } }
    expect(prepareProductPage(changed, limit, { previousHash }).contentHash).not.toBe(previousHash)
    expect(prepareProductPage({ ...fetched, body: { kind: 'text', content: '&#x9A8C;&#35777;' } }, limit, {}).text)
      .toBe('&#x9A8C;&#35777;')
  })

  it('keeps table rows with their cells for review and recognizes the saved historical layout on revalidation', () => {
    const response = { ...fetched, body: { kind: 'html' as const, content: '<article><h1>Prices</h1>'
      + '<table><tr><th>Market</th><th>Education</th></tr><tr><td>US</td><td><p>$999</p></td></tr></table>'
      + '<p>1. Requires eligibility.</p></article>' } }
    const limit = Number.MAX_SAFE_INTEGER
    const previous = prepareProductPage(response, limit)
    const current = prepareProductPage(response, limit, {})
    expect(current.text).toBe('Prices\nMarket\tEducation\nUS\t$999\n1. Requires eligibility.')
    expect(prepareProductPage(response, limit, { previousHash: previous.contentHash })).toEqual(previous)
    expect(prepareProductPage(response, limit, { previousHash: current.contentHash })).toEqual(current)
    const changed = { ...response, body: { ...response.body, content: response.body.content.replace('$999', '$998') } }
    expect(prepareProductPage(changed, limit, { previousHash: previous.contentHash }).contentHash).not.toBe(previous.contentHash)
    const standalone = { ...response, body: { ...response.body, content: response.body.content.replaceAll('article>', 'body>') } }
    const historical = prepareProductPage(standalone, limit)
    expect(prepareProductPage(standalone, limit, {}).text).toBe('Prices\n\nMarket | Education\nUS | $999\n1. Requires eligibility.')
    expect(prepareProductPage(standalone, limit, { previousHash: historical.contentHash })).toEqual(historical)
  })

  it('rejects partial fetches while retaining another page and a failed attempt', async () => {
    const second = { ...candidate, candidatePageId: brandString<CandidatePageId>('second'), url: 'https://example.com/second' }
    const secondFetched = Promise.withResolvers<undefined>()
    const result = await fetchProductPages([candidate, second], { now: () => '2026-11-06T00:00:00Z',
      web: { fetch: async ({ url }) => {
        if (url === candidate.url) {
          await secondFetched.promise
          return { ...fetched, truncated: true }
        }
        secondFetched.resolve(undefined)
        return { ...fetched, url }
      } },
      saveText: async () => 'store:2' })
    expect(result.snapshots.status).toBe('partial_success')
    expect(result.snapshots.items.map(item => item.status)).toEqual(['failed', 'available'])
    expect(result.snapshots.failures).toMatchObject([{ stage: 'fetch', category: 'parse_failed', candidatePageId }])
    expect(() => prepareProductPage({ ...fetched, body: { kind: 'pdf', content: new Uint8Array() } }))
      .toThrow(/PDF extraction/u)
  })

  it('saves an oversized HTML article within the approved limit and anchors excerpts to its full readable text', async () => {
    const excerpt = 'Price starts at $999 & includes export.'
    const html = { ...fetched, body: { kind: 'html' as const, content: `<head>
      <meta name="article:published_time" content="2026-09-09"></head><main><article>
      <nav><div>${'Navigation. '.repeat(3_000)}</div></nav>
      <div hidden><article>Hidden duplicate.</article>${'Hidden content. '.repeat(3_000)}</div>
      <h1>Features 😀</h1><div>Price starts at <strong>$999</strong> &amp; includes export.</div>
      <table><tr><th>Storage</th><td>256 GB</td></tr></table>
      <aside><p>Available in select markets.</p></aside>
      <figure><video><p>Video fallback.</p></video><figcaption>Folds flat.</figcaption></figure>
      </article></main>` } }
    const saved: string[] = []
    const result = await fetchProductPages([candidate], { now: () => '2026-11-06T00:00:00Z',
      web: { fetch: async () => html },
      saveText: async (_page, text) => { saved.push(text); return 'store:1' } }, undefined, 36_000)
    expect(saved).toEqual([`Features 😀\n${excerpt}\nStorage\n256 GB\nAvailable in select markets.\nFolds flat.`])
    const [snapshot] = result.snapshots.items
    expect(snapshot).toMatchObject({ status: 'available', sourcePublishedAt: '2026-09-09T00:00:00.000Z' })
    if (snapshot?.status !== 'available') throw new Error('Expected an available snapshot')
    const text = saved[0]!
    const extraction = extractProductPageEvidence(candidate, snapshot, text, [
      { verbatimExcerpt: excerpt, sourcedStatement: 'The starting price is $999.', questionIds: [questionId] },
    ], { name: 'review', version: '1' })
    expect(extraction.evidence).toMatchObject([{ locator: { kind: 'text_range', start: 12, end: 12 + excerpt.length } }])
    expect(extraction.rejected).toEqual([])
  })

  it('rejects substantive text that still exceeds the limit after HTML preparation', () => {
    expect(() => prepareProductPage({ ...fetched,
      body: { kind: 'html', content: `<main><div>${'😀'.repeat(18_001)}</div></main>` } }, 36_000))
      .toThrow(/approved text limit/u)
    expect(() => prepareProductPage({ ...fetched, body: { kind: 'text', content: 'a'.repeat(36_001) } }, 36_000))
      .toThrow(/approved text limit/u)
  })

  it('retains provider Markdown prose, captions and source order within the bound', () => {
    const destination = `https://example.com/${'a'.repeat(36_000)}(large)`
    const page = prepareProductPage({ ...fetched, body: { kind: 'text', content: `# Product

[![Folded display](${destination})](https://example.com/photo)

The [export feature](https://example.com/support "Support") is available.

\`[literal](example)\`

See https://example.com/legal.` } }, 36_000)
    expect(page.text).toBe('# Product\n\nFolded display\n\nThe export feature is available.\n\n`[literal](example)`'
      + '\n\nSee https://example.com/legal.')
    expect(page.contentHash).toBe(`sha256:${createHash('sha256').update(page.text).digest('hex')}`)
  })

  it('tries complete HTML for the same candidate when converted text still exceeds the approved bound', async () => {
    const calls: string[] = []
    const saved: string[] = []
    const result = await fetchProductPages([candidate], {
      now: () => '2026-11-06T00:00:00Z',
      web: {
        fetch: async ({ url }) => {
          calls.push(url)
          return { ...fetched, body: { kind: 'text', content: 'Converted text. '.repeat(3_000) } }
        },
        fetchFullText: async ({ url }) => {
          calls.push(url)
          return fetched
        },
      },
      saveText: async (_page, text) => { saved.push(text); return 'store:1' },
    }, undefined, 36_000)
    expect(calls).toEqual([candidate.url, candidate.url])
    expect(saved).toEqual(['Features\nFast search & export.'])
    expect(result.snapshots.items).toMatchObject([{ status: 'available', candidatePageId }])
  })

  it('stops dispatch on cancellation and waits for active fetches without saving their text', async () => {
    const pages = Array.from({ length: 10 }, (_, index) => ({ ...candidate,
      candidatePageId: brandString<CandidatePageId>(`page-${index}`), url: `https://example.com/${index}` }))
    const gates = new Map(pages.map(page => [page.url, Promise.withResolvers<undefined>()]))
    const ninthStarted = Promise.withResolvers<undefined>()
    const abort = new AbortController()
    const started: string[] = []
    const finished: string[] = []
    const saved: string[] = []
    const run = fetchProductPages(pages, {
      now: () => '2026-11-06T00:00:00Z',
      web: { fetch: async ({ url }, signal) => {
        expect(signal).toBe(abort.signal)
        started.push(url)
        if (started.length === 9) ninthStarted.resolve(undefined)
        await gates.get(url)?.promise
        finished.push(url)
        return { ...fetched, url }
      } },
      saveText: async (page) => { saved.push(page.url); return `store:${page.candidatePageId}` },
    }, abort.signal)
    try {
      expect(started).toEqual(pages.slice(0, 8).map(page => page.url))
      // The eighth response frees a slot even while the first seven are still outstanding.
      gates.get(started[7]!)?.resolve(undefined)
      await ninthStarted.promise
      abort.abort()
      for (const gate of gates.values()) gate.resolve(undefined)
      const result = await run
      expect(result.cancelled).toBe(true)
      expect(started).toEqual(pages.slice(0, 9).map(page => page.url))
      expect(finished.toSorted()).toEqual(started.toSorted())
      expect(saved).toEqual([started[7]])
      expect(result.snapshots.items).toMatchObject([
        { candidatePageId: pages[7]?.candidatePageId, status: 'available' },
      ])
      expect(result.snapshots.failures).toEqual([])
    } finally {
      abort.abort()
      for (const gate of gates.values()) gate.resolve(undefined)
      await run
    }
  })

  it('marks the batch failed when no page was saved', async () => {
    const result = await fetchProductPages([candidate], { now: () => '2026-11-06T00:00:00Z',
      web: { fetch: async () => fetched }, saveText: async () => { throw new Error('Storage unavailable') } })
    expect(result.snapshots.status).toBe('failed')
    expect(result.snapshots.items).toMatchObject([{ status: 'failed' }])
    expect(result.snapshots.failures).toMatchObject([{ stage: 'fetch', message: 'Storage unavailable' }])
  })

  it('does not attribute another host to an official page', async () => {
    const result = await fetchProductPages([candidate], { now: () => '2026-11-06T00:00:00Z',
      web: { fetch: async () => ({ ...fetched, url: 'https://unrelated.example/features' }) },
      saveText: async () => { throw new Error('must not save') } })
    expect(result.snapshots.status).toBe('failed')
    expect(result.snapshots.failures[0]?.message).toMatch(/different host/u)
  })

  it('reads a discovered page from the host a redirector sends it to', async () => {
    const result = await fetchProductPages([{ ...candidate, sourceType: 'other' }], { now: () => '2026-11-06T00:00:00Z',
      web: { fetch: async () => ({ ...fetched, url: 'https://publisher.example/features' }) },
      saveText: async () => 'saved:ref' })
    expect(result.snapshots.items).toMatchObject([{ status: 'available', contentRef: 'saved:ref' }])
    expect(result.snapshots.failures).toEqual([])
  })

  it('requires a start hint when an excerpt occurs twice', () => {
    const prepared = prepareProductPage({ ...fetched, body: { kind: 'text', content: 'Same. Same.' } })
    const snapshot: AvailableSourceSnapshot = { schemaVersion: 1,
      sourceSnapshotId: brandString<SourceSnapshotId>('snapshot'), candidatePageId,
      status: 'available', observedAt: '2026-11-06T00:00:00Z', contentRef: 'store:3',
      contentHash: prepared.contentHash }
    const draft = { verbatimExcerpt: 'Same.', sourcedStatement: 'Repeated.', questionIds: [questionId] }
    expect(extractProductPageEvidence(candidate, snapshot, prepared.text, [draft], { name: 'review', version: '1' })
      .rejected).toEqual([{ draftIndex: 0, reason: 'ambiguous_excerpt' }])
    expect(extractProductPageEvidence(candidate, snapshot, prepared.text, [{ ...draft, startHint: 6 }],
      { name: 'review', version: '1' }).evidence[0]?.locator).toEqual({ kind: 'text_range', start: 6, end: 11 })
  })

  it('locates excerpts on physical PDF pages and rejects excerpts crossing a page boundary', () => {
    const text = '\fExample manual.\f\fExample costs $10.'
    const snapshot: AvailableSourceSnapshot = { schemaVersion: 1, sourceSnapshotId: brandString<SourceSnapshotId>('pdf'),
      candidatePageId, status: 'available', observedAt: '2026-11-06T00:00:00Z', contentRef: 'store:pdf',
      contentHash: `sha256:${createHash('sha256').update(text).digest('hex')}` }
    const result = extractProductPageEvidence(candidate, snapshot, text, [
      { verbatimExcerpt: 'Example costs $10.', sourcedStatement: 'Example costs $10.', questionIds: [questionId] },
      { verbatimExcerpt: 'manual.\f\fExample', sourcedStatement: 'Cross-page text.', questionIds: [questionId] },
    ], { name: 'review', version: '1' })
    expect(result.evidence[0]?.locator).toEqual({ kind: 'text_range', start: text.indexOf('Example costs'), end: text.length, pdfPage: 3 })
    expect(result.rejected).toEqual([{ draftIndex: 1, reason: 'crosses_pdf_page' }])
  })
})
