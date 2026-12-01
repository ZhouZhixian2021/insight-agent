import { readFileSync, writeFileSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../../..')
const path = resolve(root, '.dsh-runtime/sessions/--D-code-insight--/session-c8b7918d-0b53-47e9-b992-ed26cf839474/session.v4.jsonl.zstd')
const bytes = readFileSync(path)
const frames = []
let offset = 0
while (offset < bytes.length) {
  const start = offset
  if (bytes.readUInt32LE(offset) !== 0xfd2fb528) throw new Error('Invalid session frame')
  offset += 4
  const descriptor = bytes[offset++]
  const sizeFlag = descriptor >>> 6
  const single = Boolean(descriptor & 32)
  const checksum = Boolean(descriptor & 4)
  const dictionary = descriptor & 3
  offset += (single ? 0 : 1) + (dictionary === 3 ? 4 : dictionary)
    + (sizeFlag === 0 ? (single ? 1 : 0) : 1 << sizeFlag)
  for (;;) {
    const header = bytes.readUIntLE(offset, 3)
    offset += 3
    offset += (header >>> 1 & 3) === 1 ? 1 : header >>> 3
    if (header & 1) break
  }
  if (checksum) offset += 4
  frames.push(zstdDecompressSync(bytes.subarray(start, offset)))
}
const events = Buffer.concat(frames).toString().trim().split('\n').map(line => JSON.parse(line))
const snapshots = events.find(event => event.type === 'product/pages-v1').data.snapshots
const requests = events.filter(event => event.type === 'product/page-summary-request-v1')
const results = new Map(events.filter(event => event.type === 'product/page-summary-result-v1')
  .map(event => [event.data.requestSeq, event]))
const textLength = new Map(events.filter(event => event.type === 'product/source-text-v1')
  .map(event => [event.data.candidatePageId, event.data.text.length]))
const jobs = snapshots.flatMap((snapshot, index) => {
  const calls = requests.filter(event => event.data.candidatePageId === snapshot.candidatePageId)
  if (!calls.length) return []
  return [{ candidateIndex: index + 1, textCharacters: textLength.get(snapshot.candidatePageId),
    durationSeconds: calls.reduce((total, event) => total + (results.get(event.seq).time - event.time) / 1000, 0),
    calls: calls.length }]
})
if (jobs.length !== 25 || jobs.some(job => !job.textCharacters || !job.durationSeconds)) {
  throw new Error('R01 page sample changed')
}

// One page occupies a text slot for its reading and review durations. This
// deliberately excludes network, image calls, model contention and checkpoint I/O.
function schedule(order, initialCapacity = 6, expansionAtSeconds = Number.POSITIVE_INFINITY) {
  let next = 0
  let time = 0
  const active = []
  while (next < order.length || active.length) {
    const capacity = time < expansionAtSeconds ? initialCapacity : 6
    while (next < order.length && active.length < capacity) active.push(time + order[next++].durationSeconds)
    const completedAt = Math.min(...active)
    time = Math.min(completedAt, time < expansionAtSeconds ? expansionAtSeconds : Number.POSITIVE_INFINITY)
    for (let i = active.length - 1; i >= 0; i--) if (active[i] <= time) active.splice(i, 1)
  }
  return Math.round(time)
}
const lengthFirst = [...jobs].sort((a, b) => b.textCharacters - a.textCharacters || a.candidateIndex - b.candidateIndex)
const oracle = [...jobs].sort((a, b) => b.durationSeconds - a.durationSeconds || a.candidateIndex - b.candidateIndex)
const result = {
  sessionId: 'session-c8b7918d-0b53-47e9-b992-ed26cf839474', samplePages: jobs.length,
  totalRecordedModelSeconds: Math.round(jobs.reduce((sum, job) => sum + job.durationSeconds, 0)),
  constantSixSlots: { originalOrderSeconds: schedule(jobs), lengthFirstSeconds: schedule(lengthFirst),
    durationOracleSeconds: schedule(oracle) },
  threeSlotsForFirst120Seconds: { originalOrderSeconds: schedule(jobs, 3, 120),
    lengthFirstSeconds: schedule(lengthFirst, 3, 120), durationOracleSeconds: schedule(oracle, 3, 120) },
  jobs,
}
writeFileSync(resolve(here, 'E09-页面调度重放.json'), JSON.stringify(result, null, 2) + '\n')
console.log(JSON.stringify({ samplePages: result.samplePages, totalRecordedModelSeconds: result.totalRecordedModelSeconds,
  constantSixSlots: result.constantSixSlots, threeSlotsForFirst120Seconds: result.threeSlotsForFirst120Seconds }))
