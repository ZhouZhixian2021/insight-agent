/** Batch lookup of indexed abstracts for DBLP works without publisher abstracts. */
import { canonicalDoi, fields, type DblpPaper, type DoiMetadata } from './records.ts'

function identity(paper: DblpPaper): string | null {
  if (paper.preprint && paper.arxiv) return 'ARXIV:' + paper.arxiv.replace(/v\d+$/iu, '').toLowerCase()
  return paper.doi ? 'DOI:' + paper.doi : null
}

/**
 * @param papers Existing DBLP papers.
 * @param publisher Exact-DOI Crossref metadata.
 * @param signal Shared auxiliary lookup budget.
 * @returns Abstracts for exact known identifiers only.
 */
export async function indexedAbstracts(papers: readonly DblpPaper[], publisher: ReadonlyMap<string, DoiMetadata>,
  signal: AbortSignal): Promise<Map<string, string>> {
  const pending = new Set<string>()
  for (const paper of papers) {
    if (paper.doi && publisher.get(paper.doi)?.abstract) continue
    const id = identity(paper)
    if (id) pending.add(id)
  }
  const abstracts = new Map<string, string>()
  const ids = [...pending]
  for (let start = 0; start < ids.length && !signal.aborted; start += 500) {
    const batch = ids.slice(start, start + 500)
    try {
      const response = await fetch('https://api.semanticscholar.org/graph/v1/paper/batch?fields=externalIds,abstract', {
        method: 'POST', body: JSON.stringify({ ids: batch }), signal, redirect: 'error',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
      })
      if (!response.ok) { await response.body?.cancel(); break }
      const items: unknown = await response.json()
      if (!Array.isArray(items)) break
      for (const raw of items) {
        const item = fields(raw), external = fields(item.externalIds)
        if (typeof item.abstract !== 'string' || !item.abstract.trim()) continue
        const doi = canonicalDoi(external.DOI)
        const supplied = [doi ? 'DOI:' + doi : null, typeof external.ArXiv === 'string'
          ? 'ARXIV:' + external.ArXiv.replace(/v\d+$/iu, '').toLowerCase() : null]
        for (const id of supplied) if (id && pending.has(id)) abstracts.set(id, item.abstract.trim())
      }
    } catch { break }
  }
  const result = new Map<string, string>()
  for (const paper of papers) {
    const abstract = abstracts.get(identity(paper) ?? '')
    if (abstract) result.set(paper.id, abstract)
  }
  return result
}
