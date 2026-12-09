import { isIP } from 'node:net'

import type { ProductMaterialLink } from '@deepseek-ai/dsh-product-insight-model'

const paperLabel = /论文|综述|研究报告|\b(?:paper|preprint|proceedings|technical report)\b/iu
const codeLabel = /源码|源代码|代码仓库|开源代码|\b(?:source code|code repository|implementation repository)\b/iu
const datasetLabel = /数据集|样例数据|\b(?:datasets?|sample data)\b/iu
const officialLabel = new RegExp('官网|官方网站|官方主页|大赛主页|赛事主页|'
  + '\\b(?:official (?:web)?site|official (?:home|event|competition) ?page|competition home ?page)\\b', 'iu')
const documentLabel = new RegExp('实验|测试方法|技术文档|原始结果|评测|赛规|比赛规则|赛事规则|赛题说明|'
  + '\\b(?:experiments?|methodology|benchmarks?|documentation|competition rules|evaluation protocol|technical specifications?)\\b', 'iu')
const utilityLink = /(?:^|\/)(?:login|sign[-_]?in|signup|register|privacy|terms|share|sharer|logout)(?:\/|$)/iu
const mediaAsset = /\.(?:avif|bmp|gif|ico|jpe?g|png|svg|webp|woff2?|css|js|mjs|mp[34]|webm)$/iu

function namedKind(label: string): ProductMaterialLink['kind'] | undefined {
  if (datasetLabel.test(label)) return 'dataset'
  if (paperLabel.test(label)) return 'paper'
  if (codeLabel.test(label) || /^(?:代码|仓库|code|repository)$/iu.test(label.trim())) return 'code'
  if (officialLabel.test(label)) return 'official'
  if (documentLabel.test(label)) return 'document'
}

function materialKind(url: URL, label: string, context: string): ProductMaterialLink['kind'] | undefined {
  const { hostname, pathname } = url
  if (['arxiv.org', 'www.arxiv.org'].includes(hostname) && /^\/(?:abs|pdf|html)\/[^/]/u.test(pathname)
    || ['doi.org', 'dx.doi.org'].includes(hostname) && /^\/10\.\d+\//u.test(pathname)
    || hostname === 'openreview.net' && ['/forum', '/pdf'].includes(pathname) && url.searchParams.has('id')) return 'paper'
  if (hostname === 'huggingface.co' && /^\/datasets\/[^/]+/u.test(pathname)) return 'dataset'
  if (/\.pdf$/iu.test(pathname)) return /\/papers?\//iu.test(pathname) || paperLabel.test(label + ' ' + context)
    ? 'paper' : namedKind(label) ?? namedKind(context)
  const named = namedKind(label)
  if (named) return named
  if (['github.com', 'gitlab.com', 'codeberg.org'].includes(hostname)
    && /^\/[^/]+\/[^/]+(?:\/(?:tree|blob)\/.+|\/?)$/u.test(pathname)) return 'code'
  return namedKind(context)
}

/** Keeps observed reading leads separate from their referring page's evidence. No destinations are fetched. */
export class MaterialLinkCollector {
  readonly links = new Map<string, ProductMaterialLink>()
  constructor(private readonly pageUrl: string) {}

  add(raw: string, name: string, surrounding: string, baseUrl = this.pageUrl, explicitLink = true): void {
    if (!raw.trim() || /^#(?![!/])/u.test(raw.trim()) || !URL.canParse(raw, baseUrl)) return
    let url = new URL(raw, baseUrl)
    // A pretalx speaker bio may print the destination domain but link to a signed confirmation page.
    // Only use a homepage spelled out by both the visible anchor and its same-origin wrapper.
    if (explicitLink && url.pathname === '/redirect/' && url.origin === new URL(this.pageUrl).origin
      && !url.username && !url.password) {
      const target = /^(https?:\/\/([a-z0-9.-]+\.[a-z]{2,}))\/?:[\w-]{43}$/iu.exec(url.searchParams.get('url') ?? '')
      const homepage = target?.[1]
      if (homepage && target[2]?.toLowerCase() === name.trim().toLowerCase() && URL.canParse(homepage)) {
        url = new URL(homepage)
      }
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
      || !url.hostname.includes('.') || isIP(url.hostname.replace(/^\[|\]$/gu, ''))
      || /\.(?:localhost|internal|local)$/iu.test(url.hostname) || utilityLink.test(url.pathname) || mediaAsset.test(url.pathname)
      || url.href === this.pageUrl || !/^#(?:!|\/)/u.test(url.hash) && url.href.split('#')[0] === this.pageUrl.split('#')[0]
      || this.links.has(url.href)) return
    const label = name.replace(/\s+/gu, ' ').trim().slice(0, 180)
    const context = surrounding.replace(/\s+/gu, ' ').trim().slice(0, 320)
    // Author-supplied anchors may use an ordinary title or just “here”. The reader has their sentence and the full page.
    const kind = materialKind(url, label, context) ?? (explicitLink && (label || context) ? 'document' : undefined)
    if (kind) this.links.set(url.href, { url: url.href, kind, label: label || url.href, context })
  }

  /** Handle visible addresses and explicit identifiers, including spacing introduced by article/PDF extraction. */
  scan(text: string): void {
    const normalized = text.replace(/(https?:)[ \t]+\/\//giu, '$1//')
      .replace(/(https?:\/\/(?:www\.)?arxiv\.org\/)\s*(abs|pdf|html)\/\s*(?=\d{4}\.)/giu, '$1$2/')
    // A number glued to the next reference title is common in converted reference lists.
    const tokens = new RegExp([
      /https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf|html)\/\d{4}\.\d{4,5}(?:v\d+)?(?:\.pdf)?/u.source,
      /https?:\/\/[^\s<>()[\]{}"'，。；、：\p{Script=Han}]+/u.source,
      /\barxiv\s*:?\s*(\d{4}\.\d{4,5}(?:v\d+)?)/u.source,
      /\bdoi\s*:\s*(10\.\d{4,9}\/[-._;()/:a-z0-9]+)/u.source,
    ].join('|'), 'giu')
    for (const line of normalized.split(/[\r\n\f]/u)) {
      const matches = [...line.matchAll(tokens)]
      for (const [i, match] of matches.entries()) {
        const end = match.index + match[0].length
        const prev = matches[i - 1]
        const before = line.slice(Math.max(match.index - 145, prev ? prev.index + prev[0].length : 0), match.index)
        const after = line.slice(end, Math.min(end + 100, matches[i + 1]?.index ?? line.length))
        const label = before.trim().replace(/[：:\s[(]+$/u, '') || after.trim().replace(/^[)\]\s]+/u, '')
        const url = match[1] ? 'https://arxiv.org/abs/' + match[1] : match[2] ? 'https://doi.org/' + match[2] : match[0]
        this.add(url.replace(/[.,;:]+$/u, ''), label || match[0], (before + match[0] + after).trim(), this.pageUrl, false)
      }
    }
  }
}

/**
 * Recover explicit resource destinations from saved page text.
 * @param text - Captured text containing links or document identifiers.
 * @param pageUrl - Address of the page that supplied the text.
 * @returns The material links recovered from that capture in discovery order.
 */
export function productTextMaterialLinks(text: string, pageUrl: string): ProductMaterialLink[] {
  const collector = new MaterialLinkCollector(pageUrl)
  collector.scan(text)
  return [...collector.links.values()]
}
