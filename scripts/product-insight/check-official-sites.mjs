/**
 * Recheck the public product directory through the same anonymous HTTP reader
 * and extraction code as product investigations. No credentials or browser.
 * Run from repository root with node --import tsx/esm scripts/product-insight/check-official-sites.mjs
 * Optional positional argument: candidate JSON in the same format as official-sites.json.
 * A result is a reachability observation. Publisher identity requires editorial review.
 */
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { HttpFetchProvider } from '../../packages/web/web-fetch-http/src/provider.ts'
import { prepareProductPage } from '../../packages/product-insight/source/src/page-content.ts'

const catalog = JSON.parse(readFileSync(process.argv[2] ?? 'packages/product-insight/source/src/official-sites.json', 'utf8'))
const http = new HttpFetchProvider({
  userAgent: 'deepseek-harness-product-insight/0.2 (+https://github.com/ZhouZhixian2021/insight-agent)',
  maxResponseBytes: 67_108_864, maxBodyChars: 16_777_216, maxRedirects: 5, timeoutMs: 25_000,
  allowRedirectHop: (from, to) => to.protocol === 'https:' && host(from) === host(to),
})

function host(url) {
  return url.hostname.replace(/^www\./u, '')
}

async function check(entry) {
  const info = { ...entry, checkedAt: new Date().toISOString() }
  try {
    const source = new URL(entry.url)
    if (source.protocol !== 'https:' || source.search || source.hash) throw Error('Expected a stable HTTPS entry')
    const response = await http.fetch({ url: entry.url })
    const target = new URL(response.url)
    info.status = response.statusCode
    info.finalUrl = target.origin + target.pathname
    if (host(source) !== host(target) || target.protocol !== 'https:') throw Error('Unreviewed destination')
    if (response.body.kind !== 'html') throw Error('Expected HTML')
    const page = prepareProductPage(response)
    const title = response.body.content.match(/<title\b[^>]*>([^<]+)<\/title>/iu)?.[1] ?? ''
    info.title = title.replace(/\s+/gu, ' ').trim().slice(0, 128)
    info.characters = page.text.length
    info.links = page.materialLinks.length
    if (/(?:\/(?:signin|login|sign-in|captcha|challenge|error|404)(?:\/|$))/iu.test(target.pathname)
      || /(?:404|access denied|not found|just a moment|are you human|please wait|robot check|captcha|forbidden|security check|登录|请稍候|访问限制|验证|页面不存在|错误|^sign in|log in to|attention required)/iu.test(title)
      || /(?:please verify you are human|enable javascript and cookies to continue|checking your browser|verify you are not a robot|complete the security check|访问过于频繁|请完成安全验证|请输入验证码|页面走丢了|页面不存在|人机验证)/iu.test(page.text.slice(0, 600))) {
      throw Error('Login, challenge or error page')
    }
    if (info.characters < 300 && (info.characters < 70 || info.links < 3)) throw Error('Insufficient readable content')
    return { ...info, readable: true }
  } catch (error) {
    return { ...info, readable: false, reason: error.code ?? error.message.slice(0, 130) }
  }
}

const entries = catalog.flatMap(({ name, sites }) => sites.map(({ url, type }) => ({ name, type, url })))
const groups = Map.groupBy(entries, ({ url }) => host(new URL(url)))
const queue = [...groups.values()].sort((a, b) => b.length - a.length)
async function worker() {
  while (queue.length) {
    const batch = queue.shift()
    for (const [index, entry] of batch.entries()) {
      if (index > 0) await delay(750)
      const result = await check(entry)
      if (!result.readable) process.exitCode = 1
      console.log(JSON.stringify(result))
    }
  }
}
await Promise.all(Array.from({ length: 12 }, worker))
