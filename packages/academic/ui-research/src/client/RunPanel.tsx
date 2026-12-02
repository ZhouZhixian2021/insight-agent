/** Render producer facts without inferring progress, coverage or semantic approval. */
import { exportAcademicHtml, downloadAcademicHtml } from './export-html.tsx'
import { useState, type ReactNode } from 'react'
import { reportLimitations, hasLimitationGroups } from './report-limitations.ts'
import { TracePanel, type TraceRemote } from './TracePanel.tsx'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { RunView } from './run-types.ts'
import type { AcademicPlannedSearch, AcademicResearchRunValue } from '@deepseek-ai/dsh-api-academic-research-controller/types'
import css from './RunPanel.module.css'
import { HybridRetrieval } from './HybridRetrieval.tsx'
import { reportWithRetrieval } from './retrieval-report.ts'
import { ProgressPanel } from './ProgressPanel.tsx'
import { Q6Live } from './Q6Live.tsx'
import { RunOverview } from './RunOverview.tsx'
import { ReadingList } from './ReadingList.tsx'
import { RunDisclosure } from './RunDisclosure.tsx'

type Copy = PropsLocale<'academicRun'>

/** Presentation props; the caller owns request execution and cancellation. */
export type RunPanelProps = Copy & {
  readonly view: RunView
  readonly onCancel: () => void
  readonly live?: boolean
  readonly planDetails?: ReactNode
  readonly taskDetails?: ReactNode
  readonly plannedSearches?: readonly AcademicPlannedSearch[] | undefined
  readonly trace?: (TraceRemote & { readonly sessionId: AcademicResearchRunValue['sessionId']; readonly researchRunId: AcademicResearchRunValue['retrievalRun']['retrievalRunId'] }) | undefined
}

/**
 * Show a request or settled result, preserving the three independent status dimensions.
 * @param props Explicit view, localized copy and caller-owned cancel action.
 * @returns The running, error or settled content.
 */
export function RunPanel({ view, onCancel, t, plannedSearches, trace, live = false, planDetails, taskDetails }: RunPanelProps) {
  const q6 = view.q6 ?? (view.phase === 'settled' ? view.value.q6 : null)
  const settled = view.phase === 'settled' ? view.value : undefined
  const count = view.progress?.counts.totalPapers
  return <div className={css.dashboard}>
    <RunOverview view={view} live={live} t={t} />
    <RunContent view={view} onCancel={onCancel} t={t} plannedSearches={plannedSearches} />
    <RunDisclosure label={t('paperProgress') + (count == null ? '' : ` · ${count}`)}>
      <ReadingList view={view} t={t} />
    </RunDisclosure>
    <RunDisclosure label={t('searchDetails')}>
      {planDetails}
      {view.sourceCoverage && <table><caption>{t('libraryCounts')}</caption>
        <thead><tr>{(['providers','successfulQueries','failedQueries','deduplicatedWorks','selectedFromLibrary'] as const)
          .map(key => <th key={key} scope="col">{t(key)}</th>)}</tr></thead>
        <tbody>{view.sourceCoverage.map(row => <tr key={row.provider}><th scope="row">{row.provider}</th>
          <td>{row.succeeded ?? '—'}</td><td>{row.failed ?? '—'}</td><td>{row.works ?? '—'}</td><td>{row.selected ?? '—'}</td></tr>)}</tbody></table>}
      {q6 != null && <Q6Live key={q6.retrievalRunId} projection={q6} t={t} />}
      {settled && <HybridRetrieval value={settled.hybridRetrieval} t={t} />}
      {q6 == null && <p>{t(settled ? 'q6_liveUnavailable' : 'q6_sectionPending')}</p>}
    </RunDisclosure>
    <RunDisclosure label={t('runTrace')}>
      {taskDetails}
      {trace ? <TracePanel key={`${trace.sessionId}:${trace.researchRunId}`} {...trace} t={t} /> : <p>{t('traceUnavailable')}</p>}
      {(view.progress || settled) && <RunDisclosure label={t('processDetails')}>
        {view.progress && <ProgressPanel progress={view.progress} recent={view.recent} t={t} />}
        {settled && <SettledDiagnostics value={settled} hasSourceCoverage={!!view.sourceCoverage?.length}
          t={t} plannedSearches={plannedSearches} />}
      </RunDisclosure>}
    </RunDisclosure>
  </div>
}

