/** Edition and index signals used to choose which conference pages to read. */
import type { ConferenceEdition, Product } from '@deepseek-ai/dsh-product-insight-model'
import type { OfficialLink } from './official-feed.ts'
import { conferenceBrand, organiserHost } from './conference-navigation.ts'
import { conferenceSessionKey } from './conference-language.ts'

/** Infer one navigation hint only. A matching hostname alone never proves edition or authorship. */
export function conferenceNavigationSeed(product: Product, links: readonly OfficialLink[]): URL | undefined {
  const brand = conferenceBrand(product.developer)
  if (!brand) return undefined
  const names = [product.name, ...product.aliases ?? []].map(name => name.normalize('NFKC')
    .toLowerCase().replace(/(?:19|20)?\d{2}$/u, '').trim().replace(/\s+/gu, '-'))
    .filter(name => name.length >= 3 && name !== brand && !/^(?:conference|forum|events?|summit)$/u.test(name))
  const hints: URL[] = []
  for (const link of links) {
    if (!URL.canParse(link.url)) continue
    const url = new URL(link.url)
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) continue
    if (!organiserHost(url.hostname, brand)) continue
    const parts = url.pathname.toLowerCase().split('/').filter(Boolean)
    if (parts.length > 4) continue
    const title = (link.title ?? '').normalize('NFKC').toLowerCase().replace(/\s+/gu, '-')
    if (!names.some(name => parts.some(part => part === name || part.startsWith(name)
      && /^-?(?:19|20)?\d{2}$/u.test(part.slice(name.length)))
      && (title.includes(name) || /^(?:agenda|schedule|program|sessions)$/u.test(parts.at(-1) ?? '')
        && title.replaceAll('-', '').includes(brand)))) continue
    hints.push(url)
  }
  return hints.sort((a, b) => a.pathname.length - b.pathname.length)[0]
}

/** Use the same identity for numbered sessions found through search and programme links. */
export function conferenceMaterialKey(key: string): string {
  const session = conferenceSessionKey(key)
  if (session) return session
  try {
    const url = new URL(key)
    // Numbered session pages commonly appear with and without a terminal slash in one programme.
    if (/(?:^|\/)(?:play|watch|talks?|sessions?|presentations?|videos?)(?:\/|$)/iu.test(url.pathname)
      && /\/\d+\/$/u.test(url.pathname)) {
      url.pathname = url.pathname.slice(0, -1)
      return url.href
    }
  } catch { /* Keep the original identity for non-URL material keys. */ }
  return key
}

/** A recording is a reading lead, not a directory to spend navigation probes on. */
function recordingDetail(path: string): boolean {
  return /\/(?:play|watch|player|recording)\/[^/]+/iu.test(path)
    || /\/(?:video|talk|session|presentation)s?\/(?:[^/]+\/)*\d+\/?$/iu.test(path)
      && !/\/(?:19|20)\d{2}\/?$/u.test(path)
}

/** Order already edition-qualified links before the official feed is truncated. */
export function conferenceProgrammePriority(link: OfficialLink): number {
  if (!URL.canParse(link.url)) return 0
  const path = new URL(link.url).pathname.toLowerCase()
  if (recordingDetail(path)) return 1
  if (/\/(?:agenda|schedule|programme?|sessions|tracks|talks)(?:\.html?)?\/?$/u.test(path)
    || /\/(?:videos|archive|sessions|talks)\/[^/]*(?:\d{4}|[a-z]+\d{2})\/?$/u.test(path)
    || /会议日程|大会议程|场次列表|\b(?:full schedule|all sessions|conference agenda)\b/iu.test(link.title ?? '')) return 3
  if (/\/(?:agenda|schedule|sessions|talks|videos|presentations|tracks|keynote-speakers)(?:\/|$)/u.test(path)) return 2
  return 0
}

