import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import { expect, it } from 'vitest'
import { runApprovedProductInvestigation, type ProductInvestigationAdapters } from '../src/index.ts'

const entry = 'https://events.example.com/'
const directory = entry + 'videos/sysf2025/'
let nextSession = 0
const run = async (scope: object, intro: string, options: { edition?: string; label?: string; time?: string; empty?: boolean } = {}) => {
  const edition = options.edition ?? '2025'
  const payload = { schemaVersion: 2, product: { name: 'Systems Forum', developer: 'Example Inc.（示例公司）', aliases: ['SYSF'] },
    conference: { edition }, questions: ['本届有哪些演讲？', '会议有哪些技术主题？'], scope: '全届会议议程与代表性场次',
    searchQueries: [['Systems Forum ' + edition + ' talks'], ['Systems Forum ' + edition + ' tracks']] }
  const markdown = [intro, '```product-insight-plan-json', JSON.stringify(payload), '```'].join('\n')
  const events = [
    { type: 'tool/call', time: 1, data: { name: 'exit_plan_mode', callId: 'review', arguments: JSON.stringify({ plan: markdown }) } },
    { type: 'tool/result', time: 2, data: { message: { toolCallId: 'review', isError: false }, meta: { approved: true } } },
  ] as SessionEvent[]
  const probes: string[] = []
  const adapters: ProductInvestigationAdapters = {
    conferenceNavigationScope: scope, now: () => options.time ?? '2026-12-16T00:00:00Z',
    officialFeed: async (url) => {
      probes.push(url)
      return { links: options.empty ? [] : [{ url: directory, title: 'Systems Forum 2025 videos' }], notes: [] }
    },
    web: { search: async () => ({ sources: [], truncated: false }),
      fetch: async ({ url }) => ({ url, statusCode: 200, truncated: false,
        body: { kind: 'text', content: 'Systems Forum 2025 official programme. Talks about storage and compilers.' } }) },
    saveText: async (_page, text) => text, readText: async ref => ref,
    summarizePage: async (page, snapshot) => ({ candidatePageId: page.candidatePageId, contentHash: snapshot.contentHash,
      sourceSnapshotId: snapshot.sourceSnapshotId, paragraphs: [(options.label ?? '【本届议程】') + 'Systems Forum 2025'] }),
    proposeEvidence: async () => [], reviewEvidence: async () => [], compareClaim: async () => [],
    savePages: async () => {}, saveClaims: async () => {}, saveEvidence: async () => {}, saveVerification: async () => {},
    saveCheckpoint: async () => {}, saveReport: async () => 'fixture:report',
  }
  const result = await runApprovedProductInvestigation({ sessionId: `conference-navigation-${++nextSession}`, events, maxResultsPerQuery: 5,
    extractionMethod: { name: 'test', version: '1' } }, adapters)
  return { probes, result }
}

it('rechecks the reviewed programme origin across sessions without sharing evidence or crossing editions', async () => {
  const scope = {}
  const initial = await run(scope, '官方议程可在 events.example.com 查找')
  expect(initial.probes).toEqual([entry])
  expect(initial.result.pageSummaries).toHaveLength(1)
  expect((await run({}, '复盘')).probes).toEqual([])
  expect((await run(scope, '复盘', { edition: '2026' })).probes).toEqual([])
  const reused = await run(scope, '复盘', { empty: true })
  expect(reused.probes).toEqual([entry])
  expect(reused.result.delivery.status).toBe('blocked')
  expect((await run(scope, '复盘')).probes).toEqual([])
})

it('does not retain background pages or expired agenda hints', async () => {
  const scope = {}
  await run(scope, '官方议程 events.example.com', { label: '【其他材料】' })
  expect((await run(scope, '复盘')).probes).toEqual([])
  await run(scope, '官方议程 events.example.com')
  expect((await run(scope, '复盘', { time: '2026-12-17T01:00:00Z' })).probes).toEqual([])
})
