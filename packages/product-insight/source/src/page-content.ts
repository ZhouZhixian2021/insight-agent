/** Product-page content preparation and exact, source-bound evidence extraction. */
import { createHash } from 'node:crypto'
import { addAbortListener } from 'node:events'

import { createProductEvidenceId, type AvailableSourceSnapshot, type CandidatePage,
  type ProductEvidence, type ProductMaterialLink, type ProductQuestionId, type ProductSourceLocator } from '@deepseek-ai/dsh-product-insight-model'
import type { WebFetchResult } from '@deepseek-ai/dsh-web'
import { decodeHTMLStrict } from 'entities'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import { MaterialLinkCollector } from './material-links.ts'
import { conferencePreview } from './conference-preview.ts'

/** Maximum canonical text sent in one product evidence model request. */
export const PRODUCT_PAGE_FRAGMENT_CHARACTERS = 12_000
/** Repeated context sufficient to contain an excerpt of at most 1,500 characters across a window edge. */
export const PRODUCT_PAGE_FRAGMENT_OVERLAP_CHARACTERS = 1_499

/** A contiguous source window with UTF-16 offsets in the complete saved page. */
export interface ProductPageFragment {
  readonly start: number
  readonly end: number
  readonly text: string
}

/**
 * Partition saved text into ordered model windows without splitting a surrogate pair.
 * @param text - Complete canonical page text retained under its source hash.
 * @param overlapCharacters - Repeated characters at each window edge; absent means legacy contiguous windows.
 * @returns Bounded fragments whose ranges cover the original text.
 */
export function splitProductPageText(text: string, overlapCharacters = 0): readonly ProductPageFragment[] {
  if (!Number.isSafeInteger(overlapCharacters) || overlapCharacters < 0
    || overlapCharacters > PRODUCT_PAGE_FRAGMENT_OVERLAP_CHARACTERS) {
    throw new RangeError('Product page fragment overlap must be between 0 and 1499 characters')
  }
  return splitText(text, PRODUCT_PAGE_FRAGMENT_CHARACTERS, overlapCharacters)
}

const questionWords = new Intl.Segmenter(undefined, { granularity: 'word' })
const commonQuestionWord = /^(a|an|and|are|can|do|does|for|how|in|is|it|of|on|the|to|what|when|where|which|的|了|是|有|吗|什么|如何|多少|是否)$/u

/** Select the terms of an approved question used to locate text or refine a follow-up search. */
export function productQuestionTerms(question: string): ReadonlySet<string> {
  return new Set([...questionWords.segment(question.toLowerCase())]
    .filter(word => word.isWordLike && !commonQuestionWord.test(word.segment)).map(word => word.segment))
}

function fragmentScore(text: string, terms: ReadonlySet<string>): number {
  const lower = text.toLowerCase()
  const words = new Set(lower.match(/[a-z0-9]+/gu))
  let score = 0
  for (const term of terms) {
    const matches = /^[a-z0-9]+$/u.test(term)
      ? words.has(term) || words.has(`${term}s`) || words.has(`${term}es`) : lower.includes(term)
    if (matches) score += term.length
  }
  return score
}

/**
 * Rotate through approved questions, dispatching the strongest unread match for each in turn.
 * @param fragments - Complete page windows in source order.
 * @param questions - Approved questions in dispatch priority order.
 * @returns The original windows in dispatch order, with source-order ties and unmatched windows last.
 */
export function rankProductPageFragments(fragments: readonly ProductPageFragment[], questions: readonly string[]):
readonly ProductPageFragment[] {
  if (fragments.length <= 1 || questions.length === 0) return fragments
  const matches = questions.map(productQuestionTerms).filter(terms => terms.size > 0).map(terms => fragments
    .map(fragment => ({ fragment, score: fragmentScore(fragment.text, terms) }))
    .filter(candidate => candidate.score > 0)
    .sort((left, right) => right.score - left.score || left.fragment.start - right.fragment.start))
  const selected = new Set<ProductPageFragment>()
  for (let round = 0; round < fragments.length; round++) {
    const before = selected.size
    for (const candidates of matches) {
      const match = candidates.find(({ fragment }) => !selected.has(fragment))
      if (match !== undefined) selected.add(match.fragment)
    }
    if (selected.size === before || selected.size === fragments.length) break
  }
  return [...selected, ...fragments.filter(fragment => !selected.has(fragment))]
}

/**
 * Rank saved page fragments by distinct approved question terms. Matches only locate text for review.
 * @param text Complete canonical source text.
 * @param question Exact approved question.
 * @returns The strongest matching fragment and its lexical score, or undefined when none matches.
 */
export function selectProductGapFragment(text: string, question: string):
{ readonly fragment: ProductPageFragment; readonly score: number } | undefined {
  const terms = productQuestionTerms(question)
  if (terms.size === 0) return undefined
  let best: { fragment: ProductPageFragment; score: number } | undefined
  for (const fragment of splitText(text, 3_000, PRODUCT_PAGE_FRAGMENT_OVERLAP_CHARACTERS)) {
    const score = fragmentScore(fragment.text, terms)
    if (score > (best?.score ?? 0)) best = { fragment, score }
  }
  return best
}

