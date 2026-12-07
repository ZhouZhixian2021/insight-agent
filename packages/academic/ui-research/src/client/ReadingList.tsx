import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { AcademicPaperResultView } from '@deepseek-ai/dsh-api-academic-research-controller/types'
import type { RunView } from './run-types.ts'
import type { RunKey } from './run-locales.ts'
import { paperActivityLabel } from './RunOverview.tsx'
import css from './RunPanel.module.css'

function resultLabel(paper: AcademicPaperResultView): RunKey {
  if (paper.status === 'excluded' || paper.status === 'paused') return paper.status
  if (paper.status === 'extraction_failed') return 'readFailed'
  if (paper.reviewedParagraphCount === undefined) return paper.status
  if (!paper.reviewedParagraphCount) return 'noUsablePaper'
  return paper.status === 'partially_extracted' ? 'partialPaper' : 'usablePaper'
}

/** Show attempted papers in scheduling order, including replacements and failed downloads. */
export function ReadingList({ view, t }: PropsLocale<'academicRun'> & { view: RunView }) {
  const result = view.phase === 'settled' ? view.value : undefined
  const q6 = view.q6 ?? result?.q6, batches = q6?.batches, candidates = q6?.candidates
  const decisions = batches && 'value' in batches ? batches.value.decisions : []
  const roster = decisions.filter(d => d.reason === 'fixed_reading_list' && d.action === 'schedule_batch')
  const reading = result ?? view.reading
  const titles = new Map(candidates && 'value' in candidates ? candidates.value.items.map(i => [i.version.workVersionId, i.work.title]) : [])
  const activities = new Map(view.progress?.activities.filter(a => a.kind === 'paper').map(a => [a.workVersionId, a]))
  const settled = new Map(reading?.papers.map(p => [p.workVersionId, p]))
  const failures = new Map(reading?.failures.map(f => [f.workVersionId, f]))
  const ids = [...new Set([
    ...(roster.length ? roster : decisions).flatMap(d => d.workVersionIds), ...settled.keys(), ...failures.keys(), ...activities.keys(),
  ])]
  if (!ids.length) return <p>{t(decisions.some(d => d.reason === 'fixed_reading_list') ? 'emptyPapers' : view.phase === 'running' ? 'pendingList' : 'unavailableList')}</p>
  const limited = !q6?.fixedReadingList && ids.length > 12
  return <>{limited && <p>{t('firstTwelve')} · {ids.length}</p>}
    <ol className={css.paperList}>{(limited ? ids.slice(0, 12) : ids).map((id) => {
      const paper = settled.get(id), failure = failures.get(id), active = activities.get(id)
      const label = paper ? resultLabel(paper) : failure ? (failure.stage === 'fulltext' ? 'fulltextFailed' : 'readFailed')
        : active && view.phase === 'running' ? paperActivityLabel(active) : 'unreportedPaper'
      const message = view.reading?.failures.find(f => f.workVersionId === id)?.message
        ?? result?.retrievalRun.failures.find(f => f.affectedWorkVersionId === id)?.message
      return <li key={id}><details className={css.paper}><summary><strong>{titles.get(id) ?? active?.title ?? id}</strong>
        <span>{t(label)}</span></summary>
      {paper && 'reason' in paper && <p>{paper.reason}</p>}
      {message && <p>{message}</p>}
      {active?.lastFailure && !paper && <p>{t('lastFailure')} · {t(`failure_${active.lastFailure}`)}</p>}
      {paper && 'evidenceCount' in paper && <>
        {paper.reviewedParagraphCount !== undefined && <p>{t('writtenSummaries')} · {paper.reviewedParagraphCount}</p>}
        <p>{t('sourceAnchors')} · {paper.evidenceCount}</p>
        {paper.rejectedDrafts.length > 0 && <ul>{paper.rejectedDrafts.map((item, i) => <li key={i}>{item.reason}</li>)}</ul>}
      </>}
      <small>{t('version')} · {id}</small>
      </details></li>
    })}</ol></>
}
