import { readFileSync, writeFileSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'
import { resolve } from 'node:path'

const sessionId = process.argv[2]
if (!/^session-[0-9a-f-]+$/u.test(sessionId ?? '')) throw new Error('Expected session ID')
const path = resolve('.dsh-runtime/sessions/--D-code-insight--', sessionId, 'session.v4.jsonl.zstd')
const buffer = readFileSync(path)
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
const counts = Object.fromEntries([...new Set(events.map(e => e.type))].map(t => [t, events.filter(e => e.type === t).length]))
const sampleTypes = ['product/source-funnel-v1', 'product/run-settlement-v1', 'product/topic-review-result-v1',
  'product/source-text-v1', 'product/checkpoint-v1', 'product/report-v1', 'product/background-run-v1']
const samples = Object.fromEntries(sampleTypes.map(type => {
  const event = events.find(e => e.type === type)
  if (!event) return [type, null]
  if (type === 'product/report-v1') return [type, { length: event.data.markdown?.length, head: event.data.markdown?.slice(0, 350) }]
  if (type === 'product/checkpoint-v1') return [type, { stage: event.data.stage,
    discoveryKeys: Object.keys(event.data.discovery ?? {}), pagesKeys: Object.keys(event.data.pages ?? {}) }]
  return [type, event.data]
}))
const checkpoint = events.filter(e => e.type === 'product/checkpoint-v1').at(-1)?.data
const discovery = checkpoint?.discovery
const pages = checkpoint?.pages
const report = events.find(e => e.type === 'product/report-v1')?.data.markdown ?? ''
const githubAttempts = discovery?.topicSourceAttempts?.filter(a => a.source === 'github') ?? []
const githubLinks = discovery?.topicSourceLinks?.filter(l => l.source === 'github') ?? []
const githubReviews = discovery?.topicRelevanceReviews?.filter(r => r.source === 'github') ?? []
const githubReviewEvents = events.filter(e => e.type === 'product/topic-review-request-v1')
  .filter(e => /github|rv32-sky/iu.test(e.data.user ?? '')).map(e => ({ seq: e.seq, time: e.time,
    userTail: e.data.user?.slice(-1250), result: events.find(r => r.type === 'product/topic-review-result-v1' && r.data.requestSeq === e.seq)?.data.text?.slice(0, 650) }))
const githubSourceTexts = events.filter(e => e.type === 'product/source-text-v1' && /rv32-sky/iu.test(e.data.text ?? ''))
  .map(e => ({ seq: e.seq, candidatePageId: e.data.candidatePageId, chars: e.data.text.length, head: e.data.text.slice(0, 950) }))
const reportMentions = [...report.matchAll(/.{0,180}(?:rv32-sky|89\/89|depth\s*20|深度.?20|自报|独立复现).{0,220}/giu)]
  .map(m => m[0]).slice(0, 35)
const result = { sessionId, bytes: buffer.length, events: events.length, firstTime: events[0]?.time,
  lastTime: events.at(-1)?.time, types: counts, samples, detail: {
    userMessages: events.filter(e => e.type === 'user/message').map(e => JSON.stringify(e.data).slice(0, 1000)),
    stage: checkpoint?.stage, elapsedMilliseconds: checkpoint?.elapsedMilliseconds,
    discovery: { searches: discovery?.searches, attempts: githubAttempts, links: githubLinks, reviews: githubReviews,
      candidateCount: discovery?.candidates?.items?.length },
    pages: { snapshots: pages?.snapshots?.items?.filter(p => p.candidatePageId === samples['product/source-funnel-v1']?.sources?.find(s => s.source === 'github')?.pages?.[0]?.candidatePageId) },
    githubReviewEvents, githubSourceTexts, reportMentions,
  } }
const funnel = samples['product/source-funnel-v1']
const startedAt = events.find(e => e.type === 'product/background-run-v1')?.data.startedAt
const settlement = events.find(e => e.type === 'product/run-settlement-v1')
const sourceAttempts = discovery?.topicSourceAttempts ?? []
const timed = type => events.filter(event => event.type === type)
const metrics = { sessionId, question: events.filter(e => e.type === 'user/message')
  .flatMap(e => e.data.content ?? []).map(item => item.text).find(value => typeof value === 'string' && /RISC-V/u.test(value)),
  runId: funnel?.runId, status: settlement?.data.status, startedAt,
  settledAt: settlement ? new Date(settlement.time).toISOString() : null,
  durationMs: settlement && startedAt ? settlement.time - Date.parse(startedAt) : null,
  sourceFunnel: funnel?.sources.map(({ pages, skips, ...rest }) => ({ ...rest, pages: pages.filter(p => p.cited) })),
  topicAttempts: sourceAttempts.map(a => ({ source: a.source, question: a.questionId?.split(':').at(-1),
    query: a.query, requestUrl: a.source === 'arxiv' ? a.requestUrl : undefined,
    status: a.status, returnedCount: a.returnedCount, parsedCount: a.parsedCount,
    acceptedCount: a.acceptedCount, reviewStatus: a.reviewStatus, error: a.error,
    lowStars: a.githubParse?.filter(p => p.outcome === 'low_stars').length,
    acceptedGithub: a.githubParse?.filter(p => p.outcome === 'accepted').map(p => ({ name: p.fullName, stars: p.stars })) })),
  reportChars: report.length, reportMentions: reportMentions.filter(m => /89\/89|自报|独立复现|深度.?20/u.test(m)).slice(0, 8),
  timing: {
    firstCheckpointMs: timed('product/checkpoint-v1')[0]?.time - Date.parse(startedAt),
    firstTopicReviewMs: timed('product/topic-review-request-v1')[0]?.time - Date.parse(startedAt),
    lastTopicReviewMs: timed('product/topic-review-result-v1').at(-1)?.time - Date.parse(startedAt),
    firstPageReviewMs: timed('product/page-summary-request-v1')[0]?.time - Date.parse(startedAt),
    lastPageReviewMs: timed('product/page-summary-result-v1').at(-1)?.time - Date.parse(startedAt),
    synthesisRequestMs: timed('product/synthesis-request-v1')[0]?.time - Date.parse(startedAt),
    synthesisResultMs: timed('product/synthesis-result-v1')[0]?.time - Date.parse(startedAt),
    topicReviews: timed('product/topic-review-request-v1').length,
    pageReviews: timed('product/page-summary-request-v1').length,
  },
  arxiv: {
    pages: funnel?.sources.find(source => source.source === 'arxiv')?.pages,
    attempts: sourceAttempts.filter(attempt => attempt.source === 'arxiv').map(attempt => ({
      question: attempt.questionId?.split(':').at(-1), status: attempt.status,
      returnedCount: attempt.returnedCount, parsedCount: attempt.parsedCount,
      acceptedCount: attempt.acceptedCount, rejections: attempt.rejections,
    })),
    reviews: discovery?.topicRelevanceReviews?.filter(review => /arxiv\.org\/abs\//u.test(review.url)) ?? [],
    sourceTexts: events.filter(e => e.type === 'product/source-text-v1'
      && funnel?.sources.find(source => source.source === 'arxiv')?.pages.some(page => page.candidatePageId === e.data.candidatePageId))
      .map(e => ({ candidatePageId: e.data.candidatePageId, characters: e.data.text?.length,
        head: e.data.text?.slice(0, 450) })),
    reportMentions: [...report.matchAll(/.{0,140}arxiv\.org\/abs\/[\w.]+.{0,160}/gu)].map(match => match[0]).slice(0, 15),
  },
  reviewTiming: githubReviewEvents.filter(e => e.seq <= 55).map(e => ({ seq: e.seq,
    durationMs: (events.find(r => r.type === 'product/topic-review-result-v1' && r.data.requestSeq === e.seq)?.time ?? e.time) - e.time,
    judgment: e.result?.match(/"judgment":"([^"]+)"/u)?.[1] })) }
const output = JSON.stringify(process.argv[3] === 'detail' ? result.detail : process.argv[3] === 'metrics' ? metrics : result, null, 2)
if (process.argv[4]) writeFileSync(resolve(process.argv[4]), `${output}\n`)
else console.log(output)
