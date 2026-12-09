import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { fetchAcademicFullText } from '@deepseek-ai/dsh-academic-evidence'
import { createBatchResult, type ResearchBrief } from '@deepseek-ai/dsh-academic-model'
import SessionStore, { SessionSeq, type SessionEvent, type SessionEventMap } from '@deepseek-ai/dsh-session'
import type { AcademicSourceRuntime } from '@deepseek-ai/dsh-academic-source'
import type { WebRuntime } from '@deepseek-ai/dsh-web'
import { createAcademicCheckpointWriter, fixedReadingBrief, reconstructAcademicResearchRecoveryState, runResearchDraft,
  type AcademicResearchRecoveryCheckpoint, type AcademicSettlementObserver,
  type AcademicWorkflowProgressObserver } from '@deepseek-ai/dsh-academic-workflow'
import { draftFixture } from '../../workflow/tests/pipeline-fixture.ts'
import { approvedPaperAdapters, type CandidateReviewer } from '../src/search.ts'

function fixedFixture(total: number, reviewer?: CandidateReviewer, reviewBudget?: number, recoveredBrief?: ResearchBrief) {
  const { input, records, adapters } = draftFixture(total)
  const brief = recoveredBrief ?? fixedReadingBrief({ ...input.brief, stopConditions: { ...input.brief.stopConditions,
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
          metadata: { abstract: { status: 'available' as const, value: 'We evaluate a research system.' },
            keywords: { status: 'unknown' as const, reason: 'fixture' } },
          workVersion: { ...row.workVersion, externalIdentifiers: [identifier], sourceRecords: [{ provider, recordId: key }] } }
      })
    return { works: rows, providers: ['openalex', 'arxiv'], batch: createBatchResult(rows, []),
      discoveredRecords: rows.length, truncated: false, limitations: [] }
  })
  const source: Pick<AcademicSourceRuntime, 'searchProviders' | 'resolveFullText'> = { searchProviders, resolveFullText: (version) => {
    const record = version.sourceRecords[0]!
    return { urls: ['https://example.org/' + record.recordId], sourceProvider: record.provider }
  } }
  const paperAdapters = (runtime: typeof source) => approvedPaperAdapters(
    brief, searches, runtime as AcademicSourceRuntime, {} as WebRuntime,
    { initialBatchSize: 12, evidenceGapBatchSize: 4, replenishmentBatchSize: 4, minimumQuestionSupportingWorks: 2 },
    { maximumQueriesPerRound: 4, maximumAcademicResultsPerQuery: 20 },
    undefined, undefined, reviewer, undefined, reviewBudget)
  const checkpoints: AcademicResearchRecoveryCheckpoint[] = []
  const generator = adapters.generator
  const runAdapters = { ...adapters, ...paperAdapters(source),
    onProgress: vi.fn<AcademicWorkflowProgressObserver>(),
    generator: vi.fn<typeof generator>(async (...args) => {
      expect(args[0].focusQuestions).toEqual([])
      const result = await generator(...args)
      return { ...result, evidence: result.evidence.map(row => ({ ...row, questionIndexes: [] })) }
    }),
    onRecoveryCheckpoint: (c: AcademicResearchRecoveryCheckpoint) => checkpoints.push(structuredClone(c)),
    reviewCoverage: vi.fn(), assessQuestionCoverage: vi.fn(), reviewCandidates: vi.fn(), replenishCandidates: vi.fn() }
  return { input: { ...input, brief, fixedReadingList: true,
    searches: searches.map(s => ({ query: s.query, channels: s.retrieval.channels })) },
  adapters: runAdapters, searchProviders, checkpoints,
  coldAdapters: () => ({ ...runAdapters, ...paperAdapters({ ...source, resolveFullText: () => null }) }) }
}

