import { describe, expect, it, vi } from 'vitest'
import { createBatchResult } from '@deepseek-ai/dsh-academic-model'
import type { AcademicSourceRuntime } from '@deepseek-ai/dsh-academic-source'
import type { WebRuntime } from '@deepseek-ai/dsh-web'
import { fixedReadingBrief, runResearchDraft, type AcademicResearchRecoveryCheckpoint } from '@deepseek-ai/dsh-academic-workflow'
import { draftFixture } from '../../workflow/tests/pipeline-fixture.ts'
import { approvedPaperAdapters, type CandidateReviewer } from '../src/search.ts'

function fixedFixture(total: number, reviewer?: CandidateReviewer, reviewBudget?: number) {
  const { input, records, adapters } = draftFixture(total)
  const brief = fixedReadingBrief({ ...input.brief, stopConditions: { ...input.brief.stopConditions,
    maximumCandidateWorks: 40, maximumIncludedWorks: 20 } })
  const queries = ['methods', 'systems', 'evaluation', 'experiments']
  const searches = queries.map(query => ({ query, purpose: query, questions: brief.questions,
    retrieval: { channels: ['academic'] as const, academicProviders: ['openalex', 'arxiv'] as const,
      verificationProviders: [], maximumWebDiscoveryResults: 0, maximumReferenceVerifications: 0 } }))
  const searchProviders = vi.fn<AcademicSourceRuntime['searchProviders']>(async (request) => {
    // Every query includes shared works, with the rest split across different queries and sources.
    const rows = records.filter((_, i) => i < 3 || i % queries.length === queries.indexOf(request.query))
      .map((row) => {
        const key = row.workVersion.sourceRecords[0]!.recordId
        const provider = request.query === 'methods' ? 'openalex' : 'arxiv'
        const identifier = { kind: 'doi' as const, normalizedValue: '10.1234/' + key,
          originalValue: '10.1234/' + key, sourceProvider: provider }
        return { academicWork: { ...row.academicWork, externalIdentifiers: [identifier] },
          workVersion: { ...row.workVersion, externalIdentifiers: [identifier], sourceRecords: [{ provider, recordId: key }] } }
      })
    return { works: rows, providers: ['openalex', 'arxiv'], batch: createBatchResult(rows, []),
      discoveredRecords: rows.length, truncated: false, limitations: [] }
  })
  const source: Pick<AcademicSourceRuntime, 'searchProviders' | 'resolveFullText'> = { searchProviders, resolveFullText: (version) => {
    const record = version.sourceRecords[0]!
    return { urls: ['https://example.org/' + record.recordId], sourceProvider: record.provider }
  } }
  const planned = approvedPaperAdapters(brief, searches, source as AcademicSourceRuntime, {} as WebRuntime,
    { initialBatchSize: 12, evidenceGapBatchSize: 4, replenishmentBatchSize: 4, minimumQuestionSupportingWorks: 2 },
    { maximumQueriesPerRound: 4, maximumAcademicResultsPerQuery: 20 },
    undefined, undefined, reviewer, undefined, reviewBudget)
  const checkpoints: AcademicResearchRecoveryCheckpoint[] = []
  const generator = adapters.generator
  const runAdapters = { ...adapters, ...planned,
    generator: vi.fn<typeof generator>(async (...args) => {
      expect(args[0].focusQuestions).toEqual([])
      const result = await generator(...args)
      return { ...result, evidence: result.evidence.map(row => ({ ...row, questionIndexes: [] })) }
    }),
    onRecoveryCheckpoint: (c: AcademicResearchRecoveryCheckpoint) => checkpoints.push(structuredClone(c)),
    reviewCoverage: vi.fn(), assessQuestionCoverage: vi.fn(), reviewCandidates: vi.fn(), replenishCandidates: vi.fn() }
  return { input: { ...input, brief, fixedReadingList: true,
    searches: searches.map(s => ({ query: s.query, channels: s.retrieval.channels })) },
  adapters: runAdapters, searchProviders, checkpoints }
}

