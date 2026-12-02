// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { openDisclosure } from './disclosures.client.ts'
import { readFileSync } from 'node:fs'
import { Blob as NodeBlob } from 'node:buffer'
import { RunPanel, downloadMarkdown, type RunPanelProps } from '../src/client/RunPanel.tsx'
import { sampleRun } from './run-sample.ts'
import { scenarioView, scenarios } from './run-scenarios.client.ts'
import { zh, en, type RunKey } from '../src/client/run-locales.ts'

const t: RunPanelProps['t'] = key => zh[key as RunKey]
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

async function openDiagnostics() {
  await openDisclosure(zh.runTrace)
  return openDisclosure(zh.processDetails)
}

describe('fixed research result presentation', () => {
  it('keeps report downloads outside collapsed process details and mounts one Trace across updates', async () => {
    const value = sampleRun()
    const trace = { sessionId: value.sessionId, researchRunId: value.retrievalRun.retrievalRunId,
      traceList: vi.fn(), traceDetail: vi.fn() }
    const view = { phase: 'settled' as const, value }
    const ui = render(<RunPanel view={view} trace={trace} onCancel={vi.fn()} t={t} />)
    expect(screen.getByRole('button', { name: zh.download })).toBeTruthy()
    expect(screen.getByRole('button', { name: zh.downloadHtml })).toBeTruthy()
    const process = screen.getByText(zh.runTrace).closest('details')!
    expect(process.open).toBe(false)
    expect(screen.getByRole('button', { name: zh.download }).closest('details')).toBeNull()
    expect(screen.queryByRole('button', { name: zh.traceLoad })).toBeNull()
    expect(screen.getByText(zh.resultPreview).nextElementSibling).toBeNull()
    for (const name of [zh.paperProgress, zh.searchDetails]) expect(screen.getByText(name).closest('details')?.open).toBe(false)
    await expect(JSON.stringify({
      downloads: screen.getAllByRole('button').filter(button => button.closest('details') === null).map(button => button.textContent),
      processOpen: process.open,
      traceControls: ui.container.querySelectorAll('section[aria-label="研究调用追踪"]').length,
    }, null, 2) + '\n').toMatchFileSnapshot('./expected/report-delivery-controls.json')
    await openDisclosure(zh.runTrace)
    expect(screen.getByRole('button', { name: zh.traceLoad })).toBeTruthy()
    ui.rerender(<RunPanel view={{ ...view }} trace={trace} onCancel={vi.fn()} t={t} />)
    expect(screen.getAllByRole('button', { name: zh.traceLoad })).toHaveLength(1)
    expect(trace.traceList).not.toHaveBeenCalled()
  })
  it('keeps the draft download and rejection reasons for partial synthesis without granting approval', async () => {
    const value = sampleRun()
    render(<RunPanel view={{ phase: 'settled', value: { ...value,
      synthesis: { status: 'partial_success', reasons: ['模型候选段落 4 未纳入报告。'] } } }} onCancel={vi.fn()} t={t} />)
    await openDiagnostics()
    expect(screen.getByText('模型候选段落 4 未纳入报告。')).toBeTruthy()
    expect(screen.getByRole('button', { name: '下载 Markdown' })).toBeTruthy()
    expect(screen.getAllByText('部分成功').length).toBeGreaterThan(0)
    expect(screen.queryByText('人工审核通过')).toBeNull()
  })
  it('separates delivery failures from nonblocking question gaps', async () => {
    const value = sampleRun()
    if (value.report === null) throw new Error('report fixture missing')
    render(<RunPanel view={{ phase: 'settled', value: { ...value, report: { ...value.report, limitations: [],
      markdown: '## 关键限制\n\n- 缺少 CLOCK 比较。\n\n## 逐题内容缺口\n\n## 筛选与处理记录\n\n## 运行诊断（原始记录）\n',
      evaluation: { ...value.report.evaluation, issues: [
        { claimId: null, category: 'delivery', code: 'unmet_plan', message: '正文篇幅不足。' },
        { claimId: null, category: 'content', code: 'content_limitation', message: '缺少 CLOCK 比较。' },
      ] } } } }} onCancel={vi.fn()} t={t} />)
    const blockers = await openDisclosure(/^交付未达标原因/)
    await openDisclosure(zh.runDetails)
    const limits = screen.getByRole('heading', { name: zh.keyLimits }).nextElementSibling!
    expect(blockers.textContent).toContain('正文篇幅不足')
    expect(blockers.textContent).not.toContain('缺少 CLOCK')
    expect(limits.textContent).toContain('缺少 CLOCK')
    expect(limits.textContent).not.toContain('正文篇幅不足')
  })
  it('shows synthesis admission reasons independently of successful extraction', () => {
    const value = sampleRun()
    render(<RunPanel view={{ phase: 'settled', value: { ...value, report: null,
      synthesis: { status: 'blocked', reasons: ['可用全文证据未达到 Plan 下限。'] } } }} onCancel={vi.fn()} t={t} />)
    expect(screen.getByText('可用全文证据未达到 Plan 下限。')).toBeTruthy()
    expect(screen.getByRole('heading', { name: zh.noReport })).toBeTruthy()
    expect(screen.queryByText('下载 Markdown')).toBeNull()
  })
  it('shows the recorded failed stage when no synthesis reason or report was returned', () => {
    const value = sampleRun()
    render(<RunPanel view={{ phase: 'settled', value: { ...value, report: null,
      stages: { ...value.stages, search: 'failed', fulltext: 'not_run' }, synthesis: { status: 'not_run', reasons: [] } } }}
    onCancel={vi.fn()} t={t} />)
    expect(screen.getByText(zh.searchPreventedReading).closest('details')).toBeNull()
    expect(screen.queryByRole('button', { name: zh.downloadHtml })).toBeNull()
  })
  it.each(['partially_extracted', 'extraction_failed'] as const)('shows %s with accepted counts and rejected draft reasons', async (status) => {
    const value = sampleRun()
    const first = value.papers[0]!
    const paper = { status, workVersionId: first.workVersionId, evidenceCount: status === 'partially_extracted' ? 2 : 0,
      rejectedDrafts: [{ draftIndex: 1, segmentIndex: 39, code: 'EVIDENCE_EXCERPT_NOT_FOUND' as const, reason: 'Exact quote missing.' }] }
    render(<RunPanel view={{ phase: 'settled', value: { ...value, papers: [paper],
      stages: { ...value.stages, extraction: status === 'partially_extracted' ? 'partial_success' : 'failed' } } }} onCancel={vi.fn()} t={t} />)
    await openDiagnostics()
    expect(screen.getByText(zh[status])).toBeTruthy()
    expect(screen.getByText(`证据数量: ${paper.evidenceCount}`)).toBeTruthy()
    expect(screen.getByText('被拒证据: 1')).toBeTruthy()
    expect(screen.getByText(/候选证据 2/).textContent).toContain(zh.EVIDENCE_EXCERPT_NOT_FOUND)
  })
  it('matches A’s handoff exactly and keeps fixture mutations isolated', () => {
    const agreed = JSON.parse(readFileSync('z-team_docs/学术洞察/interface-samples/academic-model-v1/c-academic-research-run.sample.json', 'utf8')) as { expectedValue: unknown }
    expect(sampleRun()).toEqual(agreed.expectedValue)
    for (const scenario of scenarios) expect(scenarioView(scenario)).toBeDefined()
    expect(sampleRun()).toEqual(agreed.expectedValue)
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
  })

  it('separates run, processing, pipeline stages and pending report review', async () => {
    render(<RunPanel view={scenarioView('partial_success')} onCancel={vi.fn()} t={t} />)
    const details = await openDiagnostics()
    expect(within(details).getAllByRole('definition').slice(0, 7).map(node => node.textContent))
      .toEqual(['已完成', '部分成功', '部分成功', '成功', '成功', '已完成', '待审核'])
  })

  it('shows producer counts and source failure even when paper failures are empty', async () => {
    const { container } = render(<RunPanel view={scenarioView('partial_success')} onCancel={vi.fn()} t={t} />)
    const diagnostics = within(await openDiagnostics())
    expect(diagnostics.getAllByText('已完成')).toHaveLength(2)
    expect(diagnostics.getAllByText('部分成功')).toHaveLength(2)
    expect(screen.getAllByText(/待审核/).length).toBeGreaterThan(0)
    for (const [label, count] of [['发现记录', '5'], ['去重后论文', '2'], ['实际纳入', '1']]) {
      expect(diagnostics.getByText(label!).parentElement?.querySelector('dd')?.textContent).toBe(count)
    }
    expect(screen.getByText('pmlr')).toBeTruthy()
    expect(screen.getByText('未提供逐来源统计。')).toBeTruthy()
    expect(screen.getByText('检索覆盖受限或提前截断')).toBeTruthy()
    expect(screen.getByText('已排除')).toBeTruthy()
    expect(container.querySelector('[role="progressbar"]')).toBeNull()
    expect(screen.queryByText('人工审核通过')).toBeNull()
  })

  it('shows actual library contributions inside the search disclosure', async () => {
    const view = { ...scenarioView('partial_success'), sourceCoverage: [
      { provider: 'arxiv', succeeded: 8, failed: 0, works: 770, selected: 12 },
      { provider: 'openalex', succeeded: 0, failed: 8, works: 0, selected: 0 }] }
    render(<RunPanel view={view} onCancel={vi.fn()} t={t} />)
    await openDisclosure(zh.searchDetails)
    const table = within(screen.getByRole('table', { name: zh.libraryCounts }))
    expect(table.getByRole('rowheader', { name: 'arxiv' }).parentElement?.textContent).toBe('arxiv8077012')
    expect(table.getByRole('rowheader', { name: 'openalex' }).parentElement?.textContent).toBe('openalex0800')
  })

  it('pending has only a waiting message and cancel, without premature facts', () => {
    const cancel = vi.fn()
    render(<RunPanel view={{ phase: 'running' }} onCancel={cancel} t={t} />)
    expect(screen.getByRole('status').textContent).toBe('研究运行中')
    expect(screen.queryByText('覆盖统计')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '取消研究' }))
    expect(cancel).toHaveBeenCalledOnce()
  })

  it.each(['cancelled', 'failed'] as const)('%s retains facts and does not invent a report', async (scenario) => {
    render(<RunPanel view={scenarioView(scenario)} onCancel={vi.fn()} t={t} />)
    expect(screen.getAllByText('未返回报告').length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: '下载 Markdown' })).toBeNull()
    await openDiagnostics()
    if (scenario === 'cancelled') expect(screen.getByText('已提取')).toBeTruthy()
    else expect(screen.getByText('未返回论文处理结果')).toBeTruthy()
  })

  it('success is not report approval; blocked and transport error stay distinct', () => {
    const view = render(<RunPanel view={scenarioView('success')} onCancel={vi.fn()} t={t} />)
    expect(screen.getAllByText('成功').length).toBeGreaterThan(0)
    expect(screen.getAllByText(/待审核/).length).toBeGreaterThan(0)
    view.rerender(<RunPanel view={scenarioView('blocked')} onCancel={vi.fn()} t={t} />)
    expect(screen.getAllByText(/阻止交付/).length).toBeGreaterThan(0)
    view.rerender(<RunPanel view={scenarioView('error')} onCancel={vi.fn()} t={t} />)
    expect(screen.getByRole('alert').textContent).toContain('Synthetic Remote request failure')
    expect(screen.queryByText('覆盖统计')).toBeNull()
  })

  it('filters content, opens referenced evidence and renders source text without HTML execution', async () => {
    const value = sampleRun()
    const report = value.report
    render(<RunPanel view={{ phase: 'settled', value: { ...value, report: { ...report,
      claims: report.claims.map(claim => ({ ...claim, text: '<script>attack()</script>' })),
    } } }} onCancel={vi.fn()} t={t} />)
    await openDisclosure(zh.runDetails)
    expect(screen.getByText('<script>attack()</script>')).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'unmatched-input' } })
    expect(screen.getByText('没有匹配的结论或证据')).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('link', { name: /^证据:/ }))
    expect(document.querySelector('details[id^="academic-evidence-"]')?.hasAttribute('open')).toBe(true)
    expect(screen.getByText(/Synthetic source text reports/)).toBeTruthy()
  })

  it('downloads exactly the producer Markdown and revokes the object URL', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('Blob', NodeBlob)
    const objects: Blob[] = []
    const create = vi.fn((blob: Blob) => { objects.push(blob); return 'blob:test' })
    const revoke = vi.fn()
    vi.stubGlobal('URL', class extends URL { static override createObjectURL = create; static override revokeObjectURL = revoke })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toBe('academic-report.md')
    })
    downloadMarkdown('fixed markdown')
    expect(click).toHaveBeenCalledOnce()
    expect(await objects[0]!.text()).toBe('fixed markdown')
    vi.runAllTimers()
    expect(revoke).toHaveBeenCalledWith('blob:test')
  })

  it('preserves missing evidence, absent excerpts, non-retryable failures and paper-level failures', async () => {
    const value = sampleRun()
    const record = value.report.evidence[0]!
    const view = { ...value, failures: [{ workVersionId: record.workVersionId, stage: 'fulltext' as const }],
      retrievalRun: { ...value.retrievalRun, stage: 'running' as const, status: null, completedAt: null,
        coverageSummary: { ...value.retrievalRun.coverageSummary, limitations: [] },
        failures: value.retrievalRun.failures.map(f => ({ ...f, retryable: false, retryAfter: '2026-09-17T03:00:00Z' })),
      },
      report: { ...value.report, synthetic: false, limitations: [],
        evaluation: { ...value.report.evaluation, status: 'ready' as const, assessments: [], issues: [] },
        claims: value.report.claims.map(claim => ({ ...claim, uncertainty: null, confidenceReasons: [],
          evidenceSnapshot: { ...claim.evidenceSnapshot, evidenceItems: [{ ...claim.evidenceSnapshot.evidenceItems[0]!, evidenceId: 'missing' as typeof record.evidenceId }] },
        })),
        evidence: [{ ...record, sourceUrl: 'javascript:alert(1)', verbatimExcerpt: { status: 'not_extracted' as const }, qualityNotes: ['Extraction incomplete'] }],
      },
    }
    render(<RunPanel view={{ phase: 'settled', value: view }} onCancel={vi.fn()} t={t} />)
    await openDisclosure(zh.runDetails)
    await openDiagnostics()
    expect(screen.getByText(/返回结果中缺少对应证据/)).toBeTruthy()
    expect(screen.getByText('未提供可用原文摘录')).toBeTruthy()
    expect(screen.getByText('不可重试')).toBeTruthy()
    expect(screen.getByText(/建议重试时间/)).toBeTruthy()
    expect(screen.getByText('Extraction incomplete')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'javascript:alert(1)' })).toBeNull()
    expect(screen.getByText('未提供结论评测')).toBeTruthy()
    expect(screen.getAllByText(/可交付/).length).toBeGreaterThan(0)
  })

  it('handles an empty report, localized English copy and download from the visible report', async () => {
    const value = sampleRun()
    const tEnglish: RunPanelProps['t'] = key => en[key as RunKey]
    const display = render(<RunPanel view={{ phase: 'settled', value: { ...value,
      report: { ...value.report, claims: [], evidence: [] },
    } }} onCancel={vi.fn()} t={tEnglish} />)
    await openDisclosure(en.runDetails)
    expect(screen.getByText('No claims returned')).toBeTruthy()
    expect(screen.getByText('No evidence returned')).toBeTruthy()
    display.rerender(<RunPanel view={scenarioView('partial_success')} onCancel={vi.fn()} t={t} />)
    vi.useFakeTimers()
    const create = vi.fn(() => 'blob:report')
    vi.stubGlobal('URL', class extends URL {
      static override createObjectURL = create
      static override revokeObjectURL = vi.fn()
    })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    fireEvent.click(screen.getByRole('button', { name: '下载 Markdown' }))
    expect(create).toHaveBeenCalledOnce()
    vi.runAllTimers()
  })
})


it('keeps a limited draft downloadable while displaying unmet delivery requirements', () => {
  const value = sampleRun()
  if (value.report === null) throw new Error('Report fixture required')
  const report = { ...value.report, evaluation: { ...value.report.evaluation, status: 'blocked' as const,
    issues: [{ claimId: null, code: 'insufficient_coverage', message: '3 of 6 works.' }] } }
  render(<RunPanel view={{ phase: 'settled', value: { ...value, report,
    synthesis: { status: 'partial_success', reasons: ['继续生成有限草稿。'] } } }} onCancel={vi.fn()} t={t} />)
  expect(screen.getByRole('note').textContent).toBe(zh.limitedDraft)
  expect(screen.getByRole('button', { name: '下载 Markdown' })).toBeTruthy()
  expect(screen.getAllByText(/阻止交付/).length).toBeGreaterThan(0)
})
