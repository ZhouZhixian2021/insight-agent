// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { SessionLiveEventEntry } from '@deepseek-ai/dsh-api-session-controller/client'
import { ConversationNodeAssembler } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client'
import { processGroupDefinition } from '../../../client/ui-chat/src/client/conversation-nodes/process-groups.ts'
import { chatViewDefinition } from '../../../client/ui-chat/src/client/conversation-nodes/chat-snapshot-builder.ts'
import { exportProductHtml, InsightPlanMethod, ProductRunCard, productChatDefinition } from '../src/client/index.ts'
import { ProductReport, productReportMarkdown } from '../src/client/ProductReport.tsx'
import { productPriceMarkdown } from '../src/client/report-prices.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

it.each([
  '## 调查问题覆盖情况\n\n覆盖缺口。',
  '<details>\n<summary>调查问题覆盖情况</summary>\n\n覆盖缺口。\n</details>',
  '\\<details> \\<summary>调查问题覆盖情况\\</summary>\n\n覆盖缺口。\n\\</details> &#x20;',
])('folds coverage with evidence and search appendices in chat and HTML: %s', (coverage) => {
  const report = `# 报告\n\n正文结论。\n\n${coverage}\n\n## 证据附录\n\n### 证据 1\n\n> 原文摘录。\n\n## 检索与取证范围\n\n抓取记录。`
  const { container } = render(<ProductReport text={report}
    labels={{ code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '脚注' }} />)
  const run = { callId: 'fold', title: '报告', approved: true, runState: 'completed', stage: 6,
    candidatePages: 1, availablePages: 1, evidence: 1, claims: 1, verifications: 0, failures: 0,
    elapsedMilliseconds: 10, deliveryStatus: 'final', reasons: [], report } as const
  const doc = new DOMParser().parseFromString(exportProductHtml(run, t), 'text/html')
  for (const root of [container, doc.body]) {
    const details = [...root.querySelectorAll('details')]
    expect(details.map(node => node.querySelector('summary')?.textContent))
      .toEqual(['调查问题覆盖情况', '证据附录', '检索与取证范围'])
    expect(details.every(node => !node.hasAttribute('open'))).toBe(true)
    expect(details[0]?.textContent).toContain('覆盖缺口。')
    expect(details[1]?.querySelector('blockquote')?.textContent).toContain('原文摘录。')
    expect(root.textContent).not.toContain('<details>')
    expect(root.textContent).not.toContain('<summary>')
  }
})

const plan = '# 华为产品调查计划\n\n```product-insight-plan-json\n{}\n```'
const planId = 'session-1:approved-product-plan:product-call'
function conferencePlan(agendaUrl?: string, withOfficialSite = true, track?: string): string {
  const payload = {
    schemaVersion: 2,
    product: { name: 'WWDC', developer: 'Apple', ...(withOfficialSite && { officialUrl: 'https://developer.apple.com/' }) },
    conference: { edition: '2024', agendaUrl, track },
    scope: track ? '只看指定分会场' : '整届复盘，特别关注 Swift',
    questions: ['Which sessions cover Swift?'],
  }
  return ['# WWDC 2024', '```product-insight-plan-json', JSON.stringify(payload), '```'].join('\n')
}
const labels: Record<string, string> = { firstRoundLimit: '首轮最多 {count} 页', draft: '调查草稿', pages: '来源发现与网页抓取', evidence: '证据提取',
  summaryStage: '逐篇提要与全文审核', summariesRead: '已生成提要（篇）', summariesReviewed: '已审核提要（篇）',
  review: '语义审核', verification: '独立佐证', report: '报告生成', done: '已完成', sourcePages: '候选页 / 可用正文',
  discoveredPages: '首轮发现候选', excludedPages: '筛除', captureRate: '首轮成功率', totalCaptured: '累计取得正文',
  firstRoundPages: '首轮入选 / 取得正文', followedPages: '跟进原始资料', followCaptured: '取得正文', followFailed: '抓取失败',
  materialTrail: '网页中的资料链接', linkOnly: '仅发现链接', awaitingCapture: '尚无抓取结果', materialPurpose: '跟进目的',
  evidenceCount: '有效证据', claimCount: '已审核结论', verificationCount: '跨来源核验', failureCount: '失败操作',
  elapsed: '已用时', seconds: '秒', blockers: '未达标原因', reportContent: '报告正文', download: '下载 Markdown',
  downloadHtml: '下载 HTML', htmlContents: '目录', htmlSummary: '调查摘要', htmlCopy: '复制代码', htmlCopied: '已复制',
  htmlFootnotes: '脚注', title: '产品洞察调查', noReport: '无报告',
  followUpPrompt: '继续调查“{title}”中未回答的问题：{question}', followUp: '继续调查这个问题' }
const t = ((key: string) => labels[key] ?? key) as never

