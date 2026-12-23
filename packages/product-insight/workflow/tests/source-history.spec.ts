import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCandidatePageId, createProductFailureId, createProductId, createProductPlanId, createProductQuestionId,
  createSourceSnapshotId, type CandidatePage, type Product, type ProductPlan, type SourceSnapshot } from '@deepseek-ai/dsh-product-insight-model'
import { discoverCandidatePages, fetchProductPages } from '@deepseek-ai/dsh-product-insight-source'
import { productSourceHistory } from '../src/source-history.ts'

const now = '2026-12-09T00:00:00Z'
const review = 'https://www.notebookcheck.net/Apple-MacBook-Pro-14-M6-Review.1458776.0.html'
const test = 'https://sixcolors.com/post/2026/09/m6-mac-mini-review-tiny-pricey-and-powerful/'
const specs = 'https://www.apple.com/mac-mini/specs/'
const release = 'https://www.apple.com/newsroom/2026/10/apple-unveils-new-imac-with-m6/'

function fixture(directory: string, name = 'Apple M6', developer = 'Apple') {
  const product: Product = { schemaVersion: 1, productId: createProductId(), name, developer, officialUrl: 'https://www.apple.com/' }
  const plan: ProductPlan = { schemaVersion: 1, planId: createProductPlanId(), version: 1, productId: product.productId,
    scope: 'private scope', userRequest: 'private request', focus: { categories: ['performance'] },
    questions: [{ questionId: createProductQuestionId(), text: 'private question' }],
    approval: { status: 'approved', approvedPlanVersion: 1, reviewedBy: 'user', reviewedAt: now, comment: null } }
  const options = { directory, cwd: join(directory, 'workspace'), product, plan, warn: vi.fn() }
  function run(...urls: string[]) {
    const candidates: CandidatePage[] = urls.map(url => ({ schemaVersion: 1, planId: plan.planId, productId: product.productId,
      candidatePageId: createCandidatePageId(), url, title: 'private title and stale pricing', sourceType: 'other',
      discoveredAt: now, questionIds: [], screening: { status: 'selected', reason: 'private reason', screenedAt: now } }))
    const snapshots: SourceSnapshot[] = candidates.map(({ candidatePageId }) => ({ schemaVersion: 1,
      sourceSnapshotId: createSourceSnapshotId(), candidatePageId, status: 'available', observedAt: now,
      contentRef: 'private page', contentHash: 'private hash' }))
    return { candidates, snapshots, markdown: urls.map(url => '[private label](<' + url + '>)').join('\n') }
  }
  return { options, history: productSourceHistory(options), run }
}

