/** Named subjects in the approved question. Search queries can suggest sources, not add obligations. */
export function conferenceTopics(question: string): string[] {
  const topics = new Map<string, string>()
  const add = (parts: string[]) => {
    const names = parts.filter(name => name.length >= 2 && !/^(?:and|or|vs|new|video|sessions?|会议|视频|本届|往届|延续|扩展|转向|更新|变化)$/iu.test(name))
    if (names.length >= 2) for (const name of names) topics.set(name.toLowerCase(), name)
  }
  const text = question.normalize('NFKC')
  for (const list of text.matchAll(/[a-z][a-z0-9+#.-]*(?:\s*(?:[、,/](?:\s+and\b)?|和|与|及|\band\b)\s*[a-z][a-z0-9+#.-]*)+/giu)) {
    add(list[0].split(/\s*(?:[、,/](?:\s+and\b)?|和|与|及|\band\b)\s*/iu).map(s => s.replace(/\.$/u, '')))
  }
  // Only split Chinese noun lists at explicit boundaries, never an entire prose sentence.
  for (const clause of text.replace(/\([^()]*\)/gu, '').split(/[，,。？?：:；;]/u)) {
    if (!clause.includes('、')) continue
    const [list = ''] = clause.replace(/^(?:请)?(?:比较|对比|分析|关注|覆盖|包括|针对|围绕|梳理|介绍)/u, '')
      .split(/(?:各自|分别|各有|有哪些|方面|的|等方向|等领域)/u)
    const parts = list.split(/[、和与及]/u)
    if (parts.every(s => /^[\p{Script=Han}]{2,10}$/u.test(s))) add(parts)
  }
  return [...topics.values()]
}

export function mentionsTopic(title: string, topic: string): boolean {
  const text = title.normalize('NFKC').toLowerCase()
  const name = topic.toLowerCase()
  if (/^\p{Script=Han}/u.test(name)) return text.includes(name)
  const escaped = name.replace(/[.*+?^$()|[\]{}\\]/gu, '\\$&')
  return new RegExp('(?<![a-z0-9])' + escaped + '(?![a-z0-9])', 'u').test(text)
}
