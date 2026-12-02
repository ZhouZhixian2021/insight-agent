import type { TraceRemote } from './TracePanel.tsx'
/** Session-owned background research; browser disposal ends observation only. */
import { useEffect, useRef, useState } from 'react'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, ScopeStandardProps } from '@deepseek-ai/dsh-client-ui-slots'
import type { AcademicResearchPlanView, AcademicResearchRunRequest, AcademicBackgroundRunDisplay,
  AcademicEvidenceEnhancementRequest, AcademicEvidenceEnhancementView, AcademicBackgroundRunKey, AcademicBackgroundRunCancelRequest, AcademicBackgroundRunSummary } from '@deepseek-ai/dsh-api-academic-research-controller/types'
import { RunPanel } from './RunPanel.tsx'
import { SearchPolicies } from './HybridRetrieval.tsx'
import type { RunView } from './run-types.ts'
import css from './RunPanel.module.css'
import { Q6DemoEntry } from './Q6Page.tsx'
import { EnhancementPanel } from './EnhancementPanel.tsx'
import type { EnhancementHistory, EnhancementKey } from './enhancement-history.ts'
import { backgroundView } from './background-view.ts'
import type { DomainSurveyRemote } from './DomainSurveyCard.tsx'

/** Remote callbacks; watching and cancelling have independent lifetimes. */
export interface ResearchEntryInjected extends TraceRemote, DomainSurveyRemote {
  enhanceEvidence: (request: AcademicEvidenceEnhancementRequest, signal: AbortSignal) => Promise<AcademicEvidenceEnhancementView>
  enhancementHistory: (key: EnhancementKey, signal: AbortSignal) => Promise<EnhancementHistory | null>
  plan: (sessionId: AcademicResearchRunRequest['sessionId']) => Promise<AcademicResearchPlanView>
  startBackgroundRun: (request: AcademicResearchRunRequest, signal: AbortSignal) => Promise<AcademicBackgroundRunDisplay>
  listBackgroundRuns: (sessionId: AcademicResearchRunRequest['sessionId']) => Promise<readonly AcademicBackgroundRunSummary[]>
  getBackgroundRun: (key: AcademicBackgroundRunKey) => Promise<AcademicBackgroundRunDisplay>
  watchBackgroundRun: (key: AcademicBackgroundRunKey, signal: AbortSignal) => AsyncIterable<AcademicBackgroundRunDisplay>
  cancelBackgroundRun: (request: AcademicBackgroundRunCancelRequest) => Promise<AcademicBackgroundRunDisplay>
}
/** Framework Session selection, locale and background Remote callbacks. */
export type ResearchEntryProps = Pick<ScopeStandardProps<'session-maybe'>, 'sessionId' | 'useSessions'>
  & PropsLocale<'academicRun'> & ResearchEntryInjected

/**
 * Recover research for the selected persisted Session when the dialog opens.
 * @param props Framework selectors, localized copy and Remote callbacks.
 * @returns Sidebar trigger and Session-keyed dialog.
 */
export function ResearchEntry({ t, sessionId: selectedSessionId, useSessions, ...remote }: ResearchEntryProps) {
  const [open, setOpen] = useState(false)
  const sessionId = useSessions(s => selectedSessionId !== undefined && s.byId[selectedSessionId]?.blank === false
    ? selectedSessionId : undefined)
  return <>
    <Q6DemoEntry t={t} />
    <button className={css.entry} type="button" title={t('entry')} onClick={() => { setOpen(true) }}>{t('entry')}</button>
    <Modal open={open} onClose={() => { setOpen(false) }} title={t('title')} closeLabel={t('close')}
      description={t('disclosure')} className={css.dialog} contentClassName={css.body}>
      {open && (sessionId === undefined ? <p role="status">{t('noSession')}</p>
        : <ResearchForm key={sessionId} sessionId={sessionId} {...remote} t={t} />)}
    </Modal>
  </>
}

/**
 * Observe one approved research, or recover the compatibility viewer's selected task.
 * @param props Session, optional immutable Brief filter and server-owned research callbacks.
 * @returns Research progress, original reports and explicit cancellation controls.
 */
