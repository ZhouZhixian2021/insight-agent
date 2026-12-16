import { createHash } from 'node:crypto'
import { MaterialWorkQueue } from '@deepseek-ai/dsh-llm'
import type { AvailableSourceSnapshot, CandidatePage, ProductQuestion } from '@deepseek-ai/dsh-product-insight-model'
import type { ConferenceEdition, Product } from '@deepseek-ai/dsh-product-insight-model'
import { fetchProductPages, PRODUCT_PAGE_FETCH_CONCURRENCY, productTextMaterialLinks, type ProductPageFetchAdapters, type ProductPageFetchResult, type ProductPageImage } from '@deepseek-ai/dsh-product-insight-source'
import { MaterialFollowUps } from './material-follow-ups.ts'
import { ConferenceSelection } from './conference-selection.ts'
import { isConferenceAgendaParagraph } from './conference-evidence.ts'
import type { ProductInvestigationAdapters, ProductInvestigationCheckpoint } from './index.ts'
import type { ReviewedProductPage } from './page-summary.ts'
import type { ProductImageCard } from './report.ts'

/** Number of captured webpages that can be read and reviewed at once. */
export const DEFAULT_MATERIAL_MODEL_CONCURRENCY = 12

type PageOutcome = { summary: ReviewedProductPage } | { error: unknown; page: CandidatePage }

/** Earlier snapshots only stored text. Recover visible material links without fetching the page again. */
async function restoreMaterialLinks(pages: ProductPageFetchResult, candidates: readonly CandidatePage[],
  readText: ProductInvestigationAdapters['readText'], signal: AbortSignal): Promise<ProductPageFetchResult> {
  const items = []
  for (const snapshot of pages.snapshots.items) {
    if (signal.aborted) return pages
    if (snapshot.status === 'available' && snapshot.materialLinks === undefined) {
      const page = candidates.find(candidate => candidate.candidatePageId === snapshot.candidatePageId)
      const text = await readText(snapshot.contentRef).catch(() => undefined)
      if (page && text && snapshot.contentHash === `sha256:${createHash('sha256').update(text).digest('hex')}`) {
        items.push({ ...snapshot, materialLinks: productTextMaterialLinks(text, page.url) })
        continue
      }
    }
    items.push(snapshot)
  }
  return { ...pages, snapshots: { ...pages.snapshots, items } }
}

