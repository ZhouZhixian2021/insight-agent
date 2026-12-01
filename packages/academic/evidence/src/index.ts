/**
 * Academic evidence: fetches and prepares HTML/PDF full text and constructs source locators, evidence records,
 * and evidence cards with fresh identities and level-locator validation. Network and model
 * routing plus durable request logging stay in the caller's workflow.
 * @module @deepseek-ai/dsh-academic-evidence
 */

export { createSourceLocator } from './locator.ts'
export { createEvidenceRecord } from './record.ts'
export { createEvidenceCard } from './card.ts'
export { extractEvidenceFromContent } from './extract.ts'
export { extractEvidenceInFragments } from './fragments.ts'
export { enhanceEvidenceInFragments, appendVerifiedEvidence } from './enhance.ts'
export { selectScreeningFragments } from './screening-fragments.ts'
export { bodySegmentIndexes, bodyText, hasBodySegment, isBackMatterSection, isBackMatterSegment,
  referenceHeadingOffset, referenceStartPage, segmentSectionTitle } from './section-kinds.ts'
export type {
  ScreeningConditionQuery, ScreeningFragment, ScreeningFragmentPolicy, ScreeningFragmentSelection,
  ScreeningSelectionOptions,
} from './screening-fragments.ts'
export type {
  EvidenceFragmentPolicy, EvidenceFragmentSourceRange, EvidenceFragmentRange, EvidenceFragmentAttempt,
  EvidenceFragmentFailureCategory, EvidenceFragmentFailure, EvidenceFragmentOptions, EvidenceFragmentResult,
} from './fragment-types.ts'
export { prepareFetchedAcademicFullText } from './fetched-fulltext.ts'
export { openPaperFigurePdf } from './paper-figure-pdf.ts'
export { prepareFetchedAcademicPdf } from './fetched-pdf.ts'
export { fetchAcademicFullText } from './fetch-fulltext.ts'
export { EvidenceError } from './types.ts'
export type {
  EvidenceCardInput,
  EvidenceCardItemDraft,
  EvidenceContentLocatorInput,
  EvidenceContentSegment,
  PaperFigure,
  EvidenceDraft,
  EvidenceDraftRejection,
  EvidenceQuestionLink,
  EvidenceExtractionInput,
  EvidenceExtractionResult,
  AcademicWebFetchResult,
  AcademicFullTextFetchInput,
  AcademicFullTextObservation,
  AcademicFullTextObserver,
  AcademicFullTextPhase,
  AcademicFullTextSettlement,
  AcademicWebFetcher,
  FetchedAcademicFullTextInput,
  EvidenceGenerationRequest,
  EvidenceGenerator,
  EvidenceRecordInput,
  SourceLocatorInput,
} from './types.ts'
