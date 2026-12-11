import { Context } from '@deepseek-ai/cordis'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { createCandidatePageId, createProductId, createProductPlanId, createSourceSnapshotId, type CandidatePage, type ProductPlan } from '@deepseek-ai/dsh-product-insight-model'
import { fetchProductImage, type ProductPageImage } from '@deepseek-ai/dsh-product-insight-source'
import SessionStore from '@deepseek-ai/dsh-session'
import { afterEach, expect, it, vi } from 'vitest'
import { collectProductImages } from '../src/visual-material.ts'
import { reviewCapturedPages } from '../src/page-pipeline.ts'
import { PageImageInputError, productPageFigures, type PageFigures } from '../src/page-images.ts'
import { readReviewedProductPage, reviewSavedPageImages } from '../src/page-summary.ts'
import { pageSummaryModel } from '../src/session-tool.ts'
import { inspectProductHtml } from '../src/html-report.ts'

vi.mock('@deepseek-ai/dsh-product-insight-source', async importOriginal => ({
  ...await importOriginal<typeof import('@deepseek-ai/dsh-product-insight-source')>(), fetchProductImage: vi.fn(),
}))

const plan = { planId: createProductPlanId(), scope: 'Compare performance' }
const model = { provider: 'test', model: 'deepseek-v4.1-flash' }
const image = (id: string, caption = id): ProductPageImage => ({
  pageUrl: 'https://example.test/pages/' + id, imageUrl: 'https://example.test/' + id, caption, context: 'Same test',
})
const roots: Context[] = []
afterEach(async () => { vi.resetAllMocks(); for (const ctx of roots.splice(0)) await ctx.fiber.dispose() })

