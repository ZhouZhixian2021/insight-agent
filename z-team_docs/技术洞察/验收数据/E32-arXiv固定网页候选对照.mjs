import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const require = createRequire(new URL('../../../packages/product-insight/source/package.json', import.meta.url))
const { parse } = require('parse5')
const body = readFileSync(resolve('z-team_docs/技术洞察/验收数据/E32-arXiv网页搜索固定响应-2026-12-02.html'), 'utf8')
const query = 'RISC-V formal verification'
const apiRequest = JSON.parse(readFileSync(resolve(
  'z-team_docs/技术洞察/验收数据/E31-arXiv实际读取探测-2026-12-02.json'), 'utf8')).url
const sourceQuery = new URL(apiRequest).searchParams.get('search_query') ?? ''
const dateRange = /submittedDate:\[(\d{6})\d{6} TO (\d{6})\d{6}\]/u.exec(sourceQuery)
const lowerMonth = dateRange?.[1]?.slice(2)
const upperMonth = dateRange?.[2]?.slice(2)
const terms = [...new Set((query.toLowerCase().match(/[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu) ?? [])
  .filter(term => term.length >= 2))]
const children = node => 'childNodes' in node ? node.childNodes : []
const descendants = node => [node, ...children(node).flatMap(descendants)]
const attribute = (node, key) => 'attrs' in node ? node.attrs.find(item => item.name === key)?.value ?? '' : ''
const hasClass = (node, key) => attribute(node, 'class').split(/\s+/u).includes(key)
const text = node => 'value' in node ? node.value : children(node).map(text).join(' ')
const compact = value => value.replace(/\s+/gu, ' ').trim()
const results = []
for (const node of descendants(parse(body)).filter(item => hasClass(item, 'arxiv-result'))) {
  const nodes = descendants(node)
  const anchor = nodes.find(item => item.tagName === 'a' && /^https:\/\/arxiv\.org\/abs\/\d{4}\.\d+/u.test(attribute(item, 'href')))
  const title = nodes.find(item => item.tagName === 'p' && hasClass(item, 'title'))
  const abstract = nodes.find(item => item.tagName === 'span' && hasClass(item, 'abstract-full'))
  const submitted = nodes.find(item => item.tagName === 'p' && hasClass(item, 'is-size-7')
    && /Submitted/u.test(text(item)))
  if (!anchor || !title || !abstract) continue
  const url = attribute(anchor, 'href')
  const sourceId = /\/abs\/(\d{4})\.\d+/u.exec(url)?.[1]
  if (!sourceId || (lowerMonth && sourceId < lowerMonth) || (upperMonth && sourceId > upperMonth)) continue
  const heading = compact(text(title)).replace(/\s*-\s*/gu, '-')
  const snippet = compact(text(abstract)).slice(0, 1200)
  const submittedText = compact(submitted ? text(submitted) : '')
  const submittedDate = /v1 submitted\s+(\d{1,2}\s+\p{L}+,\s+\d{4})/iu.exec(submittedText)?.[1]
    ?? /Submitted\s+(\d{1,2}\s+\p{L}+,\s+\d{4})/u.exec(submittedText)?.[1]
  const publishedAt = submittedDate ? new Date(`${submittedDate} GMT`).toISOString() : undefined
  const haystack = `${heading} ${snippet}`.toLowerCase().replace(/\s*-\s*/gu, '-')
  const titleLower = heading.toLowerCase()
  const matched = terms.filter(term => haystack.includes(term))
  const score = matched.reduce((count, term) => count + (titleLower.includes(term) ? 2 : 1), 0)
  results.push({ url, title: heading, snippet, publishedAt, score, matched })
}
const sorted = results.map((entry, index) => ({ ...entry, originalRank: index + 1 }))
  .sort((left, right) => right.score - left.score || left.originalRank - right.originalRank)
const output = { query, terms, parsed: results.length,
  originalTopFour: results.slice(0, 4).map(({ url, title }) => ({ url, title })),
  rankedTopFour: sorted.slice(0, 4),
  all: sorted.map(({ url, title, score, matched, originalRank }) => ({ url, title, score, matched, originalRank })) }
writeFileSync(resolve('z-team_docs/技术洞察/验收数据/E32-arXiv固定网页候选对照-2026-12-02.json'), `${JSON.stringify(output, null, 2)}\n`)
console.log(JSON.stringify({ query, terms, parsed: results.length, originalTopFour: output.originalTopFour,
  rankedTopFour: output.rankedTopFour.map(({ url, title, score, originalRank }) => ({ url, title, score, originalRank })) }, null, 2))
