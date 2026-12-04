/** Explicit adapters and results for one bounded research draft pass. */
import type { AcademicCandidateRankingResult, CandidateAssessment, HybridSearchPlan,
  ResearchBrief, ResearchQuestionCoverageResult, RetrievalRun, RetrievalRunId, WorkVersionId,
  ExtractionMethod, PublicationDateContext } from '@deepseek-ai/dsh-academic-model'
import type { AcademicSourceProviderObserver, AcademicSourceSearchBatchResult,
  AcademicSourceSearchRequest } from '@deepseek-ai/dsh-academic-source'
import type { IngestOutcome } from '@deepseek-ai/dsh-academic-ingestion'
import type { AcademicWebFetcher } from '@deepseek-ai/dsh-academic-evidence'
import type { PaperEvidenceGenerator, PaperVerifiedEvidenceGenerator } from './model-types.ts'
import type { ResearchReport } from '@deepseek-ai/dsh-academic-report'
import type { AnalysisResult } from '@deepseek-ai/dsh-academic-analysis'
import type { PaperEvidenceResult } from './types.ts'
import type { HybridSearchObservation, HybridSearchProgressObserver } from './hybrid-search.ts'
import type { HybridRunObservation } from './hybrid-run.ts'
import type { AcademicWorkflowProgressObserver } from './progress.ts'
import type { CandidateBatchPolicy } from './candidate-batches.ts'
import type { AcademicSettlementObserver } from './settlement-events.ts'
import type { AcademicQueryWorkflowObservation, AcademicQueryWorkflowObserver } from './query-workflow.ts'
import type { AcademicRecoveryCheckpointObserver, AcademicResearchRecoveryCheckpoint } from './recovery-checkpoint.ts'
import type { CoverageEvidenceRepairInput, CoverageRepairPolicy, CoverageRepairState,
  CoverageReview, CoverageReviewInput, CoverageModelBudget } from './coverage-types.ts'

/** Source batch with optional observations from the approved hybrid executor. */
export interface DraftSearchResult extends AcademicSourceSearchBatchResult {
  readonly hybridObservation?: HybridSearchObservation
}

/** One approved search request with the channels known before execution begins. */
export interface DraftPipelineSearch extends AcademicSourceSearchRequest {
  readonly channels: readonly ('academic' | 'web_discovery')[]
}

/** One explicitly selected, reconciled version and its ordered full-text candidates. */
export interface SelectedPaper {
  readonly workVersionId: WorkVersionId
  readonly urls: readonly string[]
  readonly sourceProvider: string
  readonly extractionMethod: ExtractionMethod
  readonly hasHistoricalEvidence: boolean
}

/** Ordered full-text candidates, bounded before processing; inclusion is decided from usable evidence. */
export interface PaperSelectionResult {
  readonly papers: readonly SelectedPaper[]
  /** Resolvable candidates retained for later abstract review in the same search, including after restart. */
  readonly readingReserve?: readonly SelectedPaper[]
  /** True when the selector omitted another eligible, resolvable candidate. */
  readonly truncated: boolean
  /** Optional Q5 inputs; when present, the pipeline schedules these papers in ranked batches. */
  readonly candidateScheduling?: CandidateScheduling
}

/** Bounded model-review progress within candidate selection. Counts refer to eligible works, not the whole deduplicated set. */
export interface CandidateReviewProgressObservation {
  readonly phase: 'planned' | 'started' | 'settled'
  readonly completed: number
  readonly total: number
  readonly succeeded: number
  readonly failed: number
  readonly skipped: number
  readonly title: string | null
}

/** Q5 ranked-scheduling inputs carried through one bounded pass. */
export interface CandidateScheduling {
  readonly plan: HybridSearchPlan
  readonly assessments: readonly CandidateAssessment[]
  readonly ranking: AcademicCandidateRankingResult
  readonly policy: CandidateBatchPolicy
}

/** Result of one evidence-gap replenishment round: an extended plan, merged re-ranking, and newly selected papers. */
export interface ReplenishedCandidates {
  /** Extended plan with the gap round appended, plus the re-ranked merged candidate queues. */
  readonly scheduling: CandidateScheduling
  /** Merged ingestion containing works and versions from every completed round. */
  readonly ingested: IngestOutcome
  /** Newly selected papers from this gap round, ready for full-text processing. */
  readonly papers: readonly SelectedPaper[]
}

/** Hard safety bound for explicit queries in one draft pass. */
export const MAX_DRAFT_SEARCH_QUERIES = 3

