/** Run-owned recovery for anonymous technical-page GET requests. */
import { setTimeout as delay } from 'node:timers/promises'
import { MaterialWorkQueue } from '@deepseek-ai/dsh-llm'
import { WebError, type WebFetchResult } from '@deepseek-ai/dsh-web'

/** Deployment-owned bounds for one technical investigation's page acquisitions. */
export interface TechnicalPageReadPolicy {
  readonly retries: number
  readonly retryDelayMs: number
  readonly perHostConcurrency: number
}

/** Resolve deployment defaults once at the investigation entry.
 * @param config Validated workflow deployment settings.
 * @returns Complete acquisition policy for a run-owned reader.
 */
export function technicalPageReadPolicy(config: {
  technicalPageRetries?: number
  technicalPageRetryDelayMs?: number
  technicalPageHostConcurrency?: number
}): TechnicalPageReadPolicy {
  return { retries: config.technicalPageRetries ?? 2, retryDelayMs: config.technicalPageRetryDelayMs ?? 500,
    perHostConcurrency: config.technicalPageHostConcurrency ?? 2 }
}

const transientCodes = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN',
  'ENETUNREACH', 'EHOSTUNREACH', 'EPIPE', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET'])
const transientStatuses = new Set([408, 429, 500, 502, 503, 504])

interface PageReadObservation {
  url: string
  attempt: number
  status?: number
  finalUrl?: string
  codes?: readonly string[]
  retrying: boolean
}

function errorCodes(error: unknown): string[] {
  const codes: string[] = []
  const seen = new Set<unknown>()
  const pending = [error]
  while (pending.length && seen.size < 16) {
    const value = pending.pop()
    if (!(value instanceof Error) || seen.has(value)) continue
    seen.add(value)
    if ('code' in value && typeof value.code === 'string') codes.push(value.code)
    if (value.cause) pending.push(value.cause)
    if (value instanceof AggregateError) {
      const nested: readonly unknown[] = value.errors
      pending.push(...nested)
    }
  }
  return [...new Set(codes)]
}

function retryable(error: unknown): boolean {
  const codes = errorCodes(error)
  if (codes.some(code => ['EACCES', 'EPERM', 'ENOTFOUND', 'CERT_HAS_EXPIRED',
    'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'].includes(code))) return false
  return codes.some(code => transientCodes.has(code) || code === 'WEB_FETCH_TIMEOUT')
    || error instanceof WebError && error.code === 'WEB_PROVIDER_ERROR'
      && error.cause instanceof TypeError
}

/**
 * Limit same-host acquisitions and retry transient transport/status failures with bounded backoff.
 * The investigation owns the queues and cancellation. Parsing and storage are never repeated here.
 * @param fetch Page GET through the existing guarded Web provider.
 * @param policy Resolved retry and host concurrency limits.
 * @param signal Investigation lifetime, including cancellation of queued reads and backoff.
 * @param observe Default-enabled diagnostic sink; no response text or credentials are emitted.
 * @returns Page reader retaining final HTTP failures and throwing terminal transport errors with causes.
 */
export function createTechnicalPageReader(
  fetch: (request: { readonly url: string }, signal?: AbortSignal) => Promise<WebFetchResult>,
  policy: TechnicalPageReadPolicy, signal: AbortSignal,
  observe: (value: PageReadObservation) => void,
): (request: { readonly url: string }, signal?: AbortSignal) => Promise<WebFetchResult> {
  const hosts = new Map<string, MaterialWorkQueue>()
  return async (request, callerSignal) => {
    const active = callerSignal ? AbortSignal.any([signal, callerSignal]) : signal
    active.throwIfAborted()
    const host = new URL(request.url).hostname
    let queue = hosts.get(host)
    if (!queue) { queue = new MaterialWorkQueue(policy.perHostConcurrency, signal); hosts.set(host, queue) }
    const release = await queue.reserve('text', active)
    try {
      for (let attempt = 1; ; attempt++) {
        active.throwIfAborted()
        let page: WebFetchResult
        try { page = await fetch(request, active) } catch (error) {
          active.throwIfAborted()
          const retrying = attempt <= policy.retries && retryable(error)
          const codes = errorCodes(error)
          observe({ url: request.url, attempt, codes, retrying })
          if (!retrying) {
            if (error instanceof WebError) throw new WebError(
              `${error.message} (attempts: ${attempt}; codes: ${codes.join(', ') || 'unavailable'})`, error.code, { cause: error })
            throw error
          }
          await delay(policy.retryDelayMs * 2 ** (attempt - 1), undefined, { signal: active })
          continue
        }
        const retrying = attempt <= policy.retries && transientStatuses.has(page.statusCode)
        observe({ url: request.url, attempt, status: page.statusCode, finalUrl: page.url, retrying })
        if (!retrying) return page
        await delay(policy.retryDelayMs * 2 ** (attempt - 1), undefined, { signal: active })
      }
    } finally { release() }
  }
}
