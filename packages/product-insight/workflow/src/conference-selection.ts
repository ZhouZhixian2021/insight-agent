import type { AvailableSourceSnapshot, CandidatePage, Product, ProductQuestion, ProductQuestionId } from '@deepseek-ai/dsh-product-insight-model'
import { questionTermHits, rankConferenceSource, relevanceSignals } from '@deepseek-ai/dsh-product-insight-source'
import { conferenceEvidenceLabels, isConferenceAgendaParagraph } from './conference-evidence.ts'
import type { ReviewedProductPage } from './page-summary.ts'
import type { MaterialFollowUps } from './material-follow-ups.ts'
import { documentNeeds, referencedDocument } from './conference-documents.ts'
import { conferenceTopics, mentionsTopic } from './conference-topics.ts'

interface Topic {
  name: string
  scheduled: boolean
  reviewed: boolean
  mentions: number
}

interface Lead {
  page: CandidatePage
  snapshot: AvailableSourceSnapshot
  choice: { url: string; reason: string }
  agenda: boolean
  ids: readonly ProductQuestionId[]
  officialAgenda?: boolean
  declared?: boolean
  order?: number
  terms?: string[]
  baseline: boolean
  topics: Topic[]
}

type ScoredLead = Lead & { ids: [ProductQuestionId]; score: number }
type SubjectLead = ScoredLead & { topics: [Topic] }

/** Rank reviewed links across parents in capture order, independent of model completion order. */
export class ConferenceSelection {
  private readonly pending: Lead[] = []
  private nextOrder = 0
  private readonly allocations = new Map<CandidatePage['candidatePageId'], ProductQuestionId>()
  private readonly scheduledTerms = new Set<string>()
  private readonly previews: SubjectLead[] = []
  private readonly related: SubjectLead[] = []
  private readonly documents: Lead[] = []
  private previewSelected = false
  private relatedSelected = false
  private readonly conflictingEdition: (url: URL, label: string) => boolean
  private readonly archive: ScoredLead[] = []
  private readonly comparisons = new Map<string, ProductQuestionId[]>()
  private readonly officialOrigin: string | undefined
  private readonly names: RegExp[]
  private readonly coverage = new Map<ProductQuestionId, { originals: number; scheduled: number }>()
  private readonly rules
  private baselineScheduled = false

  constructor(product: Product, edition: string, questions: readonly ProductQuestion[], restored: readonly CandidatePage[] = []) {
    this.previewSelected = restored.some(page => page.conferenceSupplement === 'preview')
    this.relatedSelected = restored.some(page => page.conferenceSupplement === 'related' || page.conferenceSupplement === 'documentation')
    this.baselineScheduled = restored.some(page => page.conferenceSupplement === 'baseline')
    const year = edition.match(/(?:19|20)\d{2}/u)?.[0]
    this.conflictingEdition = (url, label) => rankConferenceSource(product, { edition }, label, url, true, false).conflicting
    this.officialOrigin = product.officialUrl && URL.canParse(product.officialUrl) ? new URL(product.officialUrl).origin : undefined
    this.names = [product.name, ...product.aliases ?? []].map(name => name.trim()
      .replace(/(?:19|20)?\d{2}$/u, '').match(/[\p{L}\p{N}]+/gu) ?? [])
      .filter(parts => parts.join('').length >= 2)
      .map(parts => new RegExp('(?<![\\p{L}\\p{N}])' + parts.join('[\\s_-]*')
        + '(?=(?:19|20)\\d{2}(?!\\d)|[^\\p{L}\\p{N}]|$)', 'iu'))
    this.rules = questions.map((q) => {
      this.coverage.set(q.questionId, { originals: 0, scheduled: 0 })
      const wording = [q.text, ...q.searchQueries ?? q.searchTerms ?? []].join(' ')
      if (year) for (const prior of wording.match(/(?:19|20)\d{2}/gu) ?? []) {
        if (prior < year) {
          const ids = this.comparisons.get(prior) ?? []
          if (!ids.includes(q.questionId)) ids.push(q.questionId)
          this.comparisons.set(prior, ids)
        }
      }
      const topics = conferenceTopics(q.text).map(name => ({ name, scheduled: false, reviewed: false, mentions: 0 }))
      return { id: q.questionId, needs: documentNeeds(q.text), signals: relevanceSignals(product, wording), topics }
    })
  }

