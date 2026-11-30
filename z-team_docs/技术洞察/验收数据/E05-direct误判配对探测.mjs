import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = process.cwd()
const here = path.dirname(fileURLToPath(import.meta.url))
const yamlRequire = createRequire(pathToFileURL(path.join(root, 'packages/credentials/credentials-local/package.json')))
const httpRequire = createRequire(pathToFileURL(path.join(root, 'packages/util/http-proxy/package.json')))
const yaml = yamlRequire('yaml')
const { fetch, ProxyAgent } = httpRequire('undici')
const fixture = JSON.parse(fs.readFileSync(path.join(here, 'E01-固定样本.json'), 'utf8'))
const prior = JSON.parse(fs.readFileSync(path.join(here, 'E01-完整目标审核改动后结果.json'), 'utf8'))
const scopeById = new Map(prior.results.map(item => [item.caseId, item.scope]))
const system = prior.results[0].system
const addition = '判定 direct 前逐项核对整体范围中明确的时间、研究任务与目标产出，三者都须由元数据正面支持；任何一项明确不符均不得判 direct。证据不足用 possible，明确是相邻任务用 unrelated。不要把同一研究对象、共享术语、应用场景或模拟过程当作同一研究任务。'
const patch = yaml.parse(fs.readFileSync(path.join(root, '.dsh-runtime/profiles/web/cordis.patch.yml'), 'utf8'))
const profile = patch.find(item => item.id === 'llm-pi-ai').config.providers['wowei-gate']
const credentials = yaml.parse(fs.readFileSync(path.join(root, '.dsh-runtime/.credentials.yaml'), 'utf8'))
const apiKey = credentials.refs?.[profile.apiKeyEnv]
if (typeof apiKey !== 'string' || !apiKey) throw new Error('Model credential unavailable')
const endpoint = new URL(profile.baseURL)
endpoint.pathname = '/v1/chat/completions'
const dispatcher = new ProxyAgent('http://127.0.0.1:7897')
const output = { description: 'E05 当前审核提示与通用 direct 核验指令的同候选配对探测', model: 'deepseek-v4-pro',
  source: 'E01-固定样本.json', baselineSystem: system, variantSystem: system + addition, results: [] }
const destination = path.join(here, 'E05-direct误判配对结果.json')
const retryFailed = process.argv.includes('--retry-failed')
const retrySingle = process.argv.includes('--retry-single')
if (retryFailed || retrySingle) Object.assign(output, JSON.parse(fs.readFileSync(destination, 'utf8')))

async function run(item, variant) {
  const scope = scopeById.get(item.caseId)
  if (!scope) throw new Error(`Missing fixed scope: ${item.caseId}`)
  const user = JSON.stringify({ scope, question: item.question, query: item.query,
    candidates: item.candidates.map(candidate => ({ id: candidate.id, url: candidate.url,
      title: candidate.title, summary: candidate.summary.slice(0, 2_000) })) })
  const prompt = variant ? system + addition : system
  const started = Date.now()
  const result = { caseId: item.caseId, domain: item.domain, variant: variant ? 'generic-boundary' : 'current',
    user, status: 'failed', response: null, reviews: [], elapsedMs: null, usage: null, error: null }
  try {
    const response = await fetch(endpoint, { method: 'POST', dispatcher, signal: AbortSignal.timeout(120_000),
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: output.model, stream: false, max_tokens: 4_096,
        messages: [{ role: 'system', content: prompt }, { role: 'user', content: user }] }) })
    const body = await response.text()
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${body.slice(0, 200)}`)
    const parsed = JSON.parse(body)
    result.usage = parsed.usage ?? null
    result.response = parsed.choices?.[0]?.message?.content ?? ''
    const reviews = JSON.parse(result.response.trim().replace(/^```(?:json)?\s*/iu, '').replace(/\s*```$/u, ''))
    if (!Array.isArray(reviews) || reviews.length !== item.candidates.length
      || reviews.some(review => !Number.isInteger(review.id) || !['direct', 'possible', 'unrelated'].includes(review.judgment))) {
      throw new Error('Incomplete or invalid review')
    }
    result.reviews = reviews
    result.status = 'completed'
  } catch (error) { result.error = error instanceof Error ? error.message : String(error) }
  result.elapsedMs = Date.now() - started
  return result
}

for (let i = 0; i < fixture.cases.length; i++) {
  const item = fixture.cases[i]
  if (retrySingle) {
    const failures = output.results.filter(result => result.caseId === item.caseId && result.status === 'failed')
    for (const failure of failures) for (const candidate of item.candidates) {
      const retry = await run({ ...item, candidates: [{ ...candidate, id: 0 }] }, failure.variant === 'generic-boundary')
      retry.originalCandidateId = candidate.id
      failure.singleRetries ??= []
      failure.singleRetries.push(retry)
      fs.writeFileSync(destination, JSON.stringify(output, null, 2) + '\n')
      process.stdout.write(`${item.caseId} single ${candidate.id} ${failure.variant}=${retry.status}\n`)
    }
    continue
  }
  if (retryFailed) {
    const failures = output.results.filter(result => result.caseId === item.caseId && result.status === 'failed')
    for (const failure of failures) {
      const retry = await run(item, failure.variant === 'generic-boundary')
      failure.retries ??= []
      failure.retries.push(retry)
      fs.writeFileSync(destination, JSON.stringify(output, null, 2) + '\n')
      process.stdout.write(`${item.caseId} retry ${failure.variant}=${retry.status}\n`)
    }
    continue
  }
  const variants = i % 2 ? [true, false] : [false, true]
  const pair = await Promise.all(variants.map(variant => run(item, variant)))
  output.results.push(...pair)
  fs.writeFileSync(destination, JSON.stringify(output, null, 2) + '\n')
  process.stdout.write(`${item.caseId}: ${pair.map(result => `${result.variant}=${result.status}`).join(', ')}\n`)
}
