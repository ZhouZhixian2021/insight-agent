/** Official site feeds and sitemaps, read without a third-party search engine. */
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { Product } from '@deepseek-ai/dsh-product-insight-model'
import type { WebFetchResult } from '@deepseek-ai/dsh-web'
import { conferenceProgrammePriority } from './conference-sources.ts'
import { matchOfficialSite, specificationTitle, type OfficialSite } from './official-catalog.ts'
import { namesDistinctProductTerm, productModelMatcher } from './relevance.ts'

type Node = DefaultTreeAdapterTypes.Node

/** One link published by the product's own site, before any relevance decision. */
export interface OfficialLink {
  /** Absolute HTTP(S) URL taken from the feed, sitemap, or page link element. */
  readonly url: string
  /** Item title when the source provides one. */
  readonly title?: string
  /** Visible excerpt for discovery only. Evidence still requires reading the selected original. */
  readonly snippet?: string
  /** Source publication timestamp in its original textual form. */
  readonly publishedAt?: string
  /** Confirmed entry page that linked this conference material, when known. */
  readonly sourceUrl?: string
}

/** Bounded inputs the caller supplies so discovery cannot run unbounded. */
export interface OfficialFeedOptions {
  /** Performs one bounded public HTTP request, matching the discovery transport. */
  readonly fetch: (url: string, signal?: AbortSignal) => Promise<WebFetchResult>
  /** Maximum links returned, applied after deduplication and sorting. */
  readonly maximumLinks: number
  /** Maximum requests spent on the official site, counting the page and sitemap probes. */
  readonly maximumProbes: number
  /**
   * Keeps only links about the product. A source whose entries all fail this test falls
   * through to the next one, so a current-news feed cannot hide an older product post that
   * only the sitemap still lists.
   */
  readonly accept?: (link: OfficialLink) => boolean
  /** Conference-only entry parser; unlike product child pages, sessions may live in a sibling URL branch. */
  readonly entryLinks?: (content: string, sourceUrl: string) => OfficialLink[]
  /** Conference-only navigation leads selected from the entry page, in priority order. */
  readonly entryWaypoints?: (links: readonly OfficialLink[], sourceUrl: string) => readonly OfficialLink[]
  /** Cancels remaining probes once the caller no longer needs the result. */
  readonly signal?: AbortSignal
}

/** Discovered links plus per-source diagnostics, so an empty result stays explainable. */
export interface OfficialFeedResult {
  readonly links: readonly OfficialLink[]
  readonly notes: readonly string[]
  /** Individual HTTP probes, including sources that yielded no usable product links. */
  readonly probes?: readonly OfficialFeedProbe[]
}

/** Outcome of reading a single feed or sitemap URL, with item counts when available. */
export interface OfficialFeedProbe {
  readonly url: string
  readonly status: 'success' | 'failed'
  readonly returnedCount?: number
  readonly acceptedCount?: number
  readonly reason?: string
}

/** Feed locations products commonly publish; probing stops at the first source with items. */
export const OFFICIAL_FEED_PATHS = ['/newsroom/rss-feed.rss', '/feed', '/rss.xml', '/blog/feed'] as const

const attr = (node: Node, name: string): string => 'attrs' in node ? node.attrs.find(item => item.name === name)?.value ?? '' : ''
const children = (node: Node): Node[] => 'childNodes' in node ? node.childNodes : []
const all = (node: Node): Node[] => [node, ...children(node).flatMap(all)]
const tag = (node: Node, name: string): boolean => 'tagName' in node && node.tagName === name
const text = (node: Node): string => ('value' in node ? node.value : children(node).map(text).join(' ')).replace(/\s+/gu, ' ').trim()
const find = (node: Node, name: string): Node | undefined => all(node).find(child => tag(child, name))

function escapeXml(value: string): string {
  return value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
}

/**
 * Normalize XML-specific syntax into content the HTML parser reads correctly.
 *
 * HTML parsing differs from XML in two ways that silently drop feed data. `<link>` is a
 * void element, so RSS item URLs written as element text are discarded and those elements
 * are renamed for parsing. Self-closing unknown elements (for example Atom `<category/>`)
 * do not close under HTML rules and swallow every following sibling, so they are written
 * with explicit end tags. CDATA sections become parser comments, so their payload is
 * unescaped into text first.
 *
 * @param content - Raw feed bytes decoded as text, possibly carrying a XML declaration or CDATA sections.
 * @returns Markup whose link text, sibling structure, and CDATA payloads survive HTML parsing.
 */
