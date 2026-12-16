/** Publisher identity for navigation only. Do not rewrite the approved product. */
export function conferenceBrand(developer: string): string | undefined {
  const name = developer.normalize('NFKC').toLowerCase().trim()
  const suffix = /\s*,?\s+(?:incorporated|inc|corp|corporation|limited|ltd|llc|plc|gmbh)\.?$/u
  const translated = name.match(/^[\p{Script=Han}\s]+(?:公司)?\s*\(([a-z][a-z0-9 .,-]*)\)$/u)?.[1]
  const brand = (translated ?? name.replace(/\s*\([^()]*\p{Script=Han}[^()]*\)$/u, ''))
    .trim().replace(suffix, '').replace(/\s+/gu, '')
  return /^[a-z][a-z0-9-]{2,62}$/u.test(brand) ? brand : undefined
}

/** Reject credentials, private names and ambiguous owner boundaries. */
export function organiserHost(host: string, brand: string) {
  const labels = host.split('.')
  const suffix = labels.at(-1) ?? ''
  if (!/^[a-z]{2,}$/u.test(suffix) || /^(?:localhost|internal|local|lan|home|invalid|test|onion)$/u.test(suffix)
    || !labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label))) return false
  const compound = suffix.length === 2 && /^(?:co|com|org|net|edu|ac)$/u.test(labels.at(-2) ?? '')
  return labels.at(compound ? -3 : -2) === brand
}

/** A reviewed reference supplies a host, never an arbitrary path or a reading slot. */
export function conferencePlanOrigin(developer: string, markdown: string): string | undefined {
  const brand = conferenceBrand(developer)
  if (!brand) return
  const prose = markdown.replace(/~{3}[\s\S]*?~{3}|`{3}[\s\S]*?`{3}/gu, '').normalize('NFKC').toLowerCase()
  const hints = new Set<string>()
  for (const line of prose.split('\n')) {
    if (!/官方|官网|主办方|议程|大会资料|\b(?:official|organiser|organizer|conference|agenda|schedule)\b/u.test(line)
      || /非官方|假冒|不要访问|不访问|勿访问|不使用|示例域名|unofficial|do not (?:visit|use)/u.test(line)) continue
    const hosts = /(?<![a-z0-9_.@:/\\-])(?:https:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?![a-z0-9_@:\\-]|\.[a-z0-9-])/gu
    for (const match of line.matchAll(hosts)) {
      const host = match[1]
      if (!host) continue
      if (organiserHost(host, brand)) hints.add('https://' + host + '/')
    }
  }
  if (hints.size === 1) return [...hints][0]
}

/** A publisher home page observed in search is a last resort, never a guessed domain. */
export function organiserHomepage(developer: string, links: readonly { url: string; title?: string | undefined }[]) {
  const brand = conferenceBrand(developer)
  if (!brand) return
  for (const link of links) {
    if (!URL.canParse(link.url)) continue
    const url = new URL(link.url)
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash
      || url.pathname !== '/' || !organiserHost(url.hostname, brand)) continue
    if (!url.hostname.replace(/^www\./u, '').startsWith(brand + '.')) continue
    if (conferenceBrand(link.title ?? '') === brand) return url
  }
}