it('shows the executable method on the approval card before a background task exists', () => {
  const review = (markdown: string) => ({ id: 'plan-review', question: 'Approve?', plan: markdown, approve: { label: 'Approve' } })
  const ui = render(<InsightPlanMethod review={review(plan)} t={t} />)
  expect(ui.container.textContent).toBe('webMethod')
  const productPlan = (product: object, fence = 'product-insight-plan-json') =>
    ['先看苹果官方渠道：https://example.org/', '```' + fence,
      JSON.stringify({ schemaVersion: 2, product, questions: ['Performance?'] }), '```'].join('\n')
  const chip = { name: '苹果 M6', developer: 'Apple' }
  ui.rerender(<InsightPlanMethod review={review(productPlan(chip))} t={t} />)
  expect(ui.container.textContent).toBe('webMethod · openWebStart')
  ui.rerender(<InsightPlanMethod review={review(productPlan({ ...chip, officialUrl: 'https://www.apple.com/' }))} t={t} />)
  expect(ui.container.textContent).toBe('webMethod · officialStartingSite https://www.apple.com/')
  for (const [limit, count] of [['auto', 50], [44, 44], [undefined, 30], [90, undefined]] as const) {
    const approval = ['# 芯片调查', '```product-insight-plan-json', JSON.stringify({ schemaVersion: 2,
      product: { ...chip, officialUrl: 'https://www.apple.com/' },
      questions: ['CPU?', 'GPU?', 'Memory?', 'Storage?', 'Power?', 'Cost?'],
      limits: limit === undefined ? undefined : { maximumCandidatePages: limit } }), '```'].join('\n')
    ui.rerender(<InsightPlanMethod review={review(approval)} t={t} />)
    const label = count === undefined ? '' : ` · 首轮最多 ${count} 页`
    expect(ui.container.textContent).toBe('webMethod · officialStartingSite https://www.apple.com/' + label)
  }
  ui.rerender(<InsightPlanMethod review={review(productPlan({ ...chip, officialUrl: 'https://u:p@example.org/' }, 'json'))} t={t} />)
  expect(ui.container.textContent).toBe('webMethod')
  const agenda = 'https://developer.apple.com/videos/wwdc2024/'
  const conferenceScope = 'conferenceMethod · conferenceEdition 2024 · conferenceScope 整届复盘，特别关注 Swift'
  const conferenceMethod = conferenceScope + ' · officialStartingSite https://developer.apple.com/'
  ui.rerender(<InsightPlanMethod review={review(conferencePlan(agenda))} t={t} />)
  expect(ui.container.textContent).toBe(conferenceMethod + ' · conferenceAgenda ' + agenda)
  for (const missingOrUnsafe of [undefined, 'https://u:p@example.org/']) {
    ui.rerender(<InsightPlanMethod review={review(conferencePlan(missingOrUnsafe))} t={t} />)
    expect(ui.container.textContent).toBe(conferenceMethod + ' · findConferenceAgenda')
  }
  ui.rerender(<InsightPlanMethod review={review(conferencePlan(agenda, false))} t={t} />)
  expect(ui.container.textContent).toBe(conferenceScope + ' · conferenceAgenda ' + agenda)
  ui.rerender(<InsightPlanMethod review={review(conferencePlan(undefined, false))} t={t} />)
  expect(ui.container.textContent).toBe(conferenceScope + ' · findConferenceAgenda')
  ui.rerender(<InsightPlanMethod review={review(conferencePlan(agenda, false, 'Swift'))} t={t} />)
  expect(ui.container.textContent).toBe('conferenceMethod · conferenceEdition 2024 · conferenceScope 只看指定分会场'
    + ' · conferenceTrack Swift · conferenceAgenda ' + agenda)
  ui.rerender(<InsightPlanMethod review={review('# 论文\n```academic-research-brief-json\n{}\n```')} t={t} />)
  expect(ui.container.textContent).toBe('paperMethod')
  ui.rerender(<InsightPlanMethod review={review('# Ordinary plan')} t={t} />)
  expect(ui.container.textContent).toBe('')
})
const setDraft = vi.fn()
const persistDraft = vi.fn()
const submit = vi.fn()
const inputActions = { setDraft, persistDraft, submit } as never
const useInput = ((selector: (state: { draft: string; attachmentIds: string[] }) => unknown) =>
  selector({ draft: '', attachmentIds: [] })) as never

it('keeps Chinese prose outside automatically linked domains in reports and HTML exports', () => {
  const report = '# 报告\n\n资料来源：www.apple.com.cn、www.macworld.com），按材料内容说明限制。\n\n'
    + '转义域名：www\\.apple\\.com\\.cn、www\\.macworld\\.com），普通说明。\n\n'
    + '[具体来源](https://example.com/中文路径?q=一、二)'
  const run = { callId: 'call', title: '报告', approved: true, runState: 'completed', stage: 6,
    candidatePages: 2, availablePages: 2, evidence: 2, claims: 2, verifications: 0, failures: 0,
    elapsedMilliseconds: 1, deliveryStatus: 'final', reasons: [], report } as const
  render(<ProductReport text={report} labels={{ code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '来源' }} />)
  for (const anchor of screen.getAllByRole('link')) {
    expect(anchor.textContent).not.toMatch(/按材料|普通说明|），/u)
  }
  const doc = new DOMParser().parseFromString(exportProductHtml(run, t), 'text/html')
  expect(doc.body.textContent).toContain('www.apple.com.cn、www.macworld.com），按材料内容说明限制。')
  const explicit = [...doc.querySelectorAll('a')].find(anchor => anchor.textContent === '具体来源')
  expect(decodeURI(explicit?.getAttribute('href') ?? '')).toBe('https://example.com/中文路径?q=一、二')
  for (const anchor of doc.querySelectorAll('a')) expect(anchor.textContent).not.toMatch(/按材料|普通说明|），/u)
})

it('pairs concurrent review Trace results with their exact requests', () => {
  const assembler = new ConversationNodeAssembler({ entries: () => [productChatDefinition], fallbackEntry: () => undefined },
    { entries: () => [chatViewDefinition] },
    { entries: () => [processGroupDefinition], forTarget: () => processGroupDefinition })
  const events = [
    { seq: 1, time: 0, type: 'tool/call', data: { name: 'exit_plan_mode', callId: 'product-call', arguments: JSON.stringify({ plan }) } },
    { seq: 2, time: 10, type: 'product/claim-review-request-v1', data: { planId, user: 'first' } },
    { seq: 3, time: 20, type: 'product/claim-review-request-v1', data: { planId, user: 'second' } },
    { seq: 4, time: 60, type: 'product/claim-review-result-v1', data: { planId, requestSeq: 2, status: 'completed', text: '[]', error: null } },
    { seq: 5, time: 90, type: 'product/claim-review-result-v1', data: { planId, requestSeq: 3, status: 'completed', text: '[]', error: null } },
  ]
  assembler.replaceWindow(events.map(event => ({ type: 'event', event })) as SessionLiveEventEntry[], false)
  assembler.activateTarget('chat')
  const node = (assembler.snapshot('chat') as ChatSnapshot).nodes.values().find(item => item.kind === 'product-insight-run')!
  expect(node.data).toMatchObject({ trace: [
    { seq: 2, durationMilliseconds: 50, status: 'completed' },
    { seq: 3, durationMilliseconds: 70, status: 'completed' },
    { seq: 4, durationMilliseconds: 50 }, { seq: 5, durationMilliseconds: 70 },
  ] })
})

