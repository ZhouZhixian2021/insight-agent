/** A disposable index of public destinations. Never cache evidence, titles supplied by a model or Session data. */
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'

import type { CandidatePage, Product, ProductPlan, SourceSnapshot } from '@deepseek-ai/dsh-product-insight-model'
import { candidateKey, isReviewArticle, matchOfficialSite, matchReviewSite, productModelMatcher, productOfficialSites,
  reviewMatcher } from '@deepseek-ai/dsh-product-insight-source'

interface HistoryOptions {
  readonly directory: string | undefined
  readonly cwd: string | undefined
  readonly product: Product
  readonly plan: ProductPlan
  readonly warn: (message: string) => void
}

interface FinalSources {
  readonly markdown: string
  readonly candidates: readonly CandidatePage[]
  readonly snapshots: readonly SourceSnapshot[]
}

interface HistoryLink {
  readonly url: string
  readonly title: string
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const filename = (url: string) => digest(candidateKey(url)) + '.url'
const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[()_\p{Pd}\s]+/gu, ' ').trim()

function scope({ directory, cwd, product, plan }: HistoryOptions): string | undefined {
  if (!directory || !cwd || !isAbsolute(directory) || !isAbsolute(cwd) || !plan.focus || plan.conference
    || plan.sourcePublishers || plan.approval.status !== 'approved' || plan.approval.approvedPlanVersion !== plan.version
    || plan.productId !== product.productId || !product.officialUrl) return
  const official = URL.parse(product.officialUrl)
  if (!official || !['https:', 'http:'].includes(official.protocol) || official.username || official.password) return
  const brand = normalize(product.developer).replace(/(?:,? (?:incorporated|inc|corp(?:oration)?|ltd|llc)\.?|股份有限公司|有限公司|公司)$/u, '')
  const name = normalize(product.name)
  const model = name.startsWith(brand + ' ') ? name.slice(brand.length + 1) : name
  if (!brand || !model) return
  const workspace = process.platform === 'win32' ? resolve(cwd).toLowerCase() : resolve(cwd)
  return join(directory, digest(JSON.stringify([workspace, official.hostname.replace(/^www\./u, ''), brand, model])))
}

// Reject arbitrary query strings rather than converting a parameter-dependent page into a different destination.
function publicLink(value: string): URL | undefined {
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password || url.pathname === '/'
    || [...url.searchParams.keys()].some(key => !/^utm_(?:source|medium|campaign|content|term)$/iu.test(key))) return
  url.search = ''
  url.hash = ''
  if (url.href.length > 4096) return
  let path: string
  try { path = decodeURIComponent(url.pathname) } catch { return }
  if (/[^\p{L}\p{M}\p{N}./_()\p{Pd} +]/u.test(path) || /[a-z0-9]{32,}/iu.test(path)
    || /\/(?:users?|accounts?|login|auth|private|orders?|cart|checkout|shop|store)(?:\/|$)/iu.test(path)
    || /\/(?:search|redirect|download|token|invite|wp-admin|wp-json)(?:\/|$)/iu.test(path)) return
  return url
}

function eligibleLink(product: Product, plan: ProductPlan) {
  const officialSites = productOfficialSites(product, plan)
  const matchModel = productModelMatcher(product)
  const matchReview = reviewMatcher(product)
  return (value: string, captured?: CandidatePage) => {
    const url = publicLink(value)
    if (!url) return
    const official = matchOfficialSite(url, officialSites)
    const publication = matchReviewSite(url, product)
    if ((!official && !publication) || official?.directory || official?.type === 'shop' || official?.type === 'community') return
    // A support article may have only a numeric ID. Verify its model and document role on admission.
    // On lookup supply a descriptive search lead using the current plan, never the historic page title.
    if (official?.type === 'support' && /\/\d+\/?$/u.test(url.pathname)) {
      if (!matchModel || captured && (captured.sourceType !== 'official_product_page' || !captured.title
        || matchModel({ url: '', title: captured.title }) !== 'requested'
        || matchOfficialSite(url, officialSites, captured.title)?.type !== 'specs')) return
      return { url: url.href, title: product.name + ' · 技术规格 · ' + url.pathname, rank: 0 }
    }
    // Public slugs are sufficient for the next discovery pass. Original titles can contain private prompts,
    // obsolete prices or text copied from another page and must never be carried into a different run.
    const title = decodeURIComponent(url.pathname).replace(/(?:\.\d+)*\.html?$/iu, '')
      .replace(/[\p{Pd}_/]+/gu, ' ').trim()
    const link = { url: url.href, title }
    if (publication) {
      if (!matchReview(link, publication) || !isReviewArticle(link, publication)) return
      return { ...link, rank: 0 }
    }
    const match = matchModel?.(link)
    if (match === 'other') return
    const productSpec = official?.type === 'specs' && official.keywords?.length
      && new URL(official.url).pathname.replace(/\/$/u, '') === url.pathname.replace(/\/$/u, '')
    if (!productSpec && !(matchModel ? match === 'requested' : normalize(title).includes(normalize(product.name)))) return
    return { ...link, rank: productSpec ? 0 : 1 }
  }
}