  private coverageFor(id: ProductQuestionId) {
    const item = this.coverage.get(id)
    if (!item) throw new Error('Missing coverage for approved conference question')
    return item
  }

  private distinctive(id: ProductQuestionId, term: string) {
    return !/^\d+$/u.test(term) && !this.rules.some(rule => rule.id !== id && rule.signals.questionTerms.has(term))
  }

  /** A finished fetch no longer represents pending coverage, even when reading failed. */
  releaseAllocation(id: CandidatePage['candidatePageId']) {
    const allocated = this.allocations.get(id)
    if (!allocated) return
    this.coverageFor(allocated).scheduled--
    this.allocations.delete(id)
  }

  collect(page: CandidatePage, snapshot: AvailableSourceSnapshot, note: ReviewedProductPage) {
    this.releaseAllocation(page.candidatePageId)
    if (page.conferenceSupplement === 'documentation') return
    const agenda = note.paragraphs.some(isConferenceAgendaParagraph)
    const original = note.paragraphs.filter(p => p.trimStart().startsWith(conferenceEvidenceLabels.session)).join(' ')
    const statements = original.split(/[。；\n]/u).filter(line =>
      !/没有|未提|未给|未列|未覆盖|未展开|未逐项|缺少|无法|不足以|\b(?:missing|not covered|does not mention)\b/iu.test(line))
    if (original) for (const { id, signals, topics } of this.rules) {
      for (const topic of topics) {
        if (!statements.some(line => mentionsTopic(line, topic.name))) continue
        if (mentionsTopic(page.title ?? '', topic.name)) topic.reviewed = true
        // Incidental mentions help order searches but cannot establish coverage.
        topic.mentions++
      }
      // A broad summary often mentions every question, including missing facts.
      // Count only affirmative material supported by a distinguishing term in the title.
      const titleHits = questionTermHits({ url: '', title: page.title ?? '' }, signals)
      const supported = questionTermHits({ url: '', snippet: statements.join(' ') }, signals)
      if (titleHits.some(term => supported.includes(term) && this.distinctive(id, term))) {
        this.coverageFor(id).originals++
      }
    }
    if (original && URL.canParse(page.url) && new URL(page.url).origin === this.officialOrigin) {
      for (const link of snapshot.materialLinks ?? []) {
        const ids = this.rules.filter(rule => rule.needs.some(need => need.document.test(link.label))).map(rule => rule.id)
        if (!ids.length || !referencedDocument(link.label, link.url, original)
          || this.conflictingEdition(new URL(link.url), link.label)) continue
        this.documents.push({ page, snapshot, agenda, ids, topics: [], baseline: false,
          choice: { url: link.url, reason: '核对讲稿直接引用的配套文档，仅作背景资料：' + link.label } })
      }
    }
    if (agenda || original) {
      this.collectArchive(page, snapshot, agenda)
      this.collectSupplements(page, snapshot, agenda, note)
    }
    if (page.discoveryChannel === 'material-link' && !agenda) return
    const labels = new Map(snapshot.materialLinks?.map(link => [link.url, link.label]))
    for (const choice of note.followUpLinks ?? []) {
      const title = labels.get(choice.url)
      if (title === undefined) continue
      if (!URL.canParse(choice.url)) continue
      const address = new URL(choice.url)
      // Calendar downloads carry reminders, not readable talk material.
      if (/\.ics$/iu.test(address.pathname)) continue
      const prior = [...this.comparisons].find(([year]) =>
        new RegExp('(?<![0-9])' + year + '(?![0-9])', 'u').test(title + ' ' + address.pathname))
      const scores = this.rules.map(({ id, signals, topics }) => {
        const matches = topics.filter(topic => mentionsTopic(title, topic.name))
        const confirmed = matches.filter(topic => mentionsTopic(choice.reason, topic.name))
        const hits = questionTermHits({ url: '', title, snippet: choice.reason }, signals)
        const specific = hits.some(term =>
          !/^(?:[\d.]+|new|platforms?|updates?|versions?|sessions?|videos?|features?|changes?|平台|版本|更新|变化|本届|大会|会议|视频|场次|议程)$/iu.test(term))
        return { id, matches, specificity: confirmed.length ? 1 + confirmed.length : Number(specific || matches.length > 0),
          hits: hits.length }
      })
      // A title and reading purpose naming the same approved subject outrank generic token counts.
      const specificity = Math.max(0, ...scores.map(row => row.specificity))
      const eligible = scores.some(row => row.matches.length) ? scores.filter(row => row.specificity === specificity) : scores
      const best = Math.max(0, ...eligible.map(row => row.hits))
      const winners = eligible.filter(row => (row.matches.length || best) && row.hits === best)
      // Older reviews used a leading Q1/Q2 marker. Never infer a reference from prose or a URL.
      const prefix = choice.reason.match(/^(Q[1-9]\d*(?:\/Q[1-9]\d*)*)(?=\s|[:：])/u)?.[1]
      const refs = choice.questionRefs ?? prefix?.split('/')
      const declared = this.rules.filter((_, i) => refs?.includes('Q' + (i + 1)))
      const assigned = declared.length ? declared : winners
      const ids = prior ? prior[1] : assigned.map(row => row.id)
      const terms = declared.flatMap(rule => questionTermHits({ url: '', title }, rule.signals)
        .filter(term => this.distinctive(rule.id, term)))
      const officialAgenda = agenda && address.origin === this.officialOrigin && URL.canParse(page.url)
        && new URL(page.url).origin === this.officialOrigin
      this.pending.push({ page, snapshot, choice, agenda, ids, baseline: !!prior,
        order: this.nextOrder++, terms, officialAgenda, declared: declared.length > 0,
        topics: prior ? [] : scores.filter(row => ids.includes(row.id)).flatMap(row => row.matches) })
    }
  }

