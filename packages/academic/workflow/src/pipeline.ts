import { traceAcademicOperation, academicTraceSpan, observeAcademicTrace } from './trace.ts'
import { academicTraceSpanId } from '@deepseek-ai/dsh-academic-model'
/** Ordered searches and bounded concurrent paper processing before draft synthesis. */
import { resolvePublicationDateContext, evaluatePublicationDate, contentScreeningRules, createRetrievalRunId,
  isExecutableResearchBrief, targetIncludedWorks, type AcademicWorkId,
  type EvidenceRecord, type HybridSearchRound, type ProviderFailure,
  type ResearchBrief, type ResearchQuestionCoverageResult,
  type WorkVersion, type WorkVersionId } from '@deepseek-ai/dsh-academic-model'
import type { AcademicSourceProviderObservation, AcademicSourceSearchRequest } from '@deepseek-ai/dsh-academic-source'
import { createIngestIndex, ingestWorks, summarizeIngestAudit, type IngestOutcome } from '@deepseek-ai/dsh-academic-ingestion'
import { EvidenceError, fetchAcademicFullText, hasBodySegment, type AcademicFullTextObservation } from '@deepseek-ai/dsh-academic-evidence'
import { prepareSynthesisInput, synthesisSections, synthesisAnalysis, SynthesisError } from '@deepseek-ai/dsh-academic-analysis'
import { generateReport } from '@deepseek-ai/dsh-academic-report'
import { AuthoredHtmlValidationError } from '@deepseek-ai/dsh-authored-report'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { FIXED_READING_LIST, fixedReadingBrief, hasFixedReadingList } from './fixed-reading-list.ts'
import { RollingPapers } from './rolling-papers.ts'
import { extractPaperEvidence } from './paper.ts'
import { WorkflowLogError } from './model-errors.ts'
import { researchRetrievalDisclosure } from './report-disclosure.ts'
import { buildRetrievalRun, createPaperProviderFailure, evidenceRejectionLimitations,
  type RetrievalSearchObservation } from './retrieval-run.ts'
import type { PaperEvidenceResult } from './types.ts'
import type { PaperEvidenceProgressObservation } from './model-types.ts'
import type { HybridSearchProgressObservation } from './hybrid-search.ts'
import { MAX_DRAFT_SEARCH_QUERIES } from './pipeline-types.ts'
import { collectHybridRun, type HybridRunObservation } from './hybrid-run.ts'
import type { DraftPipelineAdapters, DraftPipelineInput, DraftPipelineResult, DraftPipelineSearch, DraftSearchResult,
  PaperProcessingFailure,
  CandidateScheduling, PaperSelectionResult, ReplenishedCandidates, SelectedPaper } from './pipeline-types.ts'
import { createAcademicWorkflowProgressPublisher, type AcademicWorkflowProgressFailureCode,
  type AcademicWorkflowProgressStage,
  type AcademicWorkflowProgressStatus } from './progress.ts'
import { planCandidateBatch, type CandidateBatchDecision } from './candidate-batches.ts'
import { admitFulltextCandidates } from './fulltext-admission.ts'
import { CoverageRepairRuntime } from './coverage-runtime.ts'
import type { CoverageRepairState, CoverageReviewInput } from './coverage-types.ts'
import type { EvidenceExtractionInput } from '@deepseek-ai/dsh-academic-evidence'
import { coverageCandidateScore, coverageWindowSegments, selectCoverageWindows } from './coverage-targeting.ts'
import type { AcademicBatchDecisionEvent, AcademicBatchSettlementEvent,
  AcademicQueryWorkflowObservation } from './query-workflow.ts'

/**
 * Search, reconcile, acquire and extract papers before analyzing and evaluating a draft.
 * Scope and explicit query planning remain caller-owned; this pass executes the approved order.
 * @param input Approved brief, ordered search requests and explicit synthetic-data disclosure.
 * @param adapters Existing source/web/model adapters, scope selector and clock.
 * @param signal Caller-owned cancellation and elapsed-time budget.
 * @returns Draft, paper outcomes, and one terminal retrieval record; cancellation retains observations without a report.
 * @throws Rejects unapproved input, invalid query bounds or selection, search failure, logging failure, or downstream programming errors.
 */
