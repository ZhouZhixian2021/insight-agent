/** Product investigation progress and saved reports in the Chat transcript. */
import type { Context } from '@deepseek-ai/cordis'
import { useMemo, useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { ProductReport, productRaster, productReportMarkdown } from './ProductReport.tsx'
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ChatNode, ChatNodeViewProps } from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-user-questions/client'
import { firstRoundPageLimit, insightPlanRoute, readProductPlanBlock } from '@deepseek-ai/dsh-product-insight-model/plan'
import type { CandidatePage, ProductFailure, SourceSnapshot } from '@deepseek-ai/dsh-product-insight-model'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-product-insight-workflow'
import type {} from '@deepseek-ai/dsh-tools/types'
import css from './ProductRunCard.module.css'

type DeliveryStatus = 'blocked' | 'draft' | 'final'
type RunState = 'waiting' | 'running' | 'completed' | 'failed' | 'cancelled'

interface ProductTraceEntry {
  readonly seq: number
  readonly time: number
  readonly type: string
  readonly status: 'running' | 'completed' | 'failed' | 'recorded'
  readonly page?: string
  readonly phase?: 'reading' | 'review'
  readonly model?: string
  readonly inputCharacters?: number
  readonly durationMilliseconds?: number
  readonly outputCharacters?: number
  readonly error?: string
  readonly details?: unknown
}