describe('one fixed academic reading list', () => {
  it('reviews the expanded initial shortlist with twelve workers before selecting the reading order', async () => {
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
    for (const [start, end] of [[0, 12], [12, 19]] as const) {
      await vi.waitFor(() => { expect(selected).toHaveLength(end) })
      expect(active).toBe(end - start)
      for (const release of releases.slice(start, end).reverse()) release()
    }
    await pending
    expect(peak).toBe(12)
    expect(new Set(selected).size).toBe(19)
    expect(new Set(f.checkpoints[0]?.scheduledWorkVersionIds)).toEqual(new Set([...selected.slice(5, 12), ...selected.slice(14)]))
  })

  it.each([{ budget: 24, calls: 19 }, { budget: 13, calls: 16 }])(
    'keeps failed, unknown, and rejected works out and supplements a $budget-paper initial review window', async ({ budget, calls }) => {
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
      expect(roster.every(id => judgments.get(id) === 'potentially_relevant')).toBe(true)
      expect(roster).toHaveLength(12)
      expect(f.checkpoints[0]!.selectionTruncated).toBe(false)
      expect(f.searchProviders).toHaveBeenCalledTimes(4)
      expect(f.adapters.fetcher).toHaveBeenCalledTimes(12)
      expect(result.queryWorkflow?.decisions).toHaveLength(1)
    })

  it('resumes beyond the first 24 reviewed abstracts using only retained metadata and URLs', async () => {
    const reviewed = new Set<string>()
    const reviewer: CandidateReviewer = async ({ workVersionId, brief, onDispatch, abstract }) => {
      expect(abstract.status).toBe('available')
      onDispatch?.()
      reviewed.add(workVersionId)
      return { status: 'validated', screening: { schemaVersion: 2, surfaceKeywordHits: [], uncertainties: [],
        scope: { status: 'potentially_relevant', reason: 'Matches' },
        signals: [{ kind: 'question', question: brief.questions[0]! }] } }
    }
    const f = fixedFixture(32, reviewer)
    const fetch = vi.mocked(f.adapters.fetcher)
    for (let i = 0; i < 18; i++) fetch.mockRejectedValueOnce(new Error('unavailable'))
    const result = await runResearchDraft(f.input, f.adapters)
    expect(result.retrievalRun.coverageSummary.availableFulltextWorks).toBe(12)
    expect(fetch).toHaveBeenCalledTimes(30)
    expect(reviewed.size).toBe(30)
    const checkpoint = f.checkpoints.findLast(c => c.paperFailures.length > 0 &&
      c.assessments.filter(a => a.semanticReview?.status === 'validated').length === 24)!
    const retained = new Set(checkpoint.assessments.filter(a => a.semanticReview?.status === 'validated').map(a => a.academicWorkId))
    const replayReviewer = vi.fn<CandidateReviewer>(async (input, signal) => {
      expect(retained.has(input.academicWorkId)).toBe(false)
      return reviewer(input, signal)
    })
    const replay = fixedFixture(32, replayReviewer, undefined, f.input.brief)
    for (let i = checkpoint.paperFailures.length; i < 18; i++) {
      vi.mocked(replay.adapters.fetcher).mockRejectedValueOnce(new Error('unavailable'))
    }
    const resumed = await runResearchDraft({ ...f.input, recovery: checkpoint }, replay.adapters)
    expect(resumed.retrievalRun.coverageSummary.availableFulltextWorks).toBe(12)
    expect(replay.searchProviders).not.toHaveBeenCalled()
    expect(replayReviewer).toHaveBeenCalledTimes(6)
  })

  it.each([15, 12])('starts a replacement download while eleven papers are being read (review window %i)', async (window) => {
    const reviewer = vi.fn<CandidateReviewer>(async ({ brief, onDispatch }) => {
      onDispatch?.()
      return { status: 'validated', screening: { schemaVersion: 2, signals: [], surfaceKeywordHits: [], uncertainties: [],
        scope: { status: 'potentially_relevant', reason: 'The abstract describes a system evaluation.' },
        directions: [{ question: brief.questions[0]!, grade: 'direct',
          quote: { source: 'abstract', text: 'We evaluate a research system.' } }] } }
    })
    const f = fixedFixture(15, reviewer, window)
    const reviewReserve = vi.fn(f.adapters.reviewReadingReserve)
    const failLastDownload = Promise.withResolvers<undefined>()
    const finishReading = Promise.withResolvers<undefined>()
    const fetch = vi.mocked(f.adapters.fetcher)
    const fetchPaper = fetch.getMockImplementation()!
    const read = f.adapters.generator
    const readPaper = read.getMockImplementation()!
    let started = 0, active = 0, peak = 0
    fetch.mockImplementation(async (...args) => {
      peak = Math.max(peak, ++active)
      if (++started === 12) {
        await failLastDownload.promise
        active--
        throw new Error('publisher has no usable full text')
      }
      return fetchPaper(...args)
    })
    read.mockImplementation(async (...args) => {
      try { await finishReading.promise; return await readPaper(...args) }
      finally { active-- }
    })
    const pending = runResearchDraft({ ...f.input, paperConcurrency: 12 }, { ...f.adapters, reviewReadingReserve: reviewReserve })
    try {
      await vi.waitFor(() => { expect(read).toHaveBeenCalledTimes(11) })
      expect(fetch).toHaveBeenCalledTimes(12)
      expect(reviewer).toHaveBeenCalledTimes(window)
      failLastDownload.resolve(undefined)
      await vi.waitFor(() => { expect(read).toHaveBeenCalledTimes(12) })
      const replacement = f.checkpoints.find(c => c.scheduledWorkVersionIds.length === 13)!
      expect(replacement.pendingBatchIndex).toBe(1)
      expect(replacement.settlements).toHaveLength(0)
      expect(fetch.mock.calls.map(([url]) => url)).toEqual(replacement.candidates.slice(0, 13).map(c => c.urls[0]))
      expect(f.adapters.synthesize).not.toHaveBeenCalled()
    } finally {
      failLastDownload.resolve(undefined)
      finishReading.resolve(undefined)
      await pending
    }
    const result = await pending
    expect(peak).toBe(12)
    expect(active).toBe(0)
    expect(fetch).toHaveBeenCalledTimes(13)
    expect(result.retrievalRun.coverageSummary).toMatchObject({ availableFulltextWorks: 12, includedWorks: 12 })
    expect(result.queryWorkflow?.rounds).toHaveLength(1)
    expect(f.searchProviders).toHaveBeenCalledTimes(4)
    expect(reviewer).toHaveBeenCalledTimes(Math.max(window, 13))
    expect(f.adapters.replenishCandidates).not.toHaveBeenCalled()
    if (window === 12) {
      const acquiredBeforeReview = reviewReserve.mock.calls[0]![7]
      expect(new Set(acquiredBeforeReview)).toEqual(new Set(f.checkpoints[0]!.scheduledWorkVersionIds.slice(0, 11)))
      const overlap = f.checkpoints.find(c => c.scheduledWorkVersionIds.length === 13 && c.paperFailures.length === 1 && !c.papers.length)!
      const failedUrl = fetch.mock.calls[11]![0]
      fetch.mockClear()
      const replay = await runResearchDraft({ ...f.input, paperConcurrency: 12, recovery: overlap }, f.coldAdapters())
      expect(replay.retrievalRun.coverageSummary.availableFulltextWorks).toBe(12)
      expect(fetch).toHaveBeenCalledTimes(12)
      expect(fetch.mock.calls.map(([url]) => url)).not.toContain(failedUrl)
      expect(f.searchProviders).toHaveBeenCalledTimes(4)
      expect(reviewer).toHaveBeenCalledTimes(13)
    }
  })

  it('fills failed full-text slots from the ranked pool and resumes without re-fetching committed papers', async () => {
    const f = fixedFixture(17)
    const fetch = vi.mocked(f.adapters.fetcher)
    fetch.mockRejectedValueOnce(new Error('full text unavailable')).mockRejectedValueOnce(new Error('full text unavailable'))
    const result = await runResearchDraft(f.input, f.adapters)
    expect(f.searchProviders).toHaveBeenCalledTimes(4)
    expect(result.queryWorkflow?.rounds.map(r => r.roundIndex)).toEqual([1])
    const decisions = result.queryWorkflow!.decisions.filter(d => d.action === 'schedule_batch')
    expect(decisions.flatMap(d => d.workVersionIds)).toEqual(f.checkpoints[0]!.candidates.slice(0, 14).map(c => c.workVersionId))
    const roster = f.checkpoints[0]!.scheduledWorkVersionIds
    expect(new Set(roster).size).toBe(12)
    expect(f.checkpoints[0]!.papers).toEqual([])
    expect(result.retrievalRun.coverageSummary).toMatchObject({ deduplicatedWorks: 17, availableFulltextWorks: 12, includedWorks: 12 })
    expect(f.adapters.onProgress.mock.lastCall?.[0]).toMatchObject({ counts: { totalPapers: 12 },
      stages: { fulltext: { status: 'success', completedItems: 14, totalItems: 14 } } })
    expect(fetch).toHaveBeenCalledTimes(14)
    expect(new Set(fetch.mock.calls.map(([url]) => url)).size).toBe(14)
    expect(result.failures).toHaveLength(2)
    expect(f.adapters.generator).toHaveBeenCalledTimes(12)
    expect(f.adapters.synthesize).toHaveBeenCalledTimes(1)
    const material = vi.mocked(f.adapters.synthesize).mock.calls[0]![0]
    expect(material.brief.questions).toEqual([])
    expect(material.aspectCoverage).toBeUndefined()
    expect(material.analysisInput.academicWorks).toHaveLength(12)
    expect(result.report).not.toBeNull()
    const partial = f.checkpoints.find(c => c.pendingBatchIndex === 1 && c.paperFailures.length === 2 && c.papers.length === 1)!
    expect(partial.scheduledWorkVersionIds.slice(0, 12)).toEqual(roster)
    const firstUrls = fetch.mock.calls.slice(0, 3).map(([url]) => url)
    fetch.mockClear()
    const resumed = await runResearchDraft({ ...f.input, recovery: partial }, f.adapters)
    expect(fetch).toHaveBeenCalledTimes(11)
    expect(fetch.mock.calls.every(([url]) => !firstUrls.includes(url))).toBe(true)
    expect(f.searchProviders).toHaveBeenCalledTimes(4)
    expect(resumed.queryWorkflow?.settlements.map(s => s.batchIndex)).toEqual(decisions.map(d => d.batchIndex))
    expect(resumed.retrievalRun.coverageSummary.includedWorks).toBe(12)
    expect(resumed.queryWorkflow?.coverage).toBeNull()
    for (const unused of [f.adapters.reviewCoverage, f.adapters.assessQuestionCoverage, f.adapters.reviewCandidates,
      f.adapters.replenishCandidates]) expect(unused).not.toHaveBeenCalled()
  })

  it.each([0, 1])('reports the actual readable count (%i) when the single search pool is exhausted', async (remaining) => {
    const f = fixedFixture(6)
    const brief = { ...f.input.brief, stopConditions: { ...f.input.brief.stopConditions, maximumIncludedWorks: 3 } }
    for (let i = remaining; i < 6; i++) vi.mocked(f.adapters.fetcher).mockRejectedValueOnce(new Error('unavailable'))
    const result = await runResearchDraft({ ...f.input, brief }, f.adapters)
    expect(f.adapters.fetcher).toHaveBeenCalledTimes(6)
    expect(f.searchProviders).toHaveBeenCalledTimes(4)
    expect(result.retrievalRun.coverageSummary.limitations.join('\n')).toContain(`取得可用全文 ${remaining} / 3`)
    expect(f.adapters.onProgress.mock.lastCall?.[0]).toMatchObject({ counts: { totalPapers: 3 },
      stages: { fulltext: { status: remaining ? 'partial_success' : 'failed' } } })
    expect(f.adapters.synthesize).toHaveBeenCalledTimes(remaining)
    expect(result.retrievalRun.coverageSummary.includedWorks).toBe(remaining)
    expect(result.report !== null).toBe(remaining === 1)
  })

  it('replaces a custom acquisition with only references and keeps readable papers whose summary fails', async () => {
    const f = fixedFixture(6)
    const brief = { ...f.input.brief, stopConditions: { ...f.input.brief.stopConditions, maximumIncludedWorks: 3 } }
    f.adapters.generator.mockRejectedValueOnce(new Error('summary failed'))
    let first = true
    const result = await runResearchDraft({ ...f.input, brief, paperConcurrency: 3 }, {
      ...f.adapters,
      acquireFulltext: async (request, _version, fetcher, signal, observer) => {
        const parsed = await fetchAcademicFullText(request, fetcher, signal, observer)
        if (!first) return parsed
        first = false
        return { ...parsed, segments: [{ text: 'References\n[1] Smith et al.', locator: {
          kind: 'page_section', sectionTitle: 'References', pdfPage: 1 } }] }
      },
    })
    expect(f.adapters.fetcher).toHaveBeenCalledTimes(4)
    expect(f.adapters.generator).toHaveBeenCalledTimes(3)
    expect(result.retrievalRun.coverageSummary).toMatchObject({ availableFulltextWorks: 3, includedWorks: 2 })
    expect(result.queryWorkflow?.decisions.map(batch => batch.workVersionIds.length)).toEqual([3, 1])
  })

  it('restores ranked candidates, updated reviews and full-text URLs from one pool and incremental checkpoints', async () => {
    const abstracts: string[] = []
    const f = fixedFixture(9, async ({ onDispatch, abstract, brief }) => {
      onDispatch?.()
      if (abstract.status !== 'available') throw new Error('Expected saved abstract')
      abstracts.push(abstract.value)
      return { status: 'validated', screening: { schemaVersion: 2, uncertainties: [], surfaceKeywordHits: [],
        signals: [{ kind: 'question', question: brief.questions[0]! }],
        scope: { status: 'potentially_relevant', reason: 'Tested the mechanism.' } } }
    })
    const brief = { ...f.input.brief, stopConditions: { ...f.input.brief.stopConditions, maximumIncludedWorks: 3 } }
    const fetch = vi.mocked(f.adapters.fetcher)
    for (let i = 0; i < 4; i++) fetch.mockRejectedValueOnce(new Error('unavailable'))
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SessionStore)
    let session = ctx.sessions.create()
    const write = createAcademicCheckpointWriter(session)
    const recordSettlement: AcademicSettlementObserver = (fact) => {
      if (fact.kind === 'batch-decision') session.append('academic/candidate-batch-decision', fact.event)
      else session.append('academic/candidate-batch-settlement', fact.event)
    }
    const result = await runResearchDraft({ ...f.input, brief }, { ...f.adapters,
      onQueryWorkflow({ plan, sequence }) {
        if (sequence === 0) session.append('academic/search-plan', { schemaVersion: 1,
          researchBriefId: plan.researchBriefId, researchBriefVersion: plan.researchBriefVersion,
          maximumSearchRounds: plan.maximumSearchRounds, queries: plan.queries.map(q => ({ ...q,
            providers: q.kind === 'academic' ? q.providers : [], maximumResults: null, siteHost: null })) })
      },
      onRecoveryCheckpoint(checkpoint) {
        write(checkpoint)
        f.adapters.onRecoveryCheckpoint(checkpoint)
      },
      onSettlement: recordSettlement })
    expect(result.queryWorkflow?.decisions.flatMap(batch => batch.workVersionIds)).toHaveLength(7)
    const history = session.snapshotEvents()
    const bases = history.filter(e => e.type === 'academic/recovery-checkpoint')
    expect(bases).toHaveLength(1)
    const base = bases[0]!
    expect(base.data.readingReserve?.length).toBeGreaterThan(0)
    const deltas = history.filter(e => e.type === 'academic/recovery-checkpoint-delta-v1')
    expect(deltas).toHaveLength(f.checkpoints.length - 1)
    expect(deltas.length).toBeGreaterThan(1)
    const target = { ...base.data.plan, retrievalRunId: base.data.retrievalRunId }
    const decoded = deltas.map((event, i) => {
      expect(event.data.baseCheckpointSeq).toBe(base.seq)
      const serialized = JSON.stringify(event.data)
      for (const key of ['works', 'versions', 'readingReserve']) expect(serialized).not.toContain('"' + key + '":')
      const saved = reconstructAcademicResearchRecoveryState(history.filter(e => e.seq <= event.seq), target)
      expect(saved.failure).toBeNull()
      expect(saved.input?.checkpoint).toEqual(f.checkpoints[i + 1])
      return { checkpoint: saved.input!.checkpoint!, seq: event.seq }
    })
    const withoutBase = history.filter(e => e.type !== 'academic/recovery-checkpoint')
    expect(reconstructAcademicResearchRecoveryState(withoutBase, target)).toMatchObject({
      status: 'failed', failure: { code: 'candidate_state_missing' } })
    const latest = deltas.at(-1)!
    const wrongReference = history.map(e => e === latest ? { ...latest, data: { ...latest.data,
      baseCheckpointSeq: latest.seq } } : e)
    expect(reconstructAcademicResearchRecoveryState(wrongReference, target).status).toBe('failed')
    const { checkpoint, seq } = decoded.findLast(({ checkpoint: c }) => c.paperFailures.length > 0 &&
      c.assessments.filter(a => a.semanticReview?.status === 'validated').length === 6)!
    const finishedCount = checkpoint.paperFailures.length + checkpoint.papers.length
    const unfinishedUrls = fetch.mock.calls.slice(finishedCount).map(([url]) => url)
    abstracts.length = 0
    fetch.mockClear()
    for (let i = checkpoint.paperFailures.length; i < 4; i++) fetch.mockRejectedValueOnce(new Error('unavailable'))
    session = ctx.sessions.create(undefined, { seed: history.filter(e => e.seq <= seq) })
    const resumedWriter = createAcademicCheckpointWriter(session, base)
    const resumed = await runResearchDraft({ ...f.input, brief, recovery: checkpoint }, {
      ...f.coldAdapters(), onRecoveryCheckpoint: resumedWriter, onSettlement: recordSettlement })
    expect(f.searchProviders).toHaveBeenCalledTimes(4)
    expect(abstracts).toHaveLength(1)
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(unfinishedUrls)
    expect(resumed.retrievalRun.coverageSummary.availableFulltextWorks).toBe(3)
    const resumedHistory = session.snapshotEvents()
    expect(resumedHistory.filter(e => e.type === 'academic/recovery-checkpoint')).toHaveLength(1)
    const recoveredAgain = reconstructAcademicResearchRecoveryState(resumedHistory, target)
    expect(recoveredAgain.input?.checkpoint?.availableFulltextWorks).toBe(3)
  })

  it('can resume when a replacement batch event was saved immediately before its checkpoint', async () => {
    const f = fixedFixture(5, async ({ brief, onDispatch }) => {
      onDispatch?.()
      return { status: 'validated', screening: { schemaVersion: 2, uncertainties: [], surfaceKeywordHits: [],
        signals: [{ kind: 'question', question: brief.questions[0]! }],
        scope: { status: 'potentially_relevant', reason: 'Relevant methods.' } } }
    })
    const brief = { ...f.input.brief, stopConditions: { ...f.input.brief.stopConditions, maximumIncludedWorks: 2 } }
    vi.mocked(f.adapters.fetcher).mockRejectedValueOnce(new Error('unavailable'))
    const events: SessionEvent[] = []
    const append = <T extends keyof SessionEventMap>(type: T, data: SessionEventMap[T]) => {
      events.push({ type, data, seq: SessionSeq(events.length), time: events.length } as SessionEvent<T>)
    }
    await runResearchDraft({ ...f.input, brief }, { ...f.adapters,
      onSettlement: (fact) => {
        if (fact.kind === 'batch-decision') append('academic/candidate-batch-decision', fact.event)
        else append('academic/candidate-batch-settlement', fact.event)
      },
      onRecoveryCheckpoint: (c) => {
        f.adapters.onRecoveryCheckpoint(c)
        append('academic/recovery-checkpoint', structuredClone(c))
      } })
    const completed = f.checkpoints.at(-1)!
    const plan = { ...completed.plan, schemaVersion: 1 as const, queries: completed.plan.queries.map(q => ({ ...q,
      providers: q.kind === 'academic' ? q.providers : [], maximumResults: null, siteHost: null })) }
    const target = { ...plan, retrievalRunId: completed.retrievalRunId }
    const planEvent: SessionEvent<'academic/search-plan'> = { type: 'academic/search-plan', data: plan, seq: SessionSeq(0), time: 0 }
    const history: SessionEvent[] = [planEvent, ...events.map((e, i) => ({ ...e, seq: SessionSeq(i + 1), time: i + 1 }))]
    const scheduledIndex = history.findIndex(e => e.type === 'academic/candidate-batch-decision' && e.data.batchIndex === 2)
    const settledIndex = history.findIndex(e => e.type === 'academic/candidate-batch-settlement' && e.data.batchIndex === 2)
    expect(scheduledIndex).toBeGreaterThan(0)
    expect(settledIndex).toBeGreaterThan(scheduledIndex)
    const scheduled = reconstructAcademicResearchRecoveryState(history.slice(0, scheduledIndex + 1), target)
    expect(scheduled.failure).toBeNull()
    expect(scheduled.input?.checkpoint?.scheduledWorkVersionIds).toEqual(completed.scheduledWorkVersionIds)
    const finished = reconstructAcademicResearchRecoveryState(history.slice(0, settledIndex + 1), target)
    expect(finished.failure).toBeNull()
    expect(finished.input?.checkpoint).toMatchObject({
      pendingBatchIndex: null, completedBatchCount: 2, availableFulltextWorks: 2, settlements: completed.settlements })
  })
})
