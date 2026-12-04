/** Distil individual DBLP search hits into the bibliography and locations used by academic ingestion. */
import { academicCatalogHtmlText, normalizeAcademicCatalogRecord, officialAcademicPdfUrl } from '@deepseek-ai/dsh-academic-source'
import type { AcademicSourceWork } from '@deepseek-ai/dsh-academic-source'

/** DBLP metadata and edition links before optional DOI enrichment. */
export interface DblpPaper {
  readonly id: string
  readonly title: string
  readonly year: string | null
  readonly authors: string[]
  readonly doi: string | null
  readonly venue: string | null
  readonly preprint: boolean
  readonly arxiv: string | null
  readonly urls: string[]
}

/** Publisher-deposited metadata matched to one exact DOI. */
export interface DoiMetadata {
  readonly abstract: string | null
  readonly urls: readonly string[]
}

/** @param value Decoded JSON. @returns Object properties or an empty record. */
export function fields(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function entries(value: unknown): unknown[] {
  return value == null ? [] : Array.isArray(value) ? value : [value]
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? academicCatalogHtmlText(value.replaceAll('&apos;', "'")) : null
}

/** @param value A supplied edition link. @returns A credential-free HTTP(S) location. */
export function editionUrl(value: unknown): URL | null {
  if (typeof value !== 'string' || !URL.canParse(value)) return null
  const url = new URL(value)
  return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url : null
}

function arxivId(url: URL): string | null {
  if (!['arxiv.org', 'www.arxiv.org', 'doi.org'].includes(url.hostname)) return null
  const id = url.pathname.replace(/^\/(?:abs|pdf|html|10\.48550\/arxiv\.)\/?/iu, '').replace(/\.pdf$/iu, '')
  return /^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v\d+)?$/iu.test(id) ? id : null
}

/** @param value DOI URL or bare DOI. @returns Canonical DOI or null. */
export function canonicalDoi(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const doi = value.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//iu, '').toLowerCase()
  return /^10\.\d{4,9}\/\S+$/u.test(doi) ? doi : null
}

/** @param raw One DBLP publication hit. @returns Searchable paper or null for unrelated record types and invalid rows. */
export function paperFromHit(raw: unknown): DblpPaper | null {
  const info = fields(fields(raw).info)
  const id = text(info.key), title = text(info.title)
  if (!id || !title || !['Conference and Workshop Papers', 'Journal Articles', 'Parts in Books or Collections',
    'Informal and Other Publications'].includes(String(info.type))) return null
  const aliases = entries(info.ee).map(value => editionUrl(fields(value).text ?? value)).filter(url => url !== null)
  const doi = canonicalDoi(info.doi) ?? aliases.filter(url => ['doi.org', 'dx.doi.org'].includes(url.hostname))
    .map(url => canonicalDoi(url.href)).find(Boolean) ?? null
  const arxiv = aliases.map(arxivId).find(Boolean) ?? (doi ? arxivId(new URL('https://doi.org/' + doi)) : null)
  const preprint = id.startsWith('journals/corr/') || (info.type === 'Informal and Other Publications' && arxiv !== null)
  if (info.type === 'Informal and Other Publications' && !preprint) return null
  const urls = new Set<string>()
  if (!preprint && doi) {
    const doiPdf = officialAcademicPdfUrl('https://doi.org/' + doi)
    if (doiPdf) urls.add(doiPdf)
  }
  for (const url of aliases) {
    if (preprint || arxivId(url) !== null) continue
    const pdf = officialAcademicPdfUrl(url.href)
    if (pdf) urls.add(pdf)
    else if (/\.pdf$/iu.test(url.pathname) || /\/doi\/pdf\//iu.test(url.pathname)) urls.add(url.href)
  }
  if (preprint && arxiv) { urls.add('https://arxiv.org/pdf/' + arxiv); urls.add('https://arxiv.org/html/' + arxiv) }
  if (!preprint && doi?.startsWith('10.1145/')) urls.add('https://dl.acm.org/doi/pdf/' + doi)
  return { id, title, year: text(info.year), doi, preprint, arxiv, urls: [...urls],
    authors: entries(fields(info.authors).author).map(value => text(fields(value).text ?? value))
      .filter(name => name !== null).map(name => name.replace(/ \d{4}$/u, '')),
    venue: entries(info.venue).map(text).filter(Boolean).join(', ') || null }
}

/**
 * @param paper DBLP paper.
 * @param abstract Abstract for the paper's exact DOI or arXiv identifier.
 * @returns Source work/version and bibliographic metadata.
 */
export function normalizePaper(paper: DblpPaper, abstract?: string | null): AcademicSourceWork {
  const base = normalizeAcademicCatalogRecord('dblp', { ...paper, recordId: paper.id, abstract: abstract ?? null })
  const identifiers = [...base.academicWork.externalIdentifiers]
  if (paper.arxiv) identifiers.push({ kind: 'arxiv', originalValue: paper.arxiv,
    normalizedValue: paper.arxiv.replace(/v\d+$/iu, ''), sourceProvider: 'dblp' })
  return {
    ...base,
    academicWork: {
      ...base.academicWork, externalIdentifiers: identifiers,
      firstPublicDate: { status: 'unknown', reason: 'DBLP supplies a bibliographic year without a verified first release date.' },
      publicationStatus: paper.preprint ? { status: 'available', value: 'preprint' } : base.academicWork.publicationStatus,
    },
    workVersion: {
      ...base.workVersion,
      ...(paper.preprint ? { versionType: 'preprint' as const, externalIdentifiers: identifiers } : {}),
      versionLabel: { status: 'unknown', reason: 'DBLP supplies no revision label.' },
    },
  }
}
