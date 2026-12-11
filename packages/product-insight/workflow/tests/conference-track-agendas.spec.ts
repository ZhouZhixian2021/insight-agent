import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import { assert, expect, it, vi } from 'vitest'
import { productPlanFromApproval, runApprovedProductInvestigation, type ProductInvestigationAdapters,
  type ProductInvestigationCheckpoint } from '../src/index.ts'
import { readReviewedProductPage } from '../src/page-summary.ts'
import { writeProductHtml } from '../src/html-report.ts'
import { htmlWritingRequest } from '../src/html-writing.ts'

it('reads representative talks from separate track indexes, stops at originals and restores the reviewed programme', async () => {
  const origin = 'https://conference.example.org/2025/'
  const agendaUrl = origin + 'agenda'
  const catalogue = {
    agenda: { role: '本届议程', note: '本届总议程列有运行时与开发工具两个分会场。', links: ['runtime', 'tooling', 'announcement'] },
    runtime: { role: '局部议程', note: '运行时分会场安排了一场内存分析演示。', links: ['memory'] },
    tooling: { role: '局部议程', note: '开发工具分会场安排了一场构建诊断演示。', links: ['build'] },
    announcement: { role: '本届原始材料', note: '开幕公告介绍了资料的获取方式。', links: ['outside'] },
    memory: { role: '本届原始材料', note: '讲者演示了如何定位持续增长的缓存。', links: ['outside'] },
    build: { role: '本届原始材料', note: '演示从构建日志定位依赖解析的耗时。', links: ['outside'] },
  } satisfies Record<string, { role: string; note: string; links: string[] }>
  const rows = new Map(Object.entries(catalogue).map(([key, row]) => [origin + key, row]))
  const payload = { schemaVersion: 2, product: { name: 'Example Conference', developer: 'Example' },
    conference: { edition: '2025', agendaUrl }, scope: '整届会议的主线与代表场次',
    questions: ['这届大会有哪些主线？', '哪些演示值得深入阅读？'],
    searchQueries: [['Example Conference 2025 agenda'], ['Example Conference 2025 developer talks']] }
  const markdown = ['# 会议调查计划', '```product-insight-plan-json', JSON.stringify(payload), '```'].join('\n')
  const sessionId = 'whole-conference', identity = 'conference-approval'
  const events = [
    { type: 'tool/call', time: 1, data: { name: 'exit_plan_mode', callId: identity, arguments: JSON.stringify({ plan: markdown }) } },
    { type: 'tool/result', time: 2, data: { message: { toolCallId: identity, isError: false }, meta: { approved: true } } },
  ] as SessionEvent[]
  const { plan } = productPlanFromApproval({ sessionId, identity, markdown, reviewedAt: new Date(2).toISOString() })
  const input = { sessionId, events, maxResultsPerQuery: 4, extractionMethod: { name: 'fixture', version: '1' } }
  const fetched: string[] = []
  const saved = new Map<string, string>()
  let checkpoint: ProductInvestigationCheckpoint | undefined
  const deliver = vi.fn<ProductInvestigationAdapters['saveReport']>(async () => 'fixture:programme')
  const adapters: ProductInvestigationAdapters = {
    now: () => '2025-11-01T00:00:00.000Z',
    web: { search: async () => ({ sources: [], truncated: false }), fetch: async ({ url }) => {
      fetched.push(url)
      const row = rows.get(url)
      assert.isDefined(row, url)
      const cards = row.links.map(link => '<article><h2><a href="' + origin + link + '">' + link + '</a></h2></article>')
      return { url, statusCode: 200, truncated: false, body: { kind: 'html',
        content: '<html><body><main><h1>Example Conference 2025</h1><p>' + row.note + '</p>' + cards.join('') + '</main></body></html>' } }
    } },
    saveText: async (page, text) => { saved.set(page.url, text); return page.url },
    readText: async ref => saved.get(ref) ?? '',
    summarizePage: (page, snapshot, text, signal, _images, select) => readReviewedProductPage(page, snapshot, text, plan,
      async (phase, _system, user, accept) => {
        if (phase === 'review') return accept('{"checked":[1],"edits":[]}')
        const row = rows.get(page.url)
        assert.isDefined(row)
        expect(text).toContain(row.note)
        const request = JSON.parse(user) as { linkedMaterials?: { id: string }[] }
        return accept(JSON.stringify({ paragraphs: ['【' + row.role + '】' + row.note],
          followUpLinks: (request.linkedMaterials ?? []).map(link => ({ id: link.id, reason: '核对该分会场的场次与演示内容' })) }))
      }, signal, undefined, select),
    savePages: async () => {}, saveCheckpoint: async (value) => { checkpoint = value },
    saveEvidence: async () => {}, saveClaims: async () => {}, saveVerification: async () => {},
    proposeEvidence: async () => [], reviewEvidence: async () => [], compareClaim: async () => [],
    writeHtmlReport: (material, signal) => writeProductHtml(material, htmlWritingRequest(material), async () => {
      const cite = (key: string) => {
        const note = material.pageSummaries?.find(item => item.source.url === origin + key)
        assert.isDefined(note, key)
        return '[[cite:' + note.source.sourceId + ']]'
      }
      expect(material.readingLinks?.map(link => link.url)).toEqual(expect.arrayContaining([origin + 'memory', origin + 'build']))
      const text = '<!doctype html><html><head><title>Example Conference 2025</title></head><body><h1>整会复盘</h1>'
        + '<p data-finding="agenda">' + catalogue.agenda.note + cite('agenda') + '</p>'
        + '<p data-finding="session">' + catalogue.memory.note + cite('memory') + catalogue.build.note + cite('build') + '</p>'
        + '<p data-finding="question">如何识别依赖解析耗时？先看构建诊断演示。' + cite('build') + '</p>'
        + '<ol data-report-sources></ol></body></html>'
      return { text, error: null }
    }, signal),
    saveReport: deliver,
  }
  const result = await runApprovedProductInvestigation(input, adapters)
  expect(fetched.sort()).toEqual([...rows.keys()].sort())
  expect(result.delivery.status, result.delivery.reasons.join(' / ') + JSON.stringify(result.run.failures)).toBe('final')
  expect(deliver.mock.calls[0]?.[1]).toContain(origin + 'build')
  assert.isDefined(checkpoint)
  const recovered = await runApprovedProductInvestigation({ ...input, checkpoint }, adapters)
  expect(recovered.delivery.status).toBe('final')
  expect(fetched).toHaveLength(rows.size)
})