function splitText(text: string, maximumCharacters: number, overlapCharacters: number): readonly ProductPageFragment[] {
  const fragments: ProductPageFragment[] = []
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + maximumCharacters, text.length)
    const previous = text.charCodeAt(end - 1)
    const next = text.charCodeAt(end)
    if (end < text.length && previous >= 0xd800 && previous <= 0xdbff
      && next >= 0xdc00 && next <= 0xdfff) end -= 1
    fragments.push({ start, end, text: text.slice(start, end) })
    if (end === text.length) break
    start = end - overlapCharacters
    if (start > 0 && text.charCodeAt(start) >= 0xdc00 && text.charCodeAt(start) <= 0xdfff
      && text.charCodeAt(start - 1) >= 0xd800 && text.charCodeAt(start - 1) <= 0xdbff) start -= 1
  }
  return fragments
}

/**
 * Split one failed model window into two smaller windows with enough shared text for a 1,500-unit excerpt.
 * @param fragment - A complete contiguous range in the saved page text.
 * @returns Two bounded child windows, or null when splitting would not reduce a short input.
 */
export function splitFailedProductFragment(fragment: ProductPageFragment):
readonly [ProductPageFragment, ProductPageFragment] | null {
  if (!Number.isSafeInteger(fragment.start) || fragment.start < 0 || !Number.isSafeInteger(fragment.end)
    || fragment.end - fragment.start !== fragment.text.length) {
    throw new RangeError('Failed product fragment has invalid source offsets or size')
  }
  if (fragment.text.length < 3_000) return null
  const text = fragment.text
  let middle = Math.floor(text.length / 2)
  if (text.charCodeAt(middle) >= 0xdc00 && text.charCodeAt(middle) <= 0xdfff) middle -= 1
  let leftEnd = middle + 750
  if (text.charCodeAt(leftEnd) >= 0xdc00 && text.charCodeAt(leftEnd) <= 0xdfff) leftEnd += 1
  let rightStart = middle - 749
  if (text.charCodeAt(rightStart) >= 0xdc00 && text.charCodeAt(rightStart) <= 0xdfff) rightStart -= 1
  return [
    { start: fragment.start, end: fragment.start + leftEnd, text: text.slice(0, leftEnd) },
    { start: fragment.start + rightStart, end: fragment.end, text: text.slice(rightStart) },
  ]
}

/** The canonical text saved by the caller. Offsets in evidence refer to this exact string. */
export interface PreparedProductPage {
  readonly url: string
  readonly text: string
  readonly contentHash: string
  readonly materialLinks: readonly ProductMaterialLink[]
  readonly sourcePublishedAt?: string
  readonly sourceUpdatedAt?: string
  readonly productVersionLabel?: string
  readonly sourceRegionLabel?: string
  readonly declaredPublisher?: string
}

/** A complete page still exceeds the approved text bound after cleanup. */
export class ProductPageTextLimitError extends RangeError {
  constructor() { super('Product page exceeds the approved text limit') }
}

/** A successful HTML response contains no readable text before rendering. */
export class ProductPageEmptyError extends RangeError {
  constructor() { super('Product page has no readable text') }
}

/**
 * Prepare complete HTML or plain text for source evidence.
 * @param fetched - Completed Web response, including body and truncation status.
 * @param maximumCharacters - Approved bound after optional HTML or Markdown cleanup.
 * @param reviewLayout - Keep HTML table rows together, preserve the full programme for agenda pages, or recognize a historical layout.
 * @returns Canonical text, its hash, and available HTML scope declarations.
 * @throws {RangeError} If the response is incomplete, unreadable, or still exceeds the bound after preparation.
 */