/** Prefer directories over generic portals. Target-edition links are handled directly. */
export function conferenceWaypointPriority(product: Product, conference: ConferenceEdition,
  link: OfficialLink, entry: URL): number {
  let url: URL
  try { url = new URL(link.url) } catch { return 0 }
  if (url.origin !== entry.origin || !['http:', 'https:'].includes(url.protocol)
    || url.username || url.password || url.href === entry.href) return 0
  const ranked = rankConferenceSource(product, conference, link.title ?? '', url, true, false)
  if (ranked.conflicting || ranked.editionPage) return 0
  const label = (link.title ?? '').normalize('NFKC').toLowerCase()
  const path = url.pathname.normalize('NFKC').toLowerCase()
  const identity = [product.name, ...product.aliases ?? []]
    .map(name => name.normalize('NFKC').toLowerCase().replace(/(?:20)?\d{2}$/u, '').trim())
    .filter(name => name.length >= 4)
  if (recordingDetail(path) || /\/(?:play|watch)\/?$/iu.test(path) && url.search) return 0
  const named = identity.some(name => label.includes(name) || path.includes(name.replace(/\s+/gu, '-')))
  const archive = /\/(?:archives?|past[-_]events|previous[-_]editions|recordings?)\/?$/iu.test(path)
    || /历届|往届|会议归档|\b(?:past (?:events|editions|conferences)|conference archive|previous editions)\b/iu.test(label)
  const library = /\/(?:videos|sessions|talks|transcripts|presentations|agenda|schedule|programme)\/?$/iu.test(path)
  if (archive || library) return named ? 5 : 4
  if (named) return 3
  if (/\/(?:agenda|schedule|videos?|sessions?|talks?|transcripts?)\//iu.test(path)
    || /议程|日程|场次|演讲|回放|\b(?:all videos|all sessions|schedule|agenda)\b/iu.test(label)) return 2
  if (/(?:^|\/)(?:events?|conferences?|meetings?|webinars?|videos?|sessions?|agenda|schedule|program(?:me)?s?)(?:\/|$)/iu.test(path)
    && !/\/(?:play|watch)\//iu.test(path)
    || /活动|会议|大会|论坛|直播|回放|\b(?:all videos|view all events|event calendar|conference archive)\b/iu.test(label)) return 1
  return 0
}

/** Group equivalent navigation paths before applying the existing three-probe budget. */
export function conferenceWaypoints(product: Product, conference: ConferenceEdition,
  links: readonly OfficialLink[], sourceUrl: string): OfficialLink[] {
  const entry = new URL(sourceUrl)
  const ranked = links.map(link => ({ link, priority: conferenceWaypointPriority(product, conference, link, entry) }))
    .filter(item => item.priority > 0)
    .sort((a, b) => b.priority - a.priority)
  const seen = new Set<string>()
  const families = new Set<string>()
  const primary: OfficialLink[] = [], backup: OfficialLink[] = []
  for (const { link } of ranked) {
    const url = new URL(link.url)
    const path = url.pathname.replace(/\/$/u, '')
    const key = path + url.search + (/^#(?:!|\/)/u.test(url.hash) ? url.hash : '')
    if (seen.has(key) || key === entry.pathname.replace(/\/$/u, '') + entry.search) continue
    seen.add(key)
    const family = path.match(/\/(videos?|talks?|sessions?|agenda|schedule|archives?|events?)(?:\/|$)/iu)?.[1]
      ?.toLowerCase().replace(/s$/u, '') ?? path
    if (families.has(family)) backup.push(link)
    else primary.push(link)
    families.add(family)
  }
  return [...primary, ...backup]
}

/** A cross-site lead must identify a concrete programme or published conference material. */
export function conferenceRelatedMaterialLink(link: OfficialLink): boolean {
  let path: string
  try { path = new URL(link.url).pathname } catch { return false }
  const text = `${link.title ?? ''} ${path}`
  return /议程|日程|分论坛|演讲|直播|回放|资料|视频/iu.test(text)
    || /\b(?:agenda|schedule|programme?|sessions?|talks?|keynotes?|webinars?|videos?|transcripts?|proceedings)\b/iu
      .test(text)
}

/** Short, edition-specific searches for a programme and a publisher's material archive. */
export function conferenceIndexQueries(product: Product, conference: ConferenceEdition, host?: string): readonly string[] {
  const name = product.name.replace(/[（(][^）)]*[）)]/gu, '').trim()
  const withEdition = (value: string) => value.normalize('NFKC').toLowerCase().includes(conference.edition.normalize('NFKC').toLowerCase())
    ? value : `${value} ${conference.edition}`
  const identity = withEdition(name)
  const alternate = product.aliases?.find(value => /\p{Script=Han}/u.test(value) && value.length > 3)
  const other = alternate && !name.normalize('NFKC').toLowerCase().includes(alternate.normalize('NFKC').toLowerCase())
    ? withEdition(alternate) : undefined
  const shortNames = [product.name, ...product.aliases ?? []]
    .map(value => value.normalize('NFKC').trim())
  const short = shortNames.find(value => /^[A-Z]{2,8}$/iu.test(value))
    ?? shortNames.find(value => /^[A-Z]{2,8}[\s-]*(?:19|20)\d{2}$/iu.test(value))
  const shortHasEdition = Boolean(short && (/(?<!\d)(?:19|20)\d{2}(?!\d)/u.test(short)
    || /^\d{4}$/u.test(conference.edition) && short.endsWith(conference.edition.slice(2))))
  const shortIdentity = short ? shortHasEdition ? short : withEdition(short) : undefined
  const suffix = host ? ` site:${host}` : ''
  const queries = (value: string) => /\p{Script=Han}/u.test(value)
    ? [`${value} 官方议程${suffix}`, `${value} 分论坛 主题演讲 回放${suffix}`]
    : [`${value} official conference schedule${suffix}`, `${value} sessions videos transcripts${suffix}`]
  return [...new Set([...queries(identity), ...(other ? queries(other) : []),
    ...(shortIdentity ? queries(shortIdentity) : []),
    ...(shortIdentity && host ? [`${shortIdentity} ${/\p{Script=Han}/u.test(name) ? '议程 场次' : 'official sessions videos'}`] : [])])]
}

