import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { type ToolExecution } from '@deepseek-ai/dsh-tools'
import { expect, it, vi } from 'vitest'
import { latestInsightReport, registerInsightReportReader } from '../src/read-insight-report.ts'

const webReport = { type: 'product/report-v1', data: { contentRef: 'web-1', planId: 'web',
  markdown: '网页报告第 2 节。[原文](https://example.org/)', html: '<html>web-image-payload</html>' } } as SessionEvent
const webSettled: SessionEvent<'product/run-settlement-v1'> = { type: 'product/run-settlement-v1', seq: SessionSeq(1), time: 1,
  data: { status: 'final', planId: 'web', reportRef: 'web-1', runId: 'run', reasons: [] } }
const paperReport = { type: 'academic/background-run-state', data: { state: 'completed', result: { report: {
  markdown: '',
  html: '<html><body><h1>论文报告</h1><p>上限是样本中的最大值。</p><img src="data:image/png;base64,SECRET" alt="图一"></body></html>',
} } } } as SessionEvent

it('reads the newest delivered report across routes, preserving text and citations without the offline image payload', () => {
  expect(latestInsightReport([webReport, webSettled, paperReport], 0)).toBe('# 论文报告\n\n上限是样本中的最大值。\n\n图一')
  expect(latestInsightReport([paperReport, webReport, webSettled], 0)).toBe('网页报告第 2 节。[原文](https://example.org/)')
  expect(latestInsightReport([webReport, webSettled, webReport], 2)).toContain('暂无已交付的洞察报告')
  expect(latestInsightReport([webSettled, webReport], 0)).toContain('未保存可读取的正文')
})

it('keeps the previous delivered report available when a later conference task is cancelled during delivery', () => {
  const ended = (state: 'completed' | 'cancelled'): SessionEvent<'product/background-run-v1'> => ({
    type: 'product/background-run-v1', seq: SessionSeq(2), time: 2,
    data: { planId: 'web', jobId: 'job', state, startedAt: '', updatedAt: '', reportRef: 'web-1', deliveryStatus: 'draft', error: null },
  })
  const reports = [paperReport, webReport, webSettled]
  expect(latestInsightReport([...reports, ended('cancelled')], 0)).toContain('论文报告')
  expect(latestInsightReport([...reports, ended('cancelled')], 1)).toContain('暂无已交付')
  expect(latestInsightReport([...reports, ended('completed')], 0)).toContain('网页报告')
})

it('continues the conversation after the read-only tool returns the report for this session', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    const dispose = vi.fn()
    const observeSession = vi.fn(async () => ({ events: [webReport, webSettled], inheritedEventCount: 0, [Symbol.dispose]: dispose }))
    ctx.provide('sessionQuery', { observeSession } as unknown as Context['sessionQuery'])
    registerInsightReportReader(ctx)
    const session = Session.create(SessionId('followup'))
    const signal = new AbortController().signal
    const agent = { ctx, session, id: session.id } as NonNullable<ToolExecution['agent']>
    const result = await ctx.tools.execute({ agent, name: 'read_insight_report', callId: ToolCallId('read'), arguments: {}, signal })
    expect(observeSession).toHaveBeenCalledWith(session.id, { signal, projectionMode: 'none' })
    expect(result.content).toEqual([{ type: 'text', text: '网页报告第 2 节。[原文](https://example.org/)' }])
    expect(result.concludesTurn).not.toBe(true)
    expect(dispose).toHaveBeenCalledOnce()
  } finally {
    await ctx.fiber.dispose()
  }
})