  /** Use the existing recovery opportunity for a subject without a dedicated review or pending talk. */
  searchGap(remaining: number) {
    if (remaining <= Number(this.comparisons.size > 0 && !this.baselineScheduled)) return
    const pending = new Set(this.pending.flatMap(lead => lead.topics))
    const gaps = this.rules.flatMap(({ id, topics }) => topics
      .filter(topic => !topic.reviewed && !topic.scheduled && !pending.has(topic))
      .map(topic => ({ questionId: id, name: topic.name, mentions: topic.mentions })))
    return gaps.sort((a, b) => a.mentions - b.mentions)[0]
  }

  /** Use the existing related slot. Never displace the approved comparison or the first talk. */
  documentGap(remaining: number) {
    if (this.relatedSelected || remaining <= Number(this.comparisons.size > 0 && !this.baselineScheduled)) return
    return this.rules.flatMap(({ id, needs }) => {
      const { originals, scheduled } = this.coverageFor(id)
      const first = needs[0]
      return first && !originals && !scheduled
        ? [{ questionId: id, name: first.name, mentions: 0 }] : []
    })[0]
  }

  get expectsDocument() {
    return this.rules.some(rule => rule.needs.length) && this.pending.some(lead => lead.officialAgenda)
  }

  fillDocument(pool: MaterialFollowUps, schedule: (page: CandidatePage) => void) {
    if (this.relatedSelected || pool.remaining <= Number(this.comparisons.size > 0 && !this.baselineScheduled)) return false
    const count = (lead: Lead) => Math.min(...lead.ids.map(id => this.coverageFor(id).originals))
    for (const lead of this.documents.sort((a, b) => count(a) - count(b))) {
      if (pool.hasMaterial(lead.choice.url)) continue
      if (pool.select(lead.page, lead.snapshot, [lead.choice], (page) => {
        this.relatedSelected = true
        schedule(page)
      }, false, lead.ids, 'documentation')) return true
    }
    return false
  }

