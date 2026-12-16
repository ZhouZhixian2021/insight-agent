/** Readiness checks for browser-rendered conference material only. */
import { setTimeout as delay } from 'node:timers/promises'
import type { Page } from 'playwright-core'
import { WebError } from '@deepseek-ai/dsh-web'

/** Navigation, scripts, request limits and access policy errors remain fatal. */
export function conferenceResourceMayFail(kind: string, error: unknown): boolean {
  return ['fetch', 'xhr', 'stylesheet'].includes(kind) && error instanceof WebError
    && ['WEB_UNSUPPORTED_CONTENT_TYPE', 'WEB_PROVIDER_ERROR', 'WEB_FETCH_TIMEOUT'].includes(error.code)
}

export function conferenceChallenge(url: string, text: string): boolean {
  return /\/(?:verify-human|captcha)(?:\/|$)/iu.test(new URL(url).pathname)
    || /verification failed.{0,40}unable to verify|security verification in progress|verify you are human|checking your browser|请完成验证/iu
      .test(text)
}

/** Return whether the visible article is strong enough to tolerate a missing auxiliary resource. */
export async function waitForConferenceBody(page: Page, minimum: number, timeoutMs: number, signal: AbortSignal) {
  const deadline = Date.now() + timeoutMs
  let previous = '', since = 0
  do {
    signal.throwIfAborted()
    const sample = await page.evaluate(() => {
      const body = document.body
      const excluded = 'nav,footer,aside,[role="navigation"],[aria-hidden="true"]'
      const root = [...document.querySelectorAll<HTMLElement>('main, [role="main"], article')]
        .find(node => !node.closest(excluded) && node.getClientRects().length)
      const region = root ?? body
      const selector = 'p,pre,blockquote,li,td,dd,figcaption'
      const blocks = [...region.querySelectorAll<HTMLElement>(selector)]
        .filter(node => !node.closest(excluded)
          && !node.querySelector(selector) && node.getClientRects().length)
      const prose = blocks.map(node => node.innerText.trim()).filter(Boolean).join('\n')
      const text = root ? root.innerText.trim() : prose
      const heading = [...region.querySelectorAll<HTMLElement>('h1,h2,[role="heading"]')]
        .some(node => !node.closest(excluded) && node.getClientRects().length && node.innerText.trim())
      const busy = !!region.querySelector('[aria-busy="true"]') || region.matches('[aria-busy="true"]')
      const plainRegion = !!root && !root.querySelector(excluded) && !blocks.length
      return { intro: body.innerText.slice(0, 700), text, prose: prose.length, heading: !!root && heading, busy, plainRegion }
    })
    if (conferenceChallenge(page.url(), sample.intro)) {
      throw new WebError('会议材料页面要求人工验证。', 'WEB_PROVIDER_CHALLENGE')
    }
    const ready = !sample.busy && sample.text.length >= minimum && (sample.prose >= minimum || sample.plainRegion)
    if (!ready || sample.text !== previous) {
      previous = ready ? sample.text : ''
      since = Date.now()
    } else if (Date.now() - since >= 1000) {
      return sample.heading && sample.prose >= minimum
    }
    await delay(250, undefined, { signal })
  } while (Date.now() < deadline)
  throw new WebError('会议材料主体未在规定时间内稳定显示。', 'CONFERENCE_BODY_TIMEOUT')
}