function readableXml(content: string): string {
  return content
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gu, (_match, inner: string) => escapeXml(inner))
    .replace(/<([a-z][\w:.-]*)((?:\s[^<>]*?)?)\/>/giu, '<$1$2></$1>')
    .replace(/<link>([^<]*)<\/link>/giu, '<rsslink>$1</rsslink>')
}

/**
 * Read one bounded response body as text regardless of whether the server labelled it HTML.
 * @param fetched - Response returned by the discovery transport.
 * @returns Decoded content, or `undefined` when the body is not textual or was truncated.
 */
function bodyText(fetched: WebFetchResult): string | undefined {
  if (fetched.truncated) return undefined
  return fetched.body.kind === 'pdf' ? undefined : fetched.body.content
}

/**
 * Resolve one link reference against its source and reject values that cannot be fetched as public pages.
 * @param href - Raw attribute or text value from the feed or sitemap.
 * @param base - URL used to resolve relative references.
 * @returns Absolute HTTP(S) URL without fragments or credentials, or `undefined`.
 */
function publicLink(href: string, base: string): string | undefined {
  if (!href) return undefined
  let url: URL
  try { url = new URL(href, base) } catch { return undefined }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return undefined
  url.hash = ''
  return url.href
}

/**
 * Read `<item>` entries from RSS or `<entry>` entries from Atom.
 * @param content - Decoded feed body.
 * @param base - Feed URL used to resolve relative links.
 * @returns Item links in document order.
 */
export function parseFeedItems(content: string, base: string): OfficialLink[] {
  const nodes = all(parse(readableXml(content)))
  const items: OfficialLink[] = []
  for (const node of nodes) {
    if (!tag(node, 'item') && !tag(node, 'entry')) continue
    const anchor = children(node).find(child => tag(child, 'link') && attr(child, 'href') !== ''
      && !/^(?:self|enclosure)$/u.test(attr(child, 'rel')))
    const linkText = find(node, 'rsslink')
    const guid = find(node, 'guid')
    const href = anchor ? attr(anchor, 'href') : linkText ? text(linkText) : guid ? text(guid) : ''
    const url = publicLink(href, base)
    if (!url) continue
    const title = find(node, 'title')
    const published = ['pubdate', 'published', 'updated', 'dc:date']
      .map(name => find(node, name)).find(entry => entry !== undefined)
    items.push({ url,
      ...(title ? { title: text(title) } : {}),
      ...(published ? { publishedAt: text(published) } : {}) })
  }
  return items
}

/**
 * Read `<loc>` entries from a sitemap or sitemap index.
 * @param content - Decoded sitemap body.
 * @param base - Sitemap URL used to resolve relative entries.
 * @returns Location links in document order, including child sitemap URLs.
 */
export function parseSitemapLocations(content: string, base: string): string[] {
  const nodes = all(parse(readableXml(content)))
  const links: string[] = []
  for (const node of nodes) {
    if (!tag(node, 'loc')) continue
    const url = publicLink(text(node), base)
    if (url) links.push(url)
  }
  return links
}

/**
 * Collect feed URLs advertised by the page's `<link rel="alternate">` elements.
 * @param content - Decoded HTML document.
 * @param base - Page URL used to resolve relative references.
 * @returns Ordered, deduplicated candidate feed URLs.
 */
export function parseAdvertisedFeeds(content: string, base: string): string[] {
  const feeds: string[] = []
  for (const node of all(parse(readableXml(content)))) {
    if (!tag(node, 'link')) continue
    if (!/(^|\s)alternate(\s|$)/u.test(attr(node, 'rel'))) continue
    if (!/rss|atom/iu.test(attr(node, 'type'))) continue
    const url = publicLink(attr(node, 'href'), base)
    if (url && !feeds.includes(url)) feeds.push(url)
  }
  return feeds
}

/**
 * Find same-site child pages linked by a confirmed product page, merging locale-only URL variants.
 * @param content - Decoded product page HTML.
 * @param base - Confirmed official product page URL.
 * @returns Distinct child page links under the product path.
 */
