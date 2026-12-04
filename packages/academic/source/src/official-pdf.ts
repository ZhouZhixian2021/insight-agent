/**
 * Resolve the published PDF for a recognized proceedings landing page.
 * @param value - Publisher landing URL supplied by a scholarly record.
 * @param resolvePublicationDoi - Whether a published PDF is appropriate for this record's version.
 * @returns An official PDF candidate, or null for other pages and invalid URLs.
 */
export function officialAcademicPdfUrl(value: unknown, resolvePublicationDoi = true): string | null {
  const url = typeof value === 'string' ? URL.parse(value) : null
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null
  if (url.hostname === 'doi.org' || url.hostname === 'dx.doi.org') {
    if (!resolvePublicationDoi) return null
    const id = url.pathname.match(/^\/10\.18653\/v1\/(.+)$/iu)?.[1]
    if (!id) return null
    const canonical = /^[a-z]\d{2}-\d{4}$/iu.test(id) ? id.toUpperCase() : id.toLowerCase()
    return /^(?:[A-Z]\d{2}-\d{4}|\d{4}\.[a-z0-9]+-[a-z0-9]+\.[a-z0-9-]+)$/u.test(canonical)
      ? `https://aclanthology.org/${canonical}.pdf` : null
  }
  if (url.hostname === 'aclanthology.org' && /^\/(?:[A-Z]\d{2}-\d{4}|\d{4}\.[a-z0-9]+-[a-z0-9]+\.[a-z0-9-]+)\/?$/u.test(url.pathname)) {
    return `https://aclanthology.org${url.pathname.replace(/\/$/u, '')}.pdf`
  }
  if (url.hostname === 'openaccess.thecvf.com' && url.pathname.includes('/html/') && url.pathname.endsWith('.html')) {
    url.protocol = 'https:'
    url.pathname = url.pathname.replace('/html/', '/papers/').replace(/\.html$/u, '.pdf')
    url.search = ''
    url.hash = ''
    return url.href
  }
  if (url.hostname === 'proceedings.mlr.press') {
    const match = url.pathname.match(/^\/(v\d+)\/([a-z0-9][a-z0-9_-]*)\.html$/iu)
    if (match !== null) return `https://proceedings.mlr.press/${match[1]}/${match[2]}/${match[2]}.pdf`
  }
  return null
}
