/** Bounded product investigation from an approved plan through cited report delivery. */
import { conferenceNavigation } from './conference-navigation.ts'
import type { ProductInsight } from './insight-output.ts'
import { ProductPageReviewError, type ReviewedProductPage } from './page-summary.ts'
import { DEFAULT_MATERIAL_MODEL_CONCURRENCY, reviewCapturedPages } from './page-pipeline.ts'
import { technicalPageReadPolicy } from './technical-page-reader.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { registerSearchRecognition } from './search-recognition.ts'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-api-academic-research-controller'
import { createEvidenceGapId, createProductFailureId, createProductReportId, createProductRunId,
  isExecutableProductPlan, type AvailableSourceSnapshot, type CandidatePage, type Product,
  type ProductClaim, type ProductEvidence, type ProductEvidenceGap, type ProductFailure, type ProductPlan,
  type ProductReportDelivery, type ProductRun, type ProductQuestionId, type SourceSnapshot,
} from '@deepseek-ai/dsh-product-insight-model'
import { discoverCandidatePages, extractProductPageEvidence, fetchProductPages, productMaterialAddress,
  rankProductPageFragments,
  resolveProductPageCharacterLimit, splitProductPageText,
  splitFailedProductFragment,
  PRODUCT_PAGE_FRAGMENT_CHARACTERS, PRODUCT_PAGE_FRAGMENT_OVERLAP_CHARACTERS,
  type ProductDiscoveryAdapters, type ProductDiscoveryInput, type ProductDiscoveryResult, type ProductEvidenceDraft,
  type ProductPageFetchAdapters, type ProductPageFetchResult,
  type OfficialFeedResult, type OfficialLink, type ProductPageFragment, type TopicReviewLink, type TopicSource, type TopicSourceResult,
} from '@deepseek-ai/dsh-product-insight-source'
import type { WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import { latestApprovedProductPlan, productPlanFromApproval, validateInsightPlanSubmission } from './approved-plan.ts'
import { planningSearchSources } from './planning-sources.ts'
import { claimsFromSemanticReview, type ProductSemanticReview } from './claim-review.ts'
import { checkCrossSourceJudgments, comparisonEvidence, keyProductClaims,
  type ProductCrossSourceJudgment, type ProductQuestionVerification } from './claim-verification.ts'
import { evaluateProductReport, productSynthesisInput, renderProductReport, renderProductSynthesis,
  type ProductImageCard, type ProductReportAssessment, type ProductReportInput, type ProductSynthesisInput } from './report.ts'
import { productHtmlDraft, type AuthoredProductReport } from './html-report.ts'
import { registerProductInvestigationTool } from './session-tool.ts'
import { registerInsightReportReader } from './read-insight-report.ts'
import { readProductWritingReference } from './writing-reference.ts'

// Publish the Session event declarations consumed by the product transcript card.
export type {} from './session-tool.ts'
export type {} from './background-run.ts'

export { latestApprovedProductPlan, parseProductPlanMarkdown, productPlanFromApproval, validateInsightPlanSubmission } from './approved-plan.ts'
export type { ApprovedProductPlan, ApprovedProductPlanInput } from './approved-plan.ts'
export { claimsFromSemanticReview } from './claim-review.ts'
export type { ProductSemanticReview } from './claim-review.ts'
export type { ProductCrossSourceJudgment, ProductQuestionVerification } from './claim-verification.ts'
export { evaluateProductReport, prepareProductReport } from './report.ts'
export type { ProductReportAssessment, ProductReportInput } from './report.ts'

const MAXIMUM_PAGE_EXTRACTION_CALLS = 12
const PRODUCT_EXTRACTION_CONCURRENCY = 3

/** Cordis plugin name for validation of proposed product plans. */
export const name = 'product-insight-workflow'
/** The plan guard observes tool dispatch before the review is presented. */
export const inject = ['tools']

/** Operator settings for product research and report writing. */
export interface Config {
  /** Absolute file path or a name in the package references directory. */
  writingReferenceFile?: string
  /** Profile-local cache of public source URLs indexed by workspace and product. Omit to disable. */
  sourceHistoryDirectory?: string
  /** Concurrent webpages, each holding its slot for joint reading and independent text review. */
  materialModelConcurrency?: number
  /** Experimental metadata review for subjects without an official site. */
  topicReviewEnabled?: boolean
  /** Enable at most two paid fallback web searches when free results miss approved topic words. */
  exaFallbackEnabled?: boolean
  /** Additional attempts for transient technical-page acquisition failures. */
  technicalPageRetries?: number
  /** Initial cancellable delay; each retry doubles it. */
  technicalPageRetryDelayMs?: number
  /** Maximum concurrent page acquisitions to one technical-source host. */
  technicalPageHostConcurrency?: number
}
export const Config: z<Config> = z.object({
  writingReferenceFile: z.string().min(1),
  sourceHistoryDirectory: z.string().min(1),
  materialModelConcurrency: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_MATERIAL_MODEL_CONCURRENCY),
  topicReviewEnabled: z.boolean().default(false),
  exaFallbackEnabled: z.boolean().default(false),
  technicalPageRetries: z.number().step(1).min(0).max(2).default(2),
  technicalPageRetryDelayMs: z.number().step(1).min(1).max(10000).default(500),
  technicalPageHostConcurrency: z.number().step(1).min(1).max(8).default(2),
})

/** Reject malformed product execution blocks without changing approval state. */
export function apply(ctx: Context, config: Config = {}): void {
  registerSearchRecognition(ctx)
  registerInsightReportReader(ctx)
  const materialModelConcurrency = config.materialModelConcurrency ?? DEFAULT_MATERIAL_MODEL_CONCURRENCY
  registerProductInvestigationTool(ctx,
    (input, adapters, signal) => runApprovedProductInvestigation({ ...input, materialModelConcurrency,
      topicReviewEnabled: config.topicReviewEnabled === true }, adapters, signal),
    signal => readProductWritingReference(config.writingReferenceFile, ctx.get('officeToPdf'), signal),
    config.exaFallbackEnabled === true, technicalPageReadPolicy(config), config.sourceHistoryDirectory)
  ctx.on('tools/execute', async (exec, next) => {
    if (exec.name === 'exit_plan_mode') {
      if (exec.agent && ctx.get('jobs')?.list(exec.agent.session.id).some(job =>
        job.kind === 'product-insight' && (job.status === 'running' || job.status === 'stopping'))) {
        throw new Error('当前产品调查仍在运行，请等待完成或明确取消后再批准新的计划。')
      }
      const args = exec.arguments as { readonly plan?: unknown } | null
      const markdown = typeof args?.plan === 'string' ? args.plan : ''
      const academic = ctx.get('academicResearchController')
      if (exec.agent && academic?.hasActiveResearch(exec.agent.session.id)) {
        throw new Error('当前论文精读仍在运行，请等待完成或取消后再批准新的计划。')
      }
      if (validateInsightPlanSubmission(markdown) === 'academic') {
        if (!academic) throw new Error('当前环境未加载学术洞察服务，无法执行论文精读计划。')
        return next() // The Academic controller validates the complete Brief before review.
      }
    }
    return next()
  })
}

/** Approved product investigation and optional exact-plan recovery observations. */
export interface ProductInvestigationInput {
  readonly conferenceNavigation?: NonNullable<ProductDiscoveryInput['conferenceNavigation']>
  readonly product: Product
  readonly plan: ProductPlan
  readonly maxResultsPerQuery: number
  /** Rolling number of webpages in joint reading or subsequent text review. */
  readonly materialModelConcurrency?: number
  /** Explicit experiment switch; production discovery retains its established screen by default. */
  readonly topicReviewEnabled?: boolean
  /** Observed preliminary search links from the same planning turn. */
  readonly initialSources?: WebSearchResult['sources']
  readonly extractionMethod: ProductEvidence['extractionMethod']
  /** A durable checkpoint for this exact approved plan; absence starts fresh. */
  readonly checkpoint?: ProductInvestigationCheckpoint
  /** A fresh fetch proving that resumed checkpoint pages retain their content and declared scope. */
  readonly sourceRevalidation?: ProductPageFetchResult
}