it('exposes per-question synthesis validation in Trace without requiring it on historical events', () => {
  const assembler = new ConversationNodeAssembler({ entries: () => [productChatDefinition], fallbackEntry: () => undefined },
    { entries: () => [chatViewDefinition] },
    { entries: () => [processGroupDefinition], forTarget: () => processGroupDefinition })
  const validation = { acceptedQuestionIds: ['q1'], issues: [{ questionId: 'q2', reasons: ['Unknown evidence ID.'] }],
    notes: ['Normalized reference list.'] }
  const events = [
    { seq: 1, time: 0, type: 'tool/call', data: { name: 'exit_plan_mode', callId: 'product-call', arguments: JSON.stringify({ plan }) } },
    { seq: 2, time: 10, type: 'product/synthesis-request-v1', data: { planId, user: 'first' } },
    { seq: 3, time: 20, type: 'product/synthesis-result-v1', data: { planId, requestSeq: 2, text: '[]', error: 'invalid_output', validation } },
    { seq: 4, time: 30, type: 'product/synthesis-request-v1', data: { planId, user: 'repair q2' } },
    { seq: 5, time: 40, type: 'product/synthesis-result-v1', data: { planId, requestSeq: 4, text: '[]', error: null } },
  ]
  assembler.replaceWindow(events.map(event => ({ type: 'event', event })) as SessionLiveEventEntry[], false)
  assembler.activateTarget('chat')
  const node = (assembler.snapshot('chat') as ChatSnapshot).nodes.values().find(item => item.kind === 'product-insight-run')!
  expect(node.data).toMatchObject({ trace: [
    { seq: 2, durationMilliseconds: 10 }, { seq: 3, details: validation },
    { seq: 4, durationMilliseconds: 10 }, { seq: 5, status: 'completed' },
  ] })
})

it('exposes item repair and same-text reuse diagnostics in product Trace', () => {
  const assembler = new ConversationNodeAssembler({ entries: () => [productChatDefinition], fallbackEntry: () => undefined },
    { entries: () => [chatViewDefinition] },
    { entries: () => [processGroupDefinition], forTarget: () => processGroupDefinition })
  const issues = [{ index: 2, reason: 'missing_statement' }]
  const events = [
    { seq: 1, time: 0, type: 'tool/call', data: { name: 'exit_plan_mode', callId: 'product-call', arguments: JSON.stringify({ plan }) } },
    { seq: 2, time: 10, type: 'product/extraction-inspection-v1', data: { planId, candidatePageId: 'page1', kind: 'validation', accepted: 2, issues, error: null } },
    { seq: 3, time: 20, type: 'product/extraction-inspection-v1', data: { planId, candidatePageId: 'page2', kind: 'reuse', accepted: 2, issues: [], reusedFrom: 'page1', error: null } },
  ]
  assembler.replaceWindow(events.map(event => ({ type: 'event', event })) as SessionLiveEventEntry[], false)
  assembler.activateTarget('chat')
  const node = (assembler.snapshot('chat') as ChatSnapshot).nodes.values().find(item => item.kind === 'product-insight-run')!
  expect(node.data).toMatchObject({ trace: [
    { seq: 2, details: { kind: 'validation', accepted: 2, issues } },
    { seq: 3, details: { kind: 'reuse', accepted: 2, reusedFrom: 'page1' } },
  ] })
})

it('shows a cancelled conference task with its saved draft still accessible', () => {
  const assembler = new ConversationNodeAssembler({ entries: () => [productChatDefinition], fallbackEntry: () => undefined },
    { entries: () => [chatViewDefinition] },
    { entries: () => [processGroupDefinition], forTarget: () => processGroupDefinition })
  const events = [
    { type: 'tool/call', data: { name: 'exit_plan_mode', callId: 'product-call', arguments: JSON.stringify({ plan: conferencePlan() }) } },
    { type: 'tool/result', data: { message: { toolCallId: 'product-call' }, meta: { approved: true } } },
    { type: 'product/report-v1', data: { planId, markdown: '# Swift\n\n已保存的场次提要。' } },
    { type: 'product/run-settlement-v1', data: { planId, status: 'draft', reasons: [] } },
    { type: 'product/background-run-v1', data: { planId, state: 'cancelled', deliveryStatus: 'draft' } },
  ]
  assembler.replaceWindow(events.map((event, i) => ({ type: 'event', event: { ...event, seq: i + 1, time: i } })) as SessionLiveEventEntry[], false)
  assembler.activateTarget('chat')
  const node = (assembler.snapshot('chat') as ChatSnapshot).nodes.values().find(item => item.kind === 'product-insight-run')!
  const { container } = render(<ProductRunCard t={t} useInput={useInput} inputActions={inputActions} node={node as never} />)
  expect(container.querySelector('header p')?.textContent).toBe('conferenceTitle · cancelled')
  expect(screen.getByText('已保存的场次提要。')).toBeTruthy()
})

