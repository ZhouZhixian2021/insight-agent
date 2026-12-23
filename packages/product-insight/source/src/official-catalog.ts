/** Verified public manufacturer entry points. Matching is local; page content remains subject to review. */
import type { Product, ProductPlan } from '@deepseek-ai/dsh-product-insight-model'
import directory from './official-sites.json' with { type: 'json' }

const roles = ['product', 'specs', 'support', 'docs', 'news', 'shop', 'community'] as const

/** A verified public URL, optionally restricted to a product line. */
export interface OfficialSite {
  readonly url: string
  readonly type: typeof roles[number]
  /** On a shared host, the entry confers no status on user-created paths. */
  readonly exact?: boolean
  /** Navigation pages identify models and link to separate, readable specifications. */
  readonly directory?: boolean
  readonly keywords?: readonly string[]
}

interface Manufacturer {
  readonly name: string
  readonly aliases: readonly string[]
  readonly categories: readonly string[]
  readonly sites: readonly OfficialSite[]
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(word => typeof word === 'string' && word.trim().length > 0)
}

function entries(value: unknown): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.every(item => item !== null && typeof item === 'object')
}

function validateCatalog(value: unknown): asserts value is Manufacturer[] {
  if (!entries(value)) throw new TypeError('Expected an array of product manufacturers')
  for (const brand of value) {
    if (typeof brand.name !== 'string' || !brand.name.trim() || !strings(brand.aliases)
      || !strings(brand.categories) || !brand.categories.length || !entries(brand.sites) || !brand.sites.length) {
      throw new TypeError('Invalid manufacturer in official-sites.json')
    }
    const urls = new Set<string>()
    for (const site of brand.sites) {
      const url = typeof site.url === 'string' && URL.parse(site.url)
      if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || url.search
        || !roles.some(role => role === site.type) || urls.has(url.href)
        || (site.exact !== undefined && typeof site.exact !== 'boolean')
        || (site.directory !== undefined && typeof site.directory !== 'boolean')
        || (site.keywords !== undefined && (!strings(site.keywords) || !site.keywords.length))) {
        throw new TypeError('Invalid or duplicate entry for ' + brand.name + ' in official-sites.json: ' + String(site.url))
      }
      urls.add(url.href)
    }
  }
}

function normalized(name: string): string {
  return name.normalize('NFKC').toLowerCase().trim()
    .replace(/(?:[,\s]+(?:incorporated|inc|corp(?:oration)?|co(?:\.,?)? ltd|ltd|llc)\.?|股份有限公司|有限公司|公司)$/u, '')
    .replace(/[^\p{L}\p{N}]/gu, '')
}

const brands: unknown = directory
validateCatalog(brands)
const manufacturers = brands.map(brand => ({
  names: new Set([brand.name, ...brand.aliases].map(normalized).filter(Boolean)),
  hosts: new Set(brand.sites.map(site => new URL(site.url).hostname.replace(/^www\./u, ''))),
  categories: brand.categories,
  sites: brand.sites,
}))

/**
 * Check a product-line keyword without confusing a model code with the prefix of another code.
 * @param name - Product name or aliases.
 * @param keyword - Manufacturer's product-line keyword.
 * @returns Whether the name matches the keyword.
 */
export function productLineMatch(name: string, keyword: string): boolean {
  const subject = name.normalize('NFKC').toLowerCase()
  const key = keyword.normalize('NFKC').trim().toLowerCase()
  if (/\p{Script=Han}/u.test(key)) return subject.includes(key)
  const escaped = key.replace(/[.*+?^$()|[\]\\]/gu, '\\$&')
  const end = /\d$/u.test(key) ? '(?![a-z0-9])' : '(?![a-z])'
  return new RegExp('(?<![a-z0-9])' + escaped + end, 'u').test(subject)
}

/**
 * Match an unambiguous manufacturer by both developer name and official host.
 * @param product - Product identity supplied by the plan.
 * @returns Registered manufacturer and sites, or undefined on missing or conflicting identity.
 */
export function productManufacturer(product: Product): typeof manufacturers[number] | undefined {
  const url = product.officialUrl && URL.parse(product.officialUrl)
  if (!url || url.username || url.password || url.port || !/^https?:$/u.test(url.protocol)) return undefined
  const host = url.hostname.replace(/^www\./u, '')
  const names = product.developer.split(/[()（）/]/u).map(normalized).filter(Boolean)
  const matched = manufacturers.filter(brand => names.some(name => brand.names.has(name))
    && (brand.hosts.has(host) || (host.includes('.') && [...brand.hosts].some(site => site.endsWith('.' + host)))))
  return matched.length === 1 ? matched[0] : undefined
}

/**
 * Only approved product plans whose manufacturer and official host agree can activate catalog discovery.
 * @param product - Approved product identity.
 * @param plan - Investigation kind and approved questions.
 * @returns Verified entries for the product line, excluding unrelated products of the same vendor.
 */