/** Complete retained work through one committed page, review batch, or question. */
export interface ProductInvestigationCheckpoint {
  /** Version 4 resumes page-level summaries; earlier versions resume their original evidence workflow. */
  readonly schemaVersion: 1 | 2 | 3 | 4
  readonly pageSummaries?: readonly ReviewedProductPage[]
  readonly planId: ProductPlan['planId']
  readonly planVersion: number
  readonly productId: Product['productId']
  readonly stage: 'pages' | 'evidence' | 'claims' | 'verification'
  /** Settled pages, evidence items, or questions in the named stage. */
  readonly nextIndex: number
  /** Settled fragments in the current page when evidence nextIndex still points to that page. */
  readonly fragmentIndex?: number
  /** Required for overlapping windows in versions 2 and 3. Version 1 uses contiguous windows. */
  readonly fragmentOverlapCharacters?: number
  /** Version 3 in-page cursors retain the dispatch permutation as source start offsets. */
  readonly fragmentOrder?: readonly number[]
  /** The approved pass over saved fragments has settled. */
  readonly gapReadCompleted?: true
  /** Settled comparisons retained while appended corroboration pages are processed. */
  readonly priorVerifications?: readonly ProductQuestionVerification[]
  /** Active execution time across this plan's completed attempts; downtime is excluded. */
  readonly elapsedMilliseconds: number
  readonly discovery: ProductDiscoveryResult
  readonly pages: ProductPageFetchResult
  readonly evidence: readonly ProductEvidence[]
  readonly reviews: readonly ProductSemanticReview[]
  readonly claims: readonly ProductClaim[]
  readonly verifications: readonly ProductQuestionVerification[]
  readonly failures: readonly ProductFailure[]
}

/** Model routing and any model-visible request logging belong to this adapter's owner. */
export interface ProductInvestigationAdapters {
  readonly conferenceNavigationScope?: object
  /** Previously cited public links. Always reacquire them before using them in this run. */
  readonly historicalSources?: ProductDiscoveryAdapters['historicalSources']
  readonly web: ProductPageFetchAdapters['web'] & {
    search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult>
  }
  /** Optional bounded fallback supplied only when separately enabled by the operator. */
  readonly fallbackWeb?: { search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> }
  /** Reads the official site's feed or sitemap; omission keeps discovery limited to search. */
  readonly officialFeed?: (url: string, accept: (link: OfficialLink) => boolean,
    signal?: AbortSignal, conference?: true,
    waypoints?: (links: readonly OfficialLink[], sourceUrl: string) => readonly OfficialLink[]) => Promise<OfficialFeedResult>
  /** Reads the product-wide and per-question feeds during initial discovery. */
  readonly newsFeed?: ProductDiscoveryAdapters['newsFeed']
  /** Reads the structured record for a subject without a site; omission leaves it to search alone. */
  readonly topicFeed?: (query: string, signal?: AbortSignal, source?: TopicSource,
    reviewLowStarGithub?: boolean) => Promise<TopicSourceResult>
  /** Judge topic-source metadata against the approved question before reading its page. */
  readonly reviewTopicLinks?: (question: string, query: string, links: readonly TopicReviewLink[],
    signal?: AbortSignal) => Promise<readonly { readonly url: string; readonly judgment: 'direct' | 'possible' | 'unrelated'; readonly reason: string }[]>
  readonly saveText: (page: CandidatePage, text: string, contentHash: string) => Promise<string>
  /** Bind observations from the page readings to stable report IDs in capture order. */
  readonly savedImageCards?: (images: NonNullable<ProductPageFetchResult['images']>, signal: AbortSignal) => Promise<ProductImageCard[]>
  /** Separate image reading for historical evidence-based checkpoints. */
  readonly extractImages?: (images: NonNullable<ProductPageFetchResult['images']>, signal?: AbortSignal) => Promise<ProductImageCard[]>
  readonly readText: (contentRef: string) => Promise<string>
  /** Read the complete page with its own article figures, then review its text summary. */
  readonly summarizePage?: (page: CandidatePage, snapshot: AvailableSourceSnapshot, text: string,
    signal: AbortSignal, images: NonNullable<ProductPageFetchResult['images']>,
    onFollowUpLinks?: (links: NonNullable<ReviewedProductPage['followUpLinks']>) => void) => Promise<ReviewedProductPage>
  readonly proposeEvidence: (page: CandidatePage, text: string, questions: readonly {
    readonly questionId: ProductQuestionId
    readonly text: string
  }[], signal?: AbortSignal, fragment?: ProductPageFragment,
    maximumDrafts?: number) => Promise<readonly ProductEvidenceDraft[]>
  /** Return 'retry' for a transient model failure or true to allow splitting a failed window. Omission leaves failures unrecovered. */
  readonly recoverEvidenceFailure?: (error: unknown) => boolean | 'retry'
  /** Persist accepted excerpts before any semantic review or report uses their identities. */
  readonly saveEvidence: (evidence: readonly ProductEvidence[]) => Promise<void>
  /** Persist screened pages and settled metadata before extraction consumes them. */
  readonly savePages: (pages: readonly CandidatePage[], snapshots: readonly SourceSnapshot[]) => Promise<void>
  /** Commit a complete recovery point before starting the next model operation. */
  readonly saveCheckpoint: (checkpoint: ProductInvestigationCheckpoint) => Promise<void>
  readonly reviewEvidence: (evidence: readonly ProductEvidence[], questions: ProductPlan['questions'],
    signal?: AbortSignal) => Promise<readonly ProductSemanticReview[]>
  /** Opt in review failures that may be resolved by two smaller evidence batches. */
  readonly recoverReviewFailure?: (error: unknown) => boolean
  readonly saveClaims: (claims: readonly ProductClaim[]) => Promise<void>
  /** Legacy adapter hook; new investigations do not dispatch independent comparisons. */
  readonly recoverComparisonFailure?: (error: unknown) => boolean
  /** Legacy comparison adapter retained for callers; not invoked by the investigation runner. */
  readonly compareClaim: (claim: ProductClaim, questionId: ProductQuestionId,
    candidates: readonly ProductEvidence[], evidence: readonly ProductEvidence[],
    pages: readonly CandidatePage[], batchIndex: number,
    signal?: AbortSignal) => Promise<readonly ProductCrossSourceJudgment[]>
  /** Legacy persistence hook; historical comparison events remain readable. */
  readonly saveVerification: (verification: ProductQuestionVerification) => Promise<void>
  /** Generate material-led report sections; legacy question maps remain accepted by custom adapters. */
  readonly synthesizeReport?: (input: ProductSynthesisInput, signal?: AbortSignal) => Promise<ReadonlyMap<string, string> | ProductInsight>
  readonly writeHtmlReport?: (input: ProductSynthesisInput, signal?: AbortSignal) => Promise<AuthoredProductReport>
  readonly saveReport: (markdown: string, html?: string) => Promise<string>
  readonly now: () => string
}

/** Settled source, evidence, verification, and report outcomes for one run. */
export interface ProductInvestigationResult {
  readonly pageSummaries?: readonly ReviewedProductPage[]
  readonly run: ProductRun
  readonly discovery: ProductDiscoveryResult
  readonly pages: ProductPageFetchResult
  readonly evidence: readonly ProductEvidence[]
  readonly reviews: readonly ProductSemanticReview[]
  readonly claims: readonly ProductClaim[]
  readonly verifications: readonly ProductQuestionVerification[]
  readonly gaps: readonly ProductEvidenceGap[]
  readonly assessment: ProductReportAssessment
  readonly delivery: ProductReportDelivery
}

