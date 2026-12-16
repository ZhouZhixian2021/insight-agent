import { parse, parseFragment, Parser, type DefaultTreeAdapterTypes as Tree, type Token } from 'parse5'

import { fragmentIds, normalizeWebCitationLabels, repairPacket, type RepairNote } from './repair-material.ts'
export type { RepairNote } from './repair-material.ts'

/** A captured source or paper version; IDs in a report resolve only in this catalog. */
export interface ReportSource { url: string; title: string; key?: string; documentUrl?: string }
/** A named resource observed in a captured source, offered separately from sentence citations. */
export interface ReportReadingLink { url: string; label: string; statusLabel: string }
/** Original illustration and its caption, keyed by the writer's citation identifier. */
export interface ReportImage {
  id: string
  imageUrl: string
  caption: string
  summary: string
  referenceLabel?: string
  boundCaption?: string
  dataUrl?: string
}
/** Source identities, images and optional reader notes for a single report. */
export interface ReportMaterials {
  catalog: ReadonlyMap<string, ReportSource>
  readingLinks?: ReadonlyMap<string, ReportReadingLink>
  /** Supplies source notes only when a local citation or illustration repair is needed. */
  repairNotes?: () => readonly RepairNote[]
  images?: readonly ReportImage[]
  questions: readonly string[]
  /** Compare captured URLs by source identity while rendering the recorded original address. */
  normalizeUrl?: (url: string) => string
  /** Caller-supplied acquisition note, rendered separately from cited evidence. */
  sourceNote?: { heading: string; description: string; items: readonly string[] }
  /** Require evidence-specific citation markers and keep their connection to the authored text. */
  bindEvidence?: boolean
  /** Check one bound passage; a reason requests repair of that HTML block only. */
  validatePassage?: (passage: CitedPassage) => string | undefined
  /** Extra instructions for a caller's local repair request. */
  repairInstruction?: string
  /** Normalize a proposed fragment using only the IDs eligible for its repair unit. */
  normalizeRepairFragment?: (html: string, allowedIds: ReadonlySet<string>) => string
  /** Locate table row and caption repairs as separate units when requested by a caller. */
  localizeTableRepairs?: boolean
  /** Check bound passages against the caller's evidence requirements; a reason requests a revised document. */
  validatePassages?: (passages: readonly CitedPassage[]) => string | undefined
}
/** Passage with the evidence identities actually cited in its authored HTML. */
export interface CitedPassage { text: string; ids: string[]; finding?: string; questions: number[] }
/** Validated offline HTML, Markdown and extracted citation bindings. */
export interface AuthoredReport {
  html: string
  markdown: string
  unanswered: string[]
  answered: string[]
  title: string
  passages: CitedPassage[]
  repairNote?: string
}
type Element = Tree.Element
type Node = Tree.ChildNode
const allowed = new Set('main article section header footer aside nav address h1 h2 h3 h4 h5 h6 p div span ul ol li dl dt dd table caption colgroup col thead tbody tfoot tr th td figure figcaption blockquote strong em b i small mark abbr time cite code pre kbd sub sup br hr a details summary'.split(' '))
const discard = new Set('script style noscript iframe object embed svg math link meta base form input button audio video template'.split(' '))
const element = (n: Node): n is Element => 'tagName' in n
const attr = (e: Element, key: string) => e.attrs.find(a => a.name === key)?.value
/** Escape source text for insertion in HTML text or quoted attribute values.
 * @param text Captured title, label or prose.
 * @returns Text with HTML delimiters escaped.
 */
export const escapeReportText = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const textOf = (n: Node): string => 'value' in n ? n.value : element(n) ? n.childNodes.map(textOf).join('') : ''
const matches = (p: Tree.ParentNode, tag: string): Element[] => p.childNodes.flatMap(n =>
  element(n) ? [...(n.tagName === tag ? [n] : []), ...matches(n, tag)] : [])
const raster = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z\d+/]+=*$/iu
/** Check whether a string is an absolute HTTP or HTTPS URL.
 * @param value Candidate citation URL.
 * @returns Whether the URL can be used in the report.
 */
