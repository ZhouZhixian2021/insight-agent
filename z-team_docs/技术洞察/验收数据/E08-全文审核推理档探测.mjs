import { readFileSync, writeFileSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve, dirname } from 'node:path'

const requireYaml = createRequire(new URL('../../../packages/credentials/credentials-local/package.json', import.meta.url))
const yaml = requireYaml('yaml')
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const seq = Number(process.argv[2])
if (![214, 246, 228].includes(seq)) throw new Error('Expected one registered E08 request sequence')

const file = resolve(root, '.dsh-runtime/sessions/--D-code-insight--/session-c8b7918d-0b53-47e9-b992-ed26cf839474/session.v4.jsonl.zstd')
const buffer = readFileSync(file)
const parts = []
let offset = 0
while (offset < buffer.length) {
  const start = offset
  if (buffer.readUInt32LE(offset) !== 0xfd2fb528) throw new Error('Invalid session frame')
  offset += 4
  const descriptor = buffer[offset++]
  const sizeFlag = descriptor >>> 6
  const single = Boolean(descriptor & 32)
  const checksum = Boolean(descriptor & 4)
  const dict = descriptor & 3
  offset += (single ? 0 : 1) + (dict === 3 ? 4 : dict) + (sizeFlag === 0 ? (single ? 1 : 0) : 1 << sizeFlag)
  for (;;) {
    const header = buffer.readUIntLE(offset, 3)
    offset += 3
    const final = Boolean(header & 1)
    const blockType = (header >>> 1) & 3
    offset += blockType === 1 ? 1 : header >>> 3
    if (final) break
  }
  if (checksum) offset += 4
  parts.push(zstdDecompressSync(buffer.subarray(start, offset)))
}
const events = Buffer.concat(parts).toString().trim().split('\n').map(line => JSON.parse(line))
const request = events.find(event => event.seq === seq && event.type === 'product/page-summary-request-v1')
const baseline = events.find(event => event.type === 'product/page-summary-result-v1' && event.data.requestSeq === seq)
if (!request || !baseline || request.data.phase !== 'review') throw new Error('Registered request/result unavailable')

const patch = yaml.parse(readFileSync(resolve(root, '.dsh-runtime/profiles/web/cordis.patch.yml'), 'utf8'))
const provider = patch.find(entry => entry.id === 'llm-pi-ai').config.providers['wowei-gate']
const credentials = yaml.parse(readFileSync(resolve(root, '.dsh-runtime/.credentials.yaml'), 'utf8'))
const apiKey = credentials.refs?.[provider.apiKeyEnv]
if (!apiKey) throw new Error('Configured model credential unavailable')
const endpoint = new URL(provider.baseURL)
endpoint.pathname = '/v1/chat/completions'

const started = Date.now()
const output = { seq, reasoningEffort: 'high', baselineSeconds: Math.round((baseline.time - request.time) / 1000),
  inputCharacters: request.data.user.length, status: null, firstByteMs: null, firstContentMs: null,
  elapsedMs: null, usage: null, finishReason: null, error: null, text: '' }
try {
  const response = await fetch(endpoint, { method: 'POST', signal: AbortSignal.timeout(360000),
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: request.data.model, stream: true, max_tokens: request.data.maxTokens,
      reasoning_effort: 'high', stream_options: { include_usage: true },
      messages: [{ role: 'system', content: request.data.system }, { role: 'user', content: request.data.user }] }) })
  output.status = response.status
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 400)}`)
  const decoder = new TextDecoder()
  let pending = ''
  for await (const chunk of response.body) {
    output.firstByteMs ??= Date.now() - started
    pending += decoder.decode(chunk, { stream: true })
    const lines = pending.split(/\r?\n/u)
    pending = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue
      const data = line.slice(6)
      if (data === '[DONE]') continue
      const event = JSON.parse(data)
      const choice = event.choices?.[0]
      const content = choice?.delta?.content
      if (content) {
        output.firstContentMs ??= Date.now() - started
        output.text += content
      }
      output.finishReason = choice?.finish_reason ?? output.finishReason
      output.usage = event.usage ?? output.usage
    }
  }
} catch (error) {
  output.error = error instanceof Error ? `${error.message} (${error.cause?.code ?? error.name})` : String(error)
} finally {
  output.elapsedMs = Date.now() - started
  const target = resolve(dirname(fileURLToPath(import.meta.url)), `E08-high-${seq}.json`)
  writeFileSync(target, JSON.stringify(output, null, 2) + '\n')
  console.log(JSON.stringify({ seq, status: output.status, baselineSeconds: output.baselineSeconds,
    elapsedSeconds: Math.round(output.elapsedMs / 1000), firstContentSeconds: output.firstContentMs && Math.round(output.firstContentMs / 1000),
    characters: output.text.length, finishReason: output.finishReason, usage: output.usage, error: output.error }))
}
