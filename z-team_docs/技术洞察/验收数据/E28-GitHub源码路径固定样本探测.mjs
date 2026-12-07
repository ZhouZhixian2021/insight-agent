import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { discoverTopicLinks } from '../../../packages/product-insight/source/src/topic-sources.ts'
import { TOPIC_REVIEW_SYSTEM, parseTopicReviews, topicReviewRequest } from '../../../packages/product-insight/workflow/src/topic-review.ts'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../../..')
const requireYaml = createRequire(pathToFileURL(resolve(root, 'packages/credentials/credentials-local/package.json')))
const requireHttp = createRequire(pathToFileURL(resolve(root, 'packages/util/http-proxy/package.json')))
const yaml = requireYaml('yaml')
const { fetch, ProxyAgent } = requireHttp('undici')
const dispatcher = new ProxyAgent('http://127.0.0.1:7897')
const profile = yaml.parse(readFileSync(resolve(root, '.dsh-runtime/profiles/web/cordis.patch.yml'), 'utf8'))
  .find(item => item.id === 'llm-pi-ai').config.providers['wowei-gate']
const credentials = yaml.parse(readFileSync(resolve(root, '.dsh-runtime/.credentials.yaml'), 'utf8'))
const apiKey = credentials.refs?.[profile.apiKeyEnv]
if (typeof apiKey !== 'string' || !apiKey) throw new Error('Configured model credential unavailable')
const endpoint = new URL(profile.baseURL)
endpoint.pathname = '/v1/chat/completions'
const e25 = JSON.parse(readFileSync(resolve(here, 'E25-GitHub零返回词固定对照-2026-12-01.json'), 'utf8'))
const e22 = JSON.parse(readFileSync(resolve(here, 'E22-GitHub跨领域固定候选样本-2026-12-01.json'), 'utf8'))
const prior = JSON.parse(readFileSync(resolve(here, 'E27-GitHub低星元数据审核探测-2026-12-01.json'), 'utf8'))
const fixtures = {
  riscv: e25.results.find(result => result.id === 'short').items.map(item => ({
    html_url: item.url, full_name: item.fullName, description: item.description,
    stargazers_count: item.stars, pushed_at: item.pushedAt, fork: item.fork,
    archived: item.archived, default_branch: 'main',
  })),
  decompiler: e22.samples.find(result => result.query === 'decompiler reverse engineering'
    && result.sort === 'updated').items.slice(0, 4).map(item => ({ ...item, default_branch: 'main' })),
}
const output = { experiment: 'E28-source-replay', source: ['E25', 'E22'], model: prior.model, cases: [] }
for (const item of prior.cases) {
  const started = Date.now()
  const result = { id: item.id, query: item.query, sourceReads: [], sourceLink: null,
    status: 'failed', reviews: [], response: '', elapsedMs: 0, error: null }
  try {
    const found = await discoverTopicLinks(item.query, { reviewLowStarGithub: true,
      read: async (url, signal) => {
        result.sourceReads.push(url)
        if (url.includes('/search/repositories')) return JSON.stringify({ items: fixtures[item.id] })
        const response = await fetch(url, { dispatcher, signal })
        if (!response.ok) throw new Error(`GitHub document HTTP ${response.status}`)
        return response.text()
      } }, undefined, 'github')
    const low = found.links.find(link => link.sourceId === item.links[1].title)
    if (!low) throw new Error('Low-star candidate did not pass bounded source check')
    result.sourceLink = low
    const response = await fetch(endpoint, { method: 'POST', dispatcher, signal: AbortSignal.timeout(120_000),
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: output.model, stream: false, max_tokens: 2_048,
        messages: [{ role: 'system', content: TOPIC_REVIEW_SYSTEM },
          { role: 'user', content: topicReviewRequest(item.scope, item.question, item.query, [low]) }] }) })
    const body = await response.text()
    if (!response.ok) throw new Error(`Model HTTP ${response.status}: ${body.slice(0, 200)}`)
    result.response = JSON.parse(body).choices?.[0]?.message?.content ?? ''
    result.reviews = parseTopicReviews(result.response, [low])
    result.status = 'completed'
  } catch (error) { result.error = error instanceof Error ? error.message : String(error) }
  result.elapsedMs = Date.now() - started
  output.cases.push(result)
  writeFileSync(resolve(here, 'E28-GitHub源码路径固定样本探测-2026-12-01.json'), JSON.stringify(output, null, 2) + '\n')
  console.log(JSON.stringify({ id: item.id, status: result.status, url: result.sourceLink?.url,
    reads: result.sourceReads.length, judgment: result.reviews[0]?.judgment, elapsedMs: result.elapsedMs,
    error: result.error }))
}
