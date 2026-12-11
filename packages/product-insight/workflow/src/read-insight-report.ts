import type { Context } from '@deepseek-ai/cordis'
import { markdownFromHtml } from '@deepseek-ai/dsh-authored-report'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-session-query'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { productSettlementWasCancelled } from './background-run.ts'

function readableReport(report?: { markdown: string; html?: string }): string {
  const text = report?.markdown.trim() || (report?.html && markdownFromHtml(report.html).trim())
  if (!text) return '这份报告未保存可读取的正文。请用户贴出想了解的段落。'
  // Historical Markdown may include an inline image instead of a URL and caption.
  return text.replace(/data:image\/[\w.+-]+;base64,[\w+/=]+/giu, '（内嵌图片）')
}

/** Return the latest delivered report visible in this session, from either research route. */
export function latestInsightReport(events: readonly SessionEvent[], firstOwnEvent: number): string {
  for (let index = events.length - 1; index >= firstOwnEvent; index--) {
    const event = events[index]
    if (event?.type === 'academic/background-run-state' && event.data.state === 'completed') {
      const report = event.data.result?.report
      if (report) return readableReport(report)
    }
    if (event?.type === 'product/run-settlement-v1' && event.data.status !== 'blocked' && event.data.reportRef) {
      if (productSettlementWasCancelled(events, event)) continue
      const { reportRef, planId } = event.data
      const saved = events.findLast((item, at) => at >= firstOwnEvent && at < index &&
        item.type === 'product/report-v1' && item.data.planId === planId && item.data.contentRef === reportRef)
      return readableReport(saved?.type === 'product/report-v1' ? saved.data : undefined)
    }
  }
  return '本会话暂无已交付的洞察报告。可以请用户贴出想了解的段落。'
}

/** Expose the saved prose to the conversation model without completing its reply or starting a job. */
export function registerInsightReportReader(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: 'read_insight_report',
    description: 'Read the latest delivered web or academic report in this conversation for follow-up questions. '
      + 'Use the saved report as reference material, then answer the user in chat.',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(_args, exec) {
      const session = exec.agent?.session
      if (!session) throw new Error('Reading an insight report requires a conversation.')
      const query = ctx.get('sessionQuery')
      if (!query) throw new Error('当前无法读取本会话的报告。请用户贴出想了解的段落。')
      using observation = await query.observeSession(session.id, { signal: exec.signal, projectionMode: 'none' })
      return latestInsightReport(observation.events, observation.inheritedEventCount)
    },
    presentCall: () => ({ card: 'generic', title: '读取本次对话的洞察报告', kind: 'read' }),
  }))
}
