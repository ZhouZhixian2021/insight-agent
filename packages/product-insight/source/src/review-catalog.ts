/** Curated independent publishers supply leads only. They never establish a claim by themselves. */
import type { Product } from '@deepseek-ai/dsh-product-insight-model'
import { productLineMatch, productManufacturer } from './official-catalog.ts'
import { productModelMatcher, productSearchName, type RelevanceCandidate } from './relevance.ts'
import directory from './review-sites.json' with { type: 'json' }

interface ReviewSite {
  readonly name: string
  readonly kind: 'review' | 'database' | 'media'
  readonly categories: readonly string[]
  readonly keywords: readonly string[]
  readonly brands?: readonly string[]
  readonly entries: readonly { readonly type: 'directory' | 'wordpress' | 'rss'; readonly url: string }[]
}

function validate(sites: typeof directory): asserts sites is typeof directory & ReviewSite[] {
  const seen = new Set<string>()
  for (const site of sites) {
    if (!site.name.trim() || !['review', 'database', 'media'].includes(site.kind)
      || !site.categories.length || !site.entries.length) throw new TypeError('Invalid publisher in review-sites.json')
    for (const entry of site.entries) {
      const url = new URL(entry.url)
      if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.port || url.search
        || url.pathname === '/' || seen.has(url.href)
        || !['directory', 'wordpress', 'rss'].includes(entry.type)
        || entry.type === 'wordpress' && !url.pathname.endsWith('/wp-json/wp/v2/posts')) {
        throw new TypeError('Invalid or duplicate review entry for ' + site.name)
      }
      seen.add(url.href)
    }
  }
}
validate(directory)
const publishers: readonly ReviewSite[] = directory
const byOrigin = new Map(publishers.flatMap(site => site.entries.map(entry => [new URL(entry.url).origin, site] as const)))
const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

/** Select by verified manufacturer and product family. A vendor with unrelated product lines cannot activate every category. */
export function productReviewSites(product: Product): readonly ReviewSite[] {
  const brand = productManufacturer(product)
  if (!brand) return []
  const subject = [product.name, ...product.aliases ?? []].join(' ')
  const family = brand.sites.flatMap(site => site.keywords?.some(word => productLineMatch(subject, word)) ? site.keywords : [])
  const categories = new Set(brand.categories.map(path => path.split('/')[0]))
  return publishers.filter((site) => {
    if (site.brands?.length) return site.brands.some(word => brand.names.has(normalize(word)))
    const relevant = site.categories.some(path => brand.categories.some(category => category === path || category.startsWith(path + '/')))
    return relevant && (categories.size === 1 || site.keywords.some(word => productLineMatch(subject, word)
      || family.some(term => productLineMatch(term, word))) || site.categories.some(path =>
      brand.categories.some(category => category.startsWith(path + '/') && productLineMatch(subject, category.slice(path.length + 1)))))
  })
}

/**
 * Match the exact HTTPS origin against review sites for the product.
 * @param url - Candidate article URL.
 * @param product - Approved identity used to select review publishers.
 * @returns The eligible publisher or undefined for other origins.
 */
export function matchReviewSite(url: URL, product: Product): ReviewSite | undefined {
  if (url.username || url.password || url.protocol !== 'https:') return
  const site = byOrigin.get(url.origin)
  return site && productReviewSites(product).includes(site) ? site : undefined
}

/**
 * Disambiguate short model names on sites that cover multiple manufacturers.
 * @param product - Approved product name, aliases and manufacturer.
 * @returns A predicate that checks article metadata against the product and the publisher's scope.
 */
export function reviewMatcher(product: Product): (link: RelevanceCandidate, site: ReviewSite) => boolean {
  const brand = productManufacturer(product)
  const matchModel = productModelMatcher(product)
  const names = [product.name, ...product.aliases ?? []].map(productSearchName)
  const shortCode = names.some(name => /(?<![a-z0-9])[a-z]{1,2}\d{1,2}(?![a-z0-9])/iu.test(name))
  const family = brand?.sites.flatMap(entry => entry.keywords?.some(keyword => names.some(name =>
    productLineMatch(name, keyword))) ? entry.keywords : []).filter(word => !/\d/u.test(word) && word.length > 1) ?? []
  return (link, site) => {
    const text = [link.title, URL.parse(link.url)?.pathname.replace(/[-_+]+/gu, ' ')].join(' ')
    if (/\b(?:sponsored|advertorial|deals?|discounts?|coupons?|black friday|rumou?rs?|leaks?)\b|促销|限时折扣|爆料|传闻|广告推广/iu.test(text)) {
      return false
    }
    // A dock reviewed with a new laptop is not a test of that laptop.
    const subject = link.title?.split(/\b(?:pairs? (?:\w+ )?with|compatible with|designed for|made for)\b|适配于?|专为/iu)[0]
    if (subject && subject !== link.title && matchModel && matchModel({ title: subject, url: '' }) !== 'requested') return false
    if (matchModel ? matchModel(link) !== 'requested' : !names.some(name => productLineMatch(text, name))) return false
    return !shortCode || !!site.brands?.length || [...brand?.names ?? [], ...family].some(word => productLineMatch(text, word))
  }
}

/**
 * Identify reviews and benchmark records for reading priority.
 * @param link - Article metadata from discovery.
 * @param site - Registered publisher and its entry types.
 * @returns Whether the article has a test signal or is a benchmark record.
 */
export function isReviewArticle(link: RelevanceCandidate, site: ReviewSite): boolean {
  return site.kind === 'database'
    || /\b(?:reviews?|benchmarks?|tested|tests?|hands[ -]on|geekbench|cinebench)\b|评测|测试|测评|实测|跑分/iu.test(
      [link.title, URL.parse(link.url)?.pathname.replace(/[-_]+/gu, ' ')].join(' '))
}

/** Use a short model query on the publisher's public API. Post titles and links are still screened separately. */
export function reviewSearchName(product: Product): string {
  const name = productSearchName(product.name)
  const maker = productManufacturer(product)
  const first = name.split(/\s+/u)[0]
  return first && maker?.names.has(normalize(first)) ? name.slice(first.length).trim() || name : name
}
