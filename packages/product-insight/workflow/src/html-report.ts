import { escapeReportText as esc, httpUrl, inspectAuthoredHtml, writeAuthoredHtml,
  type ReportMaterials, type ReportSource as Source, type HtmlCall, type HtmlInspection as Inspection } from '@deepseek-ai/dsh-authored-report'
import { productCapturedMaterialKey } from '@deepseek-ai/dsh-product-insight-source'
import type { ProductSynthesisInput } from './report.ts'
import { synthesisAliases } from './synthesis-output.ts'

export interface AuthoredProductReport {
  html: string
  markdown: string
  unanswered: string[]
  repairNote?: string
}

function publicationUrl(value: string): string {
  const link = new URL(value)
  if (['www.bing.com','bing.com'].includes(link.hostname) && link.pathname.toLowerCase() === '/news/apiclick.aspx') {
    const target = link.searchParams.get('url')
    if (target && httpUrl(target)) return target
  }
  return value
}

function sourceCatalog(input: ProductSynthesisInput): Map<string, Source> {
  const catalog = new Map<string, Source>()
  for (const page of [...(input.sources ?? []), ...(input.pageSummaries ?? []).map(s => s.source)]) {
    if (httpUrl(page.url)) catalog.set(page.sourceId, { url: publicationUrl(page.url), title: page.title || publicationUrl(page.url) })
  }
  const evidence = new Map(input.questions.flatMap(q => q.evidence.map(e => [String(e.evidenceId), e] as const)))
  for (const [alias, key] of synthesisAliases(input)) {
    const page = catalog.get(evidence.get(key)?.sourceId ?? '')
    if (page) catalog.set(alias, page)
  }
  for (const image of input.images ?? []) {
    if (!httpUrl(image.pageUrl)) continue
    const url = publicationUrl(image.pageUrl)
    const page = [...catalog.values()].find(s => s.url === url)
    catalog.set(image.id, page ?? { url, title: image.caption || url })
  }
  return catalog
}

function materials(input: ProductSynthesisInput): ReportMaterials {
  const coverage = input.coverage
  const followUps = coverage?.followUps
  const sourceNote = coverage && (coverage.pagesUnread || followUps?.pagesUnread) ? {
    heading: '未读来源与报告边界',
    description: `首轮入选 ${coverage.selectedPages} 页，成功读取正文 ${coverage.pagesRead} 页，未读到 ${coverage.pagesUnread} 页。`
      + (followUps ? `另跟进原始资料 ${followUps.selectedPages} 份，取得正文 ${followUps.pagesRead} 份，未读到 ${followUps.pagesUnread} 份。` : '')
      + '以下页面未作为正文证据，相关结论可能因此缺少来源。',
    items: [...coverage.unreadReasons.map(item => item.title + '：' + item.reason),
      ...(followUps?.unreadReasons ?? []).map(item => '跟进资料 · ' + item.title + '：' + item.reason)],
  } : undefined
  const catalog = sourceCatalog(input)
  const resourceKinds = { paper: '论文', code: '代码', dataset: '数据集', official: '官网', document: '资料' }
  const readingStatus = { reviewed: '本轮已读', captured: '已获取页面，未形成审核提要', unread: '本轮未读',
    fetch_failed: '本轮未取得正文' }
  const readingLinks = new Map((input.readingLinks ?? []).map(link => [link.id, { ...link,
    statusLabel: resourceKinds[link.kind] + ' · ' + readingStatus[link.status] }]))
  const sourceLabel = (id: string, fallback: string): string => {
    const page = catalog.get(id)
    return page ? `${page.title} (${page.url})` : fallback
  }
  return { catalog, readingLinks, repairNotes: () => {
    const pages = (input.pageSummaries ?? []).map(({ source, summary, limitation }) => ({
      ids: [source.sourceId], source: sourceLabel(source.sourceId, source.title || source.url),
      material: { source, summary, limitation },
    }))
    const evidence = new Map(input.questions.flatMap(q => q.evidence.map(item => [String(item.evidenceId), item] as const)))
    const claims = [...synthesisAliases(input)].flatMap(([id, key]) => {
      const note = evidence.get(key)
      return note ? [{ ids: [id], source: sourceLabel(id, note.sourceId ?? id), material: note }] : []
    })
    const images = (input.images ?? []).map(({ id, pageUrl, caption, context, summary, facts }) =>
      ({ ids: [id], source: sourceLabel(id, pageUrl), material: { caption, context, summary, facts } }))
    const links = [...readingLinks.values()].map(link => ({ ids: [link.id], source: link.label, material: link }))
    return [...pages, ...claims, ...images, ...links]
  }, questions: input.questions.map(q => q.questionId), ...(sourceNote && { sourceNote }),
  ...(input.images && { images: input.images }), normalizeUrl: href => productCapturedMaterialKey(publicationUrl(href)) }
}
export type { HtmlRepairUnit } from '@deepseek-ai/dsh-authored-report'
export type HtmlInspection = Omit<Inspection, 'report'> & { report?: AuthoredProductReport }
export function inspectProductHtml(raw: string, input: ProductSynthesisInput): HtmlInspection {
  const { report, ...diagnostics } = inspectAuthoredHtml(raw, materials(input))
  if (!report) return diagnostics
  const { html, markdown, unanswered } = report
  return { ...diagnostics, report: { html, markdown, unanswered } }
}
export async function writeProductHtml(input: ProductSynthesisInput, material: string, call: HtmlCall,
  signal?: AbortSignal): Promise<AuthoredProductReport> {
  const { html, markdown, unanswered, repairNote } = await writeAuthoredHtml(materials(input), material, call, signal)
  return { html, markdown, unanswered, ...(repairNote && { repairNote }) }
}

