import type { SourceSnapshot } from '@deepseek-ai/dsh-product-insight-model'

/** Totals for this pages event only. A saved body, not a response status, confirms recovery. */
export function conferenceRetrySummary(snapshots: readonly SourceSnapshot[]) {
  const latest = new Map(snapshots.map(page => [page.candidatePageId, page]))
  let retried = 0, recovered = 0, untracked = 0
  for (const page of latest.values()) {
    if (!page.conferenceFetch) untracked++
    else if (page.conferenceFetch.retry) {
      retried++
      if (page.status === 'available') recovered++
    }
  }
  return { retried, recovered, failedAfterRetry: retried - recovered, untracked }
}
