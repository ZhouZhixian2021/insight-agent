import { getDocument, OPS, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { locatePdfPlots, pdfFigureLayout, vectorPlotGroups, type PdfBox } from './pdf-figure-layout.ts'

type Page = Awaited<ReturnType<Awaited<ReturnType<typeof getDocument>['promise']>['getPage']>>
interface Bounds {
  isEmpty(i: number): boolean
  minX(i: number): number
  minY(i: number): number
  maxX(i: number): number
  maxY(i: number): number
}
type Surface = { canvas: HTMLCanvasElement & { toBuffer(format: 'image/png'): Buffer } }

interface PaperFigurePng { data: Buffer; mediaType: 'image/png' }
interface PaperFigurePdf {
  close(): Promise<void>
  renderFigure(pageNumber: number, number: string, signal?: AbortSignal): Promise<PaperFigurePng | undefined>
  render(pageNumber: number, signal?: AbortSignal): Promise<PaperFigurePng>
}

/** Open the original PDF and retain layout for one active page. Call close on completion or cancellation.
 * @param bytes Exact original paper version.
 * @returns Per-figure rendering and an explicitly separate whole-page context renderer.
 */
export async function openPaperFigurePdf(bytes: Uint8Array): Promise<PaperFigurePdf> {
  const loading = getDocument({ data: new Uint8Array(bytes), verbosity: VerbosityLevel.ERRORS })
  try {
    const doc = await loading.promise
    const factory = doc.canvasFactory as { create(w: number, h: number): Surface; destroy(surface: Surface): void }
    function paint(page: Page, scale: number, area: PdfBox, signal?: AbortSignal): Promise<Buffer>
    function paint(page: Page, scale: number, area: PdfBox, signal: AbortSignal | undefined, record: true): Promise<undefined>
    async function paint(page: Page, scale: number, area: PdfBox, signal?: AbortSignal, record = false) {
      signal?.throwIfAborted()
      const surface = factory.create(Math.ceil((area.right - area.x) * scale), Math.ceil((area.bottom - area.y) * scale))
      try {
        const task = page.render({
          canvas: surface.canvas, viewport: page.getViewport({ scale }),
          transform: [1, 0, 0, 1, -area.x * scale, -area.y * scale], recordOperations: record,
        })
        const cancel = () => { task.cancel() }
        signal?.addEventListener('abort', cancel, { once: true })
        try { await task.promise; signal?.throwIfAborted() }
        finally { signal?.removeEventListener('abort', cancel) }
        return record ? undefined : surface.canvas.toBuffer('image/png')
      } finally { factory.destroy(surface) }
    }
    const whole = (page: Page) => {
      const { width, height } = page.getViewport({ scale: 1 })
      return { x: 0, y: 0, right: width, bottom: height }
    }
    async function locate(page: Page, signal?: AbortSignal) {
      const unit = page.getViewport({ scale: 1 })
      const layout = pdfFigureLayout((await page.getTextContent()).items, unit)
      await paint(page, 1, whole(page), signal, true)
      const bounds = page.recordedBBoxes as Bounds | null
      const ops = await page.getOperatorList()
      const forms: PdfBox[] = [], paths: PdfBox[] = []
      const objects: Set<number> = new Set([
        OPS.paintFormXObjectBegin, OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject,
      ])
      for (const [i, op] of ops.fnArray.entries()) {
        if (!bounds || bounds.isEmpty(i) || !objects.has(op) && op !== OPS.constructPath) continue
        const b = { x: bounds.minX(i) * unit.width, y: bounds.minY(i) * unit.height,
          right: bounds.maxX(i) * unit.width, bottom: bounds.maxY(i) * unit.height }
        if (objects.has(op)) forms.push(b)
        else if ((b.right - b.x) * (b.bottom - b.y) < unit.width * unit.height * .82) paths.push(b)
      }
      const areas = locatePdfPlots(unit, layout, forms)
      if (areas.size < layout.captions.length) {
        for (const [cap, box] of locatePdfPlots(unit, layout, vectorPlotGroups(paths))) if (!areas.has(cap)) areas.set(cap, box)
      }
      return { page, layout, areas }
    }
    let cached: Awaited<ReturnType<typeof locate>> | undefined
    return {
      close: () => loading.destroy(),
      async renderFigure(pageNumber: number, number: string, signal?: AbortSignal) {
        signal?.throwIfAborted()
        if (cached?.page.pageNumber !== pageNumber) {
          cached?.page.cleanup()
          cached = await locate(await doc.getPage(pageNumber), signal)
        }
        const matches = cached.layout.captions.filter(c => c.number === number)
        const [caption] = matches
        const box = caption && matches.length === 1 ? cached.areas.get(caption) : undefined
        if (!box) return undefined
        const scale = Math.min(5, 2048 / Math.max(box.right - box.x, box.bottom - box.y))
        const data = await paint(cached.page, scale, box, signal)
        return { data, mediaType: 'image/png' as const }
      },
      async render(pageNumber: number, signal?: AbortSignal) {
        const page = await doc.getPage(pageNumber), box = whole(page)
        const data = await paint(page, Math.min(2.5, 1800 / Math.max(box.right, box.bottom)), box, signal)
        return { data, mediaType: 'image/png' as const }
      },
    }
  } catch (error: unknown) { await loading.destroy(); throw error }
}
