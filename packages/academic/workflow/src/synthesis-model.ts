import { academicWritingMaterials, capturedPaperImages, isReadingRun } from './authored-material.ts'
import { writeAcademicDocument } from './authored-document.ts'
import type { AcademicTraceObserver } from './trace.ts'
/** Session-backed question synthesis, reusing the extraction transport's durability and budgets. */
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage, type LlmCallConfig } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { compactSynthesisPrompt, parseSynthesisDraft, SynthesisError, synthesisPrompt, synthesisRepairPrompt,
  type AcademicSynthesisDraft, type AcademicSynthesisInput,
  type RejectedSynthesisStatement } from '@deepseek-ai/dsh-academic-analysis'
import { createLoggedModelRunner, ModelOutputLimitError } from './model-call.ts'
import type { EvidenceModelPolicy, EvidenceModelRequest, EvidenceModelResult } from './model-types.ts'

/** Exact synthesis input and resolved dispatch configuration, durably written before streaming. */
export interface SynthesisModelRequest extends Omit<EvidenceModelRequest, 'source'> {
  readonly input: AcademicSynthesisInput
}

/** Settled synthesis attempt; validation covers structure and references, never semantic review. */
export interface SynthesisModelResult extends Omit<EvidenceModelResult, 'source' | 'status'> {
  readonly retrievalRunId: AcademicSynthesisInput['retrievalRunId']
  readonly status: EvidenceModelResult['status'] | 'partially_validated'
  /** Present after complete JSON parsing; earlier logs and transport failures omit this field. */
  readonly rejectedStatements?: readonly RejectedSynthesisStatement[]
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** Log-only approved Brief, admitted evidence and exact synthesis model request. */
    'academic/synthesis-request': SynthesisModelRequest
    /** Log-only synthesis settlement, raw output, usage and request sequence. */
    'academic/synthesis-result': SynthesisModelResult
  }
}

async function prepareReadingReport(ctx: Context, session: Session, input: AcademicSynthesisInput, signal?: AbortSignal) {
  const store = ctx.get('attachments')
  let captured: ReturnType<typeof capturedPaperImages> = new Map()
  if (store && input.analysisInput.evidenceRecords.some(e => e.extractionMethod.method === 'paper-figure-reading')) {
    try {
      const persistence = ctx.get('sessionPersistence')
      if (!persistence) throw new Error('Session persistence is unavailable.')
      await using reader = await persistence.open(session.id, 'read')
      const { events } = await reader.read(undefined, undefined, signal ? { signal } : undefined)
      captured = capturedPaperImages(events, input)
    } catch (cause) {
      signal?.throwIfAborted()
      throw new SynthesisError('读取本轮论文的原图记录失败，写作请求尚未发出。已保存的提要和读图记录可用于重试。',
        'SYNTHESIS_FIGURE_RECORD_READ_FAILED', { cause })
    }
  }
  try {
    return { store, prepared: await academicWritingMaterials(input, captured) }
  } catch (cause) {
    signal?.throwIfAborted()
    throw new SynthesisError('组装论文材料、写作要求和参考报告时失败，写作请求尚未发出。已保存的论文材料可用于重试。',
      'SYNTHESIS_MATERIAL_PREPARATION_FAILED', { cause })
  }
}

/**
 * Bind question synthesis to the selected Session model without a provider-specific API.
 * @param ctx DSH model and durable Session services.
 * @param session Live Session owning the request and response records.
 * @param config Selected model and output-token budget.
 * @param policy Bounded output-limit, invalid-response and transient-failure recovery policy.
 * @param traceObserver Optional safe diagnostic sink.
 * @returns An adapter retaining valid paragraphs and recording local rejections; no template fallback or reference weakening.
 */
export function createModelSynthesisGenerator(ctx: Context, session: Session, config: LlmCallConfig,
  policy: EvidenceModelPolicy, traceObserver?: AcademicTraceObserver):
(input: AcademicSynthesisInput, signal?: AbortSignal) => Promise<AcademicSynthesisDraft> {
  return async (input: AcademicSynthesisInput, signal?: AbortSignal): Promise<AcademicSynthesisDraft> => {
    let draft: AcademicSynthesisDraft | undefined
    const message = (text: string) => createUserMessage({ source: { kind: 'academic-workflow' },
      content: [{ type: 'text', text }] })
    if (isReadingRun(input)) {
      const { store, prepared } = await prepareReadingReport(ctx, session, input, signal)
      const htmlRun = createLoggedModelRunner<string>(ctx, session, config,
        { ...policy, retryInvalidOutput: false, retryOutputLimit: false }, traceObserver)
      return writeAcademicDocument(input, prepared, async (user, _attempt, correction, validate) => {
        let received = ''
        try {
          const raw = await htmlRun({ trace: { stage: 'analysis', operation: 'synthesis' }, fitOutputToContext: true,
            messages: [message((correction ? '只修订 repair 数组列出的 HTML 片段。返回 JSON 数组 [{"id":"R1","html":"与原片段同根标签的修订片段"}]。\n' : '') + user)],
            ...(signal && { signal }), parse(text) {
              received = text
              const issues = validate(text)
              if (issues.length) throw new SynthesisError(issues.join(' '), 'SYNTHESIS_INVALID_MODEL_OUTPUT')
              return text
            }, appendRequest: data => session.append('academic/synthesis-request', { input, ...data }),
            appendResult: data => session.append('academic/synthesis-result', { retrievalRunId: input.retrievalRunId, ...data }) })
          return { text: raw, error: null }
        } catch (error) {
          if (error instanceof SynthesisError && error.code === 'SYNTHESIS_INVALID_MODEL_OUTPUT') return { text: received, error: 'invalid_output' }
          if (error instanceof ModelOutputLimitError && !correction) return { text: '', error: 'output_limit' }
          throw error
        }
      }, async (ref, active) => {
        if (!store) throw Error('原图附件服务不可用。')
        return (await store.readImage(ref, active)).data
      }, signal)
    }
    const run = createLoggedModelRunner<AcademicSynthesisDraft>(ctx, session, config, policy, traceObserver)
    try {
      return await run({
        fitOutputToContext: input.analysisInput.evidenceCards.some(card => card.reviewedParagraphs !== undefined),
        trace: { stage: 'analysis', operation: 'synthesis' }, messages: [message(synthesisPrompt(input))],
        outputLimitRetryMessages: [message(compactSynthesisPrompt(input))],
        invalidOutputRetryMessages: (error, compact) => [message(synthesisRepairPrompt(input,
          error instanceof SynthesisError ? error.message : 'The response failed structural validation.', compact))],
        ...signal === undefined ? {} : { signal },
        parse: (text) => { draft = parseSynthesisDraft(text, input); return draft },
        appendRequest: data => session.append('academic/synthesis-request', { input, ...data }),
        appendResult: data => session.append('academic/synthesis-result', { retrievalRunId: input.retrievalRunId, ...data,
          ...draft === undefined ? {} : { rejectedStatements: draft.rejectedStatements },
          ...data.status !== 'validated' || draft === undefined ? {} : draft.statements.length === 0
            ? { status: 'failed', errorCode: 'SYNTHESIS_NO_VALID_STATEMENTS' }
            : { status: draft.rejectedStatements.length > 0 ? 'partially_validated' : 'validated' },
        }),
      })
    } catch (error: unknown) {
      if (error instanceof ModelOutputLimitError) {
        throw new SynthesisError('最终报告输出达到模型上限；完整请求和压缩恢复请求均未返回完整 JSON。', 'SYNTHESIS_MODEL_OUTPUT_LIMIT')
      }
      throw error
    }
  }
}