/** A short, host-bound lookup when descriptive programme queries miss the edition entirely. */
export function conferenceIndexRecoveryQuery(product: Product, conference: ConferenceEdition, host?: string): string | undefined {
  if (!host) return undefined
  const edition = conference.edition.normalize('NFKC').trim()
  const aliases = [product.name, ...product.aliases ?? []]
    .map(value => value.normalize('NFKC').trim())
  const short = aliases.find(value => /^[A-Z]{2,8}$/iu.test(value))
    ?? aliases.find(value => /^[A-Z]{2,8}[\s-]*(?:19|20)\d{2}$/iu.test(value))
  const identity = short ?? product.name.replace(/[（(][^）)]*[）)]/gu, '').trim()
  if (!identity || !edition) return undefined
  const namedEdition = identity.toLowerCase().includes(edition.toLowerCase())
    || /^\d{4}$/u.test(edition) && new RegExp(`${edition.slice(2)}$`, 'u').test(identity)
    ? identity : `${identity} ${edition}`
  return `${namedEdition} site:${host}`
}

/** Open-web material directory lookup when the approved entry exposes no edition links. */
export function conferenceRelatedSourceQuery(product: Product, conference: ConferenceEdition): string {
  const edition = conference.edition.normalize('NFKC').trim()
  const name = product.name.replace(/[（(][^）)]*[）)]/gu, '')
    .replace(/(?<!\d)(?:19|20)\d{2}(?!\d)/gu, '').trim()
  const acronym = product.aliases?.find(value => /^[A-Z]{2,8}$/iu.test(value.trim()))?.trim()
  const identity = [name, ...(acronym && !name.toLowerCase().includes(acronym.toLowerCase()) ? [acronym] : []), edition]
    .filter(Boolean).join(' ')
  return /\p{Script=Han}/u.test(identity) ? `${identity} 分论坛 直播` : `${identity} sessions videos`
}

/** A second, text-oriented material query after a conference gap search yields no candidate. */
export function conferenceTextMaterialQuery(product: Product, conference: ConferenceEdition): string {
  return conferenceRelatedSourceQuery(product, conference)
    .replace(/分论坛 直播$/u, '演讲 全文 议程')
    .replace(/sessions videos$/u, 'session transcripts agenda')
}

/** Disambiguate a short conference acronym using the approved full name, without rewriting other searches. */
export function conferenceSearchQuery(product: Product, conference: ConferenceEdition, query: string): string {
  const name = product.name.replace(/[（(][^）)]*[）)]/gu, '').trim()
  const names = [name, ...product.aliases ?? []]
    .map(value => value.replace(/(?<!\d)(?:19|20)\d{2}(?!\d)/gu, '').trim())
    .filter(value => value.length > 3 && !/^[A-Z]{2,5}$/u.test(value))
  const identity = (/\p{Script=Han}/u.test(query)
    ? names.find(value => /\p{Script=Han}/u.test(value)) : undefined) ?? names[0]
  if (!identity || names.some(value => query.toLowerCase().includes(value.toLowerCase()))) return query
  const acronyms = [product.name, ...product.aliases ?? []]
    .map(value => value.trim()).filter(value => /^[A-Z]{2,5}(?:\s*(?:19|20)\d{2})?$/u.test(value))
  if (!acronyms.some(value => new RegExp(`\\b${value.split(/\s/u)[0]}\\b`, 'iu').test(query))) return query
  const edition = /(?<!\d)(?:19|20)\d{2}(?!\d)/u.test(query) ? '' : `${conference.edition} `
  return `${identity} ${edition}${query}`
}