export function parseOfficialProductLinks(content: string, base: string): OfficialLink[] {
  const site = new URL(base)
  const prefix = site.pathname.endsWith('/') ? site.pathname : `${site.pathname}/`
  const links: OfficialLink[] = []
  for (const node of all(parse(content))) {
    if (!tag(node, 'a')) continue
    const href = publicLink(attr(node, 'href'), base)
    if (!href) continue
    const url = new URL(href)
    if (url.origin !== site.origin || !url.pathname.startsWith(prefix) || url.pathname === site.pathname) continue
    const title = text(node) || attr(node, 'aria-label')
    if (!title) continue
    if (url.searchParams.has('locale') && [...url.searchParams.keys()].every(key => key === 'locale')) url.search = ''
    links.push({ url: url.href, title })
  }
  return settle(links, Number.MAX_SAFE_INTEGER)
}

/** Read same-host conference navigation even when a page has little extractable article text. */
export function parseConferenceNavigationLinks(content: string, base: string): OfficialLink[] {
  const site = new URL(base)
  const links: OfficialLink[] = []
  for (const node of all(parse(content))) {
    if (!tag(node, 'a')) continue
    const href = publicLink(attr(node, 'href'), base)
    if (!href) continue
    const url = new URL(href)
    if (url.origin !== site.origin || url.href === site.href) continue
    const title = text(node) || attr(node, 'aria-label') || attr(node, 'title')
    if (title) links.push({ url: url.href, title })
  }
  return settle(links, Number.MAX_SAFE_INTEGER)
}

/** Cross-site anchors from a confirmed conference entry; admission still checks conference identity. */
export function parseConferenceRelatedLinks(content: string, base: string): OfficialLink[] {
  const site = new URL(base)
  const links: OfficialLink[] = []
  for (const node of all(parse(content))) {
    if (!tag(node, 'a')) continue
    const href = publicLink(attr(node, 'href'), base)
    if (!href) continue
    const url = new URL(href)
    if (url.origin === site.origin) continue
    const title = text(node) || attr(node, 'aria-label') || attr(node, 'title')
    if (title) links.push({ url: url.href, title, sourceUrl: base })
  }
  return settle(links, Number.MAX_SAFE_INTEGER)
}

/** Sort by publication time when known, deduplicate, and cap discovered links. */
function settle(links: OfficialLink[], maximum: number): OfficialLink[] {
  const unique = new Map<string, OfficialLink>()
  for (const link of links) if (!unique.has(link.url)) unique.set(link.url, link)
  const stamp = (link: OfficialLink): number => {
    const parsed = Date.parse(link.publishedAt ?? '')
    return Number.isNaN(parsed) ? 0 : parsed
  }
  return [...unique.values()].sort((left, right) => stamp(right) - stamp(left)).slice(0, maximum)
}

/** Share the result window so dated posts cannot displace every undated product page. */
function withProductLinks(newest: OfficialLink[], children: OfficialLink[], maximum: number): OfficialLink[] {
  if (!children.length) return newest
  const selected = new Map<string, OfficialLink>()
  for (let i = 0; selected.size < maximum && (i < newest.length || i < children.length); i++) {
    for (const link of [newest[i], children[i]]) {
      if (link && selected.size < maximum && !selected.has(link.url)) selected.set(link.url, link)
    }
  }
  return settle([...selected.values()], maximum)
}

interface EntryOptions {
  product: Product
  sites: readonly OfficialSite[]
  fetch: (url: string) => Promise<WebFetchResult>
  accept: (link: OfficialLink) => boolean
  maximumLinks: number
  visited: Set<string>
  shouldStop: () => boolean
}

function visibleText(node: Node): string {
  if ('value' in node) return node.value
  if ('tagName' in node && /^(?:script|style|noscript|template|nav|footer|aside|a|head)$/u.test(node.tagName)) return ''
  if (attr(node, 'aria-hidden') === 'true' || attr(node, 'role') === 'navigation'
    || 'attrs' in node && node.attrs.some(item => item.name === 'hidden')) return ''
  return children(node).map(visibleText).join(' ')
}

