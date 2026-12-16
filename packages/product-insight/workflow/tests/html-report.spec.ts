import { expect, it } from 'vitest'
import { inspectProductHtml, productHtmlDraft, writeProductHtml } from '../src/html-report.ts'
import { htmlWritingRequest, productHtmlInstruction } from '../src/html-writing.ts'
import { readProductWritingReference } from '../src/writing-reference.ts'
import type { ProductSynthesisInput } from '../src/report.ts'
import { inspectAuthoredHtml } from '@deepseek-ai/dsh-authored-report'

const url = 'https://example.com/test'
const card = { id: 'I2', pageUrl: url, imageUrl: url + '.png', caption: '测试图', summary: '测试画面', context: '', facts: [],
  dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }
const material: ProductSynthesisInput = { scope: '本轮范围', questions: [{ questionId:'a',question:'价格',evidence:[] }],
  images:[card], pageSummaries:[{ source:{ sourceId:'P1',title:'测试原文',url,sourceType:'official_documentation',observedAt:'2026-11-24T00:00:00Z' },summary:'测得 42 秒。' }] }
const doc = (content: string) => '<!doctype html><html lang="zh-CN"><head><title>自主标题</title><meta name="dsh-unanswered" content="Q1">'
  + '<style>main > p{color:teal}</style></head><body><main><h1>自主标题</h1>' + content
  + '<footer><h2>阅读来源</h2><ol data-report-sources></ol></footer></main></body></html>'

it('keeps conference image captions separate and verifies chapter ends against the same source', async () => {
  const input: ProductSynthesisInput = { ...material, conference: { edition: '2025' },
    pageSummaries: ['【本届原始材料】视频长 20:56，9:44–20:56，另提到 3:33。【原文定位：9:44】',
      '【本届原始材料】1:22 新设计。'].map((summary, i) => ({ summary,
      source: { ...material.pageSummaries![0]!.source, sourceId: 'P' + (i + 1), url: url + '/' + i } })) }
  const caption = '<figure><img data-image="I2" alt="画面"><figcaption data-finding="session">画面[[cite:I2]]</figcaption></figure>'
  const session = '<p data-finding="session">演示。[[cite:P1]]</p>'
  const question = '<p data-finding="question">先读 9:44–20:56 和 1:22。[[cite:P1]][[cite:P2]]</p>'
  const raw = doc(caption + session + question)
  const result = await writeProductHtml(input, '{}', async (_, attempt, __, validate) => {
    expect(attempt).toBe(1)
    expect(validate(raw)).toEqual([])
    return { text: raw, error: null }
  })
  expect(result.html).toContain('画面')
  for (const bad of [raw.replace(session, ''), raw.replace('[[cite:P2]]', ''), raw.replace('1:22', '3:33'),
    raw.replace('9:44–', ''), raw.replace('20:56', '20:57'), raw.replace('9:44–', '1:22–'),
    raw.replace('[[cite:P1]]', '[[cite:I2]]'), raw.replace('I2]]', 'I999]]')]) {
    expect(inspectProductHtml(bad, input).report).toBeUndefined()
  }
})