/** Recognize a comparison year written as either 2022 or an approved short name such as WWDC22. */
export function conferenceQuestionMentionsYear(product: Product, query: string, year: string): boolean {
  if (query.includes(year)) return true
  const short = year.slice(2)
  const aliases = [product.name, ...product.aliases ?? []]
    .map(name => name.normalize('NFKC').toLowerCase().replace(/[^a-z]/gu, ''))
    .filter(name => name.length >= 2)
  const text = query.normalize('NFKC').toLowerCase()
  return aliases.some(name => new RegExp(`\\b${name}[\\s-]*${short}\\b`, 'u').test(text))
}

const chineseDigits = '零一二三四五六七八九'
const seasons = [/春季|\bspring\b/u, /夏季|\bsummer\b/u,
  /秋季|\b(?:fall|autumn)\b/u, /冬季|\bwinter\b/u]

function ordinal(value: string): number | undefined {
  if (/^\d+$/u.test(value)) return Number(value)
  if (value.length === 1 && chineseDigits.includes(value)) return chineseDigits.indexOf(value)
  const tens = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/u.exec(value)
  if (tens) return (tens[1] ? chineseDigits.indexOf(tens[1]) : 1) * 10 + chineseDigits.indexOf(tens[2] ?? '')
}

function ordinalEditions(text: string): number[] {
  const labels = text.matchAll(/第\s*([\d零一二三四五六七八九十]+)\s*[届期回]|\bedition[\s:/-]+(\d+)(?!\d)|(?<![\da-z])(\d+)(?:st|nd|rd|th)\b/gu)
  return [...labels].flatMap((match) => {
    const n = ordinal(match[1] ?? match[2] ?? match[3] ?? '')
    return n === undefined ? [] : [n]
  })
}

/**
 * Rank programme and reading leads before verifying their contents.
 * @param product - Conference name and optional alternative names from the approved plan.
 * @param conference - The approved edition and any explicitly scoped track.
 * @param title - Discovered page title, if supplied.
 * @param url - Parsed HTTP(S) address.
 * @param organiser - Whether the address is on the approved organiser or agenda host.
 * @param agendaSearch - Whether the edition-specific schedule search returned this address.
 * @param snippet - Search excerpt when available; title and address take precedence for edition identity.
 * @returns Priorities for the reserved programme and remaining reading slots.
 */
