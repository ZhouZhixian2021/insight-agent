/** Read-only results from domain surveys saved by earlier versions. */
import { useEffect, useState } from 'react'
import type { AcademicDomainSurveyRequest, AcademicDomainSurveyView } from '@deepseek-ai/dsh-api-academic-research-controller/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'

/** Load one map saved under its original plan identity. */
export interface DomainSurveyRemote {
  getDomainSurvey: (request: AcademicDomainSurveyRequest) => Promise<AcademicDomainSurveyView>
}

/** A historical card reads its saved result when opened. */
export function DomainSurveyCard({ sessionId, expectedPlanId, getDomainSurvey, t }:
  DomainSurveyRemote & PropsLocale<'academicRun'> & { sessionId: AcademicDomainSurveyRequest['sessionId']; expectedPlanId: string }) {
  const [view, setView] = useState<AcademicDomainSurveyView>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    let current = true
    void getDomainSurvey({ sessionId, planId: expectedPlanId }).then((saved) => {
      if (current) setView(saved)
    }, (cause: unknown) => {
      if (current) setError(cause instanceof Error ? cause.message : t('requestFailed'))
    })
    return () => { current = false }
  }, [sessionId, expectedPlanId, getDomainSurvey, t])
  if (error !== undefined) return <p role="alert">{error}</p>
  if (view === undefined) return <p role="status">{t('backgroundLoading')}</p>
  const paperById = new Map(view.result.papers.map(paper => [paper.workId, paper]))
  return <>
    <details><summary>{t('surveyPlan')}</summary>
      <p>{view.topic} · {view.scope}</p>
      <p>{view.selection.startYear}–{view.selection.endYear} · {view.selection.dateBasis} · {view.selection.includedVersionTypes.join(', ')}</p>
      <p>{t('surveyBudget')}: {view.result.queries.length} / {view.limits.maximumCandidates} / {view.limits.maximumElapsedMinutes}</p>
      <ol>{view.result.queries.map(query => <li key={`${query.roundIndex}:${query.expression}`}>
        {t(query.purpose === 'discovery' ? 'surveyDiscovery' : 'surveyOmission')} · {query.expression}
      </li>)}</ol>
    </details>
    <section aria-label={t('surveyMap')}>
      <h4>{t('surveyMap')} · {t(view.result.status === 'mapped' ? 'surveyMapped' : 'surveyIncomplete')}</h4>
      <p>{t('surveyCandidates')}: {view.result.papers.length} · {t('surveyDirections')}: {view.result.map.directions.length}</p>
      <p>{t('surveyExcluded')}: {view.result.excludedByPolicy ?? 0}</p>
      {view.result.map.directions.map(direction => <details key={direction.directionId}>
        <summary>{direction.label} · {direction.supports.length} {t('surveySupports')}</summary>
        <p>{direction.definition}</p>
        <ul>{direction.supports.map((support, index) => <li key={`${support.workId}:${index}`}>
          <strong>{paperById.get(support.workId)?.title ?? support.workId}</strong>
          <blockquote>{support.quote}</blockquote>
          <small>{support.field} · {paperById.get(support.workId)?.workVersionId} · {paperById.get(support.workId)?.publicationDate ?? t('surveyUnknownDate')} · {paperById.get(support.workId)?.sourceRecords?.map(record => `${record.provider}:${record.recordId}`).join(', ')}</small>
        </li>)}</ul>
      </details>)}
      {view.result.map.unclassifiedWorkIds.length > 0 && <details><summary>{t('surveyUnclassified')} · {view.result.map.unclassifiedWorkIds.length}</summary>
        <ul>{view.result.map.unclassifiedWorkIds.map(id => <li key={id}>{paperById.get(id)?.title ?? id}</li>)}</ul>
      </details>}
      {view.result.limitations.length > 0 && <details open><summary>{t('surveyLimitations')}</summary>
        <ul>{view.result.limitations.map((limit, index) => <li key={index}>{limit}</li>)}</ul>
      </details>}
    </section>
  </>
}
