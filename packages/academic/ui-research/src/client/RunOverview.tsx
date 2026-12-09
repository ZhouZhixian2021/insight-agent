import { useEffect, useState } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { AcademicResearchProgressActivityView, AcademicResearchProgressStage, AcademicResearchProgressStatus } from '@deepseek-ai/dsh-api-academic-research-controller/types'
import type { RunView } from './run-types.ts'
import type { RunKey } from './run-locales.ts'
import css from './RunPanel.module.css'

type Copy = PropsLocale<'academicRun'>
type StageStatus = AcademicResearchProgressStatus | 'stopped'
const groups = [
  ['searchAndSelect', ['retrieval', 'screening']], ['fulltextStage', ['fulltext']],
  ['paperReading', ['extraction']], ['writingReport', ['analysis', 'report']],
] as const
const clock = (iso?: string | null) => iso ? Date.parse(iso) : NaN
const duration = (ms: number) => {
  if (!Number.isFinite(ms)) return '—'
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':')
}

function fixedReadingTarget(q6?: {
  readonly fixedReadingList?: true
  readonly plan: { readonly inclusionTargets?: { readonly target: number } }
} | null): number | undefined {
  return q6?.fixedReadingList ? q6.plan.inclusionTargets?.target : undefined
}

function stageStatus(states: readonly AcademicResearchProgressStatus[], view: RunView): StageStatus {
  if (states.includes('running')) return view.phase === 'error' && view.reason !== 'connection'
    ? view.reason === 'cancelled' ? 'cancelled' : 'stopped' : 'running'
  for (const status of ['failed', 'cancelled', 'partial_success'] as const) if (states.includes(status)) return status
  if (states.includes('pending')) return states.includes('success') && view.phase === 'running' ? 'running' : 'pending'
  return states.includes('success') ? 'success' : 'not_run'
}

/** Use one client clock for a connected run. Terminal and disconnected views use the last observed time. */
function useRunTime(view: RunView, live: boolean) {
  const progress = view.progress
  const ticking = live && view.phase === 'running' && progress?.latestEvent.code !== 'run_completed' && progress?.latestEvent.code !== 'run_cancelled'
  const observed = clock(progress?.updatedAt ?? view.updatedAt)
  const [tick, setTick] = useState({ observed: NaN, extra: 0 })
  useEffect(() => {
    if (!ticking || !Number.isFinite(observed)) return
    const received = performance.now()
    const timer = setInterval(() => { setTick({ observed, extra: performance.now() - received }) }, 1000)
    return () => { clearInterval(timer) }
  }, [ticking, observed])
  return { now: observed + (ticking && tick.observed === observed ? tick.extra : 0), observed }
}

function stageInfo(view: RunView, names: readonly AcademicResearchProgressStage[], now: number) {
  const p = view.progress
  if (!p) {
    if (view.phase !== 'settled') return { state: 'pending' as const, ms: NaN }
    const source = view.value
    const state = names[0] === 'analysis' ? (source.synthesis.status === 'completed' ? 'success'
      : source.synthesis.status === 'blocked' ? 'not_run' : source.synthesis.status)
      : names[0] === 'retrieval' ? source.stages.search : names[0] === 'fulltext' ? source.stages.fulltext : source.stages.extraction
    return { state, ms: NaN }
  }
  const rows = names.map((name) => {
    const s = p.stages[name]
    if (name !== 'fulltext' || !view.fulltextFinishedAt || !s.totalItems || s.completedItems < s.totalItems) return s
    const n = p.counts.availableFulltextPapers
    const target = fixedReadingTarget(view.q6)
    const status: AcademicResearchProgressStatus = n === 0 ? 'failed' : n >= (target ?? s.totalItems) ? 'success' : 'partial_success'
    return { ...s, status, completedAt: view.fulltextFinishedAt }
  })
  const measured = rows.filter(s => s.startedAt)
  const start = Math.min(...measured.map(s => clock(s.startedAt)))
  const end = Math.max(...measured.map(s => s.completedAt ? clock(s.completedAt) : now))
  return { state: stageStatus(rows.map(s => s.status), view), ms: end - start }
}

/** Name the actual paper operation, grouping only work on distinct versions. */
export function paperActivityLabel(a: Extract<AcademicResearchProgressActivityView, { kind: 'paper' }>): RunKey {
  if (a.operation === 'waiting_retry') return 'retryingNow'
  if (a.stage === 'fulltext') return 'fetchingNow'
  if (a.operation === 'paper_summary') return 'summarizingNow'
  if (a.operation === 'paper_summary_review') return 'auditingNow'
  return `operation_${a.operation}`
}