export function rankConferenceSource(product: Product, conference: ConferenceEdition, title: string, url: URL,
  organiser: boolean, agendaSearch: boolean, snippet = '') {
  const route = /^#(?:!|\/)/u.test(url.hash) ? url.hash.slice(1) : ''
  // Campaign and referral query parameters describe how a visitor arrived, not what this page covers.
  const contentQuery = [...url.searchParams]
    .filter(([key]) => /^(?:event|conference|edition|year|agenda|session|track|talk|program(?:me)?)$/iu.test(key))
    .map(([key, value]) => `${key}=${value}`).join('&')
  let address = url.pathname + (contentQuery ? `?${contentQuery}` : '') + ' ' + route
  try { address = decodeURIComponent(address) } catch { /* Retain malformed escapes as supplied. */ }
  const primary = [title, url.hostname, address].join(' ').normalize('NFKC').toLowerCase()
    .replace(/\b([a-z]+)['’]s\b/gu, '$1')
  const text = [primary, snippet].join(' ').normalize('NFKC').toLowerCase()
  const formalName = product.name.replace(/[（(][^）)]*[）)]/gu, '').trim()
  const names = [product.name, formalName, formalName.replace(/(?<!\d)(?:19|20)\d{2}(?!\d)/gu, '').trim(),
    ...product.aliases ?? []].map(name => name.normalize('NFKC').toLowerCase()).filter(Boolean)
  const shortNames = new Set(names.map(name => name.replace(/(?:20)?\d{2}$/u, '').trim())
    .filter(name => /^[a-z]{2,8}$/u.test(name)))
  // A short acronym alone is ambiguous on an unrelated host (HDC also names a crochet stitch).
  const developer = product.developer.normalize('NFKC').toLowerCase().trim()
  const namesMatch = (haystack: string) => names.some((name) => {
    const base = name.replace(/(?<!\d)(?:19|20)\d{2}(?!\d)/gu, '').trim()
    return haystack.includes(name) && (!/^[a-z]{2,3}$/u.test(base)
      || organiser || developer.length >= 2 && haystack.includes(developer))
  })
  const named = namesMatch(text)
  const primaryNamed = namesMatch(primary)
  const primaryYears = new Set(primary.match(/(?<!\d)(?:19|20)\d{2}(?!\d)/gu) ?? [])
  const editionText = primaryYears.size ? primary : text
  const years = new Set(editionText.match(/(?<!\d)(?:19|20)\d{2}(?!\d)/gu) ?? [])
  for (const token of editionText.matchAll(/\b([a-z]+)[ '-]?(\d{2})(?![a-z\d])/gu)) {
    if (token[1] && shortNames.has(token[1])) years.add(`20${token[2]}`)
  }
  const requested = conference.edition.normalize('NFKC').toLowerCase().trim()
  const shortEdition = /^([a-z]+)(\d{2})$/u.exec(requested)
  const year = requested.match(/(?<!\d)(?:19|20)\d{2}(?!\d)/u)?.[0]
    ?? (shortEdition?.[1] && names.includes(shortEdition[1]) ? `20${shortEdition[2]}` : undefined)
  const number = ordinalEditions(requested)[0] ?? ordinal(requested)
  let matched = false, conflicting = false
  if (year) {
    const season = seasons.find(pattern => pattern.test(requested))
    matched = years.has(year) && (season === undefined || season.test(text))
    conflicting = !matched && (years.size > 0 && !years.has(year)
      || season !== undefined && seasons.some(pattern => pattern !== season && pattern.test(text)))
  } else if (number !== undefined) {
    const editions = ordinalEditions(text)
    matched = editions.includes(number)
    conflicting = !matched && (editions.length > 0 || years.size > 0)
  } else {
    matched = text.includes(requested)
  }
  // Search snippets may contain unrelated years or quoted conference names. A third-party
  // reading slot needs both identity and edition in its own title/address.
  const primaryShortEdition = [...primary.matchAll(/\b([a-z]+)[ '-]?(\d{2})(?![a-z\d])/gu)]
    .some(token => token[1] && shortNames.has(token[1]) && `20${token[2]}` === year)
  const primaryMatched = year ? primaryYears.has(year) || primaryShortEdition
    : number !== undefined ? ordinalEditions(primary).includes(number) : primary.includes(requested)
  const editionPage = named && matched && (organiser || primaryNamed && primaryMatched)
  const index = /议程|日程|场次列表|分论坛目录|直播汇总|直播列表|回放列表|\b(?:agenda|schedule|program(?:me)?|all sessions|webinar)\b/iu.test(title)
    || /\/(?:议程|日程|agenda|schedule|program(?:me)?|sessions)(?:\.html?)?\/?(?=$|[?#\s])/iu.test(address)
    || /\/(?:agenda|schedule|program(?:me)?)\/(?:talks|sessions|presentations|tracks)\/?(?=$|[?#\s])/iu.test(address)
    || editionPage && /\/(?:webinar|archive)(?:\/|$)/iu.test(address)
    || editionPage && !/\/(?:play|watch)\//iu.test(address)
      && (/(?:^|[-|–—:]\s*)\b(?:videos|sessions|talks|presentations)\b\s*(?:[-|–—:]|$)/iu.test(title)
        || /\/(?:videos|sessions|talks)\/[^?#\s]*(?:(?:19|20)\d{2}|[a-z]{2,}\d{2})\/?$/iu.test(address.trim()))
  const track = conference.track?.normalize('NFKC').toLowerCase()
  const trackMatch = Boolean(track && text.includes(track))
  const eligibleAgenda = index && !conflicting && (organiser || agendaSearch) && (editionPage || organiser && agendaSearch)
  return {
    named,
    bodyEditionPage: named && matched,
    editionPage,
    conflicting,
    otherEditionYears: [...years].filter(value => value !== year),
    organiserEdition: editionPage && organiser,
    agendaPriority: eligibleAgenda ? 1 + Number(editionPage) * 4 + Number(organiser) * 5 + Number(trackMatch) : 0,
    materialPriority: conflicting ? -1 : Number(editionPage) + Number(trackMatch),
  }
}