/**
 * Session-owned entry point: an unapproved proposal cannot start source work.
 * @param input - Session history, explicit bounds, and optional recovery observations.
 * @param adapters - Web, model, durable storage, and clock operations.
 * @param signal - Optional cancellation for source and model work.
 * @returns Settled investigation and report decision.
 */
export async function runApprovedProductInvestigation(input: {
  readonly sessionId: string
  readonly events: readonly SessionEvent[]
} & Pick<ProductInvestigationInput, 'maxResultsPerQuery' | 'extractionMethod' | 'checkpoint' | 'sourceRevalidation'
  | 'materialModelConcurrency' | 'topicReviewEnabled'>,
adapters: ProductInvestigationAdapters, signal?: AbortSignal): Promise<ProductInvestigationResult> {
  const { sessionId, events, ...options } = input
  const approved = latestApprovedProductPlan(events)
  if (approved === undefined) throw new RangeError('Product investigation requires explicit plan approval')
  const { product, plan } = productPlanFromApproval({ sessionId, ...approved })
  const initialSources = planningSearchSources(events, approved.identity)
  const navigation = plan.conference
    ? conferenceNavigation(product, plan, approved.markdown, adapters.conferenceNavigationScope, adapters.now) : undefined
  const result = await runProductInvestigation({ ...options, product, plan, initialSources,
    ...(navigation?.hint && { conferenceNavigation: navigation.hint }) }, adapters, signal)
  if (!signal?.aborted && !input.checkpoint) navigation?.remember(result)
  return result
}

/**
 * Execute one approved plan, retaining settled source work and exact evidence across failures.
 * @param input - Approved plan, limits, and optional matching checkpoint.
 * @param adapters - Web, model, durable storage, and clock operations.
 * @param signal - Optional cancellation for source and model work.
 * @returns Settled investigation and report decision.
 */
