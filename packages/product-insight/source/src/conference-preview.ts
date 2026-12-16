import type { ProductMaterialLink } from '@deepseek-ai/dsh-product-insight-model'
import { defaultTreeAdapter as tree, type DefaultTreeAdapterTypes as Html } from 'parse5'

type Preview = NonNullable<ProductMaterialLink['conferencePreview']>
const fields = new Map<string, keyof Preview>([
  ['description', 'description'], ['abstract', 'description'], ['summary', 'description'],
  ['platform', 'platform'], ['platforms', 'platform'], ['topic', 'topic'], ['topics', 'topic'],
  ['category', 'topic'], ['track', 'topic'], ['keywords', 'keywords'], ['tags', 'keywords'],
  ['speaker', 'speaker'], ['speakers', 'speaker'], ['presenter', 'speaker'], ['performer', 'speaker'],
])

/** Read only labelled fields in this anchor or an unambiguous single-link schedule row. */
export function conferencePreview(anchor: Html.Element): Preview | undefined {
  const preview: Preview = {}
  const put = (field: keyof Preview, raw: string) => {
    const value = raw.replace(/\s+/gu, ' ').trim()
    if (!value || value === preview[field]) return
    preview[field] = [preview[field], value].filter(Boolean).join(' | ').slice(0, field === 'description' ? 400 : 100)
  }
  function visit(node: Html.ChildNode): string {
    if (tree.isTextNode(node)) return node.value
    if (!tree.isElementNode(node) || ['script', 'style', 'template', 'noscript'].includes(node.tagName)) return ''
    const text = node.childNodes.map(visit).join(' ')
    for (const { name, value } of node.attrs) {
      if (name.startsWith('data-')) {
        const field = fields.get(name.replace(/^data-(?:filter-)?/u, ''))
        if (field) put(field, value)
      } else if (name === 'itemprop' || name === 'class') {
        for (const token of value.toLowerCase().split(/\s+/u)) {
          const field = fields.get(token.replace(/^(?:talk|session|event)[_-]+/u, ''))
          if (field) put(field, node.attrs.find(a => a.name === 'content')?.value ?? text)
        }
      }
    }
    return text
  }
  function otherLink(node: Html.ChildNode): boolean {
    if (!tree.isElementNode(node) || node === anchor) return false
    return node.tagName === 'a' && node.attrs.some(attr => attr.name === 'href') || node.childNodes.some(otherLink)
  }
  let parent = anchor.parentNode
  for (let depth = 0; depth < 3 && parent && 'tagName' in parent; depth++, parent = parent.parentNode) {
    if (!['li', 'article', 'tr'].includes(parent.tagName)) continue
    if (!otherLink(parent)) {
      visit(parent)
      return Object.keys(preview).length ? preview : undefined
    }
    break
  }
  visit(anchor)
  return Object.keys(preview).length ? preview : undefined
}
