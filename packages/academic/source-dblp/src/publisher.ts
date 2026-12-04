/** Resolve publisher-deposited abstracts and full-text locations for already discovered DOIs. */
import { academicCatalogHtmlText } from '@deepseek-ai/dsh-academic-source'
import { canonicalDoi, editionUrl, fields, type DoiMetadata } from './records.ts'

const REQUEST_TIMEOUT_MS = 5_000

/**
 * @param dois DBLP-discovered DOI identifiers.
 * @param signal Caller cancellation.
 * @returns Optional metadata keyed by the exact matching DOI.
 */
export async function publisherMetadata(dois: readonly string[], signal?: AbortSignal): Promise<Map<string, DoiMetadata>> {
  const result = new Map<string, DoiMetadata>()
  const unique = [...new Set(dois)]
  // Bound the DOI filter length and avoid issuing one request per paper.
  const deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  const operation = signal ? AbortSignal.any([signal, deadline]) : deadline
  for (let i = 0; i < unique.length; i += 35) {
    const batch = unique.slice(i, i + 35)
    const url = new URL('https://api.crossref.org/works')
    url.searchParams.set('filter', batch.map(doi => 'doi:' + doi).join(','))
    url.searchParams.set('select', 'DOI,abstract,link')
    url.searchParams.set('rows', String(batch.length))
    try {
      const response = await fetch(url, { signal: operation, redirect: 'error', headers: { accept: 'application/json' } })
      if (!response.ok) { await response.body?.cancel(); break }
      const items = fields(fields(await response.json()).message).items
      if (!Array.isArray(items)) break
      for (const value of items) {
        const item = fields(value), doi = canonicalDoi(item.DOI)
        if (!doi || !batch.includes(doi)) continue
        const urls: string[] = []
        for (const raw of Array.isArray(item.link) ? item.link : []) {
          const link = fields(raw), candidate = editionUrl(link.URL)
          if (!candidate) continue
          const version = link['content-version']
          if (version != null && version !== 'vor' && version !== 'unspecified') continue
          if (link['content-type'] === 'application/pdf' || /\.pdf$|\/doi\/pdf\//iu.test(candidate.pathname)) {
            urls.push(candidate.href)
          }
        }
        result.set(doi, { abstract: typeof item.abstract === 'string' ? academicCatalogHtmlText(item.abstract) : null, urls })
      }
    } catch {
      // The provider retains these bibliography rows and checks caller cancellation before returning.
      break
    }
  }
  return result
}
