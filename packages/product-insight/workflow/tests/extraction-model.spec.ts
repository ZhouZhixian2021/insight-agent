import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session'
import { createCandidatePageId, createProductId, createProductPlanId, createProductQuestionId, createSourceSnapshotId, type CandidatePage, type ProductPlan } from '@deepseek-ai/dsh-product-insight-model'
import type { ProductEvidenceDraft } from '@deepseek-ai/dsh-product-insight-source'
import { afterEach, expect, it, vi } from 'vitest'
import { pageSummaryModel, proposeEvidence } from '../src/session-tool.ts'
import { readReviewedProductPage, PAGE_REVIEW_INSTRUCTION } from '../src/page-summary.ts'

type Responses = readonly string[] | ((options: GenerateOptions) => Promise<string>)

class Adapter extends LlmAdapter {
  readonly calls: GenerateOptions[] = []
  constructor(readonly outputs: Responses) { super() }
  override resolveModel(provider: string, model: string) {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 100000 } })
  }
  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const index = this.calls.length
    this.calls.push(options)
    const text = typeof this.outputs === 'function' ? await this.outputs(options) : this.outputs[index]
    if (text === undefined) throw new Error('Unexpected additional extraction call')
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

const roots: Context[] = []
afterEach(async () => { for (const ctx of roots.splice(0)) await ctx.fiber.dispose() })
const text = 'Enterprise supports offline use. Basic costs $10.'
const good = { verbatimExcerpt: 'Enterprise supports offline use.', sourcedStatement: 'Enterprise supports offline use.', questionIds: ['Q1'] }
const bad = { verbatimExcerpt: 'Basic costs $10.', questionIds: ['Q2'] }
const corrected = { ...bad, sourcedStatement: 'Basic costs $10.', repairIndex: 1 }

it('keeps agenda selections as reading leads while the reviewer checks what was actually scheduled', async () => {
  const f = await fixture([])
  const conference = { edition: '2024', agendaUrl: f.page.url }
  const plan: ProductPlan = { schemaVersion: 1, version: 1, productId: f.page.productId, planId: f.page.planId,
    scope: '大会复盘', questions: f.questions, conference, approval: { status: 'approved', approvedPlanVersion: 1,
      reviewedBy: 'user', reviewedAt: f.page.discoveredAt, comment: null } }
  const link = { kind: 'document' as const, label: '编译器分会场', url: f.page.url + '/compiler', context: '本届议程' }
  const snapshot = { schemaVersion: 1, status: 'available', observedAt: f.page.discoveredAt, candidatePageId: f.page.candidatePageId,
    sourceSnapshotId: createSourceSnapshotId(), contentHash: 'edition-agenda', contentRef: 'edition-agenda', materialLinks: [link] } as const
  const note = await readReviewedProductPage(f.page, snapshot, 'Schedule: compiler session.', plan, async (phase, system, user, accept) => {
    expect(JSON.parse(user)).toMatchObject({ conference })
    if (phase === 'reading') {
      expect(system).toContain('各主线的代表场次')
      return accept(JSON.stringify({ paragraphs: ['【本届原始材料】讲者展示了新编译器。'],
        followUpLinks: [{ id: 'L1', reason: '核实编译器分会场的讲稿', questionRefs: ['Q2', 'Q0', 'Q3', 'Q2', 1, 'Q1'] }] }))
    }
    expect(system).toContain('标记遗漏或归类错误')
    return accept(JSON.stringify({ checked: [1], edits: [{ paragraph: 1, replacement: '【本届议程】安排了编译器分会场。',
      reason: '日程只列出场次，不足以核对演讲。', anchors: [['P1', 'compiler session']] }] }))
  })
  expect(note.paragraphs).toEqual(['【本届议程】安排了编译器分会场。'])
  expect(note.followUpLinks?.map(item => item.url)).toEqual([link.url])
  expect(note.followUpLinks?.[0]?.questionRefs).toEqual(['Q2', 'Q1'])
})

