/** Per-page diagnostics for conference material requests. Never log request URLs or raw causes. */
import { setTimeout as delay } from 'node:timers/promises'
import type { WebFetchResult } from '@deepseek-ai/dsh-web'

const transient = new Set(['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'EAI_AGAIN', 'WEB_FETCH_TIMEOUT',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'])

function classify(error: unknown) {
  const codes: string[] = []
  let current = error
  for (let depth = 0; depth < 8 && current && typeof current === 'object'; depth++) {
    if (current instanceof Error && current.name === 'AbortError') codes.push('ABORT_ERR')
    if ('code' in current && typeof current.code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/u.test(current.code)) {
      codes.push(current.code)
    }
    current = 'cause' in current ? current.cause : undefined
  }
  const retryable = codes.some(code => transient.has(code))
    && codes.every(code => code === 'WEB_PROVIDER_ERROR' || transient.has(code))
  return { retryable, code: codes.join('>') || 'UNKNOWN' }
}

/** One extra request at most across the normal and full-text transports for this page. */
export class ConferenceFetch {
  private attempts = 0
  languageAttempts = 0
  originalUrl?: string
  transcriptUrl?: string
  private retry?: { phase: 'request' | 'full-text'; code: string; responseStatus?: number }
  status?: number
  phase: 'request' | 'full-text' | 'prepare' | 'save' = 'request'

  snapshot() {
    return { attempts: this.attempts + this.languageAttempts, ...(this.retry && { retry: { ...this.retry } }),
      ...(this.languageAttempts && { languageAttempts: this.languageAttempts, originalUrl: this.originalUrl,
        ...(this.transcriptUrl && { transcriptUrl: this.transcriptUrl }) }) }
  }

  async read(fetch: () => Promise<WebFetchResult>, signal?: AbortSignal,
    observe?: (detail: string) => void): Promise<WebFetchResult> {
    this.attempts++
    try {
      return await fetch()
    } catch (error) {
      const { retryable, code } = classify(error)
      if (this.retry || signal?.aborted || !retryable) throw error
      if (this.phase !== 'request' && this.phase !== 'full-text') throw error
      this.retry = { phase: this.phase, code }
      observe?.('retry=' + this.phase + ':' + code)
      await delay(300, undefined, { signal })
      signal?.throwIfAborted()
      this.attempts++
      const response = await fetch()
      this.retry.responseStatus = response.statusCode
      observe?.('retry_response=' + response.statusCode)
      return response
    }
  }

  describe(error: unknown) {
    const { code, retryable } = classify(error)
    const transport = this.phase === 'request' || this.phase === 'full-text'
    const status = !transport && this.status !== undefined ? ' http=' + this.status : ''
    const detail = 'phase=' + this.phase + ' code=' + code + status
      + (this.retry ? ' retry=' + this.retry.phase + ':' + this.retry.code : '')
    return { detail, retryable: transport && retryable }
  }
}
