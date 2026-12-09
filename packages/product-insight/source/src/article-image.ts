/** Fetch original article figures, including Git blobs and large-file objects referenced by a README. */
import { createHash } from 'node:crypto'
import { WebError } from '@deepseek-ai/dsh-web'
import { HttpFetchProvider } from '@deepseek-ai/dsh-web-fetch-http'

const githubMedia = new Set(['https://raw.githubusercontent.com', 'https://media.githubusercontent.com'])
const imageBytes = 8 * 1024 * 1024
const limits = { timeoutMs: 25_000, maxResponseBytes: imageBytes, maxBodyChars: 1, maxRedirects: 5,
  userAgent: 'deepseek-harness-product-insight/0.2' }
const images = new HttpFetchProvider({ ...limits, allowRedirectHop: (from, to) =>
  (from.origin === 'https://github.com' || githubMedia.has(from.origin)) && githubMedia.has(to.origin) })
const repositoryMedia = new HttpFetchProvider({ ...limits, http1Only: true })
type GitFile = { bytes: Buffer } | { sha256: string; size: number }
const files = new HttpFetchProvider({ ...limits, http1Only: true, timeoutMs: 10_000, maxBodyChars: 2_000_000, maxResponseBytes: 2_000_000 })
type Image = Awaited<ReturnType<HttpFetchProvider['fetchImage']>>

/**
 * Retrieve the original figure under one download deadline.
 * @param url - Image URL discovered in the article.
 * @param signal - Cancels the download when the investigation stops.
 * @returns Raster media type and bytes for the page reader.
 */
export async function fetchProductImage(url: string, signal?: AbortSignal): Promise<Image> {
  const link = URL.canParse(url) ? new URL(url) : undefined
  const file = link?.origin === 'https://github.com' && !link.username && !link.password &&
    /^\/([\w.-]+)\/([\w.-]+)\/raw\/(?:refs\/heads\/)?(main|master|[a-f\d]{40})\/(.+)$/u.exec(link.pathname)
  if (!file) return images.fetchImage(url, signal, renderStaticSvg)
  const [, owner, repo, ref, name] = file
  if (!owner || !repo || !ref || !name) return images.fetchImage(url, signal, renderStaticSvg)
  const timeout = AbortSignal.timeout(limits.timeoutMs)
  const active = signal ? AbortSignal.any([signal, timeout]) : timeout
  const coordinates = `${owner}/${repo}/${ref}/${name}`
  const api = `https://api.github.com/repos/${owner}/${repo}/contents/${name}?ref=${ref}`
  try {
    const stored = await githubBlob(api, name, active)
    if (stored && 'bytes' in stored) {
      if (name.toLowerCase().endsWith('.svg')) return { mediaType: 'image/png', data: await renderStaticSvg(stored.bytes) }
      const { default: sharp } = await import('sharp')
      const { format } = await sharp(stored.bytes).metadata()
      if (format === 'png' || format === 'jpeg' || format === 'webp' || format === 'gif') return { mediaType: `image/${format}`, data: stored.bytes }
    }
    if (/\.(?:png|jpe?g|webp|gif)$/iu.test(name)) {
      const mediaUrl = 'https://media.githubusercontent.com/media/' + coordinates
      if (stored && 'sha256' in stored) {
        const original = await repositoryMedia.fetchImage(mediaUrl, active)
        if (original.data.length !== stored.size || createHash('sha256').update(original.data).digest('hex') !== stored.sha256) {
          throw new WebError('Downloaded file differs from its Git LFS original', 'WEB_UNSUPPORTED_CONTENT_TYPE')
        }
        return original
      }
      try { return await repositoryMedia.fetchImage(mediaUrl, active) } catch { active.throwIfAborted() }
    }
    return await images.fetchImage('https://raw.githubusercontent.com/' + coordinates, active, renderStaticSvg)
  } catch (error) {
    signal?.throwIfAborted()
    if (timeout.aborted) throw new WebError('GitHub original image timed out', 'WEB_FETCH_TIMEOUT', { cause: error })
    throw error
  }
}

