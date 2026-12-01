import { markdownFromHtml, writeAuthoredHtml, type HtmlCall } from '@deepseek-ai/dsh-authored-report'
import type { AcademicSynthesisDraft, AcademicSynthesisInput, SynthesisStatement } from '@deepseek-ai/dsh-academic-analysis'
import type { ClaimCategory } from '@deepseek-ai/dsh-academic-model'
import type { academicWritingMaterials } from './authored-material.ts'

type Prepared = Awaited<ReturnType<typeof academicWritingMaterials>>
const categories: ReadonlySet<string> = new Set<ClaimCategory>(['consensus','trend','comparison','disagreement','research_gap','limitation'])
type OriginalReader = (ref: NonNullable<ReturnType<Prepared['originals']['get']>>, signal?: AbortSignal) => Promise<Uint8Array>

/** Write once from the frozen input, bind exact source passages and load only selected original figures. */
export async function writeAcademicDocument(input: AcademicSynthesisInput, prepared: Prepared, call: HtmlCall,
  readOriginal: OriginalReader, signal?: AbortSignal): Promise<AcademicSynthesisDraft> {
  const report = await writeAuthoredHtml(prepared.materials, prepared.request, call, signal)
  const byId = new Map(input.analysisInput.evidenceRecords.map(e => [e.evidenceId, e]))
  const statements: SynthesisStatement[] = report.passages.map((p) => {
    const works = new Set<string>()
    const links = p.ids.map((alias) => {
      const id = prepared.evidenceIds.get(alias)
      const record = id && byId.get(id)
      if (!record) throw Error('写作引用没有对应的本轮证据记录。')
      works.add(record.academicWorkId)
      return { evidenceId: record.evidenceId, relation: 'supports' as const, rationale: '写作段落标注的本轮论文摘录或读图观察。' }
    })
    const category = works.size >= 2 && p.finding && categories.has(p.finding) ? p.finding as ClaimCategory : null
    return { text: p.text, kind: category ? 'synthesis' : 'source_statement', category, scope: input.brief.topic, uncertainty: null, evidenceLinks: links }
  })
  const limitations = report.repairNote ? [report.repairNote] : []
  const byAlias = new Map<string, string>()
  const cache = new Map<string, string>()
  const imageAttr = / data-report-image="(I\d+)"/gu
  for (const id of new Set([...report.html.matchAll(imageAttr)].flatMap(m => m[1] ?? []))) {
    const ref = prepared.originals.get(id)
    if (!ref) throw Error('选用的原图编号没有附件。')
    let url = cache.get(ref.attachmentId)
    if (url === undefined) {
      try {
        signal?.throwIfAborted()
        const data = await readOriginal(ref, signal)
        if (!data.length || data.length !== ref.bytes) throw Error('原图大小与保存记录不一致。')
        url = 'data:' + ref.mediaType + ';base64,' + Buffer.from(data).toString('base64')
      } catch (error) {
        signal?.throwIfAborted()
        limitations.push('未能嵌入论文原图 ' + id + '：' + (error instanceof Error ? error.message : '附件不可用'))
        url = ''
      }
      cache.set(ref.attachmentId, url)
    }
    byAlias.set(id, url)
  }
  const html = report.html.replace(/<img\b[^>]* data-report-image="(I\d+)"[^>]*>/gu, (tag: string, id: string) => {
    const url = byAlias.get(id)
    return url ? tag.replace(imageAttr, () => ' src="' + url + '"') : '<span>原图未能嵌入，见所引论文。</span>'
  })
  return { schemaVersion: 1, researchBriefId: input.brief.researchBriefId, researchBriefVersion: input.brief.version,
    authored: { title: report.title, html, markdown: html === report.html ? report.markdown : markdownFromHtml(html) },
    statements, sections: [], limitations, rejectedStatements: [], questionAnswers: [] }
}