function RunContent({ view, onCancel, t, plannedSearches }: RunPanelProps) {
  if (view.phase === 'running') return <section aria-busy="true">
    <p role="status">{t('running')}</p>{!view.progress && <p>{t('waiting')}</p>}
    <button type="button" disabled={view.cancelling} onClick={onCancel}>{t(view.cancelling ? 'cancelling' : 'cancel')}</button>
  </section>
  if (view.phase === 'error') return <section role="alert"><h3>{t(view.reason === 'connection' ? 'connectionUnknown' : 'noReport')}</h3><p>{view.message}</p></section>
  return <SettledRun value={view.value} t={t} plannedSearches={plannedSearches} />
}

function Lines({ values, empty }: { readonly values: readonly string[]; readonly empty: string }) {
  return values.length === 0 ? <p>{empty}</p> : <ul>{values.map((value, index) => <li key={index}>{value}</li>)}</ul>
}

function SettledDiagnostics({ value, t, plannedSearches, hasSourceCoverage }: Copy & {
  readonly hasSourceCoverage: boolean
  readonly value: AcademicResearchRunValue
  readonly plannedSearches: readonly AcademicPlannedSearch[] | undefined
}) {
  const { retrievalRun: run } = value
  const report = reportWithRetrieval(value, t, plannedSearches)
  const coverage = run.coverageSummary
  const counts = ['discoveredRecords', 'deduplicatedWorks', 'includedWorks', 'availableFulltextWorks',
    'abstractOnlyWorks', 'metadataOnlyWorks', 'failedOperations'] as const
  return <div className={css.page}>
    <dl className={css.stats} aria-label={t('runStatus')}>
      <div><dt>{t('runStatus')}</dt><dd>{t(value.status)}</dd></div>
      <div><dt>{t('processingStatus')}</dt><dd>{run.status === null ? t('running') : t(run.status)}</dd></div>
      <div><dt>{t('searchStage')}</dt><dd>{t(value.stages.search)}</dd></div>
      <div><dt>{t('fulltextStage')}</dt><dd>{t(value.stages.fulltext)}</dd></div>
      <div><dt>{t('extractionStage')}</dt><dd>{t(value.stages.extraction)}</dd></div>
      <div><dt>{t('synthesisStage')}</dt><dd>{t(value.synthesis.status)}</dd></div>
      <div><dt>{t('quality')}</dt><dd>{report === null ? t('noReport') : t(report.evaluation.status)}</dd></div>
    </dl>
    {!value.q6?.fixedReadingList && <p className={css.notice}>{t('reviewNotice')}</p>}
    {report !== null && value.synthesis.reasons.length > 0 && <section><h3>{t('synthesisStage')}</h3>
      <Lines values={value.synthesis.reasons} empty={t('noLimits')} /></section>}
    <section><h3>{t('coverage')}</h3>
      <dl className={css.stats}>{counts.map(key => <div key={key}><dt>{t(key)}</dt><dd>{coverage[key]}</dd></div>)}</dl>
      <p>{t('providers')}: {run.providers.join(', ')}</p>{!hasSourceCoverage && <p>{t('noBreakdown')}</p>}
      <p>{t(coverage.truncated ? 'truncated' : 'notTruncated')}</p>
      <h4>{t('limits')}</h4><Lines values={coverage.limitations} empty={t('noLimits')} />
    </section>
    <section><h3>{t('sourceFailures')}</h3>
      {run.failures.length === 0 ? <p>{t('noFailures')}</p> : <ul>{run.failures.map(failure => <li key={failure.failureId}>
        <strong>{failure.provider}</strong> · {failure.operation} · {failure.category}<p>{failure.message}</p>
        <p>{t(failure.retryable ? 'retryable' : 'notRetryable')}</p>
        {failure.retryAfter !== null && <p>{t('retryAfter')}: {failure.retryAfter}</p>}
      </li>)}</ul>}
      <h4>{t('paperFailures')}</h4>
      {value.failures.length === 0 ? <p>{t('noFailures')}</p> : <ul>{value.failures.map((failure, index) =>
        <li key={index}>{failure.workVersionId} · {failure.stage}</li>)}</ul>}
    </section>
    <section><h3>{t('papers')}</h3>
      {value.papers.length === 0 ? <p>{t('emptyPapers')}</p> : <ul>{value.papers.map(paper => <li key={paper.workVersionId}>
        <strong>{t(paper.status)}</strong> · {paper.workVersionId}
        {paper.status === 'paused' || paper.status === 'excluded' ? <p>{paper.reason}</p> : <>
          <p>{paper.reviewedParagraphCount !== undefined
            ? <>{t('reviewedParagraphCount')}: {paper.reviewedParagraphCount} · {t('sourceAnchors')}</> : t('evidenceCount')}: {paper.evidenceCount}</p>
          {paper.rejectedDrafts.length > 0 && <><p>{t('rejectedEvidence')}: {paper.rejectedDrafts.length}</p>
            <ul>{paper.rejectedDrafts.map((rejection, index) => <li key={index}>
              {t(paper.reviewedParagraphCount === undefined ? 'evidenceItem' : 'summaryParagraph')} {rejection.draftIndex + 1} · {t(rejection.code)}
              {rejection.code === 'PAPER_SUMMARY_INCOMPLETE' && <> · {rejection.reason}</>}
            </li>)}</ul></>}
        </>}
      </li>)}</ul>}
    </section>
  </div>
}