// The Contents endpoint covers small Git blobs. Large files and LFS pointers are read from the public content host.
async function githubBlob(api: string, name: string, signal: AbortSignal): Promise<GitFile | undefined> {
  try {
    const response = await files.fetch({ url: api }, signal)
    if (response.statusCode !== 200 || response.truncated || response.body.kind !== 'text') return
    const f = JSON.parse(response.body.content) as Record<string, unknown>
    if (f.type !== 'file' || f.path !== decodeURIComponent(name) || typeof f.content !== 'string' || f.encoding !== 'base64') return
    const bytes = Buffer.from(f.content, 'base64')
    if (!bytes.length || createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') !== f.sha) return
    const pointer = bytes.length < 1024
      && /^version https:\/\/git-lfs\.github\.com\/spec\/v1\r?\noid sha256:([0-9a-f]{64})\r?\nsize (\d+)\s*$/u.exec(bytes.toString())
    if (pointer && pointer[1] && Number(pointer[2]) <= imageBytes) return { sha256: pointer[1], size: Number(pointer[2]) }
    return bytes.length === f.size ? { bytes } : undefined
  } catch { signal.throwIfAborted(); return undefined }
}

/** Rasterize a standalone vector in memory. Keep author text, labels and geometry together. */
export async function renderStaticSvg(bytes: Uint8Array): Promise<Uint8Array> {
  const xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    .replace(/<!DOCTYPE\s+svg\s+PUBLIC\s+"-\/\/W3C\/\/DTD SVG 1\.1\/\/EN"\s+"https?:\/\/www\.w3\.org\/Graphics\/SVG\/1\.1\/DTD\/svg11\.dtd"\s*>/iu, '')
  const { default: sharp } = await import('sharp')
  // Matplotlib embeds heat maps as PNGs inside an otherwise vector figure. Only inspect inline raster payloads.
  const embedded: { type: string; bytes: Buffer }[] = []
  const markup = xml.replace(/\b((?:xlink:)?href)\s*=\s*(["'])data:image\/(png|jpeg);base64,([A-Z0-9+/=\s]+)\2/giu,
    (_all, name: string, delimiter: string, type: string, base64: string) => {
      embedded.push({ type: type.toLowerCase(), bytes: Buffer.from(base64, 'base64') })
      return name + '=' + delimiter + '#embedded-raster' + delimiter
    })
  if (!/^\s*(?:<\?xml\s[^?]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/iu.test(markup)
    || /<!DOCTYPE|<!ENTITY|<\?(?!xml\s)|<(?:[\w.-]+:)?(?:script|foreignObject|iframe)\b/iu.test(markup)
    || /\s(?:on[a-z]+|xml:base)\s*=|@import/iu.test(markup)
    || /\b(?:href|src)\s*=\s*["'](?!\s*#)|url\((?!\s*["']?#[\w:.-]+["']?\s*\))/iu.test(markup)) {
    throw new WebError('Figure is not a standalone static SVG', 'WEB_UNSUPPORTED_CONTENT_TYPE')
  }
  let pixels = 0
  for (const { type, bytes } of embedded) {
    const signature = type === 'png' ? '89504e470d0a1a0a' : 'ffd8ff'
    if (!bytes.subarray(0, signature.length / 2).equals(Buffer.from(signature, 'hex'))) {
      throw new WebError('Invalid inline raster in SVG figure', 'WEB_UNSUPPORTED_CONTENT_TYPE')
    }
    const info = await sharp(bytes, { limitInputPixels: 16_777_216 }).metadata()
    pixels += info.width * info.height
    if (pixels > 16_777_216) throw new WebError('Inline rasters exceed image pixel budget', 'WEB_FETCH_TOO_LARGE')
  }
  const image = sharp(Buffer.from(xml), { limitInputPixels: 16_777_216, failOn: 'error' })
  const png = await image.png().toBuffer()
  if (png.length > imageBytes) throw new WebError('Rendered figure exceeds image budget', 'WEB_FETCH_TOO_LARGE')
  return png
}

/** Coordinates relative to the displayed original, from its top-left to bottom-right corner. */
export type FigureDetailRegion = readonly [number, number, number, number]

/** Magnify a reader-selected detail from captured bytes, preserving displayed orientation.
 * @param data - Captured raster before model-side normalization.
 * @param region - Left, top, right and bottom fractions of the original.
 * @returns Losslessly encoded PNG of the selected pixels.
 */
export async function cropProductImageDetail(data: Buffer, region: FigureDetailRegion): Promise<Buffer> {
  const { default: sharp } = await import('sharp')
  const original = sharp(data, { failOn: 'error' }).autoOrient()
  const { autoOrient: { width, height } } = await original.metadata()
  const [x1, y1, x2, y2] = region
  const left = Math.floor(x1 * width), top = Math.floor(y1 * height)
  const w = Math.ceil(x2 * width) - left, h = Math.ceil(y2 * height) - top
  const scale = Math.min(3, 1200 / Math.max(w, h))
  return original.extract({ left, top, width: w, height: h })
    .resize({ width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)), fit: 'fill' })
    .png().toBuffer()
}
