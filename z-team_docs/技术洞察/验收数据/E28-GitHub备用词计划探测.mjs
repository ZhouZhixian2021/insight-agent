import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../../..')
const requireYaml = createRequire(pathToFileURL(resolve(root, 'packages/credentials/credentials-local/package.json')))
const requireHttp = createRequire(pathToFileURL(resolve(root, 'packages/util/http-proxy/package.json')))
const yaml = requireYaml('yaml')
const { fetch, ProxyAgent } = requireHttp('undici')
const patch = yaml.parse(readFileSync(resolve(root, 'packages/product-insight/bundle/presets/product.patch.yml'), 'utf8'))
function section(value) {
  if (!value || typeof value !== 'object') return undefined
  if (value.id === 'plan-mode' && typeof value.config?.section === 'string') return value.config.section
  for (const child of Object.values(value)) {
    if (Array.isArray(child)) for (const item of child) { const found = section(item); if (found) return found }
    else { const found = section(child); if (found) return found }
  }
  return undefined
}
const system = section(patch)
if (!system) throw new Error('Planning section unavailable')
const profile = yaml.parse(readFileSync(resolve(root, '.dsh-runtime/profiles/web/cordis.patch.yml'), 'utf8'))
  .find(item => item.id === 'llm-pi-ai').config.providers['wowei-gate']
const credentials = yaml.parse(readFileSync(resolve(root, '.dsh-runtime/.credentials.yaml'), 'utf8'))
const apiKey = credentials.refs?.[profile.apiKeyEnv]
if (typeof apiKey !== 'string' || !apiKey) throw new Error('Configured model credential unavailable')
const endpoint = new URL(profile.baseURL)
endpoint.pathname = '/v1/chat/completions'
const cases = [
  { id: 'riscv', user: '已确认方向：仅调查 2026 年 RISC-V 硬件与 ISA 形式化验证的公开研究和实测效果，中文报告。请据此直接给待审计划，不再询问方向。' },
  { id: 'decompiler', user: '已确认方向：仅调查 2026 年二进制程序逆向工程中反编译方法的新方法、改进和实测效果，中文报告。请据此直接给待审计划，不再询问方向。' },
]
const destination = resolve(here, 'E28-GitHub备用词计划探测-2026-12-01.json')
const reparse = process.argv.includes('--reparse')
const output = reparse ? JSON.parse(readFileSync(destination, 'utf8'))
  : { experiment: 'E28-plan', model: 'deepseek-v4-pro', cases: [] }
function githubQueries(response) {
  const outer = /^\s*```json\s*([\s\S]*?)```\s*$/u.exec(response)?.[1]
  let planText = response
  if (outer) {
    const parsed = JSON.parse(outer)
    if (typeof parsed.plan === 'string') planText = parsed.plan
  }
  const fenced = /```product-insight-plan-json\s*([\s\S]*?)```/u.exec(planText)?.[1]
  if (!fenced) throw new Error('Planning JSON fence unavailable')
  const plan = JSON.parse(fenced)
  const queries = plan.sourceQueries?.map(entry => entry.github) ?? []
  return { queries, valid: queries.length === plan.questions?.length
    && queries.every(entry => Array.isArray(entry) && entry.length === 2) }
}
for (const item of cases) {
  if (reparse) {
    const result = output.cases.find(entry => entry.id === item.id)
    if (!result) continue
    try {
      const parsed = githubQueries(result.response)
      result.githubQueries = parsed.queries
      result.status = parsed.valid ? 'completed' : 'invalid_queries'
      result.error = null
    } catch (error) { result.error = error instanceof Error ? error.message : String(error) }
    writeFileSync(destination, JSON.stringify(output, null, 2) + '\n')
    console.log(JSON.stringify({ id: item.id, status: result.status,
      githubQueries: result.githubQueries, error: result.error }))
    continue
  }
  const started = Date.now()
  const result = { id: item.id, status: 'failed', githubQueries: [], elapsedMs: 0, response: '', error: null }
  try {
    const response = await fetch(endpoint, { method: 'POST', dispatcher: new ProxyAgent('http://127.0.0.1:7897'),
      signal: AbortSignal.timeout(150_000), headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: output.model, stream: false, max_tokens: 6_000,
        messages: [{ role: 'system', content: system }, { role: 'user', content: item.user }] }) })
    const body = await response.text()
    if (!response.ok) throw new Error(`Model HTTP ${response.status}: ${body.slice(0, 200)}`)
    result.response = JSON.parse(body).choices?.[0]?.message?.content ?? ''
    const parsed = githubQueries(result.response)
    result.githubQueries = parsed.queries
    result.status = parsed.valid ? 'completed' : 'invalid_queries'
  } catch (error) { result.error = error instanceof Error ? error.message : String(error) }
  result.elapsedMs = Date.now() - started
  output.cases.push(result)
  writeFileSync(destination, JSON.stringify(output, null, 2) + '\n')
  console.log(JSON.stringify({ id: item.id, status: result.status, githubQueries: result.githubQueries,
    elapsedMs: result.elapsedMs, error: result.error }))
}