export async function runResearchDraft(
  input: DraftPipelineInput,
  adapters: DraftPipelineAdapters,
  signal?: AbortSignal,
): Promise<DraftPipelineResult> {
  const startedAt = input.recovery?.startedAt ?? input.publicationDateContext?.startedAt ?? adapters.now()
  const publicationDateContext = resolvePublicationDateContext(input.brief, startedAt,
    input.recovery?.publicationDateContext ?? input.publicationDateContext)
  const fixed = input.recovery ? hasFixedReadingList(input.recovery) : input.fixedReadingList === true
  const executionBrief = fixed ? fixedReadingBrief(input.brief) : input.brief
  const brief: ResearchBrief = { ...executionBrief, publicationWindow: publicationDateContext.window }
  const contentRules = contentScreeningRules(brief)
  const explicitDatePolicy = brief.publicationDatePolicy !== undefined || input.publicationDateContext !== undefined
    || input.recovery?.publicationDateContext !== undefined
  const paperConcurrency = input.paperConcurrency ?? 1
  if (brief.coverageRequirements !== undefined && (input.coverageRepairPolicy === undefined || adapters.reviewCoverage === undefined)) {
    throw new Error('Approved coverage requirements need an explicit repair policy and reviewer.')
  }
  if (!Number.isSafeInteger(paperConcurrency) || paperConcurrency < 1) {
    throw new Error('Paper concurrency must be a positive safe integer.')
  }
  if (!isExecutableResearchBrief(brief)) throw new Error('Current research brief requires approval.')
  synthesisSections(brief)
  const limits = brief.stopConditions
  const includedWorkTarget = targetIncludedWorks(brief)
  if (limits.maximumSearchRounds < 1 || limits.maximumCandidateWorks < 1 || limits.maximumIncludedWorks < 1) {
    throw new Error('Research limits do not permit this pass.')
  }
  const searches = normalizeSearches(input.searches,
    fixed ? undefined : brief.domainResearchPlan === undefined ? MAX_DRAFT_SEARCH_QUERIES : 12)
  if (limits.maximumElapsedMinutes !== null) {
    const deadline = AbortSignal.timeout(limits.maximumElapsedMinutes * 60_000)
    signal = signal === undefined ? deadline : AbortSignal.any([signal, deadline])
  }
  const maxResults = sharedCandidateLimit(searches, limits.maximumCandidateWorks)
  const recovery = input.recovery
  if (recovery !== undefined && (recovery.plan.researchBriefId !== brief.researchBriefId
    || recovery.plan.researchBriefVersion !== brief.version)) {
    throw new Error('Recovery checkpoint belongs to a different ResearchBrief version.')
  }
  const retrievalRunId = recovery?.retrievalRunId ?? input.retrievalRunId ?? createRetrievalRunId()
  if (explicitDatePolicy) adapters.onPublicationDateContext?.(publicationDateContext, retrievalRunId)
  const progress = createAcademicWorkflowProgressPublisher(retrievalRunId, startedAt, searches.length,
    fixed ? 0 : brief.questions.length, adapters.now, adapters.onProgress)
  let latestStage: AcademicWorkflowProgressStage = 'retrieval'
  const papers: PaperEvidenceResult[] = [...(recovery?.papers ?? [])]
  const admittedEvidence: EvidenceRecord[] = papers.flatMap(result =>
    result.status === 'extracted' || result.status === 'partially_extracted'
      ? result.evidence.evidenceRecords : [])
  const failures: PaperProcessingFailure[] = [...(recovery?.paperFailures ?? [])]
  const providerFailures: ProviderFailure[] = [...(recovery?.providerFailures ?? [])]
  const executedQueries: string[] = [...(recovery?.executedQueries ?? [])]
  const searchResults: (DraftSearchResult & { readonly query: string })[] = []
  let hybridSearch: HybridRunObservation | undefined
  let search: RetrievalSearchObservation | null = recovery?.search ?? null
  let ingested: IngestOutcome = recovery === undefined ? ingestWorks(createIngestIndex(), []) : {
    index: createIngestIndex(),
    works: recovery.works,
    versions: recovery.versions,
    verifiedDiscoveries: [],
    audit: { entries: [] },
  }
  let academicWorkIds: readonly AcademicWorkId[] = recovery?.candidates.map(candidate => candidate.version.academicWorkId) ?? []
  let availableFulltextWorks = recovery?.availableFulltextWorks ?? 0
  let selectionTruncated = recovery?.selectionTruncated ?? false
  let usableWorkIds: readonly AcademicWorkId[] = []
  const selectionLimitations: string[] = [...(recovery?.selectionLimitations ?? [])]
  let queryWorkflow: AcademicQueryWorkflowObservation | undefined
  let coverageRuntime: CoverageRepairRuntime | undefined = undefined
  const publishQueryWorkflow = (
    value: Omit<AcademicQueryWorkflowObservation, 'sequence' | 'observedAt'>,
  ): void => {
    queryWorkflow = { ...value, sequence: (queryWorkflow?.sequence ?? -1) + 1, observedAt: adapters.now() }
    try {
      adapters.onQueryWorkflow?.(structuredClone(queryWorkflow))
    } catch {
      // Query-workflow observation is read-only; a broken subscriber cannot change research settlement.
    }
  }
  const updateQueryWorkflow = (
    value: Partial<Omit<AcademicQueryWorkflowObservation, 'schemaVersion' | 'retrievalRunId' | 'sequence' | 'observedAt'>>,
  ): void => {
    if (queryWorkflow === undefined) return
    publishQueryWorkflow({ ...queryWorkflow, ...value })
  }
  const settle = (cancelled: boolean): DraftPipelineResult => ({
    completedSearchQueries: executedQueries,
    ...hybridSearch === undefined ? {} : { hybridSearch },
    ...queryWorkflow === undefined ? {} : { queryWorkflow },
    status: cancelled ? 'cancelled' : 'completed',
    synthesis: { status: 'not_run', reasons: cancelled
      ? [signal?.reason instanceof DOMException && signal.reason.name === 'TimeoutError'
        ? '达到计划时间上限；已保留完成的论文处理结果，未生成洞察报告。' : '研究已取消，未生成洞察报告。'] : [] },
    retrievalRun: buildRetrievalRun({ retrievalRunId, brief, startedAt, completedAt: adapters.now(), cancelled,
      queries: executedQueries, search, academicWorkIds, papers, paperFailures: failures,
      failures: providerFailures, availableFulltextWorks, selectionTruncated, selectionLimitations, includedWorkIds: usableWorkIds }),
    papers,
    failures,
    ...coverageRuntime === undefined ? {} : { coverageRepair: coverageRuntime.state },
    analysis: null,
    report: null,
  })
  const cancel = (): DraftPipelineResult => {
    updateQueryWorkflow({ status: 'cancelled' })
    progress.cancel(latestStage)
    return settle(true)
  }
  if (signal?.aborted) return cancel()
  if (recovery === undefined) {
    progress.startStage('retrieval', searches.length, 'queries')
    for (const [queryOffset, request] of searches.entries()) {
      executedQueries.push(request.query)
      const queryKey = `query:${queryOffset}`
      progress.setActivity(queryKey, { kind: 'query', stage: 'retrieval', queryIndex: queryOffset + 1,
        queryCount: searches.length, query: request.query, channels: request.channels, startedAt: adapters.now() })
      const providerStartedAt = new Map<string, string>()
      const observeProvider = (observation: AcademicSourceProviderObservation): void => {
        const activityKey = `${queryKey}:provider:${observation.provider}`
        const observedAt = adapters.now()
        if (observation.phase === 'started') providerStartedAt.set(observation.provider, observedAt)
        const status = observation.phase === 'started' ? 'running' : observation.settlement ?? 'failed'
        const failureCode = status === 'failed' ? observation.category ?? 'unknown'
          : status === 'cancelled' ? 'cancelled' : null
        progress.setActivity(activityKey, {
          kind: 'provider',
          stage: 'retrieval',
          queryIndex: queryOffset + 1,
          queryCount: searches.length,
          providerId: observation.provider,
          operation: 'academic_search',
          status,
          itemIndex: null,
          itemCount: null,
          discoveredRecords: observation.phase === 'settled' ? observation.works : null,
          failureCode,
          startedAt: providerStartedAt.get(observation.provider) ?? observedAt,
          completedAt: observation.phase === 'settled' ? observedAt : null,
        })
      }
      const hybridStartedAt = new Map<string, string>()
      const observeHybrid = (observation: HybridSearchProgressObservation): void => {
        const item = observation.itemIndex === null ? 'aggregate' : String(observation.itemIndex)
        const activityKey = `${queryKey}:hybrid:${observation.operation}:${item}`
        const observedAt = adapters.now()
        if (observation.phase === 'started') hybridStartedAt.set(activityKey, observedAt)
        progress.setActivity(activityKey, {
          kind: 'provider',
          stage: 'retrieval',
          queryIndex: queryOffset + 1,
          queryCount: searches.length,
          providerId: observation.providerId,
          operation: observation.operation,
          status: observation.status,
          itemIndex: observation.itemIndex,
          itemCount: observation.itemCount,
          discoveredRecords: observation.discoveredRecords,
          failureCode: observation.failureCode,
          startedAt: hybridStartedAt.get(activityKey) ?? observedAt,
          completedAt: observation.phase === 'settled' ? observedAt : null,
        })
      }
      let result: DraftSearchResult
      try {
        result = await adapters.search({ query: request.query, maxResults }, signal, observeProvider, observeHybrid)
      } catch (error: unknown) {
        if (signal?.aborted) {
          selectionLimitations.push(`Search query ${executedQueries.length} was interrupted; its unsettled hybrid observations are not included.`)
          return cancel()
        }
        progress.removeActivity(queryKey, 'retrieval', null, progressFailure(error))
        progress.settleStage('retrieval', 'failed', searchResults.length, searches.length, {}, progressFailure(error))
        throw error
      }
      searchResults.push({ ...result, query: request.query })
      providerFailures.push(...result.batch.failures)
      const aggregate = aggregateSearches(searchResults)
      hybridSearch = aggregate.hybridSearch
      search = aggregate.search
      ingested = aggregate.ingested
      progress.removeActivity(queryKey, 'retrieval')
      progress.updateStage('retrieval', searchResults.length, searches.length, {
        completedQueries: searchResults.length,
        discoveredRecords: search.discoveredRecords,
        deduplicatedWorks: search.deduplicatedWorks,
        ...summarizeIngestAudit(ingested),
      })
      if (signal?.aborted) return cancel()
    }
    progress.settleStage('retrieval', progressSettlement(executedQueries.length > 0,
      search?.discoveredRecords ?? 0, providerFailures.length), searchResults.length, searches.length)
  } else {
    progress.startStage('retrieval', executedQueries.length, 'queries')
    progress.settleStage('retrieval', progressSettlement(executedQueries.length > 0,
      search?.discoveredRecords ?? 0, providerFailures.length), executedQueries.length, executedQueries.length)
  }
  latestStage = 'screening'
  progress.startStage('screening', ingested.works.length, 'works')
  const screeningStartedAt = adapters.now()
  progress.setActivity('screening', { kind: 'screening', stage: 'screening', operation: 'eligibility',
    startedAt: screeningStartedAt })
  let selection: PaperSelectionResult
  if (recovery === undefined) {
    try {
      selection = await adapters.selectPapers(ingested, {
        ...brief, stopConditions: { ...limits, maximumCandidateWorks: fixed ? limits.maximumCandidateWorks : maxResults },
      }, signal, (observation) => {
        progress.setActivity('screening', { kind: 'screening', stage: 'screening', operation: 'candidate_review',
          completedReviews: observation.completed, totalReviews: observation.total,
          failedReviews: observation.failed, skippedReviews: observation.skipped,
          title: observation.title, startedAt: screeningStartedAt })
      }, fixed)
    } catch (error: unknown) {
      progress.settleStage('screening', 'failed', 0, ingested.works.length, {}, progressFailure(error))
      throw error
    }
  } else {
    selection = {
      papers: recovery.candidates.map(({ version: _version, ...paper }) => paper),
      ...(recovery.readingReserve !== undefined && { readingReserve: recovery.readingReserve }),
      truncated: recovery.selectionTruncated,
      candidateScheduling: {
        plan: recovery.plan,
        assessments: recovery.assessments,
        ranking: recovery.ranking,
        policy: recovery.policy,
      },
    }
  }
  const candidateScheduling = selection.candidateScheduling
  const selected = selection.papers
  if (!fixed && recovery === undefined && candidateScheduling?.policy.fulltext !== undefined
    && candidateScheduling.policy.fulltext.maximumWorks < includedWorkTarget) {
    selectionLimitations.push(`全文处理预算 ${candidateScheduling.policy.fulltext.maximumWorks} 篇低于计划目标 ${includedWorkTarget} 篇；不会自动扩大预算或降低计划目标。`)
  }
  if (candidateScheduling !== undefined) {
    const completedAt = adapters.now()
    publishQueryWorkflow({
      schemaVersion: 1,
      retrievalRunId,
      status: 'running',
      plan: candidateScheduling.plan,
      ...(fixed && { fixedReadingList: true }),
      works: ingested.works,
      versions: ingested.versions,
      assessments: candidateScheduling.assessments,
      ranking: candidateScheduling.ranking,
      rounds: recovery?.rounds ?? completedRounds(candidateScheduling.plan, startedAt, completedAt,
        providerFailures.length === 0 ? 'success' : ingested.works.length === 0 ? 'failed' : 'partial_success'),
      decisions: recovery?.decisions ?? [],
      settlements: recovery?.settlements ?? [],
      coverage: recovery?.coverage ?? null,
      stopDecision: null,
      limitations: [],
    })
  }
  selectionTruncated = selection.truncated
  if (selection.truncated) selectionLimitations.push('候选选择器限制了可处理的论文范围。')
  if (signal?.aborted) return cancel()
  const candidateLimit = fixed ? limits.maximumCandidateWorks : maxResults
  if (selected.length > candidateLimit) throw new Error('Selection exceeds the approved candidate limit.')
  const versions = new Map(ingested.versions.map(version => [version.workVersionId, version]))
  const selectedWorks = new Set<string>()
  // Validate the whole selection before spending network or model work on any paper.
  let validated: { readonly paper: SelectedPaper; readonly version: WorkVersion }[]
  try {
    validated = reconcileSelectedPapers(selected, versions, selectedWorks, brief)
  } catch (error: unknown) {
    progress.settleStage('screening', 'failed', 0, ingested.works.length, {}, progressFailure(error))
    throw error
  }
  academicWorkIds = validated.map(item => item.version.academicWorkId)
  const fulltextTarget = limits.maximumIncludedWorks
  let plannedPapers = fixed ? fulltextTarget : Math.min(validated.length, limits.maximumIncludedWorks)
  let plannedFulltextAttempts = plannedPapers
  progress.settleStage('screening', 'success', ingested.works.length, ingested.works.length, {
    candidateWorks: validated.length,
    totalPapers: plannedPapers,
  })
  const evidenceAdmission = () => {
    const extracted = papers.filter(result => result.status === 'extracted' || result.status === 'partially_extracted')
    const successfulWorks = new Set(extracted.map(result => result.version.academicWorkId))
    const admission = prepareSynthesisInput({ schemaVersion: 1, synthetic: input.synthetic,
      brief: fixed ? { ...brief, questions: [] } : brief, retrievalRunId,
      analysisInput: { academicWorks: ingested.works.filter(work => successfulWorks.has(work.academicWorkId)),
        workVersions: extracted.map(result => result.version),
        evidenceRecords: extracted.flatMap(result => result.evidence.evidenceRecords),
        questionLinks: extracted.flatMap(result => result.evidence.questionLinks),
        evidenceCards: extracted.map(result => result.evidence.evidenceCard),
        sourceLocators: extracted.flatMap(result => result.evidence.sourceLocators) },
      coverageSummary: settle(false).retrievalRun.coverageSummary, sourceFailures: providerFailures })
    usableWorkIds = admission.usableWorkIds
    return admission
  }
  const paperAbort = new AbortController()
  const paperSignal = signal === undefined ? paperAbort.signal : AbortSignal.any([signal, paperAbort.signal])
  const isPaperCancelled = () => paperSignal.aborted
  const parsedSources = new Map<WorkVersionId, EvidenceExtractionInput>()
  let coverageRoutingSources: NonNullable<CoverageReviewInput['repairSources']> = []
  let persistCoverageCheckpoint: ((state: CoverageRepairState) => void) | undefined
  const coverageInput = (): CoverageReviewInput => {
    const extracted = papers.flatMap(paper => paper.status === 'extracted' || paper.status === 'partially_extracted' ? [paper] : [])
    const targeting = coverageRuntime?.state.policy.targeting ?? input.coverageRepairPolicy?.targeting
    const requirements = brief.coverageRequirements ?? []
    const weak = requirements.map(r => ({ ...r, aspects: r.aspects.filter(a => a.evidenceRequirement === 'quantitative'
      || !extracted.flatMap(p => p.evidence.evidenceRecords).filter(record => extracted.some(p =>
        p.evidence.questionLinks.some(link => link.evidenceId === record.evidenceId && link.question === r.question)))
        .some(record => a.searchTerms.some(t => record.sourcedStatement.toLowerCase().includes(t.toLowerCase())
          || record.extractionMethod.method === 'reviewed-paper-summary' && record.verbatimExcerpt.status === 'available'
            && record.verbatimExcerpt.value.toLowerCase().includes(t.toLowerCase())))) }))
      .filter(r => r.aspects.length > 0)
    let remainingOptions = targeting?.maximumSourceOptions ?? 0
    const repairSources: NonNullable<CoverageReviewInput['repairSources']>[number][] = []
    if (targeting !== undefined && coverageRuntime?.state.review === null) for (const paper of extracted) {
      const source = parsedSources.get(paper.version.workVersionId)
      if (source === undefined || remainingOptions <= 0) continue
      const windows = weak.flatMap(r => r.aspects.flatMap(a => selectCoverageWindows(source,
        [{ ...r, aspects: [a] }], paper.evidence, { ...targeting, maximumWindowsPerPaper: 1 },
        targeting.maximumWindowCharacters, r.question)))
        .toSorted((a, b) => b.primaryAspectIds.length - a.primaryAspectIds.length || b.score - a.score)
        .filter((w, index, all) => !all.slice(0, index).some(p => p.segmentIndex === w.segmentIndex && p.start < w.end && w.start < p.end))
        .slice(0, Math.min(targeting.maximumWindowsPerPaper, remainingOptions))
      if (windows.length === 0) continue
      remainingOptions -= windows.length
      repairSources.push({ workVersionId: paper.version.workVersionId,
        title: ingested.works.find(w => w.academicWorkId === paper.version.academicWorkId)?.title ?? '',
        windows: windows.map((w) => {
          const segment = source.segments[w.segmentIndex]
          if (segment === undefined) throw new Error('Coverage preview has no original source segment.')
          return { ...w, preview: segment.text.slice(w.start, Math.min(w.end, w.start + targeting.maximumPreviewCharacters)) }
        }) })
    }
    if (repairSources.length > 0) coverageRoutingSources = repairSources
    return { retrievalRunId, brief, works: ingested.works, evidence: extracted.flatMap(paper => paper.evidence.evidenceRecords),
      questionLinks: extracted.flatMap(paper => paper.evidence.questionLinks), ...repairSources.length === 0 ? {} : { repairSources } }
  }
  coverageRuntime = brief.coverageRequirements === undefined || input.coverageRepairPolicy === undefined ? undefined
    : new CoverageRepairRuntime(coverageInput(), recovery?.coverageRepairState?.policy ?? input.coverageRepairPolicy,
      recovery?.coverageRepairState,
      async (state) => {
        await adapters.onCoverageRepairState?.(state, retrievalRunId)
        persistCoverageCheckpoint?.(state)
      }, adapters.now)
  const currentCoverage = () => coverageRuntime === undefined
    ? rankedCoverage(brief, papers, evidenceAdmission().status === 'ready', adapters.now())
    : coverageRuntime.coverage(coverageInput(), evidenceAdmission().status === 'ready', adapters.now())
  const missingRequirements = () => (brief.coverageRequirements ?? []).map(r => ({ ...r,
    aspects: r.aspects.filter(a => coverageRuntime?.state.review?.aspects.find(s => s.aspectId === a.aspectId)?.status !== 'covered')
      .map(a => ({ ...a, searchTerms: [...new Set([...a.searchTerms,
        ...coverageRuntime?.state.review?.gapTerms?.find(g => g.aspectId === a.aspectId)?.terms ?? []])] })) }))
    .filter(r => r.aspects.length > 0)
  const repairExistingPapers = async (): Promise<void> => {
    if (coverageRuntime === undefined || adapters.repairCoverageEvidence === undefined) return
    const coverage = currentCoverage()
    const legacyMissing = (brief.coverageRequirements ?? []).map(requirement => ({ ...requirement,
      aspects: requirement.aspects.filter(aspect => coverage.questions.find(question => question.question === requirement.question)
        ?.aspects?.find(review => review.aspectId === aspect.aspectId)?.status !== 'covered') }))
      .filter(requirement => requirement.aspects.length > 0)
    const targeting = coverageRuntime.state.policy.targeting
    const missing = targeting === undefined ? legacyMissing : missingRequirements()
    const routingSources = coverageRoutingSources
    const preferred = new Map<number, string>()
    const ordered = [...papers.entries()]
    if (targeting !== undefined) {
      const selected: typeof ordered = []
      const questions = [...missing].toSorted((a, b) =>
        (coverage.questions.find(q => q.question === a.question)?.supportingWorkIds.length ?? 0)
        - (coverage.questions.find(q => q.question === b.question)?.supportingWorkIds.length ?? 0))
      for (const requirement of questions) {
        const ranked = ordered.filter(([index, paper]) => !preferred.has(index)
          && (paper.status === 'extracted' || paper.status === 'partially_extracted')).map(([index, paper]) => {
          if (paper.status !== 'extracted' && paper.status !== 'partially_extracted') throw new Error('Expected evidence paper.')
          const source = parsedSources.get(paper.version.workVersionId)
          const windows = source === undefined ? [] : selectCoverageWindows(source, [requirement], paper.evidence,
            targeting, targeting.maximumTotalCharacters, requirement.question)
          return { index, paper, primary: new Set(windows.flatMap(w => w.primaryAspectIds)).size,
            score: windows.reduce((n, w) => n + w.score, 0) }
        }).filter(item => item.score > 0).toSorted((a, b) => b.score - a.score || b.primary - a.primary)
        const best = ranked[0]
        if (best !== undefined) { selected.push([best.index, best.paper]); preferred.set(best.index, requirement.question) }
      }
      ordered.splice(0, ordered.length, ...selected, ...ordered.filter(([index]) => !preferred.has(index)))
      ordered.sort(([, a], [, b]) => {
        const index = (p: PaperEvidenceResult) => p.status === 'extracted' || p.status === 'partially_extracted'
          ? coverageRuntime.state.review?.preferredRepairs?.findIndex(r => r.workVersionId === p.version.workVersionId) ?? -1 : -1
        const ia = index(a), ib = index(b)
        return (ia < 0 ? Number.MAX_SAFE_INTEGER : ia) - (ib < 0 ? Number.MAX_SAFE_INTEGER : ib)
      })
    }
    for (const [index, paper] of ordered) {
      if (paper.status !== 'extracted' && paper.status !== 'partially_extracted') continue
      let targets = targeting === undefined ? missing.filter(requirement =>
        paper.evidence.questionLinks.some(link => link.question === requirement.question)) : missingRequirements()
      if (targets.length === 0) continue
      try {
        const candidate = validated.find(candidate => candidate.paper.workVersionId === paper.version.workVersionId)
        if (candidate === undefined) throw new Error('Included repair paper has no source handoff.')
        if (targeting !== undefined && coverageRuntime.state.repairedWorkVersionIds.length
          >= coverageRuntime.state.policy.maximumRepairPapers) break
        const reserveAcquisition = targeting !== undefined && !parsedSources.has(paper.version.workVersionId)
        if (reserveAcquisition && !await coverageRuntime.reservePaper(paper.version.workVersionId)) break
        const source = parsedSources.get(paper.version.workVersionId) ?? await coverageRuntime.runBounded(scoped =>
          (adapters.acquireFulltext ?? ((input, _version, fetcher, signal) => fetchAcademicFullText(input, fetcher, signal)))({
            ...candidate.paper,
            academicWorkId: paper.version.academicWorkId, retrievedAt: adapters.now(), focusQuestions: brief.questions },
          paper.version, adapters.fetcher, scoped), paperSignal)
        parsedSources.set(paper.version.workVersionId, source)
        const remaining = targeting === undefined ? 0 : Math.max(0,
          targeting.maximumTotalCharacters - (coverageRuntime.state.targeting?.characters ?? 0)
          - (targeting.maximumCandidateReads > (coverageRuntime.state.targeting?.candidateReads.length ?? 0)
            ? targeting.maximumWindowCharacters : 0))
        if (targeting !== undefined && remaining <= 0) break
        const routes = coverageRuntime.state.review?.preferredRepairs?.filter(r => r.workVersionId === paper.version.workVersionId)
        const supplied = routingSources.find(s => s.workVersionId === paper.version.workVersionId)
        const missingAspectIds = new Set(targets.flatMap(r => r.aspects.map(a => a.aspectId)))
        const routed = [...new Set(routes?.flatMap(r => r.windowIndexes) ?? [])]
          .flatMap(i => supplied?.windows[i] === undefined ? [] : [supplied.windows[i]])
          .filter(w => w.aspectIds.some(id => missingAspectIds.has(id)))
        const windows = targeting === undefined ? undefined : routed.length > 0
          ? routed.slice(0, targeting.maximumWindowsPerPaper).map(w => ({ ...w, primaryAspectIds: w.aspectIds, score: 0,
            end: Math.min(w.end, w.start + Math.floor(remaining / Math.min(routed.length, targeting.maximumWindowsPerPaper))) }))
          : selectCoverageWindows(source, targets, paper.evidence, targeting, remaining, preferred.get(index))
        if (windows !== undefined) {
          const ids = new Set(windows.flatMap(w => w.aspectIds))
          targets = targets.map(r => ({ ...r, aspects: r.aspects.filter(a => ids.has(a.aspectId)) })).filter(r => r.aspects.length > 0)
          if (targets.length === 0) continue
        }
        if (!reserveAcquisition && !await coverageRuntime.reservePaper(paper.version.workVersionId)) continue
        const segments = windows === undefined ? undefined : coverageWindowSegments(source, windows)
        if (segments !== undefined && !await coverageRuntime.reserveCharacters(segments.reduce((n, s) => n + s.text.length, 0))) break
        const repair = adapters.repairCoverageEvidence
        const evidence = await coverageRuntime.runBounded(scoped => repair({ retrievalRunId, source,
          initial: paper.evidence, requirements: targets, ...segments === undefined ? {} : { windows: segments } }, scoped,
        targeting === undefined ? undefined : coverageRuntime.modelBudget()), paperSignal)
        papers[index] = { ...paper, evidence }
        admittedEvidence.splice(0, admittedEvidence.length, ...coverageInput().evidence)
        await coverageRuntime.settleRepair()
      } catch (error: unknown) {
        if (paperSignal.aborted || error instanceof WorkflowLogError || !(error instanceof EvidenceError)) throw error
        await coverageRuntime.repairFailed()
      }
    }
  }
  const inspectCoverage = async (): Promise<ReturnType<typeof currentCoverage>> => {
    if (coverageRuntime === undefined || adapters.reviewCoverage === undefined) return currentCoverage()
    if (coverageRuntime.state.policy.targeting !== undefined && coverageRuntime.state.repairRounds > 0) {
      return currentCoverage()
    }
    let coverage = await coverageRuntime.review(coverageInput(), evidenceAdmission().status === 'ready', adapters.now(),
      adapters.reviewCoverage, paperSignal)
    if (!coverage.allQuestionsCovered && coverageRuntime.state.failure !== 'review_failed'
      && coverageRuntime.state.reviewCalls < coverageRuntime.state.policy.maximumReviews && await coverageRuntime.beginRepair()) {
      await repairExistingPapers()
      if (coverageRuntime.state.policy.targeting === undefined) {
        coverage = await coverageRuntime.review(coverageInput(), evidenceAdmission().status === 'ready', adapters.now(),
          adapters.reviewCoverage, paperSignal)
      }
    }
    updateQueryWorkflow({ coverage })
    return coverage
  }
  const finishCoverage = async () => {
    if (coverageRuntime === undefined || adapters.reviewCoverage === undefined) return currentCoverage()
    const coverage = await coverageRuntime.review(coverageInput(), evidenceAdmission().status === 'ready', adapters.now(),
      adapters.reviewCoverage, paperSignal)
    updateQueryWorkflow({ coverage })
    return coverage
  }
  const resolveGapCandidate = async (scheduling: CandidateScheduling | undefined, scheduled: readonly WorkVersionId[]) => {
    const runtime = coverageRuntime, targeting = runtime?.state.policy.targeting
    if (runtime === undefined || targeting === undefined || runtime.state.reviewCalls !== 1 || runtime.state.repairRounds === 0
      || (runtime.state.targeting?.candidateReads.length ?? 0) >= targeting.maximumCandidateReads
      || runtime.state.targeting?.exhausted !== null || usableWorkIds.length >= limits.maximumIncludedWorks
      || scheduled.length >= maxResults || (scheduling?.policy.fulltext !== undefined
        && scheduled.length >= scheduling.policy.fulltext.maximumWorks)) return undefined
    const missing = missingRequirements()
    const orphan = missing.map(r => ({ ...r, aspects: r.aspects.filter(a => ![...parsedSources.values()].some(source =>
      source.segments.some(s => a.searchTerms.some(t => s.text.toLowerCase().includes(t.toLowerCase()))))) }))
      .filter(r => r.aspects.length > 0)
    const targets = orphan.length > 0 ? orphan : missing
    const ranking = scheduling?.ranking
    const possible = ingested.versions.flatMap((version) => {
      const work = ingested.works.find(w => w.academicWorkId === version.academicWorkId)
      const evaluation = ranking?.evaluations.find(e => e.workVersionId === version.workVersionId)
      if (work === undefined || scheduled.includes(version.workVersionId) || version.status === 'retracted'
        || work.publicationStatus.status === 'available' && work.publicationStatus.value === 'retracted'
        || !brief.includedWorkTypes.includes(version.versionType) || (!brief.evidenceRequirements.allowPreprints && version.versionType === 'preprint')
        || (ranking !== undefined && evaluation?.hardFilter.status !== 'eligible')
        || evaluatePublicationDate(work, version, brief.publicationWindow).verdict !== 'within_window') return []
      const assessment = scheduling?.assessments.find(a => a.academicWorkId === work.academicWorkId)
      const score = coverageCandidateScore(work, version, targets, {
        ...assessment === undefined ? {} : { abstract: assessment.abstract },
        matchedQuestions: assessment?.matchedQuestions ?? evaluation?.matchedQuestions ?? [],
      })
      return score <= 0 ? [] : [{ version, score }]
    }).toSorted((a, b) => b.score - a.score || a.version.workVersionId.localeCompare(b.version.workVersionId))
    const admitted = scheduling?.policy.fulltext === undefined || ranking === undefined ? null
      : new Set(admitFulltextCandidates(possible.map(item => item.version.workVersionId), ranking,
        scheduling.assessments, scheduled, scheduling.policy.fulltext).ready)
    for (const item of possible) {
      if (admitted !== null && !admitted.has(item.version.workVersionId)) continue
      let candidate = validated.find(v => v.version.workVersionId === item.version.workVersionId)
      if (candidate === undefined) {
        const paper = adapters.resolveCoverageCandidate?.(item.version)
        if (paper === undefined || paper === null || paper.urls.length === 0) continue
        const [addition] = reconcileSelectedPapers([paper], versions, selectedWorks, brief)
        if (addition === undefined) continue
        candidate = addition
        validated.push(candidate)
        plannedPapers = Math.min(validated.length, limits.maximumIncludedWorks)
      }
      if ((await runtime.reserveCandidates([item.version.workVersionId])).length === 0
        || !await runtime.reserveCandidateRead(item.version.workVersionId)) return undefined
      return candidate
    }
    return undefined
  }
  const coverageStop = (): CandidateBatchDecision => ({ action: 'stop', batch: null, searchQuestions: [],
    stop: { shouldStop: true, reason: coverageRuntime?.state.failure === 'review_failed' ? 'review_required' : 'coverage_repair_exhausted',
      details: ['问题覆盖尚未全部满足；有限补强或覆盖核查预算已结束。',
        ...currentCoverage().questions.flatMap(question => question.gaps)] } })
  const workTitles = new Map(ingested.works.map(work => [work.academicWorkId, work.title]))
  let fatal: WorkflowLogError | undefined
  const settledPaperIds = new Set<WorkVersionId>([
    ...papers.map(paperWorkVersionId),
    ...failures.map(failure => failure.workVersionId),
  ])
  const acquiredForReading = new Set([...papers.map(paperWorkVersionId),
    ...failures.filter(failure => failure.stage === 'extraction').map(failure => failure.workVersionId)])
  let observedFulltextSettlements = settledPaperIds.size
  let observedAvailableFulltext = availableFulltextWorks
  let observedExtractionSettlements = new Set([...papers.map(paperWorkVersionId),
    ...failures.filter(failure => failure.stage === 'extraction').map(failure => failure.workVersionId)]).size
  let observedCompletedPapers = fixed ? observedExtractionSettlements : settledPaperIds.size
  let observedEvidenceRecords = admittedEvidence.length
  let observedRejectedDrafts = papers.reduce((sum, result) => sum + (
    result.status === 'extracted' || result.status === 'partially_extracted' || result.status === 'extraction_failed'
      ? result.evidence.rejectedDrafts.length : 0), 0)
  const transientExtractionFailures = new Set<WorkVersionId>()
  const incompleteExtractionPapers = new Set<WorkVersionId>()
  let activePaperLimit = paperConcurrency
  let consecutiveTransientPapers = 0
  let consecutiveCleanPapers = 0
  const processPaper = async ({ paper, version }: typeof validated[number], releaseText?: () => void) => {
    let fulltext = false
    let stage: PaperProcessingFailure['stage'] = 'fulltext'
    const activityKey = `paper:${paper.workVersionId}`
    const title = workTitles.get(version.academicWorkId) ?? null
    const work = ingested.works.find(work => work.academicWorkId === version.academicWorkId)
    if (work === undefined) throw new Error('Selected paper has no scholarly work record.')
    let fulltextAttemptStartedAt = adapters.now()
    latestStage = 'fulltext'
    progress.startStage('fulltext', fixed ? plannedFulltextAttempts : plannedPapers, 'papers')
    progress.setActivity(activityKey, { kind: 'paper', stage: 'fulltext', academicWorkId: version.academicWorkId,
      workVersionId: paper.workVersionId, title, operation: 'fulltext_fetch', batchIndex: null, batchCount: null,
      attempt: paper.urls.length === 0 ? null : 1, maximumAttempts: paper.urls.length,
      lastFailure: null, validatedEvidenceRecords: 0, rejectedEvidenceDrafts: 0, startedAt: fulltextAttemptStartedAt })
    const observeFulltext = (observation: AcademicFullTextObservation): void => {
      const observedAt = adapters.now()
      if (observation.phase === 'started') fulltextAttemptStartedAt = observedAt
      const failure = observation.settlement === 'failed' ? observation.category ?? 'unknown'
        : observation.settlement === 'cancelled' ? 'cancelled' : null
      const operation = observation.phase === 'started' ? 'fulltext_fetch'
        : observation.settlement === 'success' ? 'fulltext_parse'
          : observation.settlement === 'failed' && observation.candidateIndex < observation.candidateCount
            ? 'waiting_retry' : 'fulltext_fetch'
      progress.setActivity(activityKey, { kind: 'paper', stage: 'fulltext', academicWorkId: version.academicWorkId,
        workVersionId: paper.workVersionId, title, operation, batchIndex: null, batchCount: null,
        attempt: observation.candidateIndex, maximumAttempts: observation.candidateCount, lastFailure: failure,
        validatedEvidenceRecords: 0, rejectedEvidenceDrafts: 0, startedAt: fulltextAttemptStartedAt })
    }
    try {
      const fetcher: DraftPipelineAdapters['fetcher'] = (url, fetchSignal) => traceAcademicOperation({
        stage: 'fulltext', operation: 'fulltext_fetch', academicWorkId: version.academicWorkId,
        workVersionId: version.workVersionId,
      }, adapters.onTrace, () => adapters.fetcher(url, fetchSignal), fetchSignal)
      const source = { ...paper, academicWorkId: version.academicWorkId,
        retrievedAt: adapters.now(), focusQuestions: fixed ? [] : brief.questions }
      const acquire = (operationSignal?: AbortSignal) => adapters.acquireFulltext === undefined
        ? fetchAcademicFullText(source, fetcher, operationSignal, observeFulltext)
        : adapters.acquireFulltext(source, version, fetcher, operationSignal, observeFulltext)
      const parsed = coverageRuntime?.state.targeting?.candidateReads.includes(version.workVersionId)
        ? await coverageRuntime.runBounded(acquire, paperSignal) : await acquire(paperSignal)
      if (fixed && adapters.acquireFulltext && !hasBodySegment(parsed.segments)) {
        throw new EvidenceError('The source contains no readable paper body.', 'EVIDENCE_FULLTEXT_UNCONFIRMED')
      }
      if (coverageRuntime) {
        const { figures: _, figurePdfBytes: __, ...coverageSource } = parsed
        parsedSources.set(version.workVersionId, coverageSource)
      }
      observeAcademicTrace(adapters.onTrace, { ...academicTraceSpan(`paper:fulltext:${version.workVersionId}`,
        academicTraceSpanId('stage:fulltext'), 'paper', 'fulltext', 'paper_processing'),
      academicWorkId: version.academicWorkId, workVersionId: version.workVersionId, status: 'succeeded', endedAt: adapters.now() })
      fulltext = true
      if (fixed) acquiredForReading.add(paper.workVersionId)
      observedFulltextSettlements += 1
      observedAvailableFulltext += 1
      progress.updateStage('fulltext', observedFulltextSettlements, fixed ? plannedFulltextAttempts : plannedPapers, {
        availableFulltextPapers: observedAvailableFulltext,
      })
      if (paperSignal.aborted) return { fulltext }
      stage = 'extraction'
      latestStage = 'extraction'
      progress.startStage('extraction', plannedPapers, 'papers')
      const extractionStartedAt = adapters.now()
      progress.setActivity(activityKey, { kind: 'paper', stage: 'extraction', academicWorkId: version.academicWorkId,
        workVersionId: paper.workVersionId, title, operation: fixed ? 'paper_summary' : 'evidence_extract', batchIndex: null, batchCount: null, attempt: null, maximumAttempts: null,
        lastFailure: null, validatedEvidenceRecords: 0, rejectedEvidenceDrafts: 0, startedAt: extractionStartedAt })
      let observedBatchIndex: number | null = null
      let observedBatchCount: number | null = null
      const observeEvidence = (observation: PaperEvidenceProgressObservation): void => {
        if (observation.textFinished) { releaseText?.(); return }
        if (observation.lastFailure !== null) incompleteExtractionPapers.add(paper.workVersionId)
        if (observation.lastFailure === 'network_error' || observation.lastFailure === 'timeout') {
          transientExtractionFailures.add(paper.workVersionId)
        }
        if (observation.batchIndex !== null) observedBatchIndex = observation.batchIndex
        if (observation.batchCount !== null) observedBatchCount = observation.batchCount
        progress.setActivity(activityKey, { kind: 'paper', stage: 'extraction', academicWorkId: version.academicWorkId,
          workVersionId: paper.workVersionId, title, operation: observation.operation,
          batchIndex: observedBatchIndex, batchCount: observedBatchCount, attempt: observation.attempt,
          maximumAttempts: observation.maximumAttempts, lastFailure: observation.lastFailure,
          validatedEvidenceRecords: observation.validatedEvidenceRecords,
          rejectedEvidenceDrafts: observation.rejectedEvidenceDrafts, startedAt: extractionStartedAt })
      }
      const scope = { ...(fixed && { onReadingList: true as const }),
        inclusionRules: contentRules.filter(rule => rule.kind === 'inclusion').map(rule => rule.text),
        exclusionRules: contentRules.filter(rule => rule.kind === 'exclusion').map(rule => rule.text),
        ...(brief.publicationDatePolicy === undefined ? {} : { contentRules }),
        ...explicitDatePolicy ? { publicationDate: { context: publicationDateContext, evaluation: evaluatePublicationDate(
          work, version, brief.publicationWindow) } } : {} }
      const targeting = coverageRuntime?.state.policy.targeting
      const isGapCandidate = targeting !== undefined && coverageRuntime?.state.targeting?.candidateReads.includes(version.workVersionId)
      let result: PaperEvidenceResult
      if (isGapCandidate && coverageRuntime !== undefined && adapters.extractCoverageCandidate !== undefined) {
        const missing = missingRequirements()
        const remaining = targeting.maximumTotalCharacters - (coverageRuntime.state.targeting?.characters ?? 0)
        const lead = parsed.segments[0]
        const leadCharacters = Math.min(lead?.text.length ?? 0, targeting.contextCharacters * 2, remaining)
        const windows = selectCoverageWindows(parsed, missing, undefined, targeting, remaining - leadCharacters)
        const targetedIds = new Set(windows.flatMap(w => w.aspectIds))
        const requirements = missing.map(r => ({ ...r, aspects: r.aspects.filter(a => targetedIds.has(a.aspectId)) }))
          .filter(r => r.aspects.length > 0)
        const segments = [...lead === undefined || leadCharacters === 0 ? [] : [{ ...lead, text: lead.text.slice(0, leadCharacters) }],
          ...coverageWindowSegments(parsed, windows)]
        if (segments.length === 0 || !await coverageRuntime.reserveCharacters(segments.reduce((n, s) => n + s.text.length, 0))) {
          throw new EvidenceError('No approved gap window fits the source allowance.', 'ACADEMIC_COVERAGE_CHARACTER_BUDGET')
        }
        const reader = adapters.extractCoverageCandidate
        result = await coverageRuntime.runBounded(scoped => reader(version, {
          ...parsed, focusQuestions: requirements.map(r => r.question), segments }, scope, requirements,
        coverageRuntime.modelBudget(), scoped), paperSignal)
      } else {
        result = await extractPaperEvidence(version, parsed, paper.hasHistoricalEvidence, adapters.generator, scope,
          paperSignal, observeEvidence, adapters.verifiedGenerator)
      }
      observeAcademicTrace(adapters.onTrace, { ...academicTraceSpan(`paper:extraction:${version.workVersionId}`, academicTraceSpanId('stage:extraction'), 'paper', 'extraction', 'paper_processing'),
        academicWorkId: version.academicWorkId, workVersionId: version.workVersionId, businessStatus: result.status,
        status: result.status === 'extracted' ? 'succeeded' : result.status === 'partially_extracted' ? 'partial_success'
          : result.status === 'extraction_failed' ? 'failed' : 'skipped', endedAt: adapters.now() })
      observedExtractionSettlements += 1
      observedCompletedPapers += 1
      const evidenceRecords = result.status === 'extracted' || result.status === 'partially_extracted'
        || result.status === 'extraction_failed' ? result.evidence.evidenceRecords.length : 0
      const rejectedDrafts = result.status === 'extracted' || result.status === 'partially_extracted'
        || result.status === 'extraction_failed' ? result.evidence.rejectedDrafts.length : 0
      observedEvidenceRecords += evidenceRecords
      observedRejectedDrafts += rejectedDrafts
      progress.updateStage('extraction', observedExtractionSettlements, plannedPapers, {
        completedPapers: observedCompletedPapers,
        validatedEvidenceRecords: observedEvidenceRecords,
        rejectedEvidenceDrafts: observedRejectedDrafts,
      })
      const resultFailure = result.status === 'partially_extracted' || result.status === 'extraction_failed'
        ? 'parse_failed' : null
      progress.removeActivity(activityKey, 'extraction', paper.workVersionId, resultFailure, version.academicWorkId)
      return { fulltext, result }
    } catch (error: unknown) {
      if (error instanceof WorkflowLogError) {
        fatal ??= error
        paperAbort.abort(error)
      }
      if (paperSignal.aborted) return { fulltext }
      const providerFailure = createPaperProviderFailure(paper, stage, error)
      if (!fixed || stage === 'extraction') observedCompletedPapers += 1
      if (stage === 'fulltext') {
        observedFulltextSettlements += 1
        progress.updateStage('fulltext', observedFulltextSettlements, fixed ? plannedFulltextAttempts : plannedPapers, {
          completedPapers: observedCompletedPapers,
        })
      } else {
        observedExtractionSettlements += 1
        progress.updateStage('extraction', observedExtractionSettlements, plannedPapers, {
          completedPapers: observedCompletedPapers,
        })
      }
      progress.removeActivity(activityKey, stage, paper.workVersionId, providerFailure.category, version.academicWorkId)
      return { fulltext, failure: { workVersionId: paper.workVersionId, stage }, providerFailure }
    }
  }
  let savePaperOutcome: (() => void) | undefined
  const collect = (paper: typeof validated[number]['paper'], outcome: Awaited<ReturnType<typeof processPaper>>) => {
    if (!outcome.fulltext) {
      transientExtractionFailures.delete(paper.workVersionId)
    } else if (transientExtractionFailures.delete(paper.workVersionId)) {
      consecutiveTransientPapers += 1
      consecutiveCleanPapers = 0
      if (consecutiveTransientPapers >= 2 && activePaperLimit > 1) {
        activePaperLimit -= 1
        consecutiveTransientPapers = 0
      }
    } else {
      consecutiveTransientPapers = 0
      consecutiveCleanPapers += 1
      if (consecutiveCleanPapers >= 2 && activePaperLimit < paperConcurrency) {
        activePaperLimit += 1
        consecutiveCleanPapers = 0
      }
    }
    if (outcome.fulltext && (!fixed || outcome.result || outcome.failure)) availableFulltextWorks += 1
    if (outcome.failure) failures.push(outcome.failure)
    if (outcome.providerFailure) providerFailures.push(outcome.providerFailure)
    if (outcome.result) {
      papers.push(outcome.result)
      if (outcome.result.status === 'extracted' || outcome.result.status === 'partially_extracted') {
        // Capture source-checked extraction before an analysis adapter receives the working evidence graph.
        admittedEvidence.push(...structuredClone(outcome.result.evidence.evidenceRecords))
      }
      if (outcome.result.status === 'partially_extracted' || outcome.result.status === 'extraction_failed') {
        providerFailures.push(createPaperProviderFailure(paper, 'extraction',
          new EvidenceError('Some model drafts failed source verification.', 'EVIDENCE_DRAFTS_REJECTED')))
        if (outcome.result.status === 'extraction_failed') failures.push({ workVersionId: paper.workVersionId, stage: 'extraction' })
      }
    }
    evidenceAdmission()
    if (outcome.result || outcome.failure) {
      settledPaperIds.add(paper.workVersionId)
      savePaperOutcome?.()
    }
    progress.updateCounts('extraction', {
      includedPapers: usableWorkIds.length,
      validatedEvidenceRecords: admittedEvidence.length,
      rejectedEvidenceDrafts: papers.reduce((sum, result) => sum + (
        result.status === 'extracted' || result.status === 'partially_extracted' || result.status === 'extraction_failed'
          ? result.evidence.rejectedDrafts.length : 0), 0),
    })
  }
  let attempted = settledPaperIds.size
  let stopped = false
  const pendingPapers = () => new RollingPapers<typeof validated[number]['paper'], Awaited<ReturnType<typeof processPaper>>>(
    outcome => fixed ? outcome.fulltext : outcome.result?.status === 'extracted' || outcome.result?.status === 'partially_extracted')
  const processGroup = async (group: readonly typeof validated[number][]) => {
    const pending = pendingPapers()
    let offset = 0
    try {
      while (offset < group.length || pending.size > 0) {
        while (!paperSignal.aborted && offset < group.length && pending.active < activePaperLimit
          && (fixed ? availableFulltextWorks + pending.reserved < fulltextTarget
            : usableWorkIds.length + pending.reserved < limits.maximumIncludedWorks)) {
          const candidate = group[offset++]
          if (candidate === undefined) break
          attempted += 1
          if (fixed) plannedFulltextAttempts = Math.max(plannedFulltextAttempts, attempted)
          pending.start(candidate.paper, release => processPaper(candidate, release))
        }
        if (!pending.size) break
        await pending.advance(collect)
      }
    } catch (error: unknown) {
      paperAbort.abort(error)
      await pending.drain()
      throw error
    }
  }
  try {
    if (fixed && candidateScheduling === undefined) {
      await processGroup(validated)
    } else if (candidateScheduling === undefined) {
      const pending = pendingPapers()
      try {
        while (attempted < validated.length || pending.size > 0) {
          let holdForCoverage = false
          const admission = evidenceAdmission()
          if (coverageRuntime?.state.policy.targeting !== undefined && pending.size === 0
            && limits.stopWhenEvidenceRequirementsMet && admission.status === 'ready' && usableWorkIds.length >= includedWorkTarget) {
            await inspectCoverage()
            const candidate = await resolveGapCandidate(undefined,
              papers.map(paperWorkVersionId).concat(failures.map(f => f.workVersionId)))
            if (candidate !== undefined) {
              attempted++
              collect(candidate.paper, await processPaper(candidate))
            }
            const coverage = await finishCoverage()
            stopped = true
            if (!coverage.allQuestionsCovered) {
              selectionTruncated = true
              selectionLimitations.push(...coverageStop().stop.details)
            }
          }
          if (!stopped && attempted < validated.length && !paperSignal.aborted) {
            if (limits.stopWhenEvidenceRequirementsMet && admission.status === 'ready'
              && usableWorkIds.length >= includedWorkTarget) {
              if (coverageRuntime !== undefined && pending.size > 0) holdForCoverage = true
              else if (coverageRuntime === undefined || (await inspectCoverage()).allQuestionsCovered) {
                stopped = true
                selectionTruncated = true
                selectionLimitations.push(`证据已达到计划数量要求，停止补选；已${paperConcurrency === 1 ? '处理' : '启动'} ${attempted} 篇候选，剩余 ${validated.length - attempted} 篇未处理。`)
              } else if (coverageRuntime.state.failure === 'review_failed'
                || coverageRuntime.state.reviewCalls >= coverageRuntime.state.policy.maximumReviews
                || coverageRuntime.state.repairCandidateIds.length >= coverageRuntime.state.policy.maximumNewCandidateWorks) {
                stopped = true
                selectionLimitations.push(...coverageStop().stop.details)
              }
            } else if (usableWorkIds.length >= limits.maximumIncludedWorks) {
              stopped = true
              selectionTruncated = true
              selectionLimitations.push(`达到成功纳入上限 ${limits.maximumIncludedWorks} 篇，停止补选。`)
            }
          }
          // Every unsettled candidate reserves an inclusion slot; completion order cannot change selection.
          while (!stopped && !holdForCoverage && !paperSignal.aborted && attempted < validated.length
            && pending.active < activePaperLimit && usableWorkIds.length + pending.reserved < limits.maximumIncludedWorks) {
            const candidate = validated[attempted++]
            if (candidate === undefined) break
            if (coverageRuntime !== undefined && usableWorkIds.length >= includedWorkTarget
              && (await coverageRuntime.reserveCandidates([candidate.paper.workVersionId])).length === 0) {
              stopped = true
              break
            }
            pending.start(candidate.paper, release => processPaper(candidate, release))
          }
          if (!pending.size) break
          await pending.advance(collect)
        }
      } finally {
        if (pending.size > 0) {
          paperAbort.abort()
          await pending.drain()
        }
      }
      if (coverageRuntime?.state.policy.targeting !== undefined && !paperSignal.aborted
        && evidenceAdmission().status === 'ready' && usableWorkIds.length >= includedWorkTarget) {
        await inspectCoverage()
        const candidate = await resolveGapCandidate(undefined, papers.map(paperWorkVersionId).concat(failures.map(f => f.workVersionId)))
        if (candidate !== undefined) { attempted++; collect(candidate.paper, await processPaper(candidate)) }
        await finishCoverage()
      }
    } else {
      let scheduling: CandidateScheduling = candidateScheduling
      const byVersion = new Map(validated.map(candidate => [candidate.paper.workVersionId, candidate]))
      const scheduled: WorkVersionId[] = [...(recovery?.scheduledWorkVersionIds ?? [])]
      let completedBatchCount = recovery?.completedBatchCount ?? 0
      let consecutiveBatchesWithoutEvidence = recovery?.consecutiveBatchesWithoutEvidence ?? 0
      // Multiple approved query directions make up the same initial search round. Count
      // completed rounds from the plan, never from the number of executed expressions.
      let completedSearchRounds = recovery?.completedSearchRounds
        ?? Math.max(...scheduling.plan.queries.map(query => query.roundIndex))
      let checkpointPendingBatch = recovery?.pendingBatchIndex ?? null
      const persistCheckpoint = (pendingBatchIndex: number | null, coverageState = coverageRuntime?.state): void => {
        checkpointPendingBatch = pendingBatchIndex
        adapters.onRecoveryCheckpoint?.({
          schemaVersion: 1,
          retrievalRunId,
          startedAt,
          ...explicitDatePolicy ? { publicationDateContext } : {},
          ...coverageState === undefined ? {} : { coverageRepairState: coverageState },
          executedQueries,
          search,
          works: ingested.works,
          versions: ingested.versions,
          candidates: validated.map(({ paper, version }) => ({ ...paper, version })),
          ...(selection.readingReserve !== undefined && { readingReserve: selection.readingReserve }),
          plan: scheduling.plan,
          assessments: scheduling.assessments,
          ranking: scheduling.ranking,
          policy: scheduling.policy,
          rounds: queryWorkflow?.rounds ?? [],
          decisions: queryWorkflow?.decisions ?? [],
          settlements: queryWorkflow?.settlements ?? [],
          coverage: queryWorkflow?.coverage ?? null,
          papers: [...papers],
          paperFailures: [...failures],
          providerFailures: [...providerFailures],
          availableFulltextWorks,
          selectionTruncated,
          selectionLimitations: [...selectionLimitations],
          scheduledWorkVersionIds: [...scheduled],
          completedBatchCount,
          consecutiveBatchesWithoutEvidence,
          completedSearchRounds,
          pendingBatchIndex,
        })
      }
      persistCoverageCheckpoint = (state) => { persistCheckpoint(checkpointPendingBatch, state) }
      const appendCandidates = (candidates: readonly SelectedPaper[]): void => {
        const appended = reconcileSelectedPapers(candidates, versions, selectedWorks, brief)
        validated = [...validated, ...appended]
        academicWorkIds = validated.map(item => item.version.academicWorkId)
        if (!fixed) plannedPapers = Math.min(validated.length, limits.maximumIncludedWorks)
        for (const candidate of appended) byVersion.set(candidate.paper.workVersionId, candidate)
      }
      const applyReviewedSelection = (selection: PaperSelectionResult): boolean => {
        if (selection.candidateScheduling === undefined) throw new Error('Candidate review requires ranked scheduling.')
        const changed = JSON.stringify(selection.candidateScheduling.assessments) !== JSON.stringify(scheduling.assessments)
        scheduling = selection.candidateScheduling
        appendCandidates(selection.papers.filter(paper => !byVersion.has(paper.workVersionId)))
        persistCheckpoint(null)
        return changed
      }
      let assessedCoverage: ResearchQuestionCoverageResult | undefined
      const assessCoverage = async (): Promise<ResearchQuestionCoverageResult> => {
        const coverage = rankedCoverage(brief, papers, evidenceAdmission().status === 'ready', adapters.now())
        if (admittedEvidence.length === 0 || isPaperCancelled()) return coverage
        if (adapters.assessQuestionCoverage === undefined) {
          const limitation = '未提供研究问题完整性评估器；已有证据仅表示部分支持。'
          if (!selectionLimitations.includes(limitation)) selectionLimitations.push(limitation)
          return coverage
        }
        try {
          return await adapters.assessQuestionCoverage({ retrievalRunId, coverage, evidence: admittedEvidence,
            minimumSupportingWorks: scheduling.policy.minimumQuestionSupportingWorks }, paperSignal)
        } catch (error: unknown) {
          if (error instanceof WorkflowLogError) throw error
          if (paperSignal.aborted) return coverage
          const limitation = '研究问题完整性评估失败；已有证据仅按部分覆盖处理，继续在预算内补充。'
          if (!selectionLimitations.includes(limitation)) selectionLimitations.push(limitation)
          return coverage
        }
      }
      const recordSettlement = (batchIndex: number, coverage: ResearchQuestionCoverageResult | undefined,
        nextPending: number | null) => {
        const event: AcademicBatchSettlementEvent = { retrievalRunId, batchIndex,
          admittedEvidence: admittedEvidence.length, ...(coverage && { coverage }), completedAt: adapters.now() }
        adapters.onSettlement?.({ kind: 'batch-settlement', event })
        updateQueryWorkflow({ coverage: coverage ?? null, settlements: [...(queryWorkflow?.settlements ?? []), event] })
        persistCheckpoint(nextPending)
      }
      const settleBatch = async (batchIndex: number, workVersionIds: readonly WorkVersionId[]): Promise<void> => {
        const group = workVersionIds.map((workVersionId) => {
          const candidate = byVersion.get(workVersionId)
          if (candidate === undefined) throw new Error('Scheduled candidate has no selected full-text handoff.')
          return candidate
        })
        const evidenceBefore = admittedEvidence.length
        const papersBefore = papers.length
        await processGroup(group)
        completedBatchCount += 1
        const inspectedWithoutEvidence = papers.slice(papersBefore).some(paper => paper.status === 'excluded'
          || (paper.status === 'extraction_failed' && paper.evidence.rejectedDrafts.length === 0
            && !incompleteExtractionPapers.has(paperWorkVersionId(paper))))
        consecutiveBatchesWithoutEvidence = admittedEvidence.length > evidenceBefore ? 0
          : inspectedWithoutEvidence ? consecutiveBatchesWithoutEvidence + 1
            : consecutiveBatchesWithoutEvidence
        const settlementCoverage = coverageRuntime !== undefined
          ? currentCoverage()
          : admittedEvidence.length === evidenceBefore && assessedCoverage !== undefined
            ? assessedCoverage : await assessCoverage()
        if (coverageRuntime === undefined) assessedCoverage = settlementCoverage
        recordSettlement(batchIndex, settlementCoverage, null)
        if (recovery === undefined && adapters.reviewCandidates !== undefined && !paperSignal.aborted && fatal === undefined
          && !(coverageRuntime !== undefined && usableWorkIds.length >= includedWorkTarget)
          && consecutiveBatchesWithoutEvidence < limits.saturationRounds
          && scheduled.length < maxResults
          && scheduled.length < (scheduling.policy.fulltext?.maximumWorks ?? maxResults)
          && usableWorkIds.length < limits.maximumIncludedWorks
          && (!limits.stopWhenEvidenceRequirementsMet || usableWorkIds.length < includedWorkTarget
            || !settlementCoverage.evidenceRequirementsMet || !settlementCoverage.allQuestionsCovered)) {
          const selection = await adapters.reviewCandidates(scheduling, ingested, settlementCoverage, scheduled, paperSignal)
          applyReviewedSelection(selection)
        }
      }
      if (!fixed && recovery?.pendingBatchIndex !== null && recovery?.pendingBatchIndex !== undefined) {
        const pendingDecision = recovery.decisions.find(decision => decision.action === 'schedule_batch'
          && decision.batchIndex === recovery.pendingBatchIndex)
        if (pendingDecision === undefined) throw new Error('Recovery checkpoint has no matching pending batch decision.')
        await settleBatch(recovery.pendingBatchIndex, pendingDecision.workVersionIds)
      }
      if (fixed) {
        const pending = pendingPapers()
        const used = new Set(scheduled)
        const batches = (recovery?.decisions ?? []).filter(d => d.action === 'schedule_batch').map(d => d.workVersionIds)
        let cursor = 0
        let exhausted = recovery?.decisions.some(d => d.action === 'stop') ?? false
        savePaperOutcome = () => { persistCheckpoint(checkpointPendingBatch) }
        plannedFulltextAttempts = Math.max(fulltextTarget, scheduled.length)
        const recordReadingBatch = (ids: WorkVersionId[]) => {
          if (ids.length) batches.push(ids)
          const event: AcademicBatchDecisionEvent = { retrievalRunId, batchIndex: ids.length ? batches.length : null,
            action: ids.length ? 'schedule_batch' : 'stop', reason: FIXED_READING_LIST, workVersionIds: ids, searchQuestions: [] }
          scheduled.push(...ids)
          for (const id of ids) used.add(id)
          plannedFulltextAttempts = scheduled.length
          if (scheduled.length && observedFulltextSettlements) {
            progress.updateStage('fulltext', observedFulltextSettlements, plannedFulltextAttempts)
          }
          adapters.onSettlement?.({ kind: 'batch-decision', event })
          updateQueryWorkflow({ decisions: [...(queryWorkflow?.decisions ?? []), event] })
          persistCheckpoint(batches.length > completedBatchCount ? completedBatchCount + 1 : null)
        }
        const readingAborted = () => paperSignal.aborted
        try {
          while (!readingAborted()) {
            while (batches[completedBatchCount]?.every(id => settledPaperIds.has(id))) {
              completedBatchCount++
              recordSettlement(completedBatchCount, undefined, completedBatchCount < batches.length ? completedBatchCount + 1 : null)
            }
            while (cursor < scheduled.length && pending.active < activePaperLimit) {
              const id = scheduled[cursor++]
              if (id === undefined) throw new Error('Scheduled paper has no work version ID.')
              if (settledPaperIds.has(id)) continue
              const candidate = byVersion.get(id)
              if (!candidate) throw new Error('Scheduled candidate has no selected full-text handoff.')
              attempted++
              pending.start(candidate.paper, release => processPaper(candidate, release))
            }
            // Queued and in-flight papers both own a place until all their full-text entrances fail.
            const failedDownloads = failures.filter(f => f.stage === 'fulltext').length
            const vacancies = Math.min(fulltextTarget - (scheduled.length - failedDownloads), candidateLimit - scheduled.length)
            const free = activePaperLimit - pending.active
            if (free > 0 && vacancies > 0 && !exhausted) {
              const count = scheduled.length ? Math.min(vacancies, free) : vacancies
              let ready = validated.filter(({ paper }) => !used.has(paper.workVersionId))
              if (!ready.length && selection.readingReserve?.length && adapters.reviewReadingReserve) {
                const reviewed = await adapters.reviewReadingReserve(scheduling, ingested, scheduled, Math.min(count, free),
                  paperSignal, undefined, selection.readingReserve, [...acquiredForReading])
                if (readingAborted()) break
                scheduling = reviewed.candidateScheduling
                appendCandidates(reviewed.papers.filter(paper => !byVersion.has(paper.workVersionId)))
                updateQueryWorkflow({ assessments: scheduling.assessments, ranking: scheduling.ranking })
                if (scheduled.length) persistCheckpoint(checkpointPendingBatch)
                ready = validated.filter(({ paper }) => !used.has(paper.workVersionId))
              }
              const ids = ready.slice(0, count).map(({ paper }) => paper.workVersionId)
              exhausted = !ids.length
              if (ids.length || !scheduled.length) recordReadingBatch(ids)
              if (ids.length) continue
            }
            if (!pending.size) break
            await pending.advance(collect, 'ready')
          }
        } finally {
          if (pending.size) {
            paperAbort.abort()
            await pending.drain()
          }
        }
        // Preserve E's reading order in the writing input even when a later paper finishes first.
        const position = new Map(scheduled.map((id, i) => [id, i]))
        const orderOf = (id: WorkVersionId) => position.get(id) ?? scheduled.length
        papers.sort((a, b) => orderOf(paperWorkVersionId(a)) - orderOf(paperWorkVersionId(b)))
        admittedEvidence.sort((a, b) => orderOf(a.workVersionId) - orderOf(b.workVersionId))
        updateQueryWorkflow({ status: paperSignal.aborted ? 'cancelled' : 'settled' })
      }
      while (!fixed && !isPaperCancelled()) {
        if (coverageRuntime === undefined && assessedCoverage === undefined && papers.length > 0) {
          assessedCoverage = await assessCoverage()
        }
        if (paperSignal.aborted) break
        let coverage = coverageRuntime === undefined && assessedCoverage !== undefined
          ? assessedCoverage : currentCoverage()
        const coverageBoundary = coverageRuntime !== undefined && limits.stopWhenEvidenceRequirementsMet
          && usableWorkIds.length >= includedWorkTarget && evidenceAdmission().status === 'ready'
        let targetedCandidate: typeof validated[number] | undefined
        if (coverageBoundary) {
          coverage = await inspectCoverage()
          if (coverageRuntime?.state.policy.targeting !== undefined && coverageRuntime.state.repairRounds > 0) {
            targetedCandidate = await resolveGapCandidate(scheduling, scheduled)
            if (targetedCandidate === undefined) coverage = await finishCoverage()
            else byVersion.set(targetedCandidate.paper.workVersionId, targetedCandidate)
          }
        }
        updateQueryWorkflow({
          plan: scheduling.plan,
          works: ingested.works,
          versions: ingested.versions,
          assessments: scheduling.assessments,
          ranking: scheduling.ranking,
          coverage,
        })
        let decision = planCandidateBatch({ brief: { ...brief,
          stopConditions: { ...limits, maximumCandidateWorks: maxResults } }, plan: scheduling.plan,
        ranking: scheduling.ranking, assessments: scheduling.assessments, coverage, policy: scheduling.policy,
        scheduledWorkVersionIds: scheduled, completedBatchCount, consecutiveBatchesWithoutEvidence,
        includedWorks: usableWorkIds.length, completedSearchRounds,
        cancelled: false, elapsedTimeLimitReached: false, reviewRequired: false })
        if (targetedCandidate !== undefined) {
          decision = { action: 'schedule_batch', batch: { batchIndex: completedBatchCount + 1, reason: 'evidence_gap',
            questions: missingRequirements().map(r => r.question), workVersionIds: [targetedCandidate.paper.workVersionId] },
          searchQuestions: [], stop: { shouldStop: false, reason: null, details: [] } }
        } else if (coverageBoundary && coverageRuntime !== undefined && !coverage.allQuestionsCovered) {
          if (coverageRuntime.state.policy.targeting !== undefined || coverageRuntime.state.failure === 'review_failed'
            || coverageRuntime.state.reviewCalls >= coverageRuntime.state.policy.maximumReviews
            || coverageRuntime.state.repairCandidateIds.length >= coverageRuntime.state.policy.maximumNewCandidateWorks) {
            decision = coverageStop()
          } else if (decision.action === 'schedule_batch') {
            const admitted = await coverageRuntime.reserveCandidates(decision.batch.workVersionIds)
            decision = admitted.length === 0 ? coverageStop() : { ...decision,
              batch: { ...decision.batch, workVersionIds: admitted as [WorkVersionId, ...WorkVersionId[]] } }
          } else if (decision.action === 'search_evidence_gap' && !await coverageRuntime.reserveSearch()) decision = coverageStop()
        }
        if (decision.action !== 'schedule_batch' && decision.stop.reason !== 'target_and_coverage_met'
          && !(coverageBoundary && coverageRuntime !== undefined)
          && scheduling.policy.fulltext !== undefined && scheduled.length < scheduling.policy.fulltext.maximumWorks
          && scheduled.length < maxResults && usableWorkIds.length < limits.maximumIncludedWorks
          && consecutiveBatchesWithoutEvidence < limits.saturationRounds
          && recovery === undefined && adapters.reviewCandidates !== undefined) {
          const reviewed = await adapters.reviewCandidates(scheduling, ingested, coverage, scheduled, paperSignal)
          if (applyReviewedSelection(reviewed)) continue
        }
        const decisionEvent: AcademicBatchDecisionEvent = {
          retrievalRunId,
          batchIndex: decision.action === 'schedule_batch' ? decision.batch.batchIndex : null,
          action: decision.action,
          workVersionIds: decision.action === 'schedule_batch' ? decision.batch.workVersionIds : [],
          searchQuestions: decision.searchQuestions,
          reason: decision.action === 'schedule_batch' ? decision.batch.reason : decision.stop.reason,
        }
        adapters.onSettlement?.({ kind: 'batch-decision', event: decisionEvent })
        updateQueryWorkflow({ decisions: [...(queryWorkflow?.decisions ?? []), decisionEvent] })
        if (decision.action === 'stop') {
          stopped = true
          if (decision.stop.reason !== 'target_and_coverage_met') selectionTruncated = true
          selectionLimitations.push(...decision.stop.details)
          updateQueryWorkflow({ status: 'settled', stopDecision: decision.stop,
            limitations: [...(queryWorkflow?.limitations ?? []), ...decision.stop.details] })
          break
        }
        if (decision.action === 'search_evidence_gap') {
          const replenish = recovery === undefined ? adapters.replenishCandidates : undefined
          const nextRoundIndex = completedSearchRounds + 1
          if (replenish === undefined || nextRoundIndex > scheduling.plan.maximumSearchRounds) {
            stopped = true
            selectionTruncated = true
            const limitation = `现有排序候选无法补足 ${decision.searchQuestions.length} 个研究问题；需要执行下一轮证据缺口补检。`
            selectionLimitations.push(limitation)
            updateQueryWorkflow({ status: 'settled', limitations: [...(queryWorkflow?.limitations ?? []), limitation] })
            break
          }
          let replenished: ReplenishedCandidates
          const roundStartedAt = adapters.now()
          try {
            replenished = await replenish(scheduling, ingested, coverage, nextRoundIndex, paperSignal)
          } catch (error: unknown) {
            if (signal?.aborted) return cancel()
            if (error instanceof WorkflowLogError) throw error
            stopped = true
            selectionTruncated = true
            const reason = error instanceof RangeError ? error.message
              : error instanceof EvidenceError ? error.code : 'unexpected_error'
            const limitation = `证据缺口补检第 ${nextRoundIndex} 轮失败（${reason}），停止选文。`
            selectionLimitations.push(limitation)
            updateQueryWorkflow({ status: 'settled', rounds: [...(queryWorkflow?.rounds ?? []), {
              roundIndex: nextRoundIndex, purpose: 'evidence_gap', searchQueryIds: [], status: 'failed',
              startedAt: roundStartedAt, completedAt: adapters.now(),
            }], stopDecision: { shouldStop: true, reason: 'review_required', details: [limitation] },
            limitations: [...(queryWorkflow?.limitations ?? []), limitation] })
            break
          }
          scheduling = replenished.scheduling
          ingested = replenished.ingested
          completedSearchRounds = nextRoundIndex
          updateQueryWorkflow({
            plan: scheduling.plan,
            works: ingested.works,
            versions: ingested.versions,
            assessments: scheduling.assessments,
            ranking: scheduling.ranking,
            rounds: [...(queryWorkflow?.rounds ?? []), roundFromPlan(scheduling.plan, nextRoundIndex,
              roundStartedAt, adapters.now(), 'success')],
          })
          for (const version of replenished.ingested.versions) {
            if (!versions.has(version.workVersionId)) versions.set(version.workVersionId, version)
          }
          for (const work of replenished.ingested.works) {
            if (!workTitles.has(work.academicWorkId)) workTitles.set(work.academicWorkId, work.title)
          }
          appendCandidates(replenished.papers)
          continue
        }
        scheduled.push(...decision.batch.workVersionIds)
        persistCheckpoint(decision.batch.batchIndex)
        await settleBatch(decision.batch.batchIndex, decision.batch.workVersionIds)
        if (fatal !== undefined) break
      }
    }
    if (coverageRuntime !== undefined && coverageRuntime.state.reviewCalls === 0 && admittedEvidence.length > 0 && !paperSignal.aborted) {
      await inspectCoverage()
    }
    if (coverageRuntime?.state.policy.targeting !== undefined && admittedEvidence.length > 0 && !paperSignal.aborted) {
      await finishCoverage()
    }
  } catch (error: unknown) {
    if (error instanceof WorkflowLogError) throw error
    if (signal?.aborted) return cancel()
    throw error
  } finally {
    paperAbort.abort()
  }
  if (fatal) {
    progress.settleStage('fulltext', progressSettlement(attempted > 0, availableFulltextWorks,
      failures.filter(failure => failure.stage === 'fulltext').length), observedFulltextSettlements, attempted)
    progress.settleStage('extraction', 'failed', observedExtractionSettlements, attempted, {}, 'unknown')
    throw fatal
  }
  if (signal?.aborted) return cancel()
  if (fixed && availableFulltextWorks < fulltextTarget) {
    selectionLimitations.push(`本轮可尝试的候选已用完，已尝试 ${attempted} 篇，取得可用全文 ${availableFulltextWorks} / ${fulltextTarget} 篇。`)
  }
  const admission = evidenceAdmission()
  const fulltextFailures = failures.filter(failure => failure.stage === 'fulltext').length
  const extractionFailures = failures.filter(failure => failure.stage === 'extraction').length
    + papers.filter(paper => paper.status === 'paused' || paper.status === 'partially_extracted').length
  const extractionSuccesses = papers.filter(paper => paper.status === 'extracted'
    || paper.status === 'partially_extracted' || paper.status === 'excluded').length
  progress.settleStage('fulltext', progressSettlement(attempted > 0, availableFulltextWorks,
    fixed ? Math.max(0, fulltextTarget - availableFulltextWorks) : fulltextFailures),
  observedFulltextSettlements, attempted, {
    totalPapers: fixed ? fulltextTarget : attempted, availableFulltextPapers: availableFulltextWorks,
  })
  progress.settleStage('extraction', progressSettlement(availableFulltextWorks > 0, extractionSuccesses, extractionFailures),
    observedExtractionSettlements, fixed ? availableFulltextWorks : attempted, {
      completedPapers: observedCompletedPapers, totalPapers: fixed ? fulltextTarget : attempted,
      includedPapers: usableWorkIds.length, validatedEvidenceRecords: admittedEvidence.length,
      rejectedEvidenceDrafts: observedRejectedDrafts })
  if (attempted === validated.length && admission.status !== 'ready') {
    selectionLimitations.push(`本次可处理候选已用完（${attempted} 篇），证据仍不足；未自动扩展检索。`)
  }
  const assessedAt = adapters.now()
  const completed = settle(false)
  if (admission.status === 'blocked') {
    progress.settleStage('analysis', 'not_run')
    progress.settleStage('report', 'not_run')
    progress.complete('analysis')
    return { ...completed, synthesis: { status: 'blocked', reasons: admission.reasons } }
  }
  latestStage = 'analysis'
  const analysisUnits = fixed ? 1 : brief.questions.length
  const analysisCounts = fixed ? {} : { completedQuestions: analysisUnits }
  progress.startStage('analysis', analysisUnits, fixed ? 'report' : 'questions')
  for (const [questionOffset, question] of (fixed ? [] : brief.questions).entries()) {
    progress.setActivity(`question:${questionOffset}`, { kind: 'question', stage: 'analysis',
      questionIndex: questionOffset + 1, questionCount: brief.questions.length, question, startedAt: adapters.now() })
  }
  let draft
  try {
    draft = await adapters.synthesize({ ...admission.input, coverageSummary: completed.retrievalRun.coverageSummary,
      ...coverageRuntime === undefined ? {} : {
        aspectCoverage: currentCoverage() } }, signal)
  } catch (error: unknown) {
    if (error instanceof WorkflowLogError) {
      progress.settleStage('analysis', 'failed', 0, analysisUnits, {}, progressFailure(error))
      throw error
    }
    if (signal?.aborted) return cancel()
    progress.settleStage('analysis', 'failed', 0, analysisUnits, {}, progressFailure(error))
    progress.settleStage('report', 'not_run')
    progress.complete('analysis')
    return { ...settle(false), synthesis: { status: 'failed', reasons: [synthesisFailureReason(error)] } }
  }
  if (signal?.aborted) return cancel()
  const synthesisReasons = [...(admission.status === 'ready_with_warning'
    ? ['证据未达到 Plan 数量要求；按 continue_with_warning 生成有限草稿，不代表正式交付通过。', ...admission.limitations] : []),
  ...draft.rejectedStatements.map(item => `模型候选段落 ${item.statementIndex + 1} 未纳入报告：${item.code} — ${item.reason}`)]
  if (draft.statements.length === 0) {
    progress.settleStage('analysis', 'failed', analysisUnits, analysisUnits,
      analysisCounts, 'invalid_output')
    progress.settleStage('report', 'not_run')
    progress.complete('analysis')
    return { ...settle(false),
      synthesis: { status: 'failed', reasons: ['没有通过校验的洞察段落；已保留论文与证据。', ...synthesisReasons] } }
  }
  let analysis
  try {
    analysis = synthesisAnalysis(admission.input, draft, assessedAt)
  } catch (error: unknown) {
    progress.settleStage('analysis', 'failed', analysisUnits, analysisUnits,
      analysisCounts, progressFailure(error))
    throw error
  }
  const analysisPartial = admission.status === 'ready_with_warning' || draft.rejectedStatements.length > 0
  progress.settleStage('analysis', analysisPartial ? 'partial_success' : 'success', analysisUnits,
    analysisUnits, analysisCounts)
  const limitations = [...admission.limitations, ...analysis.limitations,
    ...coverageRuntime === undefined ? [] : currentCoverage()
      .questions.flatMap(question => question.gaps.map(gap => `${question.question}：${gap}`)),
    'Explicit queries only; no automatic query planning, retries or abstract fallback.',
    ...(search?.limitations ?? []),
    ...(search?.failures ?? []).map(failure => `Provider ${failure.provider} failed during ${failure.operation}.`),
    ...selectionLimitations,
    ...papers.filter(result => result.status === 'paused').map(result => `Paused version ${result.pause.workVersionId}: ${result.pause.reason}.`),
    ...papers.filter(result => result.status === 'excluded').map(result => `Excluded version ${result.exclusion.workVersionId}: ${result.exclusion.reason}`),
    ...failures.map(failure => `Version ${failure.workVersionId} failed during ${failure.stage}.`),
    ...evidenceRejectionLimitations(papers)]
  if (search?.truncated === true) limitations.push('Search coverage or the candidate bound truncated results; coverage is incomplete.')
  latestStage = 'report'
  progress.startStage('report', 1, 'report')
  const reportStartedAt = adapters.now()
  let report
  try {
    report = generateReport({ brief: admission.input.brief, claims: analysis.claims, links: analysis.links,
      admittedEvidence, retrievalDisclosure: researchRetrievalDisclosure(completed.retrievalRun, brief, hybridSearch, maxResults,
        explicitDatePolicy ? publicationDateContext : undefined),
      evidence: admission.input.analysisInput.evidenceRecords, versions: admission.input.analysisInput.workVersions,
      questionLinks: admission.input.analysisInput.questionLinks,
      sourceLocators: admission.input.analysisInput.sourceLocators,
      works: admission.input.analysisInput.academicWorks, synthesis: draft, coverage: completed.retrievalRun.coverageSummary, reviews: [], assessedAt, limitations, mode: 'auto', synthetic: input.synthetic }, (operation) => {
      progress.setActivity('report', { kind: 'report', stage: 'report', operation, attempt: null,
        maximumAttempts: null, lastFailure: null, startedAt: reportStartedAt })
    })
  } catch (error: unknown) {
    progress.settleStage('report', 'failed', 0, 1, {}, progressFailure(error))
    throw error
  }
  progress.settleStage('report', 'success', 1, 1)
  progress.complete('report')
  return { ...settle(false), analysis, report, synthesis: {
    status: admission.status === 'ready_with_warning' || draft.rejectedStatements.length > 0 ? 'partial_success' : 'completed', reasons: synthesisReasons } }
}

