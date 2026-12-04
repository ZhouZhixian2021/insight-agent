/** Approved queries share one discovery pool and a target number of readable papers. */
import type { ResearchBrief } from '@deepseek-ai/dsh-academic-model'
import type { AcademicResearchRecoveryCheckpoint } from './recovery-checkpoint.ts'
import type { CandidateScheduling, SelectedPaper } from './pipeline-types.ts'

/** Upper bound on the number of distinct papers with usable full text. */
export const MAX_READING_LIST_PAPERS = 12
/** Persisted reason shared by first-choice and replacement batches in a single search round. */
export const FIXED_READING_LIST = 'fixed_reading_list'

/** Prepare the execution limits for a fresh investigation, leaving the saved approval intact.
 * @param brief Approved topic, screening rules and candidate budget.
 * @returns Single-round limits and a full-text evidence requirement for the papers actually read.
 */
export function fixedReadingBrief(brief: ResearchBrief): ResearchBrief {
  const { coverageRequirements: _coverage, domainResearchPlan: _directions, ...scope } = brief
  const maximum = Math.min(MAX_READING_LIST_PAPERS, brief.stopConditions.maximumCandidateWorks,
    brief.stopConditions.maximumIncludedWorks)
  return { ...scope, stopConditions: { ...brief.stopConditions, maximumSearchRounds: 1,
    maximumIncludedWorks: maximum, stopWhenEvidenceRequirementsMet: false },
  evidenceRequirements: { ...brief.evidenceRequirements, minimumIncludedWorks: 1, minimumFulltextWorks: 1,
    minimumEvidenceLevel: 'fulltext', requireLocatableEvidence: true,
    insufficientEvidencePolicy: 'continue_with_warning', targetIncludedWorks: maximum } }
}

/** Identify the reading strategy persisted with an interrupted run.
 * @param checkpoint Most recent committed paper outcomes.
 * @returns True for runs that committed a fixed reading list (including an empty list).
 */
export function hasFixedReadingList(checkpoint: AcademicResearchRecoveryCheckpoint): boolean {
  return checkpoint.decisions.some(decision => decision.reason === FIXED_READING_LIST)
}

/** Limit ranked, resolvable works after pooled metadata screening. Confirmed matches precede undecided ones.
 * @param papers Eligible candidates in rank order, one selected version per work.
 * @param scheduling Recorded ranking and optional metadata exploration budget.
 * @param limit Approved maximum number of attempted works.
 * @returns The only papers that may be read in this run.
 */
export function selectReadingList(papers: readonly SelectedPaper[], scheduling: CandidateScheduling | undefined,
  limit: number): SelectedPaper[] {
  const maximum = Math.min(limit, MAX_READING_LIST_PAPERS, scheduling?.policy.fulltext?.maximumWorks ?? limit)
  if (!scheduling) return papers.slice(0, maximum)
  const reviews = new Map(scheduling.assessments.map(a => [a.academicWorkId, a.semanticReview]))
  const versions = new Map(scheduling.ranking.evaluations.map(v => [v.workVersionId, v.academicWorkId]))
  const confirmed: SelectedPaper[] = [], uncertain: SelectedPaper[] = []
  for (const paper of papers) {
    const work = versions.get(paper.workVersionId)
    const review = work === undefined ? undefined : reviews.get(work)
    if (review?.status === 'validated' && review.scope === 'off_topic') continue
    if (review?.status === 'validated' && review.scope === 'potentially_relevant') confirmed.push(paper)
    else uncertain.push(paper)
  }
  return [...confirmed, ...uncertain.slice(0, scheduling.policy.fulltext?.maximumUncertainWorks)].slice(0, maximum)
}
