import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { TOPIC_REVIEW_SYSTEM, parseTopicReviews, topicReviewRequest } from '../../../packages/product-insight/workflow/src/topic-review.ts'

const root = resolve(import.meta.dirname, '../../..')
const requireYaml = createRequire(pathToFileURL(resolve(root, 'packages/credentials/credentials-local/package.json')))
const requireHttp = createRequire(pathToFileURL(resolve(root, 'packages/util/http-proxy/package.json')))
const yaml = requireYaml('yaml')
const { fetch, ProxyAgent } = requireHttp('undici')
const profile = yaml.parse(readFileSync(resolve(root, '.dsh-runtime/profiles/web/cordis.patch.yml'), 'utf8'))
  .find(item => item.id === 'llm-pi-ai').config.providers['wowei-gate']
const credentials = yaml.parse(readFileSync(resolve(root, '.dsh-runtime/.credentials.yaml'), 'utf8'))
const apiKey = credentials.refs?.[profile.apiKeyEnv]
if (typeof apiKey !== 'string' || !apiKey) throw new Error('Configured model credential unavailable')
const endpoint = new URL(profile.baseURL)
endpoint.pathname = '/v1/chat/completions'
const comparison = JSON.parse(readFileSync(resolve(root,
  'z-team_docs/技术洞察/验收数据/E32-arXiv固定网页候选对照-2026-12-02.json'), 'utf8'))
const missingOnly = process.argv[2] === 'missing'
const candidates = missingOnly
  ? JSON.parse(readFileSync(resolve(root,
    'z-team_docs/技术洞察/验收数据/E32-arXiv源码固定回放-2026-12-02.json'), 'utf8'))
    .links.filter(link => link.judgment === null)
  : comparison.rankedTopFour
const scope = '2026 年公开发表的 RISC-V 处理器微架构正确性与 ISA 合规形式化验证研究，以及这些工作公开报告的实测效果（发现的缺陷、覆盖率口径、证明规模与耗时、测试条件）。不覆盖安全属性、规范模型一致性与工具工程化评测等其他子领域。'
const question = '2026 年公开的 RISC-V 微架构正确性/ISA 合规形式化验证工作有哪些，分别由哪些团队或项目推动，覆盖了哪些核与 ISA 扩展（含 Vector、Crypto、特权态等方向）？'
const query = comparison.query
const output = { scope, question, query, candidateUrls: candidates.map(item => item.url), batches: [] }
for (let start = 0; start < candidates.length; start += 2) {
  const links = candidates.slice(start, start + 2).map(({ url, title, snippet, publishedAt }) =>
    ({ url, title, snippet, publishedAt }))
  const begun = Date.now()
  const batch = { start, links, status: 'failed', reviews: [], elapsedMs: 0, error: null }
  try {
    const response = await fetch(endpoint, { method: 'POST', dispatcher: new ProxyAgent('http://127.0.0.1:7897'),
      signal: AbortSignal.timeout(120_000), headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek-v4-pro', stream: false, max_tokens: 2_048,
        messages: [{ role: 'system', content: TOPIC_REVIEW_SYSTEM },
          { role: 'user', content: topicReviewRequest(scope, question, query, links) }] }) })
    const body = await response.text()
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${body.slice(0, 200)}`)
    const answer = JSON.parse(body).choices?.[0]?.message?.content ?? ''
    batch.reviews = parseTopicReviews(answer, links)
    batch.status = 'completed'
  } catch (error) { batch.error = error instanceof Error ? error.message : String(error) }
  batch.elapsedMs = Date.now() - begun
  output.batches.push(batch)
  writeFileSync(resolve(root, missingOnly
    ? 'z-team_docs/技术洞察/验收数据/E32-arXiv源码新候选审核-2026-12-02.json'
    : 'z-team_docs/技术洞察/验收数据/E32-arXiv固定候选审核-2026-12-02.json'),
    `${JSON.stringify(output, null, 2)}\n`)
  console.log(JSON.stringify({ start, status: batch.status, elapsedMs: batch.elapsedMs,
    judgments: batch.reviews.map(review => review.judgment), error: batch.error }))
}
