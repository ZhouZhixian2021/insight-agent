import { createCandidatePageId, type AvailableSourceSnapshot, type CandidatePage, type Product, type ProductQuestion } from '@deepseek-ai/dsh-product-insight-model'
import { conferenceMaterialKey, productCapturedMaterialKey, productMaterialAddress, productMaterialKey, questionTermHits, relevanceSignals, withinDomain } from '@deepseek-ai/dsh-product-insight-source'
import type { ReviewedProductPage } from './page-summary.ts'

/** Collect distinct linked materials and retain every captured page that referred to them. */
export class MaterialFollowUps {
  private readonly pages: CandidatePage[]
  private readonly firstRound: Set<CandidatePage['candidatePageId']>
  private readonly index = new Map<string, number>()
  private followUpCount = 0

  constructor(candidates: readonly CandidatePage[], private readonly now: () => string,
    private readonly allowedHosts?: readonly string[], private readonly maximumFollowUpPages?: number,
    private readonly conference = false,
    private readonly conferenceQuestions?: { product: Product; questions: readonly ProductQuestion[] }) {
    this.pages = [...candidates]
    this.firstRound = new Set(candidates.filter(page => page.discoveryChannel !== 'material-link'
      && page.screening.status !== 'excluded').map(page => page.candidatePageId))
    candidates.forEach((page, i) => {
      if (page.screening.status !== 'excluded') this.index.set(this.materialKey(page.url, true), i)
      if (page.discoveryChannel === 'material-link'
        || this.conference && page.discoveryChannel?.endsWith(':conference-gap')) this.followUpCount++
    })
  }

  list(): readonly CandidatePage[] { return [...this.pages] }

  get remaining() { return (this.maximumFollowUpPages ?? Infinity) - this.followUpCount }

  hasMaterial(url: string): boolean { return this.index.has(this.materialKey(url)) }

  private materialKey(raw: string, captured = false): string {
    const key = captured ? productCapturedMaterialKey(raw) : productMaterialKey(raw)
    return this.conference ? conferenceMaterialKey(key) : key
  }

  addCandidates(candidates: readonly CandidatePage[], schedule: (page: CandidatePage) => void): void {
    const known = new Set(this.pages.map(page => page.candidatePageId))
    for (const page of candidates) {
      if (known.has(page.candidatePageId)) continue
      if (this.conference && page.discoveryChannel?.endsWith(':conference-gap')) {
        if (this.remaining <= 0 || this.index.has(this.materialKey(page.url))) continue
        this.followUpCount++
      }
      known.add(page.candidatePageId)
      this.index.set(this.materialKey(page.url, true), this.pages.length)
      this.pages.push(page)
      this.firstRound.add(page.candidatePageId)
      schedule(page)
    }
  }

  isFirstFollowUp(page: CandidatePage): boolean {
    return page.discoveryChannel === 'material-link'
      && page.followedFrom?.some(ref => this.firstRound.has(ref.candidatePageId)) === true
  }

  /** A directory's search question is not necessarily the question addressed by each linked session. */
  private linkQuestionIds(parent: CandidatePage, label: string, reason: string): CandidatePage['questionIds'] {
    if (!this.conferenceQuestions) return parent.questionIds
    const { product, questions } = this.conferenceQuestions
    const candidate = { url: '', title: label, snippet: reason }
    const scored = questions.map(question => ({ id: question.questionId,
      hits: questionTermHits(candidate, relevanceSignals(product,
        [question.text, ...question.searchQueries ?? question.searchTerms ?? []].join(' '))).length }))
    const best = Math.max(0, ...scored.map(item => item.hits))
    return best > 0 ? scored.filter(item => item.hits === best).map(item => item.id) : parent.questionIds
  }

  select(parent: CandidatePage, snapshot: AvailableSourceSnapshot, selected: ReviewedProductPage['followUpLinks'],
    schedule: (page: CandidatePage) => void, reviewedAgenda = false, ids?: CandidatePage['questionIds'],
    conferenceSupplement?: CandidatePage['conferenceSupplement']): boolean {
    const mayContinue = reviewedAgenda || (this.conference && conferenceSupplement)
    if (!selected?.length || (parent.discoveryChannel === 'material-link' && !(mayContinue && this.isFirstFollowUp(parent)))) return false
    const observed = new Map(snapshot.materialLinks?.map(link => [link.url, link]))
    let changed = false
    for (const choice of selected) {
      const link = observed.get(choice.url)
      if (!link || !choice.reason.trim()) continue
      if (this.allowedHosts && !this.allowedHosts.some(host => withinDomain(new URL(link.url).hostname, host))) continue
      const key = this.materialKey(link.url), index = this.index.get(key)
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
          url: productMaterialAddress(link.url), title: link.label,
          questionIds: ids?.length ? ids : this.linkQuestionIds(parent, link.label, choice.reason),
          discoveryChannel: 'material-link', followedFrom: [via],
          ...(this.conference && conferenceSupplement && { conferenceSupplement }),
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
