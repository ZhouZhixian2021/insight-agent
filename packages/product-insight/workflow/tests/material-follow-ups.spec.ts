import { describe, expect, it } from 'vitest'
import { createCandidatePageId, createProductId, createProductPlanId, createProductQuestionId, createSourceSnapshotId,
  type AvailableSourceSnapshot, type CandidatePage } from '@deepseek-ai/dsh-product-insight-model'
import { MaterialFollowUps } from '../src/material-follow-ups.ts'
import { ConferenceSelection } from '../src/conference-selection.ts'
import { conferenceTopics, mentionsTopic } from '../src/conference-topics.ts'

describe('conference question subjects', () => {
  it.each([true, false])('balances approved recommendations and preserves shared ownership (structured: %s)', (structured) => {
    const now = () => '2026-12-15T00:00:00Z'
    const product = { schemaVersion: 1 as const, productId: createProductId(), name: 'Systems Forum',
      developer: 'Example', officialUrl: 'https://forum.example/' }
    const a = createProductQuestionId(), b = createProductQuestionId()
    const questions = [{ questionId: a, text: 'compiler performance' }, { questionId: b, text: 'migration limits' }]
    const parent: CandidatePage = { schemaVersion: 1, candidatePageId: createCandidatePageId(), planId: createProductPlanId(),
      productId: product.productId, sourceType: 'other', discoveredAt: now(), url: product.officialUrl,
      questionIds: [a], screening: { status: 'selected', screenedAt: now(), reason: 'agenda' } }
    const links = ['compiler performance', 'compiler', 'compiler demo', 'overview'].map((label, i) => ({
      kind: 'document' as const, url: parent.url + i, label, context: '',
    }))
    const snapshot: AvailableSourceSnapshot = { schemaVersion: 1, sourceSnapshotId: createSourceSnapshotId(),
      candidatePageId: parent.candidatePageId, observedAt: now(), status: 'available', contentRef: 'agenda',
      contentHash: 'hash', materialLinks: links }
    const selection = new ConferenceSelection(product, '2025', questions)
    selection.collect(parent, snapshot, { ...snapshot, paragraphs: ['【本届议程】总览'],
      followUpLinks: links.map((link, i) => {
        const refs = ['Q1', 'Q1', 'Q2', 'Q1/Q2'][i]!
        return { url: link.url, ...(structured ? { questionRefs: refs.split('/'), reason: 'Q1 compiler' }
          : { reason: refs + ' compiler' }) }
      }) })
    const pool = new MaterialFollowUps([parent], now, undefined, 3, true)
    const selected: CandidatePage[] = []
    selection.flush(pool, page => selected.push(page), true)
    expect(selected.slice(0, 2).map(p => p.questionIds)).toEqual([[a], [b]])
    expect(selected[1]?.title).toBe('compiler demo')
    expect(pool.remaining).toBe(0)
    const all = new ConferenceSelection(product, '2025', questions)
    all.collect(parent, snapshot, { ...snapshot, paragraphs: ['【本届议程】总览'],
      followUpLinks: [{ url: links[3]!.url, reason: 'Q1/Q2 shared' }] })
    const shared: CandidatePage[] = []
    all.flush(new MaterialFollowUps([parent], now, undefined, 1, true), page => shared.push(page), true)
    expect(shared.map(page => page.questionIds)).toEqual([[a, b]])
  })

  it('reserves the first opportunity for a missing question, then prefers the official agenda over commentary', () => {
    const now = () => '2026-12-15T00:00:00Z'
    const product = { schemaVersion: 1 as const, productId: createProductId(), name: 'Systems Forum',
      developer: 'Example', officialUrl: 'https://forum.example/' }
    const questions = ['Compiler features', 'Storage migration'].map(text => ({ text, questionId: createProductQuestionId() }))
    const parent: CandidatePage = { schemaVersion: 1, candidatePageId: createCandidatePageId(), planId: createProductPlanId(),
      productId: product.productId, sourceType: 'other', discoveredAt: now(), url: product.officialUrl, title: 'Compiler',
      questionIds: questions.map(q => q.questionId), screening: { status: 'selected', screenedAt: now(), reason: 'agenda' } }
    const links = ['https://news.example/comment', 'https://forum.example/compiler', 'https://news.example/storage']
      .map(url => ({ kind: 'document' as const, url, label: url.split('/').at(-1)!, context: '' }))
    const snapshot: AvailableSourceSnapshot = { schemaVersion: 1, sourceSnapshotId: createSourceSnapshotId(),
      candidatePageId: parent.candidatePageId, observedAt: now(), status: 'available', contentRef: 'agenda',
      contentHash: 'hash', materialLinks: links }
    const selection = new ConferenceSelection(product, '2025', questions)
    selection.collect(parent, snapshot, { ...snapshot, paragraphs: ['【本届议程】总览',
      '【本届原始材料】Compiler features。未提 Storage migration。'],
    followUpLinks: links.map((link, i) => ({ url: link.url, reason: i === 2 ? 'Q2 migration' : 'Q1 features' })) })
    const selected: CandidatePage[] = []
    selection.flush(new MaterialFollowUps([parent], now, undefined, 2, true), page => selected.push(page), true)
    expect(selected.map(p => p.title)).toEqual(['storage', 'compiler'])
    // A failed read must not make the next batch treat storage as covered.
    selection.releaseAllocation(selected[0]!.candidatePageId)
    const next = links.map(link => ({ ...link, url: link.url + '/next' }))
    const second = { ...snapshot, materialLinks: next }
    selection.collect(parent, second, { ...second, paragraphs: ['【本届议程】第二分会场'],
      followUpLinks: next.map((link, i) => ({ url: link.url, reason: i === 2 ? 'Q2 migration' : 'Q1 features' })) })
    const remaining = new MaterialFollowUps([parent, ...selected], now, undefined, 3, true)
    selection.flush(remaining, page => selected.push(page), true)
    expect(selected[2]?.title).toBe('storage')
  })

  it.each([true, false])('uses a local description before search and releases unused related slots (match: %s)', (match) => {
    const now = () => '2026-12-14T00:00:00Z'
    const product = { schemaVersion: 1 as const, productId: createProductId(), name: 'Systems Forum',
      developer: 'Example', officialUrl: 'https://forum.example/' }
    const id = createProductQuestionId()
    const questions = [{ questionId: id, text: 'Alpha、Beta、Gamma 各有哪些专场？' }]
    const parent: CandidatePage = { schemaVersion: 1, candidatePageId: createCandidatePageId(), planId: createProductPlanId(),
      productId: product.productId, sourceType: 'other', discoveredAt: now(), url: product.officialUrl + '2025/',
      questionIds: [id], screening: { status: 'selected', screenedAt: now(), reason: 'agenda' } }
    const link = (path: string, label: string) => ({ kind: 'document' as const, url: new URL(path, parent.url).href, label, context: '' })
    const agenda = [link('1', 'Alpha introduction'), link('2', 'Alpha examples')]
    const snap = (page: CandidatePage, materialLinks: AvailableSourceSnapshot['materialLinks']): AvailableSourceSnapshot => ({
      schemaVersion: 1, sourceSnapshotId: createSourceSnapshotId(), candidatePageId: page.candidatePageId, observedAt: now(),
      status: 'available', contentRef: 'page', contentHash: 'sha256:page', materialLinks: materialLinks ?? [],
    })
    const directory = snap(parent, [...agenda, { ...link('3', 'All platforms'), conferencePreview: { platform: 'Beta' } },
      { ...link('4', 'Graphics'), conferencePreview: { description: 'New renderer on Beta' } }])
    const pool = new MaterialFollowUps([parent], now, undefined, 3, true)
    const selection = new ConferenceSelection(product, '2025', questions)
    selection.collect(parent, directory, { ...directory, paragraphs: ['【本届议程】专题'],
      followUpLinks: agenda.map(l => ({ url: l.url, reason: l.label })) })
    const scheduled: CandidatePage[] = []
    const schedule = (page: CandidatePage) => { scheduled.push(page) }
    expect(selection.fillSubject(pool, schedule)).toBe(true)
    selection.flush(pool, schedule)
    expect(scheduled.map(c => c.title)).toEqual(['Graphics', 'Alpha introduction'])
    const talk = scheduled[1]!
    const refs = [link('https://external.example/x', 'Gamma'), link('/2024/old', 'Gamma'),
      link('5', match ? 'Gamma reference' : 'Other')]
    const detail = snap(talk, refs)
    selection.collect(talk, detail, { ...detail, paragraphs: ['【本届原始材料】Alpha 实现'],
      conferenceRelatedLinks: refs.map(l => ({ url: l.url, reason: l.label })) })
    selection.flush(pool, schedule)
    selection.flush(pool, schedule, true)
    expect(scheduled[2]?.title).toBe(match ? 'Gamma reference' : 'Alpha examples')
    expect(pool.remaining).toBe(0)
    expect(scheduled[0]?.conferenceSupplement).toBe('preview')
    expect(scheduled[2]?.conferenceSupplement).toBe(match ? 'related' : undefined)
  })

  it('extracts explicit lists across languages and respects token boundaries', () => {
    expect(conferenceTopics('比较存储、网络和计算的改进？')).toEqual(['存储', '网络', '计算'])
    expect(conferenceTopics('Compare Rust, Go, and Java.')).toEqual(['Rust', 'Go', 'Java'])
    expect(conferenceTopics('在 Alpha/Beta、Gamma 中的差别')).toEqual(['Alpha', 'Beta', 'Gamma'])
    expect(conferenceTopics('2024、2025 年有哪些变化？')).toEqual([])
    expect(mentionsTopic('JavaScript', 'Java')).toBe(false)
    expect(mentionsTopic('开发 JAVA 应用', 'Java')).toBe(true)
    expect(mentionsTopic('C++ compiler', 'C++')).toBe(true)
  })

  it('keeps distinct named subjects ahead of repeats despite generic recommendation terms', () => {
    const now = () => '2026-12-14T00:00:00Z'
    const product = { schemaVersion: 1 as const, productId: createProductId(), name: 'Systems Forum', developer: 'Example' }
    const overview = createProductQuestionId(), platforms = createProductQuestionId()
    const selection = new ConferenceSelection(product, '2025', [
      { questionId: overview, text: 'Platform versions updates 26', searchQueries: ['Gamma and Delta'] },
      { questionId: platforms, text: 'Alpha、Beta、Gamma 各有哪些场次？' },
    ])
    const parent: CandidatePage = { schemaVersion: 1, candidatePageId: createCandidatePageId(), planId: createProductPlanId(),
      productId: product.productId, sourceType: 'other', discoveredAt: now(), url: 'https://events.example/2025',
      questionIds: [overview], screening: { status: 'selected', screenedAt: now(), reason: 'directory' } }
    const links = ['Alpha basics', 'Alpha advanced', 'Beta 26', 'Gamma 26'].map((label, i) => ({
      kind: 'paper' as const, url: parent.url + '/' + i, label, context: '',
    }))
    const snapshot: AvailableSourceSnapshot = { schemaVersion: 1, sourceSnapshotId: createSourceSnapshotId(),
      candidatePageId: parent.candidatePageId, observedAt: now(), status: 'available', contentRef: 'index',
      contentHash: 'sha256:index', materialLinks: links }
    selection.collect(parent, snapshot, { ...snapshot, paragraphs: ['【本届议程】总览'],
      followUpLinks: links.map(link => ({ url: link.url, reason: 'Platform versions updates 26 '
        + (link.label.startsWith('Beta') ? '' : link.label) })) })
    const pool = new MaterialFollowUps([parent], now, undefined, 3, true)
    const selected: CandidatePage[] = []
    selection.flush(pool, page => selected.push(page))
    expect(selected.map(page => page.title)).toEqual(['Alpha basics', 'Beta 26', 'Gamma 26'])
    expect(selected.map(page => page.questionIds)).toEqual([[platforms], [platforms], [platforms]])
  })
})