/** Callers own query planning, source execution, scope selection, model transport and durable request logging. */
export interface DraftPipelineAdapters {
  /** Assess every requested part from accepted excerpts; omitted adapters retain partial coverage. */
  readonly assessQuestionCoverage?: (input: import('./coverage-model.ts').QuestionCoverageInput,
    signal?: AbortSignal) => Promise<ResearchQuestionCoverageResult>
  /** Optional diagnostic observer, isolated from research outcomes. */
  readonly onTrace?: import('./trace.ts').AcademicTraceObserver

  /** Return an evidence-validated draft for the admitted research questions. */
  readonly synthesize: (input: import('@deepseek-ai/dsh-academic-analysis').AcademicSynthesisInput,
    signal?: AbortSignal) => Promise<import('@deepseek-ai/dsh-academic-analysis').AcademicSynthesisDraft>
  /** Return source-observed providers, counts, limits, successes, and failures for one explicit query. */
  readonly search: (
    request: AcademicSourceSearchRequest,
    signal?: AbortSignal,
    onProvider?: AcademicSourceProviderObserver,
    onHybrid?: HybridSearchProgressObserver,
  ) => Promise<DraftSearchResult>
  /**
   * Screen deduplicated works and return eligible papers in reading order.
   */
  readonly selectPapers: (ingested: IngestOutcome, brief: ResearchBrief,
    signal?: AbortSignal, onCandidateReview?: (observation: CandidateReviewProgressObservation) => void, fixedReadingList?: boolean,
  ) => PaperSelectionResult | Promise<PaperSelectionResult>
  /** Screen previously discovered abstracts when ranked, approved papers cannot fill the readable-full-text target. */
  readonly reviewReadingReserve?: (
    scheduling: CandidateScheduling, ingested: IngestOutcome, excludedVersions: readonly WorkVersionId[],
    remainingPlaces: number, signal?: AbortSignal,
    onCandidateReview?: (observation: CandidateReviewProgressObservation) => void,
    reservePapers?: readonly SelectedPaper[], obtainedVersions?: readonly WorkVersionId[],
  ) => Promise<{ readonly papers: readonly SelectedPaper[]; readonly candidateScheduling: CandidateScheduling }>
  /** Review another bounded batch against current evidence gaps without repeating retrieval. */
  readonly reviewCandidates?: (
    scheduling: CandidateScheduling,
    ingested: IngestOutcome,
    coverage: ResearchQuestionCoverageResult,
    scheduledWorkVersionIds: readonly WorkVersionId[],
    signal?: AbortSignal,
  ) => Promise<PaperSelectionResult>
  /**
   * Execute one evidence-gap replenishment round and re-rank the merged candidate pool.
   * Invoked only when Q5 scheduling requests more evidence and another search round remains.
   * Omitted adapters keep the single-round behavior and stop with an evidence-gap limitation.
   */
  readonly replenishCandidates?: (
    scheduling: CandidateScheduling,
    ingested: IngestOutcome,
    coverage: ResearchQuestionCoverageResult,
    nextRoundIndex: number,
    signal?: AbortSignal,
  ) => Promise<ReplenishedCandidates>
  readonly fetcher: AcademicWebFetcher
  /** Retrieve HTML figures through the transport selected for the original paper. */
  readonly fetchFigure?: (url: string, signal?: AbortSignal) => Promise<{ data: Uint8Array; mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' }>
  /** Share PDF rendering capacity across runs. With no host admission, one draft shares its own two slots. */
  readonly reservePdfRender?: (signal?: AbortSignal) => Promise<() => void>
  /** Optional reusable source acquisition; every task still performs its own scope and evidence review. */
  readonly acquireFulltext?: (input: import('@deepseek-ai/dsh-academic-evidence').AcademicFullTextFetchInput,
    version: import('@deepseek-ai/dsh-academic-model').WorkVersion, fetcher: AcademicWebFetcher,
    signal?: AbortSignal, observer?: import('@deepseek-ai/dsh-academic-evidence').AcademicFullTextObserver,
  ) => Promise<import('@deepseek-ai/dsh-academic-evidence').EvidenceExtractionInput>
  readonly generator: PaperEvidenceGenerator
  readonly reviewCoverage?: (input: CoverageReviewInput, signal?: AbortSignal, budget?: CoverageModelBudget) => Promise<CoverageReview>
  readonly repairCoverageEvidence?: (input: CoverageEvidenceRepairInput, signal?: AbortSignal, budget?: CoverageModelBudget) =>
  Promise<import('@deepseek-ai/dsh-academic-evidence').EvidenceExtractionResult>
  /** Resolve an already-discovered version without rerunning broad retrieval or bypassing scope review. */
  readonly resolveCoverageCandidate?: (version: import('@deepseek-ai/dsh-academic-model').WorkVersion) => SelectedPaper | null
  /** Bounded scope and targeted extraction for the one gap-selected additional paper. */
  readonly extractCoverageCandidate?: (version: import('@deepseek-ai/dsh-academic-model').WorkVersion,
    source: import('@deepseek-ai/dsh-academic-evidence').EvidenceExtractionInput, scope: import('./model-types.ts').PaperScopeRules,
    requirements: readonly import('@deepseek-ai/dsh-academic-model').ResearchCoverageRequirement[],
    budget: CoverageModelBudget, signal?: AbortSignal) => Promise<PaperEvidenceResult>
  /** Durably reserve budgets before dispatch and retain successful judgments before continuing. */
  readonly onCoverageRepairState?: (state: CoverageRepairState, retrievalRunId: RetrievalRunId) => Promise<void>
  /** Formal model route may supply incrementally verified and saved fragment evidence. */
  readonly verifiedGenerator?: PaperVerifiedEvidenceGenerator
  /** Current UTC ISO time for run settlement, acquisition, and report evaluation. */
  readonly now: () => string
  /** Observe complete run-local progress snapshots; subscriber failures do not interrupt research. */
  readonly onProgress?: AcademicWorkflowProgressObserver
  /** Observe Q5 scheduling decisions and batch settlements; subscriber failures do not interrupt research. */
  readonly onSettlement?: AcademicSettlementObserver
  /** Observe complete Q5 facts for browser projection; subscriber failures do not interrupt research. */
  readonly onQueryWorkflow?: AcademicQueryWorkflowObserver
  /** Persist a recovery checkpoint at every scheduled and settled batch boundary. */
  readonly onRecoveryCheckpoint?: AcademicRecoveryCheckpointObserver
  /** Commit the frozen publication policy before any search or paper review. */
  readonly onPublicationDateContext?: (context: PublicationDateContext, retrievalRunId: RetrievalRunId) => void
}

/** Ordered explicit searches followed by one merged paper-processing pass and an evaluated report. */
export interface DraftPipelineInput {
  /** Select one roster after all approved searches. Historical adaptive runs resume their committed strategy. */
  readonly fixedReadingList?: boolean
  /** Caller-allocated run identity for diagnostics; recovery must use the same identity. */
  readonly retrievalRunId?: RetrievalRunId

