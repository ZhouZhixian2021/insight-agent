import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { discoverTopicLinks } from '../../../packages/product-insight/source/src/topic-sources.ts'

const root = resolve(import.meta.dirname, '../../..')
const html = readFileSync(resolve(root, 'z-team_docs/技术洞察/验收数据/E32-arXiv网页搜索固定响应-2026-12-02.html'), 'utf8')
const asOf = new Date('2026-12-02T01:29:00Z')
const requested = []
const result = await discoverTopicLinks('RISC-V formal verification 2026', { asOf, read: async url => {
  requested.push(url)
  if (new URL(url).hostname === 'export.arxiv.org') throw new Error('arXiv source returned HTTP 403')
  return html
} }, undefined, 'arxiv')
const reviews = [
  'E32-arXiv固定候选审核-2026-12-02.json', 'E32-arXiv源码新候选审核-2026-12-02.json',
].flatMap(name => JSON.parse(readFileSync(resolve(root, 'z-team_docs/技术洞察/验收数据', name), 'utf8'))
  .batches.flatMap(batch => batch.reviews))
const reviewByUrl = new Map(reviews.map(review => [review.url, review]))
const output = { query: 'RISC-V formal verification 2026', asOf: asOf.toISOString(), requested,
  scans: result.scans, links: result.links.map(link => ({ ...link,
    judgment: reviewByUrl.get(link.url)?.judgment ?? null,
    reviewReason: reviewByUrl.get(link.url)?.reason ?? null })) }
writeFileSync(resolve(root, 'z-team_docs/技术洞察/验收数据/E32-arXiv源码固定回放-2026-12-02.json'),
  `${JSON.stringify(output, null, 2)}\n`)
console.log(JSON.stringify({ scans: output.scans.map(scan => ({ status: scan.status, returnedCount: scan.returnedCount,
  parsedCount: scan.parsedCount, error: scan.error })),
links: output.links.map(({ url, title, judgment }) => ({ url, title, judgment })) }, null, 2))
