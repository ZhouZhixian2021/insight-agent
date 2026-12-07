import type { DomainResearchPlan, PublicationDatePolicy, PublicationWindow, ResearchAspectId, ResearchCoverageRequirement,
  ResearchBrief, ResearchBriefId, ResearchScopeDecision } from '@deepseek-ai/dsh-academic-model'
import { isValidPublicationDate, publicationDateBounds } from '@deepseek-ai/dsh-academic-model'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-tools/types'
import { ACADEMIC_DIRECT_SEARCH_PROVIDERS, MAX_DRAFT_SEARCH_QUERIES, MAX_READING_LIST_PAPERS,
  validateResearchBriefRequirements } from '@deepseek-ai/dsh-academic-workflow'
import type {
  AcademicPlannedRetrieval,
  AcademicPlannedSearch,
  AcademicReferenceVerificationProvider,
  AcademicRetrievalChannel,
} from './types.ts'
import type { AcademicCandidateScreening } from './candidate-screening.ts'

const EXIT_PLAN_MODE = 'exit_plan_mode'
const BRIEF_FENCE = 'academic-research-brief-json'
const REFERENCE_VERIFICATION_PROVIDERS = [
  'openalex', 'arxiv', 'acl', 'pmlr', 'cvf',
] as const satisfies readonly AcademicReferenceVerificationProvider[]
const RETRIEVAL_CHANNELS = ['academic', 'web_discovery'] as const satisfies readonly AcademicRetrievalChannel[]
const MAXIMUM_WEB_DISCOVERY_RESULTS = 8
const MAXIMUM_REFERENCE_VERIFICATIONS = 8

/** An explicitly approved plan captured from durable Session events. */
export interface ApprovedPlan {
  readonly identity: string
  readonly markdown: string
  readonly reviewedAt: string
}

/**
 * Read and validate the Academic Research Brief embedded in the latest approved plan.
 *
 * @param sessionId - Session that owns the plan review.
 * @param events - Durable native or PTC plan results with explicit approval metadata.
 * @returns An approved version-1 Brief whose identity is stable for that reviewed plan.
 */
export function researchBriefFromApprovedPlan(
  sessionId: string,
  events: readonly SessionEvent[],
): ResearchBrief {
  return researchPlanFromApprovedPlan(sessionId, events).brief
}

/**
 * Recover the Brief and its system-authored searches from the same approved plan.
 * @param sessionId Session that owns the approval.
 * @param events Durable native or PTC plan calls and explicitly approved review results.
 * @returns The approved Brief and optional legacy search handoff, without inventing missing searches.
 */
export function researchPlanFromApprovedPlan(
  sessionId: string,
  events: readonly SessionEvent[],
): {
  brief: ResearchBrief
  searches: readonly AcademicPlannedSearch[] | undefined
  candidateScreening: AcademicCandidateScreening | undefined
} {
  const approved = latestApprovedPlan(events)
  if (approved === undefined) {
    throw new Error('请先在当前会话完成研究计划审核。')
  }
  return researchPlanFromApproval(sessionId, approved)
}

/**
 * Validate and recover the plan from a previously projected explicit approval.
 *
 * @param sessionId - Session that owns the approval.
 * @param approved - Explicit approval identity, Markdown, and review timestamp.
 * @param perQueryLimit Maximum records requested per academic source when the plan uses the whole search pool.
 * @returns The validated Brief and optional search handoff from that approval.
 */
export function researchPlanFromApproval(
  sessionId: string,
  approved: ApprovedPlan,
  perQueryLimit?: number,
): {
  brief: ResearchBrief
  searches: readonly AcademicPlannedSearch[] | undefined
  candidateScreening: AcademicCandidateScreening | undefined
  useSearchPool?: true
} {
  const { searchPlan, candidateScreening, useSearchPool, ...payload } = parseBriefPayload(approved.markdown, false, perQueryLimit)
  validateResearchBriefRequirements(payload)
  return { searches: searchPlan, candidateScreening, ...(useSearchPool && { useSearchPool }), brief: {
    ...payload,
    researchBriefId: `${sessionId}:approved-plan:${approved.identity}` as ResearchBriefId,
    version: 1,
    approval: {
      status: 'approved',
      reviewedBy: 'session-user',
      reviewedAt: approved.reviewedAt,
      approvedBriefVersion: 1,
      comment: null,
    },
  } }
}

/**
 * Reject an incompatible Academic plan before presenting it for user review.
 * Bilingual screening annotations are rejected here; approved Session reads retain their saved aliases.
 * @param markdown Complete proposed plan, including its structured Brief.
 * @returns Nothing when the plan can be executed; approval remains a separate user action.
 */
export function validateAcademicPlan(markdown: string): void {
  const payload = parseBriefPayload(markdown, true)
  if (payload.domainResearchPlan !== undefined) {
    throw new Error('请直接提交版本 10 的 academic-research-brief-json，在同一份研究计划中列出方向和检索方案。')
  }
  if (payload.searchPlan === undefined) throw new Error('请在研究计划执行块的 searchPlan 中填写批准后要执行的查询。')
  if (payload.searchPlan.some(search => search.retrieval?.channels.includes('web_discovery'))) {
    throw new Error('学术洞察只按学术数据库检索。请将 channels 设为 ["academic"]，列出学术来源，verificationProviders 填 []，两项网页检索与核验上限填 0。')
  }
  validateResearchBriefRequirements(payload)
  if (payload.candidateScreening !== undefined) validateProposedScreeningAliases(payload.candidateScreening)
}

/**
 * Restrict a fresh run of an older approved plan to the academic sources it authorized.
 * @param searches Search directions as stored in the approval. A policy-less legacy direction uses the academic runtime.
 * @returns Approved direct searches. A Web-only approval requires a new plan.
 */