function completedRounds(
  plan: CandidateScheduling['plan'],
  startedAt: string,
  completedAt: string,
  status: HybridSearchRound['status'],
): readonly HybridSearchRound[] {
  return [...new Set(plan.queries.map(query => query.roundIndex))]
    .map(roundIndex => roundFromPlan(plan, roundIndex, startedAt, completedAt, status))
}

function roundFromPlan(
  plan: CandidateScheduling['plan'],
  roundIndex: number,
  startedAt: string,
  completedAt: string,
  status: HybridSearchRound['status'],
): HybridSearchRound {
  const queries = plan.queries.filter(query => query.roundIndex === roundIndex)
  return {
    roundIndex,
    purpose: queries[0]?.purpose ?? 'evidence_gap',
    searchQueryIds: queries.map(query => query.searchQueryId),
    status,
    startedAt,
    completedAt,
  }
}

/** Normalize caller-owned queries once and enforce the hard per-round query bound. */
function normalizeSearches(searches: readonly DraftPipelineSearch[], maximumQueries?: number): readonly DraftPipelineSearch[] {
  const normalized: DraftPipelineSearch[] = []
  const queries = new Set<string>()
  for (const request of searches) {
    if (typeof request.query !== 'string' || request.query.trim().length === 0) {
      throw new Error('Each search query must be a non-empty string.')
    }
    const query = request.query.trim()
    if (queries.has(query)) continue
    queries.add(query)
    normalized.push({ query, channels: [...request.channels],
      ...request.maxResults === undefined ? {} : { maxResults: request.maxResults } })
  }
  if (normalized.length === 0) throw new Error('At least one search query is required.')
  if (maximumQueries !== undefined && normalized.length > maximumQueries) {
    throw new Error(`Search query count exceeds the approved bound of ${maximumQueries}.`)
  }
  return normalized
}

