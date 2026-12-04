/** Content-based shortlisting and direction-aware selection for a bounded scholarly reading list. */
import type { AcademicCandidateEvaluation, AcademicWorkId, CandidateAssessment,
  HybridSearchPlan, WorkVersionId } from '@deepseek-ai/dsh-academic-model'
import type { CandidateScreeningCriteria } from './assess.ts'

/** Approved question concepts and the publication titles bound to the original lexical ranking. */
export interface ReadingReviewCriteria {
  readonly target: number
  readonly titles: ReadonlyMap<AcademicWorkId, string>
  readonly directions: CandidateScreeningCriteria['questions']
  /** Direction counts from papers whose full text has already been obtained during replacement. */
  readonly obtainedDirections?: ReadonlyMap<string, number>
}

interface ReadingCandidate {
  readonly evaluation: AcademicCandidateEvaluation
  readonly assessment: CandidateAssessment
}

function normalize(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[-‐‑–—]/gu, ' ').replace(/\s+/gu, ' ').trim()
}

function termPattern(term: string): RegExp {
  const text = normalize(term).replace(/[.*+?^$\x7b\x7d()|[\]\\]/gu, '\\$&')
  return /\p{Script=Han}/u.test(text) ? new RegExp(text, 'u')
    : new RegExp('(?<![\\p{L}\\p{N}])' + text + '(?![\\p{L}\\p{N}])', 'u')
}

function directionRanks(candidates: readonly ReadingCandidate[], plan: HybridSearchPlan, criteria: ReadingReviewCriteria) {
  const documents = candidates.map((candidate) => {
    const title = normalize(criteria.titles.get(candidate.evaluation.academicWorkId) ?? '')
    const abstract = candidate.assessment.abstract
    const sentences = abstract.status === 'available' ? abstract.value.split(/[。！？!?]|\.\s+|\n/u).map(normalize) : []
    return { candidate, title, sentences }
  })
  const ordered = [...criteria.directions].sort((a, b) =>
    (criteria.obtainedDirections?.get(a.question) ?? 0) - (criteria.obtainedDirections?.get(b.question) ?? 0))
  return ordered.map(({ question, concepts }) => {
    const linked = plan.queries.filter(q => q.questions.includes(question))
    const exclusive = linked.filter(q => q.questions.length === 1)
    const termLists = (exclusive.length ? exclusive : linked).map(q => normalize(q.expression)
      .split(/\s+/u).filter(t => t.length > 1 && !['and', 'of', 'the', 'for', 'with', 'in', 'on', 'to'].includes(t)))
    const terms = [...new Set(termLists.flat())]
    const common = termLists.length > 1 ? terms.filter(t => termLists.every(list => list.includes(t))).map(termPattern) : []
    const aliases = concepts.map(group => group.map(termPattern))
    const queryTerms = terms.map(termPattern)
    const otherDirections = criteria.directions.filter(d => d.question !== question)
    // A combined direction can explicitly name concepts from two distinct approved directions.
    const otherAliases = otherDirections.map(d => new Set(d.concepts.flat().map(normalize)))
    const shared = otherAliases.map(others => concepts.flat().map(normalize).filter(t =>
      others.has(t) && otherAliases.filter(group => group.has(t)).length === 1).map(termPattern)).filter(arr => arr.length)
    const groups = (text: string) => aliases.filter(group => group.some(alias => alias.test(text))).length
    const rows = documents.map(({ candidate, title, sentences }) => {
      const titleGroups = groups(title), titleTerms = queryTerms.filter(t => t.test(title)).length
      const whole = [title, ...sentences].join(' ')
      const anchors = common.filter(t => t.test(whole)).length
      const cross = shared.length > 1 && [title, ...sentences].some(text =>
        shared.filter(other => other.some(t => t.test(text))).length >= 2)
      const sentenceGroups = sentences.reduce((best, sentence) => Math.max(best, groups(sentence)), 0)
      const sentenceTerms = sentences.reduce((best, sentence) =>
        Math.max(best, queryTerms.filter(t => t.test(sentence)).length), 0)
      return { candidate, titleGroups, titleTerms, sentenceTerms, anchors, cross,
        combination: Math.max(titleGroups, sentenceGroups) }
    })
    return rows.filter(r => r.combination > 0 || Math.max(r.titleTerms, r.sentenceTerms) >= 2)
      .sort((a, b) => Number(b.cross) - Number(a.cross) || b.anchors - a.anchors
        || b.combination - a.combination || b.titleGroups - a.titleGroups
        || b.titleTerms - a.titleTerms || b.sentenceTerms - a.sentenceTerms)
      .map(r => r.candidate)
  })
}

