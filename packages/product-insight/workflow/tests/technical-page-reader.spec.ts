import { describe, expect, it, vi } from 'vitest'
import { WebError, type WebFetchResult } from '@deepseek-ai/dsh-web'
import { createTechnicalPageReader, technicalPageReadPolicy } from '../src/technical-page-reader.ts'

const url = 'https://github.com/team/project'
const page = (statusCode = 200): WebFetchResult => ({ url, statusCode, truncated: false,
  body: { kind: 'html', content: '<article>Original source material</article>' } })
const policy = { retries: 2, retryDelayMs: 1, perHostConcurrency: 2 }
const networkFailure = () => new WebError('web fetch failed', 'WEB_PROVIDER_ERROR', {
  cause: new TypeError('fetch failed', { cause: Object.assign(new Error('connection reset'), { code: 'ECONNRESET' }) }),
})

describe('technical page acquisition', () => {
  it('retains the original result after a transient connection failure and a service failure', async () => {
    const fetch = vi.fn().mockRejectedValueOnce(networkFailure()).mockResolvedValueOnce(page(503)).mockResolvedValue(page())
    const observations: object[] = []
    const read = createTechnicalPageReader(fetch, policy, new AbortController().signal, value => observations.push(value))
    expect(await read({ url })).toEqual(page())
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(observations).toMatchSnapshot()
  })

  it('bounds recovery and preserves the final cause codes', async () => {
    const fetch = vi.fn().mockRejectedValue(networkFailure())
    const read = createTechnicalPageReader(fetch, policy, new AbortController().signal, () => {})
    await expect(read({ url })).rejects.toThrow('ECONNRESET')
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('does not retry access denials, challenges, parsing defects or HTTP 403/404', async () => {
    for (const error of [new WebError('challenge', 'WEB_PROVIDER_CHALLENGE'), new RangeError('invalid page'),
      new WebError('denied', 'WEB_PROVIDER_ERROR', { cause: new TypeError('fetch failed', {
        cause: Object.assign(new Error('denied'), { code: 'EACCES' }),
      }) })]) {
      const fetch = vi.fn().mockRejectedValue(error)
      const read = createTechnicalPageReader(fetch, policy, new AbortController().signal, () => {})
      await expect(read({ url })).rejects.toThrow()
      expect(fetch).toHaveBeenCalledTimes(1)
    }
    for (const status of [403, 404]) {
      const fetch = vi.fn().mockResolvedValue(page(status))
      expect((await createTechnicalPageReader(fetch, policy, new AbortController().signal, () => {})({ url })).statusCode).toBe(status)
      expect(fetch).toHaveBeenCalledTimes(1)
    }
  })

  it('cancels backoff without issuing another request', async () => {
    const controller = new AbortController()
    const fetch = vi.fn().mockRejectedValue(networkFailure())
    const read = createTechnicalPageReader(fetch, { ...policy, retryDelayMs: 1000 }, controller.signal,
      () => { controller.abort() })
    await expect(read({ url })).rejects.toThrow()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('honors disabled retries and retains a persistent rate-limit status', async () => {
    const fetch = vi.fn().mockResolvedValue(page(429))
    const read = createTechnicalPageReader(fetch, { ...policy, retries: 0 }, new AbortController().signal, () => {})
    expect((await read({ url })).statusCode).toBe(429)
    expect(fetch).toHaveBeenCalledTimes(1)
    fetch.mockClear()
    expect((await createTechnicalPageReader(fetch, policy, new AbortController().signal, () => {})({ url })).statusCode).toBe(429)
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('removes a cancelled waiting page without taking a host slot', async () => {
    let release!: () => void
    const fetch = vi.fn(async () => { await new Promise<void>((resolve) => { release = resolve }); return page() })
    const read = createTechnicalPageReader(fetch, { ...policy, perHostConcurrency: 1 }, new AbortController().signal, () => {})
    const first = read({ url })
    await vi.waitFor(() => { expect(fetch).toHaveBeenCalledTimes(1) })
    const controller = new AbortController()
    const second = read({ url }, controller.signal)
    const rejected = expect(second).rejects.toThrow()
    controller.abort()
    await rejected
    release()
    await first
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('limits one host while allowing another host to start', async () => {
    const releases: (() => void)[] = []
    const starts: string[] = []
    const fetch = vi.fn(async (request: { url: string }) => {
      starts.push(request.url)
      await new Promise<void>(resolve => releases.push(resolve))
      return page()
    })
    const read = createTechnicalPageReader(fetch, policy, new AbortController().signal, () => {})
    const pending = [read({ url: `${url}/1` }), read({ url: `${url}/2` }), read({ url: `${url}/3` }),
      read({ url: 'https://arxiv.org/pdf/example' })]
    await vi.waitFor(() => { expect(starts).toHaveLength(3) })
    expect(starts).not.toContain(`${url}/3`)
    releases.shift()?.()
    await vi.waitFor(() => { expect(starts).toHaveLength(4) })
    releases.forEach((release) => { release() })
    await Promise.all(pending)
    expect(technicalPageReadPolicy({})).toEqual({ retries: 2, retryDelayMs: 500, perHostConcurrency: 2 })
  })
})