it('shows the same summary stages from plan approval through reading and full-text review', () => {
  const assembler = new ConversationNodeAssembler({ entries: () => [productChatDefinition], fallbackEntry: () => undefined },
    { entries: () => [chatViewDefinition] },
    { entries: () => [processGroupDefinition], forTarget: () => processGroupDefinition })
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'step/start', data: { turn: 1, step: 1 } },
    { type: 'tool/call', data: { turn: 1, step: 1, name: 'exit_plan_mode', callId: 'product-call', arguments: JSON.stringify({ plan }) } },
    { type: 'tool/result', data: { turn: 1, step: 1, message: { toolCallId: 'product-call', isError: false }, meta: { approved: true } } },
    { type: 'product/background-run-v1', data: { planId, state: 'running' } },
    { type: 'product/page-summary-request-v1', data: { planId, candidatePageId: 'p1', phase: 'reading' } },
    { type: 'product/pages-v1', data: { planId, candidates: [{}], snapshots: [{ status: 'available' }] } },
    { type: 'product/checkpoint-v1', data: { planId, stage: 'pages', schemaVersion: 4, pageSummaries: [] } },
    { type: 'product/page-summary-result-v1', data: { planId, candidatePageId: 'p1', phase: 'reading', status: 'completed' } },
    { type: 'product/page-summary-result-v1', data: { planId, candidatePageId: 'p1', phase: 'review', status: 'completed' } },
  ].map((event, i) => ({ type: 'event', event: { ...event, seq: i + 1, time: i } })) as SessionLiveEventEntry[]
  for (let length = 4; length <= events.length; length++) {
    assembler.replaceWindow(events.slice(0, length), false)
    assembler.activateTarget('chat')
    assembler.flush()
    const node = (assembler.snapshot('chat') as ChatSnapshot).nodes.values().find(item => item.kind === 'product-insight-run')!
    expect(node, 'visible card after event ' + String(length)).toBeDefined()
    const view = render(<ProductRunCard node={node as never} t={t} useInput={useInput} inputActions={inputActions} />)
    expect(node.visibility).toBe('visible')
    expect([...view.container.querySelectorAll('li[data-state] > span:nth-child(2)')].map(label => label.textContent))
      .toEqual(['来源发现与网页抓取', '逐篇提要与全文审核', '报告生成'])
    expect(screen.getByText('逐篇提要与全文审核').closest('li')?.dataset.state).toBe(length < 6 ? 'pending' : 'active')
    if (length === 6) {
      expect(screen.getByText('来源发现与网页抓取').closest('li')?.dataset.state).toBe('active')
      expect(screen.getByText('— / ≥1')).toBeDefined()
    }
    if (length >= 7) expect(screen.getByText('来源发现与网页抓取').closest('li')?.dataset.state).toBe('done')
    expect(screen.getByText('已生成提要（篇）').nextElementSibling?.textContent).toBe(length < 9 ? '0' : '1')
    expect(screen.getByText('已审核提要（篇）').nextElementSibling?.textContent).toBe(length < 10 ? '0' : '1')
    view.unmount()
  }
})

it.each([1, 2, 3])('shows excerpt stages when resuming a version %i checkpoint during discovery', (schemaVersion) => {
  const assembler = new ConversationNodeAssembler({ entries: () => [productChatDefinition], fallbackEntry: () => undefined },
    { entries: () => [chatViewDefinition] },
    { entries: () => [processGroupDefinition], forTarget: () => processGroupDefinition })
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'product/checkpoint-v1', data: { planId, stage: 'pages', schemaVersion } },
  ]
  assembler.replaceWindow(events.map((event, i) =>
    ({ type: 'event', event: { ...event, seq: i + 1, time: i } })) as SessionLiveEventEntry[], false)
  assembler.activateTarget('chat')
  const node = (assembler.snapshot('chat') as ChatSnapshot).nodes.values().find(item => item.kind === 'product-insight-run')!
  render(<ProductRunCard t={t} useInput={useInput} inputActions={inputActions} node={node as never} />)
  expect(screen.getByText('证据提取')).toBeTruthy()
  expect(screen.getByText('语义审核')).toBeTruthy()
  expect(screen.getByText('报告生成')).toBeTruthy()
  expect(screen.queryByText('独立佐证')).toBeNull()
  expect(screen.queryByText('跨来源核验')).toBeNull()
  expect(screen.queryByRole('button', { name: '继续调查这个问题' })).toBeNull()
})

it.each([true, false])('keeps discovery counts stable only for conference cards (conference: %s)', (conference) => {
  const initial = Array.from({ length: 21 }, (_, i) => ({ candidatePageId: 'initial' + i,
    screening: { status: i ? 'excluded' : 'selected' } }))
  const links = Array.from({ length: 16 }, (_, i) => ({ candidatePageId: 'follow' + i,
    discoveryChannel: 'material-link', screening: { status: 'selected' } }))
  const first = [{ candidatePageId: 'initial0', status: 'available' }]
  const snapshots = [...first, ...links.map((l, i) => ({ candidatePageId: l.candidatePageId,
    status: i === 15 ? 'failed' : 'available' }))]
  const events = [
    { type: 'tool/call', data: { name: 'exit_plan_mode', callId: 'product-call',
      arguments: JSON.stringify({ plan: conference ? conferencePlan() : plan }) } },
    { type: 'product/pages-v1', data: { planId, candidates: initial, snapshots: first } },
    { type: 'product/checkpoint-v1', data: { planId, stage: 'evidence', schemaVersion: 4,
      discovery: { candidates: { items: [...initial, ...links] } }, pages: { snapshots: { items: snapshots } } } },
    { type: 'product/pages-v1', data: { planId, candidates: [...initial, ...links,
      { candidatePageId: 'gap', discoveryChannel: 'web:bing:conference-gap', screening: { status: 'selected' } }],
    snapshots: [...snapshots, { candidatePageId: 'follow15', status: 'available' },
      { candidatePageId: 'gap', status: 'available' }] } },
  ]
  const assembler = new ConversationNodeAssembler({ entries: () => [productChatDefinition], fallbackEntry: () => undefined },
    { entries: () => [chatViewDefinition] },
    { entries: () => [processGroupDefinition], forTarget: () => processGroupDefinition })
  for (const i of [1, 2, 3]) {
    assembler.replaceWindow(events.slice(0, i + 1).map((event, seq) => ({ type: 'event',
      event: { ...event, seq: seq + 1, time: seq } })) as SessionLiveEventEntry[], false)
    assembler.activateTarget('chat')
    assembler.flush()
    const node = (assembler.snapshot('chat') as ChatSnapshot).nodes.values().find(item => item.kind === 'product-insight-run')!
    const view = render(<ProductRunCard node={node as never} t={t} useInput={useInput} inputActions={inputActions} />)
    const value = (label: string) => screen.getByText(label).nextElementSibling?.textContent
    if (conference) {
      expect(value('首轮发现候选')).toBe('21')
      expect(screen.getByText('筛除 20')).toBeTruthy()
      expect(value('首轮入选 / 取得正文')).toBe('1 / 1')
      expect(screen.getByText('首轮成功率 100%')).toBeTruthy()
      expect(value('跟进原始资料')).toBe(['0', '16', '17'][i - 1])
      expect(value('累计取得正文')).toBe(['1', '16', '18'][i - 1])
      if (i === 2) expect(screen.getByText('取得正文 15 · 抓取失败 1')).toBeTruthy()
    } else {
      expect(screen.queryByText('首轮发现候选')).toBeNull()
      expect(screen.queryByText('累计取得正文')).toBeNull()
      if (i === 1) expect(value('候选页 / 可用正文')).toBe('21 / 1')
      if (i === 2) expect(value('首轮入选 / 取得正文')).toBe('1 / 1')
    }
    view.unmount()
  }
})

