import { expect, it } from 'vitest'
import { createCandidatePageId, createProductFailureId, createSourceSnapshotId,
  type SourceSnapshot } from '@deepseek-ai/dsh-product-insight-model'
import { conferenceRetrySummary } from '../src/conference-retries.ts'

it('counts a retry only once and requires saved text even after HTTP 200', () => {
  const saved: SourceSnapshot = { schemaVersion: 1, sourceSnapshotId: createSourceSnapshotId(),
    candidatePageId: createCandidatePageId(), observedAt: '2026-12-14T00:00:00Z',
    status: 'available', contentRef: 'saved', contentHash: 'hash' }
  const conferenceFetch = { attempts: 2, retry: { phase: 'request' as const, code: 'ECONNRESET', responseStatus: 200 } }
  const recovered = { ...saved, candidatePageId: createCandidatePageId(), conferenceFetch }
  const pages: SourceSnapshot[] = [saved, recovered, recovered,
    { ...saved, candidatePageId: createCandidatePageId(), conferenceFetch: { attempts: 2 } },
    { schemaVersion: 1, sourceSnapshotId: createSourceSnapshotId(), candidatePageId: createCandidatePageId(),
      observedAt: saved.observedAt, status: 'failed', failureId: createProductFailureId(), conferenceFetch }]
  expect(conferenceRetrySummary(JSON.parse(JSON.stringify(pages)))).toEqual({
    retried: 2, recovered: 1, failedAfterRetry: 1, untracked: 1,
  })
})