/** Inspect body text when only the product family is named in the heading. */
function modelExcerpt(root: Node, product: Product): string | undefined {
  const matcher = productModelMatcher(product)
  if (!matcher) return undefined
  const body = visibleText(find(root, 'main') ?? find(root, 'article') ?? root).replace(/\s+/gu, ' ').trim()
  const generation = matcher({ url: '', snippet: body })
  if (generation === 'unspecified') return undefined
  for (let start = 0; start < body.length; start += 320) {
    const snippet = body.slice(start, start + 480)
    if (matcher({ url: '', snippet }) === generation) return snippet
  }
  return undefined
}

function entryPage(fetched: WebFetchResult, options: EntryOptions) {
  const content = bodyText(fetched)
  const base = new URL(fetched.url)
  const site = matchOfficialSite(base, options.sites)
  if (fetched.statusCode < 200 || fetched.statusCode >= 300 || !content || !site) {
    throw new RangeError(`Manufacturer entry returned no usable page in a verified section (HTTP ${fetched.statusCode})`)
  }
  const root = parse(content)
  const heading = find(root, 'title') ?? find(root, 'h1')
  const title = heading && text(heading)
  const snippet = site.type === 'specs' && !site.directory ? modelExcerpt(root, options.product) : undefined
  const self: OfficialLink = { url: fetched.url, ...(title && { title }), ...(snippet && { snippet }) }
  const anchors: OfficialLink[] = []
  for (const node of all(root)) {
    if (!tag(node, 'a')) continue
    const url = publicLink(attr(node, 'href'), fetched.url)
    if (!url || url === fetched.url || !matchOfficialSite(new URL(url), options.sites)) continue
    const label = text(node) || attr(node, 'aria-label')
    anchors.push({ url, ...(label && { title: label }) })
  }
  return { site, base, self, anchors }
}

function modelCards(base: URL, anchors: OfficialLink[], options: EntryOptions): OfficialLink[] {
  const prefix = base.pathname.replace(/\/+$/u, '') + '/'
  const matcher = productModelMatcher(options.product)
  const models = anchors.filter((anchor) => {
    const child = new URL(anchor.url)
    if (!anchor.title || child.origin !== base.origin || !child.pathname.startsWith(prefix)
      || !/^[\w.-]+\/?$/u.test(child.pathname.slice(prefix.length)) || child.search) return false
    const metadata = { title: anchor.title, url: '' }
    return matcher ? matcher(metadata) === 'requested' : namesDistinctProductTerm(metadata, options.product)
  })
  // If a device is also named, use its cards in preference to other devices carrying the same chip.
  const specific = models.filter(model => namesDistinctProductTerm(model, options.product))
  return settle(specific.length ? specific : models, options.maximumLinks)
}

/**
 * Inspect a verified entry and, for a model directory, follow matching model cards once.
 * The caller records an entry failure. A failed card leaves other cards usable and is recorded separately.
 * @param url - URL selected from the manufacturer's catalog.
 * @param options - Approved identity, bounded transport, shared visit set and cancellation check.
 * @returns Candidate documents, excluding navigation pages, and diagnostics for individual requests.
 */
export async function discoverOfficialEntry(url: string, options: EntryOptions): Promise<OfficialFeedResult> {
  if (options.visited.has(url) || options.shouldStop()) return { links: [], notes: [], probes: [] }
  options.visited.add(url)
  const page = entryPage(await options.fetch(url), options)
  options.visited.add(page.base.href)
  const { site, base, self, anchors } = page
  const candidates = [...(!site.directory && (self.title || self.snippet) ? [self] : []), ...anchors]
  const links = candidates.filter(link => !matchOfficialSite(new URL(link.url), options.sites)?.directory && options.accept(link))
  const notes: string[] = []
  const probes: OfficialFeedProbe[] = [{ url: base.href, status: 'success',
    returnedCount: candidates.length, acceptedCount: settle(links, options.maximumLinks).length }]
  if (site.directory && site.keywords?.length) {
    const matcher = productModelMatcher(options.product)
    for (const model of modelCards(base, anchors, options)) {
      if (options.shouldStop()) break
      if (!model.title || options.visited.has(model.url)) continue
      options.visited.add(model.url)
      try {
        const detail = entryPage(await options.fetch(model.url), options)
        if (detail.base.href !== model.url || detail.site !== site || matcher?.(detail.self) === 'other') {
          throw new RangeError('The returned page does not match the selected model card')
        }
        const documents: OfficialLink[] = []
        for (const link of detail.anchors) {
          if (!link.title || !specificationTitle(link.title) || matcher?.(link) === 'other') continue
          const target = new URL(link.url)
          const section = matchOfficialSite(target, options.sites)
          if (target.origin !== base.origin || !section || section.directory || section.type === 'community') continue
          const document = { url: link.url, title: model.title + ' · ' + link.title }
          if (options.accept(document)) documents.push(document)
        }
        links.push(...documents)
        probes.push({ url: model.url, status: 'success', returnedCount: detail.anchors.length,
          acceptedCount: settle(documents, options.maximumLinks).length })
      } catch (error: unknown) {
        const reason = error instanceof Error ? error.message.slice(0, 120) : '请求失败'
        notes.push(`机型资料 ${model.url}：${reason}`)
        probes.push({ url: model.url, status: 'failed', reason })
      }
    }
  }
  return { links: settle(links, options.maximumLinks), notes, probes }
}

