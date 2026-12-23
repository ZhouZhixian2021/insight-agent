/** Read publisher indexes as links. Only a selected article may supply evidence. */
import { parse, parseFragment, type DefaultTreeAdapterTypes } from 'parse5'
import { escapeText } from 'entities'
import type { WebFetchResult } from '@deepseek-ai/dsh-web'
import type { Product } from '@deepseek-ai/dsh-product-insight-model'
import { parseFeedItems, type OfficialLink } from './official-feed.ts'
import { productReviewSites, reviewMatcher, reviewSearchName } from './review-catalog.ts'
import { PRODUCT_PAGE_FETCH_CONCURRENCY } from './page-fetch.ts'

type Node = DefaultTreeAdapterTypes.Node
interface Article {
  readonly title: string
  readonly url: string
  readonly postId?: number
}

function publicArticle(value: string, base: string): URL | undefined {
  const url = URL.parse(value, base)
  if (!url || url.origin !== new URL(base).origin || url.protocol !== 'https:' || url.username || url.password
    || url.pathname === '/' || url.pathname === new URL(base).pathname
    || /\.(?:jpg|jpeg|png|gif|webp|css|js|svg|avif|zip|mp4)$/iu.test(url.pathname)
    || /^\/(?:wp-[^/]+|author|category|tag|search|page|login|account|feed|privacy|contact|newsletter)(?:\/|$)/iu.test(url.pathname)) return
  url.hash = ''
  return url
}

function visibleText(node: Node): string {
  if ('value' in node) return node.value
  if (!('childNodes' in node) || /^(?:script|style|noscript|template|svg)$/u.test(node.nodeName)) return ''
  return node.childNodes.map(visibleText).join(' ').replace(/\s+/gu, ' ').trim()
}

