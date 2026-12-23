import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineContentToolFixture } from '@deepseek-ai/dsh-tools'
import { describe, expect, it, vi } from 'vitest'
import { createProductId, createProductPlanId, createProductQuestionId,
  type Product, type ProductPlan } from '@deepseek-ai/dsh-product-insight-model'
import { Config, latestApprovedProductPlan, parseProductPlanMarkdown, productPlanFromApproval,
  evaluateProductReport, runApprovedProductInvestigation, runProductInvestigation,
  type ProductInvestigationAdapters, type ProductInvestigationCheckpoint } from '../src/index.ts'
import { productSynthesisInput, renderProductReport } from '../src/report.ts'
import { latestProductBackgroundRun } from '../src/background-run.ts'
import { readReviewedProductPage } from '../src/page-summary.ts'
import { repairInsight } from '../src/insight-output.ts'
import { completedProductModelText, fitsProductModelInput, parseDrafts, reconcileProductSourceRevalidation } from '../src/session-tool.ts'

const productId = createProductId()
const questionId = createProductQuestionId()
const otherQuestionId = createProductQuestionId()
const product: Product = { schemaVersion: 1, productId, name: 'Example', developer: 'Example Inc',
  officialUrl: 'https://example.com/' }
const plan: ProductPlan = { schemaVersion: 1, planId: createProductPlanId(), version: 1, productId,
  questions: [{ questionId, text: 'What does it do?' }, { questionId: otherQuestionId, text: 'What does it cost?' }],
  scope: 'Current features', approval: { status: 'approved', approvedPlanVersion: 1,
    reviewedBy: 'user', reviewedAt: '2026-11-06T00:00:00Z', comment: null },
  sourcePublishers: [{ name: 'Review Test', domain: 'review.test' }],
  sourceCriteria: { region: 'US', productVersion: 'v1', minimumSourceDate: '2026-10-01' } }
const pageHtml = (content: string, publisher: string) => `<head><meta name="publisher" content="${publisher}">
<meta name="article:modified_time" content="2026-11-01">
<meta name="product:version" content="v1"><meta name="product:region" content="US"></head>
<article>${content}</article>`
const texts = new Map<string, string>()
const reports: string[] = []
interface ReviewRequest {
  passages: Record<string, string>
  paragraphs: { id: number; text: string; correction?: string; proposedReplacement?: string }[]
  repairRound?: number
}
const adapters: ProductInvestigationAdapters = { now: () => '2026-11-06T00:00:00Z',
  web: { search: async () => ({ sources: [{ url: 'https://example.com/features', title: 'Example features' }], truncated: false }),
    fetch: async () => ({ url: 'https://example.com/features', statusCode: 200,
      truncated: false, body: { kind: 'text', content: 'Example supports export.' } }) },
  saveText: async (page, text) => {
    const ref = `page:${page.candidatePageId}`
    texts.set(ref, text)
    return ref
  },
  readText: async ref => texts.get(ref) ?? '',
  savePages: async () => {},
  saveCheckpoint: async () => {},
  proposeEvidence: async () => [{ verbatimExcerpt: 'Example supports export.',
    sourcedStatement: 'Example supports export.', questionIds: [questionId] }],
  saveEvidence: async () => {},
  reviewEvidence: async evidence => evidence.map(item => ({ evidenceId: item.evidenceId,
    verdict: 'supported', questionIds: item.questionIds,
    rationale: 'The excerpt explicitly says export is supported.' })),
  saveClaims: async () => {},
  compareClaim: async () => [],
  saveVerification: async () => {},
  saveReport: async (markdown) => { reports.push(markdown); return 'report:1' } }