function SettledRun({ value, t, plannedSearches }: Copy & {
  readonly value: AcademicResearchRunValue
  readonly plannedSearches: readonly AcademicPlannedSearch[] | undefined
}) {
  const report = reportWithRetrieval(value, t, plannedSearches)
  if (report !== null) return <ReportView report={report} t={t} />
  const reasons = value.synthesis.reasons.filter(reason => reason.trim())
  if (!reasons.length) {
    if (value.status === 'cancelled') reasons.push(t('cancelledRequest'))
    else if (value.stages.search === 'failed' && value.stages.fulltext === 'not_run') {
      reasons.push(t('searchPreventedReading'))
      const failure = value.retrievalRun.failures.find(f => f.operation === 'search' || f.operation === 'web_search')
      if (failure?.message) reasons.push(failure.message)
    } else if (value.stages.fulltext === 'failed' && value.retrievalRun.coverageSummary.availableFulltextWorks === 0) {
      reasons.push(t('noReadablePaper'))
    } else if (value.synthesis.status === 'failed') reasons.push(t('writeFailed'))
    else if (value.q6?.fixedReadingList && value.papers.length > 0 && value.papers.every(p =>
      !('reviewedParagraphCount' in p) || !p.reviewedParagraphCount)) reasons.push(t('noReviewedSummary'))
  }
  return <section role="status">
    <h3>{t('noReport')}</h3>
    <Lines values={reasons} empty={t('unrecordedReason')} />
  </section>
}

/**
 * Download exactly the returned Markdown; the caller decides whether it is a draft.
 * @param markdown Producer-owned report text.
 * @param filename Download name; synthetic previews supply a distinct demo filename.
 */
export function downloadMarkdown(markdown: string, filename = 'academic-report.md'): void {
  const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  setTimeout(() => { URL.revokeObjectURL(url) }, 1000)
}

function ReportView({ report, t }: Copy & { readonly report: NonNullable<AcademicResearchRunValue['report']> }) {
  const deliveryIssues = report.evaluation.issues.filter(issue => issue.category !== 'content')
  return <section className={css.reportBox}><div className={css.reportHeader}><div><h3>{report.title}</h3>
    <p>{t(report.mode)} · <span>{t(report.evaluation.status)}</span> {report.synthetic && <strong>· {t('synthetic')}</strong>}</p></div>
  <div className={css.actions}>
    <button type="button" onClick={() => { downloadMarkdown(report.markdown) }}>{t('download')}</button>
    <button type="button" onClick={() => { downloadAcademicHtml(exportAcademicHtml(report, t)) }}>{t('downloadHtml')}</button>
  </div></div>
  {report.mode === 'draft' && report.evaluation.issues.some(issue => issue.code === 'insufficient_coverage')
      && <p role="note">{t('limitedDraft')}</p>}
  {deliveryIssues.length > 0 && <RunDisclosure label={`${t('deliveryIssues')} · ${deliveryIssues.length}`}>
    <Lines values={deliveryIssues.map(issue => issue.message)} empty="" /></RunDisclosure>}
  <RunDisclosure label={t('resultPreview')}>{report.html
    ? <iframe sandbox="allow-popups allow-popups-to-escape-sandbox" title={report.title} srcDoc={report.html} className={css.preview} />
    : <pre className={css.markdown}>{report.markdown}</pre>}</RunDisclosure>
  <RunDisclosure label={t('runDetails')}><ReportMaterial report={report} t={t} /></RunDisclosure>
  </section>
}