/**
 * Keep the lexical leaders and cutoff neighbors, then nominate approved direction combinations from the whole pool.
 * @param candidates Eligible works in stable pre-review lexical order, all with abstracts.
 * @param plan Approved query expressions used when reviewed phrases are sparse.
 * @param criteria Review target, titles and multilingual research-object concepts.
 * @param size Number of abstracts to review in this window.
 * @returns Ordered unique candidates and the reason each entered this shortlist.
 */
export function readingReviewShortlist(candidates: readonly ReadingCandidate[], plan: HybridSearchPlan,
  criteria: ReadingReviewCriteria, size: number) {
  type Reason = 'lexical_fill' | 'question_coverage'
  const chosen = new Map<AcademicWorkId, Reason>()
  const target = Math.min(size, criteria.target)
  // For 12 reads and a 24-abstract window: 12 leaders, 4 near the cutoff, 8 content nominations.
  const lexicalCount = criteria.obtainedDirections ? Math.floor(size / 3) : target + Math.ceil((size - target) / 3)
  for (const item of candidates.slice(0, lexicalCount)) chosen.set(item.evaluation.academicWorkId, 'lexical_fill')
  if (chosen.size < Math.min(size, candidates.length)) {
    const queues = directionRanks(candidates, plan, criteria)
    for (let before = -1; before !== chosen.size && chosen.size < size;) {
      before = chosen.size
      for (const queue of queues) {
        const next = queue.find(item => !chosen.has(item.evaluation.academicWorkId))
        if (next) chosen.set(next.evaluation.academicWorkId, 'question_coverage')
        if (chosen.size === size) break
      }
    }
  }
  for (const item of candidates) {
    if (chosen.size >= size) break
    if (!chosen.has(item.evaluation.academicWorkId)) chosen.set(item.evaluation.academicWorkId, 'lexical_fill')
  }
  return chosen
}

/**
 * Rank reviewed candidates by confirmed directions, discounting overlap after each selection.
 * A partially supported question breaks ties. Failed, off-topic and unreviewed records stay out.
 * @param assessments Latest per-work scholarly metadata judgments.
 * @param order Approved resolvable version identities in pre-review lexical order for the final tiebreak.
 * @param evaluations Canonical mapping between scored versions and reviewed works.
 * @param obtainedDirections Counts of previously acquired papers directly supporting each question.
 * @returns All admissible versions in reading and replacement order.
 */
export function rankReviewedReadingCandidates(assessments: readonly CandidateAssessment[], order: readonly WorkVersionId[],
  evaluations: readonly AcademicCandidateEvaluation[], obtainedDirections?: ReadonlyMap<string, number>): WorkVersionId[] {
  const byWork = new Map(assessments.map(item => [item.academicWorkId, item]))
  const byVersion = new Map(evaluations.map(item => [item.workVersionId, item]))
  const remaining = order.flatMap((id) => {
    const ev = byVersion.get(id), a = ev && byWork.get(ev.academicWorkId)
    if (!a || ev?.hardFilter.status !== 'eligible' || ev.fulltextAvailability.status !== 'resolvable'
      || a.abstract.status !== 'available' || a.semanticReview?.status !== 'validated'
      || a.semanticReview.scope !== 'potentially_relevant') return []
    const directions = a.screening?.directions
    const direct = directions ? directions.filter(d => d.grade === 'direct').map(d => d.question) : a.matchedQuestions
    const partial = directions?.filter(d => d.grade === 'partial').length ?? 0
    if (directions && !direct.length && !partial) return []
    return [{ id, direct, partial }]
  })
  const counts = new Map(obtainedDirections), result: WorkVersionId[] = []
  for (let pick = remaining[0]; pick; pick = remaining[0]) {
    const gain = (qs: readonly string[]) => qs.reduce((sum, q) => sum + 1 / (1 + (counts.get(q) ?? 0)), 0)
    let best = 0, highest = -1
    for (const [i, entry] of remaining.entries()) {
      const score = gain(entry.direct)
      if (score > highest || (score === highest && entry.partial > pick.partial)) {
        best = i
        pick = entry
        highest = score
      }
    }
    remaining.splice(best, 1)
    result.push(pick.id)
    for (const q of pick.direct) counts.set(q, (counts.get(q) ?? 0) + 1)
  }
  return result
}