/** Start captured materials immediately; publish source numbers and recovery cursors in candidate order. */
export async function reviewCapturedPages(options: {
  candidates: readonly CandidatePage[]
  adapters: Pick<ProductPageFetchAdapters, 'web' | 'now' | 'saveText'>
    & Pick<ProductInvestigationAdapters, 'readText' | 'savedImageCards'>
  summarize: NonNullable<ProductInvestigationAdapters['summarizePage']>
  maximumCharacters: number
  /** Historical plans that authorized only named publishers retain their host boundary. */
  allowedHosts?: readonly string[]
  conference?: boolean
  conferenceIdentity?: { product: Product; conference: ConferenceEdition }
  conferenceQuestions?: readonly ProductQuestion[]
  maximumFollowUpPages?: number
  modelConcurrency?: number
  checkpoint?: ProductInvestigationCheckpoint
  signal?: AbortSignal
  onCaptured: (pages: ProductPageFetchResult, candidates: readonly CandidatePage[], update?: boolean) => Promise<void>
  onConferenceGap?: (failedIds: ReadonlySet<CandidatePage['candidatePageId']>,
    gap: ReturnType<ConferenceSelection['searchGap']>) => Promise<readonly CandidatePage[]>
  onSettled: (nextIndex: number, outcome?: PageOutcome) => Promise<void>
}): Promise<{ pages: ProductPageFetchResult; images: ProductImageCard[] }> {
  const { candidates, adapters, checkpoint, maximumCharacters } = options
  const lifetime = new AbortController()
  const active = options.signal ? AbortSignal.any([options.signal, lifetime.signal]) : lifetime.signal
  const capacity = options.modelConcurrency ?? DEFAULT_MATERIAL_MODEL_CONCURRENCY
  const slots = new MaterialWorkQueue(capacity, active)
  const fetchSlots = new MaterialWorkQueue(PRODUCT_PAGE_FETCH_CONCURRENCY, active)
  const pool = new MaterialFollowUps(candidates, adapters.now, options.allowedHosts, options.maximumFollowUpPages,
    options.conference === true, options.conferenceIdentity && options.conferenceQuestions
      ? { product: options.conferenceIdentity.product, questions: options.conferenceQuestions } : undefined)
  const tasks = new Map<string, Promise<PageOutcome>>()
  const selection = options.conference && options.conferenceIdentity && options.conferenceQuestions
    ? new ConferenceSelection(options.conferenceIdentity.product, options.conferenceIdentity.conference.edition,
      options.conferenceQuestions, candidates) : undefined
  const captures: Promise<void>[] = []
  const additional: ProductPageFetchResult[] = []
  let base: ProductPageFetchResult | undefined
  let initialized = false, revision = 0, published = 0
  let writes = Promise.resolve()
  const serialize = (write: () => Promise<void>) => {
    writes = writes.then(write)
    // Producers may finish before the ordered checkpoint consumer reaches them.
    void writes.catch(() => { lifetime.abort() })
    return writes
  }
  function currentPages(): ProductPageFetchResult {
    if (!base) throw new Error('Cannot publish follow-ups before the initial capture')
    if (!additional.length) return base
    const items = [...base.snapshots.items, ...additional.flatMap(batch => batch.snapshots.items)]
    const failures = [...base.snapshots.failures, ...additional.flatMap(batch => batch.snapshots.failures)]
    return { snapshots: { schemaVersion: 1, items, failures, status: failures.length === 0 ? 'success'
      : items.some(s => s.status === 'available') ? 'partial_success' : 'failed' },
    images: [...base.images ?? [], ...additional.flatMap(batch => batch.images ?? [])], cancelled: active.aborted }
  }
  function publishChange() {
    revision++
    if (!initialized) return
    void serialize(async () => {
      if (published === revision || active.aborted) return
      published = revision
      await options.onCaptured(currentPages(), pool.list(), true)
    })
  }
  const capture = (pages: readonly CandidatePage[]) => fetchProductPages(pages, { ...adapters,
    reviewLayout: { conferenceMaterials: options.conference === true,
      ...(options.conferenceIdentity && { conferenceIdentity: { ...options.conferenceIdentity,
        ...(options.conferenceQuestions && { questions: options.conferenceQuestions }) } }) },
    withCaptureSlot: async (work) => {
      try { await fetchSlots.run('text', work) } catch (error) { if (!active.aborted) throw error }
    },
    onPageSaved: (page, snapshot, text, images) => { enqueue(page, snapshot, () => text, images) },
  }, active, maximumCharacters)
  function schedule(page: CandidatePage) {
    const captured = capture([page]).then((batch) => {
      if (!batch.snapshots.items.length || active.aborted) return
      additional.push(batch)
      publishChange()
    })
    captures.push(captured)
    void captured.catch(() => { lifetime.abort() })
  }
  const enqueue = (page: CandidatePage, snapshot: AvailableSourceSnapshot, load: () => string | Promise<string>,
    images: readonly ProductPageImage[]) => {
    const select = (links: ReviewedProductPage['followUpLinks'], paragraphs?: readonly string[]) => {
      if (selection) return
      const reviewedAgenda = options.conference && paragraphs?.some(isConferenceAgendaParagraph)
      if (!active.aborted && pool.select(page, snapshot, links, schedule, reviewedAgenda)) publishChange()
    }
    const task = slots.run('text', async () => {
      const text = await load()
      active.throwIfAborted()
      if (!text.length || text.length > maximumCharacters) throw new RangeError('Saved product page has no readable text within the approved limit')
      const terminal = page.discoveryChannel === 'material-link' && !(options.conference && pool.isFirstFollowUp(page))
      return options.summarize(page, terminal ? { ...snapshot, materialLinks: [] } : snapshot, text, active, images, select)
    }).then((summary) => {
      select(summary.followUpLinks, summary.paragraphs)
      return { summary }
    }, (error: unknown) => ({ page, error }))
    tasks.set(snapshot.candidatePageId, task)
  }
  try {
    base = checkpoint ? await restoreMaterialLinks(checkpoint.pages, candidates, adapters.readText, active)
      : await capture(candidates)
    published = revision
    await options.onCaptured(currentPages(), pool.list())
    initialized = true
    if (published !== revision) publishChange()
    const snapshots = base.snapshots.items
    const start = !checkpoint || checkpoint.stage === 'pages' ? 0
      : checkpoint.stage === 'evidence' ? checkpoint.nextIndex : snapshots.length
    if (checkpoint && !active.aborted) {
      const byId = new Map(candidates.map(page => [page.candidatePageId, page]))
      const savedIds = new Set(snapshots.map(s => s.candidatePageId))
      for (const page of candidates) if ((page.discoveryChannel === 'material-link'
        || selection && page.discoveryChannel?.endsWith(':conference-gap')) && !savedIds.has(page.candidatePageId)) schedule(page)
      const savedSummaries = new Map(checkpoint.pageSummaries?.map(note => [note.candidatePageId, note]))
      for (const [index, snapshot] of snapshots.entries()) {
        if (snapshot.status !== 'available') continue
        const page = byId.get(snapshot.candidatePageId)
        if (!page) throw new RangeError('Saved page has no discovered candidate')
        if (index < start) {
          const saved = savedSummaries.get(page.candidatePageId)
          if (selection && saved) {
            selection.collect(page, snapshot, saved)
            continue
          }
          const reviewedAgenda = options.conference && saved?.paragraphs.some(isConferenceAgendaParagraph)
          if (pool.select(page, snapshot, saved?.followUpLinks, schedule, reviewedAgenda)) publishChange()
          continue
        }
        const figures = base.images?.filter(image => image.candidatePageId === undefined
          ? image.pageUrl === page.url : image.candidatePageId === page.candidatePageId) ?? []
        enqueue(page, snapshot, () => adapters.readText(snapshot.contentRef), figures)
      }
    }
    async function settle(snapshot: ProductPageFetchResult['snapshots']['items'][number], next: number) {
      const outcome = await tasks.get(snapshot.candidatePageId)
      if (snapshot.status === 'available' && !outcome) throw new Error('Saved page is missing its review task')
      if (selection && snapshot.status === 'available' && outcome && 'summary' in outcome) {
        const page = pool.list().find(item => item.candidatePageId === snapshot.candidatePageId)
        if (page) selection.collect(page, snapshot, outcome.summary)
      } else if (selection) selection.releaseAllocation(snapshot.candidatePageId)
      if (!active.aborted) await serialize(() => options.onSettled(next, outcome))
    }
    for (const [offset, snapshot] of snapshots.slice(start).entries()) {
      if (active.aborted) break
      await settle(snapshot, start + offset + 1)
    }
    if (!options.conference) {
      let settled = snapshots.length
      for (let nextCapture = 0; nextCapture < captures.length && !active.aborted;) {
        const batch = captures.slice(nextCapture)
        nextCapture += batch.length
        await Promise.all(batch)
        await writes
        for (const snapshot of currentPages().snapshots.items.slice(settled)) {
          if (active.aborted) break
          await settle(snapshot, ++settled)
        }
      }
    } else {
      let deferredDocumentGap = !!selection?.expectsDocument
      if (selection && options.onConferenceGap && !active.aborted && !candidates.some(p => p.discoveryChannel === 'material-link')) {
        const failedIds = new Set(snapshots.filter(item => item.status === 'failed').map(item => item.candidatePageId))
        const gap = selection.searchGap(pool.remaining)
        if (selection.fillSubject(pool, schedule)) publishChange()
        else if (gap || failedIds.size && !deferredDocumentGap) {
          deferredDocumentGap = false
          const replacements = await options.onConferenceGap(failedIds, gap)
          if (replacements.length && !active.aborted) {
            pool.addCandidates(replacements, schedule)
            publishChange()
          }
        }
      }
      // A reviewed conference index can schedule a final batch while its own summary settles.
      let settled = snapshots.length
      for (let nextCapture = 0; !active.aborted;) {
        if (selection?.flush(pool, schedule)) publishChange()
        if (nextCapture === captures.length && selection && deferredDocumentGap && !active.aborted) {
          deferredDocumentGap = false
          // A direct reference is stronger than another search. Spend at most the existing gap opportunity.
          if (selection.fillDocument(pool, schedule)) publishChange()
          else {
            const gap = selection.documentGap(pool.remaining)
            if (gap && options.onConferenceGap) {
              await writes
              const failed = currentPages().snapshots.items.filter(item => item.status === 'failed')
              const replacements = await options.onConferenceGap(new Set(failed.map(item => item.candidatePageId)), gap)
              if (replacements.length && !active.aborted) {
                pool.addCandidates(replacements, schedule)
                publishChange()
              }
            }
          }
        }
        if (nextCapture === captures.length && selection?.flush(pool, schedule, true)) publishChange()
        if (nextCapture === captures.length) break
        const batch = captures.slice(nextCapture)
        nextCapture += batch.length
        await Promise.all(batch)
        await writes
        for (const snapshot of currentPages().snapshots.items.slice(settled)) {
          if (active.aborted) break
          await settle(snapshot, ++settled)
        }
      }
    }
    const pages = currentPages()
    const images = active.aborted ? [] : await adapters.savedImageCards?.(pages.images ?? [], active) ?? []
    return { pages, images }
  } finally {
    lifetime.abort()
    await Promise.allSettled(captures)
    await Promise.allSettled(tasks.values())
    await writes
  }
}
