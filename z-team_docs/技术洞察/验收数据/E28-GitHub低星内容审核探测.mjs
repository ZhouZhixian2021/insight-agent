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
const dispatcher = new ProxyAgent('http://127.0.0.1:7897')
const profile = yaml.parse(readFileSync(resolve(root, '.dsh-runtime/profiles/web/cordis.patch.yml'), 'utf8'))
  .find(item => item.id === 'llm-pi-ai').config.providers['wowei-gate']
const credentials = yaml.parse(readFileSync(resolve(root, '.dsh-runtime/.credentials.yaml'), 'utf8'))
const apiKey = credentials.refs?.[profile.apiKeyEnv]
if (typeof apiKey !== 'string' || !apiKey) throw new Error('Configured model credential unavailable')
const endpoint = new URL(profile.baseURL)
endpoint.pathname = '/v1/chat/completions'
const baseline = JSON.parse(readFileSync(resolve(here, 'E27-GitHub低星元数据审核探测-2026-12-01.json'), 'utf8'))

async function readPublic(url) {
  const response = await fetch(url, { dispatcher, signal: AbortSignal.timeout(20_000) })
  if (!response.ok) throw new Error(`GitHub document HTTP ${response.status}`)
  const text = await response.text()
  if (text.length > 100_000) throw new RangeError('GitHub document exceeds probe bound')
  return text
}

function section(text, heading) {
  const start = text.indexOf(`## ${heading}`)
  if (start < 0) return ''
  const end = text.indexOf('\n## ', start + 4)
  return text.slice(start, end < 0 ? undefined : end)
}

const sources = {
  riscv: 'https://raw.githubusercontent.com/DushyantSingh27/rv32-sky/main/docs/results/0031-riscv-formal-stage2.md',
  decompiler: 'https://raw.githubusercontent.com/FlaxyDitto-dev/DecompX/main/README.md',
}
const destination = resolve(here, 'E28-GitHub低星内容审核探测-2026-12-01.json')
const retrySingle = process.argv.includes('--retry-single')
const output = retrySingle ? JSON.parse(readFileSync(destination, 'utf8'))
  : { experiment: 'E28', baseline: 'E27', model: baseline.model, cases: [] }
for (const item of baseline.cases) {
  if (retrySingle) {
    const previous = output.cases.find(entry => entry.id === item.id)
    if (previous?.status !== 'failed' || previous.singleRetry) continue
    const low = { ...item.links[1], snippet: `${item.links[1].snippet}\nSource: ${previous.contentUrl}\n${previous.excerpt}`.slice(0, 2_000) }
    const started = Date.now()
    const retry = { status: 'failed', reviews: [], response: '', elapsedMs: 0, error: null }
    try {
      const response = await fetch(endpoint, { method: 'POST', dispatcher, signal: AbortSignal.timeout(120_000),
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: output.model, stream: false, max_tokens: 2_048,
          messages: [{ role: 'system', content: TOPIC_REVIEW_SYSTEM },
            { role: 'user', content: topicReviewRequest(item.scope, item.question, item.query, [low]) }] }) })
      const body = await response.text()
      if (!response.ok) throw new Error(`Model HTTP ${response.status}: ${body.slice(0, 200)}`)
      retry.response = JSON.parse(body).choices?.[0]?.message?.content ?? ''
      retry.reviews = parseTopicReviews(retry.response, [low])
      retry.status = 'completed'
    } catch (error) { retry.error = error instanceof Error ? error.message : String(error) }
    retry.elapsedMs = Date.now() - started
    previous.singleRetry = retry
    writeFileSync(destination, JSON.stringify(output, null, 2) + '\n')
    console.log(JSON.stringify({ id: item.id, retry: retry.status, elapsedMs: retry.elapsedMs,
      judgments: retry.reviews.map(review => review.judgment), error: retry.error }))
    continue
  }
  const started = Date.now()
  const result = { id: item.id, scope: item.scope, question: item.question, query: item.query,
    contentUrl: sources[item.id], contentCharacters: 0, excerpt: '', status: 'failed', reviews: [],
    response: '', elapsedMs: 0, error: null }
  try {
    const content = await readPublic(result.contentUrl)
    result.contentCharacters = content.length
    result.excerpt = item.id === 'riscv' ? content.slice(0, 1_750)
      : [content.slice(0, 360), section(content, 'Known limits').slice(0, 850),
        section(content, 'Tests').slice(0, 300)].join('\n')
    const low = { ...item.links[1], snippet: `${item.links[1].snippet}\nSource: ${result.contentUrl}\n${result.excerpt}`.slice(0, 2_000) }
    const links = [item.links[0], low]
    const response = await fetch(endpoint, { method: 'POST', dispatcher, signal: AbortSignal.timeout(120_000),
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: output.model, stream: false, max_tokens: 2_048,
        messages: [{ role: 'system', content: TOPIC_REVIEW_SYSTEM },
          { role: 'user', content: topicReviewRequest(item.scope, item.question, item.query, links) }] }) })
    const body = await response.text()
    if (!response.ok) throw new Error(`Model HTTP ${response.status}: ${body.slice(0, 200)}`)
    result.response = JSON.parse(body).choices?.[0]?.message?.content ?? ''
    result.reviews = parseTopicReviews(result.response, links)
    result.status = 'completed'
  } catch (error) { result.error = error instanceof Error ? error.message : String(error) }
  result.elapsedMs = Date.now() - started
  output.cases.push(result)
  writeFileSync(destination, JSON.stringify(output, null, 2) + '\n')
  console.log(JSON.stringify({ id: result.id, status: result.status, elapsedMs: result.elapsedMs,
    judgments: result.reviews.map(review => review.judgment), error: result.error }))
}