/** Resolve one global candidate-work cap and validate every caller-supplied bound before search. */
function sharedCandidateLimit(searches: readonly AcademicSourceSearchRequest[], approvedMaximum: number): number {
  const bounds = searches.flatMap((request) => {
    if (request.maxResults === undefined) return []
    if (!Number.isSafeInteger(request.maxResults) || request.maxResults < 1) {
      throw new Error('Search limit must be a positive integer.')
    }
    return [request.maxResults]
  })
  return Math.min(approvedMaximum, ...bounds)
}

/** Merge completed query batches fairly, deduplicate exact identities, retain all returned works for eligibility screening. */
function aggregateSearches(
  results: readonly (DraftSearchResult & { readonly query: string })[],
): {
  readonly ingested: IngestOutcome
  readonly search: RetrievalSearchObservation
  readonly hybridSearch: HybridRunObservation | undefined
} {
  const records = roundRobin(results.map(result => result.batch.items))
  const complete = ingestWorks(createIngestIndex(), records)
  const limitations = unique(results.flatMap(result => result.limitations))
  return {
    hybridSearch: collectHybridRun(results, complete),
    ingested: complete,
    search: {
      providers: unique(results.flatMap(result => result.providers)),
      discoveredRecords: results.reduce((sum, result) => sum + result.discoveredRecords, 0),
      deduplicatedWorks: complete.works.length,
      failures: results.flatMap(result => result.batch.failures),
      limitations,
      truncated: results.some(result => result.truncated),
    },
  }
}

