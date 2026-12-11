/** Evidence roles retained in independently reviewed conference notes and checked during delivery. */
import type { CitedPassage } from '@deepseek-ai/dsh-authored-report'
import { conferenceEvidenceLabels as labels } from './conference-evidence.ts'
import type { ProductReportAssessment } from './report.ts'

type Role = keyof typeof labels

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
        }
      }
    }
  }
  return { ...ids, fullAgenda: ids.agenda, agenda: new Set([...ids.agenda, ...ids.partialAgenda]), sessionLocators, explicitLocators }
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
export function conferencePassageProblem(passages: readonly CitedPassage[],
  sources: ReturnType<typeof conferenceSources>): string | undefined {
  const used = new Set<string>()
  for (const { finding, ids, text } of passages) {
    if (!ids.length) return '标记为会议调查发现的段落缺少对应的来源。'
    if (!finding && ids.every(id => id.startsWith('I'))) continue
    const has = (role: Role) => ids.some(id => sources[role].has(id))
    switch (finding) {
      case 'agenda':
        if (!has('agenda')) return '主线与代表场次须引用本届议程。'
        break
      case 'session':
      case 'question':
        if (!has('session')) return '场次发现与深挖问题须指向经核对的本届原始材料。'
        if (finding === 'question') {
          const explicit = new Set(ids.flatMap(id => Array.from(sources.explicitLocators.get(id) ?? [])))
          const known = explicit.size ? explicit : new Set(ids.flatMap(id => Array.from(sources.sessionLocators.get(id) ?? [])))
          const cited = readingLocators(text)
          if (explicit.size && !cited.length) return '请给出首读材料审核提要标明的页码、编号章节或视频时间点。'
          if (cited.some(mark => !known.has(mark))) return '请核对所引原始材料审核提要中的编号章节、页码或视频时间点。'
        }
        break
      case 'change':
        if (!has('session') || !has('baseline')) return '变化判断须同时引用本届原始材料和可比基线。'
        break
      case 'context':
        if (!ids.every(id => sources.context.has(id) || sources.baseline.has(id))) return '背景段落须引用已归类的背景材料或往届记录。'
        break
      default: return '会议报告的引用段落缺少可核对的用途标记。'
    }
    used.add(finding)
  }
  if (sources.agenda.size && !used.has('agenda')) return '报告未用已读议程说明主线与代表场次。'
  if (sources.session.size && (!(used.has('session') || used.has('change')) || !used.has('question'))) {
    return '报告需从已读场次给出发现，并为可继续研究的问题指出第一份原始材料。'
  }
}