async function fixture(outputs: Responses) {
  const ctx = new Context(); roots.push(ctx)
  await ctx.plugin(SessionStore); await ctx.plugin(LlmRuntime)
  const adapter = new Adapter(outputs); ctx.llm.registerAdapter(['fixture'], adapter)
  const session = ctx.sessions.create()
  const questions = [{ questionId: createProductQuestionId(), text: 'How is it deployed?' }, { questionId: createProductQuestionId(), text: 'What does it cost?' }]
  const page: CandidatePage = { schemaVersion: 1, candidatePageId: createCandidatePageId(),
    planId: createProductPlanId(), productId: createProductId(),
    url: 'https://example.test/product', sourceType: 'official_product_page', discoveredAt: '2026-11-17T00:00:00Z', questionIds: questions.map(q => q.questionId),
    screening: { status: 'selected', reason: 'Fixture', screenedAt: '2026-11-17T00:00:00Z' } }
  const cache = new Map<string, { pageId: string; drafts: readonly ProductEvidenceDraft[] }>()
  const run = (candidate = page, body = text) => proposeEvidence(ctx, session, { provider: 'fixture', model: 'fixture' }, candidate,
    body, questions, async () => {}, session.snapshotEvents(), undefined, { start: 0, end: body.length, text: body }, undefined, cache)
  return { ctx, session, questions, page, adapter, run }
}

it('pairs interleaved full-page reviews with their own drafts and replays both requests from Session', async () => {
  const releaseFirst = Promise.withResolvers<undefined>()
  const releaseOthers = Promise.withResolvers<undefined>()
  let activeReviews = 0
  const f = await fixture(async (options) => {
    const block = options.messages[0]?.content[0]
    if (block?.type !== 'text') throw new Error('Expected a complete text input')
    const input = JSON.parse(block.text) as {
      pageText?: string
      passages?: Record<string, string>
      paragraphs?: { id: number; text: string }[]
    }
    const body = input.pageText ?? Object.values(input.passages!).join('')
    const name = body.split(' ')[0]!
    if (options.system !== PAGE_REVIEW_INSTRUCTION) return '仅 ' + name + ' supports export.'
    expect(input.paragraphs).toEqual([{ id: 1, text: '仅 ' + name + ' supports export.' }])
    activeReviews++
    await (name === 'First' ? releaseFirst : releaseOthers).promise
    return JSON.stringify({ checked: [1], edits: [{ paragraph: 1, replacement: body, reason: 'The text does not exclude others.',
      anchors: [{ id: 'P1', phrase: 'supports export' }] }] })
  })
  const plan: ProductPlan = { schemaVersion: 1, version: 1, productId: f.page.productId, planId: f.page.planId,
    scope: 'Export behavior', questions: f.questions, approval: { status: 'approved', approvedPlanVersion: 1,
      reviewedBy: 'user', reviewedAt: f.page.discoveredAt, comment: null } }
  const pages = ['First', 'Second', 'Third'].map((name) => {
    const body = name + ' supports export.'
    const page = { ...f.page, candidatePageId: createCandidatePageId(), url: f.page.url + '/' + name }
    const snapshot = { schemaVersion: 1, status: 'available', observedAt: page.discoveredAt, candidatePageId: page.candidatePageId,
      sourceSnapshotId: createSourceSnapshotId(), contentHash: name, contentRef: name } as const
    return () => readReviewedProductPage(page, snapshot, body, plan, pageSummaryModel(f.ctx, f.session,
      { provider: 'fixture', model: 'fixture', maxTokens: 100000 }, plan.planId, page.candidatePageId, name, f.session.snapshotEvents(), async () => {}))
  })
  const running = pages.map(run => run())
  const settled = Promise.allSettled(running)
  try {
    await vi.waitFor(() => { expect(activeReviews).toBe(3) })
    releaseOthers.resolve(undefined)
    await Promise.all(running.slice(1))
  } finally {
    releaseOthers.resolve(undefined)
    releaseFirst.resolve(undefined)
    await settled
  }
  const notes = await Promise.all(running)
  expect(notes.map(note => note.paragraphs)).toEqual([['First supports export.'], ['Second supports export.'], ['Third supports export.']])
  expect(await Promise.all(pages.map(run => run()))).toEqual(notes)
  expect(f.adapter.calls).toHaveLength(6)
  const events = f.session.snapshotEvents()
  const results = events.filter(event => event.type === 'product/page-summary-result-v1')
  expect(results).toHaveLength(6)
  for (const result of results) {
    expect(events.find(request => request.seq === result.data.requestSeq)).toMatchObject({ type: 'product/page-summary-request-v1',
      data: { candidatePageId: result.data.candidatePageId, phase: result.data.phase } })
    const request = events.find(event => event.seq === result.data.requestSeq)
    expect(request?.type === 'product/page-summary-request-v1' && typeof request.data.maxTokens).toBe('number')
  }
  expect(results.filter(r => r.data.phase === 'review').at(-1)?.data.candidatePageId).toBe(notes[0]?.candidatePageId)
  expect(results.map(r => r.data.phase + '/' + r.data.status).join(' ')).toMatchInlineSnapshot(
    '"reading/completed reading/completed reading/completed review/completed review/completed review/completed"')
})

