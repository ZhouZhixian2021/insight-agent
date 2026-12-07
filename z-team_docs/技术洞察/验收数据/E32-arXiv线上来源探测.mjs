import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { DEFAULT_USER_AGENT, HttpFetchProvider } from '../../../packages/web/web-fetch-http/lib/index.js'
import { discoverTopicLinks } from '../../../packages/product-insight/source/lib/index.js'

const provider = new HttpFetchProvider({ maxResponseBytes: 5_000_000, maxBodyChars: 100_000,
  timeoutMs: 30_000, maxRedirects: 5, followCrossOriginRedirects: false, userAgent: DEFAULT_USER_AGENT })
const asOf = new Date()
const reads = []
const result = await discoverTopicLinks('RISC-V formal verification 2026', { asOf,
  read: async url => {
    const page = await provider.fetch({ url })
    reads.push({ url, statusCode: page.statusCode, kind: page.body.kind, truncated: page.truncated })
    if (page.statusCode < 200 || page.statusCode >= 300) {
      const source = new URL(url).hostname === 'export.arxiv.org' ? 'arXiv source' : 'arXiv search'
      throw new Error(`${source} returned HTTP ${page.statusCode}`)
    }
    return page.body.kind === 'html' || page.body.kind === 'text' ? page.body.content : undefined
  } }, undefined, 'arxiv')
const output = { asOf: asOf.toISOString(), query: 'RISC-V formal verification 2026', reads,
  scans: result.scans, links: result.links }
writeFileSync(resolve('z-team_docs/技术洞察/验收数据/E32-arXiv线上来源探测-2026-12-02.json'),
  `${JSON.stringify(output, null, 2)}\n`)
console.log(JSON.stringify({ reads, scans: output.scans.map(scan => ({ status: scan.status,
  returnedCount: scan.returnedCount, parsedCount: scan.parsedCount, error: scan.error })),
links: output.links.map(link => ({ url: link.url, title: link.title })) }, null, 2))