/** Save a clearly limited draft when the writer fails, using the captured material only. */
export function productHtmlDraft(title: string, input: ProductSynthesisInput): AuthoredProductReport {
  const catalog = sourceCatalog(input)
  const notes = (input.pageSummaries ?? []).map(p => ({ id: p.source.sourceId, text: p.summary, title: p.source.title || p.source.url }))
  if (!notes.length) for (const [id,key] of synthesisAliases(input)) {
    const fact = input.questions.flatMap(q => q.evidence).find(e => String(e.evidenceId) === key)
    if (fact) notes.push({ id,text:fact.sourcedStatement,title:catalog.get(id)?.title ?? '' })
  }
  if (!notes.length) for (const pic of input.images ?? []) notes.push({ id:pic.id,text:pic.summary,title:pic.caption })
  const usable = notes.filter(n => catalog.has(n.id))
  const literal = (value: string) => esc(value).replaceAll('[','［')
  const label = literal(title + ' · 资料草稿')
  if (!usable.length) {
    const sentence = '本轮资料尚不足以形成可引用的产品判断。'
    const document = '<!doctype html><html lang="zh-CN"><head><title>' + label + '</title></head><body><h1>' + label
      + '</h1><p>' + sentence + '</p></body></html>'
    const { report } = inspectProductHtml(document, {
      scope: input.scope, questions: [], ...(input.coverage && { coverage: input.coverage }),
    })
    if (!report) throw Error('资料草稿缺少有效的标题或正文。')
    return { ...report, unanswered: input.questions.map(q => q.questionId), repairNote: sentence }
  }
  const html = '<!doctype html><html lang="zh-CN"><head><title>' + label + '</title></head><body><h1>' + label
    + '</h1><p>综合写作未完成。以下为本轮可追溯的资料。</p>' + usable.map(n =>
    '<section><h2>' + literal(n.title) + '</h2><p>' + literal(n.text) + '[[cite:' + n.id + ']]</p></section>').join('')
    + '<ol data-report-sources></ol></body></html>'
  const result = inspectProductHtml(html,input)
  if (!result.report) throw Error('本轮材料无法形成可溯源的资料草稿。')
  return result.report
}
