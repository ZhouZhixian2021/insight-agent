/** Acquire selected product pages and persist their canonical text before publishing snapshots. */
import { createProductFailureId, createSourceSnapshotId,
  type AvailableSourceSnapshot, type CandidatePage, type ConferenceEdition, type Product, type ProductBatchResult,
  type ProductFailure, type ProductQuestion, type SourceSnapshot,
} from '@deepseek-ai/dsh-product-insight-model'
import type { WebFetchResult } from '@deepseek-ai/dsh-web'
import { ConferenceFetch } from './conference-fetch.ts'
import { conferenceLanguageLinks, conferenceSessionKey, hasConferenceTranscript } from './conference-language.ts'

import { conferenceQuestionMentionsYear, rankConferenceSource } from './conference-sources.ts'
import { productPageImages, type ProductPageImage, prepareProductPage, prepareProductPdf, ProductPageEmptyError, ProductPageTextLimitError } from './page-content.ts'

/** Web, durable text storage, and clock supplied by the owning investigation. */
export interface ProductPageFetchAdapters {
  readonly web: {
    readonly onConferenceFetch?: (page: CandidatePage, detail: string) => void
    fetch(request: { readonly url: string }, signal?: AbortSignal): Promise<WebFetchResult>
    /** Optional raw retrieval of the same approved URL when converted text exceeds the bound. */
    fetchFullText?(request: { readonly url: string }, signal?: AbortSignal): Promise<WebFetchResult>
  }
  /** Must return only after the complete canonical text is durably available at the reference. */
  readonly saveText: (page: CandidatePage, text: string, contentHash: string) => Promise<string>
  /** Enqueue downstream work once this individual capture has been saved. */
  readonly onPageSaved?: (page: CandidatePage, snapshot: AvailableSourceSnapshot, text: string, images: readonly ProductPageImage[]) => void
  /** Optional shared capture slots covering acquisition, PDF parsing and durable text storage. */
  readonly withCaptureSlot?: (work: () => Promise<void>) => Promise<void>
  /** Preserve HTML rows and the full reading region of linked conference materials, recognizing prior saved text on resume. */
  readonly reviewLayout?: {
    previousSnapshots?: readonly SourceSnapshot[]
    conferenceMaterials?: boolean
    conferenceIdentity?: { product: Product; conference: ConferenceEdition; questions?: readonly ProductQuestion[] }
  }
  readonly now: () => string
}

/** Settled selected-page snapshots and cancellation state. */
export interface ProductPageFetchResult {
  readonly snapshots: ProductBatchResult<SourceSnapshot>
  readonly images?: readonly ProductPageImage[]
  readonly cancelled: boolean
}

/**
 * Match a fresh fetch to the cited page content and every declared applicability fact.
 * @param saved - Snapshot cited by retained evidence.
 * @param fetched - Newly acquired snapshot of the selected page.
 * @returns Whether both pages are available and their content and declarations match.
 */
export function sameProductPageFacts(saved: SourceSnapshot | undefined, fetched: SourceSnapshot | undefined): boolean {
  return saved?.status === 'available' && fetched?.status === 'available'
    && saved.candidatePageId === fetched.candidatePageId && saved.contentHash === fetched.contentHash
    && saved.sourcePublishedAt === fetched.sourcePublishedAt && saved.sourceUpdatedAt === fetched.sourceUpdatedAt
    && saved.productVersionLabel === fetched.productVersionLabel
    && saved.sourceRegionLabel === fetched.sourceRegionLabel && saved.declaredPublisher === fetched.declaredPublisher
}

/** Maximum number of candidate pages fetched at the same time. */
export const PRODUCT_PAGE_FETCH_CONCURRENCY = 8

/**
 * Refill up to eight capture slots as each page settles. Publish the batch in candidate order.
 * A failed page retains its own failed snapshot and successful siblings remain available.
 * @param candidates - Discovered pages; selected pages and legacy needs-review pages are fetched.
 * @param adapters - Web fetch, durable text storage, and clock.
 * @param signal - Optional cancellation stops dispatch and is propagated to active fetches, which are awaited before returning.
 * @param maximumCharacters - Optional approved text bound applied during preparation before persistence.
 * @returns Settled snapshots, failures, and cancellation status.
 */
