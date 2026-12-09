import { readFile } from 'node:fs/promises'
import { reviewedMaterials, type AcademicSynthesisInput } from '@deepseek-ai/dsh-academic-analysis'
import type { EvidenceId, SourceLocator } from '@deepseek-ai/dsh-academic-model'
import { httpUrl, type ReportImage, type ReportMaterials, type ReportSource } from '@deepseek-ai/dsh-authored-report'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'

type ImageRef = Extract<ContentBlock, { type: 'image' }>['attachment']
type Original = { attachment: ImageRef; url?: string; single?: boolean }
const resource = (name: string) => readFile(new URL('references/' + name,
  import.meta.resolve('@deepseek-ai/dsh-academic-workflow/package.json')), 'utf8')
export const isReadingRun = (input: AcademicSynthesisInput) => input.analysisInput.evidenceCards.some(c => c.reviewedParagraphs?.length)
  || input.analysisInput.evidenceRecords.some(e => e.extractionMethod.method === 'paper-figure-reading')
const figureKey = (version: string, hash: string | null, number: string, caption: string, page: number | null) =>
  JSON.stringify([version, hash, number, caption, page])

/** Bind only original images actually observed for this immutable paper version and figure. */
export function capturedPaperImages(events: readonly SessionEvent[], input: AcademicSynthesisInput) {
  const found = new Map<string, Original>()
  const versions = new Set(input.analysisInput.workVersions.map(v => v.workVersionId))
  for (const e of events) {
    if (e.type !== 'academic/evidence-request' || !versions.has(e.data.source.workVersionId)) continue
    const { source, messages } = e.data
    if (e.data.phase==='paper_summary' || e.data.phase==='paper_summary_review') {
      if (e.data.decision!=='dispatch') continue
      for (const m of messages) {
        if (m.role!=='user') continue
        for (const [i,block] of m.content.entries()) {
          const image=m.content[i+1]
          if (block.type!=='text' || !block.text.startsWith('{"paperFigures":') || image?.type!=='image') continue
          let group: { paperFigures?: ({ locatorId?: string; view?: string; url?: string } | null)[] } | null
          try { group = JSON.parse(block.text) as typeof group } catch { continue }
          if (!Array.isArray(group?.paperFigures)) continue
          for (const f of group.paperFigures) {
            if (typeof f?.locatorId !== 'string' || (f.view !== 'crop' && f.view !== 'article')) continue
            const key = JSON.stringify([source.workVersionId, source.contentHash, f.locatorId])
            found.set(key, { attachment: image.attachment, single: true,
              ...(typeof f.url === 'string' && httpUrl(f.url) && { url: f.url }) })
          }
        }
      }
      continue
    }
    if (e.data.phase!=='paper_figure') continue
    for (const m of messages) {
      if (m.role !== 'user') continue
      const image = m.content.find(b => b.type === 'image')
      const text = m.content.find(b => b.type === 'text')
      if (!image || !text) continue
      const start = text.text.indexOf('\n{')
      if (start < 0) continue
      let data: { figures?: ({ number?: string; caption?: string; page?: number; url?: string; kind?: string } | null)[] } | null
      try { data = JSON.parse(text.text.slice(start + 1)) as typeof data } catch { continue }
      if (!Array.isArray(data?.figures)) continue
      for (const fig of data.figures) {
        if (!fig || typeof fig.number !== 'string' || typeof fig.caption !== 'string') continue
        found.set(figureKey(source.workVersionId, source.contentHash, fig.number, fig.caption, fig.page ?? null),
          { attachment: image.attachment, ...(fig.kind === 'html' && fig.url && httpUrl(fig.url) && { url: fig.url }) })
      }
    }
  }
  return found
}

function position(l?: SourceLocator): string | undefined {
  if (!l) return
  if (l.kind === 'page_section') return [`PDF p.${l.pdfPage}`, l.sectionTitle].filter(Boolean).join(' ')
  if (l.kind === 'paragraph') return [l.sectionTitle, `¶${l.paragraphNumber}`].filter(Boolean).join(' ')
  if (l.kind === 'figure' || l.kind === 'table') return [l.kind === 'figure' ? 'Fig. ' + l.figureNumber : 'Table ' + l.tableNumber,
    l.pdfPage && `PDF p.${l.pdfPage}`].filter(Boolean).join(', ')
  if (l.kind === 'abstract') return 'abstract'
  return l.provider
}

