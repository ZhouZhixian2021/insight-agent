import { parse } from 'parse5'

/** Only numbered, edition-scoped session paths may share an identity across locales. */
export function conferenceSessionKey(raw: string): string | undefined {
  if (!URL.canParse(raw)) return
  const url = new URL(raw)
  if (!/^https?:$/u.test(url.protocol) || url.username || url.password || /^#(?:!|\/)/u.test(url.hash)) return
  const path = url.pathname.replace(/^\/[a-z]{2}(?:[-_][a-z]{2,4})?(?=\/)/iu, '').replace(/\/$/u, '')
  const parent = path.slice(0, path.lastIndexOf('/'))
  if (!/\/(?:videos?|play|watch|sessions?|talks?|presentations?)\//iu.test(path)
    || !/(?<!\d)(?:19|20)\d{2}(?!\d)/u.test(parent) || !/\/\d+$/u.test(path)) return
  url.pathname = path
  url.hash = ''
  for (const name of ['time', 't', 'start']) {
    if (url.searchParams.getAll(name).every(value => /^\d+(?:s)?$/u.test(value))) url.searchParams.delete(name)
  }
  return url.href
}

/** Only publisher-declared alternatives, never synthesize an address by removing a path segment. */
export function conferenceLanguageLinks(raw: string, html: string): string[] {
  const key = conferenceSessionKey(raw)
  if (!key || !/hreflang/iu.test(html)) return []
  const original = new URL(raw)
  const doc = parse(html)
  const root = doc.childNodes.find(node => 'tagName' in node && node.tagName === 'html')
  if (!root || !('childNodes' in root)) return []
  const head = root.childNodes.find(node => 'tagName' in node && node.tagName === 'head')
  if (!head || !('childNodes' in head)) return []
  const paths = new Map<string, string>()
  for (const node of head.childNodes) {
    if (!('tagName' in node) || node.tagName !== 'link') continue
    const { rel, hreflang, href } = Object.fromEntries(node.attrs.map(attr => [attr.name, attr.value]))
    if (!hreflang || !rel?.toLowerCase().split(/\s+/u).includes('alternate') || !href || !URL.canParse(href, raw)) continue
    const target = new URL(href, raw)
    const path = target.pathname.replace(/\/$/u, '')
    if (path === original.pathname.replace(/\/$/u, '') || target.hash || conferenceSessionKey(target.href) !== key) continue
    paths.set(path, target.href)
  }
  const neutral = paths.get(new URL(key).pathname)
  return [...new Set([...(neutral ? [neutral] : []), ...paths.values()])].slice(0, 2)
}

export function hasConferenceTranscript(text: string): boolean {
  return /(?:^|\n)\s*(?:transcript|字幕|转写文稿|逐字稿|演讲全文|文字实录|자막 전문|transcrição|transcription|transcripción|transkript|文字起こし)\s*(?::|\n)/iu
    .test(text)
}
