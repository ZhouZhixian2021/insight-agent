/** Resumed and live Academic Research read state, folded from committed Session events. */
import { z } from 'zod'
import type { ZodType } from 'zod'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { AcademicResearchDraftResult, AcademicResearchRecoveryCheckpoint, AcademicSearchPlanEvent } from '@deepseek-ai/dsh-academic-workflow'
import { restoreAcademicCheckpointDelta } from '@deepseek-ai/dsh-academic-workflow'
import type { AcademicBackgroundRunDisplay, AcademicBackgroundRunView, AcademicDomainSurveyView, AcademicPaperResultView } from './types.ts'
import { applyBackgroundRunProgress, applyBackgroundRunQ6Update } from './background-run.ts'

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionStateMap {
    /** Approved plan, resumable run facts, enhancement selections, and latest background-run views. */
    academicResearch: AcademicResearchProjectionState
  }
}

/** The small approved-plan identity and source content consumed by plan validation. */
export interface AcademicApprovedPlanProjection {
  readonly identity: string
  readonly markdown: string
  readonly reviewedAt: string
}

type RecoveryEvent = SessionEvent<'academic/candidate-batch-decision'>
  | SessionEvent<'academic/coverage-repair-state-v1'>
  | SessionEvent<'academic/coverage-repair-paper-v1'>
  | SessionEvent<'academic/evidence-fragment-verified'>
  | SessionEvent<'academic/candidate-batch-settlement'>
  | SessionEvent<'academic/run-settlement'>
  | SessionEvent<'academic/recovery-checkpoint'>
  | SessionEvent<'academic/recovery-checkpoint-delta-v1'>

interface RecoveryRunProjection {
  readonly searchPlan: AcademicSearchPlanEvent | null
  readonly events: readonly RecoveryEvent[]
}

/** Serializable per-session state needed by the Academic Research controller. */
export interface AcademicResearchProjectionState {
  readonly sessionId: string
  readonly nativePlanCalls: Readonly<Record<string, string>>
  readonly latestApprovedPlan: AcademicApprovedPlanProjection | null
  readonly latestSearchPlan: AcademicSearchPlanEvent | null
  readonly recoveryRuns: Readonly<Record<string, RecoveryRunProjection>>
  readonly sourceQueries: Readonly<Record<string, Record<string, Record<string, 'running' | 'success' | 'failed'>>>>
  readonly enhancedRunIds: readonly string[]
  readonly backgroundRunOrder: readonly string[]
  readonly backgroundRuns: Readonly<Record<string, AcademicBackgroundRunDisplay>>
  readonly domainSurveys: Readonly<Record<string, AcademicDomainSurveyView>>
}

const jsonValue = z.json()
const opaqueJson = <T>() => z.custom<T>(value => jsonValue.safeParse(value).success)
const stateSchema: ZodType<AcademicResearchProjectionState> = z.object({
  sessionId: z.string(),
  nativePlanCalls: z.record(z.string(), z.string()),
  latestApprovedPlan: z.object({
    identity: z.string(), markdown: z.string(), reviewedAt: z.string(),
  }).strict().nullable(),
  latestSearchPlan: opaqueJson<AcademicSearchPlanEvent>().nullable(),
  recoveryRuns: z.record(z.string(), z.object({
    searchPlan: opaqueJson<AcademicSearchPlanEvent>().nullable(), events: z.array(opaqueJson<RecoveryEvent>()),
  }).strict()),
  sourceQueries: z.record(z.string(), z.record(z.string(), z.record(z.string(), z.enum(['running', 'success', 'failed'])))),
  enhancedRunIds: z.array(z.string()),
  backgroundRunOrder: z.array(z.string()),
  backgroundRuns: z.record(z.string(), opaqueJson<AcademicBackgroundRunDisplay>()),
  domainSurveys: z.record(z.string(), opaqueJson<AcademicDomainSurveyView>()),
}).strict()

const EMPTY_STATE: AcademicResearchProjectionState = {
  sessionId: '', nativePlanCalls: {}, latestApprovedPlan: null, latestSearchPlan: null, recoveryRuns: {},
  sourceQueries: {}, enhancedRunIds: [], backgroundRunOrder: [], backgroundRuns: {},
  domainSurveys: {},
}