it('requires the cited conference evidence roles and requests an edition-specific revision', async () => {
  const notes = ['【本届议程】并发分会场安排了迁移演讲。', '【本届原始材料】讲者在 11:05 演示了逐模块迁移。', '【比较基线】上届文档要求自愿开启检查。']
  const input: ProductSynthesisInput = { scope: '大会复盘', conference: { edition: '2024' }, questions: [],
    pageSummaries: notes.map((summary, i) => ({ summary, source: { ...material.pageSummaries![0]!.source,
      sourceId: `P${i + 1}`, url: `${url}/${i + 1}` } })) }
  const overview = '<p data-finding="agenda">并发分会场讨论迁移。[[cite:P1]]</p>'
  const question = '<p data-finding="question">如何从一个模块开始？先看 11 分 5 秒处的迁移演示。[[cite:P2]]</p>'
  const change = '<p data-finding="change">上届文档与本届示例给出了不同的迁移起点。[[cite:P2]][[cite:P3]]</p>'
  const valid = doc(overview + question + change)
  const noBaseline = valid.replace('[[cite:P3]]', '')
  const packet = htmlWritingRequest(input)
  expect(JSON.parse(packet)).toMatchObject({ conference: { edition: '2024' }, conferenceCitationRoles: {
    agenda: ['P1'], session: ['P2'], baseline: ['P3'], context: [],
  } })
  expect(JSON.parse(packet)).not.toHaveProperty('styleReference')
  expect(productHtmlInstruction('conference')).toContain('<tr data-finding="agenda">')
  expect(productHtmlInstruction('conference')).toContain('不能写成 data-finding="baseline"')
  const reason = (html: string) => {
    const inspection = inspectProductHtml(html, input)
    return inspection.problem ?? inspection.issues.map(issue => issue.reason).join(' ')
  }
  expect(reason(noBaseline)).toContain('可比基线')
  for (const unverified of ['11:06', '第 9 页']) {
    expect(reason(valid.replace('11 分 5 秒', unverified))).toContain('页码或视频时间点')
  }
  expect(reason(doc(overview + question + change + '<p data-finding="change">首次实现。</p>'))).toContain('缺少对应的来源')
  expect(reason(doc(overview + change))).toContain('问题')
  expect(reason(valid.replace('data-finding="change"', 'data-finding="context"'))).toContain('背景')
  expect(reason(valid.replace('data-finding="change"', 'data-finding="baseline"'))).toContain('baseline 是比较基线的来源角色')
  const tableIssue = inspectProductHtml(doc(overview + question + change
    + '<table><tr><td>并发场次。[[cite:P1]]</td></tr></table>'), input).issues
  expect(tableIssue).toHaveLength(1)
  expect(tableIssue[0]?.original).toContain('<tr>')
  expect(tableIssue[0]?.reason).toContain('表格行')
  expect(reason(valid.replace('[[cite:P2]]</p>', '[[cite:P1]]</p>'))).toContain('原始材料')
  const result = await writeProductHtml(input, packet, async (request, attempt, correction, validate) => {
    if (attempt === 1) return { text: noBaseline, error: validate(noBaseline).length ? 'invalid_output' : null }
    expect(correction).toBe(true)
    const retry = JSON.parse(request) as { instructions: string; repair: [{ id: string; reason: string; original: string }] }
    expect(retry.instructions).toContain('sources[].ids 的完整编号')
    expect(retry.instructions).toContain('data-finding 只允许 agenda、session、change、question、context')
    expect(retry.instructions).toContain('baseline=P3')
    expect(retry.repair).toHaveLength(1)
    expect(retry.repair[0]?.reason).toContain('可比基线')
    expect(retry.repair[0]?.original).toContain('上届文档')
    const text = JSON.stringify([{ id: retry.repair[0]!.id, html: change.replace('[[cite:P3]]', '[[cite:3]]') }])
    expect(validate(text)).toEqual([])
    return { text, error: null }
  })
  expect(result.markdown).toContain('如何从一个模块开始')
  expect(result.html).not.toContain('data-finding')
  expect(result.html).toContain(url + '/3')
})

it('keeps non-conference citation and table repair behavior unchanged', () => {
  const ordinary = doc('<p data-finding="session">普通产品报告。[[cite:P1]]</p>')
  expect(inspectProductHtml(ordinary, material).report).toBeDefined()
  const badCaption = doc('<p>已核对。[[cite:P1]]</p><table><caption>标题。[[cite:P9]]</caption><tr><td>正文</td></tr></table>')
  const productIssues = inspectProductHtml(badCaption, material).issues
  expect(productIssues).toHaveLength(1)
  expect(productIssues[0]?.original).toContain('<caption>')
  expect(productIssues[0]?.original).not.toMatch(/^<caption|^<tr/u)
  const academicLike = inspectAuthoredHtml(badCaption, { catalog: new Map([['P1', { url, title: '已读材料' }]]),
    questions: [], bindEvidence: true })
  expect(academicLike.issues.map(issue => issue.original)).toEqual(productIssues.map(issue => issue.original))
})

