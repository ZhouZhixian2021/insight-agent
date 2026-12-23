/**
 * Recheck public article and benchmark directories via our anonymous HTTP reader.
 * Run with node --import tsx/esm scripts/product-insight/check-review-sites.mjs
 * Supply a candidate catalog as the first argument to check a draft instead.
 * Emits one JSON line per entry. Inspect samples before admitting a new publisher.
 */
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { HttpFetchProvider } from '../../packages/web/web-fetch-http/src/provider.ts'
import { parseFeedItems } from '../../packages/product-insight/source/src/official-feed.ts'
import {
  parseReviewDirectory, parseWordPressPosts,
} from '../../packages/product-insight/source/src/review-discovery.ts'

const catalog = JSON.parse(readFileSync(process.argv[2] ?? 'packages/product-insight/source/src/review-sites.json', 'utf8'))
const http = new HttpFetchProvider({
  userAgent: 'deepseek-harness-product-insight/0.2 (+https://github.com/ZhouZhixian2021/insight-agent)',
  maxResponseBytes: 16_777_216, maxBodyChars: 8_388_608, maxRedirects: 4, timeoutMs: 15_000,
  allowRedirectHop: (from, to) => to.protocol === 'https:' && host(from) === host(to),
})

function host(url) {
  return url.hostname.replace(/^www\./u, '')
}

function candidates(response, target, info) {
  const { content } = response.body
  if (info.type === 'wordpress') return parseWordPressPosts(content, target.href)
  if (info.type === 'rss') return parseFeedItems(content, target.href)
  if (info.type !== 'directory' || response.body.kind !== 'html') throw Error('Expected a public directory')
  info.title = /<title[^>]*>([^<]{1,200})/iu.exec(content)?.[1]?.trim()
  return parseReviewDirectory(content, target.href)
}

async function check(entry) {
  const info = { ...entry, checkedAt: new Date().toISOString() }
  try {
    const source = new URL(entry.url)
    if (source.protocol !== 'https:' || source.pathname === '/' || source.search || source.hash
      || source.port || source.username || source.password) throw Error('Expected stable HTTPS entry point')
    if (entry.type === 'wordpress') {
      source.searchParams.set('per_page', '5')
      source.searchParams.set('_fields', 'id,date,link,title')
    }
    const response = await http.fetch({ url: source.href })
    const target = new URL(response.url)
    info.status = response.statusCode
    info.finalUrl = target.origin + target.pathname
    if (source.origin !== target.origin || target.pathname === '/') throw Error('Unreviewed destination')
    if (response.statusCode !== 200 || response.truncated || response.body.kind === 'pdf') throw Error('Incomplete or non-200 response')
    const distinct = new Map()
    for (const row of candidates(response, target, info)) {
      const url = URL.parse(row.url)
      if (!url || url.origin !== source.origin || url.username || url.password
        || url.pathname === target.pathname || !row.title?.trim()) continue
      if (/\/(?:author|tag|category|legal|contact|page|privacy|login|about|wp-content|terms|subscribe|signup|register|sponsored)\b/iu.test(url.pathname)) continue
      if (/sponsor|advertorial|partner content|privacy policy|sign in|advertis|cookie|disclosure|newsletter|联系我们|商务合作/iu.test(row.title)) continue
      if (!distinct.has(url.pathname)) distinct.set(url.pathname, row.title.trim().slice(0, 100))
    }
    info.links = distinct.size
    // Show article links ahead of site navigation without using their titles as evidence.
    const rank = ([path, title]) => /review|test|实测|评测|试驾|開箱/iu.test(path + ' ' + title) ? 1 : 0
    info.samples = [...distinct.entries()].sort((a, b) => rank(b) - rank(a)).slice(0, 10)
    if (/(?:404|access denied|not found|just a moment|are you human|please wait|robot check|captcha|forbidden|security check|登录|请稍候|访问限制|验证|页面不存在|错误|^sign in|log in to|attention required)/iu.test(info.title ?? '')) throw Error('Login, challenge or error page')
    if (info.samples.some(([, title]) => /\uFFFD{2}/u.test(title))) throw Error('Unreadable character encoding')
    if (!info.links) throw Error('Missing discoverable same-publisher links')
    return { ...info, readable: true }
  } catch (error) {
    return { ...info, readable: false, reason: error.code ?? String(error.message ?? error).slice(0, 150) }
  }
}

const entries = catalog.flatMap(({ name, entries: inputs }) => inputs.map(({ url, type }) => ({ name, type, url })))
const groups = Map.groupBy(entries, ({ url }) => host(new URL(url)))
const queue = [...groups.values()].sort((a, b) => b.length - a.length)
async function worker() {
  while (queue.length) {
    const batch = queue.shift()
    for (const [i, entry] of batch.entries()) {
      if (i > 0) await delay(900)
      const record = await check(entry)
      if (!record.readable) process.exitCode = 1
      console.log(JSON.stringify(record))
    }
  }
}
await Promise.all(Array.from({ length: 10 }, worker))