  /** Pre-read bounded directory metadata locally. No fan-out requests or evidence from tags. */
  private collectSupplements(page: CandidatePage, snapshot: AvailableSourceSnapshot, agenda: boolean, note: ReviewedProductPage) {
    if (!this.officialOrigin || !URL.canParse(page.url) || new URL(page.url).origin !== this.officialOrigin) return
    const recommended = new Map(note.conferenceRelatedLinks?.map(item => [item.url, item.reason]))
    for (const link of snapshot.materialLinks ?? []) {
      const preview = agenda && link.conferencePreview
      const reason = recommended.get(link.url)
      if ((!preview && !reason) || !URL.canParse(link.url)) continue
      const url = new URL(link.url)
      if (url.origin !== this.officialOrigin || url.username || url.password || url.searchParams.has('time')
        || /\.(?:ics|zip|mp4|mp3|jpg|png)\/?$/iu.test(url.pathname)) continue
      if (this.conflictingEdition(url, link.label)) continue
      for (const { id, topics } of this.rules) for (const topic of topics) {
        const title = mentionsTopic(link.label, topic.name)
        const description = preview && mentionsTopic(preview.description ?? '', topic.name)
        const keyword = preview && mentionsTopic(preview.keywords ?? '', topic.name)
        if (!title && !description && !keyword) continue
        const score = (title ? 4 : 0) + (description ? 3 : 0) + (keyword ? 1 : 0)
          + Number(!!preview && mentionsTopic(preview.platform ?? '', topic.name))
        const choice = { url: link.url, reason: reason ?? '目录预读命中 ' + topic.name + '，需核对本届场次原文。' }
        const bucket = preview ? this.previews : this.related
        bucket.push({ page, snapshot, agenda, ids: [id], topics: [topic], score, choice, baseline: false })
      }
    }
  }

  private allocate(page: CandidatePage, id: ProductQuestionId) {
    this.coverageFor(id).scheduled++
    this.allocations.set(page.candidatePageId, id)
  }

  /** Fill at most one slot per source type. Leave the approved comparison slot untouched. */
  fillSubject(pool: MaterialFollowUps, schedule: (page: CandidatePage) => void, related = false): boolean {
    if (related ? this.relatedSelected : this.previewSelected) return false
    const reserve = Number(this.comparisons.size > 0 && !this.baselineScheduled)
    if (pool.remaining <= reserve) return false
    const bucket = related ? this.related : this.previews
    const gap = related ? undefined : this.searchGap(pool.remaining)
    const pending = new Set(this.pending.flatMap(lead => lead.topics))
    const ordered = bucket.filter((lead) => {
      const topic = lead.topics[0]
      return !topic.reviewed && !pending.has(topic) && !pool.hasMaterial(lead.choice.url)
        && (related || (gap?.questionId === lead.ids[0] && topic.name === gap?.name))
    }).sort((a, b) => a.topics[0].mentions - b.topics[0].mentions || b.score - a.score)
    for (const lead of ordered) {
      const added = pool.select(lead.page, lead.snapshot, [lead.choice], (page) => {
        if (related) this.relatedSelected = true
        else this.previewSelected = true
        lead.topics[0].scheduled = true
        this.allocate(page, lead.ids[0])
        schedule(page)
      }, lead.agenda, lead.ids, related ? 'related' : 'preview')
      if (added) return true
    }
    return false
  }

  private collectArchive(page: CandidatePage, snapshot: AvailableSourceSnapshot, agenda: boolean) {
    if (!this.comparisons.size || this.baselineScheduled || !this.officialOrigin
      || !URL.canParse(page.url) || new URL(page.url).origin !== this.officialOrigin) return
    for (const link of snapshot.materialLinks ?? []) {
      if (!URL.canParse(link.url)) continue
      const address = new URL(link.url)
      if (address.origin !== this.officialOrigin || address.username || address.password
        || /\.(?:ics|zip|mp4|mp3|jpg|png)\/?$/iu.test(address.pathname)) continue
      let path: string
      try { path = decodeURIComponent(address.pathname) } catch { continue }
      const years = new Set((path + ' ' + link.label).match(/(?<!\d)(?:19|20)\d{2}(?!\d)/gu))
      const year = [...years][0]
      if (!year || years.size !== 1 || !path.match(/(?<!\d)(?:19|20)\d{2}(?!\d)/gu)?.includes(year)) continue
      const ids = this.comparisons.get(year)
      if (!ids) continue
      if (!this.names.some(name => name.test(path) || name.test(link.label))) continue
      for (const { id, signals } of this.rules) {
        if (!ids.includes(id)) continue
        const hits = questionTermHits({ url: '', title: link.label }, signals).filter(term =>
          !/^(?:\d+|vs|new|features?|changes?|conference|videos?|sessions?|talks?|agenda|compare|comparison)$/iu.test(term)
          && !/^(?:本届|往届|视频|大会|会议|议程|对比|相比|变化|演讲)$/iu.test(term)
          && !this.names.some(name => name.test(term)))
        if (!hits.length) continue
        this.archive.push({ page, snapshot, agenda, ids: [id], baseline: true, topics: [], score: hits.length,
          choice: { url: link.url, reason: '官网往届材料，核对 ' + year + ' 年的比较议题：' + hits.join('、') } })
      }
    }
  }