  /** Concurrent papers in the model workflow (default twelve). The low-level executor defaults to one. */
  readonly paperConcurrency?: number
  readonly brief: ResearchBrief
  /** Frozen once by the application before constructing search adapters. */
  readonly publicationDateContext?: PublicationDateContext
  readonly coverageRepairPolicy?: CoverageRepairPolicy
  readonly searches: readonly DraftPipelineSearch[]
  readonly synthetic: boolean
  /** A-S3 checkpoint; when present, retrieval and screening are not repeated. */
  readonly recovery?: AcademicResearchRecoveryCheckpoint
}

/** A paper-local failure; raw transport/model errors are not copied into report text. */
export interface PaperProcessingFailure {
  readonly workVersionId: WorkVersionId
  readonly stage: 'fulltext' | 'extraction'
}

/** Completed paper results and observed retrieval facts remain available when the caller cancels the pass. */
export interface DraftPipelineResult {
  readonly coverageRepair?: CoverageRepairState
  /** Settled query expressions; older synthetic callers may omit this observation. */
  readonly completedSearchQueries?: readonly string[]
  /** Completed hybrid searches and actual ingestion facts, including on cancellation. Not a wire projection. */
  readonly hybridSearch?: HybridRunObservation
  /** Latest complete Q5 observation; absent for legacy selectors without ranked scheduling. */
  readonly queryWorkflow?: AcademicQueryWorkflowObservation
  readonly synthesis: SynthesisSettlement
  readonly status: 'completed' | 'cancelled'
  readonly retrievalRun: RetrievalRun
  readonly papers: readonly PaperEvidenceResult[]
  readonly failures: readonly PaperProcessingFailure[]
  readonly analysis: AnalysisResult | null
  readonly report: ResearchReport | null
}

/** Analysis settlement is independent of retrieval success and report semantic approval. */
export interface SynthesisSettlement {
  readonly status: 'not_run' | 'blocked' | 'failed' | 'completed' | 'partial_success'
  readonly reasons: readonly string[]
}
