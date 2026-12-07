import { describe, expect, it } from 'vitest'
import { createCandidatePageId, createProductId, createProductPlanId, createProductQuestionId, createSourceSnapshotId,
  type AvailableSourceSnapshot, type CandidatePage } from '@deepseek-ai/dsh-product-insight-model'
import { MaterialFollowUps } from '../src/material-follow-ups.ts'

describe('technical material follow-up budget', () => {
  it('caps new reads while retaining references to an already selected page', () => {
    const now = () => '2026-12-06T00:00:00Z'
    const parent: CandidatePage = { schemaVersion: 1, candidatePageId: createCandidatePageId(),
      planId: createProductPlanId(), productId: createProductId(), sourceType: 'other',
      discoveredAt: now(), url: 'https://example.org/overview', title: 'Overview',
      questionIds: [createProductQuestionId()], discoveryChannel: 'web-search',
      screening: { status: 'selected', screenedAt: now(), reason: 'Relevant' } }
    const snapshot: AvailableSourceSnapshot = { schemaVersion: 1, sourceSnapshotId: createSourceSnapshotId(),
      candidatePageId: parent.candidatePageId, observedAt: now(), status: 'available',
      contentRef: 'saved-parent', contentHash: 'sha256:parent', materialLinks: [
        { kind: 'paper', url: 'https://papers.example.org/one', label: 'First paper', context: 'First reference' },
        { kind: 'paper', url: 'https://papers.example.org/two', label: 'Second paper', context: 'Second reference' },
      ] }
    const scheduled: CandidatePage[] = []
    const pool = new MaterialFollowUps([parent], now, undefined, 1)
    expect(pool.select(parent, snapshot, [
      { url: snapshot.materialLinks![0]!.url, reason: 'Evidence' },
      { url: snapshot.materialLinks![1]!.url, reason: 'Evidence' },
    ], page => scheduled.push(page))).toBe(true)
    expect(scheduled.map(page => page.url)).toEqual(['https://papers.example.org/one'])
    expect(pool.list().filter(page => page.discoveryChannel === 'material-link')).toHaveLength(1)
  })
})