/** The Academic Research host projection registered by its controller plugin. */
export const academicResearchProjectionDefinition: ProjectionDefinition<'academicResearch'> = {
  key: 'academicResearch',
  stateVersion: 8,
  stateSchema,
  init: header => ({ ...EMPTY_STATE, sessionId: String(header.id) }),
  apply: (state, event) => {
    switch (event.type) {
      case 'tool/call': {
        if (event.data.name !== 'exit_plan_mode') return state
        const markdown = planFromJsonArguments(event.data.arguments)
        if (markdown === undefined) return state
        return { ...state, nativePlanCalls: { ...state.nativePlanCalls, [String(event.data.callId)]: markdown } }
      }
      case 'tool/result': {
        const callId = String(event.data.message.toolCallId)
        const markdown = state.nativePlanCalls[callId]
        if (markdown === undefined) return state
        const meta = event.data.meta
        if (event.data.message.isError || !isRecord(meta) || meta.approved !== true) {
          return state
        }
        return { ...state,
          latestApprovedPlan: { identity: callId, markdown, reviewedAt: eventTime(event.time) } }
      }
      case 'tool/ptc-dispatch': {
        if (event.data.name !== 'exit_plan_mode' || event.data.isError
          || !isRecord(event.data.meta) || event.data.meta.approved !== true) return state
        const markdown = planFromUnknownArguments(event.data.arguments)
        if (markdown === undefined) return state
        return { ...state, latestApprovedPlan: {
          identity: String(event.data.subCallId), markdown, reviewedAt: eventTime(event.time),
        } }
      }
      case 'academic/search-plan':
        return { ...state, latestSearchPlan: event.data }
      case 'academic/domain-survey-completed-v1':
        if (String(event.data.sessionId) !== state.sessionId) return state
        return { ...state, domainSurveys: { ...state.domainSurveys,
          [event.data.planId]: event.data } }
      case 'academic/candidate-batch-decision':
      case 'academic/candidate-batch-settlement':
      case 'academic/run-settlement':
      case 'academic/recovery-checkpoint':
      case 'academic/recovery-checkpoint-delta-v1': {
        const key = String(event.data.retrievalRunId)
        const current = state.recoveryRuns[key] ?? { searchPlan: state.latestSearchPlan, events: [] }
        // Each update references the full baseline directly. Keep all scheduling facts for crash reconciliation.
        let events = current.events
        if (event.type === 'academic/recovery-checkpoint') {
          events = events.filter(e => e.type !== 'academic/recovery-checkpoint' && e.type !== 'academic/recovery-checkpoint-delta-v1')
        } else if (event.type === 'academic/recovery-checkpoint-delta-v1') {
          events = events.filter(e => e.type !== 'academic/recovery-checkpoint-delta-v1')
        }
        return { ...state, recoveryRuns: { ...state.recoveryRuns,
          [key]: { ...current, events: [...events, event] } } }
      }
      case 'academic/coverage-repair-state-v1':
      case 'academic/coverage-repair-paper-v1':
      case 'academic/evidence-fragment-verified': {
        const runId = event.data.retrievalRunId
        if (runId === undefined || (event.type === 'academic/evidence-fragment-verified' && event.data.purpose !== 'coverage_repair')) return state
        const key = String(runId)
        const current = state.recoveryRuns[key] ?? { searchPlan: state.latestSearchPlan, events: [] }
        return { ...state, recoveryRuns: { ...state.recoveryRuns, [key]: { ...current, events: [...current.events, event] } } }
      }
      case 'academic/evidence-enhancement-selection': {
        const key = String(event.data.retrievalRunId)
        if (state.enhancedRunIds.includes(key)) return state
        return { ...state, enhancedRunIds: [...state.enhancedRunIds, key] }
      }
      case 'academic/background-run-state': {
        if (event.data.sessionId !== state.sessionId) return state
        const key = event.data.backgroundRunId
        const backgroundRunOrder = state.backgroundRuns[key] === undefined
          ? [...state.backgroundRunOrder, key] : state.backgroundRunOrder
        return { ...state, backgroundRunOrder, sourceQueries: observeQueries(state, event.data),
          backgroundRuns: { ...state.backgroundRuns, [key]: observeAcquisitionEnd(state.backgroundRuns[key], event.data) } }
      }
      case 'academic/background-run-progress': {
        const key = event.data.backgroundRunId
        const view = applyBackgroundRunProgress(state.backgroundRuns[key], event.data)
        return { ...state, sourceQueries: observeQueries(state, view),
          backgroundRuns: { ...state.backgroundRuns, [key]: observeAcquisitionEnd(state.backgroundRuns[key], view) } }
      }
      case 'academic/background-run-q6-update': {
        const key = event.data.backgroundRunId
        const view = applyBackgroundRunQ6Update(state.backgroundRuns[key], event.data)
        return { ...state, backgroundRuns: { ...state.backgroundRuns, [key]: observeAcquisitionEnd(state.backgroundRuns[key], view) } }
      }
      default:
        return state
    }
  },
}

