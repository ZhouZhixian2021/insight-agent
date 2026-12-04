import { describe, expect, it } from 'vitest'
import {
  ACADEMIC_CANDIDATE_RANKING_POLICY_V2,
  createHybridSearchConstraints,
  createResearchBriefId,
  createRetrievalRunId,
  createSearchQueryId,
  createWorkVersionId,
  type ResearchQuestionCoverageResult,
} from '@deepseek-ai/dsh-academic-model'
import { SessionSeq, type SessionEvent, type SessionEventMap } from '@deepseek-ai/dsh-session'
import {
  reconstructAcademicResearchRecoveryState,
  type AcademicResearchRecoveryCheckpoint,
  type AcademicResearchRecoveryTarget,
  type AcademicSearchPlanEvent,
} from '../src/index.ts'
import { draftFixture } from './pipeline-fixture.ts'

const target: AcademicResearchRecoveryTarget = {
  retrievalRunId: createRetrievalRunId(),
  researchBriefId: createResearchBriefId(),
  researchBriefVersion: 3,
}
const versions = [createWorkVersionId(), createWorkVersionId(), createWorkVersionId()]

function sessionEvent<T extends keyof SessionEventMap>(
  type: T,
  data: SessionEventMap[T],
  seq: number,
): SessionEvent<T> {
  return { type, data, seq: SessionSeq(seq), time: Date.UTC(2026, 9, 9, 0, 0, seq) } as SessionEvent<T>
}

function plan(): AcademicSearchPlanEvent {
  return {
    schemaVersion: 1,
    researchBriefId: target.researchBriefId,
    researchBriefVersion: target.researchBriefVersion,
    maximumSearchRounds: 2,
    queries: [{
      searchQueryId: createSearchQueryId(),
      kind: 'academic',
      expression: 'recovery',
      purpose: 'answer the approved question',
      questions: ['What survives a restart?'],
      roundIndex: 1,
      providers: ['fixture'],
      maximumResults: null,
      siteHost: null,
    }],
  }
}

function coverage(): ResearchQuestionCoverageResult {
  return {
    schemaVersion: 1,
    researchBriefId: target.researchBriefId,
    researchBriefVersion: target.researchBriefVersion,
    assessedAt: '2026-10-09T00:00:02.000Z',
    questions: [{ question: 'What survives a restart?', status: 'partial',
      supportingWorkIds: [], evidenceIds: [], gaps: ['one more independent paper'] }],
    evidenceRequirementsMet: false,
    allQuestionsCovered: false,
  }
}

