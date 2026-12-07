/** Prepare figure attachments for the same request that reads or reviews their paper. */
import type { Context } from '@deepseek-ai/cordis'
import { MaterialWorkQueue, type ContentBlock } from '@deepseek-ai/dsh-llm'
import { createSourceLocator, openPaperFigurePdf, type EvidenceExtractionInput, type PaperFigure } from '@deepseek-ai/dsh-academic-evidence'
import type { FigureLocator } from '@deepseek-ai/dsh-academic-model'
import type { DraftPipelineAdapters } from './pipeline-types.ts'
import { traceAcademicOperation, type AcademicTraceObserver } from './trace.ts'

export interface PaperMaterialReaders {
  queue: MaterialWorkQueue
  fetch: DraftPipelineAdapters['fetchFigure']
  reservePdfRender: NonNullable<DraftPipelineAdapters['reservePdfRender']>
}

/** Limit open PDF renderers across the papers served by this owner, independently of model requests.
 * @param lifetime Owner cancellation signal. Individual papers may supply their own signal.
 * @returns FIFO admission for two documents; release each reservation after the document closes.
 */
export function createPdfRenderAdmission(lifetime = new AbortController().signal): PaperMaterialReaders['reservePdfRender'] {
  const queue = new MaterialWorkQueue(2, lifetime)
  return signal => queue.reserve('image', signal)
}
export type PaperImageRef = Extract<ContentBlock, { type: 'image' }>['attachment']
export interface PaperImage {
  id: number
  segmentId: number
  figure: PaperFigure
  locator: FigureLocator
  view: 'crop' | 'article' | 'page-context'
  attachment: PaperImageRef
}

/** Each image block is preceded by its immutable figure identities, including co-located page context. */
export function paperImageBlocks(images: readonly PaperImage[]): ContentBlock[] {
  const groups = new Map<string, [PaperImage, ...PaperImage[]]>()
  for (const image of images) {
    const key = image.attachment.attachmentId
    const group = groups.get(key)
    if (group) group.push(image)
    else groups.set(key, [image])
  }
  return [...groups.values()].flatMap(group => [
    {
      type: 'text', text: JSON.stringify({
        paperFigures: group.map(i => ({
          id: i.id, locatorId: i.locator.sourceLocatorId, ...i.figure, view: i.view, passage: i.segmentId,
        })),
      }),
    },
    { type: 'image', attachment: group[0].attachment },
  ])
}

/** Prepare one paper's images in page order; a failed figure leaves the rest of the paper readable.
 * @param ctx Attachment service serving the active academic Agent.
 * @param source Parsed source and immutable version.
 * @param fetchImage Approved transport for original HTML figures.
 * @param reservePdfRender Admission shared by papers opening a PDF for rendering.
 * @param trace Observer of individual asset loads.
 * @param signal Owning paper's cancellation signal.
 * @returns Successfully captured images and precise limitations.
 */
export async function preparePaperImages(ctx: Context, source: EvidenceExtractionInput, fetchImage: PaperMaterialReaders['fetch'],
  reservePdfRender: PaperMaterialReaders['reservePdfRender'], trace?: AcademicTraceObserver, signal?: AbortSignal) {
  const images: PaperImage[] = [], notes: string[] = []
  const store = ctx.get('attachments')
  if (!store) return { images, notes: ['当前附件服务不可用，提要仅依据论文文字。'] }
  using _renderSlot = source.figurePdfBytes && source.figures?.some(f => f.kind === 'pdf')
    ? { [Symbol.dispose]: await reservePdfRender(signal) } : undefined
  let pdf: ReturnType<typeof openPaperFigurePdf> | undefined
  const pages = new Map<number, PaperImageRef>(), originals = new Map<string, PaperImageRef>()
  const { academicWorkId, workVersionId, contentHash } = source
  try {
    for (const [index, f] of (source.figures ?? []).entries()) {
      signal?.throwIfAborted()
      try {
        const result = await traceAcademicOperation({ stage: 'extraction', operation: 'paper_figure_load', academicWorkId, workVersionId }, trace, async () => {
          if (f.kind === 'pdf') {
            if (!source.figurePdfBytes) throw Error('缺少原始 PDF')
            pdf ??= openPaperFigurePdf(source.figurePdfBytes)
            const document = await pdf
            const crop = await document.renderFigure(f.page, f.number, signal)
            if (crop) return { attachment: await store.saveImage(crop), view: 'crop' as const }
            let context = pages.get(f.page)
            if (!context) { context = await store.saveImage(await document.render(f.page, signal)); pages.set(f.page, context) }
            return { attachment: context, view: 'page-context' as const }
          }
          if (!fetchImage) throw Error('全文提供方无法读取图片')
          let attachment = originals.get(f.url)
          if (!attachment) { attachment = await store.saveImage(await fetchImage(f.url, signal)); originals.set(f.url, attachment) }
          return { attachment, view: 'article' as const }
        }, signal)
        if (result.view === 'page-context') notes.push('图 ' + f.number + ' 的独立边界未能确定，使用原页供阅读，报告可引用论文页。')
        // Anchor to a readable segment even when a figure page has no text or the HTML caption is separate.
        const readable = source.segments.map((segment, i) => ({ ...segment, id: i + 1 })).filter(s => s.locator.kind !== 'abstract')
        const caption = readable.find(s => s.text.includes(f.caption))
        let segmentId = caption?.id ?? readable[0]?.id ?? 1
        if (f.kind === 'pdf') {
          let distance = Infinity
          for (const segment of readable) {
            if (!('pdfPage' in segment.locator) || !segment.locator.pdfPage) continue
            const diff = Math.abs(segment.locator.pdfPage - f.page)
            if (diff < distance) { segmentId = segment.id; distance = diff }
          }
        }
        const locator = createSourceLocator({
          workVersionId, contentHash, kind: 'figure', figureNumber: f.number, title: f.caption,
          ...(f.kind === 'pdf' && { pdfPage: f.page }),
        })
        if (locator.kind !== 'figure') throw Error('Expected a figure locator.')
        images.push({ id: index + 1, segmentId, figure: f, locator, ...result })
      } catch (error: unknown) {
        signal?.throwIfAborted()
        notes.push('图 ' + f.number + ' 未读取：' + (error instanceof Error ? error.message : String(error)))
      }
    }
  } finally { await (await pdf?.catch(() => undefined))?.close() }
  return { images, notes }
}
