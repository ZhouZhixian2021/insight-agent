import { expect, it } from 'vitest'
import { readProductBrowserPage } from '../src/browser-reader.ts'
import { WebError, type WebFetchResult } from '@deepseek-ai/dsh-web'

// Opt-in local browser verification: every page request is a fixed response, without external network or model calls.
it.skipIf(!process.env.PRODUCT_BROWSER_TEST)('reads JavaScript-rendered evidence and settles cancellation', async () => {
  const url = 'https://example.com/product'
  const initial: WebFetchResult = { url, statusCode: 200, truncated: false,
    body: { kind: 'html', content: '<html><body><main id="content"></main><script src="/product.js"></script></body></html>' } }
  const options = { channel: process.platform === 'win32' ? 'msedge' : 'chrome', timeoutMs: 10000,
    maximumCharacters: 10000, maximumRequests: 10, minimumTextCharacters: 20 }
  const rendered = await readProductBrowserPage(url, initial, async resource => ({ url: resource,
    statusCode: 200, truncated: false, body: { kind: 'text', content: 'document.getElementById("content").textContent = "Example version 2 supports offline export."' } }), options)
  expect(rendered.body.kind === 'html' && rendered.body.content).toContain('<main id="content">Example version 2 supports offline export.</main>')
  const controller = new AbortController()
  const pending = readProductBrowserPage(url, initial, async (resource) => {
    controller.abort(new Error('cancelled by user'))
    return { ...initial, url: resource }
  }, options, controller.signal)
  await expect(pending).rejects.toThrow()
}, 30000)

it.skipIf(!process.env.PRODUCT_BROWSER_TEST)('waits past navigation and tolerates only auxiliary conference errors', async () => {
  const url = 'https://example.com/event'
  const read = (html: string, conferenceMaterial = true) => readProductBrowserPage(url, {
    url, statusCode: 200, truncated: false, body: { kind: 'html', content: html },
  }, async () => { throw new WebError('missing MIME', 'WEB_UNSUPPORTED_CONTENT_TYPE') }, {
    conferenceMaterial, channel: process.platform === 'win32' ? 'msedge' : 'chrome', timeoutMs: 5000,
    maximumCharacters: 20000, maximumRequests: 10, minimumTextCharacters: 100,
  })
  const navigation = '<nav>' + 'menu '.repeat(100) + '</nav>'
  const article = '<main><h1>Forum</h1><p>' + 'Detailed findings. '.repeat(15) + '</p></main>'
  const missing = '<script>fetch("/aux").catch(() => {})</script>'
  const delayed = navigation + missing + '<script>setTimeout(() => document.body.insertAdjacentHTML("beforeend", '
    + JSON.stringify(article) + '), 500)</script>'
  const result = await read(delayed)
  expect(result.body.kind === 'html' && result.body.content).toContain(article + '</body>')
  await expect(read(article + '<script src="/app.js"></script>')).rejects.toThrow('missing MIME')
  await expect(read(article + '<link rel="stylesheet" href="/styles.css">', false)).rejects.toThrow('missing MIME')
  await expect(read('<p>Security verification in progress</p>' + article)).rejects.toMatchObject({ code: 'WEB_PROVIDER_CHALLENGE' })
  await expect(read(navigation + '<main><h1>Loading</h1></main>')).rejects.toMatchObject({ code: 'CONFERENCE_BODY_TIMEOUT' })
}, 60000)
