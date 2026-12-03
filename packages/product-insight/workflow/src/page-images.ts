/** Original figures shared by page readers and the offline report. */
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { MaterialWorkQueue, type ImageBlock, type LlmCallConfig, type PreparedLlmCall } from '@deepseek-ai/dsh-llm'
import { cropProductImageDetail, fetchProductImage, type FigureDetailRegion, type ProductPageImage } from '@deepseek-ai/dsh-product-insight-source'
import type { Session } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import type { ProductImageCard } from './report.ts'

/** Draft observation; the marker is written only after an independent review using its original pixels. */
export type FigureObservation = Pick<ProductImageCard, 'summary' | 'facts'> & { reviewedAgainstOriginal?: true }
type Asset = { imageUrl: string; attachment: ImageBlock['attachment']; dataUrl: string }
/** A native model attachment identified within a single captured page. */
export interface PageFigure {
  readonly id: number
  readonly source: ProductPageImage
  readonly attachment: ImageBlock['attachment']
}
/** Usable originals for one page; image preparation failures are recorded per occurrence. */
export interface PageFigures {
  readonly items: readonly PageFigure[]
  detail(figure: PageFigure, region: FigureDetailRegion): Promise<PageFigure | undefined>
  save(figure: PageFigure, result: FigureObservation | { error: string }): void
  flush(): Promise<void>
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** Exact original for offline export and the normalized attachment sent to the model. */
    'product/page-image-asset-v1': Asset & { planId: string }
    /** A page reader's observation, decorative image or individual acquisition failure. */
    'product/page-image-observation-v1': {
      planId: string
      source: ProductPageImage
      contentHash: string
      provider: string
      model: string
    } & (FigureObservation | { error: string })
  }
}

function occurrence(source: ProductPageImage): string {
  return JSON.stringify([source.candidatePageId, source.pageUrl, source.imageUrl, source.caption, source.context])
}

/** Raised only for a recognized multimodal capacity or input restriction. */
export class PageImageInputError extends Error {}

/** Keep originals once per URL and observations per occurrence within their own source page.
 * @param ctx Model capability and immutable image storage.
 * @param session Durable owner of source assets and observations.
 * @param config Selected investigation model.
 * @param planId Approved investigation identity.
 * @param history Previously persisted events in session order.
 * @param persist Commit acquired bytes and results before the page checkpoint.
 * @param progress Publish per-page image failures to the investigation trace.
 * @param signal Investigation cancellation.
 * @returns Per-page figure preparation and ordered report material lookup.
 */
