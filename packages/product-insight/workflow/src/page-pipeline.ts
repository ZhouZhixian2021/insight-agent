import { MaterialWorkQueue } from '@deepseek-ai/dsh-llm'
import type { AvailableSourceSnapshot, CandidatePage } from '@deepseek-ai/dsh-product-insight-model'
import { fetchProductPages, type ProductPageFetchAdapters, type ProductPageFetchResult, type ProductPageImage } from '@deepseek-ai/dsh-product-insight-source'
import type { ProductInvestigationAdapters, ProductInvestigationCheckpoint } from './index.ts'
import type { ReviewedProductPage } from './page-summary.ts'
import type { ProductImageCard } from './report.ts'

/** Number of captured webpages that can be read and reviewed at once. */
export const DEFAULT_MATERIAL_MODEL_CONCURRENCY = 12

type PageOutcome = { summary: ReviewedProductPage } | { error: unknown; page: CandidatePage }

/** Start captured materials immediately; publish source numbers and recovery cursors in candidate order. */
export async function reviewCapturedPages(options: {
  candidates: readonly CandidatePage[]
  adapters: Pick<ProductPageFetchAdapters, 'web' | 'now' | 'saveText'>
    & Pick<ProductInvestigationAdapters, 'readText' | 'savedImageCards'>
  summarize: NonNullable<ProductInvestigationAdapters['summarizePage']>
  maximumCharacters: number
  modelConcurrency?: number
  checkpoint?: ProductInvestigationCheckpoint
  signal?: AbortSignal
  onCaptured: (pages: ProductPageFetchResult) => Promise<void>
  onSettled: (nextIndex: number, outcome?: PageOutcome) => Promise<void>
}): Promise<{ pages: ProductPageFetchResult; images: ProductImageCard[] }> {
  const { candidates, adapters, checkpoint, maximumCharacters } = options
  const lifetime = new AbortController()
  const active = options.signal ? AbortSignal.any([options.signal, lifetime.signal]) : lifetime.signal
  const capacity = options.modelConcurrency ?? DEFAULT_MATERIAL_MODEL_CONCURRENCY
  const slots = new MaterialWorkQueue(capacity, active)
  const tasks = new Map<string, Promise<PageOutcome>>()
  const enqueue = (page: CandidatePage, snapshot: AvailableSourceSnapshot, load: () => string | Promise<string>,
    images: readonly ProductPageImage[]) => {
    const task = slots.run('text', async () => {
      const text = await load()
      active.throwIfAborted()
      if (!text.length || text.length > maximumCharacters) throw new RangeError('Saved product page has no readable text within the approved limit')
      return options.summarize(page, snapshot, text, active, images)
    }).then(summary => ({ summary }), (error: unknown) => ({ page, error }))
    tasks.set(snapshot.candidatePageId, task)
  }
  try {
    const pages = checkpoint?.pages ?? await fetchProductPages(candidates, { ...adapters, reviewLayout: {},
      onPageSaved(page, snapshot, text, images) {
        enqueue(page, snapshot, () => text, images)
      },
    }, active, maximumCharacters)
    await options.onCaptured(pages)
    const snapshots = pages.snapshots.items
    const start = !checkpoint || checkpoint.stage === 'pages' ? 0
      : checkpoint.stage === 'evidence' ? checkpoint.nextIndex : snapshots.length
    if (checkpoint && !active.aborted) {
      const byId = new Map(candidates.map(page => [page.candidatePageId, page]))
      for (const snapshot of snapshots.slice(start)) {
        if (snapshot.status !== 'available') continue
        const page = byId.get(snapshot.candidatePageId)
        if (!page) throw new RangeError('Saved page has no discovered candidate')
        const figures = pages.images?.filter(image => image.candidatePageId === undefined
          ? image.pageUrl === page.url : image.candidatePageId === page.candidatePageId) ?? []
        enqueue(page, snapshot, () => adapters.readText(snapshot.contentRef), figures)
      }
    }
    for (const [index, snapshot] of snapshots.entries()) {
      if (index < start) continue
      if (active.aborted) break
      const outcome = await tasks.get(snapshot.candidatePageId)
      if (snapshot.status === 'available' && !outcome) throw new Error('Saved page is missing its review task')
      // The signal may change while waiting for a task. Do not advance the cursor on cancellation.
      if (options.signal?.aborted || lifetime.signal.aborted) break
      await options.onSettled(index + 1, outcome)
    }
    const images = active.aborted ? [] : await adapters.savedImageCards?.(pages.images ?? [], active) ?? []
    return { pages, images }
  } finally {
    lifetime.abort()
    await Promise.allSettled(tasks.values())
  }
}