export function httpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return /^https?:$/u.test(url.protocol) && !url.username && !url.password
  } catch { return false }
}
const esc = escapeReportText
const cleanCss = (v: string) => /[<\\]|@import\b|url\s*\(|image-set\s*\(|expression\s*\(/iu.test(v) ? '' : v
const marker = /\[\[\s*cite\s*:\s*([^\]]+?)\s*\]\]/giu
const markerIds = (text: string) => [...text.matchAll(marker)]
  .flatMap(m => (m[1] ?? '').trim().toUpperCase().split(/[\s,，、;；]+/u))

function sourceLinks(input: ReportMaterials): (href: string) => string | undefined {
  const ids = new Map<string, string>()
  for (const [id, source] of input.catalog) {
    const key = input.normalizeUrl?.(source.url) ?? source.url
    if (!ids.has(key)) ids.set(key, id)
  }
  return href => httpUrl(href) ? ids.get(input.normalizeUrl?.(href) ?? href) : undefined
}
const citationLabel = /^(?:\[\s*\d+(?:\s*[,，、–-]\s*\d+)*\s*\]\s*)+$/u
const contentPolicy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"
const mechanics = '.dsh-cited-end{white-space:nowrap}sup.dsh-cite{font-size:.72em;line-height:0;vertical-align:super;white-space:nowrap}sup.dsh-cite a{color:inherit;text-decoration:none;border:0}img{max-width:100%;height:auto}.dsh-table-scroll{max-width:100%;overflow-x:auto}'

function attributes(node: Element): string {
  return node.attrs.flatMap(({ name, value }) => {
    if (name === 'style') value = cleanCss(value)
    else if (!/^(?:class|id|lang|dir|title|role|scope|rowspan|colspan|datetime|open|aria-label|aria-labelledby)$/u.test(name)) return []
    return value || name === 'open' ? [' ' + name + '="' + esc(value) + '"'] : []
  }).join('')
}

function neighboringText(node: Element): string[] {
  const result: string[] = []
  for (const direction of [-1, 1]) {
    let at = node
    while (at.parentNode && 'tagName' in at.parentNode) {
      const siblings = at.parentNode.childNodes
      const offset = siblings.indexOf(at)
      const adjacent = (direction < 0 ? siblings.slice(0, offset).reverse() : siblings.slice(offset + 1))
        .find(s => element(s) && !discard.has(s.tagName) && s.tagName !== 'style' && textOf(s).trim())
      if (adjacent) {
        const value = textOf(adjacent).replace(/\s+/gu, ' ').trim()
        result.push(direction < 0 ? value.slice(-520) : value.slice(0,520))
        break
      }
      if (at.parentNode.tagName === 'body') break
      at = at.parentNode
    }
  }
  return result
}

/** Rejected fragment with offsets into the original document. */
export interface HtmlRepairUnit { id: string; original: string; reason: string; start: number; end: number; context?: readonly string[] }
/** Local validation outcome with either the report or information for its repair. */
export interface HtmlInspection { report?: AuthoredReport; issues: HtmlRepairUnit[]; problem?: string }

// Track explicit document boundaries before HTML tree correction merges adjacent documents.
// The parser ignores apparent tags in comments, scripts, styles and quoted attributes.
class ReportEnvelope extends Parser<Tree.DefaultTreeAdapterMap> {
  readonly opens = new Set<number>()
  readonly closes = new Set<number>()
  readonly doctypes: Token.Location[] = []

  override onStartTag(token: Token.TagToken): void {
    if (token.tagName === 'html' && token.location) this.opens.add(token.location.startOffset)
    super.onStartTag(token)
  }
  override onEndTag(token: Token.TagToken): void {
    if (token.tagName === 'html' && token.location) this.closes.add(token.location.endOffset)
    super.onEndTag(token)
  }
  override onDoctype(token: Token.DoctypeToken): void {
    if (token.location) this.doctypes.push(token.location)
    super.onDoctype(token)
  }
}

/** Bind captured sources and images to the authored static layout.
 * Web report material IDs in brackets and their enclosing external links must identify the same source.
 * @param raw Writer response containing the report HTML.
 * @param input Source and image identities from this investigation.
 * @returns A validated report or the precise issues that need a correction.
 */
export function inspectAuthoredHtml(raw: string, input: ReportMaterials): HtmlInspection {
  const envelope = new ReportEnvelope({ sourceCodeLocationInfo: true })
  envelope.tokenizer.write(raw, true)
  const [open] = envelope.opens, [end] = envelope.closes
  if (envelope.opens.size !== 1 || envelope.closes.size !== 1 || open === undefined || end === undefined || end <= open) {
    return { issues: [], problem: '写作响应必须包含唯一且完整的 HTML 文档。' }
  }
  const doctype = envelope.doctypes.find(d => d.endOffset <= open && !raw.slice(d.endOffset, open).trim())
  const start = doctype?.startOffset ?? open
  const doc = start === 0 && end === raw.length ? envelope.document : parse(raw.slice(start,end), { sourceCodeLocationInfo: true })
  const root = matches(doc, 'html')[0], head = matches(doc, 'head')[0], body = matches(doc, 'body')[0]
  if (!root || !head || !body) return { issues: [], problem: '写作响应缺少完整的 HTML 正文。' }
  const title = matches(head, 'title').map(textOf).find(t => t.trim())
  if (!title || !matches(body, 'h1').some(h => textOf(h).trim())
    || !textOf(body).trim()) return { issues: [], problem: '需要完整的 HTML 文档、文档标题和有内容的正文标题。' }
  if (!input.bindEvidence) normalizeWebCitationLabels(body)
  const catalog = input.catalog
  const readingLinks = new Map([...input.readingLinks ?? []].filter(([, link]) => httpUrl(link.url)))
  const readingAnchor = (link: ReportReadingLink) => '<a class="dsh-reading-link" href="' + esc(link.url)
    + '" target="_blank" rel="noopener noreferrer">' + esc(link.label) + '（' + esc(link.statusLabel) + '）</a>'
  const linkedId = sourceLinks(input)
  const images = new Map((input.images ?? []).map(image => [image.id, image]))
  const originalCaptions = new Map<Element, string>()
  const captionedImages = new Set<Element>()
  const figureOwner = (item: Element) => {
    for (let parent = item.parentNode; parent && 'tagName' in parent; parent = parent.parentNode) {
      if (parent.tagName === 'figure') return parent
    }
    return undefined
  }
  for (const figure of matches(body, 'figure')) {
    const placed = matches(figure, 'img').filter(img => figureOwner(img) === figure)
    const captions = placed.map(img => images.get(attr(img, 'data-image')?.trim().toUpperCase() ?? '')?.boundCaption)
    if (!captions.length || !captions.every((c): c is string => Boolean(c))) continue
    for (const original of matches(figure, 'figcaption').filter(el => figureOwner(el) === figure)) {
      const parent = original.parentNode
      if (parent) parent.childNodes = parent.childNodes.filter(n => n !== original)
    }
    const caption: Element = { nodeName: 'figcaption', tagName: 'figcaption', namespaceURI: figure.namespaceURI,
      attrs: [], childNodes: [], parentNode: figure }
    const text = captions.join(' · ')
    caption.childNodes.push({ nodeName: '#text', value: text, parentNode: caption })
    figure.childNodes.push(caption)
    originalCaptions.set(caption, text)
    placed.forEach(img => captionedImages.add(img))
  }
  const used = new Map<string, { number: number; source: ReportSource; imageIds: Set<string> }>()
  const issues = new Map<number, HtmlRepairUnit>()
  let bibliography: Element | undefined
  const bindings = new Map<Element, Set<string>>()
  const record = (owner: Element, ids: readonly string[]) => {
    if (!input.bindEvidence) return
    let block = owner
    while (!['p','li','tr','figcaption','figure','dt','dd','blockquote','h1','h2','h3',
      ...(input.localizeTableRepairs ? ['caption'] : [])].includes(block.tagName)
      && block.parentNode && 'tagName' in block.parentNode && block.parentNode.tagName !== 'body') block = block.parentNode
    const set = bindings.get(block) ?? new Set<string>()
    for (const id of ids) if (catalog.has(id)) set.add(id)
    if (set.size) bindings.set(block, set)
  }
  const citationsFor = (ids: readonly string[]) => {
    const group = new Map<number, string>()
    for (const id of ids) {
      const source = catalog.get(id)
      if (!source) continue
      const key = source.key ?? input.normalizeUrl?.(source.url) ?? source.url
      let ref = used.get(key)
      if (!ref) {
        ref = { number: used.size + 1, source, imageIds: new Set() }
        used.set(key, ref)
      }
      if (images.has(id)) ref.imageIds.add(id)
      group.set(ref.number, input.bindEvidence ? source.url : ref.source.url)
    }
    return [...group].sort(([a], [b]) => a - b).map(([number, url]) =>
      '<sup class="dsh-cite"><a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">[' + String(number) + ']</a></sup>').join('')
  }
  const issue = (owner: Element, why: string) => {
    let block = owner
    while (!['p','li','td','th','figcaption','figure','h1','h2','h3','dd',
      ...(input.localizeTableRepairs ? ['tr','caption'] : [])].includes(block.tagName)
      && block.parentNode && 'tagName' in block.parentNode && block.parentNode.tagName !== 'body') block = block.parentNode
    const loc = block.sourceCodeLocation
    if (!loc) return
    const existing = issues.get(loc.startOffset)
    if (existing) existing.reason += ' ' + why
    else issues.set(loc.startOffset, { id: 'R' + String(issues.size + 1), start: start + loc.startOffset,
      end: start + loc.endOffset, original: raw.slice(start + loc.startOffset, start + loc.endOffset),
      reason: why, context: neighboringText(block) })
  }
  // Keep the citation group and the last character of its sentence together even on a narrow screen.
  const citedText = (value: string, owner: Element): string => {
    const groups = /([^\s[\]，。！？；：、,.!?;:])?([。！？；：，、.,!?;:”’）)]*)[ \t]*((?:\[\[\s*cite\s*:\s*[^\]]+\]\](?:[ \t]*(?=\[\[\s*cite))?)+)/giu
    let result = '', last = 0
    for (const group of value.matchAll(groups)) {
      result += esc(value.slice(last,group.index))
      const ids = markerIds(group[3] ?? '')
      const unknown = ids.filter(id => !catalog.has(id))
      if (unknown.length) issue(owner, '核对引用 ' + unknown.join('、') + '，只使用实际支持此句的本轮编号；缺乏依据时改写该句。')
      record(owner, ids)
      const citations = citationsFor(ids)
      result += '<span class="dsh-cited-end">' + esc(group[1] ?? '') + citations + esc(group[2] ?? '') + '</span>'
      last = group.index + group[0].length
    }
    result += esc(value.slice(last))
    if (/\[\[\s*cite\b/iu.test(result)) issue(owner, '引用标记不完整，请保留对应句子并更正材料编号。')
    return result
  }
  const render = (n: Node, owner: Element, inNavigation = false, inLink = false): string => {
    if ('value' in n) {
      if (input.bindEvidence && !inNavigation && !inLink && /\[\d+(?:[,，–-]\d+)*\]/u.test(n.value.replace(marker, '')))
        issue(owner, '请用本轮摘录或图号绑定数字角标。')
      return citedText(n.value, owner)
    }
    if (!element(n) || discard.has(n.tagName)) return ''
    const tag = n.tagName
    if (input.validatePassages && attr(n, 'data-finding') !== undefined && !bindings.has(n)) bindings.set(n, new Set())
    const readingId = attr(n, 'data-reading')
    if (tag === 'a' && readingId !== undefined) {
      const link = readingLinks.get(readingId.trim().toUpperCase())
      if (!link || inLink || owner.tagName === 'sup' || citationLabel.test(textOf(n).trim())) {
        issue(n, '延伸阅读须使用实际提供的 L 编号和独立的普通链接；事实角标请引用已读材料。')
        return ''
      }
      return readingAnchor(link)
    }
    const originalCaption = originalCaptions.get(n)
    if (originalCaption) return '<figcaption>' + esc(originalCaption) + '</figcaption>'
    if (attr(n, 'data-report-sources') !== undefined && ['ol','ul','div','section'].includes(tag)) {
      if (bibliography) return ''
      const token = '<!--dsh-report-sources-->'
      bibliography = n
      return token
    }
    if (tag === 'img') {
      const id = attr(n, 'data-image')?.trim().toUpperCase()
      const image = id && images.get(id)
      if (!image || (image.dataUrl === undefined ? !input.bindEvidence : !raster.test(image.dataUrl)) || !catalog.has(image.id)) {
        issue(n, '只能展示本轮提供的有效原图。请在这个位置更正图片编号或移除配图。')
        return ''
      }
      record(n, [image.id])
      const source = image.dataUrl === undefined ? ' data-report-image="' + esc(image.id) + '"' : ' src="' + image.dataUrl + '"'
      const placed = '<img alt="' + esc(image.boundCaption || attr(n,'alt') || image.caption || image.summary) + '"' + source
        + (httpUrl(image.imageUrl) ? ' data-original="' + esc(image.imageUrl) + '"' : '') + '>' + citationsFor([image.id])
      return image.boundCaption && !captionedImages.has(n)
        ? placed + '<span class="dsh-original-caption">' + esc(image.boundCaption) + '</span>' : placed
    }
    const navigation = inNavigation || tag === 'nav' || attr(n, 'role') === 'navigation'
    const children = n.childNodes.map(c => render(c, n, navigation, inLink || tag === 'a')).join('')
    if (!allowed.has(tag)) return children
    let attrs = attributes(n)
    if (tag === 'sup') {
      if (children.includes('<sup class="dsh-cite">')) return children
      if (!inLink && !navigation && !matches(n, 'a').length && citationLabel.test(textOf(n).trim())) {
        issue(n, '这个数字上标没有对应的本轮材料。请在原句写入对应材料标记。')
        return ''
      }
    }
    if (tag === 'a') {
      const href = attr(n, 'href') ?? ''
      if (children.includes('<sup class="dsh-cite">')) {
        if (!input.bindEvidence && href && !href.startsWith('#')) {
          const ids = markerIds(textOf(n))
          const target = linkedId(href)
          if (ids.length && (!target || ids.some(id => linkedId(catalog.get(id)?.url ?? '') !== target))) {
            issue(n, '引用编号 ' + ids.join('、') + ' 与链接' + (target ? '指向的 ' + target : '所指的未收录网址')
              + ' 不一致。请核对原句和材料，引用实际支持这句话的来源。')
          }
        }
        return children
      }
      const label = textOf(n).trim()
      const numbered = !navigation && (citationLabel.test(label)
        || /^\d+$/u.test(label) && (owner.tagName === 'sup' || matches(n, 'sup').length > 0 || attr(n, 'role') === 'doc-noteref'))
      if (input.bindEvidence && (numbered || href && !href.startsWith('#'))) {
        issue(n, '请把论文链接替换成本轮实际支撑原句的摘录或图号。')
        return children
      }
      if (numbered && (!href || href.startsWith('#'))) {
        const entries = href.length > 1 ? matches(body, 'li').filter(li => attr(li, 'id') === href.slice(1)) : []
        const entry = entries.length === 1 ? entries[0] : undefined
        const links = entry ? matches(entry, 'a').map(a => attr(a, 'href') ?? '').filter(u => !u.startsWith('#')) : []
        const ids = links.map(linkedId)
        if (ids.length && ids.every((id): id is string => Boolean(id))) return citationsFor(ids)
        issue(n, '这个数字角标缺少可确认的来源网址。请在原句使用本轮材料编号 [[cite:P…]]、[[cite:I…]] 或 [[cite:E…]]。')
        return ''
      }
      if (/^#[^\s"'<>]+$/u.test(href)) attrs += ' href="' + esc(href) + '"'
      else if (href) {
        const id = linkedId(href)
        const reading = !id && !numbered && [...readingLinks.values()].find(link => link.url === href)
        if (reading) return readingAnchor(reading)
        if (!id) { issue(n, '链接不在本轮来源中，请改为有依据的句末引用或去掉未经提供的链接。'); return children }
        return (numbered ? '' : children) + citationsFor([id])
      }
    }
    if (['br','hr','col'].includes(tag)) return '<' + tag + attrs + '>'
    const markup = '<' + tag + attrs + '>' + children + '</' + tag + '>'
    return tag === 'table' ? '<div class="dsh-table-scroll">' + markup + '</div>' : markup
  }
  const bodyHtml = body.childNodes.map(n => render(n, body)).join('')
  const collectPassageEntries = () => [...bindings].map(([block, ids]): { block: Element; passage: CitedPassage } => {
    let section: Element | undefined = block
    while (section && attr(section,'data-questions') === undefined)
      section = section.parentNode && 'tagName' in section.parentNode ? section.parentNode : undefined
    const questions = (section && attr(section,'data-questions') || '').split(/[\s,，、]+/u)
      .filter(id => /^Q[1-9]\d*$/u.test(id)).map(id => Number(id.slice(1)) - 1).filter(i => i < input.questions.length)
    const finding = attr(block, 'data-finding')
    return { block, passage: { text: textOf(block).replace(marker,'').trim()
      || [...ids].map(id => images.get(id)?.caption || catalog.get(id)?.title).filter(Boolean).join('、'),
    ids: [...ids], questions, ...(finding && { finding }) } }
  })
  const earlyEntries = input.validatePassage ? collectPassageEntries() : undefined
  for (const { block, passage } of earlyEntries ?? []) {
    const problem = input.validatePassage?.(passage)
    if (problem) issue(block, problem)
  }
  if (issues.size) {
    const ordered = [...issues.values()].sort((a, b) => a.start - b.start)
    return { issues: ordered.filter((unit, i) => !ordered.slice(0, i).some(p => p.end >= unit.end)) }
  }
  if (catalog.size && !used.size) return { issues: [], problem: '正文需要为本轮材料支持的事实标注句末引用。' }
  const list = '<ol' + (bibliography ? attributes(bibliography) : '') + '>' + [...used.values()].map(({ source,imageIds }) =>
    '<li><a href="' + esc(source.documentUrl ?? source.url) + '" target="_blank" rel="noopener noreferrer">' + esc(source.title) + '</a>'
    + (imageIds.size ? '（' + (input.bindEvidence ? [...imageIds].map(id => esc(images.get(id)?.referenceLabel ?? id)).join('、')
      : '图 ' + [...imageIds].map(esc).join('、')) + '）' : '') + '</li>').join('') + '</ol>'
  const note = input.sourceNote
  const noteHtml = note ? '<section class="dsh-source-coverage"><h2>' + esc(note.heading) + '</h2><p>' + esc(note.description)
    + '</p><ul>' + note.items.map(item => '<li>' + esc(item) + '</li>').join('') + '</ul></section>' : ''
  const content = bibliography ? bodyHtml.replace('<!--dsh-report-sources-->', () => noteHtml + list)
    : bodyHtml + noteHtml + (used.size ? list : '')
  const styles = matches(head, 'style').map(textOf).map(cleanCss).filter(Boolean).join('\n')
  const html = '<!doctype html><html' + attributes(root) + '><head><meta charset="utf-8">'
    + '<meta http-equiv="Content-Security-Policy" content="' + contentPolicy + '"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>' + esc(title) + '</title><style>' + styles + '\n' + mechanics + '</style></head><body' + attributes(body) + '>'
    + content + '</body></html>'
  const markedQuestions = (name: string) => {
    const meta = matches(head,'meta').find(m => attr(m,'name') === name)
    const labels = new Set((meta && attr(meta,'content') || '').toUpperCase().split(/[\s,，、]+/u))
    return input.questions.filter((_,i) => labels.has('Q' + String(i + 1)))
  }
  const passages = (earlyEntries ?? collectPassageEntries()).map(({ passage }) => passage)
  const problem = input.validatePassages?.(passages)
  if (problem) return { issues: [], problem }
  return { issues: [], report: { html, title, passages, markdown: markdownFromHtml(html),
    unanswered: markedQuestions('dsh-unanswered'), answered: markedQuestions('dsh-answered') } }
}

/** Convert the saved report to Markdown.
 * @param html Validated standalone HTML.
 * @returns Markdown containing the authored text, tables and citations.
 */
export function markdownFromHtml(html: string): string {
  const body = matches(parse(html), 'body')[0]
  if (!body) throw Error('保存的 HTML 缺少正文。')
  const md = (n: Node): string => {
    if ('value' in n) return n.value.replace(/\s+/gu, ' ')
    if (!element(n)) return ''
    const tag = n.tagName, children = n.childNodes.map(md).join('')
    if (tag === 'img' && !attr(n,'data-original')) return attr(n,'alt') ?? ''
    if (tag === 'img') return '![' + (attr(n,'alt') ?? '').replaceAll(']','\\]') + '](<' + (attr(n,'data-original') ?? '') + '>)'
    const href = attr(n, 'href')
    if (tag === 'a' && href) return '[' + children.replace(/[[\]]/gu,'\\$&') + '](<' + href + '>)'
    if (/^h[1-6]$/u.test(tag)) return '\n\n' + '#'.repeat(Number(tag[1])) + ' ' + children.trim() + '\n\n'
    if (tag === 'br') return '  \n'
    if (tag === 'hr') return '\n\n---\n\n'
    if (tag === 'strong' || tag === 'b') return '**' + children.trim() + '**'
    if (tag === 'em' || tag === 'i') return '*' + children.trim() + '*'
    if (tag === 'table') {
      const rows = matches(n,'tr').map(r => r.childNodes.filter(element).filter(c => ['td','th'].includes(c.tagName))
        .map(c => c.childNodes.map(md).join('').trim().replaceAll('|','\\|').replace(/\s*\n\s*/gu,' '))).filter(r => r.length)
      if (!rows[0]) return ''
      const caption = matches(n,'caption')[0]
      return '\n\n' + (caption ? textOf(caption).trim() + '\n\n' : '') + [rows[0],rows[0].map(() => '---'),...rows.slice(1)].map(c => '| ' + c.join(' | ') + ' |').join('\n') + '\n\n'
    }
    if (tag === 'li') {
      const parent = n.parentNode
      const number = parent && 'tagName' in parent && parent.tagName === 'ol' ? parent.childNodes.filter(element).indexOf(n) + 1 : 0
      return (number ? String(number) + '. ' : '- ') + children.trim() + '\n'
    }
    if (['p','div','li','dl','dt','dd','blockquote','pre','figure','figcaption','ul','ol','section','header','footer','article','aside'].includes(tag)) return '\n\n' + children.trim() + '\n\n'
    return children
  }
  return body.childNodes.map(md).join('').replace(/\n[ \t]+\n/gu,'\n\n').replace(/\n{3,}/gu,'\n\n').trim() + '\n'
}

/** Keep successful prose intact when only an individual citation or illustration needs repair. */
export type HtmlCall = (user: string, attempt: 1 | 2, correction: boolean,
  validate: (text: string) => string[]) => Promise<{ text: string; error: string | null }>

/** The returned HTML still fails document or citation checks after the permitted repair. */
export class AuthoredHtmlValidationError extends Error {}

/** Generate and inspect an offline report, requesting a correction for invalid fragments when possible.
 * @param input Captured sources and permitted figures.
 * @param material The writer's instructions and research material.
 * @param call Model dispatcher for writing and correction.
 * @param signal Optional cancellation of the writing operation.
 * @returns A finished report with source bindings and any repair note.
 */
export async function writeAuthoredHtml(input: ReportMaterials, material: string, call: HtmlCall,
  signal?: AbortSignal): Promise<AuthoredReport> {
  let last: { raw: string; inspected: HtmlInspection } | undefined
  const inspect = (raw: string) => {
    if (last?.raw !== raw) last = { raw, inspected: inspectAuthoredHtml(raw,input) }
    return last.inspected
  }
  const reasons = (v: HtmlInspection) => v.problem ? [v.problem] : v.issues.map(i => i.id + ': ' + i.reason)
  const validate = (raw: string) => reasons(inspect(raw))
  const first = await call(material,1,false,validate)
  signal?.throwIfAborted()
  const inspected = inspect(first.text)
  if (first.error === null && inspected.report) return inspected.report
  if (inspected.issues.length && (first.error === null || first.error === 'invalid_output')) {
    const units = inspected.issues
    const webSourceId = input.bindEvidence ? undefined : sourceLinks(input)
    const scope = repairPacket(units, input.repairNotes?.() ?? [...input.catalog].map(([id, source]) =>
      ({ source: source.title, ids: [id], material: { url: source.url } })), (input.images ?? []).map(i => i.id), webSourceId)
    const merge = (text: string): string => {
      let edits: { id: string; html: string }[] = []
      try {
        const parsed: unknown = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/giu, ''))
        if (Array.isArray(parsed)) edits = (parsed as unknown[]).flatMap(e =>
          e && typeof e === 'object' && 'id' in e && typeof e.id === 'string' && 'html' in e && typeof e.html === 'string'
            ? [{ id: e.id, html: e.html }] : [])
      } catch { return first.text }
      let draft = first.text
      for (const unit of [...units].reverse()) {
        const candidates = edits.filter(e => e.id === unit.id)
        if (candidates.length !== 1 || typeof candidates[0]?.html !== 'string') continue
        const permitted = scope.allowed.get(unit.id) ?? new Set<string>()
        const replacement = (input.normalizeRepairFragment?.(candidates[0].html, permitted) ?? candidates[0].html).trim()
        if (fragmentIds(replacement, webSourceId).some(id => !scope.allowed.get(unit.id)?.has(id))) continue
        const nodes = parseFragment(replacement).childNodes.filter(n => element(n) || 'value' in n && n.value.trim())
        const tag = unit.original.match(/^<([a-z0-9]+)/iu)?.[1]?.toLowerCase()
        const replacementNode = nodes[0]
        if (nodes.length !== 1 || !replacementNode || !element(replacementNode) || replacementNode.tagName !== tag) continue
        draft = draft.slice(0,unit.start) + replacement + draft.slice(unit.end)
      }
      return draft
    }
    const repairUser = input.repairInstruction ? JSON.stringify({ ...JSON.parse(scope.user),
      instructions: JSON.parse(scope.user).instructions + ' ' + input.repairInstruction }) : scope.user
    const second = await call(repairUser,2,true,text => validate(merge(text)))
    signal?.throwIfAborted()
    let draft = second.error === null || second.error === 'invalid_output' ? merge(second.text) : first.text
    const repaired = inspect(draft)
    if (repaired.report) return repaired.report
    for (const unit of [...repaired.issues].reverse()) {
      const tag = unit.original.match(/^<([a-z0-9]+)/iu)?.[1]?.toLowerCase() ?? 'p'
      const gap = tag === 'img' ? '' : '<' + tag + '>本轮资料未能核实此处内容。</' + tag + '>'
      draft = draft.slice(0,unit.start) + gap + draft.slice(unit.end)
    }
    const partial = inspect(draft)
    if (partial.report) return { ...partial.report, repairNote: '个别引用或配图未能修复，对应位置已标明资料缺口。' }
    throw new AuthoredHtmlValidationError(reasons(repaired).join(' ') || '局部修订未能形成可溯源的报告。')
  }
  const retry = await call(JSON.stringify({ ...JSON.parse(material), correction: inspected.problem ?? '前次文档未完整交付，请完成 HTML 成稿。' }),2,false,validate)
  signal?.throwIfAborted()
  const final = inspect(retry.text)
  if (retry.error === null && final.report) return final.report
  throw new AuthoredHtmlValidationError(reasons(final).join(' ') || '写作调用未交付完整 HTML。')
}
