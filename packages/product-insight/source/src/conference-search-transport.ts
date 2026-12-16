/** A conference-only retry for Bing's observed mainland-China search redirect. */
import { WebError, type WebFetchResult } from '@deepseek-ai/dsh-web'

export async function fetchConferenceSearchPage(url: string,
  fetchPage: (url: string, signal?: AbortSignal) => Promise<WebFetchResult>,
  signal?: AbortSignal): Promise<WebFetchResult> {
  try { return await fetchPage(url, signal) } catch (error) {
    const requested = new URL(url)
    if (!(error instanceof WebError) || error.code !== 'WEB_REDIRECT_BLOCKED'
      || requested.hostname !== 'www.bing.com'
      || !/cross-origin redirect to https:\/\/cn\.bing\.com(?:\/|\b)/iu.test(error.message)) throw error
    const regional = new URL(url)
    regional.hostname = 'cn.bing.com'
    return fetchPage(regional.href, signal)
  }
}
