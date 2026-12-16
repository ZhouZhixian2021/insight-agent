import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import { assert, expect, it, vi } from 'vitest'
import { productPlanFromApproval, runApprovedProductInvestigation, type ProductInvestigationAdapters } from '../src/index.ts'
import { writeProductHtml } from '../src/html-report.ts'
import { htmlWritingRequest } from '../src/html-writing.ts'
import { readReviewedProductPage } from '../src/page-summary.ts'

const apple = 'https://developer.apple.com'
const agendaUrl = apple + '/news/?id=0ofaehl4'
const currentUrl = apple + '/videos/play/wwdc2024/10136/'
const baselineUrl = apple + '/videos/play/wwdc2022/110351/'
const workshopSessionUrl = apple + '/videos/play/wwdc2024/10169/'
const workshopUrl = workshopSessionUrl + '?time=665'
const embeddedUrl = apple + '/videos/play/wwdc2024/10197/'

// Condensed fixtures from the Apple session guide and timestamped transcripts.
const pages = [
  { url: agendaUrl, title: 'WWDC24 Swift guide', kind: '本届议程',
    text: 'WWDC24 的 Swift 议程列有语言更新、迁移实践和嵌入式 Swift 三场演讲。' },
  { url: currentUrl, title: 'What’s new in Swift — WWDC24', kind: '本届原始材料',
    text: '26:51 启用 Swift 6 语言模式后，数据竞争诊断默认为编译错误。' },
  { url: baselineUrl, title: 'Eliminate data races using Swift Concurrency — WWDC22', kind: '比较基线',
    text: '26:55 完整并发检查接近计划中的 Swift 6 语义，团队可逐步提高检查级别。' },
  { url: workshopUrl, title: 'Migrate your app to Swift 6 — WWDC24', kind: '本届原始材料',
    text: '11:05 演示如何在现有应用的手表扩展上启用完整并发检查。' },
] as const

const agendaHtml = '<html><head><title>WWDC24 Swift guide</title></head><body><main>'
  + '<h1>WWDC24 Swift guide</h1><article><h2><a href="' + embeddedUrl + '">Go small with Embedded Swift</a></h2></article>'
  + '<article><h2><a href="' + currentUrl + '">What’s new in Swift</a></h2></article>'
  + '<article><h2><a href="' + workshopSessionUrl + '">Migrate your app to Swift 6</a></h2></article>'
  + '</main></body></html>'