describe('technical material follow-up budget', () => {
  it.each([true, false])('only fills one comparison slot from matching official talk links (approved: %s)', (approved) => {
    const now = () => '2026-12-14T00:00:00Z'
    const product = { schemaVersion: 1 as const, productId: createProductId(), name: 'Systems Forum 2025',
      aliases: ['SF25'], developer: 'Example', officialUrl: 'https://events.example/' }
    const questionId = createProductQuestionId()
    const questions = [{ questionId, text: approved ? 'Compare compiler performance with 2024' : 'Compiler performance' }]
    const parent: CandidatePage = { schemaVersion: 1, candidatePageId: createCandidatePageId(), productId: product.productId,
      planId: createProductPlanId(), sourceType: 'other', discoveredAt: now(), url: product.officialUrl + 'sf2025/',
      questionIds: [questionId], screening: { status: 'selected', screenedAt: now(), reason: 'agenda' } }
    const pool = new MaterialFollowUps([parent], now, undefined, 3, true)
    const selection = new ConferenceSelection(product, '2025', questions)
    const scheduled: CandidatePage[] = []
    const schedule = (page: CandidatePage) => { scheduled.push(page) }
    const link = (path: string, label = 'Compiler performance') => ({ kind: 'paper' as const,
      url: new URL(path, product.officialUrl).href, label, context: '' })
    const review = (page: CandidatePage, links: ReturnType<typeof link>[], agenda = false) => {
      const snapshot: AvailableSourceSnapshot = { schemaVersion: 1, sourceSnapshotId: createSourceSnapshotId(),
        candidatePageId: page.candidatePageId, observedAt: now(), status: 'available', contentRef: 'page',
        contentHash: 'sha256:page', materialLinks: links }
      selection.collect(page, snapshot, { ...snapshot, paragraphs: [agenda ? '【本届议程】日程' : '【本届原始材料】演讲'],
        followUpLinks: agenda ? links.map(l => ({ url: l.url, reason: l.label })) : [] })
    }
    review(parent, [link('sf2025/1')], true)
    selection.flush(pool, schedule)
    review(scheduled[0]!, [link('https://other.example/sf2024/1'), link('sf2023/2'), link('other-sf2024/3.ics'),
      link('othersf2024/4'), link('sf2024/5', '2024 conference videos'), link('sf2024/6', 'Storage'),
      link('sf2024/7', 'Compiler'), link('systems-forum/2024/8'), link('sf2024/9')])
    selection.flush(pool, schedule)
    expect(scheduled).toHaveLength(1)
    selection.flush(pool, schedule, true)
    selection.flush(pool, schedule, true)
    expect(scheduled).toHaveLength(approved ? 2 : 1)
    if (approved) {
      expect(scheduled[1]).toMatchObject({ url: product.officialUrl + 'systems-forum/2024/8', questionIds: [questionId] })
      expect(scheduled[1]!.followedFrom?.[0]?.candidatePageId).toBe(scheduled[0]!.candidatePageId)
      expect(pool.remaining).toBe(1)
    }
  })

  it.each([true, false])('rotates across parents and releases an unused comparison slot (prior link: %s)', (prior) => {
    const now = () => '2026-12-14T00:00:00Z'
    const product = { schemaVersion: 1 as const, productId: createProductId(), name: 'Example Forum', developer: 'Example' }
    const questions = ['Storage performance', 'Compiler migration', 'Compare with 2024'].map(text =>
      ({ questionId: createProductQuestionId(), text }))
    const planId = createProductPlanId()
    const parents: CandidatePage[] = ['schedule', 'tracks'].map(path => ({
      schemaVersion: 1, candidatePageId: createCandidatePageId(), planId, productId: product.productId,
      sourceType: 'other', discoveredAt: now(), url: 'https://example.org/' + path,
      questionIds: questions.map(q => q.questionId), discoveryChannel: 'conference-agenda',
      screening: { status: 'selected', screenedAt: now(), reason: 'schedule' },
    }))
    const pool = new MaterialFollowUps(parents, now, undefined, 3, true)
    const selection = new ConferenceSelection(product, '2025', questions)
    const scheduled: CandidatePage[] = []
    function review(page: CandidatePage, titles: string[]) {
      const links = titles.map(label => ({ kind: 'paper' as const, label, context: '', url: 'https://example.org/' + label }))
      const snapshot: AvailableSourceSnapshot = { schemaVersion: 1, sourceSnapshotId: createSourceSnapshotId(),
        candidatePageId: page.candidatePageId, observedAt: now(), status: 'available', contentRef: 'page',
        contentHash: 'sha256:page', materialLinks: links }
      selection.collect(page, snapshot, { ...snapshot, paragraphs: ['【局部议程】专题'],
        followUpLinks: links.map(link => ({ url: link.url, reason: link.label })) })
    }
    review(parents[0]!, ['Storage.ics?download=1', 'Storage-1', 'Storage-2', 'Storage-3'])
    review(parents[1]!, ['Compiler'])
    const schedule = (page: CandidatePage) => { scheduled.push(page) }
    selection.flush(pool, schedule)
    expect(scheduled.map(p => p.title)).toEqual(['Storage-1', 'Compiler'])
    if (prior) review(scheduled[0]!, ['2024/Storage'])
    selection.flush(pool, schedule)
    selection.flush(pool, schedule, true)
    expect(scheduled.map(p => p.title)).toEqual(['Storage-1', 'Compiler', prior ? '2024/Storage' : 'Storage-2'])
    expect(pool.remaining).toBe(0)
  })

  it('assigns a conference directory session to its own question instead of the directory search question', () => {
    const now = () => '2026-12-14T00:00:00Z'
    const productId = createProductId()
    const discovery = createProductQuestionId(), tools = createProductQuestionId(), ai = createProductQuestionId()
    const parent: CandidatePage = { schemaVersion: 1, candidatePageId: createCandidatePageId(),
      planId: createProductPlanId(), productId, sourceType: 'other', discoveredAt: now(),
      url: 'https://events.example/videos/2025/', title: 'WWDC25 videos', questionIds: [discovery],
      discoveryChannel: 'official-feed', screening: { status: 'selected', screenedAt: now(), reason: 'Index' } }
    const links = [
      { kind: 'paper' as const, url: 'https://events.example/videos/play/2025/247', label: 'What’s new in Xcode 26', context: '' },
      { kind: 'paper' as const, url: 'https://events.example/videos/play/2025/286', label: 'Meet the Foundation Models framework', context: '' },
    ]
    const snapshot: AvailableSourceSnapshot = { schemaVersion: 1, sourceSnapshotId: createSourceSnapshotId(),
      candidatePageId: parent.candidatePageId, observedAt: now(), status: 'available', contentRef: 'index',
      contentHash: 'sha256:index', materialLinks: links }
    const pool = new MaterialFollowUps([parent], now, undefined, 20, true, { product: {
      schemaVersion: 1, productId, name: 'Worldwide Developers Conference', developer: 'Apple', aliases: ['WWDC'] },
    questions: [
      { questionId: discovery, text: 'Compare WWDC 2025 with 2024', searchQueries: ['WWDC 2025 videos transcripts'] },
      { questionId: tools, text: 'What changed in Xcode and Swift tooling?', searchQueries: ['WWDC 2025 Xcode new features'] },
      { questionId: ai, text: 'Which Foundation Models APIs opened?', searchQueries: ['WWDC 2025 Foundation Models framework'] },
    ] })
    const selected: CandidatePage[] = []
    pool.select(parent, snapshot, [
      { url: links[0]!.url, reason: 'Check Xcode changes' },
      { url: links[1]!.url, reason: 'Check Foundation Models APIs' },
    ], page => selected.push(page))
    expect(selected.map(page => page.questionIds)).toEqual([[tools], [ai]])
  })

  it.each(['/', 'locale'])('shares a conference follow-up slot across numbered session URLs (%s)', (variant) => {
    const now = () => '2026-12-13T00:00:00Z'
    const parent: CandidatePage = { schemaVersion: 1, candidatePageId: createCandidatePageId(),
      planId: createProductPlanId(), productId: createProductId(), sourceType: 'other',
      discoveredAt: now(), url: 'https://events.example/2025/schedule/', title: 'Conference schedule',
      questionIds: [createProductQuestionId()], discoveryChannel: 'conference-agenda',
      screening: { status: 'selected', screenedAt: now(), reason: 'Approved schedule' } }
    const first = 'https://events.example/videos/play/2025/301'
    const second = variant === '/' ? first + '/' : first.replace('/videos/', '/ko-KR/videos/') + '/?time=637'
    const snapshot: AvailableSourceSnapshot = { schemaVersion: 1, sourceSnapshotId: createSourceSnapshotId(),
      candidatePageId: parent.candidatePageId, observedAt: now(), status: 'available',
      contentRef: 'schedule', contentHash: 'sha256:schedule', materialLinks: [
        { kind: 'paper', url: first, label: 'Session', context: 'First link' },
        { kind: 'paper', url: second, label: 'Session', context: 'Second link' },
      ] }
    const choices = [first, second].map(url => ({ url, reason: 'Original session text' }))
    const scheduled: CandidatePage[] = []
    const conference = new MaterialFollowUps([parent], now, undefined, 2, true)
    expect(conference.select(parent, snapshot, choices, page => scheduled.push(page))).toBe(true)
    expect(scheduled).toHaveLength(1)
    expect(conference.list()[1]?.followedFrom).toHaveLength(2)
    const ordinary = new MaterialFollowUps([parent], now, undefined, 2)
    const ordinaryScheduled: CandidatePage[] = []
    expect(ordinary.select(parent, snapshot, choices, page => ordinaryScheduled.push(page))).toBe(true)
    expect(ordinaryScheduled).toHaveLength(2)
  })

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