it('selects observed primary materials in the page reading and never follows a second hop', async () => {
  const f = await fixture([])
  const plan: ProductPlan = { schemaVersion: 1, version: 1, productId: f.page.productId, planId: f.page.planId,
    scope: 'Compare the experiment designs', questions: f.questions, approval: { status: 'approved', approvedPlanVersion: 1,
      reviewedBy: 'user', reviewedAt: f.page.discoveredAt, comment: null } }
  const links = Array.from({ length: 5 }, (_, index) => ({ url: `https://team.example/experiment/${index}`,
    kind: 'document' as const, label: `Setup ${index}`, context: 'Team experiment report' }))
  const snapshot = { schemaVersion: 1, status: 'available', observedAt: f.page.discoveredAt, candidatePageId: f.page.candidatePageId,
    sourceSnapshotId: createSourceSnapshotId(), contentHash: 'hash', contentRef: 'stored', materialLinks: links } as const
  const selected = links.map((link, index) => ({ id: `L${index + 1}`, reason: 'Check ' + link.label }))
  const run = (candidate: CandidatePage) => readReviewedProductPage(
    candidate, snapshot, text, plan, async (phase, _system, user, accept) => {
      const input = JSON.parse(user) as { linkedMaterials?: unknown }
      if (phase === 'review') {
        expect(input).not.toHaveProperty('linkedMaterials')
        return accept(JSON.stringify({ checked: [1], edits: [] }))
      }
      if (candidate.discoveryChannel === 'material-link') expect(input).not.toHaveProperty('linkedMaterials')
      else expect(input.linkedMaterials).toEqual(links.map((link, index) => ({ id: selected[index]!.id, ...link })))
      return accept(JSON.stringify({ paragraphs: candidate.discoveryChannel === 'material-link' ? [text] : [],
        followUpLinks: [...selected, selected[0], { id: 'L400', reason: 'Missing' },
          { url: 'https://invented.example', reason: 'Invented' }] }))
    })
  expect(await run(f.page)).toMatchObject({ paragraphs: [], followUpLinks: links.map((link, index) => ({
    url: link.url, reason: selected[index]!.reason,
  })) })
  const child = await run({ ...f.page, discoveryChannel: 'material-link' })
  expect(child.paragraphs).toEqual([text])
  expect(child).not.toHaveProperty('followUpLinks')
})