describe('Academic research recovery reconstruction', () => {
  it('does not map a freshly reviewed Brief identity onto an old run', () => {
    const events: SessionEvent[] = [sessionEvent('academic/search-plan', plan(), 0),
      sessionEvent('academic/candidate-batch-decision', { retrievalRunId: target.retrievalRunId,
        batchIndex: null, action: 'stop', workVersionIds: [], searchQuestions: [], reason: 'historical stop' }, 1)]
    const before = structuredClone(events)
    expect(reconstructAcademicResearchRecoveryState(events, { ...target, researchBriefId: createResearchBriefId() }))
      .toMatchObject({ status: 'failed', failure: { code: 'brief_identity_mismatch' } })
    expect(events).toEqual(before)
  })

  it('keeps the target run plan when another Brief is saved later', () => {
    const saved = plan()
    const events: SessionEvent[] = [sessionEvent('academic/search-plan', saved, 0),
      sessionEvent('academic/candidate-batch-decision', { retrievalRunId: target.retrievalRunId,
        batchIndex: 1, action: 'schedule_batch', workVersionIds: versions.slice(0, 1), searchQuestions: [], reason: 'pending' }, 1),
      sessionEvent('academic/search-plan', { ...plan(), researchBriefId: createResearchBriefId() }, 2)]
    expect(reconstructAcademicResearchRecoveryState(events, target))
      .toMatchObject({ status: 'resumable', input: { searchPlan: saved, checkpoint: null } })
  })

  it.each(['completed', 'cancelled'] as const)('retains the historical %s state without making it resumable', (status) => {
    const events: SessionEvent[] = [sessionEvent('academic/search-plan', plan(), 0),
      sessionEvent('academic/candidate-batch-decision', { retrievalRunId: target.retrievalRunId,
        batchIndex: null, action: 'stop', workVersionIds: [], searchQuestions: [], reason: 'historical terminal' }, 1),
      sessionEvent('academic/run-settlement', { retrievalRunId: target.retrievalRunId, status,
        completedAt: '2026-10-09T00:00:02.000Z' }, 2)]
    expect(reconstructAcademicResearchRecoveryState(events, target)).toMatchObject({ status, input: { checkpoint: null } })
  })

  it('rebuilds settled batches, pending candidates, and latest committed coverage', () => {
    const observedCoverage = coverage()
    const state = reconstructAcademicResearchRecoveryState([
      sessionEvent('academic/search-plan', plan(), 0),
      sessionEvent('academic/candidate-batch-decision', { retrievalRunId: target.retrievalRunId,
        batchIndex: 1, action: 'schedule_batch', workVersionIds: versions.slice(0, 2),
        searchQuestions: [], reason: 'initial batch' }, 1),
      sessionEvent('academic/candidate-batch-settlement', { retrievalRunId: target.retrievalRunId,
        batchIndex: 1, admittedEvidence: 4, coverage: observedCoverage,
        completedAt: '2026-10-09T00:00:02.000Z' }, 2),
      sessionEvent('academic/candidate-batch-decision', { retrievalRunId: target.retrievalRunId,
        batchIndex: 2, action: 'schedule_batch', workVersionIds: versions.slice(2),
        searchQuestions: [], reason: 'fill question gap' }, 3),
    ], target)

    expect(state).toMatchObject({
      status: 'resumable',
      failure: null,
      input: {
        completedBatches: [{ batchIndex: 1, workVersionIds: versions.slice(0, 2), admittedEvidence: 4 }],
        pendingCandidates: [{ batchIndex: 2, workVersionId: versions[2] }],
        coverage: observedCoverage,
      },
    })
  })

  it('returns a terminal state and accepts historical settlements without committed coverage', () => {
    const state = reconstructAcademicResearchRecoveryState([
      sessionEvent('academic/search-plan', plan(), 0),
      sessionEvent('academic/candidate-batch-decision', { retrievalRunId: target.retrievalRunId,
        batchIndex: 1, action: 'schedule_batch', workVersionIds: versions.slice(0, 1),
        searchQuestions: [], reason: 'initial batch' }, 1),
      sessionEvent('academic/candidate-batch-settlement', { retrievalRunId: target.retrievalRunId,
        batchIndex: 1, admittedEvidence: 2, completedAt: '2026-10-09T00:00:02.000Z' }, 2),
      sessionEvent('academic/run-settlement', { retrievalRunId: target.retrievalRunId,
        status: 'completed', completedAt: '2026-10-09T00:00:03.000Z' }, 3),
    ], target)

    expect(state.status).toBe('completed')
    expect(state.input?.coverage).toBeNull()
  })

  it('resumes overlapping reading batches across a crash between a decision or settlement and its checkpoint', () => {
    const { input, records } = draftFixture(3)
    const approved = { ...plan(), queries: [], maximumSearchRounds: 1 }
    const candidates = records.map(({ workVersion: version }) => ({ version, workVersionId: version.workVersionId,
      urls: ['https://example.test/' + version.workVersionId], sourceProvider: 'fixture',
      extractionMethod: { method: 'fixture', methodVersion: '1' }, hasHistoricalEvidence: false }))
    const ids = candidates.map(c => c.workVersionId)
    const first = { retrievalRunId: target.retrievalRunId, batchIndex: 1, action: 'schedule_batch' as const,
      reason: 'fixed_reading_list', workVersionIds: ids.slice(0, 2), searchQuestions: [] }
    const replacement = { ...first, batchIndex: 2, workVersionIds: ids.slice(2) }
    const { researchBriefId, researchBriefVersion } = target
    const checkpoint: AcademicResearchRecoveryCheckpoint = {
      schemaVersion: 1, retrievalRunId: target.retrievalRunId, startedAt: '2026-10-09T00:00:00Z',
      works: records.map(r => r.academicWork), versions: records.map(r => r.workVersion), candidates, readingReserve: candidates,
      executedQueries: [], search: null, assessments: [], rounds: [], papers: [], providerFailures: [],
      paperFailures: [{ workVersionId: ids[0]!, stage: 'fulltext' }], availableFulltextWorks: 0,
      selectionTruncated: false, selectionLimitations: [], coverage: null, consecutiveBatchesWithoutEvidence: 0,
      plan: { ...approved, constraints: createHybridSearchConstraints(input.brief),
        inclusionTargets: { minimum: 1, target: 2, maximum: 2 }, rankingPolicy: ACADEMIC_CANDIDATE_RANKING_POLICY_V2,
        citationExpansionSeeds: [] },
      ranking: { schemaVersion: 1, researchBriefId, researchBriefVersion,
        evaluations: [], queues: { p0: [], p1: [], p2: [], excluded: [] }, limitations: [] },
      policy: { initialBatchSize: 2, evidenceGapBatchSize: 1, replenishmentBatchSize: 1, minimumQuestionSupportingWorks: 1 },
      decisions: [first], settlements: [], scheduledWorkVersionIds: first.workVersionIds,
      completedBatchCount: 0, completedSearchRounds: 1, pendingBatchIndex: 1,
    }
    const events: SessionEvent[] = [
      sessionEvent('academic/search-plan', approved, 0),
      sessionEvent('academic/candidate-batch-decision', first, 1),
      sessionEvent('academic/recovery-checkpoint', checkpoint, 2),
      sessionEvent('academic/candidate-batch-decision', replacement, 3),
    ]
    const scheduled = reconstructAcademicResearchRecoveryState(events, target)
    expect(scheduled.input?.checkpoint).toMatchObject({ decisions: [first, replacement], pendingBatchIndex: 1,
      scheduledWorkVersionIds: ids, paperFailures: checkpoint.paperFailures })
    const completion = { retrievalRunId: target.retrievalRunId, batchIndex: 1, admittedEvidence: 0, completedAt: '2026-10-09T00:00:05Z' }
    const active = scheduled.input!.checkpoint!
    events.push(sessionEvent('academic/recovery-checkpoint', { ...active,
      paperFailures: [...active.paperFailures, { workVersionId: ids[1]!, stage: 'fulltext' }] }, 4))
    expect(reconstructAcademicResearchRecoveryState([...events, sessionEvent('academic/candidate-batch-settlement',
      { ...completion, batchIndex: 2 }, 5)], target).failure?.code).toBe('batch_history_inconsistent')
    events.push(sessionEvent('academic/candidate-batch-settlement', completion, 5))
    const settled = reconstructAcademicResearchRecoveryState(events, target)
    expect(settled.input?.checkpoint).toMatchObject({ completedBatchCount: 1, pendingBatchIndex: 2,
      settlements: [completion], scheduledWorkVersionIds: ids })
    expect(settled.input?.pendingCandidates).toEqual([{ batchIndex: 2, workVersionId: ids[2] }])
  })

  it('rejects a run without a preceding approved plan', () => {
    const state = reconstructAcademicResearchRecoveryState([
      sessionEvent('academic/candidate-batch-decision', { retrievalRunId: target.retrievalRunId,
        batchIndex: null, action: 'stop', workVersionIds: [], searchQuestions: [], reason: 'exhausted' }, 0),
    ], target)

    expect(state).toMatchObject({ status: 'failed', failure: { code: 'search_plan_missing' } })
  })

  it('rejects a plan bound to another Brief version', () => {
    const state = reconstructAcademicResearchRecoveryState([
      sessionEvent('academic/search-plan', { ...plan(), researchBriefVersion: 2 }, 0),
      sessionEvent('academic/candidate-batch-decision', { retrievalRunId: target.retrievalRunId,
        batchIndex: null, action: 'stop', workVersionIds: [], searchQuestions: [], reason: 'exhausted' }, 1),
    ], target)

    expect(state).toMatchObject({ status: 'failed', failure: { code: 'brief_version_mismatch' } })
  })

  it('rejects a settlement without a preceding scheduling decision', () => {
    const state = reconstructAcademicResearchRecoveryState([
      sessionEvent('academic/search-plan', plan(), 0),
      sessionEvent('academic/candidate-batch-settlement', { retrievalRunId: target.retrievalRunId,
        batchIndex: 1, admittedEvidence: 2, completedAt: '2026-10-09T00:00:01.000Z' }, 1),
    ], target)

    expect(state).toMatchObject({ status: 'failed', failure: { code: 'batch_history_inconsistent' } })
  })

  it('rejects committed coverage from another Brief', () => {
    const state = reconstructAcademicResearchRecoveryState([
      sessionEvent('academic/search-plan', plan(), 0),
      sessionEvent('academic/candidate-batch-decision', { retrievalRunId: target.retrievalRunId,
        batchIndex: 1, action: 'schedule_batch', workVersionIds: versions.slice(0, 1),
        searchQuestions: [], reason: 'initial batch' }, 1),
      sessionEvent('academic/candidate-batch-settlement', { retrievalRunId: target.retrievalRunId,
        batchIndex: 1, admittedEvidence: 2, coverage: { ...coverage(), researchBriefId: createResearchBriefId() },
        completedAt: '2026-10-09T00:00:02.000Z' }, 2),
    ], target)

    expect(state).toMatchObject({ status: 'failed', failure: { code: 'brief_identity_mismatch' } })
  })
})
