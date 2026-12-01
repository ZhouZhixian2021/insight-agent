/** An offset-preserving index of one paper, used after the model has judged the paragraph. */
interface Passage { readonly id: number; readonly text: string; readonly locator?: { readonly kind: string } }
interface Occurrence { readonly id: number; readonly quote: string }
interface View { text: string; offsets: number[]; ends: number[] }

const ligatures: Record<string, string> = { 'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl' }

function view(raw: string, keepHyphen: boolean, pdfLayout = true): View {
  const offsets: number[] = [], ends: number[] = []
  let text = ''
  for (const m of raw.matchAll(/(?<=[A-Za-z])-[^\S\n\r]*\r?\n[^\S\n\r]*(?=[a-z])|\s+|[\s\S]/gu)) {
    const s = m[0]
    let value = ligatures[s] ?? s
    if (/^\s/u.test(s)) {
      const chineseWrap = pdfLayout && /[\r\n]/u.test(s) && /\p{Script=Han}/u.test(raw.charAt(m.index - 1))
        && /\p{Script=Han}/u.test(raw.charAt(m.index + s.length))
      value = chineseWrap ? '' : ' '
    } else if (s.startsWith('-') && s.length > 1) {
      value = pdfLayout ? (keepHyphen ? '-' : '') : '- '
    } else if (s === '\u00ad' && /[a-z]/iu.test(raw.charAt(m.index - 1)) && /[a-z]/iu.test(raw.charAt(m.index + 1))) value = ''
    text += value
    for (let i = 0; i < value.length; i++) { offsets.push(m.index); ends.push(m.index + s.length) }
  }
  return { text, offsets, ends }
}

function boundary(raw: string, start: number, end: number) {
  const prefix = raw.slice(Math.max(0, start - 32), start), suffix = raw.slice(end, end + 8)
  // Never turn a signed number or a substring of another word/number into a citation.
  if (/\w$/u.test(prefix) && /^\w/u.test(raw.charAt(start))) return false
  if (/\w/u.test(raw.charAt(end - 1)) && /^\w/u.test(suffix)) return false
  if (/\d/u.test(raw.charAt(start)) && /(?:[+−<>=≤≥-]|\d[.,])\s*$/u.test(prefix)) return false
  if (/\d/u.test(raw.charAt(start)) && /–\s*$/u.test(prefix) && !/(?:\d(?:[x%×])?|\))\s*–\s*$/u.test(prefix)) return false
  if (/\d/u.test(raw.charAt(end - 1)) && /^[.,]\d/u.test(suffix)) return false
  return !/(?:\b(?:not|never|without|no|cannot)|n['’]t)\s+$|\b(?:non|un|dis|anti)-\s*$|[不未无非]$/iu.test(prefix)
}

/** Resolve declared locations first and relocate only a unique span of this paper; always return exact saved text. */
export function paperQuoteIndex(passages: readonly Passage[]) {
  const cached = new Map<Passage, View[]>()
  const shapes = new Map<Passage, string>()
  // Used only to reject a risky relocation when the declared page describes a different value or polarity.
  const shape = (s: string) => s.replace(/\bcannot\b/giu, 'can').replace(/n['’]t\b|\b(?:not|never|without|no)\b|没有|[不未无]/giu, '')
    .replace(/[+−-]?\d+(?:[.,]\d+)*/gu, '#').replace(/\s+/gu, ' ').trim()
  function find(pages: readonly Passage[], q: string) {
    const found = new Map<string, Occurrence>()
    const pdfQueries = new Set([view(q, false).text, view(q, true).text])
    const htmlQueries = [view(q, true, false).text]
    for (const page of pages) {
      const pdf = !page.locator || page.locator.kind === 'page_section'
      let forms = cached.get(page)
      if (!forms) {
        const plain = view(page.text, false, pdf)
        forms = [plain]
        if (pdf && /-[^\S\n\r]*\r?\n/u.test(page.text)) forms.push(view(page.text, true))
        cached.set(page, forms)
      }
      for (const form of forms) for (const needle of pdf ? pdfQueries : htmlQueries) {
        if (!needle) continue
        let pos = form.text.indexOf(needle)
        while (pos >= 0) {
          const start = form.offsets[pos], end = form.ends[pos + needle.length - 1]
          if (start !== undefined && end !== undefined && form.offsets[pos - 1] !== start
            && form.ends[pos + needle.length] !== end && boundary(page.text, start, end)) {
            found.set([page.id, start, end].join('/'), { id: page.id, quote: page.text.slice(start, end) })
            if (found.size > 1) return found
          }
          pos = form.text.indexOf(needle, pos + 1)
        }
      }
    }
    return found
  }
  return (id: unknown, quote: string): Occurrence | string => {
    if (!quote) return '引文为空。'
    const page = passages.find(p => p.id === id)
    if (page) {
      const offset = page.text.indexOf(quote)
      if (offset >= 0) {
        if (page.text.indexOf(quote, offset + 1) >= 0) return '本段引文在指定位置多次出现，请补充相邻原文。'
        if (boundary(page.text, offset, offset + quote.length)) return { id: page.id, quote }
        return '引文截断了原文的词语、数字或否定限定，请补全上下文。'
      }
      const local = find([page], quote)
      const located = local.values().next().value
      if (local.size === 1 && located) return located
      if (local.size > 1) return '排版还原后，同一页有多个匹配位置。'
    }
    const matches = find(passages, quote)
    const match = matches.values().next().value
    if (matches.size === 1 && match) {
      if (page) {
        const declared = shapes.get(page) ?? shape(cached.get(page)?.[0]?.text ?? page.text)
        shapes.set(page, declared)
        const pattern = shape(view(quote, false).text)
        if (pattern && declared.includes(pattern)) return '原标注位置有相似内容，数字、词界或否定条件可能不同，请重新核对。'
      }
      return match
    }
    return matches.size ? '同一篇论文有多个可能的引文位置，请明确原文片段。' : '原文没有逐字或等价排版的匹配，请核对数字、单位和否定词。'
  }
}