/** Prepare traceable aliases and a style-only reference once per writing operation. */
export async function academicWritingMaterials(input: AcademicSynthesisInput, captured: ReadonlyMap<string, Original>) {
  const grouped = reviewedMaterials(input)
  if (!grouped) throw new Error('本次缺少可用于学术写作的论文阅读材料。')
  const [rules, reference] = await Promise.all([resource('report-writing.md'), resource('os-review.html')])
  const catalog = new Map<string, ReportSource>(), evidenceIds = new Map<string, EvidenceId>()
  const images: ReportImage[] = [], originals = new Map<string, ImageRef>()
  const papers = grouped.papers.map((paper) => {
    const released = paper.releaseDate.status === 'available' ? paper.releaseDate.value.iso : undefined
    const venue = paper.venue.status === 'available' ? paper.venue.value : undefined
    const version = paper.version.status === 'available' ? paper.version.value : undefined
    const title = [paper.title, paper.authors.join(', '), venue, released, version ?? paper.versionType].filter(Boolean).join(' · ')
    const ids = new Map<string, string>()
    function anchor(s: { evidenceId: EvidenceId; url: string; location?: SourceLocator | undefined; quote: string | null }, image = false) {
      if (!httpUrl(s.url)) return
      let id = ids.get(s.evidenceId)
      if (!id) {
        id = (image || s.location?.kind==='figure' ? 'I' : 'E') + String(evidenceIds.size + 1)
        ids.set(s.evidenceId, id)
        evidenceIds.set(id, s.evidenceId)
        const page = s.location && 'pdfPage' in s.location && s.location.pdfPage
        const link = new URL(s.url)
        if (page && /(?:\.pdf$|\/pdf\/)/iu.test(link.pathname)) link.hash = 'page=' + String(page)
        catalog.set(id, { title, key: paper.workVersionId, url: link.href, documentUrl: s.url })
      }
      return { id, at: position(s.location), quote: s.quote }
    }
    return { title: paper.title, authors: paper.authors, venue, released, version, versionType: paper.versionType,
      ...(paper.readingNotes.length && { readingNotes: paper.readingNotes }),
      paragraphs: paper.paragraphs.map(p => ({ text: p.text, anchors: p.sources.flatMap(s => anchor(s) ?? []) })),
      figures: paper.figureObservations.flatMap((f) => {
        const item = anchor(f, true)
        if (!item) return []
        const l = f.location
        const original = l?.kind === 'figure' && captured.get(f.methodVersion === '2'
          ? JSON.stringify([paper.workVersionId, l.contentHash, l.sourceLocatorId])
          : figureKey(paper.workVersionId, l.contentHash, l.figureNumber, l.title ?? '', l.pdfPage))
        if (original) {
          originals.set(item.id, original.attachment)
          images.push({ id: item.id, caption: f.quote ?? '', summary: f.observation, referenceLabel: '图 ' + l.figureNumber, imageUrl: original.url ?? '',
            ...(original.single && { boundCaption: (l.pdfPage ? `PDF 第 ${l.pdfPage} 页 · ` : '') + (f.quote || '图 '+l.figureNumber) }) })
        }
        return [{ ...item, observation: f.observation, original: original ? original.url ? 'article image' : original.single ? 'original PDF figure' : 'original PDF page' : null }]
      }),
      otherEvidence: paper.historicalEvidence.flatMap((f) => { const a = anchor(f); return a ? [{ ...a, statement: f.statement }] : [] }),
    }
  })
  const { brief, coverageSummary } = input
  const materials: ReportMaterials = { catalog, images, questions: [], bindEvidence: true, repairNotes: () =>
    papers.flatMap(p => [
      ...p.paragraphs.map(paragraph => ({ source: p.title, ids: paragraph.anchors.map(a => a.id), material: paragraph })),
      ...p.figures.map(f => ({ source: p.title, ids: [f.id], material: f })),
      ...p.otherEvidence.map(e => ({ source: p.title, ids: [e.id], material: e })),
    ]) }
  const request = JSON.stringify({ task: rules, styleOnlyReference: { fileName: 'os-review.html', content: reference },
    study: { topic: brief.topic,
      audience: brief.targetAudience, scope: brief.scopeDecision, period: brief.publicationWindow,
      versionPolicy: brief.includedWorkTypes, include: brief.inclusionRules, exclude: brief.exclusionRules,
      coverage: { includedWorks: coverageSummary.includedWorks, fulltext: coverageSummary.availableFulltextWorks },
      ...(input.synthetic && { synthetic: true }) },
    papers })
  return { request, materials, evidenceIds, originals }
}