type CheckpointCache = WeakMap<readonly SessionEvent[], AcademicResearchRecoveryCheckpoint | null>

function displayCheckpoint(events: readonly RecoveryEvent[], cache: CheckpointCache) {
  const cached = cache.get(events)
  if (cached !== undefined) return cached
  const anchor = events.findLast(e => e.type === 'academic/recovery-checkpoint')
  const update = events.findLast(e => e.type === 'academic/recovery-checkpoint-delta-v1')
  const checkpoint = update ? restoreAcademicCheckpointDelta(anchor, update.data) : anchor?.data ?? null
  cache.set(events, checkpoint)
  return checkpoint
}

/**
 * Read the observed download finish and per-paper outcomes for a background task.
 * @param view Current task snapshot.
 * @param state Committed observations from its owning Session.
 * @param cache Controller-owned materialized boundaries shared by live progress reads.
 * @returns The task with compact, read-only display facts.
 */
export function displayBackgroundRun(view: AcademicBackgroundRunView,
  state: AcademicResearchProjectionState, cache: CheckpointCache): AcademicBackgroundRunDisplay {
  if (!view.retrievalRunId) return view
  const saved = state.backgroundRuns[view.backgroundRunId]
  const fulltextFinishedAt = saved?.retrievalRunId === view.retrievalRunId ? saved.fulltextFinishedAt : undefined
  const events = state.recoveryRuns[view.retrievalRunId]?.events
  const latest = events && displayCheckpoint(events, cache)
  const checkpoint = latest && latest.plan.researchBriefId === view.researchBriefId &&
    (!view.q6 || latest.plan.researchBriefVersion === view.q6.researchBriefVersion) ? latest : undefined
  const results = state.sourceQueries[view.retrievalRunId] ?? {}
  const providers = new Set([...Object.keys(results), ...checkpoint?.search?.providers ?? []])
  const works = new Map<string, Set<string>>(), selected = new Map<string, Set<string>>()
  const scheduled = new Set(checkpoint?.scheduledWorkVersionIds)
  for (const version of checkpoint?.versions ?? []) for (const { provider } of version.sourceRecords) {
    providers.add(provider)
    for (const counts of scheduled.has(version.workVersionId) ? [works, selected] : [works]) {
      const observed = counts.get(provider)
      if (observed) observed.add(version.academicWorkId)
      else counts.set(provider, new Set([version.academicWorkId]))
    }
  }
  const sourceCoverage = [...providers].map((provider) => {
    const statuses = Object.values(results[provider] ?? {})
    return { provider, succeeded: statuses.length ? statuses.filter(s => s === 'success').length : null,
      failed: statuses.length ? statuses.filter(s => s === 'failed').length : null,
      works: checkpoint ? works.get(provider)?.size ?? 0 : null,
      selected: checkpoint && (scheduled.size || view.result) ? selected.get(provider)?.size ?? 0 : null }
  })
  const display = { ...view, ...(fulltextFinishedAt ? { fulltextFinishedAt } : {}), ...(providers.size ? { sourceCoverage } : {}) }
  if (view.result || !view.q6?.fixedReadingList || !checkpoint) return display
  return { ...display, reading: { papers: checkpoint.papers.map(paperResultView), failures: checkpoint.paperFailures.map((failure) => {
    const message = checkpoint.providerFailures.find(f => f.affectedWorkVersionId === failure.workVersionId)?.message
    return message ? { ...failure, message } : failure
  }) } }
}

/**
 * Project a settled paper for both live checkpoints and final results.
 * @param paper The workflow's paper outcome.
 * @returns Its status, failure reason or evidence counts, with a paragraph count when a review list was recorded.
 */