/** Interleave query batches so an earlier query cannot consume the global candidate bound alone. */
/* jscpd:ignore-start -- workflow query ordering and source provider ordering belong to separate packages. */
function roundRobin<T>(groups: readonly (readonly T[])[]): T[] {
  const merged: T[] = []
  const length = Math.max(0, ...groups.map(group => group.length))
  for (let index = 0; index < length; index++) {
    for (const group of groups) {
      const item = group[index]
      if (item !== undefined) merged.push(item)
    }
  }
  return merged
}
/* jscpd:ignore-end */

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)]
}

function paperWorkVersionId(paper: PaperEvidenceResult): WorkVersionId {
  if (paper.status === 'excluded') return paper.exclusion.workVersionId
  if (paper.status === 'paused') return paper.pause.workVersionId
  return paper.version.workVersionId
}

/** Validate selected papers against the approved brief and one-version-per-work invariant, mutating the seen set. */
function reconcileSelectedPapers(
  papers: readonly SelectedPaper[],
  versions: ReadonlyMap<WorkVersionId, WorkVersion>,
  selectedWorks: Set<string>,
  brief: ResearchBrief,
): { readonly paper: SelectedPaper; readonly version: WorkVersion }[] {
  return papers.map((paper) => {
    const version = versions.get(paper.workVersionId)
    if (!version) throw new Error('Selection references a version outside this search pass.')
    if (selectedWorks.has(version.academicWorkId)) throw new Error('Select only one version per work.')
    if (version.status === 'retracted' || version.versionType === 'retracted'
      || !brief.includedWorkTypes.includes(version.versionType)
      || (!brief.evidenceRequirements.allowPreprints && version.versionType === 'preprint')) {
      throw new Error('Selected version is excluded by the research brief or retraction state.')
    }
    selectedWorks.add(version.academicWorkId)
    return { paper, version }
  })
}