/** Complete client projection for one approved product investigation. */
export interface ProductChatRun {
  readonly callId: string
  readonly planId?: string
  readonly title: string
  readonly conference?: true
  readonly approved: boolean
  readonly runState: RunState
  readonly stage: number
  readonly conferenceDiscovery?: { readonly found: number; readonly excluded: number }
  readonly candidatePages: number
  readonly availablePages: number
  readonly followedPages?: { readonly selected: number; readonly available: number; readonly failed: number }
  readonly materialTrail?: { readonly candidates: readonly CandidatePage[]; readonly snapshots: readonly SourceSnapshot[] }
  readonly materialFailures?: readonly ProductFailure[]
  readonly evidence: number
  readonly summaryMode?: boolean
  readonly claims: number
  readonly verifications: number
  readonly failures: number
  readonly elapsedMilliseconds: number
  readonly deliveryStatus?: DeliveryStatus
  readonly reasons: readonly string[]
  readonly unansweredQuestions?: readonly { readonly questionId: string; readonly text: string }[]
  readonly trace?: readonly ProductTraceEntry[]
  readonly reportHtml?: string | undefined
  readonly report?: string
}

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    /** Approved product plan and its durable investigation progress. */
    'product-insight-run': ProductChatRun
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Product investigation stage and report labels. */
    productRun: ProductRunKey
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function submittedPlan(event: Parameters<ConversationNodeDefinition['match']>[0]): ProductChatRun | null {
  if (event.type !== 'tool/call' && event.type !== 'tool/ptc-dispatch-start' && event.type !== 'tool/ptc-dispatch') return null
  if (event.data.name !== 'exit_plan_mode') return null
  let args: unknown = event.data.arguments
  if (typeof args === 'string') {
    try { args = JSON.parse(args) }
    catch (_error) { return null }
  }
  if (!record(args) || typeof args.plan !== 'string' || insightPlanRoute(args.plan) !== 'web') return null
  const approved = event.type === 'tool/ptc-dispatch' && !event.data.isError
    && record(event.data.meta) && event.data.meta.approved === true
  const run = initial(String(event.type === 'tool/call' ? event.data.callId : event.data.subCallId),
    /^#\s+([^\r\n]+)/mu.exec(args.plan)?.[1] ?? '', approved)
  return reviewedWebPlan(args.plan)?.conference ? { ...run, conference: true } : run
}

function initial(callId: string, title = '', approved = true): ProductChatRun {
  // New DSH runs summarize pages. Older runs identify their excerpt flow on replay.
  return { callId, title, approved, runState: 'waiting', stage: 0, candidatePages: 0, availablePages: 0,
    summaryMode: true, evidence: 0, claims: 0, verifications: 0, failures: 0, elapsedMilliseconds: 0, reasons: [] }
}

function callIdFromPlanId(planId: string): string | undefined {
  const marker = ':approved-product-plan:'
  const start = planId.indexOf(marker)
  return start < 0 ? undefined : planId.slice(start + marker.length) || undefined
}

function eventPlanId(event: Parameters<ConversationNodeDefinition['match']>[0]): string | undefined {
  if (!event.type.startsWith('product/') || !record(event.data)) return undefined
  const data = event.data as Record<string, unknown>
  return typeof data.planId === 'string' ? data.planId : undefined
}

function stageNumber(value: unknown): number {
  return value === 'pages' ? 1 : value === 'evidence' ? 2 : value === 'claims' ? 3 : value === 'verification' ? 4 : 0
}

function count(value: unknown): number { return Array.isArray(value) ? value.length : 0 }

function includedPage(page: Partial<Pick<CandidatePage, 'screening'>>): boolean {
  return page.screening?.status !== 'excluded'
}

function checkpointProgress(checkpoint: {
  readonly discovery?: { readonly candidates?: { readonly items?: readonly CandidatePage[] } }
  readonly pages?: { readonly snapshots?: { readonly items?: readonly SourceSnapshot[] } }
  readonly failures?: readonly ProductFailure[]
}, conference = false) {
  const { discovery, pages, failures } = checkpoint
  return {
    ...pageProgress(discovery?.candidates?.items, pages?.snapshots?.items, conference),
    ...(Array.isArray(failures) && { materialFailures: failures.filter((failure: ProductFailure) => failure.stage === 'fetch') }),
  }
}

function pageProgress(candidates?: readonly CandidatePage[], snapshots?: readonly SourceSnapshot[], conference = false) {
  if (!candidates || !snapshots) return {}
  const available = snapshots.filter(page => page.status === 'available')
  const trail = available.some(page => page.materialLinks?.length) ? { materialTrail: { candidates, snapshots } } : {}
  if (conference) {
    // Keep discovery and follow-up counts separate even before the first linked page is scheduled.
    const outcomes = new Map(snapshots.map(page => [page.candidatePageId, page.status]))
    const conferenceDiscovery = { found: 0, excluded: 0 }
    const followedPages = { selected: 0, available: 0, failed: 0 }
    let candidatePages = 0, availablePages = 0
    for (const page of new Map(candidates.map(item => [item.candidatePageId, item])).values()) {
      const follow = page.discoveryChannel === 'material-link' || page.discoveryChannel?.endsWith(':conference-gap')
      const status = outcomes.get(page.candidatePageId)
      if (!follow) {
        conferenceDiscovery.found++
        if (page.screening?.status === 'excluded') conferenceDiscovery.excluded++
      }
      if (page.screening && page.screening.status !== 'selected') continue
      if (follow) {
        followedPages.selected++
        if (status === 'available') followedPages.available++
        if (status === 'failed') followedPages.failed++
      } else {
        candidatePages++
        if (status === 'available') availablePages++
      }
    }
    return { conferenceDiscovery, candidatePages, availablePages, followedPages, ...trail }
  }
  const followed = new Set(candidates.filter(page => page.discoveryChannel === 'material-link')
    .map(page => page.candidatePageId))
  if (!followed.size) return { candidatePages: candidates.length, availablePages: available.length, ...trail }
  const followOutcomes = [...new Map(snapshots.filter(page => followed.has(page.candidatePageId))
    .map(page => [page.candidatePageId, page.status] as const)).values()]
  return {
    ...trail,
    candidatePages: candidates.filter(page => !followed.has(page.candidatePageId) && includedPage(page)).length,
    availablePages: available.filter(page => !followed.has(page.candidatePageId)).length,
    followedPages: { selected: followed.size, available: followOutcomes.filter(status => status === 'available').length,
      failed: followOutcomes.filter(status => status === 'failed').length },
  }
}

function applyEvent(state: ProductChatRun, event: Parameters<ConversationNodeDefinition['match']>[0]): ProductChatRun {
  const data: Record<string, unknown> = record(event.data) ? event.data : {}
  if (event.type.startsWith('product/') && !(state.trace ?? []).some(entry => entry.seq === event.seq)) {
    const status = data.error || data.status === 'failed' || data.state === 'failed' ? 'failed'
      : event.type.includes('-request-') ? 'running' : event.type.includes('-result-') ? 'completed' : 'recorded'
    const prior = [...state.trace ?? []]
    const requestType = event.type.replace('-result-', '-request-')
    const requestIndex = event.type.includes('-result-') ? prior.findLastIndex(entry => entry.type === requestType
      && entry.status === 'running' && (typeof data.requestSeq === 'number' ? entry.seq === data.requestSeq
      : typeof data.candidatePageId !== 'string' || entry.page === data.candidatePageId)) : -1
    const request = prior[requestIndex]
    const duration = request === undefined ? undefined : Math.max(0, event.time - request.time)
    if (request !== undefined) prior[requestIndex] = { ...request, status, durationMilliseconds: duration ?? 0 }
    state = { ...state, trace: [...prior, {
      seq: event.seq, time: event.time, type: event.type, status,
      ...duration === undefined ? {} : { durationMilliseconds: duration },
      ...typeof data.candidatePageId === 'string' ? { page: data.candidatePageId } : {},
      ...(data.phase === 'reading' || data.phase === 'review' ? { phase: data.phase } : {}),
      ...typeof data.model === 'string' ? { model: data.model } : {},
      ...typeof data.user === 'string' ? { inputCharacters: data.user.length } : {},
      ...typeof data.text === 'string' ? { outputCharacters: data.text.length } : {},
      ...typeof data.error === 'string' ? { error: data.error } : {},
      ...Array.isArray(data.failures) ? { details: data.failures } : {},
      ...record(data.validation) ? { details: data.validation } : {},
      ...event.type === 'product/extraction-inspection-v1' ? { details: {
        kind: data.kind, accepted: data.accepted, issues: data.issues, reusedFrom: data.reusedFrom,
      } } : {},
    }] }
  }
  const planId = typeof data.planId === 'string' ? data.planId : state.planId
  switch (event.type) {
    case 'tool/result':
      return { ...state, approved: true }
    case 'product/background-run-v1': {
      const next = data.state === 'running' || data.state === 'completed' || data.state === 'failed' || data.state === 'cancelled'
        ? data.state : state.runState
      return { ...state, ...(planId === undefined ? {} : { planId }), runState: next,
        ...(typeof data.error === 'string' && data.error.length > 0 ? { reasons: [data.error] } : {}),
        stage: next === 'running' ? Math.max(1, state.stage) : state.stage,
        ...(data.deliveryStatus === 'blocked' || data.deliveryStatus === 'draft' || data.deliveryStatus === 'final'
          ? { deliveryStatus: data.deliveryStatus } : {}) }
    }
    case 'product/pages-v1':
      return { ...state, ...(planId === undefined ? {} : { planId }), stage: Math.max(1, state.stage),
        ...pageProgress(event.data.candidates, event.data.snapshots, state.conference) }
    case 'product/checkpoint-v1':
      return { ...state, ...(planId === undefined ? {} : { planId }), stage: Math.max(stageNumber(data.stage), state.stage),
        ...checkpointProgress(event.data, state.conference),
        ...(data.schemaVersion === 4 ? { summaryMode: true, claims: Math.max(state.claims, count(data.pageSummaries)),
          evidence: Math.max(state.evidence, count(data.pageSummaries)) }
          : data.schemaVersion === 1 || data.schemaVersion === 2 || data.schemaVersion === 3 ? { summaryMode: false } : {}),
        failures: count(data.failures), elapsedMilliseconds: typeof data.elapsedMilliseconds === 'number'
          ? data.elapsedMilliseconds : state.elapsedMilliseconds }
    case 'product/model-request-v1': case 'product/model-result-v1':
    case 'product/extraction-inspection-v1':
      return { ...state, summaryMode: false, stage: Math.max(2, state.stage) }
    case 'product/page-summary-request-v1': case 'product/page-summary-result-v1': {
      const done = (phase: 'reading' | 'review') => new Set((state.trace ?? [])
        .filter(item => item.type === 'product/page-summary-result-v1' && item.status === 'completed' && item.phase === phase)
        .map(item => item.page)).size
      return { ...state, summaryMode: true, stage: Math.max(2, state.stage),
        evidence: Math.max(state.evidence, done('reading')), claims: Math.max(state.claims, done('review')) }
    }
    case 'product/evidence-v1':
      return { ...state, summaryMode: false, ...(planId === undefined ? {} : { planId }),
        stage: Math.max(2, state.stage), evidence: count(data.items) }
    case 'product/claim-review-request-v1': case 'product/claim-review-result-v1':
    case 'product/claims-v1':
      return { ...state, summaryMode: false, ...(planId === undefined ? {} : { planId }), stage: Math.max(3, state.stage),
        claims: event.type === 'product/claims-v1' ? count(data.items) : state.claims }
    case 'product/cross-check-request-v1': case 'product/cross-check-result-v1':
    case 'product/verification-v1':
      return { ...state, summaryMode: false, ...(planId === undefined ? {} : { planId }), stage: Math.max(4, state.stage),
        verifications: event.type === 'product/verification-v1' ? state.verifications + 1 : state.verifications }
    case 'product/synthesis-request-v1': case 'product/synthesis-result-v1':
      return { ...state, ...(planId === undefined ? {} : { planId }), stage: Math.max(5, state.stage) }
    case 'product/report-v1':
      return { ...state, ...(planId === undefined ? {} : { planId }), stage: Math.max(5, state.stage),
        ...(typeof data.markdown === 'string' ? { report: data.markdown,
          reportHtml: typeof data.html === 'string' ? data.html : undefined } : {}) }
    case 'product/run-settlement-v1':
      return { ...state, ...(planId === undefined ? {} : { planId }), runState: 'completed', stage: 6,
        ...(data.status === 'blocked' || data.status === 'draft' || data.status === 'final'
          ? { deliveryStatus: data.status } : {}),
        ...(Array.isArray(data.unansweredQuestions) ? { unansweredQuestions: data.unansweredQuestions.flatMap(item =>
          record(item) && typeof item.questionId === 'string' && typeof item.text === 'string'
            ? [{ questionId: item.questionId, text: item.text }] : []) } : {}),
        reasons: Array.isArray(data.reasons) ? data.reasons.filter((item): item is string => typeof item === 'string') : state.reasons }
    default: return state
  }
}

/** One visible card per explicitly approved product plan. */
export const productChatDefinition: ConversationNodeDefinition<ProductChatRun> = {
  kind: 'product-insight-run', target: 'chat',
  match: (event) => {
    const plan = submittedPlan(event)
    if (plan !== null) return { id: plan.callId, role: 'start' }
    if (event.type === 'tool/result' && record(event.data.meta) && event.data.meta.approved === true) {
      return { id: String(event.data.message.toolCallId), role: 'update' }
    }
    const planId = eventPlanId(event)
    const callId = planId === undefined ? undefined : callIdFromPlanId(planId)
    return callId === undefined ? null : { id: callId, role: 'start' }
  },
  start: (_context, match) => {
    const plan = submittedPlan(match.event)
    if (plan !== null) return plan
    const planId = eventPlanId(match.event)
    const callId = planId === undefined ? undefined : callIdFromPlanId(planId)
    if (callId === undefined) throw new Error('Product investigation event has no approved plan identity')
    return applyEvent({ ...initial(callId), ...(planId === undefined ? {} : { planId }) }, match.event)
  },
  update: (context, match) => {
    const plan = submittedPlan(match.event)
    return plan === null ? applyEvent(context.state, match.event)
      : { ...context.state, ...(plan.conference && { conference: plan.conference }), title: plan.title || context.state.title,
        approved: context.state.approved || plan.approved }
  },
  buildViewNode: (context) => {
    const start = context.start ?? context.matches[0]
    if (context.state === undefined || start === undefined) return null
    return { key: context.key, kind: 'product-insight-run', id: context.id, target: 'chat', groupTree: 'turn',
      anchorSeq: (start.location.kind === 'step' || start.location.kind === 'turn' ? start.location.turn.end?.seq : undefined)
        ?? start.event.seq,
      location: start.event.type.startsWith('product/') ? { kind: 'session' } : start.location,
      visibility: context.state.approved ? 'visible' : 'hidden', data: context.state } satisfies ChatNode<'product-insight-run'>
  },
}

const zh = {
  firstRoundLimit: '首轮最多 {count} 页',
  webMethod: '调查方式 · 网页调查', officialStartingSite: '官网起点', openWebStart: '未指定官网，使用公开搜索', paperMethod: '调查方式 · 论文精读',
  conferenceTitle: '会议洞察', conferenceMethod: '调查方式 · 会议洞察', conferenceEdition: '届次',
  conferenceScope: '调查范围', conferenceTrack: '限定分会场', conferenceAgenda: '议程', findConferenceAgenda: '调查时查找本届议程',
  title: '洞察调查', waiting: '计划已批准，等待调查启动', running: '调查进行中', completed: '调查已完成',
  failed: '调查失败', cancelled: '调查已取消', final: '正式报告', draft: '调查草稿', blocked: '报告受阻',
  pages: '来源发现与网页抓取', evidence: '证据提取', review: '语义审核', verification: '独立佐证', report: '报告生成',
  summaryStage: '逐篇提要与全文审核', readingPhase: '逐篇提要', reviewPhase: '全文审核', summariesRead: '已生成提要（篇）', summariesReviewed: '已审核提要（篇）',
  pending: '待开始', active: '进行中', done: '已完成', sourcePages: '候选页 / 可用正文', evidenceCount: '有效证据',
  discoveredPages: '首轮发现候选', excludedPages: '筛除', captureRate: '首轮成功率', totalCaptured: '累计取得正文',
  firstRoundPages: '首轮入选 / 取得正文', followedPages: '跟进原始资料', followCaptured: '取得正文', followFailed: '抓取失败',
  materialTrail: '网页中的资料链接', linkOnly: '仅发现链接', awaitingCapture: '尚无抓取结果', materialPurpose: '跟进目的',
  claimCount: '已审核结论', verificationCount: '跨来源核验', failureCount: '失败操作', elapsed: '已用时', seconds: '秒',
  blockers: '未达标原因', reportContent: '报告正文', download: '下载 Markdown', downloadHtml: '下载 HTML',
  htmlContents: '目录', htmlSummary: '调查摘要', htmlCopy: '复制代码', htmlCopied: '已复制', htmlFootnotes: '脚注',
  trace: '研究过程与 Trace', traceDownload: '下载 Trace', all: '全部', traceStatus: '调用状态',
  traceNote: '仅展示已记录事件；字符数不是 token 数，调用成功不代表结论审核通过。',
  noReport: '调查已结算，但没有保存报告正文。',
  unanswered: '未回答的问题', followUp: '继续调查这个问题', draftOccupied: '输入框已有草稿，请先发送或清空。',
  followUpReady: '追问已填入输入框，修改后发送即可。',
  followUpPrompt: '请针对上次“{title}”调查中未回答的问题继续调查：{question}\n\n请先制定范围更窄的新计划，核对原网页正文与引用；如果我提供了来源线索，请优先检查。不要把旧报告或搜索摘要直接当作新证据。',
} as const
type ProductRunKey = keyof typeof zh
const en: Record<ProductRunKey, string> = {
  firstRoundLimit: 'Up to {count} first-round pages',
  webMethod: 'Method · Web investigation', officialStartingSite: 'Official starting site', openWebStart: 'Public search (no official site specified)', paperMethod: 'Method · Paper review',
  conferenceTitle: 'Conference insight', conferenceMethod: 'Method · Conference insight', conferenceEdition: 'Edition',
  conferenceScope: 'Scope', conferenceTrack: 'Selected track', conferenceAgenda: 'Agenda', findConferenceAgenda: 'Look for this edition’s agenda during the investigation',
  title: 'Insight investigation', waiting: 'Plan approved; waiting to start', running: 'Investigation running', completed: 'Investigation completed',
  failed: 'Investigation failed', cancelled: 'Investigation cancelled', final: 'Final report', draft: 'Investigation draft', blocked: 'Report blocked',
  pages: 'Source discovery and page capture', evidence: 'Evidence extraction', review: 'Semantic review', verification: 'Independent corroboration', report: 'Report synthesis',
  summaryStage: 'Page summaries and full-text review', readingPhase: 'Page summary', reviewPhase: 'Full-text review', summariesRead: 'Pages summarized', summariesReviewed: 'Pages reviewed',
  pending: 'Pending', active: 'Running', done: 'Completed', sourcePages: 'Candidates / captured pages', evidenceCount: 'Accepted evidence',
  discoveredPages: 'Initial candidates', excludedPages: 'Excluded', captureRate: 'Initial capture rate', totalCaptured: 'Total pages captured',
  firstRoundPages: 'Initially selected / captured', followedPages: 'Original sources selected for follow-up', followCaptured: 'Captured', followFailed: 'Failed to capture',
  materialTrail: 'Resource links found on pages', linkOnly: 'Discovered link only', awaitingCapture: 'No capture result yet', materialPurpose: 'Reason for following',
  claimCount: 'Reviewed claims', verificationCount: 'Cross-source checks', failureCount: 'Failed operations', elapsed: 'Elapsed', seconds: 'seconds',
  blockers: 'Delivery blockers', reportContent: 'Report content', download: 'Download Markdown', downloadHtml: 'Download HTML',
  htmlContents: 'Contents', htmlSummary: 'Investigation summary', htmlCopy: 'Copy code', htmlCopied: 'Copied', htmlFootnotes: 'Footnotes',
  trace: 'Research process and Trace', traceDownload: 'Download Trace', all: 'All', traceStatus: 'Call status',
  traceNote: 'Recorded events only; character counts are not tokens. Successful calls do not establish valid conclusions.',
  noReport: 'The investigation settled without a saved report body.',
  unanswered: 'Unanswered questions', followUp: 'Investigate this question',
  draftOccupied: 'The composer has a draft. Send or clear it first.',
  followUpReady: 'The follow-up is in the composer. Edit and send it when ready.',
  followUpPrompt: 'Continue investigating this unanswered question from “{title}”: {question}\n\nFirst prepare a narrower new plan. Check source pages and citations; prioritize any source leads I provide. Do not treat the previous report or search snippets as new evidence.',
}

function MaterialLink({ url, label }: { url: string; label: string }) {
  return /^https?:\/\//iu.test(url) ? <a href={url} target="_blank" rel="noreferrer">{label || url}</a> : <>{label || url}</>
}

function MaterialTrail({ trail, failures, t }: { trail: NonNullable<ProductChatRun['materialTrail']>
  failures?: readonly ProductFailure[] | undefined } & PropsLocale<'productRun'>) {
  const [open, setOpen] = useState(false)
  const groups = useMemo(() => {
    if (!open) return null
    const parents = new Map(trail.candidates.map(page => [page.candidatePageId, page]))
    const targets = new Map(trail.candidates.filter(includedPage).map(page => [page.url, page]))
    for (const page of trail.candidates) for (const via of page.followedFrom ?? []) targets.set(via.url, page)
    const snapshots = new Map(trail.snapshots.map(snapshot => [snapshot.candidatePageId, snapshot]))
    const messages = new Map(failures?.map(failure => [failure.failureId, failure.message]))
    return [...snapshots.values()].flatMap((snapshot) => {
      if (snapshot.status !== 'available' || !snapshot.materialLinks?.length) return []
      const parent = parents.get(snapshot.candidatePageId)
      if (!parent) return []
      const links = snapshot.materialLinks.toSorted((a, b) => Number(targets.has(b.url)) - Number(targets.has(a.url)))
      return <details key={parent.candidatePageId}>
        <summary>{parent.title || parent.url} · {snapshot.materialLinks.length}</summary>
        <MaterialLink url={parent.url} label={parent.url} />
        <ul>{links.map((link) => {
          const target = targets.get(link.url)
          const capture = target && snapshots.get(target.candidatePageId)
          const status = capture ? (capture.status === 'available' ? 'followCaptured' : 'followFailed')
            : (target ? 'awaitingCapture' : 'linkOnly')
          const reason = target?.followedFrom?.find(via => via.candidatePageId === parent.candidatePageId && via.url === link.url)?.reason
          const error = capture?.status === 'failed' && messages.get(capture.failureId)
          return <li key={link.url}><MaterialLink url={link.url} label={link.label} /> · {t(status)}
            {error && <> · {error}</>}
            {reason && <div>{t('materialPurpose')} · {reason}</div>}
          </li>
        })}</ul>
      </details>
    })
  }, [open, trail, failures, t])
  return <details className={css.details} onToggle={(event) => { setOpen(event.currentTarget.open) }}>
    <summary>{t('materialTrail')}</summary>{groups}
  </details>
}

function ProductFollowUpQuestions({ run, t, useInput, inputActions }: Pick<ChatNodeViewProps<'product-insight-run'>,
  'useInput' | 'inputActions'> & { run: ProductChatRun } & PropsLocale<'productRun'>) {
  const input = useInput(state => state)
  const [notice, setNotice] = useState('')
  return <section className={css.details} aria-label={t('unanswered')}>
    <strong>{t('unanswered')}</strong>
    <ul className={css.followUps}>{run.unansweredQuestions?.map(question => <li key={question.questionId}>
      <span>{question.text}</span>
      <button type="button" onClick={() => {
        if (input.draft.length > 0 || input.attachmentIds.length > 0) { setNotice(t('draftOccupied')); return }
        const prompt = t('followUpPrompt').replace(/\{(title|question)\}/gu,
          (_match, key: string) => key === 'title' ? run.title || t(run.conference ? 'conferenceTitle' : 'title') : question.text)
        inputActions.setDraft(prompt)
        inputActions.persistDraft()
        setNotice(t('followUpReady'))
      }}>{t('followUp')}</button>
    </li>)}</ul>
    {notice && <p role="status">{notice}</p>}
  </section>
}

function downloadProductTrace(run: ProductChatRun): void {
  downloadFile(new Blob([JSON.stringify({ schemaVersion: 1, planId: run.planId,
    state: run.runState, deliveryStatus: run.deliveryStatus, events: run.trace ?? [] }, null, 2)],
  { type: 'application/json;charset=utf-8' }), run.conference ? 'conference-insight-trace.json' : 'product-insight-trace.json')
}

function downloadFile(file: Blob, filename: string): void {
  const url = URL.createObjectURL(file)
  const anchor = document.createElement('a')
  anchor.href = url; anchor.download = filename; anchor.click()
  setTimeout(() => { URL.revokeObjectURL(url) }, 1000)
}

/** Historical final settlements can carry a success message in their reasons list. */
function deliveryBlockers(run: ProductChatRun): string[] {
  return run.deliveryStatus === 'final' ? [] : [...new Set(run.reasons)]
}

const htmlTags = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'TABLE', 'THEAD', 'TBODY',
  'TR', 'TH', 'TD', 'BLOCKQUOTE', 'PRE', 'CODE', 'STRONG', 'EM', 'DEL', 'BR', 'HR', 'A', 'SUP', 'SUB', 'SPAN', 'DIV', 'DETAILS', 'SUMMARY'])