/** Always-visible stages, quantities and simultaneous work from this run. */
export function RunOverview({ view, live, t }: Copy & { view: RunView; live: boolean }) {
  const { now, observed } = useRunTime(view, live)
  const p = view.progress, value = view.phase === 'settled' ? view.value : undefined
  const counts = p?.counts
  const coverage = value?.retrievalRun.coverageSummary
  const reading = value ?? view.reading
  const candidates = view.q6 ?? value?.q6
  const batches = candidates?.batches
  const decisions = batches && 'value' in batches ? batches.value.decisions : []
  const attempted = new Set(decisions.filter(d => d.action === 'schedule_batch').flatMap(d => d.workVersionIds)).size
  const target = fixedReadingTarget(candidates)
  const selected = target ?? counts?.totalPapers
  const summaries = reading?.papers.filter(paper => 'reviewedParagraphCount' in paper && (paper.reviewedParagraphCount ?? 0) > 0).length
  const summaryMode = candidates?.fixedReadingList || reading?.papers.some(paper => 'reviewedParagraphCount' in paper)
  const time = p ? p.elapsedMs + (now - observed) : now - clock(view.startedAt)
  const activity = new Map<RunKey, Set<string>>()
  const providers = new Set<string>()
  for (const a of p?.activities ?? []) {
    if (a.kind === 'provider' && a.status === 'running') providers.add(a.providerId)
    if (a.kind !== 'paper') continue
    const label = paperActivityLabel(a)
    const ids = activity.get(label) ?? new Set<string>()
    ids.add(a.workVersionId)
    activity.set(label, ids)
  }
  const screening = p?.activities.find(a => a.kind === 'screening' && a.operation === 'candidate_review')
  const stats: [RunKey, number | null | undefined][] = [
    ['discoveredRecords', counts?.discoveredRecords ?? coverage?.discoveredRecords],
    ['deduplicatedWorks', p?.stages.screening.startedAt ? counts?.deduplicatedWorks : coverage?.deduplicatedWorks],
    [target === undefined ? 'selectedPapers' : 'fulltextTarget', selected],
    ...(candidates?.fixedReadingList && attempted ? [['attemptedPapers', attempted] as [RunKey, number]] : []),
  ]
  const acquired = counts?.availableFulltextPapers ?? coverage?.availableFulltextWorks
  const stageDetail = {
    searchAndSelect: counts ? `${t('progressQueries')} ${counts.completedQueries} / ${Number.isFinite(counts.totalQueries) ? counts.totalQueries : '—'}` : undefined,
    fulltextStage: selected != null || acquired != null && acquired > 0
      ? `${t('availableFulltextWorks')} ${acquired ?? '—'}${selected == null ? '' : ` / ${selected}`}` : undefined,
    paperReading: selected != null || reading ? `${t(summaryMode ? 'usableSummaries' : 'includedWorks')} ${(summaryMode ? summaries : counts?.includedPapers ?? coverage?.includedWorks) ?? '—'}` : undefined,
    writingReport: value?.report ? t(value.report.mode) : undefined,
  }
  return <section className={css.overview} aria-label={t('liveProgress')}>
    <div className={css.overviewHeader}><strong>{t('liveProgress')}</strong><span>{t('runElapsed')} <time>{duration(time)}</time></span></div>
    <ol className={css.stageStrip}>{groups.map(([label, names]) => {
      const { state, ms } = stageInfo(view, names, now)
      return <li key={label} data-state={state}><strong>{t(label)}</strong>
        <span>{t(state === 'stopped' ? 'stoppedStage' : `progress_${state}`)}{Number.isFinite(ms) && <> · <time>{duration(ms)}</time></>}</span>
        {stageDetail[label] && <small>{stageDetail[label]}</small>}</li>
    })}</ol>
    <dl className={css.facts}>{stats.map(([key, number]) => <div key={key}><dt>{t(key)}</dt><dd>{number ?? '—'}</dd></div>)}</dl>
    {view.phase === 'running' && providers.size > 0 && <p className={css.currentLine}>{t(live ? 'parallelNow' : 'lastActivities')} · {t('progress_retrieval')} · {Array.from(providers).join(' / ')}</p>}
    {view.phase === 'running' && activity.size > 0 && <p className={css.currentLine}>{t(live ? 'parallelNow' : 'lastActivities')} · {Array.from(activity, ([label, ids]) => `${t(label)} ${ids.size} ${t('readingUnit')}`).join(' · ')}</p>}
    {view.phase === 'running' && screening?.operation === 'candidate_review' && <p>{t('candidateReviewProgress')} · {screening.completedReviews} / {screening.totalReviews}</p>}
  </section>
}