function citations(markdown: string): Set<string> {
  const cited = new Set<string>()
  for (const match of markdown.matchAll(/\]\(\s*(?:<(https:\/\/[^>\s]+)>|(https:\/\/[^)\s]+))\s*\)/giu)) {
    const url = publicLink(match[1] ?? match[2] ?? '')
    if (url) cited.add(candidateKey(url.href))
  }
  return cited
}

// One file per URL means concurrent sessions never perform a shared read-modify-write.
async function publish(directory: string, url: string): Promise<void> {
  const temporary = join(directory, randomUUID() + '.tmp')
  const target = join(directory, filename(url))
  await writeFile(temporary, url, { flag: 'wx', mode: 0o600 })
  try {
    await rename(temporary, target)
  } catch (error) {
    await unlink(temporary).catch(() => { /* Orphaned temporary files are ignored by readers. */ })
    // Windows can reject a simultaneous replace while the first writer still holds the destination.
    if (await readFile(target, 'utf8').catch(() => undefined) === url) return
    throw error
  }
}

/**
 * Scope reusable discovery hints to one profile, workspace and product. Read failures cannot stop discovery.
 * @param options - Explicit cache root and the approved product plan. Missing isolation disables both operations.
 * @returns Freshly screened links for normal acquisition and a recorder for successfully delivered final reports.
 */
export function productSourceHistory(options: HistoryOptions) {
  const directory = scope(options)
  const eligible = directory && eligibleLink(options.product, options.plan)
  return {
    async read(): Promise<HistoryLink[]> {
      if (!directory || !eligible) return []
      const links = []
      let files: string[]
      try { files = await readdir(directory) } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) options.warn('Unable to open product source history.')
        return []
      }
      for (const file of files) {
        if (!/^[a-f0-9]{64}\.url$/u.test(file)) continue
        try {
          const path = join(directory, file)
          const stat = await lstat(path)
          if (!stat.isFile() || stat.size > 4096) continue
          const value = await readFile(path, 'utf8')
          const link = eligible(value)
          if (link && value === link.url && filename(value) === file) links.push(link)
        } catch { options.warn('Unable to read a product source history entry.') }
      }
      return links.sort((a, b) => a.rank - b.rank || a.url.localeCompare(b.url)).map(({ url, title }) => ({ url, title }))
    },
    async record({ markdown, candidates, snapshots }: FinalSources): Promise<void> {
      if (!directory || !eligible) return
      const cited = citations(markdown)
      const captures = new Map(snapshots.map(snapshot => [snapshot.candidatePageId, snapshot]))
      const urls = new Map<string, string>()
      for (const page of candidates) {
        if (page.planId !== options.plan.planId || page.productId !== options.product.productId
          || page.screening.status !== 'selected' || captures.get(page.candidatePageId)?.status !== 'available') continue
        const link = eligible(page.url, page)
        if (!link) continue
        const key = candidateKey(link.url)
        if (cited.has(key)) urls.set(key, link.url)
      }
      if (urls.size === 0) return
      try {
        await mkdir(directory, { recursive: true, mode: 0o700 })
        for (const url of urls.values()) await publish(directory, url)
      } catch (error) {
        const code = error instanceof Error && 'code' in error ? String(error.code) : 'unknown'
        options.warn('Unable to save product source history (' + code + ').')
      }
    },
  }
}