export function paperResultView(paper: AcademicResearchDraftResult['papers'][number]): AcademicPaperResultView {
  switch (paper.status) {
    case 'excluded': return { status: paper.status, workVersionId: paper.exclusion.workVersionId, reason: paper.exclusion.reason }
    case 'paused': return { status: paper.status, workVersionId: paper.pause.workVersionId, reason: paper.pause.reason }
    default: {
      const evidence: Partial<typeof paper.evidence> = paper.evidence
      const reviewedParagraphCount = evidence.evidenceCard?.reviewedParagraphs?.length
      return { status: paper.status, workVersionId: paper.version.workVersionId,
        evidenceCount: paper.evidence.evidenceRecords.length,
        ...(reviewedParagraphCount === undefined ? {} : { reviewedParagraphCount }),
        rejectedDrafts: paper.evidence.rejectedDrafts.map(rejection => ({ ...rejection })) }
    }
  }
}

function observeQueries(state: AcademicResearchProjectionState, view: AcademicBackgroundRunView): AcademicResearchProjectionState['sourceQueries'] {
  const id = view.retrievalRunId, progress = view.progress
  if (!id || !progress || progress.retrievalRunId !== id || view.sessionId !== state.sessionId) return state.sourceQueries
  let providers = state.sourceQueries[id]
  for (const a of progress.activities) {
    if (a.kind !== 'provider' || a.operation !== 'academic_search' || !Number.isSafeInteger(a.queryIndex) ||
      (a.status !== 'running' && a.status !== 'success' && a.status !== 'failed')) continue
    const queries = providers?.[a.providerId] ?? {}, prior = queries[a.queryIndex]
    if (prior === a.status || (prior !== undefined && a.status === 'running')) continue
    providers = { ...providers, [a.providerId]: { ...queries, [a.queryIndex]: a.status } }
  }
  return providers && providers !== state.sourceQueries[id] ? { ...state.sourceQueries, [id]: providers } : state.sourceQueries
}

// The workflow settles acquisition and reading together. Keep the observed end of acquisition for the card clock.
function observeAcquisitionEnd(previous: AcademicBackgroundRunDisplay | undefined,
  view: AcademicBackgroundRunView): AcademicBackgroundRunDisplay {
  const progress = view.progress, stage = progress?.stages.fulltext
  if (!view.q6?.fixedReadingList || !progress || !stage?.totalItems || stage.completedItems < stage.totalItems) return view
  // Older saved plan views may contain only the plan identity.
  const plan: Partial<typeof view.q6.plan> = view.q6.plan
  const target = plan.inclusionTargets?.target
  if (target !== undefined && progress.counts.availableFulltextPapers < target && stage.status === 'running') return view
  const prior = previous?.retrievalRunId === view.retrievalRunId ? previous.fulltextFinishedAt : undefined
  return { ...view, fulltextFinishedAt: prior ?? stage.completedAt ?? progress.updatedAt }
}

/**
 * Read the already-restored projection for one Session.
 *
 * @param state - Projection state restored by the Session projection service.
 * @param session - Session that owns the projection.
 * @returns The projection state, or throws when the service did not restore it.
 */
export function requireAcademicResearchState(
  state: AcademicResearchProjectionState | undefined,
  session: Session,
): AcademicResearchProjectionState {
  if (state === undefined) throw new Error(`Academic Research projection is unavailable for Session ${session.id}`)
  return state
}

/**
 * Rebuild the exact minimal ordered event slice required by the recovery reducer.
 *
 * @param state - Projection state containing the retrieval run snapshot.
 * @param retrievalRunId - Run whose recovery events should be returned.
 * @returns The captured search plan followed by that run's relevant events.
 */
export function recoveryEventsOf(state: AcademicResearchProjectionState, retrievalRunId: string): readonly SessionEvent[] {
  const run = state.recoveryRuns[retrievalRunId]
  if (run === undefined) return []
  const plan: SessionEvent<'academic/search-plan'> | undefined = run.searchPlan === null ? undefined : {
    seq: SessionSeq(0), time: 0, type: 'academic/search-plan', data: run.searchPlan,
  }
  return [...plan === undefined ? [] : [plan], ...run.events]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function planFromJsonArguments(value: string): string | undefined {
  try { return planFromUnknownArguments(JSON.parse(value)) } catch { return undefined }
}

function planFromUnknownArguments(value: unknown): string | undefined {
  return isRecord(value) && typeof value.plan === 'string' ? value.plan : undefined
}

function eventTime(time: number): string {
  const value = new Date(time)
  if (Number.isNaN(value.valueOf())) throw new Error('the approved plan has an invalid review timestamp')
  return value.toISOString()
}