/** Question links establish partial support; only a separate completeness assessment can establish coverage. */
function rankedCoverage(
  brief: ResearchBrief,
  papers: readonly PaperEvidenceResult[],
  evidenceRequirementsMet: boolean,
  assessedAt: string,
): ResearchQuestionCoverageResult {
  const evidencePapers = papers.flatMap((paper) => {
    if (paper.status !== 'extracted' && paper.status !== 'partially_extracted') return []
    if (paper.evidence.evidenceRecords.length === 0) return []
    return [paper]
  })
  const questions = brief.questions.map((question) => {
    const supporting = evidencePapers.flatMap((paper) => {
      const acceptedEvidenceIds = new Set(paper.evidence.evidenceRecords.map(record => record.evidenceId))
      const evidenceIds = unique(paper.evidence.questionLinks
        .filter(link => link.question === question && acceptedEvidenceIds.has(link.evidenceId))
        .map(link => link.evidenceId))
      return evidenceIds.length === 0 ? [] : [{ paper, evidenceIds }]
    })
    const supportingWorkIds = unique(supporting.map(item => item.paper.version.academicWorkId))
    const evidenceIds = unique(supporting.flatMap(item => item.evidenceIds))
    const status = supportingWorkIds.length === 0 ? 'uncovered' as const : 'partial' as const
    return { question, status, supportingWorkIds, evidenceIds,
      gaps: [status === 'uncovered'
        ? 'No validated evidence directly supports this question.'
        : 'Related source-verified evidence is available; completeness of the requested answer has not been established.'] }
  })
  return { schemaVersion: 1, researchBriefId: brief.researchBriefId,
    researchBriefVersion: brief.version, assessedAt, questions, evidenceRequirementsMet,
    allQuestionsCovered: false }
}