describe('approved product investigation', () => {
  it('defaults to twelve concurrent webpages and accepts positive integer overrides', () => {
    expect(Config({}).materialModelConcurrency).toBe(12)
    expect(Config({}).topicReviewEnabled).toBe(false)
    expect(Config({ topicReviewEnabled: true }).topicReviewEnabled).toBe(true)
    expect(Config({ materialModelConcurrency: 2 }).materialModelConcurrency).toBe(2)
    for (const value of [0, 1.5]) expect(() => Config({ materialModelConcurrency: value })).toThrow()
  })

  it('reviews whole pages, applies grounded paragraph edits and resumes the cited report from reviewed notes', async () => {
    const unchanged = '机身可选银色。'
    const source = '中国大陆定价。\n\n12 核机型可选配以太网。\n\n' + unchanged + '\n\n教育优惠起售价为 12,099 元。'
    const original = '仅 12 核机型可选配以太网。\n\n' + unchanged + '\n\n教育优惠起售价为 12,099 元。'
    const corrected = '12 核机型可选配以太网。'
    const phases: string[] = [], saved: ProductInvestigationCheckpoint[] = []
    const request = { product, plan, maxResultsPerQuery: 5, extractionMethod: { name: 'test', version: '1' } }
    const setup: ProductInvestigationAdapters = { ...adapters,
      web: { ...adapters.web, fetch: async ({ url }) => ({ url, statusCode: 200, truncated: false, body: { kind: 'text', content: source } }) },
      summarizePage: (page, snapshot, text) => readReviewedProductPage(page, snapshot, text, plan, async (phase, _system, user, accept) => {
        phases.push(phase)
        expect(JSON.parse(user)).toMatchObject({ source: { url: page.url } })
        if (phase === 'reading') {
          expect(JSON.parse(user)).toMatchObject({ pageText: text, researchQuestions: plan.questions.map(q => q.text) })
          return accept(original)
        }
        const input = JSON.parse(user) as ReviewRequest
        expect(input).not.toHaveProperty('scope')
        expect(input).not.toHaveProperty('pageText')
        expect(Object.values(input.passages).join('')).toBe(text)
        expect(input.paragraphs).toEqual(original.split('\n\n').map((paragraph, i) => ({ id: i + 1, text: paragraph })))
        return accept(JSON.stringify({ checked: [3, 1, 2], edits: [{ paragraph: 1, replacement: corrected,
          reason: '原文未排除其他机型。', anchors: [{ id: 'P2', phrase: '可选配以太网' }] },
        { paragraph: 3, replacement: '中国大陆教育优惠起售价为 12,099 元。', reason: '地区见页首，价格见定价段。',
          anchors: [['P1', '中国大陆定价'], ['P4', '教育优惠起售价为 12,099 元']] }] }))
      }),
      proposeEvidence: async () => { throw new Error('Unexpected historical extraction') },
      reviewEvidence: async () => { throw new Error('Unexpected historical review') },
      synthesizeReport: input => repairInsight(input, async (user) => {
        const body = JSON.parse(user) as { pageSummaries: unknown[] }
        expect(body.pageSummaries[0]).toMatchObject({ source: { sourceId: 'P1' }, summary: [corrected, unchanged, '中国大陆教育优惠起售价为 12,099 元。'].join('\n\n') })
        expect(user).not.toContain('仅 12 核')
        expect(body).not.toHaveProperty('pageText')
        return { error: null, text: JSON.stringify([{ kind: 'section', sectionId: 'S1', title: '配置与定价', status: 'answered',
          text: corrected + '[[cite:P1]]' }, ...plan.questions.map(q => ({ kind: 'coverage', questionId: q.questionId,
          status: 'answered', sectionIds: ['S1'], gap: '' }))]) }
      }), saveCheckpoint: async (checkpoint) => { saved.push(checkpoint) } }
    const run = await runProductInvestigation(request, setup)
    expect(run.delivery.status).toBe('final')
    expect(run.gaps).toEqual([])
    expect(phases).toEqual(['reading', 'review'])
    expect(reports.at(-1)).toContain('12 核机型可选配以太网[\\[1\\]](<https://example.com/features>)。')
    const checkpoint = saved.at(-1)!
    expect(checkpoint).toMatchObject({ schemaVersion: 4, nextIndex: 1, pageSummaries: [{ paragraphs: [corrected, unchanged, '中国大陆教育优惠起售价为 12,099 元。'] }] })
    expect((await runProductInvestigation({ ...request, checkpoint }, setup)).delivery.status).toBe('final')
    expect(phases).toHaveLength(2)
  })

  it('hands captured resource links to the writer even when a referring page yielded no reviewed paragraphs', async () => {
    const recap = 'https://example.com/recap', target = 'https://example.com/technical-paper'
    const dataset = 'https://huggingface.co/datasets/example/data'
    const abstract = 'https://arxiv.org/abs/2609.16548', pdf = 'https://arxiv.org/pdf/2609.16548'
    let material: ReturnType<typeof productSynthesisInput> | undefined
    const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 5, extractionMethod: { name: 'test', version: '1' } }, {
      ...adapters, web: {
        search: async () => ({ sources: [recap, target].map(url => ({ url, title: 'Example technical results' })), truncated: false }),
        fetch: async ({ url }) => ({ url, statusCode: 200, truncated: false, body: { kind: 'html', content:
          pageHtml(url === recap ? '<a href="' + target + '">Technical paper</a>' :
            '<a href="' + dataset + '">Dataset</a> <a href="' + recap + '">Official site</a>'
              + '<a href="' + abstract + '">Paper abstract</a> <a href="' + pdf + '">Paper PDF</a>', 'Example') } }),
      },
      summarizePage: async (page, snapshot) => ({ candidatePageId: page.candidatePageId, contentHash: snapshot.contentHash,
        sourceSnapshotId: snapshot.sourceSnapshotId, paragraphs: page.url === recap ? ['作者报告了实验结果。'] : [] }),
      writeHtmlReport: async (input) => { material = input; return { html: '', markdown: 'report', unanswered: [] } },
    })
    expect(material?.pageSummaries).toHaveLength(1)
    const summaryId = material?.pageSummaries?.[0]?.source.sourceId
    expect(material?.readingLinks).toEqual(expect.arrayContaining([
      expect.objectContaining({ url: target, status: 'captured', mentionedBy: [summaryId] }),
      expect.objectContaining({ url: dataset, status: 'unread', otherReferrers: [target] }),
      expect.objectContaining({ url: recap, status: 'reviewed', reviewedSourceId: summaryId, otherReferrers: [target] }),
    ]))
    // Old sessions could save the abstract page alone even when its paper PDF was also mentioned.
    const candidates = result.discovery.candidates
    const historical = productSynthesisInput({ ...result, product, plan, failures: [], cancelled: false,
      discovery: { ...result.discovery, candidates: { ...candidates, items: candidates.items.map(page =>
        page.url === recap ? { ...page, url: abstract } : page) } } })
    expect(historical.readingLinks?.find(link => link.url === abstract)?.status).toBe('reviewed')
    expect(historical.readingLinks?.find(link => link.url === pdf)?.status).toBe('unread')
  })

  it('follows one observed hop outside the primary limit, reuses shared targets and resumes pending captures', async () => {
    const first = 'https://example.com/recap', second = 'https://example.com/analysis'
    const target = 'https://review.test/experiment', missing = 'https://review.test/missing'
    const grandchild = 'https://review.test/bibliography', invented = 'https://review.test/not-observed'
    const request = { product, plan: { ...plan, focus: { categories: [], custom: ['Technical results'] },
      limits: { maximumCandidatePages: 2 } }, maxResultsPerQuery: 5, extractionMethod: { name: 'test', version: '1' } }
    const checkpoints: ProductInvestigationCheckpoint[] = [], fetched: string[] = []
    const gate = Promise.withResolvers<undefined>(), childStarted = Promise.withResolvers<undefined>()
    let writing: ReturnType<typeof productSynthesisInput> | undefined
    const setup: ProductInvestigationAdapters = { ...adapters, web: {
      search: async () => ({ sources: [first, second].map(url => ({ url, title: 'Example technical results' })), truncated: false }),
      fetch: async ({ url }) => {
        fetched.push(url)
        if (url === target) { childStarted.resolve(undefined); await gate.promise }
        if (url === missing) throw new Error('HTTP 403')
        const leads = url === target ? [grandchild] : url === first ? [target] : [target, missing]
        return { url, statusCode: 200, truncated: false, body: { kind: 'html', content: pageHtml(
          '<p>Example technical results.</p>' + leads.map(link => '<p><a href="' + link + '">Technical paper</a></p>').join(''), 'Example') } }
      },
    }, summarizePage: async (page, snap, _text, _signal, _images, onFollowUpLinks) => {
      if (page.url === target) expect(snap.materialLinks).toEqual([])
      const followUpLinks = [...snap.materialLinks ?? [], { url: invented }].map(link => ({ url: link.url, reason: '实验条件' }))
      onFollowUpLinks?.(followUpLinks)
      if (page.url === first || page.url === second) await childStarted.promise
      return { candidatePageId: page.candidatePageId, sourceSnapshotId: snap.sourceSnapshotId,
        contentHash: snap.contentHash, paragraphs: [page.url + ' results'], followUpLinks }
    }, saveCheckpoint: async (cp) => { checkpoints.push(cp) },
    writeHtmlReport: async (input) => { writing = input; return { html: '', markdown: 'report', unanswered: [] } } }
    const task = runProductInvestigation(request, setup)
    try { await vi.waitFor(() => { expect(checkpoints.some(cp => cp.stage === 'evidence' && cp.nextIndex === 2)).toBe(true) }) }
    finally { gate.resolve(undefined) }
    const result = await task
    expect(fetched.toSorted()).toEqual([first, second, target, missing].toSorted())
    expect(result.pageSummaries).toHaveLength(3)
    expect(writing?.coverage).toMatchObject({ selectedPages: 2, pagesRead: 2,
      followUps: { selectedPages: 2, pagesRead: 1, pagesUnread: 1 } })
    const cited = writing?.pageSummaries?.find(row => row.source.url === target)?.source.sourceId
    expect(cited).toMatch(/^P\d+$/u)
    expect(writing?.readingLinks).toEqual(expect.arrayContaining([
      expect.objectContaining({ url: target, status: 'reviewed', reviewedSourceId: cited }),
      expect.objectContaining({ url: missing, status: 'fetch_failed' }),
    ]))
    const followed = result.discovery.candidates.items.find(page => page.url === target)
    expect(followed?.discoveryChannel).toBe('material-link')
    expect(followed?.followedFrom).toEqual(expect.arrayContaining([
      { candidatePageId: result.discovery.candidates.items.find(p => p.url === first)!.candidatePageId, url: target, reason: '实验条件' },
      { candidatePageId: result.discovery.candidates.items.find(p => p.url === second)!.candidatePageId, url: target, reason: '实验条件' },
    ]))
    expect(result.pages.snapshots.failures).toHaveLength(1)
    const pending = checkpoints.find(cp => cp.stage === 'evidence' && cp.nextIndex === 2
      && !cp.pages.snapshots.items.some(s =>
        s.candidatePageId === cp.discovery.candidates.items.find(p => p.url === target)?.candidatePageId))!
    expect(pending).toBeDefined()
    fetched.length = 0
    const resumed = await runProductInvestigation({ ...request, checkpoint: pending }, setup)
    expect(fetched).toContain(target)
    expect(fetched).not.toContain(grandchild)
    expect(fetched.filter(url => url === target)).toHaveLength(1)
    expect(fetched.every(url => url === target || url === missing)).toBe(true)
    expect(resumed.pageSummaries).toHaveLength(3)
  })

  it('withholds a page when every paragraph still lacks a valid decision after two repairs', async () => {
    let reviews = 0
    const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 5, extractionMethod: { name: 'test', version: '1' } },
      { ...adapters, summarizePage: (page, snapshot, text) => readReviewedProductPage(page, snapshot, text, plan,
        async (phase, _system, _user, accept) => {
          if (phase === 'reading') return accept('ordinary description\n\nonly this product')
          return accept(JSON.stringify(++reviews === 1 ? { checked: [], edits: [] } : { checked: [2],
            edits: [{ paragraph: 2, replacement: 'corrected', reason: 'unsupported qualifier', anchors: [{ id: 'P1', phrase: 'not in the source' }] }] }))
        }), synthesizeReport: async () => { throw new Error('Unexpected synthesis of an unchecked page') } })
    expect(reviews).toBe(3)
    expect(result.pageSummaries).toEqual([])
    expect(result.run.failures.some(f => f.stage === 'analysis' && f.message.includes('全文审核'))).toBe(true)
    expect(result.delivery.status).toBe('blocked')
  })

  it('keeps grounded paragraphs in order when a sibling exhausts targeted repairs and resumes the partial report', async () => {
    const saved: ProductInvestigationCheckpoint[] = [], rounds: number[][] = []
    const body = '常规版可用。企业版支持导出。部分地区另行收费。'
    const change = (paragraph: number, replacement: string, quote: string) =>
      ({ paragraph, replacement, anchors: [{ id: 'P1', phrase: quote }], reason: '核对适用范围' })
    const first = { checked: [1, 2, 3, 4, 5], edits: [
      change(1, '常规版可用。', '常规版可用。'), change(2, '这条不能进入写作。', plan.scope),
      change(4, '所有地区免费。', '全文均免费'), { paragraph: 5, replacement: '', reason: '导航', anchors: [] }] }
    const inputs: ReturnType<typeof productSynthesisInput>[] = []
    const request = { product, plan, maxResultsPerQuery: 5, extractionMethod: { name: 'test', version: '1' } }
    const setup: ProductInvestigationAdapters = { ...adapters,
      web: { ...adapters.web, fetch: async ({ url }) => ({ url, statusCode: 200, truncated: false, body: { kind: 'text', content: body } }) },
      summarizePage: (page, snapshot, text) => readReviewedProductPage(page, snapshot, text, plan, async (phase, _system, user, accept) => {
        if (phase === 'reading') return accept('仅常规版可用。\n\n这条不能进入写作。\n\n企业版支持导出。\n\n免费。\n\n导航')
        const input = JSON.parse(user) as ReviewRequest
        expect(Object.values(input.passages).join('')).toBe(body)
        rounds.push(input.paragraphs.map((p: { id: number }) => p.id))
        if (!input.repairRound) return accept(JSON.stringify(first))
        expect(input.paragraphs[0]).toMatchObject({ id: 2, proposedReplacement: '这条不能进入写作。' })
        expect(input.paragraphs[0]?.correction).toContain('引文')
        return accept(JSON.stringify(input.repairRound === 1 ? { checked: [2, 4], edits: [
          change(2, '这条不能进入写作。', '另一个无效引文'), change(4, '部分地区另行收费。', '部分地区另行收费。'),
          change(1, '试图覆盖已通过段落。', body)] } : { checked: [], edits: [] }))
      }), saveCheckpoint: async (c) => { saved.push(c) }, synthesizeReport: async (input) => {
        inputs.push(input)
        return repairInsight(input, async () => ({ error: null, text: JSON.stringify([
          { kind: 'section', sectionId: 'S1', title: '适用条件', status: 'answered', text: '常规版可用。[[cite:P1]]' },
          ...plan.questions.map(q => ({ kind: 'coverage', questionId: q.questionId, status: 'answered', sectionIds: ['S1'], gap: '' }))]) }))
      } }
    const result = await runProductInvestigation(request, setup)
    expect(rounds).toEqual([[1, 2, 3, 4, 5], [2, 4], [2]])
    const expected = ['常规版可用。', '企业版支持导出。', '部分地区另行收费。']
    expect(result.pageSummaries).toMatchObject([{ paragraphs: expected, partialReview: { total: 5, unresolved: [2] } }])
    expect(inputs[0]?.pageSummaries?.[0]?.summary).toBe(expected.join('\n\n'))
    expect(inputs[0]?.pageSummaries?.[0]?.limitation).toContain('第 2 段未完成核对')
    expect(result.delivery.status).toBe('final')
    expect(reports.at(-1)).toContain('提要部分通过，原有 5 段，已核对 4 段，其中 3 段可用于写作。')
    expect(reports.at(-1)).not.toContain('这条不能进入写作')
    const checkpoint = saved.at(-1)!
    expect((await runProductInvestigation({ ...request, checkpoint }, setup)).pageSummaries).toEqual(result.pageSummaries)
    expect(rounds).toHaveLength(3)
    await expect(runProductInvestigation({ ...request, checkpoint: { ...checkpoint, pageSummaries: [
      { ...result.pageSummaries![0]!, partialReview: { total: 5, unresolved: [6] } }] } }, setup)).rejects.toThrow('invalid reviewed page summaries')
  })

  it('repairs only edits with a missing or ambiguous anchor and distinguishes metadata names from observed values', async () => {
    const body = '市场与定价\r\n美国\t$999 普通，$999 限时优惠\n英国\t£899\f仅在学期内。'
    const rounds: number[][] = []
    const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 5,
      extractionMethod: { name: 'test', version: '1' } }, { ...adapters,
      web: { ...adapters.web, fetch: async ({ url }) => ({ url, statusCode: 200, truncated: false, body: { kind: 'text', content: body } }) },
      summarizePage: (page, snapshot, text) => readReviewedProductPage(page, snapshot, text, plan, async (phase, _system, user, accept) => {
        if (phase === 'reading') return accept('普通描述。\n\n价格。\n\n时间。\n\n资格。')
        const { passages, paragraphs, repairRound } = JSON.parse(user) as ReviewRequest
        expect(Object.values(passages).join('')).toBe(body)
        rounds.push(paragraphs.map((p: { id: number }) => p.id))
        const edit = (paragraph: number, id: string, phrase: string) =>
          ({ paragraph, reason: '校正适用条件', replacement: `修订${paragraph}`, anchors: [[id, phrase]] })
        return accept(JSON.stringify(repairRound ? { checked: [2, 3, 4], edits: [
          edit(2, 'P2', '$999 限时优惠'), edit(3, 'M.observedAt', '2026-11-06'), edit(4, 'P4', '仅在学期内'),
        ] } : { checked: [1, 2, 3, 4], edits: [
          edit(2, 'P2', '$999'), edit(3, 'M.observedAt', 'observedAt'), edit(4, 'P3', '仅在学期内'),
        ] }))
      }),
    })
    expect(rounds).toEqual([[1, 2, 3, 4], [2, 3, 4]])
    expect(result.pageSummaries?.[0]?.paragraphs).toEqual(['普通描述。', '修订2', '修订3', '修订4'])
  })

  it('refills extraction slots before a slow earlier page and commits results in page order', async () => {
    const urls = Array.from({ length: 5 }, (_, index) => `https://example.com/page${index}`)
    const gates = urls.map(() => Promise.withResolvers<undefined>())
    const started: string[] = []
    const checkpoints: ProductInvestigationCheckpoint[] = []
    let active = 0, peak = 0
    const setup: ProductInvestigationAdapters = { ...adapters,
      web: { search: async () => ({ sources: urls.map(url => ({ url })), truncated: false }),
        fetch: async ({ url }) => ({ url, statusCode: 200, truncated: false,
          body: { kind: 'text', content: 'Example supports export.' } }) },
      proposeEvidence: async (page) => {
        started.push(page.url)
        peak = Math.max(peak, ++active)
        await gates[urls.indexOf(page.url)]?.promise
        active--
        return [{ verbatimExcerpt: 'Example supports export.', sourcedStatement: page.url, questionIds: [questionId] }]
      }, saveCheckpoint: async (saved) => { checkpoints.push(saved) } }
    const input = { product, plan, maxResultsPerQuery: 5, extractionMethod: { name: 'test', version: '1' } }
    const running = runProductInvestigation(input, setup)
    await vi.waitFor(() => { expect(started).toHaveLength(3) })
    gates[2]?.resolve(undefined)
    await vi.waitFor(() => { expect(started).toHaveLength(4) })
    gates[1]?.resolve(undefined)
    await vi.waitFor(() => { expect(started).toHaveLength(5) })
    expect(checkpoints.at(-1)?.stage).toBe('pages')
    gates[0]?.resolve(undefined)
    gates[3]?.resolve(undefined)
    gates[4]?.resolve(undefined)
    const result = await running
    expect(peak).toBe(3)
    expect(result.evidence.map(item => item.sourcedStatement)).toEqual(urls)
    const saved = checkpoints.find(item => item.stage === 'evidence' && item.nextIndex === 2)
    if (!saved) throw new Error('Missing ordered extraction checkpoint')
    expect(saved.evidence.map(item => item.sourcedStatement)).toEqual(urls.slice(0, 2))
    const resumed = vi.fn(setup.proposeEvidence)
    await runProductInvestigation({ ...input, checkpoint: saved }, { ...setup, proposeEvidence: resumed })
    expect(resumed.mock.calls.map(([page]) => page.url)).toEqual(urls.slice(2))
  })

  it('stops launching extraction pages on cancellation and settles in-flight requests', async () => {
    const controller = new AbortController()
    let active = 0
    const proposeEvidence = vi.fn<ProductInvestigationAdapters['proposeEvidence']>(async (_page, _text, _questions, signal) => {
      active++
      await new Promise<void>(resolve => signal?.addEventListener('abort', () => { resolve() }, { once: true }))
      active--
      signal?.throwIfAborted()
      return []
    })
    const running = runProductInvestigation({ product, plan, maxResultsPerQuery: 5,
      extractionMethod: { name: 'test', version: '1' } }, { ...adapters, proposeEvidence,
      web: { search: async () => ({ sources: Array.from({ length: 5 }, (_, i) => ({ url: `https://example.com/p${i}` })),
        truncated: false }), fetch: async ({ url }) => ({ url, statusCode: 200, truncated: false,
        body: { kind: 'text', content: 'Example supports export.' } }) } }, controller.signal)
    await vi.waitFor(() => { expect(proposeEvidence).toHaveBeenCalledTimes(3) })
    controller.abort()
    const result = await running
    expect(result.run.state).toBe('cancelled')
    expect(active).toBe(0)
    expect(proposeEvidence).toHaveBeenCalledTimes(3)
  })
  it('renders material-led sections with sentence citations and separate question coverage', async () => {
    const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }, { ...adapters,
      synthesizeReport: async material => ({ kind: 'insight', sections: [{ sectionId: 'S1', title: '能力与使用边界',
        status: 'partial', text: `支持导出。[[cite:${material.questions[0]!.evidence[0]!.evidenceId}]]\n\n成本条件仍需核对。` }],
      coverage: material.questions.map(q => ({ questionId: q.questionId, status: 'partial',
        sectionIds: ['S1'], gap: '尚缺具体费用依据。' })), notices: [] }) })
    expect(result.delivery.status).toBe('final')
    const report = reports.at(-1)!
    expect(report).toContain('### 能力与使用边界')
    expect(report).toContain('支持导出[\\[1\\]](<https://example.com/features>)。\n\n成本条件仍需核对。')
    expect(report).toContain('## 调查问题覆盖情况')
    expect(report).not.toContain('### What does it do?')
    expect(report).not.toContain('### What does it cost?')
    expect(report.indexOf('能力与使用边界')).toBeLessThan(report.indexOf('调查问题覆盖情况'))
  })

  it('keeps evidence fallback when narrative generation returns no usable sections', async () => {
    const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }, { ...adapters,
      synthesizeReport: async () => ({ kind: 'insight', sections: [], coverage: [], notices: [] }) })
    expect(result.delivery.status).toBe('draft')
    expect(reports.at(-1)).toContain('连贯正文尚未完成')
    expect(reports.at(-1)).toContain('已核对的来源要点')
  })
  it('keeps other report answers when one answer is absent or its citation cannot be rendered', async () => {
    await runProductInvestigation({ product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }, { ...adapters,
      synthesizeReport: async material => new Map([[String(questionId),
        `保留已有回答。[[cite:${material.questions[0]?.evidence[0]?.evidenceId}]]另一个引用待核对。[[cite:missing]]`]]) })
    expect(reports.at(-1)).toContain('保留已有回答[\\[1\\]](<https://example.com/features>)。')
    expect(reports.at(-1)).toContain('该处引用记录或来源链接不可用')
    expect(reports.at(-1)).toContain('本题报告生成未完成')
    expect(reports.at(-1)).not.toContain('[[cite:missing]]')
  })

  it('admits source-supported background without review question IDs and offers it to every answer', async () => {
    const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }, { ...adapters,
      reviewEvidence: async items => items.map(item => ({ evidenceId: item.evidenceId,
        verdict: 'supported', questionIds: [], rationale: 'The source states this fact.' })) })
    expect(result.claims).toHaveLength(1)
    expect(result.reviews[0]?.questionIds).toEqual([])
    const material = productSynthesisInput({ product, plan, discovery: result.discovery, pages: result.pages,
      evidence: result.evidence, reviews: result.reviews, claims: result.claims,
      verifications: [], gaps: result.gaps, failures: result.run.failures, cancelled: false })
    expect(material.questions.map(question => question.evidence.map(item => item.evidenceId)))
      .toEqual([[result.evidence[0]!.evidenceId], [result.evidence[0]!.evidenceId]])
  })

  it('reviews 24 items in three sliding workers and resumes out-of-order completion without losing siblings', async () => {
    const statements = Array.from({ length: 95 }, (_,i) => `Example supports feature ${i}.`)
    const releases: (() => void)[] = []
    const checkpoints: ProductInvestigationCheckpoint[] = []
    let active = 0
    let peak = 0
    const reviewEvidence = vi.fn<ProductInvestigationAdapters['reviewEvidence']>(async (items) => {
      active++; peak = Math.max(peak, active)
      await new Promise<void>((resolve) => { releases.push(resolve) })
      active--
      return items.map(item => ({ evidenceId: item.evidenceId, verdict: 'supported', questionIds: [],
        rationale: 'The excerpt directly supports the feature.' }))
    })
    const setup: ProductInvestigationAdapters = { ...adapters, reviewEvidence,
      web: { ...adapters.web, fetch: async () => ({ url: 'https://example.com/features', statusCode: 200,
        truncated: false, body: { kind: 'text', content: statements.join(' ') } }) },
      proposeEvidence: async () => statements.map(text => ({ verbatimExcerpt: text, sourcedStatement: text,
        questionIds: [questionId] })),
      saveCheckpoint: async (saved) => { checkpoints.push(saved) } }
    const input = { product, plan, maxResultsPerQuery: 4, extractionMethod: { name: 'review', version: '1' } }
    const running = runProductInvestigation(input, setup)
    await vi.waitFor(() => { expect(releases).toHaveLength(3) })
    releases[1]!()
    await vi.waitFor(() => { expect(releases).toHaveLength(4) })
    const partial = checkpoints.find(saved => saved.stage === 'claims' && saved.reviews.length === 24)
    expect(partial?.nextIndex).toBe(0)
    releases[2]!(); releases[0]!(); releases[3]!()
    const result = await running
    expect(peak).toBe(3)
    expect(reviewEvidence.mock.calls.map(([items]) => items.length)).toEqual([24,24,24,23])
    expect(result.reviews).toHaveLength(95)
    expect(result.claims).toHaveLength(95)
    expect(new Set(result.reviews.map(item => item.evidenceId)).size).toBe(95)
    if (!partial) throw new Error('Missing out-of-order checkpoint')
    const resumedReview = vi.fn(adapters.reviewEvidence)
    const resumed = await runProductInvestigation({ ...input, checkpoint: partial }, {
      ...setup, reviewEvidence: resumedReview })
    expect(resumed.reviews).toHaveLength(95)
    expect(resumedReview.mock.calls.flatMap(([items]) => items)).toHaveLength(71)
    expect(resumedReview.mock.calls.flatMap(([items]) => items)
      .some(item => partial.reviews.some(review => review.evidenceId === item.evidenceId))).toBe(false)
  })

  it('reuses only the completed response paired with the exact saved model request', () => {
    const events = [
      { type: 'product/model-result-v1', data: { candidatePageId: 'page', status: 'completed', text: 'unpaired' } },
      { type: 'product/model-request-v1', data: { candidatePageId: 'page', user: 'same' } },
      { type: 'product/model-result-v1', data: { candidatePageId: 'other', status: 'completed', text: 'other' } },
      { type: 'product/model-result-v1', data: { candidatePageId: 'page', status: 'completed', text: 'saved' } },
      { type: 'product/model-request-v1', data: { candidatePageId: 'page', user: 'same' } },
      { type: 'product/model-result-v1', data: { candidatePageId: 'page', status: 'failed', text: 'partial' } },
      { type: 'product/model-request-v1', data: { candidatePageId: 'page', user: 'same' } },
      { type: 'product/model-request-v1', data: { candidatePageId: 'page', user: 'new question and range' } },
      { type: 'product/model-result-v1', data: { candidatePageId: 'page', status: 'completed', text: 'different window' } },
    ] as SessionEvent[]
    const request = (event: SessionEvent) => event.type === 'product/model-request-v1'
      && event.data.candidatePageId === 'page' && event.data.user === 'same'
    const result = (event: SessionEvent) => event.type === 'product/model-result-v1'
      && event.data.candidatePageId === 'page'
      ? event.data.status === 'completed' ? event.data.text : null : undefined
    expect(completedProductModelText(events, request, result,
      event => event.type === 'product/model-request-v1' && event.data.candidatePageId === 'page')).toBe('saved')
    expect(completedProductModelText(events.slice(0, 1), request, result)).toBeUndefined()
  })

  it('retains validated offsets for repeated excerpts in model proposals', () => {
    const draft = { verbatimExcerpt: 'Same.', sourcedStatement: 'Same.',
      questionIds: [String(questionId)], startHint: 6 }
    expect(parseDrafts(JSON.stringify([draft]))[0]?.startHint).toBe(6)
    expect(() => parseDrafts(JSON.stringify([{ ...draft, startHint: -1 }]))).toThrow(/invalid draft/u)
  })

  it('recovers a wrong offset only when the exact excerpt has one location', async () => {
    const excerpt = 'Example supports export.'
    const run = (content: string) => runProductInvestigation({ product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }, { ...adapters,
      web: { ...adapters.web, fetch: async () => ({ url: 'https://example.com/features', statusCode: 200,
        truncated: false, body: { kind: 'text', content } }) },
      proposeEvidence: async () => [{ verbatimExcerpt: excerpt, sourcedStatement: excerpt,
        questionIds: [questionId], startHint: 5 }] })
    const unique = await run(excerpt)
    expect(unique.evidence).toMatchObject([{ locator: { kind: 'text_range', start: 0 } }])
    expect(unique.run.failures).toHaveLength(0)
    const repeated = await run(`${excerpt} ${excerpt}`)
    expect(repeated.evidence).toHaveLength(0)
    expect(repeated.run.failures).toMatchObject([{ message: 'Fragment 1, draft 0: invalid_start_hint' }])
  })

  it('delivers a cited report with scope limitations and unanswered questions', async () => {
    const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }, adapters)
    expect(result.run.state).toBe('completed')
    expect(result.run.outcome).toBe('partial_success')
    expect(result.evidence).toHaveLength(1)
    expect(result.claims).toHaveLength(1)
    expect(result.claims[0]?.evidenceSnapshot.evidenceItems[0]?.contentHash).toBe(result.evidence[0]?.contentHash)
    expect(result.gaps).toMatchObject([{ questionId: otherQuestionId, status: 'open' }])
    expect(result.delivery.status).toBe('final')
    expect(reports.at(-1)).toContain('[来源](https://example.com/features)')
    expect(result.assessment.status).toBe('ready')
    expect(result.delivery.reasons).toEqual([])
    expect(result.delivery.report?.limitations).toContain('Cross-site judgments do not prove publisher independence or product behavior.')
    expect(reports.at(-1)).not.toContain('交付未达标原因')
    expect(reports.at(-1)).toContain('检索与取证范围')
    expect(reports.at(-1)).toContain('候选网页 1 个；入选 1 个；已获取正文 1 个')
    expect(reports.at(-1)).toContain('搜索结果仅用于发现候选网页')
    const report = reports.at(-1)!
    expect(report).toContain('内容限制与未回答问题')
    expect(report.indexOf('## 产品洞察')).toBeGreaterThan(0)
    expect(report.indexOf('## 产品洞察')).toBeLessThan(report.indexOf('## 证据附录'))
    expect(report).not.toContain('关键来源陈述：')
    expect(report).not.toContain('置信度：低')
  })

  it('delivers an unregistered external source under the confirmed directions', async () => {
    const external = 'https://review.test/example'
    const focusPlan: ProductPlan = { schemaVersion: 1, planId: plan.planId, version: 1, productId,
      questions: plan.questions, scope: plan.scope, approval: plan.approval,
      focus: { categories: ['performance'] } }
    const result = await runProductInvestigation({ product, plan: focusPlan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }, { ...adapters,
      web: { search: async () => ({ sources: [{ url: external, title: 'Example review' }], truncated: false }),
        fetch: async () => ({ url: external, statusCode: 200, truncated: false,
          body: { kind: 'text', content: 'Example supports export.' } }) } })
    expect(result.evidence).toHaveLength(1)
    expect(result.delivery.status).toBe('final')
    expect(reports.at(-1)).not.toContain('未登记的外部站点')
  })

  it('delivers a grounded report with unanswered questions and missing independent support disclosed', async () => {
    const synthesizeReport = vi.fn<NonNullable<ProductInvestigationAdapters['synthesizeReport']>>(async (material) => {
      expect(material.questions).toHaveLength(2)
      expect(material.questions[0]?.evidence).toHaveLength(1)
      expect(material.questions[0]?.limitations?.join(' ')).not.toContain('缺少符合要求的独立来源佐证')
      return new Map([[String(questionId), `产品资料说明支持导出，可用于保存已有内容。[[cite:${material.questions[0]!.evidence[0]!.evidenceId}]]当前仅有单一来源，尚不能视为独立实测。`], [String(otherQuestionId), '现有材料不足以形成有依据的回答。']])
    })
    const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }, { ...adapters, synthesizeReport,
      web: { ...adapters.web, fetch: async () => ({ url: 'https://example.com/features', statusCode: 200,
        truncated: false, body: { kind: 'html', content: pageHtml('Example supports export.', 'Example Inc') } }) } })
    expect(synthesizeReport).toHaveBeenCalledTimes(1)
    expect(result.delivery.status).toBe('final')
    expect(result.assessment.status).toBe('ready')
    const markdown = reports.at(-1)!
    expect(markdown).toContain('## 综合回答')
    expect(markdown).toContain('产品资料说明支持导出')
    expect(markdown).toContain('### What does it cost?')
    expect(markdown).toContain('现有材料不足以形成有依据的回答')
    expect(markdown).toContain('保存已有内容[\\[1\\]](<https://example.com/features>)。当前')
    expect(markdown).not.toContain('## 产品分析')
  })


  it('keeps valid sibling reviews and discloses missing records without downgrading delivery', async () => {
    const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }, { ...adapters,
      proposeEvidence: async () => ['First export fact.', 'Second export fact.'].map(sourcedStatement => ({
        verbatimExcerpt: 'Example supports export.', sourcedStatement, questionIds: [questionId] })),
      reviewEvidence: async evidence => evidence.slice(0, 1).map(item => ({ evidenceId: item.evidenceId,
        verdict: 'supported', questionIds: [otherQuestionId], rationale: 'The excerpt answers this approved question.' })) })
    expect(result.evidence).toHaveLength(2)
    expect(result.reviews).toHaveLength(1)
    expect(result.claims).toHaveLength(1)
    expect(result.claims[0]?.questionIds).toEqual([questionId])
    expect(result.delivery.status).toBe('final')
    expect(reports.at(-1)).toContain('未取得有效的原文支持审核记录')
    expect(reports.at(-1)).toContain('与提取阶段的问题归属不同')
  })

  it('delivers an explicit unanswered report when every source statement is unsupported', async () => {
    const synthesizeReport = vi.fn<NonNullable<ProductInvestigationAdapters['synthesizeReport']>>()
    const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }, { ...adapters, synthesizeReport,
      reviewEvidence: async evidence => evidence.map(item => ({ evidenceId: item.evidenceId,
        verdict: 'unsupported', questionIds: [], rationale: 'The excerpt does not establish the statement.' })) })
    expect(result.evidence.length).toBeGreaterThan(0)
    expect(result.claims).toHaveLength(0)
    expect(result.delivery.status).toBe('final')
    expect(synthesizeReport).not.toHaveBeenCalled()
    expect(reports.at(-1)).toContain('现有材料不足以形成有依据的产品判断')
    expect(reports.at(-1)).toContain('摘录不支持该陈述')
    expect(reports.at(-1)).not.toContain('交付未达标原因')
  })

  it('passes scope limitations with supported evidence to synthesis', async () => {
    const synthesizeReport = vi.fn(async () => new Map([[String(questionId), '资料支持导出；适用地区和版本尚未确认。'], [String(otherQuestionId), '现有材料不足以形成有依据的回答。']]))
    const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }, { ...adapters, synthesizeReport })
    expect(result.evidence).toHaveLength(1)
    expect(result.delivery.status).toBe('final')
    expect(synthesizeReport).toHaveBeenCalledOnce()
    expect(reports.at(-1)).toContain('## 综合回答')
    expect(reports.at(-1)).toContain('地区缺失或与计划要求不一致')
  })

  it('discloses truncated and failed searches without exposing provider errors', async () => {
    let calls = 0
    const search = vi.fn(async () => {
      if (++calls === 1) return { sources: [
        { url: 'https://example.com/features', title: 'Example features' }], truncated: true }
      throw new Error('provider secret=private-token')
    })
    const scopedPlan = { ...plan, scope: 'Current features <img src=x onerror=alert(1)>' }
    const result = await runProductInvestigation({ product, plan: scopedPlan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }, { ...adapters,
      web: { ...adapters.web, search } })
    expect(result.delivery.status).toBe('final')
    expect(reports.at(-1)).toContain('返回 1 条；新增候选 1 个；检索覆盖受限')
    expect(reports.at(-1)).toContain('What does it cost?：失败')
    expect(reports.at(-1)).not.toContain('private-token')
    expect(reports.at(-1)).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(reports.at(-1)).not.toContain('<img')
  })

  it('keeps search failures and limited coverage as disclosures when usable claims remain', async () => {
    let calls = 0
    const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }, { ...adapters,
      web: { search: async () => {
        if (++calls > 1) throw new Error('private search diagnostic')
        return { sources: [{ url: 'https://example.com/features' }], truncated: true }
      }, fetch: async request => ({ url: request.url, statusCode: 200, truncated: false,
        body: { kind: 'html', content: pageHtml('Example supports export.', 'Example Inc') } }) } })
    expect(result.run.failures.length).toBeGreaterThan(0)
    expect(result.assessment.status).toBe('ready')
    expect(result.delivery.status).toBe('final')
    const markdown = reports.at(-1)!
    expect(markdown).toContain('部分操作失败：网页发现')
    expect(markdown).toContain('检索覆盖受限')
    expect(markdown).toContain('记录未细分')
    expect(markdown).not.toContain('缺少符合要求的独立来源佐证')
    expect(markdown).not.toContain('### What does it cost?')
    expect(markdown).toContain('已核对的来源要点')
    expect(markdown).not.toContain('交付未达标原因')
    expect(markdown).not.toContain('private search diagnostic')
    const input = { product, plan, discovery: result.discovery, pages: result.pages,
      evidence: result.evidence, reviews: result.reviews, claims: result.claims,
      verifications: result.verifications, gaps: [], failures: result.run.failures, cancelled: false }
    expect(evaluateProductReport(input).status).toBe('ready')
    expect(evaluateProductReport({ ...input, failures: result.run.failures.map(failure =>
      ({ ...failure, stage: 'report' as const })) }).status).toBe('draft')
    expect(evaluateProductReport({ ...input, evidence: [] }).status).toBe('blocked')
    expect(evaluateProductReport({ ...input, discovery: { ...input.discovery,
      searches: input.discovery.searches.map(search => ({ ...search, questionId: createProductQuestionId() })) } }).status).toBe('draft')
  })

  it('passes failed selected pages and their reasons into report coverage', async () => {
    const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }, { ...adapters,
      web: { search: async () => ({ sources: [
        { url: 'https://example.com/features', title: 'Example features' },
        { url: 'https://example.com/unread', title: 'Example unread' },
      ], truncated: false }), fetch: async ({ url }) => ({ url, statusCode: url.endsWith('/unread') ? 403 : 200,
        truncated: false, body: { kind: 'text', content: 'Example supports export.' } }) },
    })
    const input = productSynthesisInput({ product, plan, discovery: result.discovery, pages: result.pages,
      evidence: result.evidence, reviews: result.reviews, claims: result.claims,
      verifications: result.verifications, gaps: result.gaps, failures: result.run.failures, cancelled: false })
    expect(input.coverage).toEqual({ selectedPages: 2, pagesRead: 1, pagesUnread: 1,
      unreadReasons: [{ title: 'Example unread', reason: 'HTTP 403，访问受限' }] })
  })

  it('delivers current cited claims and still rejects invalid source identities', async () => {
    const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } },
    { ...adapters,
      web: { search: async () => ({ sources: [
        { url: 'https://example.com/features', title: 'Example features' },
        { url: 'https://review.test/example', title: 'Example review' }], truncated: false }),
      fetch: async request => ({ url: request.url, statusCode: 200,
        truncated: false, body: { kind: 'html', content: pageHtml('Example supports export. Example costs $10.',
          request.url.includes('review.test') ? 'Review Test' : 'Example Inc') } }) },
      proposeEvidence: async (_page, _text, questions) => [
        { verbatimExcerpt: 'Example supports export.', sourcedStatement: 'Example supports export.',
          questionIds: [questions[0]!.questionId] },
        { verbatimExcerpt: 'Example costs $10.', sourcedStatement: 'Example costs $10.',
          questionIds: [questions[1]!.questionId] },
      ],
      compareClaim: async (claim, _questionId, candidates) => candidates.map(item => ({
        evidenceId: item.evidenceId, relation: item.sourcedStatement === claim.text ? 'supports' : 'unrelated',
        rationale: 'The other page states the same fact.' })) })
    expect(result.assessment.status).toBe('ready')
    expect(result.delivery.status).toBe('final')
    expect(result.delivery.report?.claimIds).toHaveLength(2)
    expect(result.verifications).toHaveLength(0)
    expect(reports.at(-1)).toContain('产品洞察报告')
    expect(reports.at(-1)).toContain('来源按实际获取记录列示')
    const changedEvidence = [{ ...result.evidence[0]!, contentHash: 'changed' }, ...result.evidence.slice(1)]
    expect(evaluateProductReport({ product, plan, discovery: result.discovery, pages: result.pages,
      evidence: changedEvidence, reviews: result.reviews, claims: result.claims,
      verifications: result.verifications, gaps: result.gaps,
      failures: result.run.failures, cancelled: false }).status).toBe('ready')
    expect(evaluateProductReport({ product: { ...product, productId: createProductId() }, plan,
      discovery: result.discovery, pages: result.pages, evidence: result.evidence,
      reviews: result.reviews, claims: result.claims, verifications: result.verifications, gaps: result.gaps,
      failures: result.run.failures, cancelled: false }).status).toBe('draft')
    const reportInput = { product, plan, discovery: result.discovery, pages: result.pages,
      evidence: result.evidence, reviews: result.reviews, claims: result.claims,
      verifications: result.verifications, gaps: result.gaps, failures: result.run.failures, cancelled: false }
    const officialSnapshots = result.pages.snapshots.items.map(snapshot => snapshot.status === 'available'
      && result.discovery.candidates.items.some(page => page.candidatePageId === snapshot.candidatePageId
        && page.url.startsWith(product.officialUrl ?? '\u0000'))
      ? { ...snapshot, declaredPublisher: 'Official Newsroom (China)' } : snapshot)
    expect(evaluateProductReport({ ...reportInput, pages: { ...result.pages,
      snapshots: { ...result.pages.snapshots, items: officialSnapshots } } }).status).toBe('ready')
    for (const changed of [
      { sourceRegionLabel: 'EU' },
      { productVersionLabel: 'v2' }, { sourceUpdatedAt: '2026-09-01T00:00:00.000Z' },
    ]) {
      const externalPage = result.discovery.candidates.items.find(page => page.url.includes('review.test'))
      const snapshots = result.pages.snapshots.items.map(snapshot => snapshot.status === 'available'
        && snapshot.candidatePageId === externalPage?.candidatePageId ? { ...snapshot, ...changed } : snapshot)
      expect(evaluateProductReport({ ...reportInput, pages: { ...result.pages,
        snapshots: { ...result.pages.snapshots, items: snapshots } } }).status).toBe('ready')
    }
    for (const declaration of [undefined, 'Another Publisher']) {
      const changed = { ...reportInput, pages: { ...result.pages, snapshots: { ...result.pages.snapshots,
        items: result.pages.snapshots.items.map((snapshot) => {
          if (snapshot.status !== 'available') return snapshot
          const updated = { ...snapshot }
          if (declaration === undefined) delete updated.declaredPublisher
          else updated.declaredPublisher = declaration
          return updated
        }) } } }
      const assessment = evaluateProductReport(changed)
      expect(assessment.status).toBe('ready')
      const material = productSynthesisInput(changed)
      expect(material.questions.flatMap(question => question.evidence).length).toBeGreaterThan(0)
      expect(renderProductReport(changed, assessment)).toContain('页面发布方未确定')
    }
    expect(evaluateProductReport({ ...reportInput, plan: { ...plan, sourcePublishers: [] } }).status).toBe('ready')
  })

  it('resumes each complete checkpoint without repeating committed source or model work', async () => {
    let retained: ProductInvestigationCheckpoint | undefined
    const lastCheckpoint = (): ProductInvestigationCheckpoint => {
      if (retained === undefined) throw new Error('No recovery checkpoint was saved')
      return retained
    }
    let interruptAt = 'evidence:1'
    const search = vi.fn(async () => ({ sources: [
      { url: 'https://example.com/features', title: 'Example features' },
      { url: 'https://review.test/example', title: 'Example review' }], truncated: false }))
    const fetch = vi.fn(async (request: { readonly url: string }) => ({ url: request.url, statusCode: 200,
      truncated: false, body: { kind: 'html' as const,
        content: pageHtml('Example supports export. Example costs $10.',
          request.url.includes('review.test') ? 'Review Test' : 'Example Inc') } }))
    const proposeEvidence = vi.fn(async (_page: unknown, _text: string,
      questions: ProductPlan['questions']) => [
      { verbatimExcerpt: 'Example supports export.', sourcedStatement: 'Example supports export.',
        questionIds: [questions[0]!.questionId] },
      { verbatimExcerpt: 'Example costs $10.', sourcedStatement: 'Example costs $10.',
        questionIds: [questions[1]!.questionId] },
    ])
    const reviewEvidence = vi.fn(adapters.reviewEvidence)
    const compareClaim = vi.fn(async (claim: Parameters<ProductInvestigationAdapters['compareClaim']>[0],
      _questionId: Parameters<ProductInvestigationAdapters['compareClaim']>[1],
      candidates: Parameters<ProductInvestigationAdapters['compareClaim']>[2]) => candidates.map(item => ({
      evidenceId: item.evidenceId, relation: item.sourcedStatement === claim.text ? 'supports' as const : 'unrelated' as const,
      rationale: 'The other page states the same fact.' })))
    const resumable: ProductInvestigationAdapters = { ...adapters, web: { search, fetch },
      proposeEvidence, reviewEvidence, compareClaim,
      saveCheckpoint: async (checkpoint) => {
        retained = checkpoint
        if (`${checkpoint.stage}:${checkpoint.nextIndex}` === interruptAt) throw new Error('Simulated restart')
      } }
    const input = { product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }
    await expect(runProductInvestigation(input, resumable)).rejects.toThrow('Simulated restart')
    expect(search).toHaveBeenCalledTimes(2)
    expect(fetch).toHaveBeenCalledTimes(2)
    // Both pages started; only the first is committed at this checkpoint.
    expect(proposeEvidence).toHaveBeenCalledTimes(2)
    interruptAt = 'claims:4'
    await expect(runProductInvestigation({ ...input, checkpoint: lastCheckpoint() }, resumable))
      .rejects.toThrow('Simulated restart')
    expect(proposeEvidence).toHaveBeenCalledTimes(3)
    expect(reviewEvidence).toHaveBeenCalledTimes(1)
    interruptAt = 'none'
    const result = await runProductInvestigation({ ...input, checkpoint: lastCheckpoint() }, resumable)
    expect(result.delivery.status).toBe('final')
    expect(search).toHaveBeenCalledTimes(2)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(proposeEvidence).toHaveBeenCalledTimes(3)
    expect(reviewEvidence).toHaveBeenCalledTimes(1)
    expect(compareClaim).not.toHaveBeenCalled()
    const fresh = { ...result.pages, snapshots: { ...result.pages.snapshots,
      items: result.pages.snapshots.items.map(snapshot => ({ ...snapshot, observedAt: '2026-11-06T01:00:00Z' })) } }
    const unchanged = reconcileProductSourceRevalidation(lastCheckpoint(), fresh, 1_000)
    expect(unchanged).toMatchObject({ unchanged: true, checkpoint: { stage: 'claims',
      evidence: result.evidence, elapsedMilliseconds: 1_000 } })
    const checked = await runProductInvestigation({ ...input, checkpoint: lastCheckpoint(),
      sourceRevalidation: fresh }, resumable)
    expect(checked.delivery.status).toBe('final')
    expect(reports.at(-1)).toContain('最近复核：')
    expect(proposeEvidence).toHaveBeenCalledTimes(3)
    expect(reviewEvidence).toHaveBeenCalledTimes(1)
    expect(compareClaim).not.toHaveBeenCalled()
    const changed = { ...fresh, snapshots: { ...fresh.snapshots,
      items: fresh.snapshots.items.map((snapshot, index) => index === 0 && snapshot.status === 'available'
        ? { ...snapshot, sourceRegionLabel: 'EU' } : snapshot) } }
    const refreshed = reconcileProductSourceRevalidation(lastCheckpoint(), changed, 1_000)
    expect(refreshed).toMatchObject({ unchanged: false, checkpoint: { stage: 'claims',
      evidence: result.evidence, reviews: result.reviews, claims: result.claims } })
    const failedRevalidation = { ...fresh, snapshots: { ...fresh.snapshots, items: [] } }
    const retainedDecision = reconcileProductSourceRevalidation(lastCheckpoint(), failedRevalidation, 1_000)
    const unconfirmed = await runProductInvestigation({ ...input, checkpoint: retainedDecision.checkpoint,
      sourceRevalidation: failedRevalidation }, resumable)
    expect(unconfirmed.delivery.status).toBe('final')
    expect(reports.at(-1)).toContain('无法重新确认')
    await expect(runProductInvestigation({ ...input,
      checkpoint: { ...lastCheckpoint(), planId: createProductPlanId() } }, resumable))
      .rejects.toThrow(/does not match the approved plan/u)
    await expect(runProductInvestigation({ ...input,
      checkpoint: { ...lastCheckpoint(), elapsedMilliseconds: 21 * 60_000 },
      plan: { ...plan, limits: { maximumElapsedMinutes: 20 } } }, resumable))
      .rejects.toThrow(/time is exhausted/u)
    const rerun = await runProductInvestigation({ ...input, checkpoint: refreshed.checkpoint, sourceRevalidation: changed }, resumable)
    expect(rerun.delivery.status).toBe('final')
    expect(rerun.evidence).toEqual(result.evidence)
    expect(reports.at(-1)).toContain('依据原保存快照')
    expect(proposeEvidence).toHaveBeenCalledTimes(3)
    expect(reviewEvidence).toHaveBeenCalledTimes(1)
  })

  it('resumes a long page at its next fragment and cites offsets in the complete source', async () => {
    const body = `Example supports export.${'x'.repeat(12_500)}Example costs $10.`
    const longPlan: ProductPlan = { ...plan, limits: { maximumPageCharacters: 30_000 } }
    let retained: ProductInvestigationCheckpoint | undefined
    let interrupt = true
    const fetch = vi.fn(async (request: { readonly url: string }) => ({ url: request.url,
      statusCode: 200, truncated: false, body: { kind: 'text' as const, content: body } }))
    const proposeEvidence = vi.fn(async (_page: unknown, text: string,
      questions: ProductPlan['questions']) => text.includes('costs $10')
      ? [{ verbatimExcerpt: 'Example costs $10.', sourcedStatement: 'Example costs $10.',
        questionIds: [questions[1]!.questionId] }]
      : [{ verbatimExcerpt: 'Example supports export.', sourcedStatement: 'Example supports export.',
        questionIds: [questions[0]!.questionId] }])
    const resumable: ProductInvestigationAdapters = { ...adapters,
      web: { ...adapters.web, fetch }, proposeEvidence,
      saveCheckpoint: async (checkpoint) => {
        retained = checkpoint
        if (interrupt && checkpoint.stage === 'evidence' && checkpoint.fragmentIndex === 1) {
          throw new Error('Simulated restart after first fragment')
        }
      } }
    const input = { product, plan: longPlan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }
    await expect(runProductInvestigation(input, resumable)).rejects.toThrow('Simulated restart after first fragment')
    const priceOffset = body.indexOf('Example costs $10.')
    expect(retained).toMatchObject({ schemaVersion: 3, stage: 'evidence', nextIndex: 0, fragmentIndex: 1,
      fragmentOrder: [10_501, 0], evidence: [{ locator: { kind: 'text_range', start: priceOffset, end: body.length } }] })
    if (retained === undefined) throw new Error('Fragment checkpoint was not saved')
    const rankedCheckpoint = retained
    interrupt = false
    const result = await runProductInvestigation({ ...input, checkpoint: rankedCheckpoint }, resumable)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(proposeEvidence).toHaveBeenCalledTimes(2)
    expect(proposeEvidence.mock.calls[1]?.[1]).toBe(body.slice(0, 12_000))
    expect(result.evidence.map(item => item.locator)).toEqual([
      { kind: 'text_range', start: priceOffset, end: body.length },
      { kind: 'text_range', start: 0, end: 24 },
    ])
    expect(result.run.failures).toHaveLength(0)
    await expect(runProductInvestigation({ ...input, checkpoint: { ...rankedCheckpoint, fragmentOrder: [10_502, 0] } }, resumable))
      .rejects.toThrow(/fragment order does not match captured source text/u)
    const { fragmentOrder: _rankedOrder, ...previousCheckpoint } = rankedCheckpoint
    await expect(runProductInvestigation({ ...input, checkpoint: previousCheckpoint }, resumable)).rejects.toThrow(/stage cursor/u)
    const versionTwo = await runProductInvestigation({ ...input,
      checkpoint: { ...previousCheckpoint, schemaVersion: 2, evidence: result.evidence.slice(1) } }, resumable)
    expect(proposeEvidence.mock.calls[2]?.[1]).toBe(body.slice(10_501))
    expect(versionTwo.evidence.map(item => item.locator)).toEqual([...result.evidence].reverse().map(item => item.locator))
    const legacy = await runProductInvestigation({ ...input, plan }, resumable)
    expect(legacy.pages.snapshots.status).toBe('success')
    expect(proposeEvidence).toHaveBeenCalledTimes(4)
    const partial = await runProductInvestigation(input, { ...resumable,
      proposeEvidence: async (page, text, questions) => {
        if (text.includes('costs $10')) throw new Error('Second fragment unavailable')
        return proposeEvidence(page, text, questions)
      } })
    expect(partial.evidence).toHaveLength(1)
    expect(partial.delivery.status).toBe('final')
    expect(partial.run.failures).toMatchObject([{ stage: 'extraction', category: 'unknown' }])
  })

  it('recovers boundary excerpts and avoids duplicate evidence across overlapping windows', async () => {
    const repeated = 'Example supports export.'
    const boundary = 'Example costs $10.'
    const body = `${'a'.repeat(11_000)}${repeated}${'b'.repeat(966)}${boundary}${'c'.repeat(2_000)}`
    const longPlan: ProductPlan = { ...plan, limits: { maximumPageCharacters: 30_000 },
      questions: [{ questionId, text: 'What can it export?' }, { questionId: otherQuestionId, text: 'What does it cost?' }] }
    let retained: ProductInvestigationCheckpoint | undefined
    let interrupt = true
    const proposeEvidence = vi.fn(async (_page: unknown, text: string,
      questions: ProductPlan['questions']) => [
      ...text.includes(repeated) ? [{ verbatimExcerpt: repeated, sourcedStatement: repeated,
        questionIds: [questions[0]!.questionId] }] : [],
      ...text.includes(boundary) ? [{ verbatimExcerpt: boundary, sourcedStatement: boundary,
        questionIds: [questions[1]!.questionId] }] : [],
    ])
    const resumable: ProductInvestigationAdapters = { ...adapters,
      web: { ...adapters.web, fetch: async request => ({ url: request.url, statusCode: 200,
        truncated: false, body: { kind: 'text', content: body } }) }, proposeEvidence,
      saveCheckpoint: async (checkpoint) => {
        retained = checkpoint
        if (interrupt && checkpoint.stage === 'evidence' && checkpoint.fragmentIndex === 1) {
          throw new Error('Simulated restart after first window')
        }
      } }
    const input = { product, plan: longPlan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }
    await expect(runProductInvestigation(input, resumable)).rejects.toThrow('Simulated restart after first window')
    expect(retained).toMatchObject({ schemaVersion: 3, fragmentOverlapCharacters: 1_499, fragmentOrder: [0, 10_501] })
    if (retained === undefined) throw new Error('Fragment checkpoint was not saved')
    const firstCheckpoint = retained
    interrupt = false
    const result = await runProductInvestigation({ ...input, checkpoint: firstCheckpoint }, resumable)
    expect(proposeEvidence).toHaveBeenCalledTimes(2)
    expect(result.evidence.map(item => item.locator)).toEqual([
      { kind: 'text_range', start: 11_000, end: 11_000 + repeated.length },
      { kind: 'text_range', start: 11_990, end: 11_990 + boundary.length },
    ])
    expect(result.run.failures).toHaveLength(0)
    const { fragmentOverlapCharacters: _oldField, fragmentOrder: _rankedOrder, ...legacyCheckpoint } = firstCheckpoint
    proposeEvidence.mockClear()
    await expect(runProductInvestigation({ ...input, checkpoint: legacyCheckpoint }, resumable))
      .rejects.toThrow(/invalid stage cursor/u)
    const legacy = await runProductInvestigation({ ...input,
      checkpoint: { ...legacyCheckpoint, schemaVersion: 1 } }, resumable)
    expect(proposeEvidence).toHaveBeenCalledTimes(1)
    expect(proposeEvidence.mock.calls[0]?.[1]).toBe(body.slice(12_000))
    expect(legacy.evidence).toHaveLength(1)
    await expect(runProductInvestigation({ ...input, checkpoint: {
      ...firstCheckpoint, fragmentOverlapCharacters: 12 } }, resumable)).rejects.toThrow(/invalid stage cursor/u)
    await expect(runProductInvestigation({ ...input, checkpoint: {
      ...firstCheckpoint, schemaVersion: 1 } }, resumable)).rejects.toThrow(/invalid stage cursor/u)
  })

  it('prioritizes questions without excerpts and preserves the order and allowances across source revalidation', async () => {
    const official = 'https://example.com/features'
    const review = 'https://review.test/example'
    const feature = 'Example supports export.'
    const price = 'Example costs $10.'
    const body = `${feature} ${'x'.repeat(48_000 - feature.length - price.length - 2)} ${price}`
    const rankedPlan: ProductPlan = { ...plan, limits: { maximumPageCharacters: 48_000 },
      questions: [{ questionId, text: 'What can it export?' }, { questionId: otherQuestionId, text: 'What does it cost?' }] }
    const proposeEvidence = vi.fn<ProductInvestigationAdapters['proposeEvidence']>(async (_page, text) => [
      ...text.includes(feature) ? [{ verbatimExcerpt: feature, sourcedStatement: feature, questionIds: [questionId] }] : [],
      ...text.includes(price) ? [{ verbatimExcerpt: price, sourcedStatement: price, questionIds: [otherQuestionId] }] : [],
    ])
    let saved: ProductInvestigationCheckpoint | undefined
    const setup: ProductInvestigationAdapters = { ...adapters, proposeEvidence,
      web: { search: async () => ({ sources: [{ url: official, title: 'Example export features' }, { url: review }], truncated: false }),
        fetch: async ({ url }) => ({ url, statusCode: 200, truncated: false,
          body: { kind: 'text', content: url === official ? feature : body } }) },
      saveCheckpoint: async (checkpoint) => {
        if (checkpoint.fragmentIndex === 1) {
          saved = checkpoint
          throw new Error('Interrupted after the first ranked window')
        }
      } }
    const input = { product, plan: rankedPlan, maxResultsPerQuery: 4, extractionMethod: { name: 'review', version: '1' } }
    await expect(runProductInvestigation(input, setup)).rejects.toThrow('Interrupted after the first ranked window')
    if (saved === undefined) throw new Error('Ranked checkpoint was not saved')
    expect(saved.discovery.candidates.items.map(page => page.url)).toEqual([official, review])
    expect(saved.evidence.map(item => item.verbatimExcerpt)).toEqual([feature, price])
    expect(saved.fragmentOrder).toEqual([42_004, 0, 10_501, 21_002, 31_503])
    const fresh = { ...saved.pages, snapshots: { ...saved.pages.snapshots, items: saved.pages.snapshots.items.map((snapshot, index) =>
      index === 0 && snapshot.status === 'available' ? { ...snapshot, sourceRegionLabel: 'EU' } : snapshot) } }
    const reconciled = reconcileProductSourceRevalidation(saved, fresh, 1_000)
    expect(reconciled.checkpoint).toMatchObject({ nextIndex: saved.nextIndex, fragmentIndex: 1, fragmentOrder: saved.fragmentOrder })
    const result = await runProductInvestigation({ ...input, checkpoint: reconciled.checkpoint, sourceRevalidation: fresh },
      { ...setup, saveCheckpoint: async () => {} })
    expect(proposeEvidence.mock.calls.filter(call => call[0].url === review).map(call => [call[4]?.start, call[5]]))
      .toEqual([42_004, 0, 10_501, 21_002, 31_503].map(start => [start, Number.MAX_SAFE_INTEGER]))
    expect(result.evidence.find(item => item.verbatimExcerpt === price))
      .toEqual(saved.evidence.find(item => item.verbatimExcerpt === price))
  })

  it('splits a failed evidence-model window once and keeps successful child evidence', async () => {
    const body = `Example supports export.${'x'.repeat(9_500)}Example costs $10.`
    const calls: { readonly length: number; readonly allowance?: number; readonly start?: number }[] = []
    const proposeEvidence: ProductInvestigationAdapters['proposeEvidence'] = async (
      _page, text, questions, _signal, fragment, allowance) => {
      calls.push({ length: text.length, ...allowance === undefined ? {} : { allowance },
        ...fragment === undefined ? {} : { start: fragment.start } })
      if (text.length > 7_000) throw new SyntaxError('Evidence response was malformed')
      return [
        ...text.includes('Example supports export.')
          ? [{ verbatimExcerpt: 'Example supports export.', sourcedStatement: 'Example supports export.',
            questionIds: [questions[0]!.questionId] }] : [],
        ...text.includes('Example costs $10.')
          ? [{ verbatimExcerpt: 'Example costs $10.', sourcedStatement: 'Example costs $10.',
            questionIds: [questions[1]!.questionId] }] : [],
      ]
    }
    const recovery: ProductInvestigationAdapters = { ...adapters,
      web: { ...adapters.web, fetch: async request => ({ url: request.url, statusCode: 200,
        truncated: false, body: { kind: 'text', content: body } }) },
      proposeEvidence, recoverEvidenceFailure: error => error instanceof SyntaxError }
    const input = { product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }
    const result = await runProductInvestigation(input, recovery)
    expect(calls.map(call => call.allowance)).toEqual([Number.MAX_SAFE_INTEGER,
      Math.ceil(Number.MAX_SAFE_INTEGER / 2), Math.floor(Number.MAX_SAFE_INTEGER / 2)])
    expect(calls[1]?.length).toBeLessThan(calls[0]!.length)
    expect(calls[2]?.length).toBeLessThan(calls[0]!.length)
    expect(calls[2]?.start).toBeGreaterThan(0)
    expect(result.evidence.map(item => item.verbatimExcerpt)).toEqual([
      'Example supports export.', 'Example costs $10.',
    ])
    expect(result.run.failures).toHaveLength(0)
    const partial = await runProductInvestigation(input, { ...recovery,
      proposeEvidence: async (page, text, questions, signal, fragment, allowance) => {
        if (text.length <= 7_000 && text.includes('costs $10')) throw new Error('Recovery child unavailable')
        return proposeEvidence(page, text, questions, signal, fragment, allowance)
      } })
    expect(partial.evidence).toHaveLength(1)
    expect(partial.run.failures[0]?.stage).toBe('extraction')
    expect(partial.run.failures[0]?.message).toContain('recovery 2: Recovery child unavailable')
    expect(partial.delivery.status).toBe('final')
  })

  it('uses one same-window retry without starting a split when the retry output is invalid', async () => {
    const body = `Example supports export.${'x'.repeat(9_500)}`
    const temporary = new Error('Transient model failure')
    const proposeEvidence = vi.fn<ProductInvestigationAdapters['proposeEvidence']>()
      .mockRejectedValueOnce(temporary)
      .mockRejectedValue(new SyntaxError('Invalid evidence output'))
    const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }, {
      ...adapters,
      web: { ...adapters.web, fetch: async ({ url }) => ({ url, statusCode: 200,
        truncated: false, body: { kind: 'text', content: body } }) },
      proposeEvidence,
      recoverEvidenceFailure: error => error === temporary ? 'retry' : error instanceof SyntaxError,
    })
    expect(proposeEvidence).toHaveBeenCalledTimes(2)
    expect(proposeEvidence.mock.calls[1]).toEqual(proposeEvidence.mock.calls[0])
    expect(result.evidence).toEqual([])
    expect(result.run.failures).toMatchObject([{ stage: 'extraction', message: 'Fragment 1: Invalid evidence output' }])
  })

  it('counts transient retries and split children against the same page call cap', async () => {
    const temporary = new Error('Transient model failure')
    const seen = new Set<number>()
    const proposeEvidence = vi.fn<ProductInvestigationAdapters['proposeEvidence']>(async (
      _page, _text, _questions, _signal, fragment, _allowance) => {
      if (_text.length === 12_000 && (fragment?.start ?? 0) < 31_503) throw new SyntaxError('Invalid evidence output')
      if (fragment !== undefined && fragment.start >= 31_503 && !seen.has(fragment.start)) {
        seen.add(fragment.start)
        throw temporary
      }
      return []
    })
    const result = await runProductInvestigation({ product, plan: { ...plan, limits: { maximumPageCharacters: 48_000 } },
      maxResultsPerQuery: 4, extractionMethod: { name: 'review', version: '1' } }, {
      ...adapters,
      web: { ...adapters.web, fetch: async ({ url }) => ({ url, statusCode: 200,
        truncated: false, body: { kind: 'text', content: 'x'.repeat(48_000) } }) },
      proposeEvidence,
      recoverEvidenceFailure: error => error === temporary ? 'retry' : error instanceof SyntaxError,
    })
    expect(proposeEvidence).toHaveBeenCalledTimes(12)
    expect(proposeEvidence.mock.calls.slice(-3).map(call => call[4]?.start)).toEqual([31_503, 31_503, 42_004])
    expect(result.run.failures).toMatchObject([{ stage: 'extraction', message: 'Fragment 5: Transient model failure' }])
  })

  it('cancels the evidence retry wait and saves elapsed time without advancing the recovery cursor', async () => {
    const controller = new AbortController()
    const retryScheduled = Promise.withResolvers<undefined>()
    const proposeEvidence = vi.fn<ProductInvestigationAdapters['proposeEvidence']>()
      .mockRejectedValue(new Error('Transient model failure'))
    const checkpoints: ProductInvestigationCheckpoint[] = []
    const run = runProductInvestigation({ product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }, {
      ...adapters, proposeEvidence,
      saveCheckpoint: async (saved) => { checkpoints.push(saved) },
      recoverEvidenceFailure: () => { retryScheduled.resolve(undefined); return 'retry' },
    }, controller.signal)
    try {
      await retryScheduled.promise
      controller.abort()
      const result = await run
      expect(proposeEvidence).toHaveBeenCalledTimes(1)
      expect(result.run.state).toBe('cancelled')
      expect(result.run.failures).toEqual([])
      expect(checkpoints).toHaveLength(2)
      expect(checkpoints[0]).toMatchObject({ stage: 'pages', nextIndex: 0 })
      const [first, second] = checkpoints
      expect({ ...second, elapsedMilliseconds: first!.elapsedMilliseconds }).toEqual(first)
      expect(second!.elapsedMilliseconds).toBeGreaterThan(first!.elapsedMilliseconds)
    } finally {
      controller.abort()
      await run
    }
  })

  it('retains differing source statements for synthesis without a separate comparison call', async () => {
    const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }, {
      ...adapters,
      web: { search: async () => ({ sources: [
        { url: 'https://example.com/features', title: 'Example features' },
        { url: 'https://review.test/example', title: 'Example review' }], truncated: false }),
      fetch: async request => ({ url: request.url, statusCode: 200, truncated: false,
        body: { kind: 'html', content: pageHtml(request.url.includes('review.test')
          ? 'Example supports export. Example costs $20.'
          : 'Example supports export. Example costs $10.',
        request.url.includes('review.test') ? 'Review Test' : 'Example Inc') } }) },
      proposeEvidence: async (_page, text, questions) => [
        { verbatimExcerpt: 'Example supports export.', sourcedStatement: 'Example supports export.',
          questionIds: [questions[0]!.questionId] },
        { verbatimExcerpt: text.includes('$20') ? 'Example costs $20.' : 'Example costs $10.',
          sourcedStatement: text.includes('$20') ? 'Example costs $20.' : 'Example costs $10.',
          questionIds: [questions[1]!.questionId] },
      ],
      compareClaim: async (claim, _questionId, candidates) => candidates.map(item => ({
        evidenceId: item.evidenceId, relation: item.sourcedStatement === claim.text ? 'supports' : 'contradicts',
        rationale: 'The stated prices disagree under the same scope.' })),
    })
    expect(result.assessment.status).toBe('ready')
    expect(result.verifications).toEqual([])
    expect(result.claims.some(claim => claim.text.includes('$10'))).toBe(true)
    expect(result.claims.some(claim => claim.text.includes('$20'))).toBe(true)
    expect(reports.at(-1)).not.toContain('### 跨来源核对')
    for (const relation of ['uncertain', 'contradicts'] as const) {
      const claim = result.claims.find(item => item.questionIds.includes(otherQuestionId))!
      const candidate = result.evidence.find(item => item.questionIds.includes(otherQuestionId)
        && !claim.evidenceLinks.some(link => link.evidenceId === item.evidenceId))!
      const historical = { product, plan, discovery: result.discovery, pages: result.pages,
        evidence: result.evidence, reviews: result.reviews, claims: result.claims,
        verifications: [{ questionId: otherQuestionId, claimId: claim.claimId, complete: true,
          judgments: [{ evidenceId: candidate.evidenceId, relation, rationale: 'Different test conditions.' }] }],
        gaps: result.gaps, failures: result.run.failures, cancelled: false }
      const assessment = evaluateProductReport(historical)
      expect(assessment.status).toBe('ready')
      const material = productSynthesisInput(historical)
      const statements = material.questions.flatMap(question => question.evidence.map(item => item.sourcedStatement))
      expect(statements).toContain('Example costs $10.')
      expect(statements).toContain('Example costs $20.')
      expect(renderProductReport(historical, assessment)).toContain('Different test conditions')
    }

  })

  it('delivers maker-only claims while disclosing missing independent support', async () => {
    const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }, {
      ...adapters,
      web: { ...adapters.web, fetch: async () => ({ url: 'https://example.com/features',
        statusCode: 200, truncated: false,
        body: { kind: 'html', content: pageHtml('Example supports export. Example costs $10.', 'Example Inc') } }) },
      proposeEvidence: async (_page, _text, questions) => [
        { verbatimExcerpt: 'Example supports export.', sourcedStatement: 'Example supports export.',
          questionIds: [questions[0]!.questionId] },
        { verbatimExcerpt: 'Example costs $10.', sourcedStatement: 'Example costs $10.',
          questionIds: [questions[1]!.questionId] },
      ],
    })
    expect(result.claims).toHaveLength(2)
    expect(result.assessment.status).toBe('ready')
    expect(result.assessment.reasons.filter(reason => reason.includes('No approved independent publisher'))).toHaveLength(0)
    expect(reports.at(-1)).not.toContain('缺少符合要求的独立来源佐证')
  })

  it('rejects an unapproved revision before calling providers', async () => {
    await expect(runProductInvestigation({ product, plan: { ...plan, version: 2 }, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }, adapters)).rejects.toThrow(/approved plan version/u)
  })

  it('keeps an unsupported statement out of claims and marks its question unanswered', async () => {
    const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } },
    { ...adapters, reviewEvidence: async evidence => evidence.map(item => ({ evidenceId: item.evidenceId,
      verdict: 'unsupported', questionIds: [],
      rationale: 'The excerpt does not establish the broader statement.' })) })
    expect(result.evidence).toHaveLength(1)
    expect(result.claims).toHaveLength(0)
    expect(result.gaps).toHaveLength(2)
    expect(reports.at(-1)).toContain('当前没有通过原文支持审核的材料')
    expect(reports.at(-1)).toContain('The excerpt does not establish the broader statement')
  })

  it('rejects incomplete semantic judgments without admitting any claim', async () => {
    const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } },
    { ...adapters, reviewEvidence: async () => [] })
    expect(result.claims).toHaveLength(0)
    expect(result.run.failures.some(failure => failure.stage === 'analysis'
      && failure.message.includes('Missing or invalid'))).toBe(true)
  })

  it('leaves unanswered questions for a later investigation despite legacy gap allowances', async () => {
    const scopedPlan = { ...plan, limits: { maximumCandidatePages: 2,
      maximumElapsedMinutes: 10, maximumGapSearches: 1, maximumGapReads: 1 } }
    const search = vi.fn(async (request: { readonly query: string }) => ({ sources: [{
      url: request.query.includes('site:') ? 'https://review.test/example' : 'https://example.com/features',
      title: 'Example product' }], truncated: false }))
    const result = await runProductInvestigation({ product, plan: scopedPlan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }, { ...adapters,
      web: { ...adapters.web, search, fetch: async request => ({ url: request.url,
        statusCode: 200, truncated: false, body: { kind: 'html', content: pageHtml('Example supports export.',
          request.url.includes('review.test') ? 'Review Test' : 'Example Inc') } }) },
      reviewEvidence: async () => [] })
    expect(result.run.failures.some(failure => failure.stage === 'analysis')).toBe(true)
    expect(result.discovery.searches.some(item => item.reason === 'evidence_gap')).toBe(false)
    expect(search).toHaveBeenCalledTimes(2)
    expect(result.gaps).toHaveLength(2)
    expect(result.delivery.status).toBe('final')
  })

  it('does not search for corroboration when the key page lacks scope metadata', async () => {
    const scopedPlan: ProductPlan = { ...plan, questions: [plan.questions[0]!],
      limits: { maximumCandidatePages: 2, maximumElapsedMinutes: 10, maximumGapSearches: 1 } }
    const search = vi.fn(async (request: { readonly query: string }) => ({ sources: [{
      url: request.query.includes('site:') ? 'https://review.test/example' : 'https://example.com/features',
      title: 'Example product' }], truncated: false }))
    const result = await runProductInvestigation({ product, plan: scopedPlan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }, { ...adapters,
      web: { search, fetch: async request => ({ url: request.url, statusCode: 200, truncated: false,
        body: { kind: 'html', content: request.url.includes('review.test')
          ? pageHtml('Example supports export.', 'Review Test')
          : '<article>Example supports export.</article>' } }) },
      compareClaim: async (_claim, _question, candidates) => candidates.map(item => ({
        evidenceId: item.evidenceId, relation: 'supports', rationale: 'Same product fact.' })) })
    expect(result.discovery.searches.some(item => item.reason === 'corroboration_gap')).toBe(false)
    expect(search).toHaveBeenCalledTimes(1)
    expect(result.delivery.status).toBe('final')
  })

  it('reviews a failed batch in two bounded halves and retains the successful half', async () => {
    const statements = ['Example supports export.', 'Example supports import.',
      'Example costs $10.', 'Example offers a trial.']
    const calls: number[] = []
    const reviewEvidence: ProductInvestigationAdapters['reviewEvidence'] = async (items) => {
      calls.push(items.length)
      return items.length > 2 ? [] : adapters.reviewEvidence(items, plan.questions)
    }
    const reviewed: ProductInvestigationAdapters = { ...adapters,
      web: { ...adapters.web, fetch: async request => ({ url: request.url, statusCode: 200,
        truncated: false, body: { kind: 'text', content: statements.join(' ') } }) },
      proposeEvidence: async (_page, _text, questions) => statements.map((statement, index) => ({
        verbatimExcerpt: statement, sourcedStatement: statement,
        questionIds: [questions[index < 2 ? 0 : 1]!.questionId] })),
      reviewEvidence, recoverReviewFailure: error => error instanceof RangeError,
      compareClaim: async (_claim, _questionId, candidates) => candidates.map(item => ({
        evidenceId: item.evidenceId, relation: 'unrelated', rationale: 'Different product fact.' })) }
    const input = { product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }
    const result = await runProductInvestigation(input, reviewed)
    expect(calls).toEqual([4, 2, 2])
    expect(result.reviews).toHaveLength(4)
    expect(result.claims).toHaveLength(4)
    expect(result.run.failures).toHaveLength(0)
    let attempt = 0
    const partial = await runProductInvestigation(input, { ...reviewed,
      reviewEvidence: async (items, questions) => {
        attempt += 1
        if (attempt === 3) throw new Error('Second review half unavailable')
        return reviewEvidence(items, questions)
      } })
    expect(partial.reviews).toHaveLength(2)
    expect(partial.claims).toHaveLength(2)
    expect(partial.run.failures[0]?.message).toContain('recovery 2: Second review half unavailable')
    expect(partial.delivery.status).toBe('final')
  })

  it('never dispatches cross-source model batches even with many eligible statements', async () => {
    const scopedPlan: ProductPlan = { ...plan, questions: [plan.questions[0]!] }
    const statements = Array.from({ length: 10 }, (_, index) => index === 0
      ? 'Example supports export.' : index === 5 ? 'Example supports export in v1.'
        : `Example feature ${index}.`)
    const input = { product, plan: scopedPlan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }
    const calls: { size: number; batch: number }[] = []
    const compareClaim: ProductInvestigationAdapters['compareClaim'] = async (
      _claim, _questionId, candidates, _evidence, _pages, batchIndex) => {
      calls.push({ size: candidates.length, batch: batchIndex })
      if (candidates.length > 4) throw new RangeError('Comparison output incomplete')
      return candidates.map(item => ({ evidenceId: item.evidenceId,
        relation: item.sourcedStatement.startsWith('Example supports export') ? 'supports' : 'unrelated',
        rationale: 'The other source describes the product feature.' }))
    }
    const setup: ProductInvestigationAdapters = { ...adapters,
      web: { search: async () => ({ sources: [
        { url: 'https://example.com/features', title: 'Example features' },
        { url: 'https://review.test/example', title: 'Example review' }], truncated: false }),
      fetch: async request => ({ url: request.url, statusCode: 200, truncated: false,
        body: { kind: 'html', content: pageHtml(statements.slice(request.url.includes('review.test') ? 5 : 0,
          request.url.includes('review.test') ? 10 : 5).join(' '),
        request.url.includes('review.test') ? 'Review Test' : 'Example Inc') } }) },
      proposeEvidence: async (page, _text, questions) => statements
        .slice(page.url.includes('review.test') ? 5 : 0, page.url.includes('review.test') ? 10 : 5)
        .map(statement => ({ verbatimExcerpt: statement, sourcedStatement: statement,
          questionIds: [questions[0]!.questionId] })),
      compareClaim, recoverComparisonFailure: error => error instanceof RangeError }
    const recovered = await runProductInvestigation(input, setup)
    expect(calls).toEqual([])
    expect(recovered.verifications).toEqual([])
    expect(recovered.claims).toHaveLength(10)
    expect(recovered.run.failures).toHaveLength(0)
    expect(recovered.delivery.status).toBe('final')
  })

  it('rejects a review linked to a question outside the approved plan', async () => {
    const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } },
    { ...adapters, reviewEvidence: async evidence => evidence.map(item => ({ evidenceId: item.evidenceId,
      verdict: 'supported', questionIds: [createProductQuestionId()],
      rationale: 'The excerpt supports a different question.' })) })
    expect(result.claims).toHaveLength(0)
    expect(result.gaps).toHaveLength(2)
    expect(result.run.failures.some(failure => failure.stage === 'analysis')).toBe(true)
  })

  it('does not reread saved pages for an unanswered question', async () => {
    const scopedPlan: ProductPlan = { ...plan, limits: { maximumCandidatePages: 2, maximumGapReads: 1 } }
    const proposeEvidence = vi.fn(async () => [])
    const search = vi.fn((...args: Parameters<typeof adapters.web.search>) => adapters.web.search(...args))
    const result = await runProductInvestigation({ product, plan: scopedPlan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }, { ...adapters,
      web: { ...adapters.web, search }, proposeEvidence })
    expect(search).toHaveBeenCalledTimes(2)
    expect(proposeEvidence).toHaveBeenCalledTimes(1)
    expect(result.gaps).toHaveLength(2)
  })

  it.each(['linked', 'unconfirmed', 'disabled'] as const)('uses one reviewed support document or an approved gap search (%s)', async (mode) => {
    const meeting = { ...product, name: 'Systems Forum', officialUrl: 'https://forum.example/2025/' }
    const scoped: ProductPlan = { ...plan, conference: { edition: '2025', agendaUrl: meeting.officialUrl },
      questions: [{ questionId, text: 'What migration steps are needed?', searchQueries: ['Systems Forum 2025 talks'] }],
      limits: { maximumCandidatePages: 6, maximumGapSearches: mode === 'disabled' ? 0 : 1 } }
    const guide = 'https://language.example/docs/migration/'
    const talk = meeting.officialUrl + 'talks/1'
    const fallback = meeting.officialUrl + 'talks/2'
    const opened: string[] = [], queries: string[] = []
    const run = await runProductInvestigation({ product: meeting, plan: scoped, maxResultsPerQuery: 5,
      extractionMethod: { name: 'test', version: '1' } }, { ...adapters,
      web: { search: async ({ query }) => {
        if (!opened.length) return { sources: [], truncated: false }
        queries.push(query)
        return { sources: [{ url: fallback, title: 'Systems Forum 2025 migration session' }], truncated: false }
      }, fetch: async ({ url }) => {
        opened.push(url)
        const body = url === meeting.officialUrl ? '<a href="talks/1">Compiler changes</a>'
          : url === talk ? '<a href="' + guide + '">Compiler Migration Guide</a>' : '<a href="/more">More</a>'
        return { url, statusCode: 200, truncated: false, body: { kind: 'html',
          content: '<main><h1>Systems Forum 2025 official materials</h1><p>Compiler performance and programming language changes.</p>' + body + '</main>' } }
      } },
      summarizePage: (page, snapshot, text, signal) => readReviewedProductPage(page, snapshot, text, scoped,
        async (phase, _system, _user, accept) => {
          if (phase === 'review') return accept('{"checked":[1],"edits":[]}')
          const agenda = page.url === meeting.officialUrl
          const note = mode === 'linked' && page.url === talk ? 'Compiler Migration Guide' : 'Compiler implementation'
          return accept(JSON.stringify({ paragraphs: [agenda ? '【本届议程】Systems Forum 2025' : '【本届原始材料】' + note],
            followUpLinks: agenda ? [{ id: 'L1', reason: 'Q1 Compiler' }] : [] }))
        }, signal),
    })
    expect(opened).toEqual([meeting.officialUrl, talk, ...mode === 'disabled' ? [] : [mode === 'linked' ? guide : fallback]])
    if (mode === 'linked') {
      expect(run.discovery.candidates.items.find(p => p.url === guide)?.conferenceSupplement).toBe('documentation')
      expect(run.pageSummaries?.at(-1)?.paragraphs[0]).toMatch(/^【其他材料】/u)
    }
    expect(queries).toHaveLength(mode === 'unconfirmed' ? 1 : 0)
    expect(queries.every(q => q.includes('migration'))).toBe(true)
  })

  it('previews a directory before web recovery and reads one related subject without recursively opening links', async () => {
    const meeting = { ...product, name: 'Systems Forum', officialUrl: 'https://forum.example/2025/' }
    const scoped: ProductPlan = { ...plan, conference: { edition: '2025', agendaUrl: meeting.officialUrl },
      questions: [{ questionId, text: 'Alpha、Beta 各有哪些专场？', searchQueries: ['Systems Forum 2025 talks'] }] }
    const opened: string[] = []
    const rows = [
      '<a href="talks/1">Rendering<span hidden data-description="Rendering on Alpha"></span></a>'
        + '<a href="talks/2" data-platform="Alpha|Beta">General overview</a>',
      'Alpha rendering details <a href="3">Beta implementation</a>',
      'Beta implementation details <a href="4">Alpha extras</a>',
    ]
    const run = await runProductInvestigation({ product: meeting, plan: scoped, maxResultsPerQuery: 5,
      extractionMethod: { name: 'test', version: '1' } }, { ...adapters,
      web: { search: async () => ({ sources: [], truncated: false }),
        fetch: async ({ url }) => {
          opened.push(url)
          return { url, statusCode: 200, truncated: false, body: { kind: 'html',
            content: '<main><h1>Systems Forum 2025 official materials</h1>' + rows[opened.length - 1] + '</main>' } }
        } },
      summarizePage: (page, snapshot, text, signal) => readReviewedProductPage(page, snapshot, text, scoped,
        async (phase, _system, user, accept) => {
          if (phase === 'review') return accept('{"checked":[1],"edits":[]}')
          const request = JSON.parse(user)
          const index = page.url === meeting.officialUrl
          if (index) {
            expect(request.linkedMaterials[0].conferencePreview.description).toBe('Rendering on Alpha')
            expect(request.pageText).not.toContain('Rendering on Alpha')
          }
          return accept(JSON.stringify({ paragraphs: [index ? '【本届议程】Systems Forum 2025'
            : '【本届原始材料】' + text], followUpLinks: index ? []
            : (request.linkedMaterials ?? []).map((l: { id: string }) => ({ id: l.id, reason: '核对实现' })) }))
        }, signal),
    })
    expect(opened).toEqual([meeting.officialUrl, meeting.officialUrl + 'talks/1', meeting.officialUrl + 'talks/3'])
    expect(run.discovery.searches.some(s => s.reason === 'evidence_gap')).toBe(false)
    expect(run.pageSummaries?.[1]?.conferenceRelatedLinks).toHaveLength(1)
    expect(run.pageSummaries?.[1]?.followUpLinks).toEqual([])
    expect(run.pageSummaries?.[2]?.conferenceRelatedLinks).toBeUndefined()
  })

  it.each(['hit', 'empty', 'disabled'] as const)('targets a missing conference subject after review (%s)', async (mode) => {
    const meeting = { ...product, name: 'Systems Forum', officialUrl: 'https://forum.example/2025/talks/10/' }
    const scoped: ProductPlan = { ...plan, conference: { edition: '2025' },
      questions: [{ questionId, text: 'Alpha、Beta 各有哪些专场？', searchQueries: ['Systems Forum 2025 talks'] }],
      limits: { maximumCandidatePages: 3, maximumGapSearches: mode === 'disabled' ? 0 : 1 } }
    const url = 'https://forum.example/2025/talks/42'
    const queries: string[] = []
    const reads: string[] = []
    const checkpoints: ProductInvestigationCheckpoint[] = []
    const input = { product: meeting, plan: scoped, maxResultsPerQuery: 5, extractionMethod: { name: 'test', version: '1' } }
    const testAdapters: ProductInvestigationAdapters = { ...adapters,
      saveCheckpoint: async (saved) => { checkpoints.push(saved) },
      web: { search: async ({ query }) => {
        if (!reads.length) return { sources: [], truncated: false }
        queries.push(query)
        return { sources: [
          { url: meeting.officialUrl.slice(0, -1), title: 'Systems Forum 2025 Beta overview' },
          { url: url + '.ics', title: 'Systems Forum 2025 Beta talk' },
          { url: url + '1', title: 'Systems Forum 2025 Alpha talk', snippet: 'Beta' },
          { url: 'https://forum.example/2024/talks/3', title: 'Systems Forum 2024 Beta talk' },
          ...(mode === 'hit' ? [{ url, title: 'Systems Forum 2025 Beta talk' },
            { url: url + '2', title: 'Systems Forum 2025 Beta bonus session' }] : []),
        ], truncated: false }
      }, fetch: async ({ url }) => ({ url, statusCode: 200, truncated: false,
        body: { kind: 'html', content: '<main><p>Systems Forum 2025. This is the full presentation about compiler implementation and performance.</p></main>' } }) },
      summarizePage: async (page, snapshot) => {
        reads.push(page.url)
        return { candidatePageId: page.candidatePageId, sourceSnapshotId: snapshot.sourceSnapshotId,
          contentHash: snapshot.contentHash, paragraphs: [page.url === url ? '【本届原始材料】Beta 专场。'
            : '【本届原始材料】Alpha 编译器实现。没有提及 Beta。'] }
      },
    }
    const result = await runProductInvestigation(input, testAdapters)
    expect(queries).toHaveLength(mode === 'disabled' ? 0 : mode === 'hit' ? 1 : 2)
    expect(queries.every(query => query.includes('Beta') && query.includes('2025'))).toBe(true)
    expect(reads).toEqual(mode === 'hit' ? [meeting.officialUrl, url] : [meeting.officialUrl])
    if (mode === 'hit') {
      expect(result.discovery.candidates.items.find(page => page.url === url))
        .toMatchObject({ discoveryChannel: 'web:conference-gap', questionIds: [questionId] })
      const checkpoint = checkpoints.find(saved => saved.discovery.searches.some(s => s.reason === 'evidence_gap'))!
      expect(checkpoint.pages.snapshots.items).toHaveLength(1)
      reads.length = 0
      await runProductInvestigation({ ...input, checkpoint }, testAdapters)
      expect(reads).toEqual([url])
      expect(queries).toHaveLength(1)
    }
  })

  it('searches and reads a replacement after a conference entry fails', async () => {
    const meeting = { ...product, name: 'Systems Forum', officialUrl: 'https://forum.example/2025/' }
    const scoped: ProductPlan = { ...plan, conference: { edition: '2025' },
      questions: [{ questionId, text: 'Which talks covered scheduling?', searchQueries: ['Systems Forum 2025 talks'] }],
      limits: { maximumCandidatePages: 1 } }
    const replacement = 'https://forum.example/2025/talks/42'
    let failedRead = false
    const search = vi.fn(async ({ query }: { query: string }) => ({ sources: failedRead && query.includes('site:forum.example')
      ? [{ url: replacement, title: 'Systems Forum 2025 scheduling talk' }] : [], truncated: false }))
    const result = await runProductInvestigation({ product: meeting, plan: scoped,
      maxResultsPerQuery: 2, extractionMethod: { name: 'test', version: '1' } }, { ...adapters,
      web: { search, fetch: async ({ url }) => {
        if (url === meeting.officialUrl) { failedRead = true; throw new Error('HTTP 403') }
        return { url, statusCode: 200, truncated: false, body: { kind: 'html' as const,
          content: '<main><h1>Systems Forum 2025 scheduling talk</h1><p>2025 年论坛演讲讨论资源调度实践和系统设计。</p></main>' } }
      } },
      summarizePage: async (page, snapshot) => ({ candidatePageId: page.candidatePageId,
        sourceSnapshotId: snapshot.sourceSnapshotId, contentHash: snapshot.contentHash,
        paragraphs: ['2025 年论坛演讲讨论资源调度实践和系统设计。'] }),
    })
    expect(search.mock.calls.some(([request]) => request.query.includes('site:forum.example'))).toBe(true)
    expect(result.pages.snapshots.items.map(item => item.status)).toEqual(['failed', 'available'])
    expect(result.discovery.candidates.items.some(page => page.url === replacement)).toBe(true)
    expect(result.pageSummaries).toHaveLength(1)
    expect(result.run.failures.some(failure => failure.message.includes('HTTP 403'))).toBe(true)
    expect(result.discovery.conferenceChannelOutcomes).toMatchObject([
      { channel: 'web', selectedCount: 1, availableCount: 1, failedCount: 0 },
    ])
  })

  it('resumes legacy verification checkpoints without further comparisons or corroboration searches', async () => {
    const boundedPlan: ProductPlan = { ...plan,
      limits: { maximumCandidatePages: 3, maximumElapsedMinutes: 10, maximumGapSearches: 1 } }
    const input = { product, plan: boundedPlan, maxResultsPerQuery: 4, extractionMethod: { name: 'review', version: '1' } }
    const search = vi.fn(async (request: { readonly query: string }) => ({ sources: [request.query.includes('site:')
      ? { url: 'https://review.test/features', title: 'Example review' }
      : { url: 'https://example.com/features', title: 'Example features' }], truncated: false }))
    const reviewEvidence = vi.fn(adapters.reviewEvidence)
    const compareClaim = vi.fn<ProductInvestigationAdapters['compareClaim']>(async (_claim, _questionId, candidates) =>
      candidates.map(item => ({ evidenceId: item.evidenceId, relation: 'supports', rationale: 'Same source statement.' })))
    let saved: ProductInvestigationCheckpoint | undefined
    const setup: ProductInvestigationAdapters = { ...adapters, reviewEvidence, compareClaim,
      web: { search, fetch: async request => ({ url: request.url, statusCode: 200, truncated: false,
        body: { kind: 'html', content: request.url.includes('review.test')
          ? pageHtml('Example supports export.', 'Review Test')
          : pageHtml('Example supports export. Example costs $10.', 'Example Inc') } }) },
      proposeEvidence: async (_page, text) => [
        { verbatimExcerpt: 'Example supports export.', sourcedStatement: 'Example supports export.', questionIds: [questionId] },
        { verbatimExcerpt: 'Example costs $10.', sourcedStatement: 'Example costs $10.', questionIds: [otherQuestionId] },
      ].filter(item => text.includes(item.verbatimExcerpt)),
      saveCheckpoint: async (checkpoint) => { saved = checkpoint } }
    const first = await runProductInvestigation(input, setup)
    expect(saved?.stage).toBe('claims')
    if (!saved) throw new Error('No checkpoint')
    // A legacy run may already have saved one settled verification before upgrading.
    const legacy: ProductInvestigationCheckpoint = { ...saved, stage: 'verification', nextIndex: 1,
      verifications: [{ questionId, claimId: first.claims[0]!.claimId, complete: true, judgments: [] }] }
    const result = await runProductInvestigation({ ...input, checkpoint: legacy }, setup)
    expect(search).toHaveBeenCalledTimes(2)
    expect(reviewEvidence).toHaveBeenCalledTimes(1)
    expect(compareClaim).not.toHaveBeenCalled()
    expect(result.discovery.searches.some(item => item.reason === 'corroboration_gap')).toBe(false)
    expect(result.verifications).toEqual(legacy.verifications)
    expect(result.delivery.status).toBe('final')
  })

  it('blocks delivery but keeps evidence when report storage fails', async () => {
    const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } },
    { ...adapters, saveReport: async () => { throw new Error('Storage unavailable') } })
    expect(result.evidence).toHaveLength(1)
    expect(result.delivery.status).toBe('blocked')
    expect(result.run.failures).toMatchObject([{ stage: 'report', message: 'Storage unavailable' }])
  })

  it('stops at the approved elapsed-time limit', async () => {
    const boundedPlan = { ...plan, limits: { maximumElapsedMinutes: 0.00002 } }
    const result = await runProductInvestigation({ product, plan: boundedPlan, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } },
    { ...adapters, web: { ...adapters.web, fetch: async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
      return { url: 'https://example.com/features', statusCode: 200,
        truncated: false, body: { kind: 'text', content: 'Example supports export.' } }
    } } })
    expect(result.run.state).toBe('failed')
    expect(result.run.failures).toMatchObject([{ category: 'timeout' }])
  })
})