it.each([false, true])('delivers WWDC24 with its agenda, baseline and actual transcript URL (language fallback: %s)', async (fallback) => {
  const linked = fallback ? currentUrl.replace('/videos/', '/fr/videos/') : currentUrl
  const conference = { edition: '2024', agendaUrl }
  const payload = { schemaVersion: 2, product: { name: 'WWDC', developer: 'Apple' }, conference,
    scope: 'WWDC24 Swift 分会场的议题与可查变化',
    questions: ['Swift 分会场有哪些议题？', 'Swift 6 并发检查有哪些可核实的变化？'],
    searchQueries: [['WWDC24 Swift guide'], ['WWDC24 Swift 6 migration', 'WWDC22 Swift concurrency']],
    limits: { maximumCandidatePages: 6 } }
  const markdown = ['# WWDC24 会议调查计划', '```product-insight-plan-json', JSON.stringify(payload), '```'].join('\n')
  const events = [
    { type: 'tool/call', time: 1, data: { name: 'exit_plan_mode', callId: 'wwdc-review',
      arguments: JSON.stringify({ plan: markdown }) } },
    { type: 'tool/result', time: 2, data: { message: { toolCallId: 'wwdc-review', isError: false }, meta: { approved: true } } },
  ] as SessionEvent[]
  const input = { sessionId: 'wwdc24', events, maxResultsPerQuery: 5, extractionMethod: { name: 'fixture', version: '1' } }
  const { plan } = productPlanFromApproval({ identity: 'wwdc-review', sessionId: input.sessionId, markdown,
    reviewedAt: new Date(2).toISOString() })
  // The user supplies the agenda. The Swift overview is available only through its second session card.
  const search = vi.fn(async () => ({ sources: pages.filter(page => page.url === baselineUrl || page.url === workshopUrl)
    .map(({ url, title }) => ({ url, title })), truncated: false }))
  const captured = new Map<string, string>()
  const delivered = vi.fn<ProductInvestigationAdapters['saveReport']>(async () => 'fixture:wwdc24')
  const adapters: ProductInvestigationAdapters = {
    web: { search, fetch: async ({ url }) => {
      if (fallback && url === linked) return { url, statusCode: 200, truncated: false, body: { kind: 'html',
        content: '<link rel="alternate" hreflang="en" href="' + currentUrl + '"><main>Résumé.</main>' } }
      if (fallback && url === currentUrl) return { url, statusCode: 200, truncated: false, body: { kind: 'html',
        content: '<main><p>Transcript</p><p>' + pages[1].text.repeat(12) + '</p></main>' } }
      const page = pages.find(page => page.url === url)
      if (!page) throw new Error('Unexpected fixture URL: ' + url)
      if (url === agendaUrl) return { url, statusCode: 200, truncated: false, body: { kind: 'html', content: agendaHtml.replace(currentUrl, linked) } }
      return { url, statusCode: 200, truncated: false, body: { kind: 'text', content: page.text } }
    } },
    now: () => '2024-06-15T00:00:00.000Z',
    saveText: async (page, text) => { captured.set(page.url, text); return page.url },
    readText: async url => captured.get(url) ?? '',
    summarizePage: (page, snapshot, text, signal, _images, onFollowUpLinks) => readReviewedProductPage(page, snapshot, text, plan,
      async (phase, _system, user, accept) => {
        const packet = JSON.parse(user) as { linkedMaterials?: { id: string; url: string }[] }
        expect(packet).toMatchObject({ conference })
        if (phase === 'review') return accept('{"checked":[1],"edits":[]}')
        if (page.url === agendaUrl) {
          expect(text).toContain('Go small with Embedded Swift')
          expect(text).toContain('Migrate your app to Swift 6')
          const session = packet.linkedMaterials?.find(link => link.url === linked)
          assert.isDefined(session)
          return accept(JSON.stringify({ paragraphs: ['【本届议程】' + pages[0].text],
            followUpLinks: [{ id: session.id, reason: '核对 Swift 6 语言模式在本届发布的变化。' }] }))
        }
        const fixture = pages.find(entry => entry.url === page.url)
        assert.isDefined(fixture)
        expect(text).toContain(fixture.text)
        return accept('【' + fixture.kind + '】' + fixture.text)
      }, signal, undefined, onFollowUpLinks),
    savePages: async () => {}, saveCheckpoint: async () => {}, saveEvidence: async () => {},
    saveClaims: async () => {}, saveVerification: async () => {},
    proposeEvidence: async () => [], reviewEvidence: async () => [], compareClaim: async () => [],
    writeHtmlReport: async (material, signal) => {
      const request = htmlWritingRequest(material, { fileName: 'fixture.html', format: 'html', content: '' })
      return writeProductHtml(material, request, async (serialized) => {
        const packet = JSON.parse(serialized) as { pageSummaries: { summary: string; source: { sourceId: string; url: string } }[] }
        expect(packet).toMatchObject({ conference })
        for (const page of pages) {
          expect(packet.pageSummaries.find(row => row.source.url === page.url)?.summary).toBe('【' + page.kind + '】' + page.text)
        }
        const cite = (url: string) => {
          const page = packet.pageSummaries.find(row => row.source.url === url)
          assert.isDefined(page)
          return '[[cite:' + page.source.sourceId + ']]'
        }
        const paragraphs = [
          '<p data-finding="agenda">Swift 分会场包括迁移与嵌入式开发，嵌入式场次仅核对议程。' + cite(agendaUrl) + '</p>',
          '<p data-finding="session">26:51 讲者说明，Swift 6 语言模式默认将数据竞争诊断作为编译错误。' + cite(currentUrl) + '</p>',
          '<p data-finding="change">WWDC22 在 26:55 介绍逐级检查，到 WWDC24 已能在 Swift 6 模式中默认启用。'
            + cite(currentUrl) + cite(baselineUrl) + '</p>',
          '<p data-finding="question">如何先迁移应用的手表扩展？先看迁移演示的 11:05。' + cite(workshopUrl) + '</p>',
        ]
        const text = '<!doctype html><html lang="zh-CN"><head><title>WWDC24 Swift</title></head>'
          + '<body><h1>WWDC24 Swift</h1>' + paragraphs.join('') + '<ol data-report-sources></ol></body></html>'
        return { text, error: null }
      }, signal)
    },
    saveReport: delivered,
  }
  await expect(runApprovedProductInvestigation({ ...input, events: events.slice(0, 1) }, adapters)).rejects.toThrow(/approval/u)
  expect(search).not.toHaveBeenCalled()
  expect(captured.size).toBe(0)

  const run = await runApprovedProductInvestigation(input, adapters)
  expect([...captured.keys()].sort(), JSON.stringify(run.discovery.candidates.items.map(({ url, screening }) => ({ url, screening }))))
    .toEqual(pages.map(page => page.url).sort())
  expect(run.run.failures).toEqual([])
  expect(run.discovery.candidates.items.find(page => page.url === currentUrl)).toMatchObject({
    discoveryChannel: 'material-link', followedFrom: [expect.objectContaining({
      candidatePageId: run.discovery.candidates.items.find(page => page.url === agendaUrl)?.candidatePageId,
    })],
  })
  expect(run.delivery.status).toBe('final')
  const delivery = delivered.mock.calls[0]
  assert.isDefined(delivery)
  const [report, html] = delivery
  for (const { url } of pages) expect(html).toContain('href="' + url + '"')
  if (fallback) expect(html).not.toContain('href="' + linked + '"')
  expect(report).toContain('11:05')
  expect(report).toContain('26:55')
})
