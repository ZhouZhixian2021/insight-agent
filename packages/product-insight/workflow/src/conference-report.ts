/** Evidence roles retained in independently reviewed conference notes and checked during delivery. */
import type { CitedPassage, ReportMaterials } from '@deepseek-ai/dsh-authored-report'
import { conferenceEvidenceLabels as labels } from './conference-evidence.ts'
import type { ProductReportAssessment } from './report.ts'

type Role = keyof typeof labels

// A duration can close a reviewed chapter without being a seekable chapter start.
const chapterRange = /(?<![\d:])((?:\d{1,2}:)?\d{1,3}:[0-5]\d)\s*[-–—至]\s*((?:\d{1,2}:)?\d{1,3}:[0-5]\d)(?![\d:])/gu

export function normalizeConferenceCaptions(html: string): string {
  return html.replace(/<figcaption\s+data-finding=["']session["']\s*>([^<>]*)<\/figcaption>/giu,
    (original, body: string) => {
      const rest = body.replace(/\[\[cite:I\d+\]\]/gu, '')
      return rest !== body && !rest.includes('[[') ? '<figcaption>' + body + '</figcaption>' : original
    })
}

function readingLocators(text: string): string[] {
  const markers: string[] = []
  const time = (hours: number, minutes: number, seconds: number) => markers.push(`time:${hours * 3600 + minutes * 60 + seconds}`)
  for (const match of text.matchAll(/(?<![\d:])(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)(?![\d:])/gu)) {
    time(Number(match[1] ?? 0), Number(match[2]), Number(match[3]))
  }
  for (const match of text.matchAll(/(?:(\d+)\s*小时\s*)?(\d+)\s*分(?:钟)?\s*(\d+)\s*秒/gu)) {
    time(Number(match[1] ?? 0), Number(match[2]), Number(match[3]))
  }
  for (const match of text.matchAll(/第\s*(\d+)\s*页|\b(?:page\s+|p\.\s*)(\d+)\b/giu)) {
    markers.push(`page:${Number(match[1] ?? match[2])}`)
  }
  for (const match of text.matchAll(/第\s*(\d+(?:\.\d+)*)\s*章|\bchapter\s+(\d+(?:\.\d+)*)\b/giu)) {
    markers.push('chapter:' + (match[1] ?? match[2]))
  }
  for (const match of text.matchAll(/第\s*(\d+(?:\.\d+)*)\s*节|(?:\bsection\s+|§\s*)(\d+(?:\.\d+)*)/giu)) {
    markers.push('section:' + (match[1] ?? match[2]))
  }
  return markers
}

/**
 * Group page IDs by the evidence roles confirmed during page review.
 * @param pages - Reviewed paragraphs and their local report citation IDs.
 * @returns Source IDs eligible for each conference finding.
 */
export function conferenceSources(pages: readonly { sourceId: string; paragraphs: readonly string[] }[]) {
  const ids: Record<Role, Set<string>> = { agenda: new Set(), partialAgenda: new Set(), session: new Set(),
    baseline: new Set(), context: new Set() }
  const sessionLocators = new Map<string, Set<string>>()
  const explicitLocators = new Map<string, Set<string>>()
  const closingRanges = new Map<string, Set<string>>()
  for (const page of pages) {
    for (const paragraph of page.paragraphs) {
      for (const role of Object.keys(labels) as Role[]) {
        if (!paragraph.trimStart().startsWith(labels[role])) continue
        ids[role].add(page.sourceId)
        if (role === 'session') {
          const markers = sessionLocators.get(page.sourceId) ?? new Set<string>()
          for (const location of readingLocators(paragraph)) markers.add(location)
          sessionLocators.set(page.sourceId, markers)
          for (const match of paragraph.matchAll(/【原文定位[：:]\s*([^】]+)】/gu)) {
            const confirmed = explicitLocators.get(page.sourceId) ?? new Set<string>()
            for (const location of readingLocators(match[1] ?? '')) confirmed.add(location)
            if (confirmed.size) explicitLocators.set(page.sourceId, confirmed)
          }
          const duration = paragraph.match(/视频(?:时长|长)(?:为)?\s*([\d:]+)/u)?.[1]
          for (const [, start, end] of paragraph.matchAll(chapterRange)) {
            if (!duration || duration !== end) continue
            const ranges = closingRanges.get(page.sourceId) ?? new Set<string>()
            ranges.add(start + '-' + end)
            closingRanges.set(page.sourceId, ranges)
          }
        }
      }
    }
  }
  return { ...ids, fullAgenda: ids.agenda, agenda: new Set([...ids.agenda, ...ids.partialAgenda]),
    sessionLocators, explicitLocators, closingRanges }
}

/**
 * Assess whether the reviewed material can deliver the approved retrospective.
 * @param sources - Source IDs grouped by reviewed evidence role.
 * @param openQuestions - Approved questions the writer could not fully answer.
 * @returns The delivery status with specific missing materials or questions.
 */
export function assessConferenceCoverage(sources: ReturnType<typeof conferenceSources>,
  openQuestions: readonly string[] = []): ProductReportAssessment {
  if (!sources.agenda.size && !sources.session.size) {
    return { status: 'blocked', reasons: ['未取得可核实的本届官方议程、场次索引或演讲原始材料，无法形成会议报告。'] }
  }
  const gaps: string[] = []
  if (!sources.agenda.size) gaps.push('缺少经核对的本届议程或官方场次索引，已有材料只覆盖部分场次。')
  else if (!sources.fullAgenda.size) gaps.push('只取得覆盖部分场次的本届议程，无法确认获批范围内的全部主线。')
  if (!sources.session.size) gaps.push('缺少经核对的本届演讲、演示或讲者原始材料，尚不能判断会上实际展示了什么。')
  for (const question of openQuestions) gaps.push('本届材料未能完整回答：' + question)
  return { status: gaps.length ? 'draft' : 'ready', reasons: gaps }
}

/**
 * Check the sources attached to each cited passage before accepting the authored conference report.
 * @param passages - Citation bindings from the HTML document.
 * @param sources - Source IDs and their independently reviewed evidence roles.
 * @returns The first unmet requirement for the writer to correct.
 */
export function conferencePassageIssue({ finding, ids, text }: CitedPassage,
  sources: ReturnType<typeof conferenceSources>): string | undefined {
  if (!ids.length) return '标记为会议调查发现的段落缺少对应的来源。'
  if (!finding && ids.every(id => id.startsWith('I'))) return
  const has = (role: Role) => ids.some(id => sources[role].has(id))
  switch (finding) {
    case 'agenda':
      if (!has('agenda')) return '主线与代表场次须引用本届议程。'
      break
    case 'session':
    case 'question':
      if (!has('session')) return '场次发现与深挖问题须指向经核对的本届原始材料。'
      if (finding === 'question') {
        const known = new Set(ids.flatMap(id => Array.from(sources.explicitLocators.get(id) ?? sources.sessionLocators.get(id) ?? [])))
        const cited = readingLocators(text.replace(chapterRange, (range, start: string, end: string) =>
          ids.some(id => sources.closingRanges.get(id)?.has(start + '-' + end)
              && sources.explicitLocators.get(id)?.has(readingLocators(start)[0] ?? '')) ? start : range))
        if (ids.some(id => sources.explicitLocators.has(id)) && !cited.length) return '请给出首读材料审核提要标明的页码、编号章节或视频时间点。'
        if (cited.some(mark => !known.has(mark))) return '请核对所引原始材料审核提要中的编号章节、页码或视频时间点。'
      }
      break
    case 'change':
      if (!has('session') || !has('baseline')) return '变化判断须同时引用本届原始材料和可比基线。'
      break
    case 'context':
      if (!ids.every(id => sources.context.has(id) || sources.baseline.has(id))) return '背景段落须引用已归类的背景材料或往届记录。'
      break
    case 'baseline': return 'baseline 是比较基线的来源角色，不能作为 data-finding。只陈述往届背景用 context；比较本届变化用 change，并同时引用本届原始材料和可比基线。'
    default: return '会议报告的引用块须标有效的 data-finding：agenda、session、change、question 或 context。带引用的段落、表格行、列表项和图注都须标记；表标题的引用移到相邻的已标记段落。'
  }
}

export function conferencePassageProblem(passages: readonly CitedPassage[],
  sources: ReturnType<typeof conferenceSources>): string | undefined {
  const used = new Set<string>()
  for (const passage of passages) {
    const problem = conferencePassageIssue(passage, sources)
    if (problem) return problem
    if (passage.finding) used.add(passage.finding)
  }
  if (sources.agenda.size && !used.has('agenda')) return '报告未用已读议程说明主线与代表场次。'
  if (sources.session.size && (!(used.has('session') || used.has('change')) || !used.has('question'))) {
    return '报告需从已读场次给出发现，并为可继续研究的问题指出第一份原始材料。'
  }
}

/** Only authored conference reports opt into role checks and local citation repair. */
export function conferenceReportOptions(sources: ReturnType<typeof conferenceSources>): Partial<ReportMaterials> {
  return { bindEvidence: true, localizeTableRepairs: true,
    repairInstruction: '会议报告的引用必须使用每条 sources[].ids 的完整编号（例如 P25）；sources[].key 只是材料在本次局部修订中的排列序号，不能写成 [[cite:25]]。'
      + ' 仅描述画面且只引用图片的 figcaption 不标 data-finding。场次结论须引用本届原始材料。'
      + ' data-finding 只允许 agenda、session、change、question、context。baseline 是来源角色，不是 data-finding；往届背景用 context，跨届变化用 change 并同时引用本届原始材料和基线。'
      + ` 本轮来源角色：agenda=${[...sources.agenda].join(',') || '无'}；session=${[...sources.session].join(',') || '无'}；baseline=${[...sources.baseline].join(',') || '无'}；context=${[...sources.context].join(',') || '无'}。`
      + ' context 中的每个引用必须属于 context 或 baseline；材料不支持的细节应删去或明确为缺口，不能仅凭主题相近改标为 session。',
    normalizeRepairFragment: (html: string, allowedIds: ReadonlySet<string>) => normalizeConferenceCaptions(html).replace(
      /\[\[\s*cite\s*:\s*(\d+)\s*\]\]/giu,
      (original, number: string) => allowedIds.has('P' + number) ? `[[cite:P${number}]]` : original),
    validatePassage: passage => conferencePassageIssue(passage, sources),
    validatePassages: passages => conferencePassageProblem(passages, sources) }
}
