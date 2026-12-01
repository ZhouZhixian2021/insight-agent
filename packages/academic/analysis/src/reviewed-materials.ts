import type { EvidenceRecord } from '@deepseek-ai/dsh-academic-model'
import type { AcademicSynthesisInput } from './synthesis-types.ts'

/** Identify evidence produced while reading a paper's text or figures.
 * @param record Captured evidence and its extraction method.
 * @returns Whether the record can be used by the reviewed-paper writer.
 */
export function isPaperReadingEvidence(record?: EvidenceRecord): boolean {
  return record?.extractionMethod.method === 'reviewed-paper-summary' || record?.extractionMethod.method === 'paper-figure-reading'
}

/**
 * Present each admitted paper once in reading order, with its actual version and citable source passages.
 * @param input Sanitized synthesis input whose version and paragraph references passed admission.
 * @returns Grouped writing materials, or undefined for historical extraction-only runs.
 */
export function reviewedMaterials(input: AcademicSynthesisInput): ReviewedMaterials | undefined {
  const data = input.analysisInput
  if (!data.evidenceCards.some(card => card.reviewedParagraphs?.length) && !data.evidenceRecords.some(r => r.extractionMethod.method === 'paper-figure-reading')) return undefined
  return { brief: input.brief, synthetic: input.synthetic, coverageSummary: input.coverageSummary,
    aspectCoverage: input.aspectCoverage, sourceFailures: input.sourceFailures, papers: groupReviewedPapers(data) }
}

type ReviewedMaterials = Pick<AcademicSynthesisInput, 'brief' | 'synthetic' | 'coverageSummary' | 'sourceFailures'>
  & { aspectCoverage: AcademicSynthesisInput['aspectCoverage']; papers: ReturnType<typeof groupReviewedPapers> }

function groupReviewedPapers(data: AcademicSynthesisInput['analysisInput']) {
  const records = new Map(data.evidenceRecords.map(r => [r.evidenceId, r]))
  const locations = new Map(data.sourceLocators.map(l => [l.sourceLocatorId, l]))
  return data.workVersions.map((version) => {
    const work = data.academicWorks.find(w => w.academicWorkId === version.academicWorkId)
    if (!work) throw new Error('A prepared paper version has no associated academic work.')
    const cite = (record: typeof data.evidenceRecords[number]) => ({ evidenceId: record.evidenceId,
      quote: record.verbatimExcerpt.status === 'available' ? record.verbatimExcerpt.value : null,
      location: locations.get(record.sourceLocatorId),
      url: record.sourceUrl })
    return { title: work.title, authors: work.authors, venue: work.venue, identifiers: work.externalIdentifiers,
      versionIdentifiers: version.externalIdentifiers, releaseDate: version.releaseDate,
      workVersionId: version.workVersionId, version: version.versionLabel, versionType: version.versionType,
      firstPublicDate: work.firstPublicDate, publicationStatus: work.publicationStatus,
      readingNotes: [...new Set(data.evidenceRecords.filter(r => r.workVersionId === version.workVersionId).flatMap(r => r.qualityNotes))],
      paragraphs: data.evidenceCards.filter(c => c.workVersionId === version.workVersionId)
        .flatMap(c => c.reviewedParagraphs ?? []).map(p => ({ text: p.text, sources: p.evidenceIds.map((id) => {
          const source = records.get(id)
          if (!source) throw new Error('A prepared summary paragraph has no matching source for its citation.')
          return cite(source)
        }) })),
      figureObservations: data.evidenceRecords.filter(r => r.workVersionId === version.workVersionId && r.extractionMethod.method === 'paper-figure-reading')
        .map(r => ({ observation: r.sourcedStatement, methodVersion: r.extractionMethod.methodVersion, ...cite(r) })),
      historicalEvidence: data.evidenceRecords.filter(r => r.workVersionId === version.workVersionId &&
        r.extractionMethod.method !== 'reviewed-paper-summary' && r.extractionMethod.method !== 'paper-figure-reading').map(r => ({ statement: r.sourcedStatement, ...cite(r) })) }
  })

}