describe('one fixed academic reading list', () => {
  it('reviews twelve abstracts concurrently and reviews replacements only for the remaining places', async () => {
    const selected: string[] = []
    const releases: (() => void)[] = []
    let active = 0, peak = 0
    const f = fixedFixture(19, async ({ workVersionId, title, onDispatch }) => {
      onDispatch?.()
      const index = selected.push(workVersionId) - 1
      peak = Math.max(peak, ++active)
      await new Promise<void>((resolve) => { releases.push(resolve) })
      active--
      const exclude = index < 5 || index === 12 || index === 13
      return { status: 'validated', screening: { schemaVersion: 2, signals: [], surfaceKeywordHits: [], uncertainties: [],
        scope: exclude ? { status: 'off_topic', reason: 'Different research object.', quote: { source: 'title', text: title } }
          : { status: 'potentially_relevant', reason: 'Matches the approved topic.' } } }
    })
    const pending = runResearchDraft(f.input, f.adapters)
    for (const [start, end] of [[0, 12], [12, 17], [17, 19]] as const) {
      await vi.waitFor(() => expect(selected).toHaveLength(end))
      expect(active).toBe(end - start)
      for (const release of releases.slice(start, end).reverse()) release()
    }
    await pending
    expect(peak).toBe(12)
    expect(new Set(selected).size).toBe(19)
    expect(new Set(f.checkpoints[0]?.scheduledWorkVersionIds)).toEqual(new Set([...selected.slice(5, 12), ...selected.slice(14)]))
  })

  it.each([{ budget: 24, size: 12, calls: 15 }, { budget: 13, size: 10, calls: 13 }])(
    'checks only prospective additions and freezes reviewed papers within a $budget-paper review budget', async ({ budget, size, calls }) => {
      const judgments = new Map<string, 'failed' | 'off_topic' | 'unknown' | 'potentially_relevant'>()
      const reviewer: CandidateReviewer = async ({ workVersionId, onDispatch, title, brief }) => {
        expect(judgments.has(workVersionId)).toBe(false)
        onDispatch?.()
        const count = judgments.size
        const status = count === 0 || count === 12 ? 'off_topic' : count === 1 ? 'failed'
          : count === 2 ? 'unknown' : 'potentially_relevant'
        judgments.set(workVersionId, status)
        if (status === 'failed') return { status: 'failed', code: 'CANDIDATE_REVIEW_CALL_FAILED' }
        return { status: 'validated', screening: { schemaVersion: 2, surfaceKeywordHits: [], uncertainties: [],
          scope: status === 'off_topic' ? { status, reason: 'Different research object.', quote: { source: 'title', text: title } }
            : { status, reason: 'Mechanism or evaluation needs full text.' },
          signals: status === 'potentially_relevant' ? [{ kind: 'question', question: brief.questions[0]! }] : [] } }
      }
      const f = fixedFixture(19, reviewer, budget)
      const result = await runResearchDraft(f.input, f.adapters)
      expect(judgments.size).toBe(calls)
      const roster = f.checkpoints[0]!.scheduledWorkVersionIds
      const eligible = [...judgments].filter(([, scope]) => scope === 'potentially_relevant' || scope === 'unknown')
      expect(new Set(roster)).toEqual(new Set(eligible.map(([id]) => id)))
      expect(roster).toHaveLength(size)
      expect(f.searchProviders).toHaveBeenCalledTimes(4)
      expect(f.adapters.fetcher).toHaveBeenCalledTimes(size)
      expect(result.queryWorkflow?.decisions).toHaveLength(1)
    })

  it('pools four queries, freezes twelve works and keeps failed downloads out of synthesis and recovery', async () => {
    const f = fixedFixture(17)
    const fetch = vi.mocked(f.adapters.fetcher)
    fetch.mockRejectedValueOnce(new Error('full text unavailable')).mockRejectedValueOnce(new Error('full text unavailable'))
    const result = await runResearchDraft(f.input, f.adapters)
    expect(f.searchProviders).toHaveBeenCalledTimes(4)
    expect(result.queryWorkflow?.rounds.map(r => r.roundIndex)).toEqual([1])
    expect(result.queryWorkflow?.decisions).toHaveLength(1)
    const roster = f.checkpoints[0]!.scheduledWorkVersionIds
    expect(new Set(roster).size).toBe(12)
    expect(f.checkpoints[0]!.papers).toEqual([])
    expect(result.retrievalRun.coverageSummary).toMatchObject({ deduplicatedWorks: 17, includedWorks: 10 })
    expect(fetch).toHaveBeenCalledTimes(12)
    expect(new Set(fetch.mock.calls.map(([url]) => url)).size).toBe(12)
    expect(result.failures).toHaveLength(2)
    expect(f.adapters.generator).toHaveBeenCalledTimes(10)
    expect(f.adapters.synthesize).toHaveBeenCalledTimes(1)
    const material = vi.mocked(f.adapters.synthesize).mock.calls[0]![0]
    expect(material.brief.questions).toEqual([])
    expect(material.aspectCoverage).toBeUndefined()
    expect(material.analysisInput.academicWorks).toHaveLength(10)
    expect(result.report).not.toBeNull()
    const partial = f.checkpoints.find(c => c.pendingBatchIndex === 1 && c.paperFailures.length === 2 && c.papers.length === 1)!
    expect(partial.scheduledWorkVersionIds).toEqual(roster)
    const firstUrls = fetch.mock.calls.slice(0, 3).map(([url]) => url)
    fetch.mockClear()
    const resumed = await runResearchDraft({ ...f.input, recovery: partial }, f.adapters)
    expect(fetch).toHaveBeenCalledTimes(9)
    expect(fetch.mock.calls.every(([url]) => !firstUrls.includes(url))).toBe(true)
    expect(f.searchProviders).toHaveBeenCalledTimes(4)
    expect(resumed.queryWorkflow?.settlements).toHaveLength(1)
    expect(resumed.retrievalRun.coverageSummary.includedWorks).toBe(10)
    expect(resumed.queryWorkflow?.coverage).toBeNull()
    for (const unused of [f.adapters.reviewCoverage, f.adapters.assessQuestionCoverage, f.adapters.reviewCandidates,
      f.adapters.replenishCandidates]) expect(unused).not.toHaveBeenCalled()
  })

  it.each([0, 1])('uses the actual usable paper count (%i) without filling a smaller approved list', async (remaining) => {
    const f = fixedFixture(6)
    const brief = { ...f.input.brief, stopConditions: { ...f.input.brief.stopConditions, maximumIncludedWorks: 3 } }
    for (let i = remaining; i < 3; i++) vi.mocked(f.adapters.fetcher).mockRejectedValueOnce(new Error('unavailable'))
    const result = await runResearchDraft({ ...f.input, brief }, f.adapters)
    expect(f.adapters.fetcher).toHaveBeenCalledTimes(3)
    expect(f.adapters.synthesize).toHaveBeenCalledTimes(remaining)
    expect(result.retrievalRun.coverageSummary.includedWorks).toBe(remaining)
    expect(result.report !== null).toBe(remaining === 1)
  })
})