export async function fetchProductPages(candidates: readonly CandidatePage[], adapters: ProductPageFetchAdapters,
  signal?: AbortSignal, maximumCharacters?: number): Promise<ProductPageFetchResult> {
  const settled: { snapshot: SourceSnapshot; images?: readonly ProductPageImage[]; failure?: ProductFailure }[] = []
  const previousHashes = new Map(adapters.reviewLayout?.previousSnapshots?.flatMap(s =>
    s.status === 'available' ? [[s.candidatePageId, s.contentHash] as const] : []))
  const acquire = async (candidate: CandidatePage, trace?: ConferenceFetch) => {
    const prepare = async (fetched: WebFetchResult, language = false) => {
      if (trace) {
        trace.phase = 'prepare'
        trace.status = fetched.statusCode
      }
      signal?.throwIfAborted()
      // A redirector or media link lands on the publisher that actually serves
      // the page, so a discovered page need not keep the host it was found on.
      // The official page keeps its host: a redirect out of it would attribute
      // the vendor's own page to someone else. The transport validates every
      // hop, and the cited URL stays the one discovery recorded.
      if (candidate.sourceType === 'official_product_page'
        && new URL(fetched.url).hostname !== new URL(candidate.url).hostname) {
        throw new RangeError('Product official page redirected to a different host; review the publisher before using it')
      }
      const identity = adapters.reviewLayout?.conferenceIdentity
      if (identity && fetched.url !== candidate.url) {
        const approvedHost = identity.product.officialUrl && new URL(identity.product.officialUrl).hostname
        const organiser = approvedHost === new URL(candidate.url).hostname
        const original = rankConferenceSource(identity.product, identity.conference, candidate.title ?? '',
          new URL(candidate.url), organiser, false)
        const destination = rankConferenceSource(identity.product, identity.conference, '',
          new URL(fetched.url), approvedHost === new URL(fetched.url).hostname, false)
        const requested = new URL(candidate.url)
        const landed = new URL(fetched.url)
        const session = conferenceSessionKey(candidate.url)
        if (session && session !== conferenceSessionKey(fetched.url)) {
          throw new RangeError('Conference page redirected away from the requested session')
        }
        const genericHome = requested.pathname !== '/' && landed.pathname === '/'
          && !landed.search && !landed.hash
        // An approved archive link may canonicalize its trailing slash, never switch sessions or editions.
        const [prior] = original.otherEditionYears
        const current = identity.conference.edition.match(/(?:19|20)\d{2}/u)?.[0]
        const comparison = original.conflicting && prior && current && prior < current && original.otherEditionYears.length === 1
          && conferenceQuestionMentionsYear(identity.product, requested.pathname, prior)
          && identity.questions?.some(q => candidate.questionIds.includes(q.questionId)
            && [q.text, ...q.searchQueries ?? [], ...q.searchTerms ?? []]
              .some(term => conferenceQuestionMentionsYear(identity.product, term, prior)))
        const sameArchive = language && !!session
          || requested.origin === landed.origin && requested.search === landed.search
          && requested.hash === landed.hash && requested.pathname.replace(/\/$/u, '') === landed.pathname.replace(/\/$/u, '')
        if (genericHome || (comparison ? !sameArchive : original.conflicting || destination.conflicting
          || original.editionPage && !destination.editionPage)) {
          throw new RangeError('Conference page redirected away from the requested edition')
        }
      }
      const previousHash = previousHashes.get(candidate.candidatePageId)
      const conferencePage = candidate.discoveryChannel?.split(':').at(-1) === 'conference-agenda'
        || adapters.reviewLayout?.conferenceMaterials === true && candidate.discoveryChannel === 'material-link'
      const prepared = fetched.body.kind === 'pdf' ? await prepareProductPdf(fetched, maximumCharacters, signal)
        : prepareProductPage(fetched, maximumCharacters, conferencePage ? { conferenceAgenda: true,
          ...(identity && { conferenceMaterial: true }), ...(previousHash && { previousHash }) }
          : adapters.reviewLayout && { ...(identity && { conferenceMaterial: true }), ...(previousHash && { previousHash }) })
      if (identity && candidate.discoveryChannel?.split(':')[0] === 'official-feed'
        && candidate.sourceType === 'other' && candidate.followedFrom?.length
        && !rankConferenceSource(identity.product, identity.conference, '', new URL(fetched.url), false, false,
          prepared.text.slice(0, 8_000)).bodyEditionPage) {
        throw new RangeError('Linked conference publisher page does not establish the requested edition')
      }
      const images = fetched.body.kind === 'html' ? productPageImages(fetched.body.content, fetched.url, conferencePage)
        .map(image => ({ ...image, candidatePageId: candidate.candidatePageId })) : []
      return { ...prepared, images }
    }
    signal?.throwIfAborted()
    const request = { url: candidate.url, ...(trace && { conferenceMaterial: true }) }
    const observe = (detail: string) => adapters.web.onConferenceFetch?.(candidate, detail)
    const fetched = trace ? await trace.read(() => adapters.web.fetch(request, signal), signal, observe)
      : await adapters.web.fetch(request, signal)
    const read = async (response: WebFetchResult) => {
      if (!trace || !adapters.reviewLayout?.conferenceIdentity || response.body.kind !== 'html') return prepare(response)
      const key = conferenceSessionKey(candidate.url)
      const prepared = await prepare(response).catch((error: unknown) => {
        if (key && error instanceof ProductPageEmptyError) return undefined
        throw error
      })
      if (prepared && hasConferenceTranscript(prepared.text)) return prepared
      if (key && key === conferenceSessionKey(response.url)) {
        for (const url of conferenceLanguageLinks(response.url, response.body.content)) {
          signal?.throwIfAborted()
          trace.originalUrl = candidate.url
          trace.languageAttempts++
          try {
            const other = await adapters.web.fetch({ ...request, url }, signal)
            if (other.body.kind !== 'html' || conferenceSessionKey(other.url) !== key
              || new URL(other.url).pathname.replace(/\/$/u, '') !== new URL(url).pathname.replace(/\/$/u, '')) continue
            const alternate = await prepare(other, true)
            if (!hasConferenceTranscript(alternate.text) || alternate.text.length < 300) continue
            trace.transcriptUrl = other.url
            return alternate
          } catch (error) {
            signal?.throwIfAborted()
            if (error instanceof Error && (error.name === 'AbortError'
              || 'code' in error && error.code === 'WEB_ABORTED')) throw error
            observe('language_fallback_failed=' + trace.languageAttempts)
          }
        }
        trace.status = response.statusCode
      }
      if (!prepared) throw new ProductPageEmptyError()
      if (/\/(?:video|watch|play)\/[^/]+/iu.test(new URL(response.url).pathname)) {
        const substantialLines = prepared.text.split('\n').filter(line => line.trim().length >= 180).length
        if (prepared.text.length < 2_000 || substantialLines < 2) {
          throw new RangeError('Conference video page has no readable speech text or transcript')
        }
      }
      return prepared
    }
    try {
      return await read(fetched)
    } catch (error) {
      if (fetched.body.kind !== 'text' || !(error instanceof ProductPageTextLimitError)) throw error
      const fetchFullText = adapters.web.fetchFullText?.bind(adapters.web)
      if (!fetchFullText) throw error
      signal?.throwIfAborted()
      if (trace) trace.phase = 'full-text'
      return read(trace ? await trace.read(() => fetchFullText(request, signal), signal, observe)
        : await fetchFullText(request, signal))
    }
  }
  const selected = candidates.filter(candidate => candidate.screening.status !== 'excluded')
  const entries = selected.entries()
  let stopped = false
  const stopping = () => stopped || signal?.aborted
  async function captureOne(index: number, candidate: CandidatePage): Promise<void> {
    const trace = adapters.reviewLayout?.conferenceIdentity || adapters.reviewLayout?.conferenceMaterials
      ? new ConferenceFetch() : undefined
    let prepared: Awaited<ReturnType<typeof acquire>>, snapshot: AvailableSourceSnapshot
    try {
      prepared = await acquire(candidate, trace)
      if (trace?.transcriptUrl) candidate = { ...candidate, url: trace.transcriptUrl }
      if (trace) trace.phase = 'save'
      signal?.throwIfAborted()
      const contentRef = await adapters.saveText(candidate, prepared.text, prepared.contentHash)
      signal?.throwIfAborted()
      if (contentRef.trim().length === 0) throw new RangeError('Saved page content reference is empty')
      snapshot = { schemaVersion: 1, sourceSnapshotId: createSourceSnapshotId(),
        candidatePageId: candidate.candidatePageId, observedAt: adapters.now(), status: 'available',
        ...(trace && { conferenceFetch: trace.snapshot() }),
        contentRef, contentHash: prepared.contentHash,
        materialLinks: prepared.materialLinks,
        ...prepared.sourcePublishedAt === undefined ? {} : { sourcePublishedAt: prepared.sourcePublishedAt },
        ...prepared.sourceUpdatedAt === undefined ? {} : { sourceUpdatedAt: prepared.sourceUpdatedAt },
        ...prepared.productVersionLabel === undefined ? {} : { productVersionLabel: prepared.productVersionLabel },
        ...prepared.sourceRegionLabel === undefined ? {} : { sourceRegionLabel: prepared.sourceRegionLabel },
        ...prepared.declaredPublisher === undefined ? {} : { declaredPublisher: prepared.declaredPublisher } }
    } catch (error) {
      if (signal?.aborted) return
      const diagnostic = trace?.describe(error)
      if (diagnostic) adapters.web.onConferenceFetch?.(candidate, diagnostic.detail)
      const message = error instanceof Error ? error.message : String(error)
      const failure: ProductFailure = { schemaVersion: 1, failureId: createProductFailureId(),
        stage: 'fetch', category: category(error), message: diagnostic ? message + ' [' + diagnostic.detail + ']' : message,
        retryable: diagnostic?.retryable ?? !(error instanceof RangeError), occurredAt: adapters.now(),
        candidatePageId: candidate.candidatePageId }
      settled[index] = { failure, snapshot: { schemaVersion: 1, sourceSnapshotId: createSourceSnapshotId(),
        candidatePageId: candidate.candidatePageId, observedAt: adapters.now(), status: 'failed',
        ...(trace && { conferenceFetch: trace.snapshot() }),
        failureId: failure.failureId } }
      return
    }
    settled[index] = { snapshot, images: prepared.images }
    if (!stopping()) adapters.onPageSaved?.(candidate, snapshot, prepared.text, prepared.images)
  }
  async function worker(): Promise<void> {
    for (const [index, candidate] of entries) {
      if (stopping()) return
      const work = () => captureOne(index, candidate)
      if (adapters.withCaptureSlot) await adapters.withCaptureSlot(work)
      else await work()
    }
  }
  const workers = Array.from({ length: Math.min(selected.length, PRODUCT_PAGE_FETCH_CONCURRENCY) }, () =>
    worker().catch((error: unknown) => { stopped = true; throw error }))
  for (const outcome of await Promise.allSettled(workers)) if (outcome.status === 'rejected') throw outcome.reason
  const snapshots = settled.flatMap(item => [item.snapshot])
  const images = settled.flatMap(item => item.images ?? [])
  const failures = settled.flatMap(item => item.failure ?? [])
  const available = snapshots.some(snapshot => snapshot.status === 'available')
  return { ...(images.length ? { images } : {}), snapshots: { schemaVersion: 1,
    status: failures.length === 0 ? 'success' : available ? 'partial_success' : 'failed',
    items: snapshots, failures }, cancelled: signal?.aborted ?? false }
}

function category(error: unknown): ProductFailure['category'] {
  if (error instanceof RangeError) return 'parse_failed'
  if (error instanceof DOMException && error.name === 'TimeoutError') return 'timeout'
  return 'network_error'
}