export function prepareProductPage(fetched: WebFetchResult, maximumCharacters?: number,
  reviewLayout?: { previousHash?: string; conferenceAgenda?: boolean; conferenceMaterial?: boolean }): PreparedProductPage {
  if (fetched.statusCode < 200 || fetched.statusCode >= 300) {
    throw new RangeError(`Product page fetch returned HTTP ${fetched.statusCode}`)
  }
  if (fetched.truncated) throw new RangeError('Product page fetch was truncated')
  let text: string
  let metadata: PageMetadata = {}
  const links = new MaterialLinkCollector(fetched.url)
  switch (fetched.body.kind) {
    case 'html': {
      metadata = pageMetadata(fetched.body.content)
      const doc = parse(fetched.body.content)
      const agenda = reviewLayout?.conferenceAgenda ? findReadingRoot(doc, true) : undefined
      collectArticleLinks(doc, links, fetched.url, agenda ? [agenda] : articleRoots(doc), Boolean(agenda),
        reviewLayout?.conferenceMaterial)
      if (agenda) {
        text = readableArticleText(agenda, true, true)
        if (reviewLayout?.previousHash && pageTextHash(text) !== reviewLayout.previousHash) {
          const previous = readableArticleText(agenda, true)
          if (pageTextHash(previous) === reviewLayout.previousHash) text = previous
          else {
            const priorArticle = articlePageText(fetched.body.content, doc, maximumCharacters, reviewLayout)
            if (pageTextHash(priorArticle) === reviewLayout.previousHash) text = priorArticle
          }
        }
        break
      }
      text = articlePageText(fetched.body.content, doc, maximumCharacters, reviewLayout)
      break
    }
    case 'text':
      text = fetched.body.content.trim()
      if (text.includes('](') || /^\s{0,3}\[[^\]\n]+\]:/mu.test(text)) {
        text = stripMarkdownDestinations(text, links)
      }
      links.scan(text)
      break
    case 'pdf': throw new RangeError('Product page PDF extraction requires asynchronous preparation')
    default: return assertNever(fetched.body)
  }
  if (text.length === 0) throw new ProductPageEmptyError()
  if (reviewLayout?.conferenceMaterial && links.links.size === 0 && text.length < 1000
    && /(?:登录.{0,20}观看(?:直播|回放)|(?:log in|sign in).{0,40}(?:watch|replay)|直播正在恢复)/iu.test(text)) {
    throw new ProductPageEmptyError()
  }
  if (reviewLayout?.conferenceMaterial && links.links.size === 0 && text.trim().length < 100
    && !/[。！？.!?]|\b\d{1,2}:\d{2}\b/u.test(text)
    && !/\b(?:states?|announces?|reports?|explains?|shows?)\b/iu.test(text)) {
    throw new ProductPageEmptyError()
  }
  if (maximumCharacters !== undefined && text.length > maximumCharacters) {
    throw new ProductPageTextLimitError()
  }
  return { url: fetched.url, text, contentHash: pageTextHash(text), materialLinks: [...links.links.values()], ...metadata }
}

/** Recover ordinary article layouts, including canonical text referenced by older citations. */
function articlePageText(html: string, doc: DefaultTreeAdapterTypes.Document, maximumCharacters?: number,
  reviewLayout?: { previousHash?: string }): string {
  const text = htmlText(html)
  const useArticle = maximumCharacters === Number.MAX_SAFE_INTEGER || maximumCharacters !== undefined && text.length > maximumCharacters
  const root = useArticle ? findReadingRoot(doc) : undefined
  const reading = (root && readableArticleText(root, Boolean(reviewLayout))) || (reviewLayout ? htmlText(html, 'review') : text)
  if (reviewLayout?.previousHash && pageTextHash(reading) !== reviewLayout.previousHash) {
    const previous = root ? readableArticleText(root, false) || text : text
    if (pageTextHash(previous) === reviewLayout.previousHash) return previous
    if (!root) {
      const rows = htmlText(html, 'previousRows')
      if (pageTextHash(rows) === reviewLayout.previousHash) return rows
    }
  }
  return reading
}