it('keeps linked originals outside the first-round count during capture and checkpoint replay', async () => {
  const base = 'https://example.org'
  const links = [
    { url: base + '/directory', label: 'Code directory' }, { url: base + '/paper', label: 'Original study' },
    { url: base + '/dataset', label: 'Training data' },
  ]
  const candidates = [
    { candidatePageId: 'parent', url: base + '/article', title: 'Article', screening: { status: 'selected' } },
    { candidatePageId: 'irrelevant', screening: { status: 'excluded' } },
    ...['paper', 'dataset'].map(candidatePageId => ({ candidatePageId, url: base + '/full/' + candidatePageId,
      discoveryChannel: 'material-link', followedFrom: [{ candidatePageId: 'parent', url: base + '/' + candidatePageId,
        reason: 'Check ' + candidatePageId }] })),
  ]
  const initial = [{ candidatePageId: 'parent', status: 'available', materialLinks: links }]
  const settled = [...initial, { candidatePageId: 'paper', status: 'available' }, { candidatePageId: 'dataset', status: 'failed', failureId: 'f1' }]
  const events = [
    { type: 'product/pages-v1', data: { planId, candidates, snapshots: initial } },
    { type: 'product/checkpoint-v1', data: { planId, stage: 'evidence', schemaVersion: 4,
      failures: [{ failureId: 'f1', stage: 'fetch', message: 'HTTP 403' }],
      discovery: { candidates: { items: candidates } }, pages: { snapshots: { items: settled } } } },
  ]
  for (const [i, event] of events.entries()) {
    const assembler = new ConversationNodeAssembler({ entries: () => [productChatDefinition], fallbackEntry: () => undefined },
      { entries: () => [chatViewDefinition] },
      { entries: () => [processGroupDefinition], forTarget: () => processGroupDefinition })
    const seq = 1 as SessionLiveEventEntry['event']['seq']
    assembler.replaceWindow([{ type: 'event', event: { ...event, seq, time: 1 } }] as SessionLiveEventEntry[], false)
    assembler.activateTarget('chat')
    const node = (assembler.snapshot('chat') as ChatSnapshot).nodes.values().find(item => item.kind === 'product-insight-run')!
    const view = render(<ProductRunCard node={node as never} t={t} useInput={useInput} inputActions={inputActions} />)
    expect(screen.getByText('首轮入选 / 取得正文').nextElementSibling?.textContent).toBe('1 / 1')
    expect(screen.getByText('跟进原始资料').nextElementSibling?.textContent).toBe('2')
    expect(screen.getByText(`取得正文 ${i} · 抓取失败 ${i}`)).toBeDefined()
    const trail = screen.getByText('网页中的资料链接')
    expect(trail.closest('details')?.open).toBe(false)
    fireEvent.click(trail)
    fireEvent.click(await screen.findByText('Article · 3'))
    const paper = screen.getByRole('link', { name: 'Original study' })
    expect(paper.getAttribute('href')).toBe(base + '/paper')
    expect(paper.closest('li')?.textContent).toContain('Check paper')
    expect(screen.getByRole('link', { name: 'Training data' }).closest('li')?.textContent)
      .toContain(i ? '抓取失败 · HTTP 403' : '尚无抓取结果')
    expect(screen.getByRole('link', { name: 'Code directory' }).closest('li')?.textContent).toContain('仅发现链接')
    view.unmount()
  }
})

it('keeps an existing composer draft when a settled question is selected', () => {
  setDraft.mockClear()
  const occupiedInput = ((selector: (state: { draft: string; attachmentIds: string[] }) => unknown) =>
    selector({ draft: '已有草稿', attachmentIds: [] })) as never
  render(<ProductRunCard t={t} useInput={occupiedInput} inputActions={inputActions} node={{ id: 'run', data: {
    planId, callId: 'call', title: 'Product', approved: true, runState: 'completed', stage: 6,
    candidatePages: 1, availablePages: 1, evidence: 1, claims: 0, verifications: 0,
    failures: 0, elapsedMilliseconds: 1, reasons: [], report: '# 草稿',
    unansweredQuestions: [{ questionId: 'q1', text: '待回答问题' }],
  } } as never} />)
  fireEvent.click(screen.getByRole('button', { name: '继续调查这个问题' }))
  expect(setDraft).not.toHaveBeenCalled()
  expect(screen.getByRole('status').textContent).toContain('draftOccupied')
})