describe('profile-local product source history', () => {
  let root: string
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'product-source-history-')) })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  it('keeps cited public originals only, revalidates their model and never stores the prior title or report', async () => {
    const { history, run } = fixture(root, 'Apple M6', 'Apple Inc.')
    await history.record(run(release, specs, test, review, review + '?utm_source=private#private', review + '#private',
      review.replace('M6', 'M5'), review.replace('M6', 'M60'), review.replace('Apple-MacBook-Pro-14-', 'Unrelated-'),
      review.replace('Review', 'Sale'), test.replace('review', 'review-rumors'),
      'https://www.apple.com/account/m6/', 'https://www.apple.com/m6/?token=private', 'https://private@www.apple.com/m6/',
      'https://www.apple.com/secret%40example.com/m6/', 'https://www.apple.com/%GG/m6/', 'https://www.apple.com.example/m6/',
      'https://192.168.1.1/Apple-M6-review', 'https://localhost/Apple-M6-review', 'https://www.apple.com/iphone/feedback/'))
    const links = await fixture(root).history.read()
    expect(links.map(link => link.url).sort()).toEqual([review, test, release, specs].sort())
    expect(links.at(-1)?.url).toBe(release)
    expect(links).toContainEqual({ url: review, title: 'Apple MacBook Pro 14 M6 Review' })
    const files = await readdir(root, { recursive: true })
    const data = await Promise.all(files.filter(file => file.endsWith('.url')).map(file => readFile(join(root, file), 'utf8')))
    expect(data.sort()).toEqual([review, test, release, specs].sort())
  })

  it('keeps an opaque manufacturer specification ID only when its approved model and document role are known', async () => {
    const { history, run } = fixture(root)
    const id = 'https://support.apple.com/zh-cn/148298'
    const input = run(id, id + '1', id + '2')
    const labels = ['iMac M6 · 技术规格', 'iMac M5 · 技术规格', 'M6 support']
    await history.record({ ...input, candidates: input.candidates.map((page, i) =>
      ({ ...page, sourceType: 'official_product_page', title: labels[i] ?? '' })) })
    expect(await history.read()).toEqual([{ url: id, title: 'Apple M6 · 技术规格 · /zh-cn/148298' }])
  })

  it('does not promote failed, excluded, uncited or different-plan pages', async () => {
    const { history, run } = fixture(root)
    const batch = run(review, test, specs, release)
    batch.snapshots[0] = { schemaVersion: 1, sourceSnapshotId: createSourceSnapshotId(),
      candidatePageId: batch.candidates[0]!.candidatePageId, status: 'failed', failureId: createProductFailureId(), observedAt: now }
    batch.candidates[1] = { ...batch.candidates[1]!, screening: { status: 'excluded', reason: 'excluded', screenedAt: now } }
    batch.candidates[2] = { ...batch.candidates[2]!, planId: createProductPlanId() }
    await history.record({ ...batch, markdown: batch.markdown.replace('[private label](<' + release + '>)', release) })
    expect(await readdir(root)).toEqual([])
    await history.record({ ...batch, markdown: '[3](' + release + ')' })
    expect((await history.read()).map(link => link.url)).toEqual([release])
  })

  it('returns a formerly cited article to discovery but never reuses an inaccessible page as evidence', async () => {
    const previous = fixture(root)
    await previous.history.record(previous.run(review))
    const { history, options: { product, plan } } = fixture(root)
    const next = await discoverCandidatePages({ product, plan, maxResultsPerQuery: 60 }, {
      now: () => now, historicalSources: await history.read(), web: { search: async () => ({ sources: [], truncated: false }) },
    })
    const selected = next.candidates.items.filter(page => page.screening.status === 'selected')
    expect(selected).toContainEqual(expect.objectContaining({ url: review, discoveryChannel: 'history', planId: plan.planId }))
    const saveText = vi.fn()
    const pages = await fetchProductPages(selected, { now: () => now, saveText,
      web: { fetch: async () => { throw new Error('HTTP 403') } } })
    expect(pages.snapshots.items).toContainEqual(expect.objectContaining({
      candidatePageId: selected.find(page => page.url === review)?.candidatePageId, status: 'failed',
    }))
    expect(saveText).not.toHaveBeenCalled()
  })

  it('isolates workspaces, profiles, plan kinds and variants while permitting a normalized manufacturer', async () => {
    const { history, options, run } = fixture(root)
    await history.record(run(test))
    expect(await fixture(root, 'M6', 'Apple Inc.').history.read()).toHaveLength(1)
    expect(await fixture(root, 'Apple M6 Pro').history.read()).toEqual([])
    expect(await fixture(root, 'Apple M5').history.read()).toEqual([])
    for (const change of [{ cwd: undefined }, { directory: undefined }, { directory: join(root, 'other-profile') },
      { cwd: join(root, 'other-workspace') }, { plan: { ...options.plan, conference: { edition: '2026' } } },
      { plan: { ...options.plan, approval: { status: 'pending' as const } } }]) {
      expect(await productSourceHistory({ ...options, ...change }).read()).toEqual([])
    }
  })

  it('retains concurrent additions and ignores partial files, corrupt entries and mismatched hashes', async () => {
    const { history, options, run } = fixture(root)
    await Promise.all([history.record(run(review, test)), productSourceHistory(options).record(run(specs, test))])
    expect(options.warn).not.toHaveBeenCalled()
    const folder = join(root, (await readdir(root))[0]!)
    const files = await readdir(folder)
    expect(files).toHaveLength(3)
    await writeFile(join(folder, files[0]!), 'corrupt')
    await writeFile(join(folder, 'pending.tmp'), release)
    await writeFile(join(folder, 'f'.repeat(64) + '.url'), release)
    const stored = await history.read()
    expect(stored).toHaveLength(2)
    expect(stored.map(link => link.url)).not.toContain(release)
    await history.record(run(review, test, specs))
    expect(await history.read()).toHaveLength(3)
  })
})