export async function runProductInvestigation(input: ProductInvestigationInput,
  adapters: ProductInvestigationAdapters, signal?: AbortSignal): Promise<ProductInvestigationResult> {
  if (!isExecutableProductPlan(input.plan)) throw new RangeError('Product investigation requires the approved plan version')
  const maximumPageCharacters = resolveProductPageCharacterLimit(input.plan)
  if (input.checkpoint !== undefined) validateProductCheckpoint(input, input.checkpoint)
  const checkpointVersion = input.checkpoint?.schemaVersion ?? (adapters.summarizePage ? 4 : 3)
  const summarizePage = checkpointVersion === 4 ? adapters.summarizePage : undefined
  if (checkpointVersion === 4 && !summarizePage) throw new RangeError('Resuming reviewed page summaries requires a full-page reviewer')
  const pageSummaries = summarizePage ? [...input.checkpoint?.pageSummaries ?? []] : undefined
  const fragmentOverlapCharacters = input.checkpoint === undefined
    ? PRODUCT_PAGE_FRAGMENT_OVERLAP_CHARACTERS : input.checkpoint.fragmentOverlapCharacters ?? 0
  if (input.sourceRevalidation !== undefined && input.checkpoint === undefined) {
    throw new RangeError('Product source revalidation requires a recovery checkpoint')
  }
  const runId = createProductRunId()
  const startedAt = adapters.now()
  const monotonicStart = performance.now()
  const previousElapsed = input.checkpoint?.elapsedMilliseconds ?? 0
  const elapsedMilliseconds = () => previousElapsed + Math.max(0, performance.now() - monotonicStart)
  const maximumMinutes = input.plan.limits?.maximumElapsedMinutes
  if (maximumMinutes !== undefined && (!Number.isFinite(maximumMinutes) || maximumMinutes <= 0)) {
    throw new RangeError('maximumElapsedMinutes must be positive')
  }
  const remainingMilliseconds = maximumMinutes === undefined ? undefined : maximumMinutes * 60_000 - previousElapsed
  if (remainingMilliseconds !== undefined && remainingMilliseconds <= 0) {
    throw new RangeError('Approved product investigation time is exhausted; review a new plan')
  }
  const deadline = remainingMilliseconds === undefined ? undefined
    : AbortSignal.timeout(Math.min(Math.ceil(remainingMilliseconds), 2_147_483_647))
  const operationSignal = deadline === undefined ? signal : signal === undefined
    ? deadline : AbortSignal.any([signal, deadline])
  let discovery = input.checkpoint?.discovery
    ?? await discoverCandidatePages(input, { web: adapters.web, now: adapters.now,
      ...adapters.historicalSources && { historicalSources: adapters.historicalSources },
      ...adapters.fallbackWeb === undefined ? {} : { fallbackWeb: adapters.fallbackWeb },
      ...adapters.officialFeed === undefined ? {} : { officialFeed: adapters.officialFeed },
      ...adapters.newsFeed === undefined ? {} : { newsFeed: adapters.newsFeed },
      ...adapters.topicFeed === undefined ? {} : { topicFeed: adapters.topicFeed },
      ...input.plan.conference !== undefined || input.topicReviewEnabled !== true || adapters.reviewTopicLinks === undefined
        ? {} : { reviewTopicLinks: adapters.reviewTopicLinks } }, operationSignal)
  if (summarizePage && !input.checkpoint) {
    discovery = { ...discovery, candidates: { ...discovery.candidates, items: discovery.candidates.items.map((page) => {
      const url = productMaterialAddress(page.url)
      return url === page.url ? page : { ...page, url }
    }) } }
  }
  let pages: ProductPageFetchResult
  const sourceRevalidation = input.sourceRevalidation
  let currentCheckpoint = input.checkpoint
  const evidence: ProductEvidence[] = [...input.checkpoint?.evidence ?? []]
  const evidenceFingerprints = new Set(evidence.map(productEvidenceFingerprint))
  const failures: ProductFailure[] = [...input.checkpoint?.failures ?? discovery.candidates.failures]
  const reviews: ProductSemanticReview[] = [...input.checkpoint?.reviews ?? []]
  const claims: ProductClaim[] = [...input.checkpoint?.claims ?? []]
  const verifications: ProductQuestionVerification[] = [...input.checkpoint?.verifications ?? []]
  const priorVerifications = input.checkpoint?.priorVerifications
  const checkpoint = async (stage: ProductInvestigationCheckpoint['stage'], nextIndex: number,
    fragment?: { index: number; order: readonly number[] }): Promise<void> => {
    const saved: ProductInvestigationCheckpoint = { schemaVersion: checkpointVersion,
      planId: input.plan.planId, planVersion: input.plan.version,
      productId: input.product.productId, stage, nextIndex,
      ...fragment === undefined ? {} : { fragmentIndex: fragment.index },
      ...fragmentOverlapCharacters === 0 || pageSummaries !== undefined ? {} : { fragmentOverlapCharacters },
      ...(pageSummaries === undefined ? {} : { pageSummaries: [...pageSummaries] }),
      ...fragment === undefined || checkpointVersion !== 3 ? {} : { fragmentOrder: fragment.order },
      ...currentCheckpoint?.gapReadCompleted ? { gapReadCompleted: true } : {},
      ...priorVerifications === undefined ? {} : { priorVerifications },
      elapsedMilliseconds: elapsedMilliseconds(), discovery, pages,
      evidence: [...evidence], reviews: [...reviews], claims: [...claims],
      verifications: [...verifications], failures: [...failures] }
    await adapters.saveCheckpoint(saved)
    currentCheckpoint = saved
  }
  const appendEvidence = (items: readonly ProductEvidence[]): void => {
    for (const item of items) {
      const fingerprint = productEvidenceFingerprint(item)
      if (evidenceFingerprints.has(fingerprint)) continue
      evidenceFingerprints.add(fingerprint)
      evidence.push(item)
    }
  }
  type ExtractionResult = { evidence: ProductEvidence[]; failures: ProductFailure[] }
  const extractFragment = async ({ page, snapshot, text }: {
    page: CandidatePage
    snapshot: AvailableSourceSnapshot
    text: string
  }, questions: ProductPlan['questions'], fragment: ProductPageFragment,
  maximumDrafts: number, label: string, recoveryBudget: { remaining: number }, result: ExtractionResult): Promise<void> => {
    const propose = async (range: ProductPageFragment, allowance: number, rangeLabel: string): Promise<void> => {
      operationSignal?.throwIfAborted()
      const drafts = await adapters.proposeEvidence(page, range.text, questions, operationSignal, range, allowance)
      operationSignal?.throwIfAborted()
      if (drafts.length > allowance) throw new RangeError('Fragment exceeded its evidence draft allowance')
      const located = drafts.map(draft => locateProductDraft(draft, range))
      const extracted = extractProductPageEvidence(page, snapshot, text, located, input.extractionMethod)
      for (const item of extracted.evidence) result.evidence.push(item)
      for (const rejected of extracted.rejected) {
        result.failures.push({ schemaVersion: 1, failureId: createProductFailureId(), stage: 'extraction',
          category: 'parse_failed', message: `${rangeLabel}, draft ${rejected.draftIndex}: ${rejected.reason}`,
          retryable: false, occurredAt: adapters.now(), candidatePageId: page.candidatePageId })
      }
    }
    const recordFailure = (error: unknown, rangeLabel: string): void => {
      if (operationSignal?.aborted) return
      result.failures.push({ schemaVersion: 1, failureId: createProductFailureId(), stage: 'extraction',
        category: 'unknown', message: `${rangeLabel}: ${error instanceof Error ? error.message : String(error)}`,
        retryable: true, occurredAt: adapters.now(), candidatePageId: page.candidatePageId })
    }
    try { await propose(fragment, maximumDrafts, label) }
    catch (error) {
      if (operationSignal?.aborted) return
      const recovery = adapters.recoverEvidenceFailure?.(error)
      if (recovery === 'retry' && recoveryBudget.remaining >= 1) {
        recoveryBudget.remaining -= 1
        try {
          await delay(500, undefined, { signal: operationSignal })
          await propose(fragment, maximumDrafts, label)
        } catch (retryError) { recordFailure(retryError, label) }
        return
      }
      const children = maximumDrafts >= 2 && recovery === true && recoveryBudget.remaining >= 2
        ? splitFailedProductFragment(fragment) : null
      if (children === null) { recordFailure(error, label); return }
      recoveryBudget.remaining -= children.length
      for (const [childIndex, child] of children.entries()) {
        if (operationSignal?.aborted) break
        const allowance = childIndex === 0 ? Math.ceil(maximumDrafts / 2) : Math.floor(maximumDrafts / 2)
        const childLabel = `${label}, recovery ${childIndex + 1}`
        try { await propose(child, allowance, childLabel) }
        catch (childError) { recordFailure(childError, childLabel) }
      }
    }
  }
  const onCaptured = async (captured: ProductPageFetchResult, candidates = discovery.candidates.items, update = false): Promise<void> => {
    pages = captured
    if (input.plan.conference) {
      const urls = new Map(pages.snapshots.items.flatMap(s => s.status === 'available' && s.conferenceFetch?.transcriptUrl
        ? [[s.candidatePageId, s.conferenceFetch.transcriptUrl] as const] : []))
      if (urls.size) candidates = candidates.map((page) => {
        const url = urls.get(page.candidatePageId)
        return url ? { ...page, url } : page
      })
    }
    discovery = { ...discovery, candidates: { ...discovery.candidates, items: candidates } }
    if (input.plan.conference) {
      const outcomes = new Map<string, {
        channel: string
        returnedCount: number
        selectedCount: number
        availableCount: number
        failedCount: number
      }>()
      const entry = (channel: string) => {
        let value = outcomes.get(channel)
        if (!value) {
          value = { channel, returnedCount: 0, selectedCount: 0, availableCount: 0, failedCount: 0 }
          outcomes.set(channel, value)
        }
        return value
      }
      for (const search of discovery.searches) for (const source of search.sourceChannels ?? []) {
        entry(source.channel).returnedCount += source.returnedCount
      }
      const byId = new Map(candidates.map(page => [page.candidatePageId, page]))
      const channelOf = (page: CandidatePage) => page.discoveryChannel === 'web:conference-gap' ? 'web'
        : page.discoveryChannel?.startsWith('web:')
          ? page.discoveryChannel.split(':').slice(0, 2).join(':')
          : page.discoveryChannel === 'web' ? 'web' : undefined
      for (const page of candidates) {
        const channel = channelOf(page)
        if (channel && page.screening.status === 'selected') entry(channel).selectedCount++
      }
      for (const snapshot of pages.snapshots.items) {
        const page = byId.get(snapshot.candidatePageId)
        const channel = page && channelOf(page)
        if (!channel) continue
        if (snapshot.status === 'available') entry(channel).availableCount++
        else entry(channel).failedCount++
      }
      discovery = { ...discovery, conferenceChannelOutcomes: [...outcomes.values()] }
    }
    if (!input.checkpoint || update) {
      const recorded = new Set(failures.map(failure => failure.failureId))
      failures.push(...pages.snapshots.failures.filter(failure => !recorded.has(failure.failureId)))
      if (!update) await adapters.savePages(discovery.candidates.items, pages.snapshots.items)
      if (!discovery.cancelled && !pages.cancelled && !operationSignal?.aborted) {
        await checkpoint(currentCheckpoint?.stage ?? 'pages', currentCheckpoint?.nextIndex ?? 0)
      }
    }
  }
  let images: ProductImageCard[] = []
  if (summarizePage && pageSummaries) {
    const reviewed = await reviewCapturedPages({ candidates: discovery.candidates.items, adapters,
      conference: input.plan.conference !== undefined,
      ...(input.plan.conference && { conferenceIdentity: { product: input.product, conference: input.plan.conference } }),
      ...(input.plan.conference && { conferenceQuestions: input.plan.questions }),
      ...(input.plan.conference !== undefined || input.product.officialUrl === undefined) && { maximumFollowUpPages: 20 },
      ...input.plan.conference === undefined && input.plan.focus === undefined && { allowedHosts: [
        ...input.product.officialUrl ? [new URL(input.product.officialUrl).hostname] : [],
        ...input.plan.sourcePublishers?.map(publisher => publisher.domain) ?? [],
      ] },
      ...(input.materialModelConcurrency !== undefined && { modelConcurrency: input.materialModelConcurrency }),
      summarize: summarizePage, maximumCharacters: maximumPageCharacters, onCaptured,
      ...(input.checkpoint && { checkpoint: input.checkpoint }), ...(operationSignal && { signal: operationSignal }),
      ...(input.plan.conference && { onConferenceGap: async (failedIds, gap) => {
        if (input.plan.limits?.maximumGapSearches === 0
          || discovery.searches.some(search => search.reason === 'evidence_gap' || search.reason === 'corroboration_gap')) return []
        const questionId = gap?.questionId ?? input.plan.questions.find(question => discovery.candidates.items.some(page =>
          failedIds.has(page.candidatePageId) && page.questionIds.includes(question.questionId)))?.questionId
        if (!questionId) return []
        const known = new Set(discovery.candidates.items.map(page => page.candidatePageId))
        const searched = await discoverCandidatePages({ product: input.product, plan: input.plan,
          maxResultsPerQuery: input.maxResultsPerQuery, existing: discovery,
          gapQuestionIds: [questionId], unavailablePages: failedIds, ...(gap && { conferenceGapTopic: gap.name }) },
        { web: adapters.web, now: adapters.now }, operationSignal)
        const replacements = searched.candidates.items.filter(page => !known.has(page.candidatePageId))
        // Save the search and its subject page together, before opening the capture slot.
        const items = gap ? [...discovery.candidates.items, ...replacements] : discovery.candidates.items
        discovery = { ...searched, candidates: { ...searched.candidates, items } }
        await checkpoint(currentCheckpoint?.stage ?? 'pages', currentCheckpoint?.nextIndex ?? 0)
        return replacements
      } }),
      onSettled: async (next, outcome) => {
        if (outcome && 'summary' in outcome) pageSummaries.push(outcome.summary)
        else if (outcome) {
          const { page, error } = outcome
          failures.push({ schemaVersion: 1, failureId: createProductFailureId(), stage: error instanceof ProductPageReviewError ? 'analysis' : 'extraction',
            category: 'unknown', message: error instanceof Error ? error.message : String(error),
            retryable: true, occurredAt: adapters.now(), candidatePageId: page.candidatePageId })
        }
        await checkpoint('evidence', next)
      } })
    pages = reviewed.pages
    if ((discovery.candidates.items.some(p => p.discoveryChannel === 'material-link')
      || discovery.searches.some(search => search.reason === 'evidence_gap')) && !operationSignal?.aborted) {
      await adapters.savePages(discovery.candidates.items, pages.snapshots.items)
    }
    images = reviewed.images
  } else {
    pages = input.checkpoint?.pages ?? await fetchProductPages(discovery.candidates.items, {
      ...adapters, ...(input.plan.conference && { reviewLayout: { conferenceMaterials: true,
        conferenceIdentity: { product: input.product, conference: input.plan.conference, questions: input.plan.questions } } }),
    }, operationSignal, maximumPageCharacters)
    await onCaptured(pages)
    const byPage = new Map(discovery.candidates.items.map(page => [page.candidatePageId, page]))
    const extractionStart = currentCheckpoint === undefined || currentCheckpoint.stage === 'pages' ? 0
      : currentCheckpoint.stage === 'evidence' ? currentCheckpoint.nextIndex : pages.snapshots.items.length
    const extractPage = async (index: number, result: ExtractionResult,
      saveFragment?: (index: number, order: readonly number[]) => Promise<void>): Promise<void> => {
      const snapshot = pages.snapshots.items[index]
      if (snapshot === undefined) throw new RangeError('Recovery page index exceeds captured snapshots')
      if (snapshot.status === 'available') {
        const page = byPage.get(snapshot.candidatePageId)
        if (page === undefined) throw new RangeError('Saved page has no discovered candidate')
        let text: string
        try {
          text = await adapters.readText(snapshot.contentRef)
          if (text.length > maximumPageCharacters) {
            throw new RangeError('Saved product page exceeds the approved text limit')
          }
          if (text.length === 0) throw new RangeError('Saved product page has no readable text')
        } catch (error) {
          if (operationSignal?.aborted) return
          result.failures.push({ schemaVersion: 1, failureId: createProductFailureId(), stage: 'extraction',
            category: 'unknown', message: error instanceof Error ? error.message : String(error),
            retryable: true, occurredAt: adapters.now(), candidatePageId: page.candidatePageId })
          return
        }
        const questions = input.plan.questions.filter(question => page.questionIds.includes(question.questionId))
        const sourceFragments = input.plan.limits?.maximumPageCharacters === undefined
          ? [{ start: 0, end: text.length, text }] : splitProductPageText(text, fragmentOverlapCharacters)
        const savedPage = currentCheckpoint?.stage === 'evidence' && index === currentCheckpoint.nextIndex
          ? currentCheckpoint : undefined
        const fragmentStart = savedPage?.fragmentIndex ?? 0
        let order = savedPage?.fragmentOrder
        if (order === undefined && checkpointVersion === 3) {
          const covered = new Set(evidence.flatMap(item => item.questionIds))
          const priority = questions.toSorted((left, right) =>
            Number(covered.has(left.questionId)) - Number(covered.has(right.questionId)))
          order = rankProductPageFragments(sourceFragments, priority.map(question => question.text)).map(fragment => fragment.start)
        }
        order ??= sourceFragments.map(fragment => fragment.start)
        if (order.length !== sourceFragments.length || new Set(order).size !== order.length) {
          throw new RangeError('Recovery fragment order does not match captured source text')
        }
        if (fragmentStart >= order.length) throw new RangeError('Recovery fragment index exceeds captured source text')
        const fragments = order.map((start) => {
          const sourceIndex = sourceFragments.findIndex(fragment => fragment.start === start)
          const fragment = sourceFragments[sourceIndex]
          if (fragment === undefined) throw new RangeError('Recovery fragment order does not match captured source text')
          return { fragment, maximumDrafts: Number.MAX_SAFE_INTEGER }
        })
        // Reserve the initial calls and the maximum recovery cost of earlier dispatched windows.
        const spent = fragments.slice(0, fragmentStart).reduce((sum, { maximumDrafts }) => sum + (maximumDrafts >= 2 ? 2 : 1), 0)
        const recoveryBudget = { remaining: MAXIMUM_PAGE_EXTRACTION_CALLS - fragments.length - spent }
        for (let fragmentIndex = fragmentStart; fragmentIndex < fragments.length; fragmentIndex++) {
          if (operationSignal?.aborted) break
          const current = fragments[fragmentIndex]
          if (current === undefined) throw new RangeError('Recovery fragment index exceeds captured source text')
          const { fragment, maximumDrafts } = current
          await extractFragment({ page, snapshot, text }, questions, fragment, maximumDrafts,
            `Fragment ${fragmentIndex + 1}`, recoveryBudget, result)
          if (operationSignal?.aborted) break
          if (fragmentIndex + 1 < fragments.length) await saveFragment?.(fragmentIndex + 1, order)
        }
      }
    }
    const commitPage = (result: ExtractionResult): void => {
      appendEvidence(result.evidence)
      failures.push(...result.failures)
      result.evidence.length = 0
      result.failures.length = 0
    }
    if (input.plan.limits?.maximumPageCharacters !== undefined || currentCheckpoint?.fragmentIndex !== undefined) {
      for (let index = extractionStart; index < pages.snapshots.items.length && !operationSignal?.aborted; index++) {
        const result: ExtractionResult = { evidence: [], failures: [] }
        await extractPage(index, result, async (fragmentIndex, order) => {
          commitPage(result)
          await checkpoint('evidence', index, { index: fragmentIndex, order })
        })
        commitPage(result)
        if (!operationSignal?.aborted) await checkpoint('evidence', index + 1)
      }
    } else {
      // In-flight pages control dispatch. Buffered results only control the durable cursor.
      type PageResult = { result: ExtractionResult } | { error: unknown }
      const pending = new Map<number, Promise<PageResult>>()
      const active = new Set<Promise<PageResult>>()
      let next = extractionStart
      let stopped = false
      const fill = (): void => {
        while (!stopped && !operationSignal?.aborted
          && next < pages.snapshots.items.length && active.size < PRODUCT_EXTRACTION_CONCURRENCY) {
          const index = next++
          const result: ExtractionResult = { evidence: [], failures: [] }
          const task = extractPage(index, result).then(() => ({ result }), (error: unknown) => ({ error }))
            .then((settled) => {
              active.delete(task)
              if ('error' in settled) stopped = true
              fill()
              return settled
            })
          pending.set(index, task)
          active.add(task)
        }
      }
      fill()
      try {
        for (let index = extractionStart; index < pages.snapshots.items.length && !operationSignal?.aborted; index++) {
          const task = pending.get(index)
          if (task === undefined) throw new RangeError('Missing scheduled extraction page')
          const settled = await task
          pending.delete(index)
          if ('error' in settled) throw settled.error
          commitPage(settled.result)
          if (operationSignal?.aborted) break
          await checkpoint('evidence', index + 1)
        }
      } finally {
        stopped = true
        await Promise.allSettled(active)
      }
    }
  }
  if (pageSummaries === undefined) {
    await adapters.saveEvidence(evidence)
    const reviewStart = currentCheckpoint?.stage === 'claims' ? currentCheckpoint.nextIndex
      : currentCheckpoint?.stage === 'verification' ? evidence.length : reviews.length
    const reviewBatchSize = 24
    const completed = new Map<number, number>()
    let committedThrough = reviewStart
    let nextOffset = reviewStart
    let persistenceFailed = false
    let saves = Promise.resolve()
    const reviewBatch = async (offset: number): Promise<void> => {
      const end = Math.min(offset + reviewBatchSize, evidence.length)
      const batch = evidence.slice(offset, end).filter(item => !reviews.some(review => review.evidenceId === item.evidenceId))
      const admitReviews = (items: readonly ProductEvidence[], judged: readonly ProductSemanticReview[]): void => {
        const unresolved: string[] = []
        for (const item of items) {
          if (reviews.some(review => review.evidenceId === item.evidenceId)) continue
          const matches = judged.filter(review => review.evidenceId === item.evidenceId)
          try {
            const admitted = claimsFromSemanticReview(input.plan, [item], matches)
            reviews.push(...matches)
            claims.push(...admitted)
          } catch { unresolved.push(item.evidenceId) }
        }
        if (unresolved.length) throw new RangeError(`Missing or invalid semantic judgments: ${unresolved.join(', ')}`)
      }
      try {
        if (batch.length === 0) return
        const batchReviews = await adapters.reviewEvidence(batch, input.plan.questions, operationSignal)
        operationSignal?.throwIfAborted()
        admitReviews(batch, batchReviews)
      } catch (error) {
        if (operationSignal?.aborted) return
        if (batch.length >= 2 && adapters.recoverReviewFailure?.(error)) {
          const middle = Math.ceil(batch.length / 2)
          for (const [childIndex, child] of [batch.slice(0, middle), batch.slice(middle)].entries()) {
            if (operationSignal?.aborted) return
            try {
              const judged = await adapters.reviewEvidence(child, input.plan.questions, operationSignal)
              operationSignal?.throwIfAborted()
              admitReviews(child, judged)
            } catch (childError) {
              if (operationSignal?.aborted) return
              failures.push({ schemaVersion: 1, failureId: createProductFailureId(), stage: 'analysis',
                category: 'unknown', message: `Review batch ${Math.floor(offset / reviewBatchSize) + 1}, recovery ${childIndex + 1}: ${childError instanceof Error
                  ? childError.message : String(childError)}`,
                retryable: true, occurredAt: adapters.now() })
            }
          }
        } else {
          failures.push({ schemaVersion: 1, failureId: createProductFailureId(), stage: 'analysis',
            category: 'unknown', message: error instanceof Error ? error.message : String(error),
            retryable: true, occurredAt: adapters.now() })
        }
      }
    }
    const reviewWorker = async (): Promise<void> => {
      while (nextOffset < evidence.length && !operationSignal?.aborted && !persistenceFailed) {
        const offset = nextOffset
        nextOffset += reviewBatchSize
        await reviewBatch(offset)
        if (!operationSignal?.aborted) completed.set(offset, Math.min(offset + reviewBatchSize, evidence.length))
        let completedEnd = completed.get(committedThrough)
        while (completedEnd !== undefined) {
          committedThrough = completedEnd
          completedEnd = completed.get(committedThrough)
        }
        const through = committedThrough
        saves = saves.then(() => checkpoint('claims', through))
        try { await saves } catch (error) { persistenceFailed = true; throw error }
      }
    }
    const settledReviews = await Promise.allSettled(Array.from({ length: 3 }, () => reviewWorker()))
    for (const result of settledReviews) if (result.status === 'rejected') throw result.reason
    await adapters.saveClaims(claims)
  }
  const gaps: ProductEvidenceGap[] = pageSummaries !== undefined ? [] : input.plan.questions.filter(question =>
    !claims.some(item => item.questionIds.includes(question.questionId))).map(question => ({
    schemaVersion: 1, gapId: createEvidenceGapId(), planId: input.plan.planId,
    questionId: question.questionId, missingContent: question.text,
    reason: 'No semantically reviewed source statement answers this question.', status: 'open',
  }))
  if (!pageSummaries && !operationSignal?.aborted && pages.images?.length && adapters.extractImages) {
    images = await adapters.extractImages(pages.images, operationSignal)
  }
  const reportInput: ProductReportInput = { product: input.product, plan: input.plan, discovery, pages,
    ...(pageSummaries === undefined ? {} : { pageSummaries }),
    ...(images.length ? { images } : {}),
    ...sourceRevalidation === undefined ? {} : { sourceRevalidation },
    evidence, reviews, claims, verifications, gaps, failures, cancelled: operationSignal?.aborted ?? false }
  const initialAssessment = evaluateProductReport(reportInput)
  let authored: AuthoredProductReport | undefined
  let synthesizedMarkdown: string | undefined
  if ((adapters.writeHtmlReport || input.plan.conference) && initialAssessment.status !== 'blocked' && !operationSignal?.aborted) {
    try {
      const material = productSynthesisInput(reportInput)
      const hasReviewedMaterial = material.images?.length || material.pageSummaries?.length
        || material.questions.some(q => q.evidence.length)
      if (adapters.writeHtmlReport && hasReviewedMaterial) {
        authored = await adapters.writeHtmlReport(material, operationSignal)
      } else {
        authored = productHtmlDraft(input.product.name, material)
        if (!adapters.writeHtmlReport) authored = { ...authored, repairNote: '会议报告未完成综合写作与引用检查，已保留可核对的资料。' }
      }
      operationSignal?.throwIfAborted()
      const unanswered = authored.unanswered
      for (const q of input.plan.questions.filter(q => unanswered.includes(q.questionId))) {
        if (!gaps.some(g => g.questionId === q.questionId)) gaps.push({ schemaVersion: 1, gapId: createEvidenceGapId(),
          planId: input.plan.planId, questionId: q.questionId, missingContent: q.text,
          reason: input.plan.conference ? '本届材料未能完整回答该问题。' : '本轮材料未能回答该问题。', status: 'open' })
      }
      if (authored.repairNote) failures.push({ schemaVersion: 1, failureId: createProductFailureId(), stage: 'report',
        category: 'unknown', message: authored.repairNote, retryable: true, occurredAt: adapters.now() })
    } catch (error) {
      if (!operationSignal?.aborted) failures.push({ schemaVersion: 1, failureId: createProductFailureId(), stage: 'report',
        category: 'unknown', message: error instanceof Error ? error.message : String(error), retryable: true, occurredAt: adapters.now() })
    }
  } else if (!adapters.writeHtmlReport && adapters.synthesizeReport !== undefined && initialAssessment.status !== 'blocked' && !operationSignal?.aborted) {
    try {
      const material = productSynthesisInput(reportInput)
      const noMaterial = images.length === 0 && !material.pageSummaries?.length
        && material.questions.every(question => question.evidence.length === 0)
      const paragraphs: ReadonlyMap<string, string> | ProductInsight = noMaterial
        ? { kind: 'insight', sections: [{ sectionId: 'S1', title: '目前能够确认的范围', status: 'insufficient',
          text: '现有材料不足以形成有依据的产品判断。' }], coverage: material.questions.map(question => ({
          questionId: question.questionId, status: 'insufficient', sectionIds: ['S1'], gap: '尚无通过原文支持检查的陈述。',
        })), notices: [] }
        : await adapters.synthesizeReport(material, operationSignal)
      operationSignal?.throwIfAborted()
      if ('kind' in paragraphs && paragraphs.sections.length === 0) throw new Error('No usable insight sections were generated')
      if (pageSummaries && 'kind' in paragraphs) {
        for (const item of paragraphs.coverage.filter(q => q.status === 'insufficient')) {
          const question = input.plan.questions.find(q => q.questionId === item.questionId)
          if (question) gaps.push({ schemaVersion: 1, gapId: createEvidenceGapId(), planId: input.plan.planId,
            questionId: question.questionId, missingContent: question.text, reason: item.gap, status: 'open' })
        }
      }
      const synthesis = renderProductSynthesis(reportInput, material, paragraphs)
      const markdown = renderProductReport(reportInput, initialAssessment, synthesis)
      synthesizedMarkdown = markdown
    } catch (error) {
      if (!operationSignal?.aborted) {
        failures.push({ schemaVersion: 1, failureId: createProductFailureId(), stage: 'report',
          category: 'unknown', message: pageSummaries && error instanceof Error ? error.message : 'Product report synthesis did not produce a usable answer.',
          retryable: false, occurredAt: adapters.now() })
      }
    }
  }
  if (operationSignal?.aborted && currentCheckpoint !== undefined) {
    await adapters.saveCheckpoint({ ...currentCheckpoint, elapsedMilliseconds: elapsedMilliseconds() })
  }
  if (deadline?.aborted && !signal?.aborted) {
    failures.push({ schemaVersion: 1, failureId: createProductFailureId(), stage: 'analysis',
      category: 'timeout', message: 'Product investigation reached its elapsed-time limit.',
      retryable: false, occurredAt: adapters.now() })
  }
  const completedAt = adapters.now()
  const assessment: ProductReportAssessment = input.plan.conference && signal?.aborted
    ? { status: 'blocked', reasons: ['用户已取消会议调查，已保存的阅读进度可供查看。'] }
    : evaluateProductReport({ ...reportInput, cancelled: operationSignal?.aborted ?? false })
  let delivery: ProductReportDelivery
  if (assessment.status === 'blocked') {
    delivery = { status: 'blocked', reasons: assessment.reasons, report: null }
  } else {
    try {
      if (adapters.writeHtmlReport && (!authored || operationSignal?.aborted)) {
        authored = productHtmlDraft(input.product.name, productSynthesisInput(reportInput))
      }
      const markdown = authored?.markdown ?? synthesizedMarkdown ?? renderProductReport(reportInput, assessment)
      const contentRef = await adapters.saveReport(markdown, authored?.html)
      if (contentRef.trim().length === 0) throw new RangeError('Saved report reference is empty')
      delivery = { status: assessment.status === 'ready' ? 'final' : 'draft', reasons: assessment.reasons,
        report: { schemaVersion: 1, reportId: createProductReportId(), planId: input.plan.planId,
          planVersion: input.plan.version, generatedAt: completedAt, assessedAt: completedAt,
          claimIds: keyProductClaims(input.plan, claims, evidence, discovery.candidates.items)
            .map(item => item.claim.claimId), evidenceIds: evidence.map(item => item.evidenceId),
          limitations: [...(assessment.status === 'draft' ? assessment.reasons : []),
            input.plan.conference ? '议程仅能说明场次安排，发言和演示的适用条件须回到对应原始材料核对。'
              : 'Cross-site judgments do not prove publisher independence or product behavior.'], contentRef } }
    } catch (error) {
      failures.push({ schemaVersion: 1, failureId: createProductFailureId(), stage: 'report',
        category: 'unknown', message: error instanceof Error ? error.message : String(error),
        retryable: true, occurredAt: adapters.now() })
      delivery = { status: 'blocked', reasons: ['The evidence draft could not be saved.'], report: null }
    }
  }
  const cancelled = signal?.aborted ?? false
  const hasMaterial = input.plan.conference ? initialAssessment.status !== 'blocked'
    : evidence.length > 0 || images.length > 0 || pageSummaries?.some(page => page.paragraphs.length > 0)
  const partial = failures.length || gaps.length || (input.plan.conference && assessment.status === 'draft')
  const run: ProductRun = cancelled
    ? { schemaVersion: 1, runId, planId: input.plan.planId, planVersion: input.plan.version,
      startedAt, completedAt, state: 'cancelled', outcome: hasMaterial ? 'partial_success' : 'failed',
      failures, reportId: delivery.report?.reportId ?? null }
    : !hasMaterial
      ? { schemaVersion: 1, runId, planId: input.plan.planId, planVersion: input.plan.version,
        startedAt, completedAt, state: 'failed', outcome: 'failed', failures,
        reportId: null }
      : { schemaVersion: 1, runId, planId: input.plan.planId, planVersion: input.plan.version,
        startedAt, completedAt, state: 'completed', outcome: partial ? 'partial_success' : 'success',
        failures, reportId: delivery.report?.reportId ?? null }
  return { run, discovery, pages, evidence, reviews, claims, verifications, gaps, assessment, delivery,
    ...(pageSummaries === undefined ? {} : { pageSummaries }) }
}

