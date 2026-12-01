import { expect, it } from 'vitest'
import { RollingPapers } from '../src/rolling-papers.ts'
import { MaterialWorkQueue } from '@deepseek-ai/dsh-llm'

it('starts more text when a paper is waiting on images and publishes results in selection order', async () => {
  const pending = new RollingPapers<number, boolean>(included => included)
  const first = Promise.withResolvers<boolean>(), image = Promise.withResolvers<boolean>()
  const order: number[] = []
  const collect = (paper: number) => { order.push(paper) }
  pending.start(1, () => first.promise)
  pending.start(2, async (release) => { release(); return image.promise })
  await pending.advance(collect)
  expect(pending.active).toBe(1)
  expect(pending.reserved).toBe(2)
  pending.start(3, async () => false)
  await pending.advance(collect)
  expect(pending.reserved).toBe(2)
  expect(order).toEqual([])
  image.resolve(true)
  await pending.advance(collect)
  first.resolve(true)
  while (pending.size) await pending.advance(collect)
  expect(order).toEqual([1, 2, 3])
})

it('cancels a queued model request without consuming the next slot', async () => {
  const queue = new MaterialWorkQueue(1, new AbortController().signal)
  const held = await queue.reserve('text'), paper = new AbortController()
  const waiting = queue.reserve('image', paper.signal)
  paper.abort()
  await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
  held()
  const next = await queue.reserve('text')
  next()
})

it.each(['text', 'image'] as const)('lends five slots to %s when only one request remains on the other branch', async (branch) => {
  const other = branch === 'text' ? 'image' : 'text'
  const queue = new MaterialWorkQueue(6, new AbortController().signal)
  const a = await Promise.all(Array.from({ length: 3 }, () => queue.reserve(branch)))
  const b = await Promise.all(Array.from({ length: 3 }, () => queue.reserve(other)))
  let admitted = 0
  const waiting = Array.from({ length: 3 }, () => queue.reserve(branch).then((release) => { admitted++; return release }))
  b[0]!(); b[1]!()
  const extra = await Promise.all(waiting.slice(0, 2))
  expect(admitted).toBe(2)
  const renew = queue.reserve(other)
  a[0]!()
  const releaseOther = await renew
  expect(admitted).toBe(2)
  releaseOther()
  const last = await waiting[2]!
  expect(admitted).toBe(3)
  for (const release of [a[1]!, a[2]!, b[2]!, ...extra, last]) release()
})