it('projects approved product stages and the saved report into one Chat card', () => {
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'step/start', data: { turn: 1, step: 1 } },
    { type: 'tool/call', data: { turn: 1, step: 1, name: 'exit_plan_mode', callId: 'product-call',
      arguments: JSON.stringify({ plan }) } },
    { type: 'tool/result', data: { turn: 1, step: 1,
      message: { toolCallId: 'product-call', isError: false }, meta: { approved: true } } },
    { type: 'product/background-run-v1', data: { planId, jobId: 'job-1', state: 'running',
      startedAt: '2026-11-09T00:00:00Z', updatedAt: '2026-11-09T00:00:00Z', reportRef: null,
      deliveryStatus: null, error: null } },
    { type: 'product/pages-v1', data: { planId, candidates: [{}, {}, {}],
      snapshots: [{ status: 'available' }, { status: 'available' }, { status: 'unavailable' }] } },
    { type: 'product/checkpoint-v1', data: { planId, stage: 'evidence', elapsedMilliseconds: 12_400,
      failures: [{ failureId: 'f1' }] } },
    { type: 'product/model-request-v1', data: { planId, candidatePageId: 'page-1', provider: 'mock', model: 'model',
      system: 'Read', user: 'Source', maxTokens: 8192 } },
    { type: 'product/model-result-v1', data: { planId, candidatePageId: 'page-1', status: 'completed', text: '[]', error: null } },
    { type: 'product/evidence-v1', data: { planId, items: [{}, {}, {}, {}] } },
    { type: 'product/claims-v1', data: { planId, items: [{}, {}] } },
    { type: 'product/verification-v1', data: { planId, verification: {} } },
    { type: 'product/report-v1', data: { planId, contentRef: `${planId}:report`, markdown: '# 调查草稿\n\n已保存正文。' } },
    { type: 'product/run-settlement-v1', data: { planId, runId: 'run-1', status: 'draft',
      reportRef: `${planId}:report`, reasons: ['缺少独立佐证'],
      unansweredQuestions: [{ questionId: `${planId}:question:2`, text: '第二个问题是什么？' }] } },
    { type: 'product/background-run-v1', data: { planId, jobId: 'job-1', state: 'completed',
      startedAt: '2026-11-09T00:00:00Z', updatedAt: '2026-11-09T00:01:00Z',
      reportRef: `${planId}:report`, deliveryStatus: 'draft', error: null } },
  ]
  const assembler = new ConversationNodeAssembler({ entries: () => [productChatDefinition], fallbackEntry: () => undefined },
    { entries: () => [chatViewDefinition] },
    { entries: () => [processGroupDefinition], forTarget: () => processGroupDefinition })
  assembler.replaceWindow(events.map((event, index) => ({ type: 'event', event: {
    ...event, seq: index + 1, time: index,
  } })) as SessionLiveEventEntry[], false)
  assembler.activateTarget('chat')
  const node = (assembler.snapshot('chat') as ChatSnapshot).nodes.values()
    .find(candidate => candidate.kind === 'product-insight-run')!
  expect(node.data).toMatchObject({ approved: true, runState: 'completed', deliveryStatus: 'draft',
    candidatePages: 3, availablePages: 2, evidence: 4, claims: 2, verifications: 1,
    failures: 1, elapsedMilliseconds: 12_400, report: '# 调查草稿\n\n已保存正文。' })
  render(<ProductRunCard node={node as never} t={t} useInput={useInput} inputActions={inputActions} />)
  expect(screen.getByText('华为产品调查计划')).toBeTruthy()
  expect(screen.getByText('缺少独立佐证')).toBeTruthy()
  expect(screen.getByRole('button', { name: '下载 Markdown' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '下载 HTML' })).toBeTruthy()
  const preview = screen.getByText('报告正文')
  expect(preview.closest('details')?.open).toBe(false)
  fireEvent.click(preview)
  expect(preview.closest('details')?.open).toBe(true)
  expect(screen.getByRole('heading', { name: '调查草稿' })).toBeTruthy()
  expect(screen.getByText('已保存正文。')).toBeTruthy()
  expect(screen.getAllByText('已完成').filter(element => element.tagName === 'SMALL')).toHaveLength(5)
  expect(screen.getByRole('button', { name: 'traceDownload' })).toBeTruthy()
  expect(screen.getAllByText(/product\/model-request-v1/u).length).toBeGreaterThan(0)
  fireEvent.click(screen.getByRole('button', { name: '继续调查这个问题' }))
  expect(setDraft).toHaveBeenCalledWith(expect.stringContaining('第二个问题是什么？'))
  expect(persistDraft).toHaveBeenCalled()
  expect(submit).not.toHaveBeenCalled()
})

it('downloads the authored document verbatim with the investigation state kept in chat', () => {
  const html = '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; base-uri \'none\'; form-action \'none\'"><title>作者标题</title></head><body><h1>作者标题</h1></body></html>'
  const run = { callId: 'html', title: '计划标题', approved: true, runState: 'completed', stage: 6,
    candidatePages: 30, availablePages: 19, evidence: 19, claims: 19, verifications: 0, failures: 0,
    elapsedMilliseconds: 3200, deliveryStatus: 'final', reasons: [], report: '# 作者标题', reportHtml: html } as const
  expect(exportProductHtml(run, t)).toBe(html)
  expect(exportProductHtml({ ...run, reportHtml: '<html><body>未知文档</body></html>' }, t)).not.toContain('未知文档')
})

