/** Retained Session types for reading historical academic domain maps. */
import type {} from '@deepseek-ai/dsh-llm'
import type { EvidenceModelRequest, EvidenceModelResult } from '@deepseek-ai/dsh-academic-workflow'
import type { AcademicDomainSurveyView } from './types.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** Complete source-grounded survey instructions remain readable without this producer. @persistenceAttribution */
    'academic-domain-survey': { kind: 'academic-domain-survey' }
  }
}

interface SurveyModelRequest extends Omit<EvidenceModelRequest, 'source'> {
  readonly planId: string
}
interface SurveyModelResult extends Omit<EvidenceModelResult, 'source'> {
  readonly planId: string
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** Exact bounded clustering input and model route. */
    'academic/domain-survey-request-v1': SurveyModelRequest
    /** Settled clustering response or failure. */
    'academic/domain-survey-result-v1': SurveyModelResult
    /** Verified map committed after all reviewed queries and the model result settle. */
    'academic/domain-survey-completed-v1': AcademicDomainSurveyView
  }
}
