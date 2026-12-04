/** Extract publications from USENIX's proceedings index and official paper pages. */
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import { AcademicSourceError, parseAcademicPaperCitation, type AcademicCatalogRecord } from '@deepseek-ai/dsh-academic-source'

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element
const site = 'https://www.usenix.org'

function* elements(node: Node, tag?: string): Generator<Element, void, undefined> {
  if ('tagName' in node && (!tag || node.tagName === tag)) yield node
  if ('childNodes' in node) for (const child of node.childNodes) yield* elements(child, tag)
}

function attribute(node: Element, name: string): string {
  return node.attrs.find(attr => attr.name === name)?.value ?? ''
}

function hasClass(node: Element, name: string): boolean {
  return attribute(node, 'class').split(/\s+/u).includes(name)
}

function textContent(node: Node): string {
  if ('value' in node) return node.value
  if (!('childNodes' in node)) return ''
  return node.childNodes.map(textContent).join(' ').replace(/\s+/gu, ' ').trim()
}

function siteUrl(value: string, base: string): URL | null {
  if (!value || !URL.canParse(value, base)) return null
  const url = new URL(value, base)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port
    || !['www.usenix.org', 'usenix.org', 'files.usenix.org', 'static.usenix.org'].includes(url.hostname)) return null
  url.protocol = 'https:'
  return url
}

/** Read paper links from the Title column, distinguishing a genuine empty search from an unexpected page.
 * @param html HTML returned by the proceedings query.
 * @param query Exact terms sent to the directory.
 * @returns Ordered distinct official paper URLs and the availability of another directory page.
 */
export function proceedingsResults(html: string, query: string): { urls: string[]; more: boolean } {
  const doc = parse(html)
  const form = [...elements(doc, 'form')].find(e => attribute(e, 'id') === 'search-form')
  if (!form || ![...elements(form, 'input')].some(e => attribute(e, 'name') === 'keys' && attribute(e, 'value') === query)) {
    throw new AcademicSourceError('USENIX did not return the requested proceedings query', 'ACADEMIC_SOURCE_PARSE_ERROR')
  }
  const table = [...elements(doc, 'table')].find(e => hasClass(e, 'proceedings'))
  if (!table) {
    if ([...elements(doc, 'li')].some(e => textContent(e).startsWith('Check if your spelling is correct'))) return { urls: [], more: false }
    throw new AcademicSourceError('USENIX proceedings results not recognized', 'ACADEMIC_SOURCE_PARSE_ERROR')
  }
  const urls = new Set<string>()
  for (const row of elements(table, 'tr')) {
    const titleCell = [...elements(row, 'td')][1]
    if (!titleCell) continue
    const a = elements(titleCell, 'a').next().value
    if (!a) continue
    const url = siteUrl(attribute(a, 'href'), site)
    if (url?.hostname === 'www.usenix.org' && /^\/conference\/[^/]+\/.+/u.test(url.pathname)) urls.add(url.origin + url.pathname)
  }
  return { urls: [...urls], more: [...elements(doc, 'li')].some(e => hasClass(e, 'pager-next')) }
}

/** Publisher-confirmed paper metadata and its official PDF location, when present. */
export interface UsenixPaper {
  readonly record: AcademicCatalogRecord
  readonly pdf: string | null
}

/** Recognize a bibliographic paper and extract its own abstract and full-text link.
 * @param html Official conference page.
 * @param recordId Canonical USENIX landing URL from the results table.
 * @returns Confirmed paper, or null for a presentation without scholarly paper metadata.
 */
export function proceedingsPaper(html: string, recordId: string): UsenixPaper | null {
  const doc = parse(html)
  const meta = [...elements(doc, 'meta')]
  if (!meta.some(e => attribute(e, 'name') === 'citation_title')) {
    if ([...elements(doc, 'main')].length && [...elements(doc, 'h1')].length) return null
    throw new AcademicSourceError('USENIX returned an unrecognized paper page', 'ACADEMIC_SOURCE_PARSE_ERROR')
  }
  const citation = parseAcademicPaperCitation(html)
  const paperField = [...elements(doc, 'div')].find(e => hasClass(e, 'field-name-field-presentation-pdf')
    || hasClass(e, 'field-name-field-presentation-paper'))
  const pdf = [citation.pdfUrl, ...(paperField ? [...elements(paperField, 'a')].map(e => attribute(e, 'href')) : [])]
    .map(value => siteUrl(value ?? '', recordId)).find(url => url && /\.pdf$/iu.test(url.pathname))
  const bibtex = [...elements(doc, 'div')].find(e => hasClass(e, 'bibtex-text-entry'))
  const hasPages = meta.some(e => attribute(e, 'name') === 'citation_firstpage' && /\d/u.test(attribute(e, 'content')))
  if (!hasPages && !/^@inproceedings\s*[{(]/iu.test(bibtex ? textContent(bibtex) : '') && !(paperField && pdf)) return null
  const field = [...elements(doc, 'div')].find(e => hasClass(e, 'field-name-field-paper-description'))
  const abstract = field && [...elements(field, 'div')].find(e => hasClass(e, 'field-items'))
  return {
    record: { recordId, title: citation.title, authors: citation.authors, venue: citation.venue,
      year: citation.year, doi: citation.doi, keywords: citation.keywords,
      abstract: (abstract && textContent(abstract)) || citation.abstract },
    pdf: pdf?.href ?? null,
  }
}