/**
 * Discover links an official product site publishes, preferring its feeds over its sitemap.
 *
 * The page and every probe share one request budget, so a site without feeds cannot
 * convert this step into unbounded crawling. Failures stay in `notes`; they never throw,
 * because discovery continues with the other sources.
 *
 * @param officialUrl - Product site URL, normally the plan's official product page.
 * @param options - Transport, per-site request budget, and result cap.
 * @returns Discovered links in publication order plus per-source diagnostics.
 */
export async function discoverOfficialLinks(officialUrl: string, options: OfficialFeedOptions): Promise<OfficialFeedResult> {
  const notes: string[] = []
  const probes: OfficialFeedProbe[] = []
  let site: URL
  try { site = new URL(officialUrl) } catch { return { links: [], notes: ['官方站点地址无效'] } }
  if (!['http:', 'https:'].includes(site.protocol)) return { links: [], notes: ['官方站点地址必须是 HTTP(S)'] }
  let budget = options.maximumProbes
  const read = async (url: string): Promise<string | undefined> => {
    if (budget <= 0) return undefined
    budget -= 1
    try {
      const fetched = await options.fetch(url, options.signal)
      if (fetched.statusCode < 200 || fetched.statusCode >= 300) {
        notes.push(`${url}：HTTP ${fetched.statusCode}`)
        probes.push({ url, status: 'failed', reason: `HTTP ${fetched.statusCode}` })
        return undefined
      }
      const content = bodyText(fetched)
      probes.push(content === undefined ? { url, status: 'failed', reason: 'No complete text body' }
        : { url, status: 'success' })
      return content
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message.slice(0, 120) : '请求失败'
      notes.push(`${url}：${reason}`)
      probes.push({ url, status: 'failed', reason })
      return undefined
    }
  }

  const page = await read(site.href)
  const advertised = page ? parseAdvertisedFeeds(page, site.href) : []
  const pageLinks = page ? options.entryLinks?.(page, site.href) ?? parseOfficialProductLinks(page, site.href) : []
  const acceptedPageLinks = pageLinks.filter(link => options.accept?.(link) ?? true)
  // A matching press release or individual talk must not stop the search for the programme.
  const conferenceNavigation = !!options.entryLinks && !!options.entryWaypoints
  const hasDirectory = (links: OfficialLink[]) => links.some(link => conferenceProgrammePriority(link) === 3)
  const settleConference = (links: OfficialLink[]) => settle(conferenceNavigation
    ? links.sort((a, b) => conferenceProgrammePriority(b) - conferenceProgrammePriority(a)) : links, options.maximumLinks)
  if (page !== undefined) probes[0] = { url: site.href, status: 'success',
    returnedCount: pageLinks.length, acceptedCount: acceptedPageLinks.length }
  if (options.entryLinks && acceptedPageLinks.length && (!conferenceNavigation || hasDirectory(acceptedPageLinks))) {
    const links = settleConference(acceptedPageLinks)
    notes.push(`会议入口页：${pageLinks.length} 个材料链接，命中 ${links.length} 个`)
    return { links, notes, probes }
  }
  if (options.entryLinks && options.entryWaypoints && page !== undefined) {
    const waypoints = options.entryWaypoints(pageLinks, site.href)
    const seen = new Set([site.href])
    let followed = 0
    for (const lead of waypoints) {
      if (followed >= 3 || budget <= 2) break
      const target = publicLink(lead.url, site.href)
      if (!target || new URL(target).origin !== site.origin || seen.has(target)) continue
      seen.add(target)
      followed++
      const content = await read(target)
      if (content === undefined) continue
      const links = options.entryLinks(content, target)
      const accepted = links.filter(link => options.accept?.(link) ?? true)
      const probe = probes.at(-1)
      if (probe?.url === target) probes[probes.length - 1] = { url: target, status: 'success',
        returnedCount: links.length, acceptedCount: accepted.length }
      acceptedPageLinks.push(...accepted)
      if (hasDirectory(accepted)) break
    }
    if (acceptedPageLinks.length) {
      const links = settleConference(acceptedPageLinks)
      notes.push(`会议导航页：跟进 ${followed} 个入口，保留 ${links.length} 个本届材料链接`)
      return { links, notes, probes }
    }
    if (followed) notes.push(`会议导航页：跟进 ${followed} 个入口，未找到本届材料链接`)
  }
  const candidates = [...advertised]
  for (const path of options.entryLinks ? [] : OFFICIAL_FEED_PATHS) {
    const url = new URL(path, site.origin).href
    if (!candidates.includes(url)) candidates.push(url)
  }
  for (const candidate of candidates) {
    if (budget <= 0) break
    const content = await read(candidate)
    if (!content) continue
    const items = parseFeedItems(content, candidate)
    const accepted = items.filter(link => options.accept?.(link) ?? true)
    probes[probes.length - 1] = { url: candidate, status: 'success', returnedCount: items.length,
      acceptedCount: accepted.length }
    if (!items.length) {
      notes.push(`订阅源 ${candidate}：无法解析出条目`)
      continue
    }
    if (!accepted.length) {
      notes.push(`订阅源 ${candidate}：${items.length} 条，0 条命中产品`)
      continue
    }
    const links = settle(accepted, options.maximumLinks)
    notes.push(`订阅源 ${candidate}：${items.length} 条，命中 ${links.length} 条`)
    return { links: withProductLinks(links, acceptedPageLinks, options.maximumLinks), notes, probes }
  }

  for (const path of ['/sitemap.xml', '/sitemap_index.xml']) {
    if (budget <= 0) break
    const location = new URL(path, site.origin).href
    const content = await read(location)
    if (!content) continue
    const entries = parseSitemapLocations(content, location)
    const probeIndex = probes.findIndex(probe => probe.url === location)
    if (probeIndex >= 0) probes[probeIndex] = { url: location, status: 'success',
      returnedCount: entries.length, acceptedCount: 0 }
    if (!entries.length) continue
    const isIndex = /<sitemapindex/iu.test(content)
    const pages = isIndex ? (await childSitemaps(entries, read)) : entries
    if (!pages.length) continue
    const accepted = pages.filter(url => options.accept?.({ url }) ?? true)
    if (probeIndex >= 0) probes[probeIndex] = { url: location, status: 'success',
      returnedCount: pages.length, acceptedCount: accepted.length }
    if (!accepted.length) {
      notes.push(`站点地图 ${location}：${pages.length} 条，0 条命中产品`)
      continue
    }
    notes.push(`站点地图 ${location}：${pages.length} 条，命中 ${accepted.length} 条`)
    const links = settle(accepted.map(url => ({ url })), options.maximumLinks)
    return { links: withProductLinks(links, acceptedPageLinks, options.maximumLinks), notes, probes }
  }
  if (acceptedPageLinks.length) {
    const links = settle(acceptedPageLinks, options.maximumLinks)
    notes.push(`官网产品页：${pageLinks.length} 个具体子页面，命中 ${links.length} 个`)
    return { links, notes, probes }
  }
  notes.push(options.entryLinks ? '会议入口页和站点地图均未提供匹配本届的材料链接'
    : '官方站点未提供订阅源或站点地图，也没有可用产品子页面')
  return { links: [], notes, probes }
}

/** Read child sitemaps of an index within the remaining request budget. */
async function childSitemaps(entries: string[], read: (url: string) => Promise<string | undefined>): Promise<string[]> {
  const pages: string[] = []
  for (const entry of entries) {
    const content = await read(entry)
    if (!content) continue
    pages.push(...parseSitemapLocations(content, entry).filter(url => !/\.xml(?:$|\?)/iu.test(url)))
  }
  return pages
}