/** Pin each proposed excerpt to its supplied fragment before full-page source verification. */
function locateProductDraft(draft: ProductEvidenceDraft, fragment: ProductPageFragment): ProductEvidenceDraft {
  const hinted = draft.startHint
  const validHint = hinted !== undefined && Number.isSafeInteger(hinted) && hinted >= 0
    && fragment.text.slice(hinted, hinted + draft.verbatimExcerpt.length) === draft.verbatimExcerpt
  const local = validHint ? hinted : fragment.text.indexOf(draft.verbatimExcerpt)
  const unique = validHint || local >= 0 && fragment.text.indexOf(draft.verbatimExcerpt, local + 1) < 0
  return { ...draft, startHint: Number.isSafeInteger(local) && local >= 0 && unique
    && fragment.text.slice(local, local + draft.verbatimExcerpt.length) === draft.verbatimExcerpt
    ? fragment.start + local : -1 }
}

/** Suppress identical source statements proposed by adjacent overlapping windows, including after recovery. */
function productEvidenceFingerprint(item: ProductEvidence): string {
  return JSON.stringify([item.candidatePageId, item.locator, item.sourcedStatement,
    [...item.questionIds].sort()])
}

/**
 * Refuse a checkpoint whose identities, cursor, or retained source links changed.
 * @param input - Approved product, plan, and execution context.
 * @param checkpoint - Durable work proposed for reuse.
 */
