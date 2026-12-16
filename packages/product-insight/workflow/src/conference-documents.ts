/** Only explicit needs in approved questions can trigger a supporting document read. */
const families = [
  { need: /迁移|移植|\bmigrat(?:e|ion|ing)\b/iu,
    document: /迁移指南|移植指南|\b(?:migration|porting|upgrade)\s+(?:guide|manual|documentation)\b/iu },
  { need: /兼容|最低系统|废弃|弃用|行为变更|发布说明|\b(?:compatibility|deprecations?|release notes|breaking changes)\b/iu,
    document: /兼容性?(?:指南|矩阵|说明)|版本说明|发布说明|弃用清单|\b(?:compatibility (?:guide|matrix)|release notes|breaking changes|deprecations?)\b/iu },
  { need: /接口文档|开发文档|API\s*(?:参考|文档)|\bAPI\s+(?:reference|documentation)\b/iu,
    document: /接口文档|开发文档|API\s*(?:参考|文档)|\bAPI\s+(?:reference|documentation)\b/iu },
]

export function documentNeeds(text: string) {
  const normalized = text.normalize('NFKC')
  return families.flatMap(({ need, document }) => {
    const name = normalized.match(need)?.[0]
    return name ? [{ name, document }] : []
  })
}

/** A linked publisher may differ from the event host. Require a named reference in reviewed speech. */
export function referencedDocument(label: string, raw: string, original: string) {
  if (!URL.canParse(raw)) return false
  const url = new URL(raw)
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.pathname === '/'
    || url.search || url.hash || /\.(?:ics|zip|mp4|mp3|jpg|png|exe|dmg)$/iu.test(url.pathname)) return false
  const normalize = (s: string) => s.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase()
  const title = normalize(label)
  return !!title && normalize(original).includes(title)
}
