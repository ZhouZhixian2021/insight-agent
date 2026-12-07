import { createCandidatePageId, type AvailableSourceSnapshot, type CandidatePage } from '@deepseek-ai/dsh-product-insight-model'
import { productCapturedMaterialKey, productMaterialAddress, productMaterialKey, withinDomain } from '@deepseek-ai/dsh-product-insight-source'
import type { ReviewedProductPage } from './page-summary.ts'

/** Admit only one hop from a captured primary page and retain all referring occurrences of a shared target. */
export class MaterialFollowUps {
  private readonly pages: CandidatePage[]
  private readonly index = new Map<string, number>()
  private followUpCount = 0

  constructor(candidates: readonly CandidatePage[], private readonly now: () => string,
    private readonly allowedHosts?: readonly string[], private readonly maximumFollowUpPages?: number) {
    this.pages = [...candidates]
    candidates.forEach((page, i) => {
      if (page.screening.status !== 'excluded') this.index.set(productCapturedMaterialKey(page.url), i)
      if (page.discoveryChannel === 'material-link') this.followUpCount++
    })
  }

  list(): readonly CandidatePage[] { return [...this.pages] }

  select(parent: CandidatePage, snapshot: AvailableSourceSnapshot, selected: ReviewedProductPage['followUpLinks'],
    schedule: (page: CandidatePage) => void): boolean {
    if (parent.discoveryChannel === 'material-link' || !selected?.length) return false
    const observed = new Map(snapshot.materialLinks?.map(link => [link.url, link]))
    let changed = false
    for (const choice of selected) {
      const link = observed.get(choice.url)
      if (!link || !choice.reason.trim()) continue
      if (this.allowedHosts && !this.allowedHosts.some(host => withinDomain(new URL(link.url).hostname, host))) continue
      const key = productMaterialKey(link.url), index = this.index.get(key)
      const via = { candidatePageId: parent.candidatePageId, url: link.url, reason: choice.reason }
      if (index !== undefined) {
        const existing = this.pages[index]
        if (!existing) throw new Error('Missing candidate page for an indexed material link')
        if (existing.candidatePageId === parent.candidatePageId || existing.followedFrom?.some(p =>
          p.candidatePageId === parent.candidatePageId && p.url === link.url)) continue
        this.pages[index] = { ...existing, followedFrom: [...existing.followedFrom ?? [], via] }
      } else {
        if (this.maximumFollowUpPages !== undefined && this.followUpCount >= this.maximumFollowUpPages) continue
        const discoveredAt = this.now()
        const target: CandidatePage = { schemaVersion: 1, candidatePageId: createCandidatePageId(),
          planId: parent.planId, productId: parent.productId, sourceType: 'other', discoveredAt,
          url: productMaterialAddress(link.url), title: link.label, questionIds: parent.questionIds,
          discoveryChannel: 'material-link', followedFrom: [via],
          screening: { status: 'selected', screenedAt: discoveredAt, reason: choice.reason } }
        this.index.set(key, this.pages.length)
        this.pages.push(target)
        this.followUpCount++
        schedule(target)
      }
      changed = true
    }
    return changed
  }
}
