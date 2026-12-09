import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { DEFAULT_USER_AGENT, HttpFetchProvider } from '../../../packages/web/web-fetch-http/lib/index.js'

const baseline = JSON.parse(readFileSync(resolve('z-team_docs/技术洞察/验收数据/E29-RISC-V真实运行-GitHub低星内容核对-2026-12-02.json'), 'utf8'))
const alternative = process.argv[2] === 'search' || process.argv[2] === 'search25'
const pageSize = process.argv[2] === 'search25' ? 25 : 50
const url = alternative
  ? `https://arxiv.org/search/?query=RISC-V+formal+verification&searchtype=all&abstracts=show&order=-announced_date_first&size=${pageSize}`
  : baseline.topicAttempts.find(attempt => attempt.source === 'arxiv')?.requestUrl
if (!url) throw new Error('E29 arXiv request URL unavailable')
const provider = new HttpFetchProvider({ maxResponseBytes: 5_000_000, maxBodyChars: 100_000,
  timeoutMs: 30_000, maxRedirects: 5, followCrossOriginRedirects: false, userAgent: DEFAULT_USER_AGENT })
const started = Date.now()
const output = { url, provider: provider.id, userAgent: DEFAULT_USER_AGENT, elapsedMs: 0,
  statusCode: null, bodyKind: null, bodyCharacters: null, startsWithAtomFeed: null, bodyStart: null,
  resultBlocks: null, paperLinks: [], sampleTitles: [], firstResult: null, error: null }
try {
  const response = await provider.fetch({ url })
  output.statusCode = response.statusCode
  output.bodyKind = response.body.kind
  if (response.body.kind === 'text' || response.body.kind === 'html') {
    if (process.argv[2] === 'search' && response.statusCode === 200) writeFileSync(resolve(
      'z-team_docs/技术洞察/验收数据/E32-arXiv网页搜索固定响应-2026-12-02.html'), response.body.content)
    output.bodyCharacters = response.body.content.length
    output.startsWithAtomFeed = /<feed(?:\s|>)/u.test(response.body.content)
    output.bodyStart = response.body.content.slice(0, 160)
    output.resultBlocks = [...response.body.content.matchAll(/class="arxiv-result"/gu)].length
    output.paperLinks = [...new Set([...response.body.content.matchAll(/href="(https?:\/\/(?:www\.)?arxiv\.org\/abs\/[^"?#]+|\/abs\/[^"?#]+)"/gu)]
      .map(match => match[1]))].slice(0, 10)
    output.sampleTitles = [...response.body.content.matchAll(/<p class="title is-5 mathjax">([\s\S]*?)<\/p>/gu)]
      .slice(0, 20).map(match => match[1].replace(/<[^>]+>/gu, '').replace(/\s+/gu, ' ').trim())
    const firstResultAt = response.body.content.indexOf('class="arxiv-result"')
    if (firstResultAt >= 0) output.firstResult = response.body.content.slice(firstResultAt, firstResultAt + 3400)
  }
} catch (error) {
  output.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
}
output.elapsedMs = Date.now() - started
const path = resolve(alternative
  ? `z-team_docs/技术洞察/验收数据/E31-arXiv网页搜索${pageSize}读取探测-2026-12-02.json`
  : 'z-team_docs/技术洞察/验收数据/E31-arXiv实际读取探测-2026-12-02.json')
writeFileSync(path, `${JSON.stringify(output, null, 2)}\n`)
console.log(JSON.stringify(output, null, 2))