export function academicSearchesForNewRun(searches: readonly AcademicPlannedSearch[]): readonly AcademicPlannedSearch[] {
  const direct = searches.filter(search => !search.retrieval || search.retrieval.channels.includes('academic'))
    .map(search => search.retrieval?.channels.includes('web_discovery') ? { ...search, retrieval: {
      channels: ['academic'] as const, academicProviders: search.retrieval.academicProviders,
      verificationProviders: [], maximumWebDiscoveryResults: 0, maximumReferenceVerifications: 0,
    } } : search)
  if (!direct.length) throw new Error('这份旧计划只批准了普通网页搜索。请重新确认含学术数据库的研究计划。')
  return direct
}

function validateProposedScreeningAliases(screening: AcademicCandidateScreening): void {
  const groups = [
    ...screening.questions.map((entry, index) => ({ concepts: entry.concepts,
      label: `candidateScreening.questions[${index}].concepts` })),
    { concepts: screening.methods, label: 'candidateScreening.methods' },
    { concepts: screening.evidence, label: 'candidateScreening.evidence' },
    ...screening.contributions.map((entry, index) => ({ concepts: entry.concepts,
      label: `candidateScreening.contributions[${index}].concepts` })),
  ]
  for (const { concepts, label } of groups) {
    concepts.forEach((aliases, conceptIndex) => {
      aliases.forEach((alias, aliasIndex) => {
        // Reject translation annotations, not English phrases or embedded technical abbreviations.
        const term = alias.normalize('NFKC')
        const spaced = /^(?:[a-z][a-z\d -]*\s+\p{Script=Han}+|\p{Script=Han}+\s+[a-z][a-z\d -]*)$/iu
        const parenthesized = /^(?:[a-z][a-z\d -]*\s*\(\p{Script=Han}+\)|\p{Script=Han}+\s*\([a-z][a-z\d -]*\))$/iu
        if (spaced.test(term) || parenthesized.test(term)) {
          throw new Error(`${label}[${conceptIndex}][${aliasIndex}] 包含拼接的中英文别名 ${JSON.stringify(alias)}。`
            + '请将同义表达分别写成同组的独立字符串，例如 ["planning", "规划"]；保留 "tool use" 等完整英文短语后重新提交计划。')
        }
      })
    })
  }
}

function latestApprovedPlan(events: readonly SessionEvent[]): ApprovedPlan | undefined {
  const nativeCalls = new Map<string, string>()
  let latest: ApprovedPlan | undefined
  for (const event of events) {
    if (event.type === 'tool/call' && event.data.name === EXIT_PLAN_MODE) {
      const plan = planFromJsonArguments(event.data.arguments)
      if (plan !== undefined) nativeCalls.set(String(event.data.callId), plan)
      continue
    }
    if (event.type === 'tool/result') {
      const result = event.data.message
      const identity = String(result.toolCallId)
      const plan = nativeCalls.get(identity)
      if (plan !== undefined && !result.isError && isRecord(event.data.meta) && event.data.meta.approved === true) {
        latest = { identity, markdown: plan, reviewedAt: eventTime(event.time) }
      }
      continue
    }
    if (event.type === 'tool/ptc-dispatch' && event.data.name === EXIT_PLAN_MODE && !event.data.isError
      && isRecord(event.data.meta) && event.data.meta.approved === true) {
      const plan = planFromUnknownArguments(event.data.arguments)
      if (plan !== undefined) {
        latest = { identity: String(event.data.subCallId), markdown: plan, reviewedAt: eventTime(event.time) }
      }
    }
  }
  return latest
}

function eventTime(time: number): string {
  const value = new Date(time)
  if (Number.isNaN(value.valueOf())) throw new Error('the approved plan has an invalid review timestamp')
  return value.toISOString()
}

function planFromJsonArguments(argumentsJson: string): string | undefined {
  try {
    return planFromUnknownArguments(JSON.parse(argumentsJson))
  } catch {
    return undefined
  }
}

function planFromUnknownArguments(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined
  return typeof value.plan === 'string' ? value.plan : undefined
}