it.each([
  ['product', plan, '产品洞察调查'],
  ['conference', conferencePlan(), 'conferenceTitle'],
])('replays a saved %s report with evidence links and matching download names', async (method, approvedPlan, cardName) => {
  const site = 'https://example.test/docs?model=m6&edition=pro'
  const paper = 'https://arxiv.org/abs/2609.16548'
  const label = 'QueryFormer（论文 · 本轮未读）'
  const html = '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"'
    + ' content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; base-uri \'none\'; form-action \'none\'">'
    + '<title>报告</title></head><body><nav><a href="#chapter">目录</a></nav><h1 id="chapter">报告</h1><p>正文<sup><a href="#s1">[1]</a></sup></p>'
    + '<p>旧编号<sup><a href="#missing">[9]</a></sup></p><p><a class="dsh-reading-link" href="' + paper + '">' + label
    + '</a></p><ol><li id="s1"><a href="' + site + '">规格页</a></li></ol></body></html>'
  const furtherReading = '[' + label + '](<' + paper + '>)'
  const markdown = '正文[\\[1\\]](<#s1>)。旧编号[\\[9\\]](<#missing>)。\n\n' + furtherReading
  const events = [
    { type: 'tool/call', data: { name: 'exit_plan_mode', callId: 'product-call', arguments: JSON.stringify({ plan: approvedPlan }) } },
    { type: 'product/report-v1', data: { planId, contentRef: planId + ':report', markdown, html } },
    { type: 'product/run-settlement-v1', data: { planId, runId: 'run', status: 'final',
      reportRef: planId + ':report', reasons: [], unansweredQuestions: [] } },
  ]
  const assembler = new ConversationNodeAssembler({ entries: () => [productChatDefinition], fallbackEntry: () => undefined },
    { entries: () => [chatViewDefinition] },
    { entries: () => [processGroupDefinition], forTarget: () => processGroupDefinition })
  assembler.replaceWindow(events.map((event, seq) => ({ type: 'event', event: { ...event, seq: seq + 1, time: seq } })) as SessionLiveEventEntry[], false)
  assembler.activateTarget('chat')
  const node = (assembler.snapshot('chat') as ChatSnapshot).nodes.values().find(item => item.kind === 'product-insight-run')!
  const run = node.data as Parameters<typeof exportProductHtml>[0]
  const { container } = render(<ProductRunCard node={node as never} t={t} useInput={useInput} inputActions={inputActions} />)
  expect(screen.getByRole('region', { name: cardName })).toBeTruthy()
  const details = screen.getByText('报告正文').closest('details')!
  details.open = true
  fireEvent(details, new Event('toggle'))
  const frame = await vi.waitFor(() => { const iframe = container.querySelector('iframe')!; expect(iframe).toBeTruthy(); return iframe })
  for (const page of [frame.srcdoc, exportProductHtml(run, t)]) {
    const doc = new DOMParser().parseFromString(page, 'text/html')
    expect(doc.querySelector('p a')?.getAttribute('href')).toBe(site)
    expect(doc.querySelector('p a')?.getAttribute('target')).toBe('_blank')
    expect(doc.querySelector('nav a')?.getAttribute('href')).toBe('#chapter')
    expect(doc.querySelector('[href="#missing"]')).toBeNull()
    expect(doc.querySelector('.dsh-reading-link')?.textContent).toBe(label)
    expect(doc.querySelector('.dsh-reading-link')?.getAttribute('href')).toBe(paper)
    expect(doc.querySelector('sup .dsh-reading-link')).toBeNull()
  }
  const download = vi.fn().mockReturnValue('blob:local')
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: download, revokeObjectURL: vi.fn() }))
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  vi.useFakeTimers()
  fireEvent.click(screen.getByRole('button', { name: '下载 Markdown' }))
  fireEvent.click(screen.getByRole('button', { name: '下载 HTML' }))
  fireEvent.click(screen.getByRole('button', { name: 'traceDownload' }))
  expect(click.mock.instances.map(anchor => (anchor as HTMLAnchorElement).download)).toEqual([
    method + '-insight-report.md', method + '-insight-report.html', method + '-insight-trace.json',
  ])
  vi.runAllTimers()
  vi.useRealTimers()
  const reader = new FileReader()
  const loaded = new Promise<string | ArrayBuffer | null>((resolve) => { reader.onload = () => { resolve(reader.result) } })
  reader.readAsText(download.mock.calls[0]![0] as Blob)
  expect(await loaded).toBe('正文[\\[1\\]](<' + site + '>)。旧编号\\[9\\]。\n\n' + furtherReading)
})

it('exports and downloads a self-contained safe HTML report', () => {
  const run = { callId: 'call', title: '<img src=x onerror=alert(1)>', approved: true, runState: 'completed', stage: 6,
    candidatePages: 3, availablePages: 2, evidence: 4, claims: 2, verifications: 1, failures: 1,
    elapsedMilliseconds: 12_400, deliveryStatus: 'draft', reasons: ['缺少独立佐证', '<script>unsafe()</script>'],
    report: '# 产品报告\n\n## 结论\n\n| 项目 | 结果 |\n|---|---|\n| A | 有限 |\n\n[来源](https://example.com/a)\n\n<script>alert(1)</script>\n\n![跟踪图](https://example.com/pixel)\n\n## 证据附录\n\n原文依据。' } as const
  const html = exportProductHtml(run, t)
  const doc = new DOMParser().parseFromString(html, 'text/html')
  expect(doc.querySelector('h1')?.textContent).toBe('产品报告')
  expect(doc.querySelector('table')?.textContent).toContain('有限')
  expect(doc.body.textContent).not.toContain('缺少独立佐证')
  expect(doc.querySelector('script,iframe,img,object,link')).toBeNull()
  const data = 'data:image/png;base64,iVBORw0KGgo='
  const illustratedReport = 'First.\n\n| Configuration | Time |\n| --- | --- |\n| A\\|B | 42 ms[^product-source-1] |'
    + '\n\nSecond.\n\n![I1](' + data + ')\n\nAfter.\n\n[^product-source-1]: [查看来源原文](https://example.com/chart)'
  const illustrated = new DOMParser().parseFromString(exportProductHtml({ ...run, report: illustratedReport }, t), 'text/html')
  const preview = render(<ProductReport text={illustratedReport}
    labels={{ code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '脚注' }} />)
  for (const root of [preview.container, illustrated.querySelector('article')!]) {
    expect(root.querySelectorAll('td')).toHaveLength(2)
    expect(root.querySelector('td')?.textContent).toBe('A|B')
    expect(root.querySelector('td a')?.getAttribute('href')).toBe('https://example.com/chart')
    expect([...root.querySelectorAll('p, table, img')].map(node => node.tagName === 'P' ? node.textContent : node.tagName))
      .toEqual(['First.', 'TABLE', 'Second.', 'IMG', 'After.'])
  }
  preview.unmount()
  expect(illustrated.querySelector('article img')?.getAttribute('src')).toBe(data)
  expect(illustrated.querySelector('article')?.textContent).toContain('After.')
  expect(illustrated.querySelector('meta[http-equiv]')?.getAttribute('content')).toContain('img-src data:')
  expect(doc.querySelector('[onclick],[onerror]')).toBeNull()
  expect(doc.querySelector('meta[http-equiv]')?.getAttribute('content')).toContain("default-src 'none'")
  expect(doc.querySelector('a[href="https://example.com/a"]')?.getAttribute('rel')).toBe('noopener noreferrer')
  const disclosures = [...doc.querySelectorAll('details')]
  expect(disclosures.every(item => !item.hasAttribute('open'))).toBe(true)
  expect(doc.querySelector('details.notice, dl.summary')).toBeNull()
  expect(disclosures.find(item => item.querySelector('summary')?.textContent === '证据附录')?.textContent).toContain('原文依据。')

  vi.useFakeTimers()
  const create = vi.fn().mockReturnValue('blob:product-report')
  vi.stubGlobal('URL', { createObjectURL: create, revokeObjectURL: vi.fn() })
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const node = { id: 'call', data: run }
  render(<ProductRunCard node={node as never} t={t} useInput={useInput} inputActions={inputActions} />)
  fireEvent.click(screen.getByRole('button', { name: '下载 HTML' }))
  expect(create).toHaveBeenCalledOnce()
  expect((click.mock.instances[0] as HTMLAnchorElement)?.download).toBe('product-insight-report.html')
  vi.runAllTimers()
})


