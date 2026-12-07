import { describe, expect, it } from 'vitest'
import type { TopicSourceLink } from '@deepseek-ai/dsh-product-insight-source'
import { parseTopicReviews, reviewTopicBatches, topicReviewRequest, TOPIC_REVIEW_SYSTEM } from '../src/topic-review.ts'

const links: TopicSourceLink[] = [
  { source: 'arxiv', sourceId: 'one', url: 'https://arxiv.org/abs/one', title: 'A paper',
    publishedAt: '2026-09-11T21:03:35Z' },
  { source: 'github', sourceId: 'two', url: 'https://github.com/example/tool', title: 'A repository' },
]

describe('topic metadata review', () => {
  it('uses the approved question and preserves uncertainty without a topic-specific vocabulary', () => {
    expect(JSON.parse(topicReviewRequest('仅限钠离子电池', '电池寿命如何测量？', 'battery aging', links)))
      .toMatchObject({
        scope: '仅限钠离子电池', question: '电池寿命如何测量？', query: 'battery aging',
        candidates: [{ id: 0, publishedAt: '2026-09-11T21:03:35Z' }, { id: 1 }],
      })
    expect(TOPIC_REVIEW_SYSTEM).not.toMatch(/逆向|反编译|固件/u)
    expect(parseTopicReviews('[{"id":0,"judgment":"unrelated","reason":"Different subject"},'
      + '{"id":1,"judgment":"possible","reason":"Needs full text"}]', links))
      .toEqual([{ url: links[0]!.url, judgment: 'unrelated', reason: 'Different subject' },
        { url: links[1]!.url, judgment: 'possible', reason: 'Needs full text' }])
  })

  it('rejects missing and invented candidate decisions', () => {
    expect(() => parseTopicReviews('[{"id":0,"judgment":"direct","reason":"Relevant"}]', links)).toThrow()
    expect(() => parseTopicReviews('[{"id":0,"judgment":"direct","reason":"Relevant"},'
      + '{"id":3,"judgment":"possible","reason":"Maybe"}]', links)).toThrow()
  })

  it('retries failed pairs separately and keeps successful decisions', async () => {
    const candidates = [...links, { ...links[0]!, url: 'https://arxiv.org/abs/three' }]
    const requests: string[][] = []
    const reviewed = await reviewTopicBatches(candidates, async (batch) => {
      requests.push(batch.map(link => link.url))
      if (batch.length === 2 || batch[0]?.url === links[1]?.url) throw new Error('model output incomplete')
      return batch.map(link => ({ url: link.url, judgment: 'direct' as const, reason: 'Same task and output.' }))
    })
    expect(requests.map(batch => batch.length)).toEqual([2, 1, 1, 1])
    expect(reviewed.map(item => item.url)).toEqual([links[0]!.url, candidates[2]!.url])
  })

  it('stops retries when the investigation is cancelled', async () => {
    const controller = new AbortController()
    await expect(reviewTopicBatches(links, async () => {
      controller.abort()
      throw new Error('cancelled')
    }, controller.signal)).rejects.toThrow()
  })
})