function parseBriefPayload(plan: string, proposed = false, perQueryLimit = 100): Omit<ResearchBrief, 'researchBriefId' | 'version' | 'approval'> & {
  searchPlan?: readonly AcademicPlannedSearch[]
  candidateScreening?: AcademicCandidateScreening
  useSearchPool?: true
} {
  const markdown = plan.replace(/\r\n/gu, '\n')
  const pattern = new RegExp('(?:^|\\n)```' + BRIEF_FENCE + '\\s*\\n([\\s\\S]*?)\\n```(?=\\n|$)', 'gu')
  const matches = [...markdown.matchAll(pattern)]
  if (matches.length !== 1) {
    throw new Error(`the approved plan must contain exactly one ${BRIEF_FENCE} fenced block`)
  }
  let value: unknown
  try {
    value = JSON.parse(matches.map(match => match[1]).join(''))
  } catch {
    throw new Error(`the ${BRIEF_FENCE} block must contain valid JSON`)
  }
  const root = record(value, 'Research Brief')
  if (root.schemaVersion !== 1 && root.schemaVersion !== 2 && root.schemaVersion !== 3
    && root.schemaVersion !== 4 && root.schemaVersion !== 5 && root.schemaVersion !== 6 && root.schemaVersion !== 7
    && root.schemaVersion !== 8 && root.schemaVersion !== 9 && root.schemaVersion !== 10) {
    throw new Error('schemaVersion must be 1 through 10')
  }
  const fixed = root.schemaVersion === 10
  const readable = markdown.slice(0, matches[0]?.index ?? 0)
  const deliverableLabel = /(?:^|[。；])[ \t]*(?:(?:#{1,6}|[-*])[ \t]+)?(?:\*\*)?(?:交付要求|交付结果|交付物|报告大纲|报告结构|报告格式)(?:\*\*)?[ \t]*(?:[：:]|$)/mu
  if (proposed && fixed && ('reportRequirements' in root
    || deliverableLabel.test(markdown.replace(pattern, '\n')))) {
    throw new Error('请从研究计划中删去交付要求和报告栏目。计划说明研究和选文，写作模型根据实际论文决定报告结构。')
  }
  exactKeys(root, [
    'schemaVersion', 'topic', 'aliases', 'questions', 'publicationWindow', 'includedWorkTypes',
    'inclusionRules', 'exclusionRules', 'evidenceRequirements', 'targetAudience',
    ...!fixed || 'reportRequirements' in root ? ['reportRequirements'] : [],
    'stopConditions', 'assumptions', ...(root.schemaVersion >= 2 || 'searchPlan' in root) ? ['searchPlan'] : [],
    ...root.schemaVersion >= 5 ? ['candidateScreening'] : [],
    ...root.schemaVersion >= 6 || 'publicationDatePolicy' in root ? ['publicationDatePolicy'] : [],
    ...!fixed && (root.schemaVersion >= 7 || 'coverageRequirements' in root) ? ['coverageRequirements'] : [],
    ...root.schemaVersion >= 8 || 'scopeDecision' in root ? ['scopeDecision'] : [],
    ...root.schemaVersion === 9 ? ['domainResearchPlan'] : [],
  ], 'Research Brief')
  const questions = nonEmptyStringArray(root.questions, 'questions')
  const domainPlan = root.schemaVersion === 9 ? domainResearchPlan(root.domainResearchPlan, questions) : undefined
  const scope = root.schemaVersion >= 8 || 'scopeDecision' in root
    ? scopeDecision(root.scopeDecision, domainPlan !== undefined) : undefined
  if (scope !== undefined) validateReadableScope(readable, root.topic, scope, domainPlan !== undefined)
  if (domainPlan !== undefined && scope !== undefined) validateDomainScope(domainPlan, scope)
  const requested = record(root.stopConditions, 'stopConditions')
  const searches = 'searchPlan' in root ? parseSearchPlan(root.searchPlan, questions,
    positiveInteger(requested.maximumSearchRounds, 'stopConditions.maximumSearchRounds'), root.schemaVersion >= 3, domainPlan, fixed) : undefined
  const useSearchPool = fixed && !('maximumCandidateWorks' in requested)
  // The domain model takes a finite bound. Each returned record can contribute at most one distinct work.
  const poolBound = useSearchPool ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(MAX_READING_LIST_PAPERS,
    (searches ?? []).reduce((sum, search) => sum + perQueryLimit * (search.retrieval?.academicProviders.length ?? 1)
      + (search.retrieval?.maximumReferenceVerifications ?? 0), 0))) : undefined
  const limits = stopConditions(fixed ? { saturationRounds: 1, stopWhenEvidenceRequirementsMet: false,
    maximumCandidateWorks: poolBound, ...requested } : requested)
  if (fixed && (limits.maximumSearchRounds !== 1 || limits.maximumIncludedWorks > MAX_READING_LIST_PAPERS
    || limits.stopWhenEvidenceRequirementsMet || limits.saturationRounds !== 1)) {
    throw new Error('研究计划采用一轮检索，目标最多为 12 篇可读全文。请调整检索轮次和精读目标。')
  }
  if (domainPlan !== undefined) validateReadableDomainBudget(markdown.slice(0, matches[0]?.index ?? 0),
    domainPlan, limits.maximumCandidateWorks, limits.maximumIncludedWorks, limits.maximumElapsedMinutes)
  const requirements = evidenceRequirements(fixed ? { minimumIncludedWorks: 1, minimumFulltextWorks: 1,
    targetIncludedWorks: Math.min(limits.maximumCandidateWorks, limits.maximumIncludedWorks), insufficientEvidencePolicy: 'continue_with_warning',
    ...record(root.evidenceRequirements, 'evidenceRequirements') } : root.evidenceRequirements, root.schemaVersion >= 4,
  limits.maximumIncludedWorks)
  if (fixed && (requirements.minimumIncludedWorks !== 1 || requirements.minimumFulltextWorks !== 1
    || requirements.targetIncludedWorks !== Math.min(limits.maximumCandidateWorks, limits.maximumIncludedWorks)
    || requirements.minimumEvidenceLevel !== 'fulltext' || !requirements.requireLocatableEvidence
    || requirements.insufficientEvidencePolicy !== 'continue_with_warning')) {
    throw new Error('按实际取得的可定位全文材料写作，无需另设最低论文数量或覆盖目标。')
  }
  if (domainPlan !== undefined && (requirements.minimumEvidenceLevel !== 'fulltext'
    || !requirements.requireLocatableEvidence
    || domainPlan.directions.some(direction => direction.targetSupportingWorks > limits.maximumIncludedWorks))) {
    throw new Error('领域深入研究须要求可定位全文证据，且方向目标不得超过全局纳入上限。')
  }
  if (domainPlan !== undefined && searches !== undefined) validateDomainSearches(domainPlan, searches)
  if (scope !== undefined && searches !== undefined && scope.deepDiveDirections.some(direction =>
    !searches.some(search => search.purpose.includes(direction)))) {
    throw new Error('每个本轮深入研究方向须出现在至少一条 searchPlan 查询的 purpose 中。')
  }
  if (requirements.minimumIncludedWorks > requirements.targetIncludedWorks) {
    throw new Error('evidenceRequirements.minimumIncludedWorks must not exceed targetIncludedWorks')
  }
  if (requirements.targetIncludedWorks > limits.maximumIncludedWorks) {
    throw new Error('evidenceRequirements.targetIncludedWorks must not exceed stopConditions.maximumIncludedWorks')
  }
  if (requirements.targetIncludedWorks > limits.maximumCandidateWorks) {
    throw new Error('evidenceRequirements.targetIncludedWorks must not exceed stopConditions.maximumCandidateWorks')
  }
  return {
    schemaVersion: 1,
    topic: nonEmptyString(root.topic, 'topic'),
    aliases: stringArray(root.aliases, 'aliases'),
    questions,
    ...scope === undefined ? {} : { scopeDecision: scope },
    ...domainPlan === undefined ? {} : { domainResearchPlan: domainPlan },
    ...!fixed && (root.schemaVersion >= 7 || 'coverageRequirements' in root)
      ? { coverageRequirements: coverageRequirements(root.coverageRequirements, questions) } : {},
    publicationWindow: publicationWindow(root.publicationWindow),
    ...root.schemaVersion >= 6 || 'publicationDatePolicy' in root ? { publicationDatePolicy: publicationDatePolicy(root.publicationDatePolicy,
      publicationWindow(root.publicationWindow), stringArray(root.inclusionRules, 'inclusionRules').length,
      stringArray(root.exclusionRules, 'exclusionRules').length) } : {},
    includedWorkTypes: nonEmptyStringArray(root.includedWorkTypes, 'includedWorkTypes'),
    inclusionRules: stringArray(root.inclusionRules, 'inclusionRules'),
    exclusionRules: stringArray(root.exclusionRules, 'exclusionRules'),
    evidenceRequirements: requirements,
    targetAudience: nonEmptyString(root.targetAudience, 'targetAudience'),
    reportRequirements: fixed && !('reportRequirements' in root)
      ? { language: 'zh-CN', citationStyle: 'numeric', targetLength: { unit: 'characters', minimum: null, maximum: null },
        requiredSections: [], includeMethodology: false, includeLimitations: false,
        includeResearchGaps: false, includeEvidenceAppendix: false }
      : reportRequirements(root.reportRequirements),
    stopConditions: limits,
    ...(useSearchPool && { useSearchPool: true }),
    assumptions: stringArray(root.assumptions, 'assumptions'),
    ...root.schemaVersion >= 5 ? { candidateScreening: parseCandidateScreening(root.candidateScreening, questions) } : {},
    ...searches === undefined ? {} : { searchPlan: searches },
  }
}

function scopeDecision(value: unknown, surveyed = false): ResearchScopeDecision {
  const item = record(value, 'scopeDecision')
  exactKeys(item, ['requestedBreadth', 'deepDiveDirections', 'overviewDirections', 'notSystematicallyCovered'], 'scopeDecision')
  const requestedBreadth = oneOf(item.requestedBreadth, ['domain', 'focused'] as const, 'scopeDecision.requestedBreadth')
  const deepDiveDirections = nonEmptyStringArray(item.deepDiveDirections, 'scopeDecision.deepDiveDirections')
  const overviewDirections = stringArray(item.overviewDirections, 'scopeDecision.overviewDirections')
  const notSystematicallyCovered = stringArray(item.notSystematicallyCovered, 'scopeDecision.notSystematicallyCovered')
  const all = [...deepDiveDirections, ...overviewDirections, ...notSystematicallyCovered]
    .map(direction => direction.trim().replace(/\s+/gu, ''))
  if (new Set(all).size !== all.length) throw new Error('scopeDecision directions must be distinct across categories')
  if (requestedBreadth === 'domain' && !surveyed && notSystematicallyCovered.length === 0) {
    throw new Error('领域级计划必须明确列出不作系统覆盖的方向；当前预算不能承诺全领域综述。')
  }
  return { requestedBreadth, deepDiveDirections, overviewDirections, notSystematicallyCovered }
}

function validateReadableScope(readable: string, topic: unknown, scope: ResearchScopeDecision,
  surveyed = false): void {
  const normalized = readable.replace(/\s+/gu, '')
  const matches = (heading: string, directions: readonly string[]) => {
    const section = readable.match(new RegExp(`(?:^|\\n)#{2,3}[ \\t]*${heading}[ \\t]*\\n([\\s\\S]*?)(?=\\n#{2,3}[ \\t]|$)`, 'u'))?.[1]
    return section !== undefined && directions.every(direction => section.replace(/\s+/gu, '').includes(direction.replace(/\s+/gu, '')))
  }
  if (!matches('本轮深入研究', scope.deepDiveDirections)
    || !matches('仅作概览', scope.overviewDirections)
    || !matches('不作系统覆盖', scope.notSystematicallyCovered)) {
    throw new Error('可读计划须分别列出与 scopeDecision 一致的本轮深入研究、仅作概览和不作系统覆盖方向。')
  }
  if (scope.requestedBreadth === 'domain') {
    const title = readable.match(/^#\s+([^\n]+)/u)?.[1] ?? ''
    if (!surveyed && (!/(专题|选定方向|限定方向)/u.test(title)
      || !/(专题|选定方向|限定方向)/u.test(String(topic)))) {
      throw new Error('领域级需求收窄后，计划标题和执行主题必须明确标为专题或选定方向。')
    }
    if (!normalized.includes('原需求为领域级')) {
      throw new Error('领域级计划必须在可读范围中说明原需求为领域级。')
    }
  }
}

function domainResearchPlan(value: unknown, questions: readonly string[]): DomainResearchPlan {
  const item = record(value, 'domainResearchPlan')
  exactKeys(item, ['surveyPlanId', 'directions'], 'domainResearchPlan')
  const surveyPlanId = nonEmptyString(item.surveyPlanId, 'domainResearchPlan.surveyPlanId')
  if (!Array.isArray(item.directions) || item.directions.length === 0 || item.directions.length > 40) {
    throw new Error('domainResearchPlan.directions must contain 1 to 40 reviewed directions')
  }
  const directions = item.directions.map((entry, index) => {
    const direction = record(entry, `domainResearchPlan.directions[${index}]`)
    exactKeys(direction, ['directionId', 'label', 'depth', 'question', 'targetSupportingWorks', 'maximumQueries'],
      `domainResearchPlan.directions[${index}]`)
    const directionId = nonEmptyString(direction.directionId, 'directionId')
    const label = nonEmptyString(direction.label, 'label')
    const depth = oneOf(direction.depth, ['deep_dive', 'overview', 'excluded'] as const, 'depth')
    const question = direction.question === null ? null : nonEmptyString(direction.question, 'question')
    const targetSupportingWorks = boundedNonNegativeInteger(direction.targetSupportingWorks,
      'targetSupportingWorks', 5)
    const maximumQueries = boundedNonNegativeInteger(direction.maximumQueries, 'maximumQueries', 3)
    if (depth === 'deep_dive' ? question === null || !questions.includes(question)
      || targetSupportingWorks < 1 || maximumQueries < 1
      : question !== null || targetSupportingWorks !== 0 || maximumQueries !== 0) {
      throw new Error(`domainResearchPlan direction ${label} has inconsistent depth, question or budget`)
    }
    return { directionId, label, depth, question, targetSupportingWorks, maximumQueries }
  })
  if (new Set(directions.map(direction => direction.directionId)).size !== directions.length
    || new Set(directions.map(direction => direction.label)).size !== directions.length
    || directions.every(direction => direction.depth !== 'deep_dive')
    || new Set(directions.flatMap(direction => direction.question === null ? [] : [direction.question])).size
      !== directions.filter(direction => direction.question !== null).length
    || questions.length !== directions.filter(direction => direction.depth === 'deep_dive').length) {
    throw new Error('domainResearchPlan requires distinct directions and deep-dive questions')
  }
  return { surveyPlanId, directions }
}

function validateDomainScope(plan: DomainResearchPlan, scope: ResearchScopeDecision): void {
  if (scope.requestedBreadth !== 'domain') throw new Error('Survey-bound plans must retain domain breadth')
  const assigned = (depth: DomainResearchPlan['directions'][number]['depth']) =>
    plan.directions.filter(direction => direction.depth === depth).map(direction => direction.label)
  if (JSON.stringify(scope.deepDiveDirections) !== JSON.stringify(assigned('deep_dive'))
    || JSON.stringify(scope.overviewDirections) !== JSON.stringify(assigned('overview'))
    || JSON.stringify(scope.notSystematicallyCovered) !== JSON.stringify(assigned('excluded'))) {
    throw new Error('scopeDecision must match every domainResearchPlan direction assignment')
  }
}

function validateReadableDomainBudget(readable: string, plan: DomainResearchPlan,
  maximumCandidates: number, maximumIncluded: number, maximumMinutes: number | null): void {
  const lines = readable.split('\n')
  if (!readable.includes(String(maximumCandidates)) || !readable.includes(String(maximumIncluded))
    || (maximumMinutes !== null && !readable.includes(String(maximumMinutes)))
    || plan.directions.some(direction => direction.depth === 'deep_dive' && !lines.some(line =>
      line.includes(direction.label) && line.includes(String(direction.targetSupportingWorks))
      && line.includes(String(direction.maximumQueries))))) {
    throw new Error('领域研究正文须逐方向披露全文证据目标和查询预算，并披露全局候选、纳入与耗时上限。')
  }
}

function validateDomainSearches(plan: DomainResearchPlan, searches: readonly AcademicPlannedSearch[]): void {
  for (const direction of plan.directions) {
    const assigned = searches.filter(search => search.directionId === direction.directionId)
    if (assigned.length > direction.maximumQueries
      || (direction.depth === 'deep_dive' && assigned.length === 0)
      || (direction.depth !== 'deep_dive' && assigned.length > 0)
      || assigned.some(search => search.questions.length !== 1 || search.questions[0] !== direction.question
        || !search.purpose.includes(direction.label))) {
      throw new Error(`检索方案与方向 ${direction.label} 的已批准问题或查询预算不一致。`)
    }
  }
}

function coverageRequirements(value: unknown, questions: readonly string[]): readonly ResearchCoverageRequirement[] {
  if (!Array.isArray(value) || value.length !== questions.length) throw new Error('coverageRequirements must cover every question once')
  const seenQuestions = new Set<string>(), ids = new Set<string>()
  return value.map((entry) => {
    const item = record(entry, 'coverageRequirements')
    exactKeys(item, ['question', 'aspects'], 'coverageRequirements')
    const question = nonEmptyString(item.question, 'coverageRequirements.question')
    if (!questions.includes(question) || seenQuestions.has(question)) throw new Error('coverageRequirements must use every approved question once')
    seenQuestions.add(question)
    if (!Array.isArray(item.aspects) || item.aspects.length === 0) throw new Error('coverageRequirements.aspects must not be empty')
    const aspects = item.aspects.map((entry) => {
      const aspect = record(entry, 'coverageRequirements.aspects')
      exactKeys(aspect, ['aspectId', 'label', 'evidenceRequirement', 'searchTerms'], 'coverageRequirements.aspects')
      const aspectId = nonEmptyString(aspect.aspectId, 'coverageRequirements.aspectId')
      if (ids.has(aspectId)) throw new Error('coverageRequirements.aspectId must be unique')
      ids.add(aspectId)
      return { aspectId: aspectId as ResearchAspectId, label: nonEmptyString(aspect.label, 'coverageRequirements.label'),
        evidenceRequirement: oneOf(aspect.evidenceRequirement, ['direct', 'quantitative'] as const, 'coverageRequirements.evidenceRequirement'),
        searchTerms: nonEmptyStringArray(aspect.searchTerms, 'coverageRequirements.searchTerms') }
    })
    return { question, aspects }
  })
}

function publicationDatePolicy(value: unknown, window: PublicationWindow, inclusionCount: number,
  exclusionCount: number): PublicationDatePolicy {
  const item = record(value, 'publicationDatePolicy')
  exactKeys(item, ['endMode', 'timeZone', 'inclusionRuleKinds', 'exclusionRuleKinds'], 'publicationDatePolicy')
  const endMode = oneOf(item.endMode, ['fixed', 'run_start', 'unbounded'] as const, 'publicationDatePolicy.endMode')
  if ((endMode === 'fixed') !== (window.end !== null)) {
    throw new Error('publicationDatePolicy: fixed requires publicationWindow.end; run_start and unbounded require end: null')
  }
  const timeZone = nonEmptyString(item.timeZone, 'publicationDatePolicy.timeZone')
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(0)
  } catch {
    throw new Error('publicationDatePolicy.timeZone must be an IANA time zone')
  }
  const kinds = (value: unknown, count: number, label: string): readonly ('content' | 'publication_date')[] => {
    if (!Array.isArray(value) || value.length !== count) throw new Error(`${label} must classify every rule once`)
    return value.map(entry => oneOf(entry, ['content', 'publication_date'] as const, label))
  }
  return { endMode, timeZone,
    inclusionRuleKinds: kinds(item.inclusionRuleKinds, inclusionCount, 'publicationDatePolicy.inclusionRuleKinds'),
    exclusionRuleKinds: kinds(item.exclusionRuleKinds, exclusionCount, 'publicationDatePolicy.exclusionRuleKinds') }
}

function parseCandidateScreening(value: unknown, questions: readonly string[]): AcademicCandidateScreening {
  const item = record(value, 'candidateScreening')
  exactKeys(item, ['questions', 'methods', 'evidence', 'contributions'], 'candidateScreening')
  if (!Array.isArray(item.questions)) throw new Error('candidateScreening.questions must be an array')
  const questionTerms = item.questions.map((entry, index) => {
    const label = `candidateScreening.questions[${index}]`
    const question = record(entry, label)
    exactKeys(question, ['question', 'concepts'], label)
    return { question: nonEmptyString(question.question, `${label}.question`),
      concepts: termConcepts(question.concepts, `${label}.concepts`, true) }
  })
  if (questionTerms.length !== questions.length
    || new Set(questionTerms.map(entry => entry.question)).size !== questions.length
    || questionTerms.some(entry => !questions.includes(entry.question))) {
    throw new Error('candidateScreening.questions must cover every exact research question once')
  }
  if (!Array.isArray(item.contributions)) throw new Error('candidateScreening.contributions must be an array')
  const classifications = ['core_method', 'empirical_evaluation', 'benchmark_or_dataset', 'review',
    'application', 'adjacent_technology'] as const
  const contributions = item.contributions.map((entry, index) => {
    const label = `candidateScreening.contributions[${index}]`
    const contribution = record(entry, label)
    exactKeys(contribution, ['classification', 'concepts'], label)
    return { classification: oneOf(contribution.classification, classifications, `${label}.classification`),
      concepts: termConcepts(contribution.concepts, `${label}.concepts`, true) }
  })
  if (new Set(contributions.map(entry => entry.classification)).size !== contributions.length) {
    throw new Error('candidateScreening.contributions must not repeat a classification')
  }
  return { questions: questionTerms,
    methods: termConcepts(item.methods, 'candidateScreening.methods', true),
    evidence: termConcepts(item.evidence, 'candidateScreening.evidence', true),
    contributions }
}

function termConcepts(value: unknown, label: string, nonEmpty: boolean): readonly (readonly string[])[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`)
  if (nonEmpty && value.length === 0) throw new Error(`${label} must contain at least one concept`)
  return value.map((aliases, index) => nonEmptyStringArray(aliases, `${label}[${index}]`)
    .map(alias => alias.trim()))
}

function parseSearchPlan(
  value: unknown,
  questions: readonly string[],
  rounds: number,
  requireRetrieval: boolean,
  domainPlan?: DomainResearchPlan,
  fixed = false,
): readonly AcademicPlannedSearch[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error('检索方案必须包含至少一条查询，请重新整理研究计划。')
  const searches = value.map((entry, index) => {
    const item = record(entry, `searchPlan[${index}]`)
    exactKeys(item, ['query', 'purpose', 'questions', ...requireRetrieval ? ['retrieval'] : [],
      ...domainPlan === undefined ? [] : ['directionId', 'roundIndex']], `searchPlan[${index}]`)
    const linked = nonEmptyStringArray(item.questions, `searchPlan[${index}].questions`)
    if (linked.some(question => !questions.includes(question))) throw new Error('检索方案引用了计划之外的研究问题，请修正后重新审核。')
    return { query: nonEmptyString(item.query, `searchPlan[${index}].query`).trim(),
      purpose: nonEmptyString(item.purpose, `searchPlan[${index}].purpose`), questions: linked,
      ...domainPlan === undefined ? {} : { directionId: nonEmptyString(item.directionId,
        `searchPlan[${index}].directionId`), roundIndex: positiveInteger(item.roundIndex,
        `searchPlan[${index}].roundIndex`) },
      ...requireRetrieval ? { retrieval: parseRetrieval(item.retrieval, index) } : {} }
  })
  if (domainPlan !== undefined && (searches.some((search, index) => search.roundIndex === undefined
    || search.roundIndex >= rounds || (index > 0 && search.roundIndex < (searches[index - 1]?.roundIndex ?? 0)))
    || searches.some(search => searches.filter(other => other.roundIndex === search.roundIndex).length > 3)
    || searches[0]?.roundIndex !== 1
    || new Set(searches.map(search => search.roundIndex)).size !== Math.max(...searches.map(search => search.roundIndex ?? 0))
    || searches.some(search => !domainPlan.directions.some(direction => direction.directionId === search.directionId)))) {
    throw new Error('领域研究查询须按已批准方向与轮次排列，每轮最多三条，并保留补检轮次。')
  }
  if (domainPlan !== undefined && new Set(searches.map(search => search.query)).size !== searches.length) {
    throw new Error('领域研究查询不得在不同方向或轮次重复。')
  }
  // Identical expressions execute once, retaining their reviewed purposes and question links.
  const distinct = new Map<string, AcademicPlannedSearch>()
  for (const search of searches) {
    const previous = distinct.get(search.query)
    if (previous !== undefined && JSON.stringify(previous.retrieval) !== JSON.stringify(search.retrieval)) {
      throw new Error('完全相同的检索表达必须使用完全相同的检索策略，请修正后重新审核。')
    }
    distinct.set(search.query, previous === undefined ? search : { query: search.query,
      purpose: `${previous.purpose}；${search.purpose}`, questions: [...new Set([...previous.questions, ...search.questions])],
      ...search.retrieval === undefined ? {} : { retrieval: search.retrieval } })
  }
  const maximum = domainPlan === undefined ? Math.min(MAX_DRAFT_SEARCH_QUERIES, rounds)
    : Math.min(12, (rounds - 1) * 3)
  if (!fixed && distinct.size > maximum) throw new Error(`检索方案超过已批准的 ${maximum} 条查询上限，请缩小方案后重新审核。`)
  if (questions.some(question => !searches.some(search => search.questions.includes(question)))) {
    throw new Error('检索方案未覆盖全部研究问题，请补齐后重新审核。')
  }
  return [...distinct.values()]
}

function parseRetrieval(value: unknown, searchIndex: number): AcademicPlannedRetrieval {
  const label = `searchPlan[${searchIndex}].retrieval`
  const item = record(value, label)
  exactKeys(item, [
    'channels', 'academicProviders', 'verificationProviders',
    'maximumWebDiscoveryResults', 'maximumReferenceVerifications',
  ], label)
  const channels = distinctEnumArray(item.channels, RETRIEVAL_CHANNELS, `${label}.channels`, true)
  const academicProviders = distinctEnumArray(
    item.academicProviders,
    ACADEMIC_DIRECT_SEARCH_PROVIDERS,
    `${label}.academicProviders`,
    false,
  )
  const verificationProviders = distinctEnumArray(
    item.verificationProviders,
    REFERENCE_VERIFICATION_PROVIDERS,
    `${label}.verificationProviders`,
    false,
  )
  const maximumWebDiscoveryResults = boundedNonNegativeInteger(
    item.maximumWebDiscoveryResults,
    `${label}.maximumWebDiscoveryResults`,
    MAXIMUM_WEB_DISCOVERY_RESULTS,
  )
  const maximumReferenceVerifications = boundedNonNegativeInteger(
    item.maximumReferenceVerifications,
    `${label}.maximumReferenceVerifications`,
    MAXIMUM_REFERENCE_VERIFICATIONS,
  )
  const academicEnabled = channels.includes('academic')
  const webEnabled = channels.includes('web_discovery')
  if (academicEnabled !== (academicProviders.length > 0)) {
    throw new Error(`${label}.academicProviders must be non-empty exactly when the academic channel is enabled`)
  }
  if (webEnabled !== (verificationProviders.length > 0)) {
    throw new Error(`${label}.verificationProviders must be non-empty exactly when web_discovery is enabled`)
  }
  if (webEnabled !== (maximumWebDiscoveryResults > 0)) {
    throw new Error(`${label}.maximumWebDiscoveryResults must be positive exactly when web_discovery is enabled`)
  }
  if (webEnabled !== (maximumReferenceVerifications > 0)) {
    throw new Error(`${label}.maximumReferenceVerifications must be positive exactly when web_discovery is enabled`)
  }
  return { channels, academicProviders, verificationProviders,
    maximumWebDiscoveryResults, maximumReferenceVerifications }
}

function publicationWindow(value: unknown): ResearchBrief['publicationWindow'] {
  const item = record(value, 'publicationWindow')
  exactKeys(item, ['start', 'end', 'dateBasis'], 'publicationWindow')
  const start = partialDate(item.start, 'publicationWindow.start'), end = partialDate(item.end, 'publicationWindow.end')
  if (start !== null && end !== null && publicationDateBounds(start).start > publicationDateBounds(end).end) {
    throw new Error('publicationWindow.start must not follow its end')
  }
  return { start, end, dateBasis: oneOf(item.dateBasis, ['published', 'first_public_release'] as const, 'publicationWindow.dateBasis') }
}

function partialDate(value: unknown, label: string): ResearchBrief['publicationWindow']['start'] {
  if (value === null) return null
  const item = record(value, label)
  exactKeys(item, ['iso', 'precision'], label)
  const date = { iso: nonEmptyString(item.iso, `${label}.iso`),
    precision: oneOf(item.precision, ['year', 'month', 'day'] as const, `${label}.precision`) }
  if (!isValidPublicationDate(date)) throw new Error(`${label} must be a valid calendar date matching its precision`)
  return date
}

function evidenceRequirements(
  value: unknown,
  requireTarget: boolean,
  legacyTarget: number,
): ResearchBrief['evidenceRequirements'] & { readonly targetIncludedWorks: number } {
  const item = record(value, 'evidenceRequirements')
  exactKeys(item, ['minimumIncludedWorks', ...(requireTarget ? ['targetIncludedWorks'] : []),
    'minimumFulltextWorks', 'minimumEvidenceLevel', 'requireLocatableEvidence',
    'allowPreprints', 'insufficientEvidencePolicy'], 'evidenceRequirements')
  return {
    minimumIncludedWorks: nonNegativeInteger(item.minimumIncludedWorks, 'evidenceRequirements.minimumIncludedWorks'),
    targetIncludedWorks: requireTarget
      ? positiveInteger(item.targetIncludedWorks, 'evidenceRequirements.targetIncludedWorks')
      : legacyTarget,
    minimumFulltextWorks: nonNegativeInteger(item.minimumFulltextWorks, 'evidenceRequirements.minimumFulltextWorks'),
    minimumEvidenceLevel: oneOf(item.minimumEvidenceLevel, ['abstract', 'fulltext'] as const,
      'evidenceRequirements.minimumEvidenceLevel'),
    requireLocatableEvidence: booleanValue(item.requireLocatableEvidence, 'evidenceRequirements.requireLocatableEvidence'),
    allowPreprints: booleanValue(item.allowPreprints, 'evidenceRequirements.allowPreprints'),
    insufficientEvidencePolicy: oneOf(item.insufficientEvidencePolicy, ['continue_with_warning', 'stop_for_review'] as const,
      'evidenceRequirements.insufficientEvidencePolicy'),
  }
}

function reportRequirements(value: unknown): ResearchBrief['reportRequirements'] {
  const item = record(value, 'reportRequirements')
  exactKeys(item, ['language', 'targetLength', 'requiredSections', 'citationStyle', 'includeEvidenceAppendix',
    'includeMethodology', 'includeLimitations', 'includeResearchGaps'], 'reportRequirements')
  const length = record(item.targetLength, 'reportRequirements.targetLength')
  exactKeys(length, ['unit', 'minimum', 'maximum'], 'reportRequirements.targetLength')
  const minimum = nullableNonNegativeInteger(length.minimum, 'reportRequirements.targetLength.minimum')
  const maximum = nullableNonNegativeInteger(length.maximum, 'reportRequirements.targetLength.maximum')
  if (minimum !== null && maximum !== null && minimum > maximum) {
    throw new Error('reportRequirements.targetLength.minimum must not exceed maximum')
  }
  return {
    language: nonEmptyString(item.language, 'reportRequirements.language'),
    targetLength: { unit: nonEmptyString(length.unit, 'reportRequirements.targetLength.unit'), minimum, maximum },
    requiredSections: stringArray(item.requiredSections, 'reportRequirements.requiredSections'),
    citationStyle: oneOf(item.citationStyle, ['numeric', 'author_year'] as const, 'reportRequirements.citationStyle'),
    includeEvidenceAppendix: booleanValue(item.includeEvidenceAppendix, 'reportRequirements.includeEvidenceAppendix'),
    includeMethodology: booleanValue(item.includeMethodology, 'reportRequirements.includeMethodology'),
    includeLimitations: booleanValue(item.includeLimitations, 'reportRequirements.includeLimitations'),
    includeResearchGaps: booleanValue(item.includeResearchGaps, 'reportRequirements.includeResearchGaps'),
  }
}

function stopConditions(value: unknown): ResearchBrief['stopConditions'] {
  const item: Record<string, unknown> = { maximumElapsedMinutes: null, ...record(value, 'stopConditions') }
  exactKeys(item, ['maximumSearchRounds', 'maximumCandidateWorks', 'maximumIncludedWorks', 'maximumElapsedMinutes',
    'saturationRounds', 'stopWhenEvidenceRequirementsMet'], 'stopConditions')
  return {
    maximumSearchRounds: positiveInteger(item.maximumSearchRounds, 'stopConditions.maximumSearchRounds'),
    maximumCandidateWorks: positiveInteger(item.maximumCandidateWorks, 'stopConditions.maximumCandidateWorks'),
    maximumIncludedWorks: positiveInteger(item.maximumIncludedWorks, 'stopConditions.maximumIncludedWorks'),
    maximumElapsedMinutes: nullablePositiveInteger(item.maximumElapsedMinutes, 'stopConditions.maximumElapsedMinutes'),
    saturationRounds: positiveInteger(item.saturationRounds, 'stopConditions.saturationRounds'),
    stopWhenEvidenceRequirementsMet: booleanValue(item.stopWhenEvidenceRequirementsMet,
      'stopConditions.stopWhenEvidenceRequirementsMet'),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${label} must be an object`)
  return value
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], label: string): void {
  const actual = Object.keys(value)
  const missing = keys.filter(key => !(key in value))
  const unknown = actual.filter(key => !keys.includes(key))
  if (missing.length > 0 || unknown.length > 0) {
    throw new Error(`${label} has invalid fields (missing: ${missing.join(', ') || 'none'}; unknown: ${unknown.join(', ') || 'none'})`)
  }
}

function nonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${label} must be a non-empty string`)
  return value
}

function stringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`)
  return value.map((entry, index) => nonEmptyString(entry, `${label}[${index}]`))
}

function distinctEnumArray<const T extends readonly string[]>(
  value: unknown,
  choices: T,
  label: string,
  nonEmpty: boolean,
): T[number][] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`)
  const result = value.map((entry, index) => oneOf(entry, choices, `${label}[${index}]`))
  if (nonEmpty && result.length === 0) throw new Error(`${label} must contain at least one item`)
  if (new Set(result).size !== result.length) throw new Error(`${label} must not contain duplicate values`)
  return result
}

function nonEmptyStringArray(value: unknown, label: string): string[] {
  const result = stringArray(value, label)
  if (result.length === 0) throw new Error(`${label} must contain at least one item`)
  return result
}

function booleanValue(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${label} must be a boolean`)
  return value
}

function oneOf<const T extends readonly string[]>(value: unknown, choices: T, label: string): T[number] {
  if (typeof value !== 'string' || !choices.includes(value)) {
    throw new Error(`${label} must be one of ${choices.join(', ')}`)
  }
  return value
}

function nonNegativeInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`${label} must be a non-negative integer`)
  return value as number
}

function boundedNonNegativeInteger(value: unknown, label: string, maximum: number): number {
  const result = nonNegativeInteger(value, label)
  if (result > maximum) throw new Error(`${label} must not exceed ${maximum}`)
  return result
}

function positiveInteger(value: unknown, label: string): number {
  const result = nonNegativeInteger(value, label)
  if (result === 0) throw new Error(`${label} must be a positive integer`)
  return result
}

function nullableNonNegativeInteger(value: unknown, label: string): number | null {
  return value === null ? null : nonNegativeInteger(value, label)
}

function nullablePositiveInteger(value: unknown, label: string): number | null {
  return value === null ? null : positiveInteger(value, label)
}