async function fixture(stream: (source: ProductPageImage, signal?: AbortSignal) => Promise<string[]>) {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(SessionStore)
  const session = ctx.sessions.create()
  ctx.provide('attachments', { saveImage: async () => ({ attachmentId: 'test-image' }) } as never)
  ctx.provide('llm', { prepareCall: async () => ({ config: model, inputModalities: ['image'],
    async * stream(request: GenerateOptions): AsyncIterable<StreamChunk> {
      const part = request.messages[0]?.content[0]
      if (part?.type !== 'text') throw new Error('Missing image source')
      const source = JSON.parse(part.text) as ProductPageImage
      const facts = await stream(source, request.signal)
      yield { type: 'text-delta', index: 0, text: JSON.stringify({ summary: source.caption, facts }) }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }) } as never)
  const persist = vi.fn(async () => {})
  const run = (images: ProductPageImage[], signal?: AbortSignal) => collectProductImages(ctx, session, model, plan,
    images, session.snapshotEvents(), persist, () => {}, signal)
  return { run, persist, session, ctx }
}

it('refills twelve page slots as each joint reading finishes and checkpoints in candidate order', async () => {
  const productId = createProductId(), date = '2026-11-24T00:00:00Z'
  const candidates: CandidatePage[] = Array.from({ length: 13 }, (_, i) => ({ schemaVersion: 1,
    planId: plan.planId, productId, candidatePageId: createCandidatePageId(), url: `https://example.test/page/${i}`,
    sourceType: 'other', discoveredAt: date, questionIds: [], screening: { status: 'selected', reason: 'research', screenedAt: date },
  }))
  const gates = candidates.map(() => Promise.withResolvers<undefined>())
  const started: number[] = [], committed: string[] = []
  let running = 0, peak = 0
  const run = reviewCapturedPages({ candidates, maximumCharacters: Number.MAX_SAFE_INTEGER,
    adapters: { now: () => date, readText: async () => { throw Error('Unexpected reread') }, saveText: async page => page.url,
      web: { fetch: async ({ url }) => ({ url: url.replace('/page/', '/article/'), statusCode: 200, truncated: false,
        body: { kind: 'html', content: '<article><p>' + url + '</p><figure><img src="/plot.png"><figcaption>' + url + '</figcaption></figure></article>' } }) } },
    summarize: async (page, snapshot, text, _signal, sources) => {
      expect(text).toContain(page.url)
      expect(sources).toMatchObject([{ candidatePageId: page.candidatePageId, pageUrl: page.url.replace('/page/', '/article/'), caption: page.url }])
      const i = candidates.indexOf(page)
      started.push(i)
      peak = Math.max(peak, ++running)
      try { await gates[i]!.promise } finally { running-- }
      return { candidatePageId: page.candidatePageId, sourceSnapshotId: snapshot.sourceSnapshotId,
        contentHash: snapshot.contentHash, paragraphs: [page.url] }
    },
    onCaptured: async () => {},
    onSettled: async (_next, outcome) => { if (outcome && 'summary' in outcome) committed.push(...outcome.summary.paragraphs) },
  })
  try {
    await vi.waitFor(() => { expect(started).toHaveLength(12) })
    gates[started[11]!]!.resolve(undefined)
    await vi.waitFor(() => { expect(started).toHaveLength(13) })
    expect(committed).toEqual([])
  } finally { for (const gate of gates) gate.resolve(undefined); await run }
  expect(peak).toBe(12)
  expect(committed).toEqual(candidates.map(page => page.url))
})

it('sends native figures alongside their article, replays exact model inputs and embeds the chosen original offline', async () => {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(SessionStore)
  const session = ctx.sessions.create(), date = '2026-12-01T00:00:00Z', signal = new AbortController().signal
  const page: CandidatePage = {
    schemaVersion: 1, candidatePageId: createCandidatePageId(), productId: createProductId(), planId: plan.planId,
    url: 'https://example.test/article', sourceType: 'other', discoveredAt: date, questionIds: [],
    screening: { status: 'selected', reason: 'test', screenedAt: date },
  }
  const approved: ProductPlan = { ...plan, schemaVersion: 1, productId: page.productId, version: 1, questions: [],
    approval: { status: 'approved', approvedPlanVersion: 1, reviewedBy: 'user', reviewedAt: date, comment: null } }
  const snapshot = { schemaVersion: 1, status: 'available', sourceSnapshotId: createSourceSnapshotId(), candidatePageId: page.candidatePageId,
    contentHash: 'page-hash', contentRef: 'source-text', observedAt: date } as const
  const sources = ['plot', 'missing', 'decoration'].map(name => ({ ...image(name), candidatePageId: page.candidatePageId, pageUrl: page.url }))
  vi.mocked(fetchProductImage).mockImplementation(async (url) => {
    if (url.endsWith('missing')) throw Error('HTTP 404')
    return { mediaType: 'image/png', data: Buffer.from(url) }
  })
  const services = (await ctx.plugin({ name: 'page-reader-services', apply() {} })).ctx
  services.provide('attachments', { saveImage: async ({ data }: { data: Uint8Array }) => ({ attachmentId: Buffer.from(data).toString() }) } as never)
  const calls: GenerateOptions[] = []
  services.provide('llm', { prepareCall: async () => ({ config: model, inputModalities: ['text', 'image'],
    async *stream(request: GenerateOptions): AsyncIterable<StreamChunk> {
      calls.push(request)
      const blocks = request.messages[0]!.content
      let reply = '{"checked":[1],"edits":[]}'
      if (request.system?.includes('随附的本页原图')) {
        expect(blocks.map(b => b.type)).toEqual(['text','image','image'])
        expect(blocks[0]).toHaveProperty('text', expect.stringContaining('"pageText":"Complete article."'))
        expect(blocks.filter(b => b.type === 'image').map(b => b.attachment.attachmentId)).toEqual([sources[0]!.imageUrl, sources[2]!.imageUrl])
        reply = JSON.stringify({ paragraphs: ['文字提要'], images: [{ id: 3, summary: '装饰图', facts: [] },
          { id: 1, summary: '实测图', facts: ['纵轴单位为分钟', '图示总处理量'] }] })
      } else if (request.system?.includes('同次核对随附原图')) {
        expect(blocks.map(b => b.type)).toEqual(['text','image'])
        expect(blocks[1]).toMatchObject({ attachment: { attachmentId: sources[0]!.imageUrl } })
        const input = JSON.parse(blocks[0]!.type === 'text' ? blocks[0]!.text : '') as {
          repairRound?: number
          paragraphs: { id: number }[]
        }
        if (input.repairRound) {
          expect(input.paragraphs.map(p => p.id)).toEqual([3])
          reply = JSON.stringify({ checked: [3], edits: [{ paragraph: 3, replacement: '纵轴单位为秒',
            reason: '纵轴为 s', anchors: [['I1', '纵轴单位 s']] }] })
        } else {
          expect(input.paragraphs.map(p => p.id)).toEqual([1, 2, 3, 4])
          reply = JSON.stringify({ checked: [1, 2, 4], edits: [{ paragraph: 4, replacement: '',
            reason: '图中无总处理量', anchors: [] }] })
        }
      } else {
        expect(blocks.map(b => b.type)).toEqual(['text'])
        if (request.system?.startsWith('完整阅读这一份网页')) reply = '文字提要'
      }
      yield { type: 'text-delta', index: 0, text: reply }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } }) } as never)
  const persist = async () => {}, progress = vi.fn()
  const consumer = (await ctx.plugin({ name: 'product-page-reader-test', apply() {} })).ctx
  const readers = () => productPageFigures(consumer, session, model, plan.planId, session.snapshotEvents(), persist, progress, signal)
  async function run() {
    const pool = readers()
    const figures = await pool.prepare(sources, snapshot.contentHash, signal)
    const reader = pageSummaryModel(consumer, session, model, plan.planId, page.candidatePageId,
      snapshot.contentHash, session.snapshotEvents(), persist, signal)
    const notes = await readReviewedProductPage(page, snapshot, 'Complete article.', approved, reader, signal, figures)
    expect(notes.paragraphs).toEqual(['文字提要'])
    return pool.cards(sources)
  }
  const cards = await run()
  expect(cards).toMatchObject([{ id: 'I1', facts: ['纵轴单位为秒'], pageUrl: page.url }])
  expect(progress).toHaveBeenCalledWith(expect.stringContaining('HTTP 404'))
  expect(readers().cards(sources)).toEqual(cards)
  expect(await run()).toEqual(cards)
  expect(calls).toHaveLength(3)
  expect(fetchProductImage).toHaveBeenCalledTimes(4)
  expect(session.snapshotEvents().filter(e => e.type === 'product/page-image-observation-v1')).toHaveLength(3)
  const html = '<!doctype html><html><head><title>实测</title></head><body><h1>实测</h1><p>见原图。[[cite:I1]]</p>'
    + '<figure><img data-image="I1" alt="实测图"></figure><ol data-report-sources></ol></body></html>'
  expect(inspectProductHtml(html, { scope: plan.scope, questions: [], images: cards }).report?.html).toContain('src="' + cards[0]!.dataUrl + '"')

  const groups: number[][] = [], saved = vi.fn()
  const prepared = await readers().prepare([sources[0]!, sources[2]!], snapshot.contentHash, signal)
  const limited = await readReviewedProductPage(page, snapshot, 'Complete article.', approved, async (phase, _system, input, accept, figures = []) => {
    if (phase === 'review') return accept('{"checked":[1],"edits":[]}')
    expect(JSON.parse(input)).toHaveProperty('pageText', 'Complete article.')
    groups.push(figures.map(f => f.id))
    if (figures.length > 1) throw new PageImageInputError('Image limit for this route')
    return accept(JSON.stringify({ paragraphs: figures[0]!.id === 1 ? ['文字提要'] : [], images: [{ id: figures[0]!.id, summary: '可见内容', facts: [] }] }))
  }, signal, { ...prepared, save: saved })
  expect(groups).toEqual([[1, 2], [1], [2]])
  expect(limited.paragraphs).toEqual(['文字提要'])
  expect(saved).toHaveBeenCalledTimes(2)

  const savedReview = vi.fn<PageFigures['save']>()
  const capacity = await readReviewedProductPage(page, snapshot, 'Complete article.', approved, async (phase, _system, input, accept, images = []) => {
    if (phase === 'reading') return accept(JSON.stringify({ paragraphs: ['已核实文字'], images: images.map(f => ({
      id: f.id, summary: '图像标题', facts: ['活动日期'] })) }))
    if (images.some(f => f.id === 1)) throw new PageImageInputError('原图无法放入审核请求')
    const { paragraphs } = JSON.parse(input) as { paragraphs: { id: number }[] }
    return accept(JSON.stringify({ checked: paragraphs.map(p => p.id), edits: [] }))
  }, signal, { ...prepared, save: savedReview })
  expect(capacity.paragraphs).toEqual(['已核实文字'])
  const reviews = savedReview.mock.calls
  expect(reviews.map(([figure]) => figure.id)).toEqual([1, 2])
  expect(reviews[0]?.[1]).toHaveProperty('error', expect.stringContaining('原图无法放入审核请求'))
  expect(reviews[1]?.[1]).toEqual({ summary: '图像标题', facts: ['活动日期'], reviewedAgainstOriginal: true })

  // An old checkpoint has the reading and original, but no independent review.
  const old = { source: sources[0]!, contentHash: snapshot.contentHash, ...model, planId: plan.planId,
    summary: '参赛截图', facts: ['8 月 2–8 日', '两个标识共现'] }
  session.append('product/page-image-observation-v1', old)
  const historical = readers()
  expect(historical.cards(sources)).toEqual([])
  expect(historical.needsReview(old.source)).toBe(true)
  const oldOriginal = await historical.prepare([old.source], snapshot.contentHash, signal)
  await reviewSavedPageImages(page, snapshot, 'Complete article.', approved, async (phase, _system, input, accept, images) => {
    expect(phase).toBe('review')
    expect(images?.map(i => i.attachment.attachmentId)).toEqual([old.source.imageUrl])
    const { paragraphs } = JSON.parse(input) as { paragraphs: { text: string }[] }
    expect(paragraphs.map(p => p.text)).toEqual([old.summary, ...old.facts])
    return accept(JSON.stringify({ checked: [1, 2, 3], edits: [{ paragraph: 2, replacement: '8 月 9–13 日',
      reason: '会标原图日期', anchors: [['I1', '会标右上角日期']] }] }))
  }, oldOriginal, source => historical.previousObservation(source), signal)
  expect(readers().needsReview(old.source)).toBe(false)
  expect(readers().cards(sources)).toMatchObject([{ summary: old.summary, facts: ['8 月 9–13 日', '两个标识共现'] }])

  const route = await ctx.llm.prepareCall(model, signal)
  const prepareCall = vi.spyOn(ctx.llm, 'prepareCall').mockResolvedValue({ ...route, inputModalities: ['text'] })
  const textOnly = await readers().prepare([image('text-only')], snapshot.contentHash, signal)
  expect(textOnly.items).toEqual([])
  expect(progress).toHaveBeenCalledWith(expect.stringContaining('仅接收文字'))
  expect(fetchProductImage).toHaveBeenCalledTimes(4)

  prepareCall.mockClear().mockRejectedValueOnce(new Error('image route unavailable')).mockResolvedValue(route)
  const pool = readers()
  const unavailable = await pool.prepare([image('a'), image('b')], snapshot.contentHash, signal)
  expect(unavailable.items).toEqual([])
  expect(prepareCall).toHaveBeenCalledTimes(1)
  expect(session.snapshotEvents().filter(e => e.type === 'product/page-image-observation-v1'
    && 'error' in e.data && e.data.error === 'image route unavailable')).toHaveLength(2)
  const reader = pageSummaryModel(consumer, session, model, plan.planId, page.candidatePageId, snapshot.contentHash, [], persist, signal)
  const text = await readReviewedProductPage(page, snapshot, 'Complete article.', approved, reader, signal, unavailable)
  expect(text.paragraphs).toEqual(['文字提要'])
  expect(fetchProductImage).toHaveBeenCalledTimes(4)
})

it('magnifies a located date from captured pixels and retries the original alone when the extra view cannot fit', async () => {
  const original = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAICAIAAAB/FOjAAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAFUlEQVQYlWNgCF1FGmIY1bCK+qEEAFA3f4EVsODcAAAAAElFTkSuQmCC', 'base64')
  vi.mocked(fetchProductImage).mockResolvedValue({ data: original, mediaType: 'image/png' })
  const { ctx, session, persist } = await fixture(async () => [])
  const save = vi.spyOn(ctx.attachments, 'saveImage')
  const date = '2026-12-02T00:00:00Z', signal = new AbortController().signal
  const source = { ...image('date'), candidatePageId: createCandidatePageId() }
  const page: CandidatePage = { schemaVersion: 1, planId: plan.planId, productId: createProductId(),
    candidatePageId: source.candidatePageId, url: source.pageUrl, sourceType: 'other', discoveredAt: date, questionIds: [],
    screening: { status: 'selected', screenedAt: date, reason: 'Workshop and meeting dates' } }
  const approved: ProductPlan = { schemaVersion: 1, ...plan, productId: page.productId, version: 1, questions: [],
    approval: { status: 'approved', approvedPlanVersion: 1, reviewedBy: 'user', reviewedAt: date, comment: null } }
  const snapshot = { schemaVersion: 1, status: 'available', observedAt: date, candidatePageId: page.candidatePageId,
    sourceSnapshotId: createSourceSnapshotId(), contentHash: 'date', contentRef: 'article' } as const
  const pool = productPageFigures(ctx, session, model, plan.planId, [], persist, () => {}, signal)
  const pictures = await pool.prepare([source], snapshot.contentHash, signal)
  const region = [0.5, 0, 1, 0.5], sizes: number[] = []
  const notes = await readReviewedProductPage(page, snapshot, 'Workshop on August 12.', approved, async (phase, _system, input, accept, figures) => {
    if (phase === 'reading') return accept(JSON.stringify({ paragraphs: ['活动在 8 月 12 日'], images: [
      { id: 1, summary: '会标', facts: ['8 月 2–8 日'], detailRegion: region },
    ] }))
    const review = JSON.parse(input) as { figures: { id: number }[]; detailViews?: unknown[] }
    expect(review.figures.map(f => f.id)).toEqual([1])
    sizes.push(figures!.length)
    if (review.detailViews) {
      expect(review.detailViews).toEqual([{ originalId: 1, region }])
      throw new PageImageInputError('One image maximum')
    }
    return accept(JSON.stringify({ checked: [1, 2, 3], edits: [{ paragraph: 3, replacement: '8 月 9–13 日',
      reason: '会标日期', anchors: [['I1', '会标右上角']] }] }))
  }, signal, pictures)
  expect(sizes).toEqual([2, 1])
  expect(save).toHaveBeenCalledTimes(2)
  const detail = Buffer.from(save.mock.calls[1]![0].data)
  expect([detail.readUInt32BE(16), detail.readUInt32BE(20)]).toEqual([24, 12])
  expect(notes.paragraphs).toEqual(['活动在 8 月 12 日'])
  expect(pool.cards([source])).toMatchObject([{ facts: ['8 月 9–13 日'], dataUrl: 'data:image/png;base64,' + original.toString('base64') }])
})

it('refills three slots as reads finish, coalesces matching originals and retains source IDs on resume', async () => {
  const sources = [image('slow'), image('second'), image('third'), image('mirror', 'slow'), image('fourth'),
    { ...image('slow'), pageUrl: 'https://second.test/product' }, image('translation', 'translated')]
  const gates = new Map<string, () => void>()
  let active = 0, peak = 0
  const stream = vi.fn(async (source: ProductPageImage) => {
    peak = Math.max(peak, ++active)
    await new Promise<void>((resolve) => { gates.set(source.caption, resolve) })
    active--
    return source.caption === 'second' ? [] : [source.caption]
  })
  vi.mocked(fetchProductImage).mockImplementation(async url => ({
    mediaType: 'image/png', data: Buffer.from(/slow|mirror|translation/u.test(url) ? 'identical pixels' : url),
  }))
  const f = await fixture(stream)
  const running = f.run(sources)
  await vi.waitFor(() => { expect(gates.size).toBe(3) })
  gates.get('third')?.()
  // The mirror shares the slow in-flight reading without holding up the fourth distinct image.
  await vi.waitFor(() => { expect(gates.has('fourth')).toBe(true) })
  gates.get('fourth')?.()
  await vi.waitFor(() => { expect(gates.has('translated')).toBe(true) })
  for (const release of gates.values()) release()
  const result = await running
  expect(peak).toBe(3)
  expect(stream).toHaveBeenCalledTimes(5)
  expect(fetchProductImage).toHaveBeenCalledTimes(6)
  expect(result.map(card => card.id)).toEqual(['I1', 'I3', 'I4', 'I5', 'I6', 'I7'])
  expect(result[2]).toMatchObject({ ...sources[3], summary: 'slow', facts: ['slow'], dataUrl: result[0]!.dataUrl })
  expect(result[4]).toMatchObject({ ...sources[5], facts: ['slow'] })
  expect(result[5]?.facts).toEqual(['translated'])
  expect(f.session.snapshotEvents().filter(e => e.type === 'product/image-reading-v1')).toHaveLength(7)
  const resumed = await f.run([...sources, { ...image('second'), pageUrl: 'https://other.test/decorative' }])
  expect(resumed).toEqual(result)
  expect(fetchProductImage).toHaveBeenCalledTimes(7)
  expect(stream).toHaveBeenCalledTimes(5)
})

it('keeps other images when a read fails, and makes the failed reading eligible on resume', async () => {
  vi.mocked(fetchProductImage).mockImplementation(async url => ({ mediaType: 'image/png', data: Buffer.from(url) }))
  const stream = vi.fn(async (source: ProductPageImage): Promise<string[]> => [source.caption])
    .mockRejectedValueOnce(new Error('transport unavailable'))
  const f = await fixture(stream)
  const sources = [image('one'), image('two')]
  expect(await f.run(sources)).toHaveLength(1)
  expect(await f.run(sources)).toHaveLength(2)
  expect(stream).toHaveBeenCalledTimes(3)
})

it('stops starting new images on cancellation and waits for in-flight reads', async () => {
  vi.mocked(fetchProductImage).mockImplementation(async url => ({ mediaType: 'image/png', data: Buffer.from(url) }))
  const stream = vi.fn((_source: ProductPageImage, signal?: AbortSignal) =>
    new Promise<string[]>((_resolve, reject) => {
      if (!signal) throw new Error('Missing cancellation signal')
      signal.throwIfAborted()
      signal.addEventListener('abort', () => { reject(new Error('Image read aborted')) }, { once: true })
    }))
  const f = await fixture(stream)
  const controller = new AbortController()
  const running = f.run(['a', 'b', 'c', 'd'].map(id => image(id)), controller.signal)
  await vi.waitFor(() => { expect(stream).toHaveBeenCalledTimes(3) })
  controller.abort()
  expect(await running).toEqual([])
  expect(fetchProductImage).toHaveBeenCalledTimes(3)
  expect(f.persist).not.toHaveBeenCalled()
})

it('interrupts sibling reads and drains them when image persistence fails', async () => {
  const writing = Promise.withResolvers<undefined>()
  const active = new Set<string>()
  vi.mocked(fetchProductImage).mockImplementation(async url => ({ mediaType: 'image/png', data: Buffer.from(url) }))
  const f = await fixture(async (source, signal) => {
    if (source.caption === 'ready') { await writing.promise; return ['ready'] }
    active.add(source.caption)
    try {
      await new Promise<void>((_resolve, reject) => {
        signal!.throwIfAborted()
        signal!.addEventListener('abort', () => { reject(new Error('Image read aborted')) }, { once: true })
      })
    } finally { active.delete(source.caption) }
    return []
  })
  f.persist.mockRejectedValueOnce(new Error('image storage unavailable'))
  const attempt = f.run(['ready','second','third'].map(id => image(id)))
  const stopped = expect(attempt).rejects.toThrow('image storage unavailable')
  try { await vi.waitFor(() => { expect(active.size).toBe(2) }) }
  finally { writing.resolve(undefined); await stopped }
  expect(active.size).toBe(0)
})
