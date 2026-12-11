/** Prefixes used when reading and independently reviewing each conference paragraph. */
export const conferenceEvidenceLabels = {
  agenda: '【本届议程】', partialAgenda: '【局部议程】', session: '【本届原始材料】',
  baseline: '【比较基线】', context: '【其他材料】',
} as const

/**
 * Recognize reviewed agenda notes that can lead to this edition's session materials.
 * @param paragraph - A paragraph retained by the page reviewer.
 * @returns Whether it describes the complete approved agenda or a part of it.
 */
export function isConferenceAgendaParagraph(paragraph: string): boolean {
  const text = paragraph.trimStart()
  return text.startsWith(conferenceEvidenceLabels.agenda) || text.startsWith(conferenceEvidenceLabels.partialAgenda)
}
