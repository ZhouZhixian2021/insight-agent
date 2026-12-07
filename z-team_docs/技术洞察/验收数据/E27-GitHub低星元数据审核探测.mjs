import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { TOPIC_REVIEW_SYSTEM, parseTopicReviews, topicReviewRequest } from '../../../packages/product-insight/workflow/src/topic-review.ts'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../../..')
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
const e25 = JSON.parse(readFileSync(resolve(here, 'E25-GitHub零返回词固定对照-2026-12-01.json'), 'utf8'))
const e22 = JSON.parse(readFileSync(resolve(here, 'E22-GitHub跨领域固定候选样本-2026-12-01.json'), 'utf8'))
const riscv = e25.results.find(result => result.id === 'short').items
const decompiler = e22.samples.find(result => result.query === 'decompiler reverse engineering' && result.sort === 'updated').items.slice(0, 4)
const cases = [
  { id: 'riscv', scope: '调查 2026 年 RISC-V 硬件与 ISA 形式化验证的公开研究和实测效果；核对测试条件、规模、覆盖和耗时，不把其他形式化验证任务当作同题证据。',
    question: '2026 年 RISC-V 形式化验证有哪些公开实测结果，其测试条件和局限是什么？', query: 'riscv formal 2026',
    links: [riscv[0], riscv[2]].map(item => ({ url: item.url, title: item.fullName, snippet: item.description ?? '' })) },
  { id: 'decompiler', scope: '调查 2026 年二进制程序逆向工程中反编译方法的新方法或明显改进及其实测效果；不扩展到一般工具教程。',
    question: '2026 年二进制反编译方法出现了哪些新方法或明显改进，其核心思想是什么？', query: 'decompiler reverse engineering 2026',
    links: [decompiler[2], decompiler[0]].map(item => ({ url: item.html_url, title: item.full_name, snippet: item.description ?? '' })) },
]
const output = { experiment: 'E27', model: 'deepseek-v4-pro', source: ['E25', 'E22'], cases: [] }
for (const item of cases) {
  const started = Date.now()
  const result = { id: item.id, scope: item.scope, question: item.question, query: item.query,
    links: item.links, status: 'failed', reviews: [], response: '', elapsedMs: 0, error: null }
  try {
    const response = await fetch(endpoint, { method: 'POST', dispatcher: new ProxyAgent('http://127.0.0.1:7897'),
      signal: AbortSignal.timeout(120_000), headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: output.model, stream: false, max_tokens: 2_048,
        messages: [{ role: 'system', content: TOPIC_REVIEW_SYSTEM },
          { role: 'user', content: topicReviewRequest(item.scope, item.question, item.query, item.links) }] }) })
    const body = await response.text()
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${body.slice(0, 200)}`)
    result.response = JSON.parse(body).choices?.[0]?.message?.content ?? ''
    result.reviews = parseTopicReviews(result.response, item.links)
    result.status = 'completed'
  } catch (error) { result.error = error instanceof Error ? error.message : String(error) }
  result.elapsedMs = Date.now() - started
  output.cases.push(result)
  writeFileSync(resolve(here, 'E27-GitHub低星元数据审核探测-2026-12-01.json'), JSON.stringify(output, null, 2) + '\n')
  console.log(JSON.stringify({ id: result.id, status: result.status, elapsedMs: result.elapsedMs,
    judgments: result.reviews.map(review => review.judgment), error: result.error }))
}