it('replays settled paragraph decisions across an interrupted repair and accepts a grounded second repair', async () => {
  const f = await fixture(['Enterprise only.\n\nBasic costs $10.', JSON.stringify({ checked: [1, 2],
    edits: [{ paragraph: 1, replacement: 'Enterprise supports offline use.', reason: 'Scope', anchors: [{ id: 'P1', phrase: 'investigation scope' }] }] }),
  '{', JSON.stringify({ checked: [1], edits: [{ paragraph: 1, replacement: 'Enterprise supports offline use.',
    reason: 'Source names the edition.', anchors: [{ id: 'P1', phrase: 'Enterprise supports offline' }] }] })])
  const plan: ProductPlan = { schemaVersion: 1, version: 1, productId: f.page.productId, planId: f.page.planId,
    scope: 'investigation scope', questions: f.questions, approval: { status: 'approved', approvedPlanVersion: 1,
      reviewedBy: 'user', reviewedAt: f.page.discoveredAt, comment: null } }
  const snapshot = { schemaVersion: 1, status: 'available', observedAt: f.page.discoveredAt, candidatePageId: f.page.candidatePageId,
    sourceSnapshotId: createSourceSnapshotId(), contentHash: 'same-source', contentRef: 'page' } as const
  const run = (signal?: AbortSignal, persist = async () => {}) => readReviewedProductPage(f.page, snapshot, text, plan,
    pageSummaryModel(f.ctx, f.session, { provider: 'fixture', model: 'fixture' }, plan.planId, f.page.candidatePageId,
      snapshot.contentHash, f.session.snapshotEvents(), persist, signal), signal)
  const stop = new AbortController()
  await expect(run(stop.signal, async () => {
    const last = f.session.snapshotEvents().at(-1)
    if (last?.type === 'product/page-summary-result-v1' && last.data.invalidReview) stop.abort(new Error('Interrupted after first review'))
  })).rejects.toThrow('Interrupted')
  expect(f.adapter.calls).toHaveLength(2)
  const page = await run()
  expect(page.paragraphs).toEqual(['Enterprise supports offline use.', 'Basic costs $10.'])
  expect(page.partialReview).toBeUndefined()
  expect(await run()).toEqual(page)
  expect(f.adapter.calls).toHaveLength(4)
  const attempts = f.session.snapshotEvents().filter(e => e.type === 'product/page-summary-request-v1' && e.data.phase === 'review')
  const first = attempts[0]
  expect(first?.type === 'product/page-summary-request-v1' && first.data.system).toMatchSnapshot('full-page review using numbered source passages')
  expect(attempts.map((e) => {
    if (e.type !== 'product/page-summary-request-v1') throw new Error('Expected a review request')
    const request = JSON.parse(e.data.user) as { paragraphs: { id: number }[] }
    return request.paragraphs.map(p => p.id)
  })).toEqual([[1, 2], [1], [1]])
})

it('repairs only invalid siblings and persists short-ID requests and full-ID drafts', async () => {
  const f = await fixture([JSON.stringify([good, bad]), JSON.stringify([corrected])])
  const drafts = await f.run()
  expect(drafts).toEqual([{ ...good, questionIds: [f.questions[0]!.questionId] },
    { verbatimExcerpt: bad.verbatimExcerpt, sourcedStatement: corrected.sourcedStatement, questionIds: [f.questions[1]!.questionId] }])
  const requests = f.session.snapshotEvents().filter(e => e.type === 'product/model-request-v1')
  expect(requests).toHaveLength(2)
  const first: unknown = JSON.parse(requests[0]!.data.user)
  const second: unknown = JSON.parse(requests[1]!.data.user)
  expect(first).toMatchObject({ pageText: text, questions: [{ questionId: 'Q1' }, { questionId: 'Q2' }] })
  expect(second).toMatchObject({ repair: [{ repairIndex: 1, reason: 'missing_statement', draft: bad }] })
  expect(f.session.snapshotEvents().filter(e => e.type === 'product/extraction-inspection-v1').map(e => ({
    kind: e.data.kind, accepted: e.data.accepted, issues: e.data.issues, error: e.data.error,
  }))).toMatchSnapshot()
})

it('keeps valid siblings when the targeted repair fails and does not split or re-extract them', async () => {
  const f = await fixture([JSON.stringify([good, bad]), '[{'])
  const drafts = await f.run()
  expect(drafts).toHaveLength(1)
  expect(drafts[0]?.verbatimExcerpt).toBe(good.verbatimExcerpt)
  expect(f.adapter.calls).toHaveLength(2)
  expect(f.session.snapshotEvents().some(e => e.type === 'product/extraction-inspection-v1' && e.data.kind === 'repair' && e.data.error !== null)).toBe(true)
})

it('reuses exact same-site text but records the new source and rereads changed text', async () => {
  const f = await fixture(['```json\n' + JSON.stringify([good]) + '\n```', JSON.stringify([good])])
  const first = await f.run()
  const duplicate = { ...f.page, candidatePageId: createCandidatePageId(), url: 'https://example.test/duplicate' }
  expect(await f.run(duplicate)).toEqual(first)
  expect(f.adapter.calls).toHaveLength(1)
  expect(f.session.snapshotEvents().find(e => e.type === 'product/extraction-inspection-v1' && e.data.kind === 'reuse')?.data)
    .toMatchObject({ candidatePageId: duplicate.candidatePageId, reusedFrom: f.page.candidatePageId })
  await f.run({ ...duplicate, candidatePageId: createCandidatePageId() }, text + ' Available in the US only.')
  expect(f.adapter.calls).toHaveLength(2)
})