/** Extract product and article links from raw catalog HTML before reader-mode cleaning. */
export function parseReviewDirectory(content: string, base: string): Article[] {
  const articles = new Map<string, Article>()
  function visit(node: Node): void {
    if (/^(?:script|style|noscript|template|footer|nav|form|head)$/u.test(node.nodeName)) return
    if ('tagName' in node && node.tagName === 'a') {
      const attr = (name: string) => node.attrs.find(item => item.name === name)?.value.trim()
      const href = attr('href')
      if (!href || href.startsWith('#') || href.startsWith('?') || node.attrs.some(a => a.name === 'download')) return
      const url = publicArticle(href, base)
      if (!url) return
      const label = visibleText(node)
      const title = [label, attr('title'), attr('aria-label'), ...node.childNodes.flatMap(child =>
        'tagName' in child && child.tagName === 'img' ? child.attrs.filter(a => a.name === 'alt').map(a => a.value) : [])]
        .filter((s): s is string => !!s).sort((a, b) => b.length - a.length)[0]
      if (title && title.length > (articles.get(url.href)?.title.length ?? 0)) articles.set(url.href, { url: url.href, title })
      return
    }
    if ('childNodes' in node) node.childNodes.forEach(visit)
  }
  visit(parse(content))
  return [...articles.values()]
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function posts(content: string): Record<string, unknown>[] {
  const value: unknown = JSON.parse(content)
  if (!Array.isArray(value)) throw new Error('Expected a public WordPress posts list')
  return value.filter(object)
}

/** Decode public WordPress metadata without retaining excerpts or unverified off-site links. */
export function parseWordPressPosts(content: string, base: string): Article[] {
  const articles = new Map<string, Article>()
  for (const post of posts(content)) {
    if (typeof post.id !== 'number' || !Number.isSafeInteger(post.id) || post.id <= 0
      || typeof post.link !== 'string' || !object(post.title) || typeof post.title.rendered !== 'string'
      || (post.status !== undefined && post.status !== 'publish') || (object(post.content) && post.content.protected)) continue
    const url = publicArticle(post.link, base)
    const title = visibleText(parseFragment(post.title.rendered))
    if (url && title) articles.set(url.href, { url: url.href, title, postId: post.id })
  }
  return [...articles.values()]
}

type Reader = (request: { url: string }, signal?: AbortSignal) => Promise<WebFetchResult>
/** One independently attributable publisher request. */
export interface ReviewResult {
  readonly source: 'review-wordpress' | 'review-directory' | 'review-rss'
  readonly requestUrl: string
  readonly returnedCount: number
  readonly links: readonly OfficialLink[]
  readonly failure?: Error
}

function indexText(result: WebFetchResult, url: URL): string {
  if (result.statusCode < 200 || result.statusCode >= 300) throw new Error('Publisher HTTP ' + String(result.statusCode))
  if (result.truncated || result.body.kind === 'pdf' || new URL(result.url).origin !== url.origin) {
    throw new Error('Incomplete, non-text or off-site publisher response')
  }
  return result.body.content
}

/** Read each matching publisher sequentially, concurrently across publishers. Preserve catalog order through failures. */
export async function discoverReviews(product: Product, options: {
  fetch: Reader
  maximumLinks: number
  shouldStop: () => boolean
  signal?: AbortSignal
}): Promise<ReviewResult[]> {
  const matches = reviewMatcher(product)
  const sites = productReviewSites(product)
  const query = reviewSearchName(product)
  const results = sites.map((): ReviewResult[] => [])
  const queue = sites.entries()
  async function worker(): Promise<void> {
    for (const [i, site] of queue) {
      for (const entry of site.entries) {
        if (options.shouldStop()) return
        const url = new URL(entry.url)
        const source = entry.type === 'wordpress' ? 'review-wordpress' : entry.type === 'rss' ? 'review-rss' : 'review-directory'
        if (entry.type === 'wordpress') {
          url.searchParams.set('search', query)
          url.searchParams.set('per_page', String(Math.min(options.maximumLinks, 100)))
          url.searchParams.set('_fields', 'id,date,link,title')
        }
        try {
          const response = await options.fetch({ url: url.href }, options.signal)
          const content = indexText(response, url)
          const found = entry.type === 'wordpress' ? parseWordPressPosts(content, entry.url)
            : entry.type === 'rss' ? parseFeedItems(content, response.url) : parseReviewDirectory(content, response.url)
          if (!found.length && entry.type !== 'wordpress') throw new Error('No readable articles in publisher index')
          const links = found.filter(link => publicArticle(link.url, entry.url) && matches(link, site))
          results[i]?.push({ source, requestUrl: url.href, returnedCount: found.length,
            links: links.slice(0, options.maximumLinks) })
        } catch (error: unknown) {
          if (options.signal?.aborted) return
          const failure = error instanceof SyntaxError ? new Error('Invalid publisher JSON', { cause: error })
            : error instanceof Error ? error : new Error('Publisher request failed', { cause: error })
          results[i]?.push({ source, requestUrl: url.href, returnedCount: 0, links: [], failure })
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(sites.length, PRODUCT_PAGE_FETCH_CONCURRENCY) }, worker))
  return results.flat()
}

/**
 * Read a public WordPress post only when its permalink matches the selected article.
 * @param product - Approved product that determines the eligible publishers.
 * @param http - Reader for public WordPress endpoints.
 * @param fallback - Direct page reader for other URLs and unavailable posts.
 * @param warn - Records why a WordPress lookup fell back to the article.
 * @returns A reader that preserves the selected article URL.
 */
export function reviewPageReader(product: Product, http: Reader, fallback: Reader, warn: (message: string) => void): Reader {
  const api = productReviewSites(product).flatMap(site => site.entries.filter(entry => entry.type === 'wordpress')
    .map(entry => new URL(entry.url)))
  return async (request, signal) => {
    const article = URL.parse(request.url)
    const endpoint = api.find(item => item.origin === article?.origin)
    const slug = article?.pathname.split('/').filter(Boolean).at(-1)
    if (!article || !endpoint || !slug || article.search || !publicArticle(article.href, endpoint.href)) {
      return fallback(request, signal)
    }
    try {
      signal?.throwIfAborted()
      const url = new URL(endpoint)
      url.searchParams.set('slug', decodeURIComponent(slug))
      url.searchParams.set('_fields', 'id,link,title,content,status')
      const response = await http({ url: url.href }, signal)
      const content = indexText(response, url)
      const post = posts(content).find(item => typeof item.link === 'string'
        && item.link.replace(/\/$/u, '') === article.href.replace(/\/$/u, ''))
      if (post && (post.status === undefined || post.status === 'publish') && object(post.content)
        && post.content.protected === false && typeof post.content.rendered === 'string'
        && visibleText(parseFragment(post.content.rendered)) && object(post.title) && typeof post.title.rendered === 'string') {
        const title = escapeText(visibleText(parseFragment(post.title.rendered)))
        return { url: request.url, statusCode: response.statusCode, truncated: false, body: { kind: 'html',
          content: '<title>' + title + '</title><article><h1>' + title + '</h1>' + post.content.rendered + '</article>' } }
      }
      warn('No matching public WordPress post on ' + article.hostname + ', reading the article directly')
    } catch (error: unknown) {
      signal?.throwIfAborted()
      warn('WordPress read failed on ' + article.hostname + ', reading the article directly (' +
        (error instanceof Error ? error.name : 'unknown error') + ')')
    }
    return fallback(request, signal)
  }
}