export function validateProductCheckpoint(input: ProductInvestigationInput,
  checkpoint: ProductInvestigationCheckpoint): void {
  const version: unknown = checkpoint.schemaVersion
  const gapReadCompleted: unknown = checkpoint.gapReadCompleted
  if ((version !== 1 && version !== 2 && version !== 3 && version !== 4) || checkpoint.planId !== input.plan.planId
    || checkpoint.planVersion !== input.plan.version || checkpoint.productId !== input.product.productId
    || gapReadCompleted !== undefined && (gapReadCompleted !== true || (input.plan.limits?.maximumGapReads ?? 0) <= 0)
    || !Number.isSafeInteger(checkpoint.nextIndex) || checkpoint.nextIndex < 0
    || !Number.isFinite(checkpoint.elapsedMilliseconds) || checkpoint.elapsedMilliseconds < 0
    || checkpoint.discovery.cancelled || checkpoint.pages.cancelled) {
    throw new RangeError('Product recovery checkpoint does not match the approved plan')
  }
  const pages = checkpoint.discovery.candidates.items
  const snapshots = checkpoint.pages.snapshots.items
  const pageIds = new Set(pages.map(page => page.candidatePageId))
  const snapshotsByPage = new Map(snapshots.map(snapshot => [snapshot.candidatePageId, snapshot]))
  if (pageIds.size !== pages.length || snapshotsByPage.size !== snapshots.length
    || pages.some(page => page.planId !== input.plan.planId || page.productId !== input.product.productId)
    || snapshots.some(snapshot => !pageIds.has(snapshot.candidatePageId))) {
    throw new RangeError('Product recovery checkpoint has inconsistent page identities')
  }
  if (version === 4) {
    const settled = new Set(snapshots.slice(0, checkpoint.nextIndex).map(s => s.candidatePageId))
    if (!Array.isArray(checkpoint.pageSummaries) || !Number.isSafeInteger(checkpoint.nextIndex)
      || checkpoint.nextIndex < 0 || checkpoint.nextIndex > snapshots.length
      || !(checkpoint.stage === 'pages' && checkpoint.nextIndex === 0 || checkpoint.stage === 'evidence' && checkpoint.nextIndex > 0)
      || checkpoint.fragmentIndex !== undefined || checkpoint.fragmentOrder !== undefined
      || checkpoint.fragmentOverlapCharacters !== undefined
      || checkpoint.gapReadCompleted || checkpoint.priorVerifications || checkpoint.evidence.length || checkpoint.claims.length
      || checkpoint.reviews.length || checkpoint.verifications.length
      || new Set(checkpoint.pageSummaries.map((s: ReviewedProductPage) => s.candidatePageId)).size !== checkpoint.pageSummaries.length
      || checkpoint.pageSummaries.some((s: ReviewedProductPage) => {
        const snapshot = snapshotsByPage.get(s.candidatePageId)
        const partial = s.partialReview as ReviewedProductPage['partialReview'] | null
        return !settled.has(s.candidatePageId) || snapshot?.status !== 'available' || s.sourceSnapshotId !== snapshot.sourceSnapshotId
          || s.contentHash !== snapshot.contentHash || !Array.isArray(s.paragraphs) || !s.paragraphs.every(p => typeof p === 'string' && p.trim())
          || partial !== undefined && (partial === null || !Number.isSafeInteger(partial.total)
            || !Array.isArray(partial.unresolved) || !partial.unresolved.length || !s.paragraphs.length
            || s.paragraphs.length + partial.unresolved.length > partial.total
            || !partial.unresolved.every((id, i, ids) => Number.isSafeInteger(id) && id > (ids[i - 1] ?? 0) && id <= partial.total))
      })) throw new RangeError('Product recovery checkpoint has invalid reviewed page summaries')
    return
  }
  if (checkpoint.pageSummaries !== undefined) throw new RangeError('Legacy evidence checkpoint cannot contain page summaries')
  const evidenceIds = new Set(checkpoint.evidence.map(item => item.evidenceId))
  if (evidenceIds.size !== checkpoint.evidence.length || checkpoint.evidence.some((item) => {
    const snapshot = snapshotsByPage.get(item.candidatePageId)
    return snapshot?.status !== 'available' || snapshot.sourceSnapshotId !== item.sourceSnapshotId
      || snapshot.contentHash !== item.contentHash
  }) || new Set(checkpoint.reviews.map(item => item.evidenceId)).size !== checkpoint.reviews.length
    || checkpoint.reviews.some(item => !evidenceIds.has(item.evidenceId))
    || new Set(checkpoint.claims.map(item => item.claimId)).size !== checkpoint.claims.length
    || checkpoint.claims.some(claim => claim.evidenceLinks.some(link => !evidenceIds.has(link.evidenceId)))) {
    throw new RangeError('Product recovery checkpoint has inconsistent evidence identities')
  }
  const selected = keyProductClaims(input.plan, checkpoint.claims, checkpoint.evidence, pages)
  const prior = checkpoint.priorVerifications
  if (prior !== undefined && (prior.length === 0
    || new Set(prior.map(item => item.questionId)).size !== prior.length
    || prior.some(item => !item.complete || !validPriorComparison(checkpoint, item)))) {
    throw new RangeError('Product recovery checkpoint has invalid retained comparisons')
  }
  const fragmentIndex = checkpoint.fragmentIndex
  const order = checkpoint.fragmentOrder
  const overlap = checkpoint.fragmentOverlapCharacters ?? 0
  const characterLimit = resolveProductPageCharacterLimit(input.plan)
  const maximumFragments = 1 + Math.ceil(Math.max(0, characterLimit - PRODUCT_PAGE_FRAGMENT_CHARACTERS)
    / (PRODUCT_PAGE_FRAGMENT_CHARACTERS - overlap - 1))
  const overlapValid = version === 1 ? checkpoint.fragmentOverlapCharacters === undefined
    : checkpoint.fragmentOverlapCharacters === PRODUCT_PAGE_FRAGMENT_OVERLAP_CHARACTERS
  const orderValid = version === 3 && fragmentIndex !== undefined
    ? Array.isArray(order) && order.length > fragmentIndex && order.length <= maximumFragments
      && order.includes(0) && new Set(order).size === order.length
      && order.every((start: unknown) => typeof start === 'number' && Number.isSafeInteger(start) && start >= 0 && start < characterLimit)
    : order === undefined
  const fragmentCursorValid = fragmentIndex === undefined || checkpoint.stage === 'evidence'
    && Number.isSafeInteger(fragmentIndex) && fragmentIndex > 0
    && fragmentIndex <= maximumFragments
    && checkpoint.nextIndex < snapshots.length && snapshots[checkpoint.nextIndex]?.status === 'available'
  const stageValid = checkpoint.stage === 'pages'
    ? checkpoint.nextIndex === 0 && checkpoint.evidence.length === 0
      && checkpoint.reviews.length === 0 && checkpoint.claims.length === 0
      && checkpoint.verifications.length === 0
    : checkpoint.stage === 'evidence'
      ? (fragmentIndex === undefined ? checkpoint.nextIndex > 0 && checkpoint.nextIndex <= snapshots.length
        : checkpoint.nextIndex < snapshots.length)
        && checkpoint.evidence.slice(0, checkpoint.reviews.length)
          .every(item => checkpoint.reviews.some(review => review.evidenceId === item.evidenceId))
        && checkpoint.verifications.length === 0
      : checkpoint.stage === 'claims'
        ? checkpoint.nextIndex >= 0 && checkpoint.nextIndex <= checkpoint.evidence.length
          && checkpoint.verifications.length === 0
        : checkpoint.nextIndex > 0 && checkpoint.nextIndex <= selected.length
          && checkpoint.verifications.length === checkpoint.nextIndex
          && checkpoint.verifications.every((item, index) => {
            const chosen = selected[index]
            return chosen !== undefined && item.questionId === chosen.questionId
              && item.claimId === chosen.claim.claimId
          })
  if (!overlapValid || !orderValid || !fragmentCursorValid || !stageValid) {
    throw new RangeError('Product recovery checkpoint has an invalid stage cursor')
  }
}

function validPriorComparison(checkpoint: ProductInvestigationCheckpoint, prior: ProductQuestionVerification): boolean {
  const claim = checkpoint.claims.find(item => item.claimId === prior.claimId)
  if (claim === undefined || !claim.questionIds.includes(prior.questionId)) return false
  const ids = new Set(prior.judgments.map(item => item.evidenceId))
  const covered = comparisonEvidence(prior.questionId, claim, checkpoint.claims, checkpoint.evidence)
    .filter(item => ids.has(item.evidenceId))
  try { checkCrossSourceJudgments(covered, prior.judgments); return true }
  catch { return false }
}
