/** Edition and index signals used to choose which conference pages to read. */
import type { ConferenceEdition, Product } from '@deepseek-ai/dsh-product-insight-model'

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
 * @returns Priorities for the reserved programme and remaining reading slots.
 */
export function rankConferenceSource(product: Product, conference: ConferenceEdition, title: string, url: URL,
  organiser: boolean, agendaSearch: boolean) {
  const route = /^#(?:!|\/)/u.test(url.hash) ? url.hash.slice(1) : ''
  let address = url.pathname + url.search + ' ' + route
  try { address = decodeURIComponent(address) } catch { /* Retain malformed escapes as supplied. */ }
  const text = [title, url.hostname, address].join(' ').normalize('NFKC').toLowerCase()
  const names = [product.name, ...product.aliases ?? []].map(name => name.normalize('NFKC').toLowerCase())
  const named = names.some(name => text.includes(name))
  const years = new Set(text.match(/(?<!\d)(?:19|20)\d{2}(?!\d)/gu) ?? [])
  for (const token of text.matchAll(/\b([a-z]+)[ '-]?(\d{2})(?![a-z\d])/gu)) {
    if (token[1] && names.includes(token[1])) years.add(`20${token[2]}`)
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
  const index = /议程|日程|场次列表|\b(?:agenda|schedule|program(?:me)?|all sessions)\b/iu.test(title)
    || /\/(?:议程|日程|agenda|schedule|program(?:me)?|sessions)(?:\.html?)?\/?(?=$|[?#\s])/iu.test(address)
  const track = conference.track?.normalize('NFKC').toLowerCase()
  const trackMatch = Boolean(track && text.includes(track))
  const editionPage = named && matched
  const eligibleAgenda = index && !conflicting && (organiser || agendaSearch) && (editionPage || organiser && agendaSearch)
  return {
    organiserEdition: editionPage && organiser,
    agendaPriority: eligibleAgenda ? 1 + Number(editionPage) * 4 + Number(organiser) * 2 + Number(trackMatch) : 0,
    materialPriority: conflicting ? -1 : Number(editionPage) + Number(trackMatch),
  }
}
