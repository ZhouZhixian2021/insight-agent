/** Filters change only the visible subset; producer queue order and scoring remain intact. */
import { useState } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { AcademicQ6CandidateEvaluationView } from '@deepseek-ai/dsh-api-academic-research-controller/types'
import type { Q6CandidateData } from './q6-types.ts'
import css from './RunPanel.module.css'

const priorities = ['p0', 'p1', 'p2', 'excluded'] as const
const pageSize = 20
const scores = ['topicRelevance', 'questionMatch', 'evidencePotential', 'methodMatch', 'workTypeFit', 'sourceQuality', 'recency', 'fulltextAvailability'] as const

/**
 * Explain the authoritative queues using shared evaluations and trusted metadata.
 * @param props Formal or synthetic candidate facts and localized copy.
 * @returns Read-only priority groups with local search and inspectable reasons.
 */
export function Q6Candidates({ data, t }: PropsLocale<'academicRun'> & { readonly data: Q6CandidateData }) {
  const [query, setQuery] = useState('')
  const [priority, setPriority] = useState('all')
  const [limit, setLimit] = useState(pageSize)
  const ranking = data.rankingResult
  const evaluations = new Map(ranking.evaluations.map(item => [item.workVersionId, item]))
  const works = new Map(data.works?.map(work => [work.academicWorkId, work]))
  const matches = (item: AcademicQ6CandidateEvaluationView) => [item.academicWorkId, item.workVersionId,
    works.get(item.academicWorkId)?.title ?? '', t(`q6_${item.classification}`),
    ...item.decisionReasons, ...item.matchedQuestions].join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
  const visible = priorities.filter(key => priority === 'all' || priority === key)
  const results = visible.flatMap(key => ranking.queues[key].flatMap((id, index) => {
    const item = evaluations.get(id)
    return !item || matches(item) ? [{ key, id, index }] : []
  }))
  const shown = results.slice(0, limit)
  return <section aria-label={t('q6_candidates')}>
    <h3>{t('q6_candidates')}</h3><p className={css.notice}>{t('q6_candidateNotice')}</p>
    <div className={css.controls}>
      <label>{t('q6_candidateSearch')}<input type="search" value={query} onChange={(e) => { setQuery(e.target.value); setLimit(pageSize) }} /></label>
      <label>{t('q6_priorityFilter')}<select value={priority} onChange={(e) => { setPriority(e.target.value); setLimit(pageSize) }}>
        <option value="all">{t('q6_allQueues')}</option>{priorities.map(key => <option key={key} value={key}>{t(`q6_${key}`)}</option>)}
      </select></label>
    </div>
    {data.works === undefined && <p>{t('q6_missingTitles')}</p>}
    {visible.map(key => <section key={key} aria-label={t(`q6_${key}`)}>
      <h4>{t(`q6_${key}`)} · {ranking.queues[key].length}</h4>
      {ranking.queues[key].length === 0 && <p>{t('q6_emptyQueue')}</p>}
      <ol>{shown.filter(row => row.key === key).map(({ id, index }) => {
        const item = evaluations.get(id)
        if (item === undefined) return <li key={id}>{id} · {t('q6_missingEvaluation')}</li>
        const assessment = data.assessments.find(a => a.academicWorkId === item.academicWorkId)
        const work = works.get(item.academicWorkId)
        const version = data.versions?.find(v => v.workVersionId === item.workVersionId)
        return <li className={css.card} key={id} value={index + 1}>
          <h5>{work?.title ?? item.workVersionId}</h5><p>{item.academicWorkId} · {item.workVersionId} · {t(`q6_${item.classification}`)}</p>
          {work !== undefined && <p>{work.authors.join(', ')}</p>}
          {version !== undefined && <p>{t('version')}: {version.versionType} · {version.versionLabel.status === 'available'
            ? version.versionLabel.value : t('progressUnknown')}</p>}
          <p>{t('q6_totalScore')}: {item.score.total} · {t('q6_hardFilter')}: {t(`q6_${item.hardFilter.status}`)}</p>
          <p>{t('coveredQuestions')}: {item.matchedQuestions.join('；') || t('q6_none')}</p>
          <ul>{item.decisionReasons.map((reason, i) => <li key={i}>{reason}</li>)}</ul>
          <ul>{item.hardFilter.reasons.map((reason, i) => <li key={i}>{t(`q6_reason_${reason.code}`)}{reason.detail !== undefined && <> · {reason.detail}</>}</li>)}</ul>
          <p>{t('q6_fulltextFact')}: {t(`q6_${item.fulltextAvailability.status}`)}</p>
          {item.fulltextAvailability.status !== 'resolvable' && <p>{item.fulltextAvailability.reason}</p>}
          <details><summary>{t('q6_details')}</summary>
            <dl className={css.stats}>{scores.map(score => <div key={score}><dt>{t(`q6_score_${score}`)}</dt>
              <dd>{item.score[score]} / {data.plan.rankingPolicy.weights[score]}</dd></div>)}</dl>
            <p>{t('q6_thresholds')}: {(['p0', 'p1', 'p2'] as const).map(p => `${t(`q6_${p}`)} ≥ ${data.plan.rankingPolicy.thresholds[p]}`).join(' · ')}</p>
            <p>{t('q6_diversity')}: {item.diversityTags.join(', ') || t('q6_none')}</p>
            <h5>{t('q6_discoveredBy')}</h5>
            <ul>{item.discoveredBy.map(source => <li key={source}>
              {source} · {data.plan.queries.find(q => q.searchQueryId === source)?.expression ?? t('progressUnknown')}
            </li>)}</ul>
            <h5>{t('q6_abstract')}</h5><p>{assessment === undefined ? t('progressUnknown')
              : assessment.abstract.status === 'available' ? assessment.abstract.value : `${t(`q6_${assessment.abstract.status}`)}: ${assessment.abstract.reason ?? t('progressUnknown')}`}</p>
            <h5>{t('q6_keywords')}</h5><p>{assessment === undefined ? t('progressUnknown')
              : assessment.keywords.status === 'available' ? assessment.keywords.value.join(', ') : `${t(`q6_${assessment.keywords.status}`)}: ${assessment.keywords.reason ?? t('progressUnknown')}`}</p>
          </details>
        </li>
      })}</ol>
    </section>)}
    {results.length === 0 && <p role="status">{t('q6_noMatches')}</p>}
    {results.length > limit && <button type="button" onClick={() => { setLimit(n => n + pageSize) }}>
      {t('moreCandidates')} · {shown.length} / {results.length}</button>}
    <h4>{t('limits')}</h4><ul>{ranking.limitations.map((limit, i) => <li key={i}>{limit}</li>)}</ul>
  </section>
}