it('reopens a settled M6 report with cited regional prices, literal dollars and no success message among blockers', () => {
  const report = '# Apple M6 — 产品洞察报告\n\n| 机型 | 配置 | 美国起售价 | 中国大陆起售价 |\n| --- | --- | --- | --- |\n'
    + '| MacBook Pro | 16GB | $1,999；教育 $1,899 [^product-source-16] | RMB15,999；教育 RMB15,199 [^product-source-17] |\n'
    + '| Mac mini | 32GB | 官方摘录未给 | 官方摘录未给 |\n\n'
    + '美国价格 $1,999 和 $1,899。公式 $x^2$；代码 `$6 和 $7`；[记录](https://example.test/$42)。\n\n'
    + '[^product-source-16]: [查看来源原文](https://example.test/us)\n[^product-source-17]: [查看来源原文](https://example.test/cn)\n\n'
    + '## 证据附录\n\n> starts at $1,999 \\(U\\.S\\.\\) and $1,899 \\(U\\.S\\.\\) with education savings.'
  const run = { callId: 'prices', approved: true, title: 'M6', runState: 'completed', deliveryStatus: 'final',
    stage: 6, elapsedMilliseconds: 0, candidatePages: 0, availablePages: 0, evidence: 0, claims: 0, verifications: 0, failures: 0,
    reasons: ['Report structure checks passed; source limitations and unanswered questions are disclosed separately.'], report } as const
  const markdown = productPriceMarkdown(report)
  expect(markdown).toContain('美国价格 \\$1,999 和 \\$1,899。公式 $x^2$；代码 `$6 和 $7`')
  expect(markdown).toContain('https://example.test/$42')
  expect(productPriceMarkdown(markdown)).toBe(markdown)
  const card = render(<ProductRunCard node={{ id: 'prices', data: run } as never} t={t} useInput={useInput} inputActions={inputActions} />)
  const doc = new DOMParser().parseFromString(exportProductHtml(run, t), 'text/html')
  expect(screen.queryByText(/未达标原因/u)).toBeNull()
  expect(doc.querySelector('details.notice')).toBeNull()
  fireEvent.click(screen.getByText('报告正文'))
  for (const root of [card.container, doc.body]) {
    const tables = root.querySelectorAll('table')
    expect(tables[0]?.textContent).toContain('16GB')
    const pricing = tables[1]
    expect([...pricing!.querySelectorAll('th')].map(cell => cell.textContent))
      .toEqual(['机型', '地区（币种）', '常规起售价', '教育优惠起售价'])
    const rows = [...pricing!.querySelectorAll('tbody tr')].map(tr => [...tr.querySelectorAll('td')].map(cell => cell.textContent))
    expect(rows.slice(0, 2)).toEqual([['MacBook Pro', '美国（美元）', '1,999', '1,899 [16]'],
      ['MacBook Pro', '中国大陆（人民币）', '15,999', '15,199 [17]']])
    expect(rows[2]?.slice(2)).toEqual(['官方摘录未给', '官方摘录未给'])
    expect([...pricing!.querySelectorAll('a')].map(a => a.getAttribute('href')))
      .toEqual(['https://example.test/us', 'https://example.test/cn'])
    expect(root.textContent).toContain('美国价格 $1,999 和 $1,899。')
    expect(root.querySelector('blockquote')?.textContent?.trim()).toBe('starts at $1,999 (U.S.) and $1,899 (U.S.) with education savings.')
  }
})

it('renders sentence citations as superscript links in exported HTML', () => {
  const run = { callId: 'cite', title: '报告', approved: true, runState: 'completed', stage: 6,
    candidatePages: 1, availablePages: 1, evidence: 1, claims: 1, verifications: 0, failures: 0,
    elapsedMilliseconds: 10, deliveryStatus: 'final', reasons: [],
    report: '# 报告\n\n## 综合回答\n\n支持导出。[^product-source-1]费用尚未确认。\n\n[^product-source-1]: [查看来源原文](https://example.com/export)\n\n## 证据附录\n\n已保存原文。' } as const
  const doc = new DOMParser().parseFromString(exportProductHtml(run, t), 'text/html')
  const citation = doc.querySelector('a[href="https://example.com/export"]')!
  expect(citation).not.toBeNull()
  expect(citation.textContent).toBe('[1]')
  expect(citation.className).toBe('product-citation')
  expect(citation.parentElement?.textContent).toContain('支持导出[1]。费用尚未确认。')
  expect(doc.body.textContent).not.toContain('[^product-source-1]')
})

it('keeps adjacent and multi-digit citations at the sentence end without styling ordinary links', () => {
  render(<ProductReport text={'支持导出。[^product-source-5][^product-source-12]另一句。\n\n[产品官网](https://example.com)\n\n[^product-source-5]: [查看来源原文](https://example.com/a)\n[^product-source-12]: [查看来源原文](https://example.com/b)'}
    labels={{ code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '脚注' }} />)
  const citation = screen.getByRole('link', { name: '[5]' })
  expect(citation.hasAttribute('data-product-citation')).toBe(true)
  expect(citation.parentElement?.textContent).toContain('支持导出[5][12]。另一句。')
  expect(screen.getByRole('link', { name: '[12]' }).getAttribute('href')).toBe('https://example.com/b')
  expect(screen.getByRole('link', { name: '产品官网' }).hasAttribute('data-product-citation')).toBe(false)
})

it('downloads old Markdown with direct source URLs, including parentheses and PDF page fragments', () => {
  const url = 'https://example.com/a_(m6).pdf#page=7'
  const body = '对照。[^product-source-2][^product-source-12]\n\n`[^product-source-2]`\n\n'
    + '[^product-source-2]: [查看来源原文](' + url + ')\n[^product-source-12]: [查看来源原文](https://example.com/b)'
  expect(productReportMarkdown(body)).toContain('对照[\\[2\\]](<' + url + '>)[\\[12\\]](<https://example.com/b>)。')
  expect(productReportMarkdown(body)).toContain('`[^product-source-2]`')
})