export function ResearchForm({ sessionId, expectedBriefId, knownTaskId, autoStart = false, admissionBlocked = false, plan,
  startBackgroundRun, listBackgroundRuns, getBackgroundRun,
  watchBackgroundRun, cancelBackgroundRun, enhanceEvidence, enhancementHistory, traceList, traceDetail, t }: ResearchEntryInjected & PropsLocale<'academicRun'> & Pick<AcademicResearchRunRequest, 'sessionId'> & { expectedBriefId?: AcademicResearchRunRequest['researchBriefId']; knownTaskId?: string | undefined; autoStart?: boolean; admissionBlocked?: boolean }) {
  const automaticAttempt = useRef(false)
  const [approved, setApproved] = useState<AcademicResearchPlanView | null>(null)
  const [planError, setPlanError] = useState<string | null>(null)
  const [runs, setRuns] = useState<readonly AcademicBackgroundRunSummary[]>([])
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [message, setMessage] = useState<string | null>(null)
  const [view, setView] = useState<RunView | null>(null)
  const [task, setTask] = useState<AcademicBackgroundRunDisplay | null>(null)
  const [connected, setConnected] = useState(false)
  const active = useRef<AbortController | null>(null)
  const currentTask = useRef<AcademicBackgroundRunDisplay | null>(null)

  const observe = async (operation: AbortController, initial: AcademicBackgroundRunDisplay) => {
    let shown: RunView | null = null
    const receive = (next: AcademicBackgroundRunDisplay) => {
      if (active.current !== operation) return false
      if ((expectedBriefId !== undefined && next.researchBriefId !== expectedBriefId)
        || next.sessionId !== sessionId || next.backgroundRunId !== initial.backgroundRunId
        || next.researchBriefId !== initial.researchBriefId) throw new Error(t('streamMismatch'))
      if (currentTask.current !== null && currentTask.current.state !== 'running' && next.state === 'running') return true
      shown = backgroundView(next, shown, t('streamMismatch'), t('backgroundInterrupted'), t('cancelledRequest'), t('requestFailed'))
      currentTask.current = next
      setTask(next); setView(shown)
      setRuns(previous => [...previous.filter(row => row.backgroundRunId !== next.backgroundRunId), next])
      return true
    }
    try {
      if (!receive(initial) || initial.state !== 'running') return
      setConnected(true)
      for await (const next of watchBackgroundRun({ sessionId, backgroundRunId: initial.backgroundRunId }, operation.signal)) {
        if (!receive(next)) return
        if (next.state !== 'running') return
      }
      if (active.current === operation && currentTask.current?.state === 'running') setMessage(t('streamDisconnected'))
    } catch (error: unknown) {
      if (active.current === operation) setMessage(`${t('streamDisconnected')} ${error instanceof Error ? error.message : t('requestFailed')}`)
    } finally {
      if (active.current === operation) { setConnected(false); active.current = null }
    }
  }

  const select = async (backgroundRunId: string) => {
    active.current?.abort()
    const operation = new AbortController()
    active.current = operation
    currentTask.current = null
    setLoading(true); setMessage(null); setTask(null); setView(null); setConnected(false)
    try {
      const initial = await getBackgroundRun({ sessionId, backgroundRunId })
      if (active.current !== operation) return
      setLoading(false)
      await observe(operation, initial)
    } catch (error: unknown) {
      if (active.current === operation) {
        setMessage(error instanceof Error ? error.message : t('requestFailed')); active.current = null; setLoading(false)
      }
    }
  }

  useEffect(() => {
    let current = true
    setLoading(true); setMessage(null); setApproved(null); setPlanError(null); setTask(null); setView(null)
    void Promise.allSettled([plan(sessionId), listBackgroundRuns(sessionId)]).then(([latestPlan, history]) => {
      if (!current) return
      if (latestPlan.status === 'fulfilled') setApproved(expectedBriefId === undefined || latestPlan.value.researchBriefId === expectedBriefId ? latestPlan.value : null)
      else if (knownTaskId === undefined && !(expectedBriefId !== undefined && history.status === 'fulfilled'
        && history.value.some(row => row.researchBriefId === expectedBriefId))) {
        setPlanError(latestPlan.reason instanceof Error ? latestPlan.reason.message : t('planFailed'))
      }
      if (history.status === 'rejected') {
        setMessage(history.reason instanceof Error ? history.reason.message : t('requestFailed'))
        // A logged task can still be read; without one, admission stays disabled.
        if (knownTaskId !== undefined) void select(knownTaskId)
        return
      }
      const rows = history.value
      setRuns(rows)
      const matching = expectedBriefId === undefined ? rows : rows.filter(row => row.researchBriefId === expectedBriefId)
      const selected = expectedBriefId !== undefined ? matching.at(-1) : matching.findLast(row => row.state === 'running')
        ?? (latestPlan.status === 'fulfilled'
          ? matching.findLast(row => row.researchBriefId === latestPlan.value.researchBriefId)
          : matching.at(-1))
      if (knownTaskId !== undefined) void select(knownTaskId)
      else if (selected === undefined) setLoading(false)
      else void select(selected.backgroundRunId)
    })
    return () => {
      current = false; currentTask.current = null
      const operation = active.current; active.current = null; operation?.abort()
    }
  }, [sessionId, expectedBriefId, knownTaskId, plan, listBackgroundRuns, revision])

  const start = async () => {
    if (admissionBlocked || loading || active.current !== null || runs.some(row => row.state === 'running') || approved === null
      || (expectedBriefId !== undefined && runs.some(row => row.researchBriefId === expectedBriefId))) return
    const operation = new AbortController()
    active.current = operation
    setLoading(true); setMessage(null); setView(null); setTask(null); currentTask.current = null
    try {
      const latest = await plan(sessionId)
      if (active.current !== operation) return
      if (expectedBriefId !== undefined && latest.researchBriefId !== expectedBriefId) {
        setApproved(null); setMessage(t('chatHistorical')); active.current = null; setLoading(false); return
      }
      if (latest.researchBriefId !== approved.researchBriefId) {
        setApproved(latest); setPlanError(null); setMessage(t('planUpdated'))
        active.current = null; setLoading(false)
        return
      }
      const initial = await startBackgroundRun({ sessionId,
        researchBriefId: approved.researchBriefId, synthetic: false,
        ...(expectedBriefId === undefined ? {} : { reuseApprovedRun: true }) }, operation.signal)
      if (active.current !== operation) return
      setLoading(false)
      await observe(operation, initial)
    } catch (error: unknown) {
      if (active.current === operation) {
        setMessage(error instanceof Error ? error.message : t('requestFailed'))
        // An admission response may be lost after the task was persisted; rediscover before allowing another start.
        const rows = await listBackgroundRuns(sessionId).catch(() => null)
        if (active.current !== operation || operation.signal.aborted) return
        active.current = null
        if (rows !== null) {
          setRuns(rows); setLoading(false)
          const admitted = rows.findLast(row => row.researchBriefId === approved.researchBriefId)
          if (admitted !== undefined) await select(admitted.backgroundRunId)
        }
      }
    }
  }
  useEffect(() => {
    if (!autoStart || admissionBlocked || knownTaskId !== undefined || automaticAttempt.current || loading || approved === null
      || runs.some(row => row.state === 'running') || runs.some(row => row.researchBriefId === expectedBriefId)) return
    automaticAttempt.current = true
    void start()
  }, [autoStart, admissionBlocked, knownTaskId, loading, approved, runs, expectedBriefId, start])
  const cancel = async () => {
    const selected = currentTask.current
    if (selected === null || selected.state !== 'running' || selected.cancelReason === 'user_requested') return
    setView(previous => previous?.phase === 'running' ? { ...previous, cancelling: true } : previous)
    try {
      const next = await cancelBackgroundRun({ sessionId, backgroundRunId: selected.backgroundRunId, reason: 'user_requested' })
      if (currentTask.current !== selected) return
      currentTask.current = next; setTask(next)
      setView(previous => backgroundView(next, previous, t('streamMismatch'), t('backgroundInterrupted'), t('cancelledRequest'), t('requestFailed')))
      setRuns(previous => previous.map(row => row.backgroundRunId === next.backgroundRunId ? next : row))
    } catch (error: unknown) {
      if (currentTask.current === selected) {
        setMessage(error instanceof Error ? error.message : t('requestFailed'))
        setView(previous => previous?.phase === 'running' ? { ...previous, cancelling: false } : previous)
      }
    }
  }
  const hasRunningTask = runs.some(row => row.state === 'running')
  const hasCurrentPlanRun = approved !== null && runs.some(row => row.researchBriefId === approved.researchBriefId)
  const sessionInfo = <details><summary>{t('sessionDetails')}</summary><p>{t('session')}: {sessionId}</p><p className={css.notice}>{t('backgroundNotice')}</p></details>
  const planPanel = approved !== null && <details aria-label={t('currentPlan')} open={task === null || undefined}><summary>{t('currentPlan')}</summary>
    <h3>{t('currentPlan')}: {approved.topic}</h3>
    {approved.domainResearchPlan !== undefined && <section aria-label={t('surveyDirections')}>
      <p>{t('surveyBoundPlan')}: {approved.domainResearchPlan.surveyPlanId}</p>
      <ul>{approved.domainResearchPlan.directions.map(direction => <li key={direction.directionId}>
        {direction.label} · {t(direction.depth === 'deep_dive' ? 'surveyDeepDive'
          : direction.depth === 'overview' ? 'surveyOverview' : 'surveyExcludedDirection')}
        {direction.depth === 'deep_dive' && ` · ${t('surveyTargetWorks')}: ${direction.targetSupportingWorks} · ${t('surveyMaxQueries')}: ${direction.maximumQueries}`}
      </li>)}</ul>
    </section>}
    <ul>{approved.questions.map(question => <li key={question}>{question}</li>)}</ul>
    <h4>{t('searchDirections')}</h4><SearchPolicies searches={approved.searches} t={t} />
    {admissionBlocked && !hasCurrentPlanRun && <p role="status">{t('chatWaiting')}</p>}
    {!admissionBlocked && !loading && !hasCurrentPlanRun && <p role="status">{t(hasRunningTask ? 'previousPlanRunning' : 'planNotStarted')}</p>}
    {expectedBriefId !== undefined && hasRunningTask && task === null && <button type="button" onClick={() => { setRevision(previous => previous + 1) }}>{t('backgroundReconnect')}</button>}
    <form className={css.controls} onSubmit={(event) => { event.preventDefault(); void start() }}>
      <button type="submit" disabled={admissionBlocked || loading || hasRunningTask || (expectedBriefId !== undefined && hasCurrentPlanRun)}>{t('start')}</button>
    </form>
  </details>
  const taskInfo = task !== null && <details aria-label={t('backgroundTask')}><summary>{t('backgroundTask')} · {t(`background_${task.state}`)}</summary>
    <p>{t('backgroundTask')}: {task.backgroundRunId} · {t(`background_${task.state}`)}</p>
    <p>{t(connected ? 'backgroundConnected' : task.state === 'running' ? 'backgroundDisconnected' : 'backgroundSnapshot')}</p>
    {task.state === 'interrupted' && <p>{t('backgroundInterrupted')}</p>}
    {task.cancelReason !== null && <p>{t(`backgroundReason_${task.cancelReason}`)}</p>}
    {!connected && <button type="button" onClick={() => { void select(task.backgroundRunId) }}>{t('backgroundReconnect')}</button>}
  </details>
  const inline = expectedBriefId !== undefined && view !== null
  return <>
    {!inline && sessionInfo}
    {planError !== null && <p role="alert">{planError}</p>}
    {approved === null && planError === null && <p role="status">{t(expectedBriefId !== undefined && !loading ? 'chatHistorical' : 'loadingPlan')}</p>}
    {loading && <p role="status">{t(autoStart && approved !== null && task === null && !hasCurrentPlanRun
      && knownTaskId === undefined ? 'chatStarting' : 'backgroundLoading')}</p>}
    {message !== null && <p role="alert">{message}</p>}
    {loading && message !== null && task === null && <button type="button" onClick={() => { setRevision(previous => previous + 1) }}>
      {t('backgroundReconnect')}
    </button>}
    {!inline && planPanel}
    {expectedBriefId === undefined && runs.length > 0 && <label>{t('backgroundRecords')}<select aria-label={t('backgroundRecords')} value={task?.backgroundRunId ?? ''}
      onChange={(event) => {
        if (event.target.value === '') setRevision(previous => previous + 1)
        else void select(event.target.value)
      }}>
      <option value="">{t('currentPlan')}</option>
      {runs.map(row => <option key={row.backgroundRunId} value={row.backgroundRunId}>
        {row.startedAt} · {t(`background_${row.state}`)} · {t(row.researchBriefId === approved?.researchBriefId ? 'currentPlan' : 'historicalPlan')} · {row.backgroundRunId}
      </option>)}
    </select></label>}
    {approved !== null && task !== null && task.researchBriefId !== approved.researchBriefId
      && <p role="note">{t('historicalPlanResult')}</p>}
    {!inline && taskInfo}
    {inline && task?.state === 'running' && !connected && message && <button type="button" onClick={() => { void select(task.backgroundRunId) }}>{t('backgroundReconnect')}</button>}
    {view !== null && <RunPanel view={view} live={connected} t={t}
      planDetails={inline ? planPanel : null} taskDetails={inline ? <>{sessionInfo}{taskInfo}</> : null}
      trace={task?.retrievalRunId == null ? undefined : { sessionId, researchRunId: task.retrievalRunId, traceList, traceDetail }}
      plannedSearches={task?.researchBriefId === approved?.researchBriefId ? approved?.searches : undefined}
      onCancel={() => { void cancel() }} />}
    {view?.phase === 'settled' && view.value.report !== null && view.value.status === 'completed' && <details><summary>{t('enhancementDetails')}</summary><EnhancementPanel
      key={`${sessionId}:${view.value.retrievalRun.retrievalRunId}`} value={view.value}
      enhanceEvidence={enhanceEvidence} enhancementHistory={enhancementHistory} t={t} /></details>}
  </>
}
