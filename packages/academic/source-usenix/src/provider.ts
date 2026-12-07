/** Search the publisher's cross-conference proceedings directory without enumerating venues. */
import pLimit from 'p-limit'
import { AcademicSourceError, fetchAcademicPaperPage, normalizeAcademicCatalogRecord,
  type AcademicSourceProvider, type AcademicSourceSearchRequest, type AcademicSourceSearchResult } from '@deepseek-ai/dsh-academic-source'
import { proceedingsPaper, proceedingsResults, type UsenixPaper } from './parse.ts'

/** Instance-owned directory and metadata request limits. */
export interface UsenixOptions {
  /** Total directory and bibliographic detail time per query. */
  readonly timeoutMs: number
  /** Number of first-page results to inspect per query. */
  readonly maxResults: number
  /** Maximum concurrent requests for paper metadata across this instance. */
  readonly detailConcurrency: number
  /** Number of recently discovered papers whose metadata and PDF links are retained. */
  readonly maxCachedRecords: number
}

/** USENIX metadata discovery; downloads of full papers belong to the full-text stage. */
export class UsenixProvider implements AcademicSourceProvider {
  readonly id = 'usenix'
  readonly limitations: readonly string[]
  private readonly papers = new Map<string, UsenixPaper>()
  private readonly loadDetail

  /** @param options Validated search deadline, result bound, concurrency and cache capacity. */
  constructor(private readonly options: UsenixOptions) {
    this.loadDetail = pLimit(options.detailConcurrency)
    this.limitations = [`USENIX searches its first proceedings results page across conferences and checks up to ${options.maxResults} paper metadata pages per query. Its collection focuses on computing.`,
      'USENIX publication dates describe conference publication; the first public release date can be unknown.']
  }

  available(): boolean { return true }
  fullTextUrls(recordId: string): readonly string[] {
    const pdf = this.papers.get(recordId)?.pdf
    return pdf ? [pdf] : []
  }

  async search(request: AcademicSourceSearchRequest, signal?: AbortSignal): Promise<AcademicSourceSearchResult> {
    const query = request.query.trim()
    if (!query || query === '.' || query === '..' || /[\r\n]/u.test(request.query)
      || (request.maxResults !== undefined && (!Number.isSafeInteger(request.maxResults) || request.maxResults < 1))) {
      throw new AcademicSourceError('USENIX requires one query and a positive result count', 'ACADEMIC_SOURCE_INVALID_REQUEST')
    }
    if (signal?.aborted) throw new AcademicSourceError('USENIX search cancelled', 'ACADEMIC_SOURCE_ABORTED')
    const limit = Math.min(request.maxResults ?? this.options.maxResults, this.options.maxResults)
    const timeout = AbortSignal.timeout(this.options.timeoutMs)
    const operation = signal ? AbortSignal.any([signal, timeout]) : timeout
    const found = new Map<string, UsenixPaper>()
    let urls: string[] = []
    const outcome = (truncated: boolean): AcademicSourceSearchResult => ({
      works: urls.flatMap((url) => {
        const paper = found.get(url)
        if (!paper) return []
        const work = normalizeAcademicCatalogRecord(this.id, paper.record)
        return [{ ...work, academicWork: { ...work.academicWork, firstPublicDate: { status: 'unknown' as const,
          reason: 'USENIX identifies conference publication, not the first public release.' } } }]
      }), truncated,
    })
    let onAbort: (() => void) | undefined
    const interrupted = new Promise<never>((_, reject) => {
      onAbort = () => { reject(new Error('USENIX request interrupted', { cause: operation.reason })) }
      operation.addEventListener('abort', onAbort, { once: true })
    })
    try {
      const url = new URL('https://www.usenix.org/publications/proceedings/' + encodeURIComponent(query))
      const html = await Promise.race([interrupted, fetchAcademicPaperPage(this.id, url, operation)])
      if (html === null) throw new AcademicSourceError('USENIX proceedings directory unavailable', 'ACADEMIC_SOURCE_PROVIDER_ERROR')
      const result = proceedingsResults(html, query)
      urls = result.urls.slice(0, limit)
      const details = await Promise.race([interrupted, Promise.allSettled(urls.map(async (recordId) => {
        const paper = this.papers.get(recordId) ?? await this.loadDetail(async () => {
          operation.throwIfAborted()
          const cached = this.papers.get(recordId)
          if (cached) return cached
          const page = await fetchAcademicPaperPage(this.id, new URL(recordId), operation)
          if (page === null) throw new AcademicSourceError('USENIX paper page no longer available', 'ACADEMIC_SOURCE_PROVIDER_ERROR')
          return proceedingsPaper(page, recordId)
        })
        operation.throwIfAborted()
        if (paper) {
          this.papers.delete(recordId)
          this.papers.set(recordId, paper)
          if (this.papers.size > this.options.maxCachedRecords) {
            const oldest = this.papers.keys().next()
            if (!oldest.done) this.papers.delete(oldest.value)
          }
          found.set(recordId, paper)
        }
      }))])
      const failed = details.find(item => item.status === 'rejected')
      if (failed && !found.size) throw failed.reason
      return outcome(result.more || result.urls.length > limit || Boolean(failed))
    } catch (cause: unknown) {
      if (signal?.aborted) throw new AcademicSourceError('USENIX search cancelled', 'ACADEMIC_SOURCE_ABORTED', { cause })
      if (timeout.aborted) {
        if (found.size) return outcome(true)
        throw new AcademicSourceError('USENIX search timed out', 'ACADEMIC_SOURCE_TIMEOUT', { cause })
      }
      throw cause
    } finally {
      if (onAbort) operation.removeEventListener('abort', onAbort)
    }
  }
}
