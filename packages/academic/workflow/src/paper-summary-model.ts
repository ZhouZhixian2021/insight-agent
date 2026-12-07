/** DSH model and Session adapter for summary writing and independent source review. */
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage, type LlmCallConfig, type Message } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { EvidenceError, type EvidenceExtractionInput } from '@deepseek-ai/dsh-academic-evidence'
import type { CoverageModelBudget } from './coverage-types.ts'
import { reportPaperEvidenceProgress } from './evidence-progress.ts'
import { createLoggedModelRunner } from './model-call.ts'
import type { EvidenceExtractionModelPolicy, PaperEvidenceProgressObserver } from './model-types.ts'
import { createPdfRenderAdmission, preparePaperImages, paperImageBlocks, type PaperImage, type PaperMaterialReaders } from './paper-figures.ts'
import { readReviewedPaper, validateSummaryEnvelope } from './paper-summary.ts'
import type { AcademicTraceObserver } from './trace.ts'

/**
 * Bind the independent reading and review calls to the same paper and durable Session.
 * @param ctx Model, token meter and persistence services.
 * @param session Research Session owning exact prompts and model responses.
 * @param config Selected academic model route.
 * @param policy Attempt count and transient failure recovery for reading and review.
 * @param input Parsed source with question hints and stable version/hash.
 * @param signal Cancellation for all calls on this paper.
 * @param onProgress Optional paper activity observer.
 * @param trace Optional research trace observer.
 * @param budget Approved model allowance for supplementary reads.
 * @param supplemental Whether the source contains only selected passages.
 * @param materials Shared call admission and approved HTML image transport.
 * @returns Paper summary, original source records and unresolved paragraph diagnostics.
 */
export async function generateReviewedPaper(ctx: Context, session: Session, config: LlmCallConfig,
  policy: EvidenceExtractionModelPolicy, input: EvidenceExtractionInput, signal?: AbortSignal,
  onProgress?: PaperEvidenceProgressObserver, trace?: AcademicTraceObserver, budget?: CoverageModelBudget,
  supplemental = false, materials?: PaperMaterialReaders) {
  const llm = ctx.get('llm'), meter = ctx.get('tokenMeter')
  if (!llm || !meter) throw new Error('Paper summaries require the academic model and token meter.')
  const route = await llm.prepareCall(config, signal)
  const context = route.context?.contextWindow, output = route.config.maxTokens
  if (!context || !output) throw new EvidenceError('Unknown academic model context or output size.', 'EVIDENCE_MODEL_BUDGET_UNKNOWN')
  const assets = !supplemental && input.figures?.length
    ? route.inputModalities?.includes('image') ? await preparePaperImages(ctx, input, materials?.fetch,
      materials?.reservePdfRender ?? createPdfRenderAdmission(signal), trace, signal)
      : { images: [], notes: ['当前模型线路仅使用论文文字，原图未传入。'] } : { images: [], notes: [] }
  const pricing = llm.imageRequestPricing(route.config.provider, route.config.model)
  const estimateMessage = (msg: Message) => {
    if (!pricing || msg.role !== 'user') return meter.estimateMessage(msg)
    const images = msg.content.filter(b => b.type === 'image')
    if (!images.length) return meter.estimateMessage(msg)
    const prices = pricing.priceImages(images)
    if (prices.length !== images.length) throw Error('Incomplete visual token estimate for this paper.')
    let i = 0
    const content = msg.content.map((block) => {
      if (block.type !== 'image') return block
      const price = prices[i++]
      if (!price) throw Error('Incomplete visual token estimate for this paper.')
      return { type: 'text' as const, text: price.text }
    })
    return meter.estimateMessage({ ...msg, content }) + prices.reduce((n, p) => n + p.visualTokens, 0)
  }
  const message = (prompt: string, images: readonly PaperImage[] = []) => createUserMessage({
    source: { kind: 'academic-workflow' },
    content: [{ type: 'text', text: prompt }, ...paperImageBlocks(images)],
  })
  const replyEnvelope = Math.min(output, meter.estimateMessage(message('{"paragraphs":[{"id":1,"decision":"keep","anchors":[]}]}')))
  // A full paper can take longer than scope screening while the provider is still streaming.
  const run = createLoggedModelRunner<string>(ctx, session, config, {
    maxAttempts: policy.maxAttempts,
    ...(policy.transientRetry && { transientRetry: policy.transientRetry }),
  }, trace, materials && (s => materials.queue.reserve('text', s)))
  const { academicWorkId, workVersionId, contentHash, sourceProvider, sourceUrl, retrievedAt } = input
  const source = {
    academicWorkId, workVersionId, contentHash, sourceProvider, sourceUrl, retrievedAt,
    extractionMethod: { method: 'reviewed-paper-summary', methodVersion: '1' },
  }
  return readReviewedPaper(input, {
    fits: (prompt, images) => estimateMessage(message(prompt, images)) + replyEnvelope <= context,
    call: (phase, prompt, images) => {
      reportPaperEvidenceProgress(onProgress, {
        operation: phase, batchIndex: null, batchCount: null, attempt: null,
        maximumAttempts: null, lastFailure: null, validatedEvidenceRecords: 0, rejectedEvidenceDrafts: 0,
      })
      return run({
        messages: [message(prompt, images)], fitOutputToContext: true, estimateMessage, trace: { stage: 'extraction', operation: phase, academicWorkId, workVersionId },
        ...(signal ? { signal } : {}), ...(budget ? { dispatchBudget: budget } : {}), parse: text => validateSummaryEnvelope(text, phase),
        appendRequest: data => session.append('academic/evidence-request', { ...data, source, phase }),
        appendResult: data => session.append('academic/evidence-result', { ...data, source, phase }),
      })
    },
  }, signal, supplemental, assets.images, assets.notes)
}
