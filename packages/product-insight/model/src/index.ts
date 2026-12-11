/** Public records and pure rules shared by product-insight packages. */
export type {
  AvailableSourceSnapshot, CandidatePage, CandidatePageId, ConferenceEdition, EvidenceGapId, ExecutableProductPlan,
  Product, ProductBatchResult, ProductBatchStatus, ProductClaim, ProductClaimEvidenceLink,
  ProductClaimEvidenceSnapshot, ProductClaimEvidenceSnapshotItem, ProductClaimId, ProductEvidence,
  ProductEvidenceGap, ProductEvidenceId, ProductEvidenceRelation, ProductReadingContext, ProductFailure, ProductFailureId,
  ProductFocusCategoryId, ProductId, ProductMaterialLink, ProductPlan, ProductPlanApproval, ProductPlanFocus, ProductPlanId,
  ProductPlanLimits, ProductQuestion, ProductQuestionId, ProductTopicQueries, ProductTopicQuery,
  ProductReport, ProductReportDelivery,

  ProductReportId, ProductRun, ProductRunId, ProductSourceCriteria, ProductSourceLocator,
  ProductSourcePublisher, ProductSourceType, SourceSnapshot, SourceSnapshotId,
} from './types.ts'
export {
  createCandidatePageId, createEvidenceGapId, createProductClaimId, createProductEvidenceId,
  createProductFailureId, createProductId, createProductPlanId, createProductQuestionId,
  createProductReportId, createProductRunId, createSourceSnapshotId,
} from './ids.ts'
export { insightPlanRoute, isExecutableProductPlan } from './plan.ts'
export { isProductFocusCategoryId, PRODUCT_FOCUS_CATEGORY_IDS } from './focus.ts'
export { createProductBatchResult } from './results.ts'
export { checkProductClaimFreshness } from './claim-freshness.ts'
export type { ProductClaimFreshnessCheck } from './claim-freshness.ts'
