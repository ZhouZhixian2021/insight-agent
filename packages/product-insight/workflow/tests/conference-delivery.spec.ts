import { expect, it, vi } from 'vitest'
import { productPlanFromApproval, runProductInvestigation, type ProductInvestigationAdapters } from '../src/index.ts'
import { inspectProductHtml } from '../src/html-report.ts'
import type { ProductSynthesisInput } from '../src/report.ts'

const agendaUrl = 'https://conference.example.org/2024/agenda'
const questions = ['本届大会安排了哪些主线？', '各分会场演示了哪些工具？']
const { product, plan } = productPlanFromApproval({ identity: 'edition-review', sessionId: 'conference-review',
  reviewedAt: '2024-07-02T00:00:00Z', markdown: ['# 调查计划', '```product-insight-plan-json',
    JSON.stringify({ schemaVersion: 2, product: { name: '工程大会', developer: '工程大会组委会' },
      conference: { edition: '2024', agendaUrl }, scope: '复盘整届工程大会的议程与演示', questions,
      searchQueries: [['工程大会 2024 议程'], ['工程大会 2024 工具演示']] }), '```'].join('\n') })

const agenda = '【本届议程】正式日程列有系统、工具两条主线。'
const track = '【局部议程】工具分会场列有工具演示，仅覆盖一个分会场。'
const session = '【本届原始材料】讲者演示了编译器的检查功能。'
const baseline = '【比较基线】上届大会介绍了编译器的早期版本。'
const context = '【其他材料】媒体转述了一次未注明届次的工具演示。'
const agendaPassage = '<p data-finding="agenda">本届设有工具分会场。[[cite:P1]]</p>'
const sessionPassages = '<p data-finding="session">讲者演示了编译检查。[[cite:P1]]</p>'
  + '<p data-finding="question">如何配置编译检查？先读工具演示。[[cite:P1]]</p>'

async function investigate(paragraphs: readonly string[], body = '', options: { unanswered?: boolean; cancel?: AbortController } = {}) {
  const write = vi.fn(async (material: ProductSynthesisInput) => {
    options.cancel?.abort()
    const html = '<!doctype html><html><head><title>工程大会</title>'
      + (options.unanswered ? '<meta name="dsh-unanswered" content="Q2">' : '')
      + '</head><body><h1>工程大会</h1>' + body + '<ol data-report-sources></ol></body></html>'
    const result = inspectProductHtml(html, material)
    if (!result.report) throw new Error(result.problem ?? 'Fixture citation did not bind')
    return result.report
  })
  const save = vi.fn<ProductInvestigationAdapters['saveReport']>(async () => 'saved:conference')
  const checkpoints = vi.fn<ProductInvestigationAdapters['saveCheckpoint']>(async () => {})
  const adapters: ProductInvestigationAdapters = {
    now: () => '2024-07-02T00:00:00Z',
    web: { search: async () => ({ sources: [], truncated: false }),
      fetch: async ({ url }) => ({ url, statusCode: 200, truncated: false,
        body: { kind: 'text', content: '工程大会 2024 年大会资料。' + paragraphs.join('\n') } }) },
    saveText: async (_page, text) => text, readText: async ref => ref,
    summarizePage: async (page, snapshot) => ({ candidatePageId: page.candidatePageId, contentHash: snapshot.contentHash,
      sourceSnapshotId: snapshot.sourceSnapshotId, paragraphs }),
    proposeEvidence: async () => [], reviewEvidence: async () => [], compareClaim: async () => [],
    savePages: async () => {}, saveClaims: async () => {}, saveEvidence: async () => {}, saveVerification: async () => {},
    saveCheckpoint: checkpoints, writeHtmlReport: write, saveReport: save,
  }
  const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 3,
    extractionMethod: { name: 'fixture', version: '1' } }, adapters, options.cancel?.signal)
  return { ...result, write, save, checkpoints }
}

it.each([{ notes: [] }, { notes: [context] }, { notes: [baseline, context] }])('ends without calling the writer when edition evidence is absent ($notes)', async ({ notes }) => {
  const result = await investigate(notes)
  expect(result.delivery).toMatchObject({ status: 'blocked', report: null, reasons: [expect.stringContaining('本届官方议程')] })
  expect(result.run).toMatchObject({ state: 'failed', reportId: null })
  expect(result.save).not.toHaveBeenCalled()
  expect(result.write).not.toHaveBeenCalled()
})

it.each([
  { notes: [agenda], content: agendaPassage, missing: '缺少经核对的本届演讲' },
  { notes: [session], content: sessionPassages, missing: '缺少经核对的本届议程' },
  { notes: [track, session], content: agendaPassage + sessionPassages, missing: '只取得覆盖部分场次的本届议程' },
])('delivers a cited draft explaining $missing', async ({ notes, content, missing }) => {
  const result = await investigate(notes, content)
  expect(result.delivery.status).toBe('draft')
  expect(result.run.outcome).toBe('partial_success')
  expect(result.delivery.reasons).toContainEqual(expect.stringContaining(missing))
  expect(result.save).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(missing), expect.stringContaining(missing))
})

it('includes an open approved question in both draft downloads and the investigation result', async () => {
  const result = await investigate([agenda, session], agendaPassage + sessionPassages, { unanswered: true })
  expect(result.delivery.status).toBe('draft')
  expect(result.delivery.reasons).toContainEqual(expect.stringContaining(questions[1]!))
  expect(result.save).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(questions[1]!), expect.stringContaining(questions[1]!))
})

it('delivers a final report with reviewed agenda and session evidence even without a previous edition', async () => {
  const result = await investigate([agenda, session], agendaPassage + sessionPassages)
  expect(result.delivery).toMatchObject({ status: 'final', reasons: [] })
  expect(result.run.outcome).toBe('success')
  expect(result.save).toHaveBeenCalledOnce()
})

it('requires an available reading locator on the question and checks numbered sections against the cited source', async () => {
  const located = [agenda, session + '第 2.3 节说明配置方法。【原文定位：第 2.3 节】']
  const body = agendaPassage + sessionPassages
  const questionAt = (section: string) => body.replace('先读工具演示。', '先读工具演示的 ' + section + '。')
  expect((await investigate(located, body)).delivery.status).toBe('draft')
  expect((await investigate(located, questionAt('§2.4'))).delivery.status).toBe('draft')
  expect((await investigate(located, questionAt('§2.3'))).delivery.status).toBe('final')
})

it('retains checked pages and ends without publishing when the user cancels during writing', async () => {
  const result = await investigate([agenda, session], agendaPassage + sessionPassages, { cancel: new AbortController() })
  expect(result.run).toMatchObject({ state: 'cancelled', reportId: null })
  expect(result.delivery).toMatchObject({ status: 'blocked', reasons: [expect.stringContaining('取消')] })
  expect(result.checkpoints).toHaveBeenCalled()
  expect(result.save).not.toHaveBeenCalled()
})
