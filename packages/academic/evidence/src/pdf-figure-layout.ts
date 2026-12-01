/** Figure captions and graphic bounds in top-left PDF viewport coordinates. */
export interface PdfBox { x: number; y: number; right: number; bottom: number }
interface Line extends PdfBox { text: string; size: number }
export interface PdfCaption extends Line { number: string }
interface PdfWord { str: string; width: number; height: number; transform: number[] }
interface Viewport { width: number; height: number; convertToViewportPoint(x: number, y: number): number[] }
const captionStart = /^(?:Fig(?:ure)?\.?\s*|图\s*)([a-z]?\d+[a-z]?)(?:\s*[.:：．、]\s*|\s+[—–-]\s*)/iu
const combine = (a: PdfBox, b: PdfBox): PdfBox => ({
  x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
  right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom),
})
const mid = (box: PdfBox) => (box.x + box.right) / 2
const overlap = (a: PdfBox, b: PdfBox) => Math.min(a.right, b.right) - Math.max(a.x, b.x)

/** Read physical text lines without joining the left and right columns.
 * @param items PDF.js text items in drawing order.
 * @param view Unscaled page viewport, including its rotation and origin.
 * @returns Caption lines and surrounding text used to distinguish a plot from an adjacent column.
 */
export function pdfFigureLayout(items: readonly (PdfWord | { type: string })[], view: Viewport) {
  const words: Line[] = []
  for (const item of items) {
    if (!('str' in item) || !item.str.trim()) continue
    const [a, b, , , e, f] = item.transform
    if (a === undefined || b === undefined || e === undefined || f === undefined) continue
    const [x, y] = view.convertToViewportPoint(e, f)
    const magnitude = Math.hypot(a, b) || 1
    const [end, endY] = view.convertToViewportPoint(e + item.width * a / magnitude, f + item.width * b / magnitude)
    if (x === undefined || y === undefined || end === undefined || endY === undefined || Math.abs(endY - y) > item.height * .6) continue
    const size = Math.max(1, item.height)
    words.push({ x: Math.min(x, end), right: Math.max(x, end), y: y - size, bottom: y, size, text: item.str.trim() })
  }
  words.sort((a, b) => a.bottom - b.bottom || a.x - b.x)
  const lines: Line[] = []
  for (let i = 0, first; (first = words[i++]);) {
    const row = [first]
    for (let next; (next = words[i]) && next.bottom - first.bottom <= Math.max(1, first.size * .22); i++) row.push(next)
    row.sort((a, b) => a.x - b.x)
    let line: Line | undefined
    for (const w of row) {
      const gap = line ? w.x - line.right : Infinity
      if (!line || gap > Math.max(7, Math.min(w.size, line.size) * 1.25) || (gap > 2 && captionStart.test(w.text))) {
        line = { ...w }; lines.push(line)
      } else {
        line.text += (gap > .5 || /[\p{L}\d]$/u.test(line.text) && /^[\p{L}\d]/u.test(w.text) ? ' ' : '') + w.text
        Object.assign(line, combine(line, w))
      }
    }
  }
  const captions: PdfCaption[] = []
  for (const l of lines) {
    const match = captionStart.exec(l.text)
    if (!match?.[1]) continue
    const cap = { ...l, number: match[1] }
    let bottom = l.bottom
    for (const next of lines) {
      if (next.bottom <= bottom + 1 || Math.abs(next.x - l.x) > l.size * 1.6) continue
      if (next.bottom - bottom > l.size * 1.65 || Math.abs(next.size - l.size) > l.size * .25 || captionStart.test(next.text)
        || /[.!?。！？]\s*$/u.test(cap.text.slice(match[0].length))) break
      cap.text = cap.text.replace(/(?<=\p{L})-$/u, '') + (cap.text.endsWith('-') ? '' : ' ') + next.text
      cap.right = Math.max(cap.right, next.right)
      cap.bottom = bottom = next.bottom
    }
    captions.push(cap)
  }
  return { lines, captions }
}

/** Associate graphics with the nearest caption in their column. Ambiguous graphics remain page context.
 * @param view Physical page dimensions.
 * @param layout Positioned captions and lines.
 * @param graphics Bounds of raster images, figure forms, or connected vector paths in that viewport.
 * @returns Per-caption crops, keyed by the caption object.
 */
export function locatePdfPlots(view: Viewport, layout: ReturnType<typeof pdfFigureLayout>, graphics: readonly PdfBox[]) {
  const owners = new Map<PdfCaption, PdfBox>()
  for (const box of graphics) {
    const width = box.right - box.x, height = box.bottom - box.y
    if (width < 14 || height < 8 || width * height > view.width * view.height * .82) continue
    const choices = layout.captions.flatMap((c) => {
      const gap = c.y - box.bottom, below = box.y - c.bottom
      if (gap < -3 && below < -3) return []
      const distance = gap >= -3 ? Math.max(0, gap) : Math.max(0, below) + c.size * 1.5
      if (distance > c.size * 5 || overlap(box, c) < Math.min(width, c.right - c.x) * .16) return []
      const from = gap >= -3 ? box.bottom : c.bottom, to = gap >= -3 ? c.y : box.y
      if (layout.lines.some(l => l.y > from + 1 && l.bottom < to - 1 && overlap(box, l) > width * .55 && l.text.length > 42)) return []
      return [{ c, score: distance + Math.abs(mid(c) - mid(box)) * .06 }]
    }).sort((a, b) => a.score - b.score)
    const first = choices[0]
    if (!first || choices[1] && choices[1].score - first.score < 2) continue
    const current = owners.get(first.c)
    owners.set(first.c, current ? combine(current, box) : box)
  }
  for (const [caption, box] of owners) {
    // Short tick labels, panel names and legends may be painted outside a vector path.
    const labels = layout.lines.filter(l => !layout.captions.some(c => l.y >= c.y - 1 && l.bottom <= c.bottom + 1 && overlap(l, c) > 0)
      && l.text.length <= 46 && l.x >= box.x - 16 && l.right <= box.right + 16 && l.y >= box.y - 12 && l.bottom <= box.bottom + 12)
    const area = labels.reduce(combine, box)
    owners.set(caption, {
      x: Math.max(0, area.x - 2), y: Math.max(0, area.y - 2),
      right: Math.min(view.width, area.right + 2), bottom: Math.min(view.height, area.bottom + 2),
    })
  }
  return owners
}

/** Collect touching vector drawing operations when a PDF has no enclosing image/form for a plot. */
export function vectorPlotGroups(paths: readonly PdfBox[]): PdfBox[] {
  const groups: PdfBox[] = []
  for (let box of paths) {
    for (let i = 0; i < groups.length;) {
      const g = groups[i]
      if (!g) break
      if (overlap(g, box) >= -3 && Math.min(g.bottom, box.bottom) - Math.max(g.y, box.y) >= -3) {
        box = combine(g, box); groups.splice(i, 1); i = 0
      } else i++
    }
    groups.push(box)
  }
  return groups
}