describe('product plan approval handoff', () => {
  const payload = { schemaVersion: 1, product: { name: 'Example', developer: 'Example Inc',
    officialUrl: 'https://example.com' }, scope: 'Current features',
  questions: ['What does it do?', 'What does it cost?'],
  limits: { maximumCandidatePages: 4, maximumElapsedMinutes: 10 } }
  const markdown = (value: object) => `# 产品调查计划\n\n\`\`\`product-insight-plan-json\n${JSON.stringify(value)}\n\`\`\``

  it('reads only explicit approval from durable native and PTC tool results', () => {
    const call = (id: string, plan: string) => ({ type: 'tool/call', time: 1,
      data: { name: 'exit_plan_mode', callId: id, arguments: JSON.stringify({ plan }) } })
    const result = (id: string, approved: boolean, time: number) => ({ type: 'tool/result', time,
      data: { message: { toolCallId: id, isError: false }, meta: { approved } } })
    const events = [call('first', markdown(payload)), result('first', false, 2),
      call('second', markdown(payload)), result('second', true, 3),
      { type: 'tool/ptc-dispatch', time: 4, data: { name: 'exit_plan_mode', subCallId: 'ptc-third',
        arguments: { plan: markdown(payload) }, isError: false, meta: { approved: true } } }] as SessionEvent[]
    expect(latestApprovedProductPlan(events.slice(0, 2))).toBeUndefined()
    expect(latestApprovedProductPlan(events.slice(0, 4))).toMatchObject({ identity: 'second',
      reviewedAt: '1970-01-01T00:00:00.003Z' })
    expect(latestApprovedProductPlan(events)).toMatchObject({ identity: 'ptc-third',
      reviewedAt: '1970-01-01T00:00:00.004Z' })
    const paper = call('paper', '# 论文精读\n\n```academic-research-brief-json\n{}\n```')
    expect(latestApprovedProductPlan([...events, paper, result('paper', false, 5)] as SessionEvent[])).toMatchObject({ identity: 'ptc-third' })
    const switched = [...events, paper, result('paper', true, 6)] as SessionEvent[]
    expect(latestApprovedProductPlan(switched)).toBeUndefined()
    expect(latestApprovedProductPlan([...switched, call('web-again', markdown(payload)), result('web-again', true, 7)] as SessionEvent[]))
      .toMatchObject({ identity: 'web-again' })
  })

  it('reads planning-search pages after approval even when background search returns no links', async () => {
    const approvedPlan = markdown(payload)
    const events = [
      { type: 'tool/call', time: 0, data: { name: 'web_search', callId: 'planning-search', arguments: '{}' } },
      { type: 'tool/result', time: 0, data: { message: { toolCallId: 'planning-search', isError: false },
        meta: { sources: [{ url: 'https://example.com/features', title: 'Example features' }] } } },
      { type: 'tool/call', time: 1, data: { name: 'exit_plan_mode', callId: 'approved-call',
        arguments: JSON.stringify({ plan: approvedPlan }) } },
      { type: 'tool/result', time: 2, data: { message: { toolCallId: 'approved-call', isError: false },
        meta: { approved: true } } },
    ] as SessionEvent[]
    const input = { sessionId: 'session-1', events, maxResultsPerQuery: 4,
      extractionMethod: { name: 'review', version: '1' } }
    const search = vi.fn(async () => ({ sources: [], truncated: false }))
    const adapted: ProductInvestigationAdapters = { ...adapters, web: { ...adapters.web, search },
      proposeEvidence: async (_page, _text, questions) => [{ verbatimExcerpt: 'Example supports export.',
        sourcedStatement: 'Example supports export.',
        questionIds: [questions[0]!.questionId] }] }
    await expect(runApprovedProductInvestigation({ ...input, events: events.slice(0, 1) }, adapted))
      .rejects.toThrow(/explicit plan approval/u)
    expect(search).not.toHaveBeenCalled()
    const result = await runApprovedProductInvestigation(input, adapted)
    expect(search).toHaveBeenCalled()
    expect(result.delivery.status).toBe('final')
    expect(result.evidence).toHaveLength(1)
  })

  it('keeps clarifications across planning turns, freezes the approved request, and isolates separate investigations', () => {
    const message = (text: string, kind = 'user') => ({ type: 'user/message', data: {
      source: { kind }, content: [{ type: 'text', text }] } })
    const request = '查 TAAC，尤其想了解两支冠军的技术，另外讲一下 KDD。'
    const update = '请用中文。'
    const proposal = { type: 'tool/call', data: { name: 'exit_plan_mode', callId: 'approved',
      arguments: JSON.stringify({ plan: markdown(payload) }) } }
    const mode = (active: boolean) => ({ type: 'plan/mode', data: { active } })
    const answers = JSON.stringify({ answers: [{ id: 'focus', selected: ['技术细节'], custom: '对比两队的基线' }] })
    const history = [message('查 M6'), { type: 'turn/start' }, mode(true), message(request),
      { type: 'tool/call', data: { name: 'ask_user_question', callId: 'focus-choice' } },
      { type: 'tool/result', data: { message: { toolCallId: 'focus-choice', content: [{ type: 'text', text: answers }] } } },
      message('网页搜索可用', 'system-prompt'), { type: 'turn/start' }, message(update), proposal, message('另一条指令'),
      { type: 'tool/result', time: 3, data: { message: { toolCallId: 'approved' }, meta: { approved: true } } },
      { type: 'turn/start' }, message('新任务')] as SessionEvent[]
    const approved = latestApprovedProductPlan(history)!
    expect(productPlanFromApproval({ sessionId: 'chat', ...approved }).plan.userRequest)
      .toBe([request, '技术细节', '对比两队的基线', update].join('\n\n'))
    expect(latestApprovedProductPlan([...history, mode(true), { type: 'tool/ptc-dispatch', time: 9,
      data: { name: 'exit_plan_mode', subCallId: 'next', arguments: { plan: markdown(payload) },
        isError: false, meta: { approved: true } } }] as SessionEvent[])?.userRequest).toBe('新任务')
  })

  it('rebuilds stable identities only from an explicitly reviewed plan', () => {
    const input = { sessionId: 'session-1', identity: 'tool-call-1', markdown: markdown(payload),
      reviewedAt: '2026-11-06T00:00:00Z' }
    const first = productPlanFromApproval(input)
    const replayed = productPlanFromApproval(input)
    expect(first).toEqual(replayed)
    expect(first.plan.approval).toMatchObject({ status: 'approved', approvedPlanVersion: 1 })
    expect(first.plan.questions).toHaveLength(2)
    expect(first.plan.limits?.maximumPageCharacters).toBeUndefined()
    expect(first.plan.limits?.maximumGapSearches).toBeUndefined()
    expect(productPlanFromApproval({ ...input, markdown: markdown({ ...payload,
      limits: { ...payload.limits, maximumPageCharacters: 48_000 } }) }).plan.limits?.maximumPageCharacters)
      .toBe(48_000)
    expect(productPlanFromApproval({ ...input, markdown: markdown({ ...payload,
      limits: { ...payload.limits, maximumGapSearches: 2 } }) }).plan.limits?.maximumGapSearches)
      .toBe(2)
    expect(first.plan.planId).not.toBe(productPlanFromApproval({ ...input, identity: 'tool-call-2' }).plan.planId)
  })

  const focusPayload = { ...payload, schemaVersion: 2,
    focus: { categories: ['performance', 'commercial'], custom: ['弱网下的稳定性'] } }

  const conferencePayload = { schemaVersion: 2, product: { name: 'WWDC', developer: 'Apple' },
    scope: '了解本届大会的技术主线并选出值得继续研究的问题', conference: { edition: '2024',
      agendaUrl: 'https://developer.apple.com/videos/wwdc2024/' },
    questions: ['本届大会有哪些主线和代表场次？', '哪些问题值得进一步研究？'],
    searchQueries: [['WWDC 2024 sessions'], ['WWDC 2024 session transcript demo']] }

  it('rebuilds the confirmed conference edition without requiring a track selection', () => {
    const approved = (value: object) => productPlanFromApproval({ sessionId: 'session', identity: 'edition',
      markdown: markdown(value), reviewedAt: '2026-12-09T00:00:00Z' })
    const replay = approved(conferencePayload)
    expect(replay.plan.conference).toEqual(conferencePayload.conference)
    expect(replay.plan.focus).toBeUndefined()
    expect(replay.plan.questions.map(q => q.searchQueries)).toEqual(conferencePayload.searchQueries)
    const earlier = approved({ ...conferencePayload, conference: { edition: '2023' } })
    expect(earlier.plan.conference).toEqual({ edition: '2023' })
    expect(earlier.product.productId).not.toBe(replay.product.productId)
    expect(approved(focusPayload).plan.conference).toBeUndefined()
    for (const edition of ['2024年', '2024 春季', 'Spring 2024', 'WWDC24', '32nd edition', '第32届']) {
      expect(parseProductPlanMarkdown(markdown({ ...conferencePayload, conference: { edition } })).conference?.edition).toBe(edition)
    }
  })

  it('keeps a reader interest distinct from a track restriction when rebuilding an approved conference plan', () => {
    const rebuild = (conference: object) => productPlanFromApproval({ sessionId: 'conference', identity: 'approved',
      reviewedAt: '2024-06-20T00:00:00Z', markdown: markdown({ ...conferencePayload, conference,
        focus: { categories: [], custom: ['Swift'] } }) }).plan
    const whole = rebuild({ edition: '2024' })
    expect(whole.conference).toEqual({ edition: '2024' })
    expect(whole.focus?.custom).toEqual(['Swift'])
    expect(rebuild({ edition: '2024', track: '  Swift  ' }).conference).toEqual({ edition: '2024', track: 'Swift' })
    for (const track of ['', '   ', null, 17]) {
      expect(() => rebuild({ edition: '2024', track })).toThrow(/Conference track/u)
    }
  })

  it('rejects unresolved conference editions, unusable agenda links and missing conference searches', () => {
    for (const conference of [null, {}, { edition: ' ' }, { edition: '最新一届' }, { edition: 'WWDC' }, { edition: '2023 或 2024' }]) {
      expect(() => parseProductPlanMarkdown(markdown({ ...conferencePayload, conference }))).toThrow(/edition/u)
    }
    for (const agendaUrl of ['schedule.pdf', 'file:///agenda', 'https://user:pass@example.com/agenda']) {
      expect(() => parseProductPlanMarkdown(markdown({ ...conferencePayload,
        conference: { edition: '第三届', agendaUrl } }))).toThrow(/agendaUrl/u)
    }
    expect(() => parseProductPlanMarkdown(markdown({ ...conferencePayload, searchQueries: undefined }))).toThrow(/searchQueries/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...conferencePayload, sourceQueries: [] }))).toThrow(/omit sourceQueries/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...payload, conference: { edition: '2024' } }))).toThrow(/unsupported/u)
  })

  it('retains conference aliases for source discovery across approval replay', () => {
    const product = { name: '苹果全球开发者大会', developer: 'Apple', aliases: [' ＷＷＤＣ ', 'wwdc', '苹果全球开发者大会', 'Worldwide   Developers Conference'] }
    const input = { sessionId: 'session', identity: 'approved-edition', markdown: markdown({ ...conferencePayload, product }),
      reviewedAt: '2026-12-09T00:00:00Z' }
    const approved = productPlanFromApproval(input)
    expect(approved.product.aliases).toEqual(['WWDC', 'Worldwide Developers Conference'])
    expect(productPlanFromApproval(input).product).toEqual(approved.product)
    for (const aliases of ['WWDC', ['']]) {
      expect(() => parseProductPlanMarkdown(markdown({ ...conferencePayload, product: { ...product, aliases } }))).toThrow(/alias/u)
    }
    for (const previous of [payload, focusPayload]) {
      expect(() => parseProductPlanMarkdown(markdown({ ...previous, product }))).toThrow(/unsupported field\(s\): aliases/u)
    }
  })

  it.each([[2, 30], [3, 30], [4, 40], [5, 40], [6, 50], [7, 50], [8, 65], [9, 65], [10, 80]])(
    'resolves an auto plan with %i questions to %i first-round slots on approval', (count, expected) => {
      const questions = Array.from({ length: count }, (_, index) => `Product question ${index + 1}?`)
      const proposal = { ...focusPayload, questions, limits: { maximumCandidatePages: 'auto' },
        searchQueries: questions.map(question => [question]) }
      const approval = productPlanFromApproval({ sessionId: 'session', identity: 'approval',
        markdown: markdown(proposal), reviewedAt: '2026-12-16T00:00:00Z' })
      expect(approval.plan.limits?.maximumCandidatePages).toBe(expected)
    })

  it('preserves omitted and explicit product allowances, including approvals from before the auto schedule', () => {
    const questions = Array.from({ length: 6 }, (_, index) => `Feature ${index + 1}?`)
    const limit = (limits?: object) =>
      parseProductPlanMarkdown(markdown({ ...focusPayload, limits, questions })).limits.maximumCandidatePages
    expect(limit()).toBe(30)
    expect(limit({})).toBe(30)
    for (const maximumCandidatePages of [1, 12, 30, 60, 80]) expect(limit({ maximumCandidatePages })).toBe(maximumCandidatePages)
    expect(() => limit({ maximumCandidatePages: 81 })).toThrow(/at most 80/u)
    for (const maximumCandidatePages of [0, -2, 3.5, '80', null]) {
      expect(() => limit({ maximumCandidatePages })).toThrow(/positive integer/u)
    }
  })

  it('keeps the 30-page ceiling for legacy plans, open topics and conferences with an official site', () => {
    const topic = { ...focusPayload, product: { name: 'Open topic', developer: 'Community' } }
    const conference = { ...conferencePayload, product: { ...conferencePayload.product, officialUrl: 'https://example.org/' } }
    for (const input of [topic, conference]) {
      expect(parseProductPlanMarkdown(markdown({ ...input, limits: undefined })).limits.maximumCandidatePages).toBe(30)
    }
    for (const input of [payload, topic, conference]) {
      const read = (maximumCandidatePages: string | number) =>
        parseProductPlanMarkdown(markdown({ ...input, limits: { maximumCandidatePages } }))
      expect(() => read(31)).toThrow(/at most 30/u)
      expect(() => read('auto')).toThrow(/positive integer/u)
    }
  })

  it('hands separate search intents to their approved questions and validates the alignment', () => {
    const searchQueries = [['Example CPU benchmark', 'Example sustained load'], ['Example UK price']]
    const newsSearchPhrases = ['Geekbench', 'UK price']
    const approved = productPlanFromApproval({ sessionId: 'session', identity: 'approval',
      markdown: markdown({ ...focusPayload, searchQueries, newsSearchPhrases }), reviewedAt: '2026-11-25T00:00:00Z' })
    expect(approved.plan.questions.map(q => q.searchQueries)).toEqual(searchQueries)
    expect(approved.plan.questions.map(q => q.newsSearchPhrase)).toEqual(newsSearchPhrases)
    expect(parseProductPlanMarkdown(markdown({ ...focusPayload, searchQueries })).newsSearchPhrases).toBeUndefined()
    expect(() => parseProductPlanMarkdown(markdown({ ...focusPayload, newsSearchPhrases: ['Geekbench'] })))
      .toThrow(/per question/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...focusPayload, newsSearchPhrases: ['a'.repeat(41), 'price'] })))
      .toThrow(/40 characters/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...focusPayload, searchQueries: searchQueries.slice(1) })))
      .toThrow(/per question/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...focusPayload, searchQueries: [[], ['Example price']] })))
      .toThrow(/standalone/u)
  })

  it('retains source-specific topic queries and requires an explicit reason to skip a source', () => {
    const sourceQueries = [
      { arxiv: ['agent benchmark', 'AI agent'], github: ['agent framework'],
        hackerNews: ['agent reliability'] },
      { arxiv: { skipReason: 'Pricing is not an academic result' }, github: ['pricing tool'],
        hackerNews: ['tool pricing'] },
    ]
    const topic = { ...focusPayload, product: { name: 'Agent tools', developer: 'Research community' }, sourceQueries }
    const approved = productPlanFromApproval({ sessionId: 'session', identity: 'sources',
      markdown: markdown(topic), reviewedAt: '2026-11-25T00:00:00Z' })
    expect(approved.plan.questions.map(question => question.sourceQueries)).toEqual(sourceQueries)
    expect(() => parseProductPlanMarkdown(markdown({ ...topic, sourceQueries: sourceQueries.slice(1) })))
      .toThrow(/one entry per question/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...topic, sourceQueries: [
      { arxiv: ['agent benchmark'], github: ['agent framework'] }, sourceQueries[1],
    ] }))).toThrow(/requires one or two short queries or an explicit skipReason/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...topic, sourceQueries: [
      { ...sourceQueries[0], arxiv: ['agent 长任务 benchmark'] }, sourceQueries[1],
    ] }))).toThrow(/short ASCII terms/u)
  })

  it('accepts a version 2 focus plan and records the confirmed directions', () => {
    const approved = productPlanFromApproval({ sessionId: 'session-1', identity: 'call-focus',
      markdown: markdown(focusPayload), reviewedAt: '2026-11-15T00:00:00Z' })
    expect(approved.plan.focus).toEqual({ categories: ['performance', 'commercial'],
      custom: ['弱网下的稳定性'] })
    expect(approved.plan.sourcePublishers).toBeUndefined()
    expect(approved.plan.additionalSites).toBeUndefined()
    expect(productPlanFromApproval({ sessionId: 'session-1', identity: 'call-site',
      markdown: markdown({ ...focusPayload, additionalSites: [{ name: 'Vendor docs', domain: 'docs.review.test' }] }),
      reviewedAt: '2026-11-15T00:00:00Z' }).plan.additionalSites)
      .toEqual([{ name: 'Vendor docs', domain: 'docs.review.test' }])
    expect(productPlanFromApproval({ sessionId: 'session-1', identity: 'call-custom',
      markdown: markdown({ ...focusPayload,
        focus: { categories: [], custom: ['材料体系、电解质界面与量产约束'] } }),
      reviewedAt: '2026-11-15T00:00:00Z' }).plan.focus)
      .toEqual({ categories: [], custom: ['材料体系、电解质界面与量产约束'] })
  })

  it('treats omitted and empty custom directions as the same preset-only focus', () => {
    const presetOnly = { categories: focusPayload.focus.categories }
    for (const focus of [presetOnly, { ...presetOnly, custom: [] }]) {
      expect(parseProductPlanMarkdown(markdown({ ...focusPayload, focus })).focus).toEqual(presetOnly)
    }
  })

  it('rejects a version 2 plan without a known direction or with a site allowlist', () => {
    expect(() => parseProductPlanMarkdown(markdown({ ...focusPayload, focus: undefined })))
      .toThrow(/focus must be an object/u)
    for (const focus of [{ categories: [] }, { categories: [], custom: [] }]) {
      expect(() => parseProductPlanMarkdown(markdown({ ...focusPayload, focus }))).toThrow(/at least one category or custom direction/u)
    }
    expect(() => parseProductPlanMarkdown(markdown({ ...focusPayload, focus: { categories: ['vibes'] } })))
      .toThrow(/vocabulary/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...focusPayload, focus: { categories: ['risk', 'risk'] } })))
      .toThrow(/distinct/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...focusPayload,
      sourcePublishers: [{ name: 'Review Test', domain: 'review.test' }] }))).toThrow(/unsupported/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...focusPayload,
      additionalSites: [{ name: 'Mirror', domain: 'example.com' }] }))).toThrow(/overlaps product\.officialUrl/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...focusPayload, schemaVersion: 3 })))
      .toThrow(/schemaVersion must be 1 or 2/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...focusPayload,
      limits: { ...focusPayload.limits, maximumGapSearches: 1 } }))).toThrow(/unsupported/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...focusPayload,
      limits: { ...focusPayload.limits, maximumGapReads: 1 } }))).toThrow(/unsupported/u)
  })

  it('accepts two through ten product questions and rejects the eleventh', () => {
    const questions = Array.from({ length: 11 }, (_, index) => `Question ${index + 1}?`)
    for (const count of [2, 6, 10]) {
      const value = { ...payload, questions: questions.slice(0, count) }
      expect(parseProductPlanMarkdown(markdown(value)).questions).toEqual(value.questions)
    }
    expect(() => parseProductPlanMarkdown(markdown({ ...payload, questions }))).toThrow(/2 至 10/u)
  })

  it('rejects missing, duplicate or malformed structured blocks', () => {
    expect(() => parseProductPlanMarkdown('# No executable plan')).toThrow(/exactly one/u)
    expect(() => parseProductPlanMarkdown(`${markdown(payload)}\n${markdown(payload)}`)).toThrow(/exactly one/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...payload, extra: true }))).toThrow(/unsupported/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...payload,
      product: { ...payload.product, officialUrl: 'file:///secret' } }))).toThrow(/HTTP/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...payload,
      questions: ['Same?', 'Same?'] }))).toThrow(/distinct/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...payload,
      questions: ['Only one?'] }))).toThrow(/2 至 10/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...payload, limits: undefined }))).toThrow(/limits/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...payload,
      limits: { maximumCandidatePages: 31, maximumElapsedMinutes: 10 } }))).toThrow(/at most 30/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...payload,
      limits: { ...payload.limits, maximumPageCharacters: -1 } }))).toThrow(/positive/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...payload,
      limits: { ...payload.limits, maximumGapSearches: 3 } }))).toThrow(/approved questions/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...payload,
      sourcePublishers: [{ name: 'Mirror', domain: 'docs.example.com' }] }))).toThrow(/overlaps product\.officialUrl/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...payload,
      sourcePublishers: [{ name: 'Mirror', domain: 'example.com' }] }))).toThrow(/overlaps product\.officialUrl/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...payload,
      product: { ...payload.product, officialUrl: 'https://docs.example.com/' },
      sourcePublishers: [{ name: 'Mirror', domain: 'example.com' }] }))).toThrow(/overlaps product\.officialUrl/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...payload,
      sourcePublishers: [{ name: 'Review Test', domain: 'review.test' },
        { name: 'Subreview', domain: 'sub.review.test' }] }))).toThrow(/distinct domains and names/u)
    expect(() => parseProductPlanMarkdown(markdown({ ...payload,
      sourceCriteria: { minimumSourceDate: '2026-02-30' } }))).toThrow(/valid YYYY-MM-DD/u)
  })

  it('checks product plans before review and removes the guard on disposal', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      const review = vi.fn(() => Promise.resolve([{ type: 'text' as const, text: 'review reached' }]))
      ctx.tools.register(defineContentToolFixture({ name: 'exit_plan_mode', description: 'Review fixture',
        parameters: { plan: { type: 'string', required: true } }, execute: review }))
      const validation = await ctx.plugin(await import('../src/index.ts'))
      expect(ctx.tools.get('run_product_investigation')).toBeDefined()
      expect(ctx.tools.get('get_product_investigation')).toBeDefined()
      const call = (plan: string) => ctx.tools.execute({ callId: ToolCallId('review'), name: 'exit_plan_mode',
        arguments: { plan }, signal: new AbortController().signal })
      const rejected = await call(markdown({ ...payload, limits: {} }))
      expect(rejected.isError).toBe(true)
      expect(rejected.content[0]).toHaveProperty('text', expect.stringContaining('maximumCandidatePages'))
      expect((await call('# No executable plan')).isError).toBe(true)
      expect(review).not.toHaveBeenCalled()
      expect((await call(markdown(focusPayload))).content[0]).toHaveProperty('text', expect.stringContaining('searchQueries'))
      expect(review).not.toHaveBeenCalled()
      expect((await call(markdown({ ...focusPayload, product: { name: 'Agent tools', developer: 'Community' },
        searchQueries: [['agent benchmark'], ['agent tooling']] }))).content[0])
        .toHaveProperty('text', expect.stringContaining('sourceQueries'))
      expect(review).not.toHaveBeenCalled()
      expect((await call(markdown({ ...focusPayload, searchQueries: [['Example features'], ['Example price']] }))).isError).not.toBe(true)
      expect(review).toHaveBeenCalledTimes(1)
      expect((await call(markdown({ ...conferencePayload, conference: { edition: '2024' },
        focus: { categories: [], custom: ['Swift'] } }))).isError).not.toBe(true)
      expect(review).toHaveBeenCalledTimes(2)
      await validation.dispose()
      expect(ctx.tools.get('run_product_investigation')).toBeUndefined()
      expect(ctx.tools.get('get_product_investigation')).toBeUndefined()
      expect((await call(markdown({ ...payload, limits: {} }))).isError).not.toBe(true)
      expect(review).toHaveBeenCalledTimes(3)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('durable product background state', () => {
  it('marks an unclosed task interrupted only when its live job is absent', () => {
    const state = { planId: String(plan.planId), jobId: 'product-insight-1', state: 'running' as const,
      startedAt: '2026-11-06T00:00:00Z', updatedAt: '2026-11-06T00:00:00Z',
      reportRef: null, deliveryStatus: null, error: null }
    const events = [{ type: 'product/background-run-v1', data: state }] as SessionEvent[]
    expect(latestProductBackgroundRun(events, String(plan.planId), () => true)?.state).toBe('running')
    expect(latestProductBackgroundRun(events, String(plan.planId), () => false)?.state).toBe('interrupted')
    expect(latestProductBackgroundRun(events, 'another-plan', () => false)).toBeUndefined()
  })
})


it('reads the complete cleaned source and keeps more than eight excerpts and two synthesis references', async () => {
  const facts = Array.from({ length: 12 }, (_, index) => `Example supports feature ${index}.`)
  const body = facts.join(' ') + ' More context.'.repeat(8_000)
  const proposeEvidence = vi.fn(async (_page: unknown, text: string) => {
    expect(text).toBe(body)
    return facts.map(text => ({ verbatimExcerpt: text, sourcedStatement: text, questionIds: [questionId] }))
  })
  const synthesizeReport = vi.fn(async (input: import('../src/report.ts').ProductSynthesisInput) => {
    expect(input.questions[0]?.evidence).toHaveLength(12)
    return new Map(input.questions.map(question => [question.questionId, '完整解释功能与使用条件。']))
  })
  const result = await runProductInvestigation({ product, plan, maxResultsPerQuery: 60,
    extractionMethod: { name: 'model', version: '1' } }, { ...adapters, proposeEvidence, synthesizeReport,
    web: { ...adapters.web, fetch: async ({ url }) => ({ url, statusCode: 200, truncated: false,
      body: { kind: 'html', content: pageHtml(body, product.developer) } }) } })
  expect(proposeEvidence).toHaveBeenCalledTimes(1)
  expect(result.evidence).toHaveLength(12)
  expect(synthesizeReport).toHaveBeenCalledTimes(1)
})

it('accepts long complete evidence and reserves model response capacity', () => {
  const drafts = Array.from({ length: 12 }, () => ({ verbatimExcerpt: '原文'.repeat(1000),
    sourcedStatement: '说明'.repeat(400), questionIds: [questionId] }))
  expect(parseDrafts(JSON.stringify(drafts))).toHaveLength(12)
  expect(fitsProductModelInput('Instructions', 'Source', 32_000, 8_000)).toBe(true)
  expect(fitsProductModelInput('Instructions', 'Source', 8_000, 8_000)).toBe(false)
})

describe('plan block fences', () => {
  const body = JSON.stringify({ schemaVersion: 2, product: { name: 'Example', developer: 'Example Inc' },
    scope: 'Current features', focus: { categories: ['performance'] },
    searchQueries: [['Example specs'], ['Example price']],
    questions: ['How fast is it?', 'What does it cost?'], limits: { maximumCandidatePages: 30 } })

  it('accepts a json-labelled fence that holds the plan object', () => {
    expect(parseProductPlanMarkdown('# Plan\n\n```json\n' + body + '\n```\n').questions).toHaveLength(2)
  })

  it('accepts a closing fence with trailing text', () => {
    expect(parseProductPlanMarkdown('# Plan\n\n```product-insight-plan-json\n' + body + '\n```</plan>')
      .questions).toHaveLength(2)
  })

  it('accepts a fence indented inside a list item', () => {
    expect(parseProductPlanMarkdown('# Plan\n\n  ```product-insight-plan-json\n  ' + body + '\n  ```\n')
      .questions).toHaveLength(2)
  })

  it('reads a plan object that carries no fence at all', () => {
    expect(parseProductPlanMarkdown('# Plan\n\n' + body + '\n').questions).toHaveLength(2)
  })

  it('reports how many named blocks it found', () => {
    const twice = '```product-insight-plan-json\n' + body + '\n```\n```product-insight-plan-json\n' + body + '\n```\n'
    expect(() => parseProductPlanMarkdown(twice)).toThrow(/Found 2 named/u)
  })
})