export function productPageFigures(ctx: Context, session: Session, config: LlmCallConfig, planId: string,
  history: readonly SessionEvent[], persist: () => Promise<void>, progress: (message: string) => void, signal: AbortSignal) {
  const downloads = new MaterialWorkQueue(3, signal)
  const assets = new Map<string, Asset>()
  const pending = new Map<string, Promise<Asset>>()
  const details = new Map<string, Promise<PageFigure['attachment'] | undefined>>()
  const legacyOriginals = new Map<string, string>()
  const cards = new Map<string, ProductImageCard>()
  const unchecked = new Map<string, FigureObservation>()
  const latest = new Map<string, SessionEvent<'product/page-image-observation-v1'>['data']>()
  for (const event of history) {
    if (event.type === 'product/page-image-asset-v1' && event.data.planId === planId) assets.set(event.data.imageUrl, event.data)
    if (event.type === 'product/image-reading-v1' && event.data.planId === planId && 'card' in event.data) {
      const card = event.data.card
      if (card.facts.length) {
        unchecked.set(occurrence(event.data.source), card)
        legacyOriginals.set(event.data.source.imageUrl, card.dataUrl)
      }
    }
    if (event.type === 'product/page-image-observation-v1' && event.data.planId === planId) remember(event.data)
  }
  function remember(result: SessionEvent<'product/page-image-observation-v1'>['data']) {
    const source = result.source
    const key = occurrence(source), asset = assets.get(source.imageUrl)
    latest.set(key, result)
    unchecked.delete(key)
    if ('facts' in result && result.facts.length && !result.reviewedAgainstOriginal) unchecked.set(key, result)
    if ('error' in result || !result.reviewedAgainstOriginal || !result.facts.length || !asset) { cards.delete(key); return }
    cards.set(key, { ...source, summary: result.summary, facts: result.facts, dataUrl: asset.dataUrl, id: '' })
  }
  async function original(url: string, active: AbortSignal) {
    const storage = ctx.get('attachments')
    if (!storage) throw new PageImageInputError('原图存储不可用')
    const cached = assets.get(url) ?? pending.get(url)
    if (cached) return cached
    const task = downloads.run('image', async () => {
      const legacy = legacyOriginals.get(url)
      let file: Awaited<ReturnType<typeof fetchProductImage>>
      if (legacy) {
        const mediaType = legacy.slice(5, legacy.indexOf(';base64,'))
        if (mediaType !== 'image/png' && mediaType !== 'image/jpeg' && mediaType !== 'image/webp' && mediaType !== 'image/gif') {
          throw new PageImageInputError('历史图像记录没有可复核的原图')
        }
        file = { mediaType, data: Buffer.from(legacy.slice(legacy.indexOf(',') + 1), 'base64') }
      } else file = await fetchProductImage(url, active)
      active.throwIfAborted()
      const attachment = await storage.saveImage(file)
      active.throwIfAborted()
      const asset = { imageUrl: url, attachment, dataUrl: 'data:' + file.mediaType + ';base64,' + Buffer.from(file.data).toString('base64') }
      session.append('product/page-image-asset-v1', { planId, ...asset })
      // The page request flushes the complete input before any model dispatch.
      assets.set(url, asset)
      return asset
    })
    pending.set(url, task)
    try { return await task } finally { pending.delete(url) }
  }
  return {
    async prepare(sources: readonly ProductPageImage[], contentHash: string, active: AbortSignal): Promise<PageFigures> {
      function record(source: ProductPageImage, result: FigureObservation | { error: string }) {
        const value = { planId, contentHash, source, provider: config.provider, model: config.model, ...result }
        if (isDeepStrictEqual(latest.get(occurrence(source)), value)) return
        session.append('product/page-image-observation-v1', value)
        remember(value)
        if ('error' in result) progress('网页原图未读取：' + source.imageUrl + ' · ' + result.error)
      }
      const llm = ctx.get('llm')
      let route: Promise<PreparedLlmCall> | undefined
      const items = await Promise.all(sources.map(async (source, i) => {
        active.throwIfAborted()
        try {
          if (!llm) throw new PageImageInputError('网页原图所需的模型服务不可用')
          const prepared = await (route ??= llm.prepareCall(config, active))
          active.throwIfAborted()
          if (!prepared.inputModalities?.includes('image')) throw new PageImageInputError('当前模型线路仅接收文字')
          const { attachment } = await original(source.imageUrl, active)
          return { source, id: i + 1, attachment }
        } catch (error) {
          active.throwIfAborted()
          record(source, { error: error instanceof Error ? error.message : String(error) })
          return undefined
        }
      }))
      if (items.some(item => !item)) await persist()
      const groups = new Map<string, [PageFigure, ...PageFigure[]]>()
      for (const figure of items) {
        if (!figure) continue
        const key = JSON.stringify([figure.attachment.attachmentId, figure.source.caption, figure.source.context])
        const prior = groups.get(key)
        if (prior) prior.push(figure)
        else groups.set(key, [figure])
      }
      const originals = new Map([...groups.values()].map(group => [group[0], group] as const))
      return { items: [...originals.keys()], async detail(figure, region) {
        const asset = assets.get(figure.source.imageUrl), storage = ctx.get('attachments')
        if (!asset || !storage) return undefined
        const key = JSON.stringify([asset.imageUrl, region])
        let task = details.get(key)
        if (!task) {
          task = downloads.run('image', async () => {
            active.throwIfAborted()
            const bytes = Buffer.from(asset.dataUrl.slice(asset.dataUrl.indexOf(',') + 1), 'base64')
            const data = await cropProductImageDetail(bytes, region)
            active.throwIfAborted()
            return storage.saveImage({ data, mediaType: 'image/png' })
          }).catch((error: unknown) => {
            active.throwIfAborted()
            progress('局部放大不可用，按原图审核：' + figure.source.imageUrl + ' · ' + String(error))
            return undefined
          })
          details.set(key, task)
        }
        const attachment = await task
        active.throwIfAborted()
        return attachment ? { ...figure, attachment } : undefined
      }, save(figure, result) {
        const occurrences = originals.get(figure)
        if (!occurrences) throw new Error('Figure does not belong to this page reading')
        for (const occurrence of occurrences) record(occurrence.source, result)
      }, flush: persist }
    },
    needsReview(source: ProductPageImage) {
      const key = occurrence(source)
      return unchecked.has(key) || source.candidatePageId === undefined && !latest.has(key)
    },
    previousObservation(source: ProductPageImage) {
      return unchecked.get(occurrence(source))
    },
    cards(sources: readonly ProductPageImage[]): ProductImageCard[] {
      return sources.flatMap((source, i) => {
        const card = cards.get(occurrence(source))
        return card?.facts.length ? [{ ...card, id: 'I' + String(i + 1) }] : []
      })
    },
  }
}