const escapeHtml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;')

const productHtmlStyles = `
:root{color-scheme:light;--ink:#243340;--muted:#556575;--line:#dbe2e7;--accent:#176b70}
*{box-sizing:border-box}html{scroll-padding-top:24px}body{margin:0;background:#f4f6f5;color:var(--ink);font:16px/1.8 system-ui,"Microsoft YaHei",sans-serif}
a{color:var(--accent);text-underline-offset:3px;overflow-wrap:anywhere}.header{max-width:1120px;margin:auto;padding:44px 28px 22px}.header h1{font-size:30px;line-height:1.45;margin:12px 0}
.status{display:inline-block;padding:4px 12px;background:#e4eeec;border-radius:6px;font-weight:600}.summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin:22px 0}
.summary div{padding:10px 12px;background:#fff;border:1px solid var(--line);border-radius:6px}.summary dt{color:var(--muted);font-size:13px}.summary dd{margin:3px 0 0;font-weight:650}
.notice{border-left:4px solid #bd833b;padding:8px 18px;background:#fff9ee;margin:18px 0}.layout{max-width:1120px;margin:auto;display:grid;grid-template-columns:210px minmax(0,1fr);gap:30px;padding:0 28px 60px}
nav{position:sticky;top:24px;align-self:start;max-height:90vh;overflow:auto;font-size:13px}nav h2{font-size:15px}nav ul{list-style:none;padding:0}nav li{margin:9px 0}nav a{text-decoration:none;color:var(--muted)}
a.product-citation{position:relative;top:-0.5em;font-size:0.72em;line-height:0;vertical-align:baseline;text-decoration:none;border-bottom:0;white-space:nowrap;margin-inline:0.08em;font-weight:400}
article img{max-width:100%;height:auto}article{min-width:0;background:#fff;border:1px solid var(--line);border-radius:8px;padding:30px 40px 48px}h1,h2,h3,h4{line-height:1.5}h2{font-size:23px;margin:42px 0 18px;border-bottom:1px solid var(--line);padding-bottom:10px}
p{margin:14px 0;overflow-wrap:anywhere}li{margin:6px 0}ul,ol{padding-left:1.5em}table{border-collapse:collapse;display:block;overflow-x:auto;max-width:100%;font-size:14px;margin:22px 0}
th,td{border-bottom:1px solid var(--line);padding:11px;vertical-align:top;min-width:100px}th{background:#edf3f2;text-align:left}tr:nth-child(even){background:#f8faf9}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f3f5f7;padding:16px}blockquote{border-left:3px solid #93b6b4;margin:20px 0;padding:8px 18px;color:var(--muted);background:#f7faf9}
@media(max-width:800px){.layout{display:block;padding:0 14px 30px}.header{padding:24px 18px 12px}.header h1{font-size:24px}nav{position:static;max-height:180px;margin-bottom:18px}.paper{padding:20px}}
@media print{body{background:#fff;font-size:11pt}.header{padding:0}.layout{display:block;padding:0}nav{display:none}article{border:0;padding:0}table{display:table;font-size:9pt}a{color:inherit}}
`