function progressSettlement(
  ran: boolean,
  successes: number,
  failures: number,
): Exclude<AcademicWorkflowProgressStatus, 'pending' | 'running'> {
  if (!ran) return 'not_run'
  if (failures > 0) return successes > 0 ? 'partial_success' : 'failed'
  return 'success'
}

function synthesisFailureReason(error: unknown): string {
  if (error instanceof SynthesisError) return `${error.code}: ${error.message}`
  if (error instanceof AuthoredHtmlValidationError) return '写作请求已执行，返回结果未通过 HTML 校验。' + error.message
  if (error instanceof EvidenceError || error instanceof LlmError) {
    return `写作模型未能完成请求（${error.code}），已保留论文材料。请查看会话中的写作调用记录。`
  }
  return '写作流程未能交付报告，已保留论文材料。请查看会话中的运行记录。'
}

function progressFailure(error: unknown): AcademicWorkflowProgressFailureCode {
  if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled'
  if (error instanceof DOMException && error.name === 'TimeoutError') return 'timeout'
  if (error instanceof EvidenceError) {
    if (error.code.includes('TIMEOUT')) return 'timeout'
    if (error.code.includes('INCOMPLETE')) return 'incomplete_output'
    if (error.code.includes('INPUT_TOO_LARGE') || error.code.includes('BUDGET')) return 'invalid_request'
    if (error.code.includes('EXCERPT') || error.code.includes('DRAFT')) return 'parse_failed'
    if (error.code.includes('UNEXPECTED') || error.code.includes('INVALID')) return 'invalid_output'
  }
  if (error instanceof AuthoredHtmlValidationError || error instanceof SynthesisError && error.code.includes('INVALID')) return 'invalid_output'
  return 'unknown'
}