function ReportMaterial({ report, t }: Copy & { readonly report: NonNullable<AcademicResearchRunValue['report']> }) {
  const organized = reportLimitations(report)
  const [query, setQuery] = useState('')
  const [openedEvidence, setOpenedEvidence] = useState<string | null>(null)
  const matches = (text: string) => text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
  const claims = report.claims.filter(claim => matches(`${claim.text} ${claim.scope} ${claim.claimId}`))
  const evidence = report.evidence.filter(record => matches(`${record.evidenceId} ${record.sourcedStatement} ${record.sourceProvider} ${record.verbatimExcerpt.status === 'available' ? record.verbatimExcerpt.value : ''}`))
  return <section>
    {(organized.keyLimitations.length > 0 || !report.html && !hasLimitationGroups(report)) && <><h4>{t('keyLimits')}</h4>
      <Lines values={organized.keyLimitations} empty={t('legacyLimits')} /></>}
    {organized.questionGaps.length > 0 && <details><summary>{t('questionGaps')}</summary><Lines values={organized.questionGaps} empty={t('noLimits')} /></details>}
    {organized.processingNotes.length > 0 && <><h4>{t('processingNotes')}</h4><Lines values={organized.processingNotes} empty={t('noLimits')} /></>}
    <details><summary>{t('rawDiagnostics')}</summary><Lines values={organized.diagnostics} empty={t('noLimits')} /></details>
    <h4>{t('assessments')}</h4><p>{t('reviewMethodNotice')}</p>
    {report.evaluation.assessments.length === 0 ? <p>{t('noAssessments')}</p> : <ul>{report.evaluation.assessments.map(assessment => <li key={assessment.claimAssessmentId}>
      {assessment.claimId} · {t(assessment.status)}<p>{assessment.reason}</p>
      <p>{t('method')}: {assessment.method} · {assessment.methodVersion} · {assessment.assessedAt}</p>
    </li>)}</ul>}
    <h4>{t('claims')}</h4>
    <label>{t('search')}<input type="search" value={query} onChange={(event) => { setQuery(event.target.value) }} /></label>
    {claims.length === 0 && evidence.length === 0 && <p>{t('noMatches')}</p>}
    {report.claims.length === 0 && <p>{t('noClaims')}</p>}
    {claims.map(claim => <article key={claim.claimId} className={css.card}>
      <h5>{claim.text}</h5><p>{t('scope')}: {claim.scope}</p>
      <p>{t('validity')}: {t(claim.validity)}</p><p>{t('confidence')}: {t(claim.confidence)}</p>
      <Lines values={claim.confidenceReasons} empty={t('insufficient')} />
      {claim.uncertainty !== null && <p>{t('uncertainty')}: {claim.uncertainty}</p>}
      <ul>{claim.evidenceSnapshot.evidenceItems.map((item) => {
        const found = report.evidence.some(record => record.evidenceId === item.evidenceId)
        return <li key={item.evidenceId}>{found ? <a href={`#academic-evidence-${item.evidenceId}`} onClick={() => {
          setQuery('')
          setOpenedEvidence(item.evidenceId)
        }}>{t('evidence')}: {item.evidenceId}</a> : <span>{t('missingEvidence')}: {item.evidenceId}</span>}</li>
      })}</ul>
    </article>)}
    <h4>{t('evidence')}</h4>{report.evidence.length === 0 && <p>{t('noEvidence')}</p>}
    {evidence.map(record => <details key={record.evidenceId} id={`academic-evidence-${record.evidenceId}`} open={openedEvidence === record.evidenceId ? true : undefined} className={css.card}>
      <summary>{record.evidenceId} · {t(record.level)}</summary><p>{record.sourcedStatement}</p>
      {record.verbatimExcerpt.status === 'available' ? <blockquote>{record.verbatimExcerpt.value}</blockquote> : <p>{t('excerptUnavailable')}</p>}
      <p>{t('source')}: {record.sourceProvider} · {/^(https?):\/\//i.test(record.sourceUrl)
        ? <a href={record.sourceUrl} target="_blank" rel="noopener noreferrer">{record.sourceUrl}</a> : record.sourceUrl}</p>
      <p>{t('version')}: {record.workVersionId}</p><p>{t('locator')}: {record.sourceLocatorId}</p>
      <p>{t('retrievedAt')}: {record.retrievedAt}</p>
      {record.qualityNotes.length > 0 && <><h5>{t('qualityNotes')}</h5><Lines values={record.qualityNotes} empty={t('noIssues')} /></>}
    </details>)}
  </section>
}