function pageTextHash(text: string): string {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`
}

/** Extract complete PDF text with one form feed per physical page, including empty pages. */
export async function prepareProductPdf(fetched: WebFetchResult, maximumCharacters = Number.MAX_SAFE_INTEGER,
  signal?: AbortSignal): Promise<PreparedProductPage> {
  if (fetched.statusCode < 200 || fetched.statusCode >= 300 || fetched.truncated || fetched.body.kind !== 'pdf') {
    throw new RangeError('Product PDF requires a complete successful PDF response')
  }
  const { getDocument, VerbosityLevel } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  signal?.throwIfAborted()
  const loading = getDocument({ data: new Uint8Array(fetched.body.content), stopAtErrors: true, verbosity: VerbosityLevel.ERRORS })
  let closing: Promise<void> | undefined
  const close = () => closing ??= loading.destroy()
  const listener = signal === undefined ? undefined : addAbortListener(signal, () => { void close().catch(() => {}) })
  try {
    const document = await loading.promise
    const pages: string[] = []
    const links = new MaterialLinkCollector(fetched.url)
    let length = 0
    for (let number = 1; number <= document.numPages; number++) {
      signal?.throwIfAborted()
      const page = await document.getPage(number)
      const { items } = await page.getTextContent()
      const runs = items.filter(item => 'str' in item)
      const text = runs.map(run => run.str).join(' ').replace(/\s+/gu, ' ').trim()
      length += text.length + 1
      if (length > maximumCharacters) throw new RangeError('Product page exceeds the approved text limit')
      pages.push(text)
      // Some PDFs print the title only; retain the associated URI from its actual link annotation.
      const annotations: { subtype?: string; url?: string; rect?: number[] }[] =
        await page.getAnnotations({ intent: 'display' }).catch(() => [])
      for (const { subtype, url, rect } of annotations) {
        if (subtype !== 'Link' || !url || rect?.length !== 4) continue
        const [left, bottom, right, top] = rect as [number, number, number, number]
        const label = runs.filter(({ transform, width, height }) => {
          const [x, y] = transform.slice(4) as [number, number]
          return x < right && x + width > left && y <= top && y + Math.abs(height) >= bottom
        }).map(run => run.str).join(' ')
        links.add(url, label, label)
      }
      links.scan(text)
    }
    if (!pages.some(Boolean)) throw new RangeError('Product PDF has no readable text')
    const declarations = await document.getMetadata().catch(() => undefined)
    signal?.throwIfAborted()
    const info: { Custom?: ReadonlyMap<string, unknown> } | undefined = declarations?.info
    const xmp = declarations?.metadata as { get(name: string): unknown } | null | undefined
    const custom = new Map([...(info?.Custom ?? [])].map(([key, value]) => [key.toLowerCase(), value]))
    const values = new Map<string, string>()
    for (const [name, value] of [
      ['publisher', custom.get('publisher') ?? xmp?.get('dc:publisher')],
      ['product:version', custom.get('productversion') ?? xmp?.get('product:version')],
      ['product:region', custom.get('productregion') ?? xmp?.get('product:region')],
      ['datepublished', custom.get('sourcepublishedat') ?? xmp?.get('dcterms:issued')],
      ['datemodified', custom.get('sourceupdatedat') ?? xmp?.get('dcterms:modified')],
    ] as [string, unknown][]) {
      const entry = Array.isArray(value) && value.length === 1 ? value[0] as unknown : value
      if (typeof entry === 'string' && entry.trim() && entry.trim().length <= 200) values.set(name, entry.trim())
    }
    const text = `\f${pages.join('\f')}`
    return { url: fetched.url, text, contentHash: pageTextHash(text),
      materialLinks: [...links.links.values()], ...scopeMetadata(values) }
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof RangeError) throw error
    throw new RangeError('Product PDF could not be parsed', { cause: error })
  } finally {
    listener?.[Symbol.dispose]()
    await close()
  }
}

/**
 * Derive the locator from saved text, including the physical PDF page when present.
 * @param text - Complete canonical source text.
 * @param start - Inclusive UTF-16 offset of the excerpt.
 * @param end - Exclusive UTF-16 offset of the excerpt.
 * @returns The locator, or undefined for an invalid range or a range crossing a PDF page boundary.
 */
export function productTextRange(text: string, start: number, end: number):
Extract<ProductSourceLocator, { kind: 'text_range' }> | undefined {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > text.length) return undefined
  if (!text.startsWith('\f')) return { kind: 'text_range', start, end }
  const boundary = text.indexOf('\f', start)
  if (boundary >= 0 && boundary < end) return undefined
  return { kind: 'text_range', start, end, pdfPage: text.slice(0, start).split('\f').length - 1 }
}

/** Retain only named, bounded HTML declarations; absent or malformed values stay unknown. */
type PageMetadata = Omit<PreparedProductPage, 'url' | 'text' | 'contentHash' | 'materialLinks'>
function pageMetadata(html: string): PageMetadata {
  const values = new Map<string, string>()
  for (const tag of html.matchAll(/<meta\b[^>]*>/giu)) {
    const attributes = new Map([...tag[0].matchAll(/([a-z][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/giu)]
      .map(match => [(match[1] ?? '').toLowerCase(), match[2] ?? match[3] ?? match[4] ?? '']))
    const key = (attributes.get('name') ?? attributes.get('property') ?? '').toLowerCase()
    const content = decodeMetadata(attributes.get('content') ?? '').trim()
    if (key && content && content.length <= 200 && !values.has(key)) values.set(key, content)
  }
  return scopeMetadata(values)
}

function scopeMetadata(values: ReadonlyMap<string, string>): PageMetadata {
  const published = normalizedDate(values.get('article:published_time') ?? values.get('datepublished'))
  const updated = normalizedDate(values.get('article:modified_time') ?? values.get('datemodified'))
  const productVersionLabel = values.get('product:version')
  const sourceRegionLabel = values.get('product:region')
  const declaredPublisher = values.get('publisher') ?? values.get('og:site_name')
  return { ...published === undefined ? {} : { sourcePublishedAt: published },
    ...updated === undefined ? {} : { sourceUpdatedAt: updated },
    ...productVersionLabel === undefined ? {} : { productVersionLabel },
    ...sourceRegionLabel === undefined ? {} : { sourceRegionLabel },
    ...declaredPublisher === undefined ? {} : { declaredPublisher } }
}

function normalizedDate(value: string | undefined): string | undefined {
  if (value === undefined || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/u.test(value)) {
    return undefined
  }
  const date = new Date(value)
  const calendarDate = value.slice(0, 10)
  const calendar = new Date(`${calendarDate}T00:00:00.000Z`)
  const validCalendarDate = Number.isFinite(calendar.valueOf())
    && calendar.toISOString().slice(0, 10) === calendarDate
  return validCalendarDate && Number.isFinite(date.valueOf()) ? date.toISOString() : undefined
}

function decodeMetadata(value: string): string {
  return value.replace(/&(?:amp|lt|gt|quot|#39);/giu, entity => ({
    '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'",
  })[entity.toLowerCase()] ?? entity)
}

function assertNever(value: never): never { throw new TypeError(`Unsupported web body: ${String(value)}`) }

function htmlText(html: string, layout: 'plain' | 'previousRows' | 'review' = 'plain'): string {
  const article = html.match(/<article\b[^>]*>([\s\S]*?)<\/article\s*>/iu)?.[1] ?? html
  let visible = article
    .replace(/<(script|style|noscript|template|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, ' ')
    .replace(/<!--[\s\S]*?-->/gu, ' ')
  // Keep the established fallback's complete reading scope when the page has no article region.
  if (layout !== 'plain') visible = visible.replace(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/giu, (_row, cells: string) =>
    '\n' + cells.replace(/<(?:br|\/p|\/div|\/li)\b[^>]*>/giu, ' ')
      .replace(/<\/t[dh]\s*>\s*(?=<t[dh]\b)/giu, ' | ') + '\n')
  const plain = visible
    .replace(/<(br|\/p|\/div|\/section|\/li|\/h[1-6])\b[^>]*>/giu, '\n')
    .replace(/<[^>]+>/gu, ' ')
  // Decode after removing markup so escaped examples remain literal text.
  const decoded = layout === 'review' ? decodeHTMLStrict(plain) : plain.replace(/&(?:nbsp|amp|lt|gt|quot|#39);/giu, entity => ({
    '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'",
  })[entity.toLowerCase()] ?? entity)
  return decoded.replace(/[^\S\n]+/gu, ' ')
    .replace(/ *\n+ */gu, '\n')
    .trim()
}

const nonReadingTags = new Set([
  'head', 'script', 'style', 'noscript', 'template', 'iframe', 'object', 'embed', 'svg',
  'nav', 'footer', 'button', 'input', 'select', 'textarea', 'dialog', 'audio', 'video',
])
const readingBlockTags = new Set([
  'address', 'article', 'aside', 'blockquote', 'br', 'caption', 'dd', 'details', 'div', 'dt', 'fieldset', 'figcaption', 'figure',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'p', 'pre', 'section', 'summary', 'td', 'th', 'tr',
])

function isNonReadingElement({ tagName, attrs }: DefaultTreeAdapterTypes.Element, agenda = false): boolean {
  // Some organisers publish the track index as a labelled navigation list within the programme.
  const scheduleMenu = agenda && (tagName === 'nav' || attrs.some(a => a.name === 'role' && a.value === 'navigation'))
    && attrs.some(({ name, value }) => ['aria-label', 'id', 'class'].includes(name)
      && /议程|日程|分会场|分论坛|场次|(?:^|[\s_-])(?:agenda|schedule|program(?:me)?|tracks?|sessions?)(?:$|[\s_-])/iu.test(value))
  return nonReadingTags.has(tagName) && !(tagName === 'nav' && scheduleMenu) || attrs.some(({ name, value }) => name === 'hidden'
    || name === 'aria-hidden' && value.toLowerCase() === 'true'
    || name === 'role' && value === 'navigation' && !scheduleMenu
    || name === 'style' && /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse))\s*(?:!important\s*)?(?:;|$)/iu.test(value))
}

function findReadingRoot(document: DefaultTreeAdapterTypes.Document, agenda = false): DefaultTreeAdapterTypes.Element | undefined {
  const pending = document.childNodes.toReversed()
  let main: DefaultTreeAdapterTypes.Element | undefined
  let body: DefaultTreeAdapterTypes.Element | undefined
  while (pending.length > 0) {
    const node = pending.pop()
    if (node === undefined) break
    if (!defaultTreeAdapter.isElementNode(node) || isNonReadingElement(node)) continue
    if (agenda) {
      if (node.tagName === 'main' || node.attrs.some(a => a.name === 'role' && a.value === 'main')) return node
      if (node.tagName === 'body') body = node
    } else if (node.tagName === 'article') return node
    if (node.tagName === 'main') main ??= node
    for (const child of node.childNodes.toReversed()) pending.push(child)
  }
  return main ?? body
}

/** Article image plus adjacent author-supplied context. */
export interface ProductPageImage {
  /** Capture owner, also retained when a discovery URL redirects to the article. */
  candidatePageId?: CandidatePage['candidatePageId']
  pageUrl: string
  imageUrl: string
  caption: string
  context: string
}

const nonArticleLabels = [
  'recommend(?:s|ed|ations?)?', 'related[-_ ](?:articles|posts|stories|content)', 'sidebar', 'post[-_]side',
  'app[-_ ](?:download|promo)', 'download[-_ ]app', 'social[-_ ]share', 'advert(?:ising|isement)?', 'complementary',
].join('|')
const nonArticleRegion = new RegExp(String.raw`(?:^|[\s_-])(?:${nonArticleLabels})(?:$|[\s_-])|相关推荐|热门推荐|客户端下载`, 'iu')

// Publishers often put article text in a named div and recommendations alongside it.
function articleChrome(node: DefaultTreeAdapterTypes.Element, agenda = false): boolean {
  if (isNonReadingElement(node, agenda) || node.tagName === 'aside') return true
  if (node.tagName === 'header' && !agenda) {
    let parent = node.parentNode
    while (parent && 'tagName' in parent && parent.tagName !== 'article') parent = parent.parentNode
    if (!parent || !('tagName' in parent)) return true
  }
  return node.attrs.some(({ name, value }) =>
    ['id', 'class', 'role', 'aria-label'].includes(name)
    && nonArticleRegion.test(value))
}

function articleRoots(doc: DefaultTreeAdapterTypes.Document): DefaultTreeAdapterTypes.ChildNode[] {
  const semantic = findReadingRoot(doc)
  const bodies: DefaultTreeAdapterTypes.Element[] = []
  function collect(node: DefaultTreeAdapterTypes.ChildNode): void {
    if (!defaultTreeAdapter.isElementNode(node) || articleChrome(node)) return
    if (node.attrs.some(({ name, value }) => name === 'itemprop' && value.split(/\s+/u).includes('articleBody')
      || ['id', 'class'].includes(name) && /(?:^|\s)(?:(?:post|article|entry)[_-](?:body|content)|rich_media_content|markdown-body)(?:$|\s)/iu.test(value))) {
      bodies.push(node)
      return
    }
    node.childNodes.forEach(collect)
  }
  const roots = semantic ? [semantic] : doc.childNodes
  roots.forEach(collect)
  return bodies.length ? bodies : roots
}

/** Retain visible named resources before stripping anchor destinations from the canonical text. */
function collectArticleLinks(doc: DefaultTreeAdapterTypes.Document, links: MaterialLinkCollector, pageUrl: string,
  roots: readonly DefaultTreeAdapterTypes.ChildNode[], agenda: boolean, conference = false): void {
  const html = doc.childNodes.find(node => defaultTreeAdapter.isElementNode(node) && node.tagName === 'html')
  const head = html && defaultTreeAdapter.isElementNode(html)
    && html.childNodes.find(node => defaultTreeAdapter.isElementNode(node) && node.tagName === 'head')
  const base = head && defaultTreeAdapter.isElementNode(head)
    && head.childNodes.find(node => defaultTreeAdapter.isElementNode(node) && node.tagName === 'base'
      && node.attrs.some(attr => attr.name === 'href'))
  const href = base && defaultTreeAdapter.isElementNode(base) && base.attrs.find(attr => attr.name === 'href')?.value
  const baseUrl = href && URL.canParse(href, pageUrl) ? new URL(href, pageUrl).href : pageUrl
  const pieces: string[] = []
  const anchors: { href: string; start: number; end: number; heading?: string; node: DefaultTreeAdapterTypes.Element }[] = []
  let headings: string[] = []
  let offset = 0
  function append(value: string): void { pieces.push(value); offset += value.length }
  function visit(node: DefaultTreeAdapterTypes.ChildNode): void {
    if (defaultTreeAdapter.isTextNode(node)) { append(node.value.replace(/\s+/gu, ' ')); return }
    if (!defaultTreeAdapter.isElementNode(node) || articleChrome(node, agenda)) return
    const block = readingBlockTags.has(node.tagName)
    if (block) append('\n')
    const start = offset
    const inherited = headings
    for (const child of node.childNodes) visit(child)
    const href = node.tagName === 'a' && node.attrs.find(a => a.name === 'href')?.value
    if (href) anchors.push({ href, node, start, end: offset, ...(headings.length && { heading: headings.filter(Boolean).join(' / ') }) })
    if (agenda && /^h[1-6]$/u.test(node.tagName)) {
      const level = Number(node.tagName.slice(1))
      headings = headings.slice(0, level - 1)
      headings[level - 1] = readableArticleText(node, false)
    }
    if (agenda && ['article', 'section', 'nav'].includes(node.tagName)) headings = inherited
    if (block) append('\n')
  }
  roots.forEach(visit)
  const visible = pieces.join('')
  let previewBudget = 64_000
  for (const { href, start, end, heading, node } of anchors) {
    const before = visible.slice(Math.max(0, start - 100), start).split('\n').at(-1) ?? ''
    const after = visible.slice(end, end + 100).split('\n')[0] ?? ''
    const label = visible.slice(start, end).trim()
    const context = before + label + after
    links.add(href, label, heading && !context.includes(heading) ? heading + ' — ' + context : context, baseUrl)
    if (conference && previewBudget > 0 && URL.canParse(href, baseUrl)) {
      const link = links.links.get(new URL(href, baseUrl).href)
      if (!link || link.conferencePreview) continue
      const preview = conferencePreview(node)
      if (!preview) continue
      const size = JSON.stringify(preview).length
      if (size > previewBudget) continue
      previewBudget -= size
      links.links.set(link.url, { ...link, conferencePreview: preview })
    }
  }
  links.scan(visible)
}

/**
 * Read figures in document order, resolving public addresses against the fetched page.
 * @param html - Captured HTML.
 * @param pageUrl - Final URL used for relative links.
 * @param conferenceAgenda - Include the sessions across the entire agenda.
 * @returns Figures within the reading region.
 */
export function productPageImages(html: string, pageUrl: string, conferenceAgenda = false): ProductPageImage[] {
  const doc = parse(html)
  const agenda = conferenceAgenda ? findReadingRoot(doc, true) : undefined
  const roots = agenda ? [agenda] : articleRoots(doc)
  const items: ProductPageImage[] = []
  const seen = new Set<string>()
  let heading = '', previous = ''
  type Node = DefaultTreeAdapterTypes.ChildNode
  function visible(node: Node): string {
    if (defaultTreeAdapter.isTextNode(node)) return node.value
    if (!defaultTreeAdapter.isElementNode(node) || isNonReadingElement(node)) return ''
    return node.childNodes.map(visible).join(' ').replace(/\s+/gu, ' ').trim()
  }
  function visit(node: Node, caption = ''): void {
    if (!defaultTreeAdapter.isElementNode(node) || articleChrome(node)) return
    if (/^h[1-6]$/u.test(node.tagName)) { heading = visible(node); previous = '' }
    if (node.tagName === 'figure') {
      const label = node.childNodes.find(n => defaultTreeAdapter.isElementNode(n) && n.tagName === 'figcaption')
      caption = label ? visible(label) : ''
    }
    if (node.tagName === 'img') {
      const attrs = Object.fromEntries(node.attrs.map(a => [a.name, a.value]))
      const raw = attrs['data-src'] || attrs['data-original'] || attrs.src || attrs.srcset?.split(',')[0]?.trim().split(/\s+/u)[0]
      if (!raw || /(?:^|[\s/_.-])(logo|avatar|icon|pixel|tracking|advertisement)(?:$|[\s/_.-])/iu.test(raw + ' ' + (attrs.alt ?? ''))
        || attrs.role === 'presentation' || Number(attrs.width ?? 100) <= 2 || Number(attrs.height ?? 100) <= 2) return
      if (!URL.canParse(raw, pageUrl)) return
      const url = new URL(raw, pageUrl)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || seen.has(url.href)) return
      const canonical = attrs['data-canonical-src']
      if (url.hostname === 'camo.githubusercontent.com' && canonical && URL.canParse(canonical)
        && new URL(canonical).hostname === 'img.shields.io') return
      if (url.hostname === 'img.shields.io' || url.hostname === 'github.com' && /\/actions\/workflows\/[^/]+\/badge\.svg$/iu.test(url.pathname)) return
      seen.add(url.href)
      items.push({ pageUrl, imageUrl: url.href, caption: caption || attrs.alt || '',
        context: [heading, previous.slice(-800), attrs.alt].filter(Boolean).join('\n') })
    }
    for (const child of node.childNodes) visit(child, caption)
    if (node.tagName === 'p') previous = visible(node)
  }
  for (const node of roots) visit(node)
  return items
}

/** Keep the full reading region in document order, including lists, tables and captions. */
function readableArticleText(root: DefaultTreeAdapterTypes.Element, tableRows: boolean, agenda = false): string {
  const pending: (DefaultTreeAdapterTypes.ChildNode | '\n')[] = [root]
  const text: string[] = []
  while (pending.length > 0) {
    const node = pending.pop()
    if (node === undefined) break
    if (node === '\n') text.push(node)
    else if (defaultTreeAdapter.isTextNode(node)) text.push(node.value.replace(/\s+/gu, ' '))
    else if (defaultTreeAdapter.isElementNode(node)) {
      if (isNonReadingElement(node, agenda)) {
        text.push('\n')
        continue
      }
      if (tableRows && node.tagName === 'tr') {
        const cells = node.childNodes.filter(child => defaultTreeAdapter.isElementNode(child))
          .filter(child => (child.tagName === 'td' || child.tagName === 'th') && !isNonReadingElement(child))
        if (cells.length) {
          text.push('\n', cells.map(cell => readableArticleText(cell, false, agenda).replace(/\s+/gu, ' ')).join('\t'), '\n')
          continue
        }
      }
      if (readingBlockTags.has(node.tagName)) {
        text.push('\n')
        pending.push('\n')
      }
      for (const child of node.childNodes.toReversed()) pending.push(child)
    }
  }
  return text.join('').replace(/ +/gu, ' ').replace(/ *\n[\n ]*/gu, '\n').trim()
}

/** Drop inline link and image destinations while retaining visible text and document order. */
function stripMarkdownDestinations(text: string, links: MaterialLinkCollector): string {
  const edits: { start: number; end: number; replacement: string }[] = []
  const nodes = fromMarkdown(text).children
  const definitions = new Map(nodes.flatMap(node => node.type === 'definition' ? [[node.identifier, node.url] as const] : []))
  const pending = [...nodes]
  while (pending.length > 0) {
    const node = pending.pop()
    if (node === undefined) break
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if ('children' in node) for (const child of node.children) pending.push(child)
    if (start === undefined || end === undefined) continue
    if (node.type === 'image') edits.push({ start, end, replacement: node.alt ?? '' })
    if (node.type !== 'linkReference' && node.type !== 'link' || text[start] !== '[') continue
    const labelStart = node.children[0]?.position?.start.offset
    const labelEnd = node.children.at(-1)?.position?.end.offset
    const destination = node.type === 'linkReference' ? definitions.get(node.identifier) : node.url
    if (destination && labelStart !== undefined && labelEnd !== undefined) {
      links.add(destination, text.slice(labelStart, labelEnd), text.slice(Math.max(text.lastIndexOf('\n', start) + 1, start - 80),
        Math.min(text.indexOf('\n', end) < 0 ? text.length : text.indexOf('\n', end), end + 80)))
    }
    if (node.type === 'linkReference') continue
    if (labelStart === undefined || labelEnd === undefined) {
      edits.push({ start, end, replacement: '' })
    } else {
      edits.push({ start, end: labelStart, replacement: '' }, { start: labelEnd, end, replacement: '' })
    }
  }
  const pieces: string[] = []
  let cursor = 0
  for (const edit of edits.sort((left, right) => left.start - right.start)) {
    pieces.push(text.slice(cursor, edit.start), edit.replacement)
    cursor = edit.end
  }
  pieces.push(text.slice(cursor))
  return pieces.join('').trim()
}

/** A proposed excerpt from a model or human reviewer; never treated as evidence until verified. */
export interface ProductEvidenceDraft {
  readonly readingContext?: ProductEvidence['readingContext']
  readonly verbatimExcerpt: string
  readonly sourcedStatement: string
  readonly questionIds: readonly ProductQuestionId[]
  readonly startHint?: number
  readonly qualityNotes?: readonly string[]
}

/** One proposed excerpt rejected without discarding valid siblings. */
export interface RejectedProductEvidenceDraft {
  readonly draftIndex: number
  readonly reason: 'empty_excerpt' | 'missing_question' | 'unknown_question' | 'empty_statement'
    | 'excerpt_not_found' | 'ambiguous_excerpt' | 'invalid_start_hint' | 'crosses_pdf_page'
}

/** Verified excerpts and individually rejected proposals from one page. */
export interface ProductEvidenceExtractionResult {
  readonly evidence: readonly ProductEvidence[]
  readonly rejected: readonly RejectedProductEvidenceDraft[]
}

/**
 * Verify exact excerpts against the saved canonical text, following the academic
 * extractor's per-draft rejection behavior. Repeated text requires an exact start hint.
 * @param candidate - Approved page identity and linked questions.
 * @param snapshot - Available snapshot of that same page.
 * @param text - Complete canonical text saved under the snapshot hash.
 * @param drafts - Untrusted proposed excerpts and statements.
 * @param extractionMethod - Identity recorded on every accepted evidence item.
 * @returns Source-bound evidence and reasons for rejected drafts.
 */
export function extractProductPageEvidence(candidate: CandidatePage, snapshot: AvailableSourceSnapshot,
  text: string, drafts: readonly ProductEvidenceDraft[], extractionMethod: ProductEvidence['extractionMethod']):
ProductEvidenceExtractionResult {
  if (snapshot.candidatePageId !== candidate.candidatePageId) throw new RangeError('Snapshot belongs to another page')
  const hash = pageTextHash(text)
  if (hash !== snapshot.contentHash) throw new RangeError('Page content does not match the saved snapshot')
  const allowedQuestions = new Set(candidate.questionIds)
  const evidence: ProductEvidence[] = []
  const rejected: RejectedProductEvidenceDraft[] = []
  for (const [draftIndex, draft] of drafts.entries()) {
    const excerpt = draft.verbatimExcerpt
    let reason: RejectedProductEvidenceDraft['reason'] | undefined
    if (excerpt.trim().length === 0) reason = 'empty_excerpt'
    else if (draft.questionIds.length === 0) reason = 'missing_question'
    else if (draft.questionIds.some(id => !allowedQuestions.has(id))) reason = 'unknown_question'
    else if (draft.sourcedStatement.trim().length === 0) reason = 'empty_statement'
    let start = -1
    if (reason === undefined) {
      if (draft.startHint !== undefined) {
        if (!Number.isSafeInteger(draft.startHint) || draft.startHint < 0
          || text.slice(draft.startHint, draft.startHint + excerpt.length) !== excerpt) reason = 'invalid_start_hint'
        else start = draft.startHint
      } else {
        start = text.indexOf(excerpt)
        if (start < 0) reason = 'excerpt_not_found'
        else if (text.indexOf(excerpt, start + 1) >= 0) reason = 'ambiguous_excerpt'
      }
    }
    if (reason !== undefined) { rejected.push({ draftIndex, reason }); continue }
    const locator = productTextRange(text, start, start + excerpt.length)
    if (locator === undefined) { rejected.push({ draftIndex, reason: 'crosses_pdf_page' }); continue }
    evidence.push({ schemaVersion: 1, evidenceId: createProductEvidenceId(),
      candidatePageId: candidate.candidatePageId, sourceSnapshotId: snapshot.sourceSnapshotId,
      contentHash: snapshot.contentHash, questionIds: [...new Set(draft.questionIds)],
      verbatimExcerpt: excerpt, sourcedStatement: draft.sourcedStatement.trim(),
      locator, ...draft.readingContext === undefined ? {} : { readingContext: draft.readingContext },
      extractionMethod, ...(draft.qualityNotes === undefined ? {} : { qualityNotes: draft.qualityNotes }) })
  }
  return { evidence, rejected }
}