it('discloses agenda-only coverage and keeps reviewed notes usable when conference writing fails', () => {
  const agenda = { ...material.pageSummaries![0]!, summary: '【本届议程】列有数据分会场。' }
  const input: ProductSynthesisInput = { scope: '大会复盘', questions: [], conference: { edition: '2024' }, pageSummaries: [agenda] }
  const body = '<p data-finding="agenda">本届列有数据分会场。[[cite:P1]]</p>'
  const overview = inspectProductHtml(doc(body), input).report!
  expect(overview.markdown).toContain('缺少经核对的本届演讲')
  expect(overview.markdown).toContain('缺少可比的往届资料')
  expect(inspectProductHtml(doc(body.replace('"agenda"', '"session"')), input).report).toBeUndefined()
  const draft = productHtmlDraft('大会', input)
  expect(draft.markdown).toContain('列有数据分会场')
  expect(draft.markdown).toContain('缺少经核对的本届演讲')
})

it('binds citations and originals to the supplied materials inside the authored layout', async () => {
  const reference = await readProductWritingReference()
  const request = JSON.parse(htmlWritingRequest(material,reference)) as { styleReference: unknown; images: [{ dataUrl?: string }] }
  expect(request.styleReference).toEqual(reference)
  expect(request.images[0].dataUrl).toBeUndefined()
  const view = inspectProductHtml(doc('<p>用时 42 秒。[[cite:P1]][[cite:I2]]</p><figure><img data-image="I2" alt="测试图"></figure>'),material).report!
  expect(view.html).toContain('main > p{color:teal}')
  expect(view.html).toContain('src="' + card.dataUrl + '"')
  expect(view.html).toMatch(/秒<sup[^>]+><a[^>]+>\[1\]<\/a><\/sup>。/u)
  expect(view.html.match(/<li>/gu)).toHaveLength(1)
  expect(view.html).not.toMatch(/调查问题覆盖情况|dsh-unanswered|未达标原因|\[\[cite:/u)
  expect(view.markdown).toContain('# 自主标题')
  expect(view.markdown).toContain('42 秒')
  expect(view.unanswered).toEqual(['a'])
})

it('adds unread-page coverage to the finished HTML and Markdown without citing unread text', async () => {
  const input: ProductSynthesisInput = { ...material, coverage: { selectedPages: 2, pagesRead: 1,
    pagesUnread: 1, unreadReasons: [{ title: '会议议程', reason: 'HTTP 403，访问受限' }] } }
  const reference = await readProductWritingReference()
  expect(JSON.parse(htmlWritingRequest(input, reference))).toMatchObject({ coverage: {
    selectedPages: 2, pagesRead: 1, pagesUnread: 1 } })
  const report = inspectProductHtml(doc('<p>已读资料。[[cite:P1]]</p>'), input).report!
  expect(report.html).toContain('成功读取正文 1 页，未读到 1 页')
  expect(report.markdown).toContain('会议议程：HTTP 403，访问受限')
  expect(report.html).not.toContain('href="https://example.com/unread"')
})

it('keeps observed paper and website links accessible without treating them as evidence', async () => {
  const paper = { id: 'L1', kind: 'paper' as const, label: 'QueryFormer', url: 'https://arxiv.org/abs/2609.16548',
    context: '获奖团队论文', mentionedBy: ['P1'], status: 'unread' as const }
  const official = { ...paper, kind: 'official' as const, id: 'L2', label: '大赛主页', url: 'https://algo.qq.com/#intro' }
  const input = { ...material, userRequest: '尤其想了解冠军技术', readingLinks: [paper, official] }
  const request = JSON.parse(htmlWritingRequest(input, await readProductWritingReference())) as {
    userRequest: string
    readingLinks: unknown[]
  }
  expect(request.userRequest).toBe(input.userRequest)
  expect(request.readingLinks).toEqual([paper, official])
  const { html, markdown } = inspectProductHtml(doc('<p>验证集结果。[[cite:P1]] <a data-reading="L1"></a></p>'), input).report!
  expect(html.match(/<sup class="dsh-cite">/gu)).toHaveLength(1)
  expect(html.match(/href="https:\/\/arxiv.org\/abs\/2609.16548"/gu)).toHaveLength(1)
  expect(markdown).toContain('[QueryFormer（论文 · 本轮未读）](<https://arxiv.org/abs/2609.16548>)')
  expect(html).not.toContain(official.url)
  expect(markdown).not.toContain(official.url)
  expect(inspectProductHtml(doc('<p>只有延伸阅读。<a data-reading="L1"></a></p>'), input).report).toBeUndefined()
  for (const wrong of ['[[cite:L1]]', '<a data-reading="L99"></a>', '<a href="' + paper.url + '">[9]</a>']) {
    expect(inspectProductHtml(doc('<p>结论。[[cite:P1]]' + wrong + '</p>'), input).issues).toHaveLength(1)
  }
})

it('cites a reviewed original directly and separates failed follow-ups from the initial page count', () => {
  const original = { ...material.pageSummaries![0]!.source, sourceId: 'P2', title: '方法与实验', url: url + '/paper' }
  const missing = { id: 'L1', kind: 'document' as const, label: '实验补充', url: url + '/appendix',
    context: '附录', mentionedBy: ['P1'], status: 'fetch_failed' as const }
  const input: ProductSynthesisInput = { ...material, readingLinks: [missing],
    pageSummaries: [...material.pageSummaries!, { source: original, summary: '原论文记录 42 秒。' }],
    coverage: { selectedPages: 1, pagesRead: 1, pagesUnread: 0, unreadReasons: [],
      followUps: { selectedPages: 2, pagesRead: 1, pagesUnread: 1, unreadReasons: [{ title: '实验补充', reason: 'HTTP 403' }] } } }
  const { html, markdown } = inspectProductHtml(doc('<p>实验用时 42 秒。[[cite:P2]] <a data-reading="L1"></a></p>'), input).report!
  expect(html).toContain('href="' + original.url + '"')
  expect(markdown).toContain('首轮入选 1 页')
  expect(markdown).toContain('另跟进原始资料 2 份，取得正文 1 份，未读到 1 份')
  expect(markdown).toContain('实验补充（资料 · 本轮未取得正文）')
  expect(inspectProductHtml(doc('<p>实验结果。[[cite:L1]]</p>'), input).issues).toHaveLength(1)
})

it('sorts each sentence’s citations by their bibliography numbers and links duplicate aliases once', () => {
  const sources = Array.from({ length: 11 }, (_, i) => ({
    sourceId: 'P' + String(11 - i), title: '来源 ' + String(i + 1), url: url + '/' + String(i + 1),
    sourceType: 'official_documentation' as const, observedAt: '2026-11-24T00:00:00Z',
  }))
  const input: ProductSynthesisInput = { scope: '', questions: [], sources, images: [{ ...card, pageUrl: url + '/2' }] }
  const firstMentions = sources.map(source => '<p>材料。[[cite:' + source.sourceId + ']]</p>').join('')
  const raw = doc(firstMentions + '<p>发售安排。[[cite:P6]][[cite:I2,P1,P10]]</p>')
  const { html } = inspectProductHtml(raw, input).report!
  const paragraph = /<p>发售安(.*?)<\/p>/u.exec(html)?.[1] ?? ''
  expect(paragraph).toMatch(/^<span class="dsh-cited-end">排<sup.*<\/sup>。<\/span>$/u)
  expect([...paragraph.matchAll(/href="([^"]+)"[^>]*>\[(\d+)\]<\/a>/gu)].map(([, href, n]) => [href, n]))
    .toEqual([[url + '/2', '2'], [url + '/6', '6'], [url + '/11', '11']])
  expect([...html.matchAll(/<li><a href="([^"]+)"/gu)].map(([, href]) => href)).toEqual(sources.map(source => source.url))
  expect(html).toContain('来源 2</a>（图 I2）')
})

it('binds numbered bibliography links to captured webpages and preserves chapter navigation', () => {
  const raw = doc('<nav><a href="#chapter">[1]</a></nav><section id="chapter"><p>结论<sup><a href="#s7">[7]</a></sup>。'
    + '图示<a href="#sources">[[cite:I2]]</a>。</p><table><tr><td>条件<a href="' + url + '">[7]</a></td></tr></table></section>'
    + '<ol data-report-sources><li id="s7"><a href="' + url + '">本轮网页</a></li></ol>')
  const { html, markdown } = inspectProductHtml(raw, material).report!
  expect(html).toContain('<nav><a href="#chapter">[1]</a></nav>')
  const citation = '<sup class="dsh-cite"><a href="' + url + '" target="_blank" rel="noopener noreferrer">[1]</a></sup>'
  expect(html.split(citation)).toHaveLength(4)
  expect(html).not.toMatch(/href="#s7"|href="#sources"|<sup><sup|\[7\]/u)
  expect(markdown.match(/\[\\\[1\\\]\]\(<https:\/\/example\.com\/test>\)/gu)).toHaveLength(3)
  const bad = raw.replace('<a href="' + url + '">本轮网页', '<a href="https://unobserved.test/">样稿网页')
  const rejected = inspectProductHtml(bad, material)
  expect(rejected.report).toBeUndefined()
  expect(rejected.issues.map(i => i.original)).toEqual([expect.stringContaining('结论')])
})

it('links bracketed source labels to their originals and lists only cited pages, including figure sources', () => {
  const first = material.pageSummaries![0]!.source
  const second = { ...first, sourceId: 'P2', title: '第二篇原文', url: url + '/second' }
  const unused = { ...first, sourceId: 'P3', title: '未引用的网页', url: url + '/unused' }
  const input = { ...material, sources: [second, unused] }
  const raw = doc('<nav><a href="#chapter">[P3]</a></nav><section id="chapter">'
    + '<p>跑分<a href="#sources" class="ref">[P2]</a>。<code>[P3]</code></p>'
    + '<table><tr><td>对照<sup><a href="#sources">[P1，P2]</a></sup></td></tr></table>'
    + '<figure><img data-image="I2"><figcaption>热像[I2]。</figcaption></figure></section>')
  const { html, markdown } = inspectProductHtml(raw, input).report!
  const citations = [...html.matchAll(/<sup class="dsh-cite"><a href="([^"]+)"[^>]*>\[(\d+)\]/gu)]
  expect(citations.map(([, href, number]) => [href, number])).toEqual([
    [second.url, '1'], [second.url, '1'], [url, '2'], [url, '2'], [url, '2'],
  ])
  expect([...html.matchAll(/<li><a href="([^"]+)"/gu)].map(([, href]) => href)).toEqual([second.url, url])
  expect(html).toContain('<nav><a href="#chapter">[P3]</a></nav>')
  expect(html).toContain('<code>[P3]</code>')
  expect(html).not.toContain('href="#sources"')
  expect(markdown).toContain('[\\[1\\]](<' + second.url + '>)')
  const invalid = inspectProductHtml(raw.replace('[P2]</a>', '[P99]</a>'), input)
  expect(invalid.report).toBeUndefined()
  expect(invalid.issues).toHaveLength(1)
  expect(invalid.issues[0]?.reason).toContain('P99')
})

it('repairs a disagreement between a material number and its external link using both source summaries', async () => {
  const spec = material.pageSummaries![0]!
  const benchmark = { source: { ...spec.source, sourceId: 'P2', title: '独立测量', url: 'https://lab.test/result' },
    summary: 'Geekbench 单核实测为 4200 分。' }
  const input = { ...material, pageSummaries: [spec, benchmark] }
  const href = 'https://www.bing.com/news/apiclick.aspx?url=' + encodeURIComponent(benchmark.source.url + '?utm_source=rss#scores')
  const paragraph = (label: string) => '<p>单核为 4200 分。<a href="' + href + '"><sup>' + label + '</sup></a></p>'
  const raw = doc('<p>测试环境记录。</p>' + paragraph('[P1]'))
  const inspection = inspectProductHtml(raw, input)
  expect(inspection.report).toBeUndefined()
  expect(inspection.issues.map(unit => unit.original)).toEqual([paragraph('[P1]')])
  expect(inspection.issues[0]?.reason).toMatch(/P1.*P2/u)
  const unknown = inspectProductHtml(raw.replace(href, 'https://unlisted.test/page'), input)
  expect(unknown.issues[0]?.reason).toContain('未收录网址')
  expect(inspectProductHtml(doc(paragraph('[P2]').replace(href, benchmark.source.url + '?model=M5')), input).report).toBeUndefined()
  const report = await writeProductHtml(input, '{}', async (request, attempt, _repair, validate) => {
    if (attempt === 1) return { text: raw, error: 'invalid_output' }
    const packet = JSON.parse(request) as { repair: { id: string }[]; sources: { material: { summary: string } }[] }
    expect(packet.sources.map(row => row.material.summary)).toEqual(expect.arrayContaining([spec.summary, benchmark.summary]))
    const edit = JSON.stringify([{ id: packet.repair[0]!.id, html: paragraph('[P2]') }])
    expect(validate(edit)).toEqual([])
    return { text: edit, error: null }
  })
  expect(report.html).toContain('<p>测试环境记录。</p>')
  expect(report.html.split('href="' + benchmark.source.url + '"')).toHaveLength(3)
  expect(report.markdown.split('](<' + benchmark.source.url + '>)')).toHaveLength(3)
  expect(report.html).not.toContain('href="' + spec.source.url + '"')
})

it('checks bracketed IDs in fragment repairs against the sources supplied for that edit', async () => {
  const note = material.pageSummaries![0]!
  const unused = { source: { ...note.source, sourceId: 'P8', title: '其他材料', url: url + '/unused' }, summary: '附加材料。' }
  const input = { ...material, pageSummaries: [note, unused] }
  const raw = doc('<p>测得 42 秒。<a href="#sources">[P1]</a><a href="#sources">[P99]</a></p>')
  const result = await writeProductHtml(input, '{}', async (request, attempt, _repair, validate) => {
    if (attempt === 1) return { text: raw, error: validate(raw).length ? 'invalid_output' : null }
    const packet = JSON.parse(request) as { repair: { id: string }[]; sources: { ids: string[] }[] }
    expect(packet.sources.flatMap(s => s.ids)).not.toContain('P8')
    const replacement = (label: string) => JSON.stringify([{ id: packet.repair[0]!.id, html: '<p>用时 42 秒。<a href="#sources">' + label + '</a></p>' }])
    expect(validate(replacement('&#91;P8&#93;'))).not.toEqual([])
    const corrected = replacement('[P1]')
    expect(validate(corrected)).toEqual([])
    return { text: corrected, error: null }
  })
  expect(result.html).toContain('href="' + url + '"')
  expect(result.html).not.toContain(unused.source.url)
})

it('accepts one complete document inside prose and fences while rejecting ambiguous or incomplete replies', async () => {
  const complete = doc('<p>首稿。[[cite:P1]]</p><img data-image="I2"><!-- </html> -->')
  const wrapped = ['这是报告。', '```html', complete, '```', '生成完成。'].join('\n')
  const report = await writeProductHtml(material, '{}', async (_request, attempt, _repair, check) => {
    expect(attempt).toBe(1)
    expect(check(wrapped)).toEqual([])
    return { text: wrapped, error: null }
  })
  expect(report.html).toBe(inspectProductHtml(complete, material).report?.html)
  for (const bad of [complete + complete, complete.slice(0,-7), '<script>' + complete + '</script>']) {
    expect(inspectProductHtml(bad, material).report).toBeUndefined()
  }
})

it('changes only the rejected HTML unit inside a wrapped draft and keeps previously supported prose', async () => {
  const authored = '为您生成以下文档。\n```html\n' + doc('<p>第一段。[[cite:P1]]</p><p>第二段。[[cite:P9]]</p>') + '\n```'
  const report = await writeProductHtml(material,'{}',async (request, attempt, repair, validate) => {
    if (attempt === 1) return { text:authored,error:validate(authored).length ? 'invalid_output' : null }
    expect(repair).toBe(true)
    const packet = JSON.parse(request) as {
      instructions: string
      repair: [{ id: string; original: string; context: string[] }]
      sources: { ids: string[] }[]
    }
    expect(packet).not.toHaveProperty('styleReference')
    expect(packet.instructions).toBeTypeOf('string')
    expect(packet.instructions).not.toContain('本轮来源角色')
    expect(packet.instructions).not.toContain('会议报告')
    expect(packet.repair[0].context.join(' ')).toContain('第一段')
    expect(packet.sources.some(s => s.ids.includes('P1'))).toBe(true)
    const { repair: unit } = packet
    expect(unit).toHaveLength(1)
    expect(unit[0].original).toContain('第二段')
    const text = JSON.stringify([{ id:unit[0].id,html:'<p>修订段。[[cite:P1]]</p>' }])
    expect(validate(text)).toEqual([])
    return { text,error:null }
  })
  expect(report.markdown).toContain('第一段')
  expect(report.markdown).toContain('修订段')
  expect(report.markdown).not.toContain('第二段')
})