export function productOfficialSites(product: Product, plan: ProductPlan): readonly OfficialSite[] {
  if (!plan.focus || plan.conference) return []
  const brand = productManufacturer(product)
  if (!brand) return []
  const subject = [product.name, ...product.aliases ?? []].join(' ')
  return brand.sites.filter(site => !site.keywords || site.keywords.some(keyword => productLineMatch(subject, keyword)))
}

function section(path: string): string {
  // Two-letter product directories such as /ai/ and /vr/ are not locale selectors.
  return path.replace(/^\/(?:en|us|uk|cn|zh|tw|hk|jp|ja|ko|kr|de|fr|es|it|br|in|ca|au|[a-z]{2}[-_][a-z]{2,4})(?=\/)/iu, '')
    .replace(/\/+$/u, '')
}

/**
 * Prefer specific sections over a generic home page, including region-prefixed versions of the same section.
 * @param url - Candidate URL after publisher redirect decoding.
 * @param sites - Confirmed sites for this manufacturer.
 * @param title - Optional description of a document published in a support section.
 * @returns Most specific verified entry and its content role, or undefined outside the catalog.
 */
export function matchOfficialSite(url: URL, sites: readonly OfficialSite[], title?: string): OfficialSite | undefined {
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return undefined
  let best: OfficialSite | undefined
  let depth = -1
  const path = section(url.pathname)
  if (/%(?:2f|5c)/iu.test(path)) return undefined
  for (const site of sites) {
    const base = new URL(site.url)
    if (base.hostname !== url.hostname || site.exact && base.pathname !== url.pathname) continue
    const prefix = section(base.pathname)
    if (prefix.length <= depth || (path !== prefix && !path.startsWith(prefix + '/'))) continue
    best = site
    depth = prefix.length
  }
  // A host's homepage does not verify user space. Explicit sections such as /community/tutorials still win.
  if (depth === 0 && best?.type !== 'community' && /^\/(?:@|%40|~|(?:users?|community|forums?)(?:\/|$))/iu.test(path)) {
    return undefined
  }
  if (best?.type === 'support' && title && specificationTitle(title)) return { ...best, type: 'specs' }
  if (best?.type === 'product' && /\/(?:specs?|specifications|tech-specs)(?:\/|$)/iu.test(path)) {
    return { ...best, type: 'specs' }
  }
  return best
}

/**
 * Recognize the manufacturer's link to the specifications document on a model page.
 * @param title - Anchor text or document title.
 * @returns Whether the text explicitly identifies a specifications sheet.
 */
export function specificationTitle(title: string): boolean {
  return /技术规格|技术参数|技術規格|\b(?:tech(?:nical)?\s+)?spec(?:s|ifications?)\b/iu.test(title)
}

const uses: readonly [OfficialSite['type'], RegExp][] = [
  ['specs', /规格|参数|尺寸|重量|屏幕|接口|内存|带宽|制程|核心|电池|传感器|分辨率|\b(?:specs?|specifications?|dimensions?|memory|bandwidth|cores?|ports?|display|battery|cpu|gpu)\b/iu],
  ['support', /兼容|支持|系统要求|限制|故障|维修|保修|使用条件|外接|安装|升级|适配|连接|compatib|support|requirements?|repair|warranty|troubleshoot|external displays?/iu],
  ['docs', /技术文档|开发|架构|调用|部署|集成|协议|上下文|训练|推理|\b(?:api|sdk|docs?|architecture|developer|deployment|integration|context window|inference)\b/iu],
  ['news', /发布|上市|开售|发售|首发|可用性|发布时间|launch|announce|release|availability/iu],
  ['shop', /价格|售价|定价|报价|采购|购买|多少钱|费用|计费|订阅|\b(?:price|pricing|cost|buy|subscription)\b/iu],
  ['community', /用户反馈|用户评价|社区|投诉|故障|缺陷|口碑|complaints?|feedback|user reviews?|issues?/iu],
  ['product', /功能|定位|产品介绍|设计|材质|原理|特性|结构|折痕|features?|design|overview|mechanism/iu],
]

/**
 * Distinguish measurements from requests for the manufacturer's own technical claims.
 * @param text - Approved wording.
 * @returns Whether independent measurements take precedence.
 */
export function seeksMeasurement(text: string): boolean {
  return /跑分|实测|持续负载|评测|续航测试|benchmark|geekbench|sustained (?:load|performance)|hands.on|independent (review|test)/iu.test(text)
    && !/规格|技术参数|官方|specifications?|\bspecs\b|official/iu.test(text)
}

/**
 * Route only recognizable material needs. Independent measurements never receive a blanket vendor preference.
 * @param text - Question or standalone approved search.
 * @returns Applicable source roles, in stable order.
 */
export function officialTypesForQuestion(text: string): readonly OfficialSite['type'][] {
  if (seeksMeasurement(text)) return []
  return uses.filter(([, pattern]) => pattern.test(text)).map(([type]) => type)
}