  flush(pool: MaterialFollowUps, schedule: (page: CandidatePage) => void, final = false) {
    let changed = this.fillSubject(pool, schedule)
    const count = (id: ProductQuestionId) => {
      const item = this.coverageFor(id)
      return item.originals + item.scheduled
    }
    const priority = (lead: Lead) => {
      if (lead.baseline && !this.baselineScheduled) return -1
      if (!lead.ids.length) return Number.MAX_SAFE_INTEGER
      return Math.min(...lead.ids.map(count)) + (lead.ids.length > 1 && !lead.terms?.length ? 0.5 : 0)
    }
    // Only use raw official links after every reviewed recommendation has had a chance.
    if (final && !this.baselineScheduled && !this.pending.some(lead => lead.baseline)) {
      for (const lead of this.archive.sort((a, b) => b.score - a.score)) {
        if (this.baselineScheduled || pool.remaining <= 0) break
        const added = pool.select(lead.page, lead.snapshot, [lead.choice], (page) => {
          this.baselineScheduled = true
          this.allocate(page, lead.ids[0])
          schedule(page)
        }, lead.agenda, lead.ids, 'baseline')
        changed ||= added
      }
      this.archive.length = 0
    }
    if (final && (this.fillDocument(pool, schedule) || this.fillSubject(pool, schedule, true))) changed = true
    const newTopic = (lead: Lead) => Number(lead.topics.some(t => !t.scheduled && !t.reviewed))
    const reserveRelated = !final && !this.relatedSelected && this.officialOrigin !== undefined
      && (this.documents.length > 0 || this.related.length > 0 || this.expectsDocument
        || this.pending.some(lead => lead.agenda) && !!this.searchGap(pool.remaining))
    // Give each uncovered question a first opportunity, then prefer reviewed official sessions.
    const fresh = (lead: Lead) => lead.terms?.filter(term => !this.scheduledTerms.has(term)).length ?? 0
    const tier = (lead: Lead) => lead.baseline && !this.baselineScheduled ? -1
      : !lead.ids.length ? 4 : priority(lead) < 1 ? 0
        : lead.officialAgenda ? (lead.declared ? 1 : 2) : 3
    while (this.pending.length) {
      this.pending.sort((a, b) => tier(a) - tier(b) || Number(!!b.officialAgenda) - Number(!!a.officialAgenda)
        || priority(a) - priority(b) || Number(!!b.declared) - Number(!!a.declared) || Number(b.agenda) - Number(a.agenda)
        || newTopic(b) - newTopic(a) || fresh(b) - fresh(a) || (a.order ?? 0) - (b.order ?? 0))
      const lead = this.pending[0]
      if (!lead) break
      if (!final && !lead.baseline && pool.remaining <= Number(reserveRelated)
        + Number(this.comparisons.size > 0 && !this.baselineScheduled)) break
      this.pending.shift()
      const added = pool.select(lead.page, lead.snapshot, [lead.choice], (page) => {
        if (lead.baseline) this.baselineScheduled = true
        for (const term of lead.terms ?? []) this.scheduledTerms.add(term)
        for (const topic of lead.topics) topic.scheduled = true
        const id = lead.ids.toSorted((a, b) => count(a) - count(b))[0]
        if (id) this.allocate(page, id)
        schedule(page)
      }, lead.agenda, lead.ids, lead.baseline ? 'baseline' : undefined)
      changed ||= added
    }
    return changed
  }
}
