/** Search the official dblp bibliography for the active research query. */
import { AcademicSourceError } from '@deepseek-ai/dsh-academic-source'
import type { AcademicSourceProvider, AcademicSourceSearchRequest, AcademicSourceSearchResult } from '@deepseek-ai/dsh-academic-source'
import { fields, normalizePaper, paperFromHit } from './records.ts'
import { publisherMetadata } from './publisher.ts'
import { indexedAbstracts } from './abstracts.ts'

/** DBLP publication search and same-work full-text locations. */
export class DblpProvider implements AcademicSourceProvider {
  readonly id = 'dblp'
  readonly limitations = ['DBLP indexes computing publications by title and bibliography; publisher abstracts and open full texts are available for a subset.']
  private readonly locations = new Map<string, readonly string[]>()

  available(): boolean { return true }

  fullTextUrls(recordId: string): readonly string[] { return this.locations.get(recordId) ?? [] }

  async search(request: AcademicSourceSearchRequest, signal?: AbortSignal): Promise<AcademicSourceSearchResult> {
    const requested = request.maxResults ?? 100
    if (!request.query.trim() || /[\r\n]/u.test(request.query) || !Number.isSafeInteger(requested) || requested < 1) {
      throw new AcademicSourceError('DBLP requires a query and a positive result limit', 'ACADEMIC_SOURCE_INVALID_REQUEST')
    }
    const limit = Math.min(1_000, requested)
    const url = new URL('https://api.dblp.org/v1/search/publ/api')
    url.search = new URLSearchParams({ q: request.query, format: 'json', h: String(limit), c: '0' }).toString()
    const deadline = AbortSignal.timeout(15_000)
    try {
      signal?.throwIfAborted()
      const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
        redirect: 'error', headers: { accept: 'application/json', 'user-agent': 'deepseek-harness/0.0.1 (+https://github.com/deepseek-ai)' } })
      if (!response.ok) {
        await response.body?.cancel()
        throw new AcademicSourceError(`DBLP returned HTTP ${response.status}`,
          response.status === 429 ? 'ACADEMIC_SOURCE_RATE_LIMIT' : 'ACADEMIC_SOURCE_PROVIDER_ERROR')
      }
      const result = fields(fields(await response.json()).result)
      const hits = fields(result.hits), total = hits['@total']
      if (String(fields(result.status)['@code']) !== '200' || !/^\d+$/u.test(String(total))
        || (!Array.isArray(hits.hit) && !(hits.hit === undefined && Number(total) === 0))) {
        throw new AcademicSourceError('DBLP returned an invalid publication search response', 'ACADEMIC_SOURCE_PARSE_ERROR')
      }
      const hitsPage: unknown[] = Array.isArray(hits.hit) ? hits.hit : []
      const papers = hitsPage.slice(0, limit).map(paperFromHit).filter(p => p !== null)
      const auxiliaryDeadline = AbortSignal.timeout(7_000)
      const auxiliarySignal = signal ? AbortSignal.any([signal, auxiliaryDeadline]) : auxiliaryDeadline
      const metadata = await publisherMetadata(papers.flatMap(p => p.doi && !p.doi.startsWith('10.48550/arxiv.') ? [p.doi] : []), auxiliarySignal)
      const abstracts = await indexedAbstracts(papers, metadata, auxiliarySignal)
      signal?.throwIfAborted()
      const works = papers.map((paper) => {
        const supplement = paper.doi ? metadata.get(paper.doi) : undefined
        const prior = paper.preprint ? [] : this.locations.get(paper.id) ?? []
        this.locations.delete(paper.id)
        this.locations.set(paper.id, [...new Set([...paper.urls, ...(paper.preprint ? [] : supplement?.urls ?? []), ...prior])])
        return normalizePaper(paper, supplement?.abstract ?? abstracts.get(paper.id))
      })
      for (const oldest of this.locations.keys()) {
        if (this.locations.size <= 4_096) break
        this.locations.delete(oldest)
      }
      return { works, truncated: Number(total) > Math.min(hitsPage.length, limit) }
    } catch (cause) {
      if (signal?.aborted) throw new AcademicSourceError('DBLP search cancelled', 'ACADEMIC_SOURCE_ABORTED')
      if (cause instanceof AcademicSourceError) throw cause
      if (deadline.aborted) throw new AcademicSourceError('DBLP request timed out', 'ACADEMIC_SOURCE_TIMEOUT')
      if (cause instanceof SyntaxError) throw new AcademicSourceError('DBLP returned invalid JSON', 'ACADEMIC_SOURCE_PARSE_ERROR')
      throw new AcademicSourceError('DBLP request failed', 'ACADEMIC_SOURCE_NETWORK_ERROR', { cause })
    }
  }
}
