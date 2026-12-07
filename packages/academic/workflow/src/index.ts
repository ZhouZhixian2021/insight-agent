/** Academic workflow public entry; implementations do not import this barrel. */
export { extractPaperEvidence } from './paper.ts'
export { coverageFingerprint, parseCoverageReview, reviewedCoverage } from './coverage.ts'
export { createModelCoverageReviewer, createModelCoverageRepair, createModelCoverageCandidateReader, coverageRepairInstruction } from './coverage-model.ts'
export { selectCoverageWindows, coverageWindowSegments, coverageCandidateScore } from './coverage-targeting.ts'
export { CoverageRepairRuntime } from './coverage-runtime.ts'
export type { CoverageTargetingPolicy, CoverageModelBudget, CoverageTargetingState } from './coverage-types.ts'
export type { CoverageRepairPolicy, CoverageRepairState, CoverageReviewInput, CoverageReview,
  CoverageEvidenceRepairInput } from './coverage-types.ts'
export { parseEvidenceDrafts, parsePaperModelResponse, parseScopeDecision, parseFocusedEvidence } from './parse-evidence.ts'
export { createModelEvidenceGenerator } from './model.ts'
export { reviewPaperScopeInFragments, screeningConditions } from './scope-fragments.ts'
export type { ScopeScreeningOutcome } from './scope-fragments.ts'
export { createLoggedModelRunner } from './model-call.ts'
export type { LoggedModelRequest } from './model-call.ts'
export { createModelSynthesisGenerator } from './synthesis-model.ts'
export type { SynthesisModelRequest, SynthesisModelResult } from './synthesis-model.ts'
export { createModelCoverageAssessor, parseQuestionCoverage } from './coverage-model.ts'
export type { QuestionCoverageInput, CoverageModelRequest, CoverageModelResult } from './coverage-model.ts'
export type { SynthesisSettlement } from './pipeline-types.ts'
export { WorkflowLogError } from './model-errors.ts'
export type { PaperEvidenceGenerator, PaperEvidenceProgressObservation, PaperEvidenceProgressObserver,
  PaperModelResponse, PaperScopeDecision, PaperScopeRules,
  EvidenceModelSource, EvidenceModelRequest, EvidenceModelResult, EvidenceModelPolicy, EvidenceExtractionModelPolicy, AcademicModelPolicies,
  AcademicTransientFailureCode, AcademicTransientRetryPolicy,
  ScopeScreeningDispatch, ScopeScreeningPolicy, ScopeScreeningRecord } from './model-types.ts'
export type { PaperEvidenceResult, PaperPause, PaperExclusion } from './types.ts'
export type {
  AcademicWorkflowProgressActivity,
  AcademicWorkflowProgressCounts,
  AcademicWorkflowProgressEvent,
  AcademicWorkflowProgressFailureCode,
  AcademicWorkflowProgressObserver,
  AcademicWorkflowProgressSnapshot,
  AcademicWorkflowProgressStage,
  AcademicWorkflowProgressStages,
  AcademicWorkflowProgressStageView,
  AcademicWorkflowProgressStatus,
  AcademicWorkflowProgressUnit,
} from './progress.ts'
export { runResearchDraft } from './pipeline.ts'
export { runModelResearchDraft } from './model-pipeline.ts'
export { createPdfRenderAdmission } from './paper-figures.ts'
export { runAcademicResearchDraft, runAcademicEvidenceEnhancement } from './entry.ts'
export { ACADEMIC_DIRECT_SEARCH_PROVIDERS, executeHybridSearch } from './hybrid-search.ts'
export type { HybridRunObservation } from './hybrid-run.ts'
export type {
  HybridDirectSearchProvider,
  HybridReferenceVerificationProvider,
  HybridRetrievalPolicy,
  HybridSearchAdapters,
  HybridSearchObservation,
  HybridSearchProgressObservation,
  HybridSearchProgressObserver,
  HybridSearchResult,
  HybridSearchStageStatus,
  HybridWebDiscoveryResult,
} from './hybrid-search.ts'
export { validateSynthesisRequirements as validateResearchBriefRequirements } from '@deepseek-ai/dsh-academic-analysis'
export { selectResearchPapers } from './selection.ts'
export { planCandidateBatch } from './candidate-batches.ts'
export type {
  CandidateBatchDecision,
  CandidateBatchPlanningInput,
  CandidateBatchPolicy,
  CandidateBatchReason,
  CandidateFulltextBatch,
} from './candidate-batches.ts'
export { fixedReadingBrief, hasFixedReadingList, MAX_READING_LIST_PAPERS, selectReadingList } from './fixed-reading-list.ts'
export { MAX_DRAFT_SEARCH_QUERIES } from './pipeline-types.ts'
export type { PaperCandidateResolver } from './selection.ts'
export type { AcademicResearchDraftRequest, AcademicResearchDraftResult, AcademicEvidenceEnhancementRequest } from './entry.ts'
export type {
  CandidateReviewProgressObservation, CandidateScheduling,
  DraftPipelineAdapters, DraftPipelineInput, DraftPipelineResult, DraftPipelineSearch, DraftSearchResult,
  PaperProcessingFailure, PaperSelectionResult, ReplenishedCandidates, SelectedPaper,
} from './pipeline-types.ts'
export type {
  AcademicRunSettlementEvent, AcademicSearchPlanEvent, AcademicSearchPlanQueryEvent,
  AcademicSettlementFact, AcademicSettlementObserver,
  AcademicEvidenceEnhancementSelectionEvent, AcademicEvidenceEnhancementSettlementEvent,
} from './settlement-events.ts'
export type { AcademicBatchDecisionEvent, AcademicBatchSettlementEvent,
  AcademicQueryWorkflowObservation, AcademicQueryWorkflowObserver } from './query-workflow.ts'
export type {
  AcademicCompletedBatchRecoveryState,
  AcademicPendingCandidateRecoveryState,
  AcademicResearchRecoveryFailure,
  AcademicResearchRecoveryFailureCode,
  AcademicResearchRecoveryInput,
  AcademicResearchRecoveryState,
  AcademicResearchRecoveryTarget,
} from './recovery.ts'
export { reconstructAcademicResearchRecoveryState } from './recovery.ts'
export { createAcademicCheckpointWriter, restoreAcademicCheckpointDelta, type AcademicRecoveryCheckpointDelta } from './checkpoint-delta.ts'
export type {
  AcademicRecoveryCandidateCheckpoint,
  AcademicRecoveryCheckpointObserver,
  AcademicRecoverySearchCheckpoint,
  AcademicResearchRecoveryCheckpoint,
} from './recovery-checkpoint.ts'

export { academicTraceSpan, observeAcademicTrace } from './trace.ts'
export type { AcademicTraceObserver, AcademicTraceOperationIdentity } from './trace.ts'