// Imported sessions may also contain a document. Check it in an inert template before exposing it as a download.
function savedOfflineReport(html?: string, markdown = ''): { html: string; markdown: string } | undefined {
  if (!html) return undefined
  // The writer places the offline policy before any content that could request a resource.
  const start = html.indexOf('<head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"')
  if (start < 0 || !/^<!doctype html><html(?: [a-z-]+="[^"<>]*")*>$/iu.test(html.slice(0,start))) return undefined
  const doc = document.createElement('template')
  doc.innerHTML = html
  const root = doc.content
  const meta = [...root.querySelectorAll('meta[http-equiv]')]
  if (meta.length !== 1 || meta[0]?.getAttribute('http-equiv')?.toLowerCase() !== 'content-security-policy'
    || meta[0].getAttribute('content') !== "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'") return undefined
  if (root.querySelector('script,link,base,iframe,object,embed,form,svg,math,template,video,audio,source,[srcset],[srcdoc]')) return undefined
  for (const el of root.querySelectorAll('*')) {
    for (const a of el.attributes) {
      if (a.name.startsWith('on')) return undefined
      if (a.name === 'src' && (el.tagName !== 'IMG' || !productRaster.test(a.value))) return undefined
      if (a.name === 'href' && (el.tagName !== 'A' || !/^(?:#|https?:\/\/)/iu.test(a.value))) return undefined
    }
  }
  const internal = 'a[href^="#"]'
  const citationNumber = (a: Element) => {
    if (a.closest('nav,[role="navigation"]')) return undefined
    const label = a.textContent.trim()
    return /^\[(\d+)\]$/u.exec(label)?.[1] ?? ((a.closest('sup') || a.querySelector('sup') || a.getAttribute('role') === 'doc-noteref')
      && /^\d+$/u.test(label) ? label : undefined)
  }
  if (![...root.querySelectorAll(internal)].some(citationNumber)) return { html, markdown }
  const report = new DOMParser().parseFromString(html, 'text/html')
  const targets = new Map<string, string | undefined>()
  for (const a of report.querySelectorAll(internal)) {
    const number = citationNumber(a)
    if (!number) continue
    const hash = a.getAttribute('href') ?? ''
    const target = report.getElementById(hash.slice(1))
    const list = target?.matches('ol') ? target : target?.querySelector(':scope > ol:only-of-type')
    const numberedEntry = list && !list.matches('[start],[reversed]') && !list.querySelector(':scope > li[value]')
      ? list.querySelectorAll(':scope > li')[Number(number) - 1] : undefined
    const entry = target?.closest('li,dd,p,a[href]') ?? numberedEntry
    const links = entry?.matches('a') ? [entry] : [...entry?.querySelectorAll('a[href]') ?? []]
    const urls = new Set(links.map(link => link.getAttribute('href') ?? '').filter(href => /^https?:\/\//iu.test(href)))
    const [url] = urls.size === 1 ? urls : []
    const source = url && URL.canParse(url) ? new URL(url) : undefined
    const href = source && !source.username && !source.password ? source.href : undefined
    targets.set(number + hash, href)
    if (href) {
      a.setAttribute('href', href)
      a.setAttribute('target', '_blank')
      a.setAttribute('rel', 'noopener noreferrer')
    } else {
      a.removeAttribute('href')
      a.setAttribute('title', '此编号缺少可确认的来源网址')
    }
  }
  const direct = markdown.replace(/\[(?:\\\[(\d+)\\\]|(\d+))\]\(<(#[^<>\s]+)>\)/gu,
    (whole, bracketed: string | undefined, bare: string | undefined, hash: string) => {
      const number = bracketed ?? bare
      if (number === undefined || !targets.has(number + hash)) return whole
      const href = targets.get(number + hash)
      return href ? `[\\[${number}\\]](<${href}>)` : `\\[${number}\\]`
    })
  return { html: '<!doctype html>' + report.documentElement.outerHTML, markdown: direct }
}

/** Produce a self-contained, script-free HTML report from the saved product Markdown. */
export function exportProductHtml(run: ProductChatRun, t: PropsLocale<'productRun'>['t']): string {
  const authored = savedOfflineReport(run.reportHtml)
  if (authored) return authored.html
  if (run.report === undefined) throw new Error('Product HTML export requires a saved report')
  const template = document.createElement('template')
  template.innerHTML = renderToStaticMarkup(<ProductReport text={run.report}
    labels={{ code: { copyLabel: t('htmlCopy'), copiedLabel: t('htmlCopied') }, footnotes: t('htmlFootnotes') }} />)
  const headings: { id: string; text: string; level: number }[] = []
  const serialize = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return escapeHtml(node.textContent ?? '')
    if (!(node instanceof Element)) return ''
    if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'SVG', 'MATH', 'BUTTON'].includes(node.tagName)) return ''
    if (node.tagName === 'IMG') {
      const src = node.getAttribute('src') ?? '', alt = escapeHtml(node.getAttribute('alt') ?? '')
      return productRaster.test(src) ? '<img alt="' + alt + '" src="' + src + '">' : alt
    }
    const children = [...node.childNodes].map(serialize).join('')
    if (!htmlTags.has(node.tagName)) return children
    const tag = node.tagName.toLowerCase()
    let attributes = ''
    if (/^H[1-6]$/u.test(node.tagName)) {
      const id = `section-${headings.length + 1}`
      headings.push({ id, text: node.textContent, level: Number(node.tagName.slice(1)) })
      attributes = ` id="${id}"`
    } else if (node.tagName === 'A') {
      const href = node.getAttribute('href')
      if (href !== null && (/^#[\w:.-]+$/u.test(href) || /^https?:\/\//iu.test(href))) {
        attributes = ` href="${escapeHtml(href)}"${href.startsWith('#') ? '' : ' target="_blank" rel="noopener noreferrer"'}`
        if (/^\[\d+\]$/u.test(node.textContent)) attributes += ' class="product-citation"'
      }
    }
    return ['BR', 'HR'].includes(node.tagName) ? `<${tag}>` : `<${tag}${attributes}>${children}</${tag}>`
  }
  const reportTitle = template.content.querySelector('h1')
  const body = [...template.content.childNodes].map(serialize).join('')
  const title = reportTitle?.textContent || run.title || t(run.conference ? 'conferenceTitle' : 'title')
  const contents = headings.filter(heading => heading.level <= 2)
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
    <title>${escapeHtml(title)}</title><style>${productHtmlStyles}</style></head><body>
    <div class="layout"><nav aria-label="${escapeHtml(t('htmlContents'))}"><h2>${escapeHtml(t('htmlContents'))}</h2><ul>${contents.map(heading =>
      `<li><a href="#${heading.id}">${escapeHtml(heading.text)}</a></li>`).join('')}</ul></nav><article class="paper">${body}</article></div></body></html>`
}

/**
 * Download one inert, self-contained HTML report.
 * @param html - Prepared offline report document.
 * @param filename - Download name for the selected investigation method.
 */
export function downloadProductHtml(html: string, filename = 'product-insight-report.html'): void {
  downloadFile(new Blob([html], { type: 'text/html;charset=utf-8' }), filename)
}

function stageState(run: ProductChatRun, index: number): 'pending' | 'active' | 'done' {
  if (run.stage > index || run.runState === 'completed') return 'done'
  return run.stage === index && run.runState === 'running' ? 'active' : 'pending'
}

/** Render durable product workflow stages and the saved report without invoking the Agent. */
export function ProductRunCard({ node, t, useInput, inputActions }: Pick<ChatNodeViewProps<'product-insight-run'>,
  'node' | 'useInput' | 'inputActions'> & PropsLocale<'productRun'>) {
  const run = node.data
  const investigationLabel = t(run.conference ? 'conferenceTitle' : 'title')
  const reportFilename = run.conference ? 'conference-insight-report' : 'product-insight-report'
  const markdown = run.report
  const authored = useMemo(() => savedOfflineReport(run.reportHtml, markdown), [run.reportHtml, markdown])
  const [previewOpen, setPreviewOpen] = useState(false)
  const [traceStatus, setTraceStatus] = useState('all')
  const stages: readonly (readonly [ProductRunKey, number])[] = run.summaryMode
    ? [['pages', 1], ['summaryStage', 2], ['report', 5]]
    : [['pages', 1], ['evidence', 2], ['review', 3], ...(run.verifications > 0 ? [['verification', 4] as const] : []), ['report', 5]]
  const status = run.runState === 'completed' ? run.deliveryStatus ?? 'completed' : run.runState
  const blockers = deliveryBlockers(run)
  const capturingDuringReview = run.summaryMode && run.runState === 'running' && run.stage === 2
    && !run.trace?.some(event => event.type === 'product/pages-v1' || event.type === 'product/checkpoint-v1')
  const readingPages = capturingDuringReview ? new Set(run.trace?.flatMap(event =>
    event.type === 'product/page-summary-request-v1' && event.page ? [event.page] : [])).size : 0
  return <section className={css.card} data-product-insight-run={node.id} aria-label={investigationLabel}>
    <header className={css.header}>
      <div>
        <h3>{run.title || investigationLabel}</h3>
        <p>{run.title && run.conference && <>{investigationLabel} · </>}{t(status)}</p>
      </div>
      {run.runState === 'running' && <span className={css.pulse} aria-hidden="true" />}
    </header>
    <ol className={css.stages}>{stages.map(([label, index]) => {
      const state = index === 1 && capturingDuringReview ? 'active' : stageState(run, index)
      return <li key={label} data-state={state}><span aria-hidden="true">{state === 'done' ? '✓' : state === 'active' ? '●' : '○'}</span>
        <span>{t(label)}</span><small>{t(state)}</small></li>
    })}</ol>
    <dl className={css.stats}>
      {run.conference ? <>
        <div><dt>{t('discoveredPages')}</dt><dd>{run.conferenceDiscovery?.found ?? '—'}</dd>
          {run.conferenceDiscovery && <small>{t('excludedPages')} {run.conferenceDiscovery.excluded}</small>}</div>
        <div><dt>{t('firstRoundPages')}</dt><dd>{run.conferenceDiscovery ? `${run.candidatePages} / ${run.availablePages}` : '— / —'}</dd>
          {run.candidatePages > 0 && <small>{t('captureRate')} {Math.round(run.availablePages * 1000 / run.candidatePages) / 10}%</small>}</div>
      </> : <div><dt>{t(run.followedPages ? 'firstRoundPages' : 'sourcePages')}</dt><dd>{capturingDuringReview ? `— / ≥${readingPages}` : `${run.candidatePages} / ${run.availablePages}`}</dd></div>}
      {run.followedPages && <div><dt>{t('followedPages')}</dt><dd>{run.followedPages.selected}</dd>
        <small>{t('followCaptured')} {run.followedPages.available} · {t('followFailed')} {run.followedPages.failed}</small></div>}
      {run.conference && <div><dt>{t('totalCaptured')}</dt>
        <dd>{run.conferenceDiscovery ? run.availablePages + (run.followedPages?.available ?? 0) : '—'}</dd></div>}
      <div><dt>{t(run.summaryMode ? 'summariesRead' : 'evidenceCount')}</dt><dd>{run.evidence}</dd></div>
      <div><dt>{t(run.summaryMode ? 'summariesReviewed' : 'claimCount')}</dt><dd>{run.claims}</dd></div>
      {run.verifications > 0 && <div><dt>{t('verificationCount')}</dt><dd>{run.verifications}</dd></div>}
      <div><dt>{t('failureCount')}</dt><dd>{run.failures}</dd></div>
      <div><dt>{t('elapsed')}</dt><dd>{Math.round(run.elapsedMilliseconds / 1000)} {t('seconds')}</dd></div>
    </dl>
    {run.materialTrail && <MaterialTrail trail={run.materialTrail} failures={run.materialFailures} t={t} />}
    <details className={css.details}>
      <summary>{t('trace')} · {run.trace?.length ?? 0}</summary>
      <p>{t('traceNote')}</p>
      <label>{t('traceStatus')} <select value={traceStatus} onChange={(event) => { setTraceStatus(event.target.value) }}>
        <option value="all">{t('all')}</option><option value="running">{t('active')}</option>
        <option value="completed">{t('done')}</option><option value="failed">{t('failed')}</option>
      </select></label>
      <button type="button" onClick={() => { downloadProductTrace(run) }}>{t('traceDownload')}</button>
      <ol>{(run.trace ?? []).filter(entry => traceStatus === 'all' || entry.status === traceStatus).map(entry =>
        <li key={entry.seq}><details><summary>{new Date(entry.time).toLocaleTimeString()} · {entry.type}{entry.phase ? ' · ' + t(entry.phase === 'review' ? 'reviewPhase' : 'readingPhase') : ''} · {entry.status}</summary>
          <pre>{JSON.stringify(entry, null, 2)}</pre></details></li>)}</ol>
    </details>
    {blockers.length > 0 && <details className={css.details}>
      <summary>{t('blockers')} · {blockers.length}</summary><ul>{blockers.map(reason => <li key={reason}>{reason}</li>)}</ul>
    </details>}
    {run.runState === 'completed' && run.report !== undefined && run.unansweredQuestions?.length
      ? <ProductFollowUpQuestions run={run} t={t} useInput={useInput} inputActions={inputActions} /> : null}
    {markdown !== undefined ? <section className={css.report}>
      <div className={css.reportHeader}><strong>{t(run.deliveryStatus ?? 'draft')}</strong>
        <div className={css.reportActions}>
          <button type="button" onClick={() => {
            const file = new Blob([authored?.markdown ?? productReportMarkdown(markdown)], { type: 'text/markdown;charset=utf-8' })
            downloadFile(file, reportFilename + '.md')
          }}>{t('download')}</button>
          <button type="button" onClick={() => {
            downloadProductHtml(exportProductHtml(run, t), reportFilename + '.html')
          }}>{t('downloadHtml')}</button>
        </div></div>
      <details onToggle={(e) => { setPreviewOpen(e.currentTarget.open) }}><summary>{t('reportContent')}</summary>
        {authored ? previewOpen && <iframe className={css.reportFrame} sandbox="allow-popups allow-popups-to-escape-sandbox"
          referrerPolicy="no-referrer" title={t('reportContent')} srcDoc={authored.html} />
          : <ProductReport text={markdown} labels={{ code: { copyLabel: t('htmlCopy'), copiedLabel: t('htmlCopied') }, footnotes: t('htmlFootnotes') }} />}
      </details>
    </section> : run.runState === 'completed' && <p role="note">{t('noReport')}</p>}
  </section>
}

/** Existing Conversation projection and Chat slot own updates and placement. */
export const inject = ['slots', 'locale', 'uiConversation']

function reviewedUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const site = new URL(value)
    return ['https:', 'http:'].includes(site.protocol) && !site.username && !site.password ? site.href : undefined
  } catch { return undefined }
}

/** Recover the method and source links from the execution block shown for approval. */
function reviewedWebPlan(markdown: string) {
  let value: unknown
  try { value = JSON.parse(readProductPlanBlock(markdown)) }
  catch { return undefined }
  if (!record(value) || !record(value.product) || typeof value.product.name !== 'string'
    || typeof value.product.developer !== 'string') return undefined
  const officialSite = 'officialUrl' in value.product ? reviewedUrl(value.product.officialUrl) : null
  const conference = value.conference
  if (officialSite && value.schemaVersion === 2 && conference === undefined && Array.isArray(value.questions)
    && value.questions.length >= 2 && value.questions.length <= 10) {
    const requested = record(value.limits) ? value.limits.maximumCandidatePages : undefined
    try { return { officialSite, pageLimit: firstRoundPageLimit('product', value.questions.length, requested) } }
    catch { return { officialSite } }
  }
  if (value.schemaVersion !== 2 || !record(conference) || typeof conference.edition !== 'string'
    || !conference.edition.trim()) return { officialSite }
  return { officialSite, conference: { edition: conference.edition.trim(), agenda: reviewedUrl(conference.agendaUrl),
    scope: typeof value.scope === 'string' ? value.scope.trim() : undefined,
    track: typeof conference.track === 'string' ? conference.track.trim() : undefined } }
}

/** Show the investigation method, source links and conference edition alongside the approval controls. */
export function InsightPlanMethod({ review, t }: Pick<PropsRuntime<'conversation.plan-review.actions'>, 'review'> & PropsLocale<'productRun'>) {
  const route = insightPlanRoute(review.plan)
  if (route === 'academic') return <span>{t('paperMethod')}</span>
  if (route !== 'web') return null
  const plan = reviewedWebPlan(review.plan)
  const conference = plan?.conference
  return <span>{t(conference ? 'conferenceMethod' : 'webMethod')}
    {conference && <> · {t('conferenceEdition')} <bdi>{conference.edition}</bdi></>}
    {conference?.scope && <> · {t('conferenceScope')} <bdi>{conference.scope}</bdi></>}
    {conference?.track && <> · {t('conferenceTrack')} <bdi>{conference.track}</bdi></>}
    {plan?.officialSite === null && !conference ? <> · {t('openWebStart')}</>
      : plan?.officialSite && <> · {t('officialStartingSite')} <bdi>{plan.officialSite}</bdi></>}
    {plan?.pageLimit !== undefined && <> · {t('firstRoundLimit').replace('{count}', String(plan.pageLimit))}</>}
    {conference && <> · {conference.agenda ? <>{t('conferenceAgenda')} <bdi>{conference.agenda}</bdi></>
      : t('findConferenceAgenda')}</>}</span>
}

/** Install the product investigation card in the standard Chat transcript. */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('productRun', { zh, en }), 'productRun: locale')
  ctx.effect(() => ctx.uiConversation.events.register(productChatDefinition), 'productRun: chat definition')
  ctx.slots.inject('conversation.plan-review.actions', () => ctx.slots.register({
    name: 'conversation.plan-review.actions', id: 'insight-method', locale: 'productRun',
  }, InsightPlanMethod))
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node', key: 'product-insight-run', locale: 'productRun',
  }, ProductRunCard))
}
