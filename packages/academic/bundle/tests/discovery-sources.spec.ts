import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-academic-source'
import { expect, it, vi } from 'vitest'
import { composeEntries, loadProfile } from '../../../boot/app-boot/src/profile.ts'

it('finds privacy papers through the shipped scholarly sources when one index is unavailable', async () => {
  const home = mkdtempSync(join(tmpdir(), 'academic-paper-sources-'))
  const anchor = fileURLToPath(new URL('../../../../apps/cli/package.json', import.meta.url))
  const ctx = new Context()
  const query = 'differential privacy'
  const officialPage = '/conference/soups2025/presentation/privacy-study'
  const pdf = 'https://www.usenix.org/system/files/soups25-privacy-study.pdf'
  const fetchStub = vi.fn(async (input: URL | string) => {
    const url = new URL(input)
    if (url.hostname === 'api.openalex.org') return new Response(null, { status: 403 })
    if (url.hostname === 'export.arxiv.org') return new Response('<feed><totalResults>0</totalResults></feed>')
    if (url.hostname === 'api.dblp.org' && url.searchParams.get('q') === query) {
      return Response.json({ result: { status: { '@code': '200' }, hits: { '@total': '1', hit: [{ info: {
        key: 'journals/test/privacy', title: 'Privacy in Statistical Databases', authors: { author: { text: 'A. Researcher' } },
        year: '2025', venue: 'Data Science', type: 'Journal Articles', ee: 'https://example.org/privacy.pdf',
      } }] } } })
    }
    if (url.hostname === 'www.usenix.org' && decodeURIComponent(url.pathname) === '/publications/proceedings/' + query) {
      return new Response('<form id="search-form"><input name="keys" value="differential privacy"></form>'
        + '<table class="proceedings"><tr><td>2025</td><td><a href="' + officialPage + '">A User Study of Privacy</a></td></tr></table>')
    }
    if (url.hostname === 'www.usenix.org' && url.pathname === officialPage) {
      return new Response('<meta name="citation_title" content="A User Study of Privacy"><meta name="citation_author" content="B. Researcher">'
        + '<meta name="citation_publication_date" content="2025/08"><meta name="citation_firstpage" content="123">'
        + '<meta name="citation_conference_title" content="SOUPS"><meta name="citation_pdf_url" content="' + pdf + '">')
    }
    throw new Error('Unexpected scholarly fixture URL: ' + url.href)
  })
  try {
    const profile = loadProfile('test', 'web', anchor, home)
    const entries = composeEntries(profile.layers.map(layer => layer.patches))
    ctx.baseUrl = new URL('../package.json', import.meta.url).href
    await ctx.plugin(Loader)
    for (const entry of entries.filter(e => ['academic-source', 'academic-source-openalex', 'academic-source-arxiv',
      'academic-source-dblp', 'academic-source-usenix'].includes(e.id ?? ''))) {
      await ctx.loader.create(entry)
    }
    await ctx.loader.await()
    vi.stubGlobal('fetch', fetchStub)
    const result = await ctx.academicSource.searchAll({ query, maxResults: 12 })
    expect([...result.providers].sort()).toEqual(['arxiv', 'dblp', 'openalex', 'usenix'])
    expect(result.batch.status).toBe('partial_success')
    expect(result.batch.failures.map(failure => failure.provider)).toEqual(['openalex'])
    expect(result.works.map(work => [work.academicWork.title, ctx.academicSource.resolveFullText(work.workVersion)]))
      .toEqual([
        ['Privacy in Statistical Databases', { sourceProvider: 'dblp', urls: ['https://example.org/privacy.pdf'] }],
        ['A User Study of Privacy', { sourceProvider: 'usenix', urls: [pdf] }],
      ])
  } finally {
    vi.unstubAllGlobals()
    await ctx.fiber.dispose()
    rmSync(home, { recursive: true, force: true })
  }
})
