import { afterEach, expect, it, vi } from 'vitest'
import { UsenixProvider } from '../src/provider.ts'

const domain = 'https://www.usenix.org'
const landing = '/conference/usenixsecurity19/presentation/jayaraman'
const pdf = domain + '/system/files/sec19-jayaraman.pdf'
const query = 'differential privacy'
const provider = () => new UsenixProvider({ timeoutMs: 1000, maxResults: 12, detailConcurrency: 2, maxCachedRecords: 20 })
const form = (terms: string) => '<form id="search-form"><input name="keys" value="' + terms + '"></form>'
const row = (path: string) => '<tr><td><a href="/conference/usenixsecurity19">Security</a></td><td><a href="' +
  path + '">Title</a></td><td>Authors</td></tr>'
const index = (paths: string[]) => form(query) + '<table class="proceedings"><tbody>' + paths.map(row).join('') + '</tbody></table>'
const paper = '<main><h1>Evaluating Differentially Private Machine Learning in Practice</h1></main>' +
  '<meta name="citation_title" content="Evaluating Differentially Private Machine Learning in Practice">' +
  '<meta name="citation_author" content="Bargav Jayaraman"><meta name="citation_author" content="David Evans">' +
  '<meta name="citation_publication_date" content="2019"><meta name="citation_conference_title" content="USENIX Security">' +
  '<meta name="citation_firstpage" content="1895"><meta name="citation_pdf_url" content="' + pdf + '">' +
  '<div class="field field-name-field-paper-description"><div class="field-items"><p>Formal privacy guarantees.</p></div></div>'
afterEach(() => vi.unstubAllGlobals())

it('queries the cross-conference terms path, reads actual publication metadata and reuses the official PDF location', async () => {
  const p = provider()
  const fetch = vi.fn((url: URL) => Promise.resolve(new Response(url.pathname.startsWith('/publications/')
    ? index([landing, landing, '/conference/usenixsecurity19/presentation/tutorial']) + '<li class="pager-next"></li>'
    : url.pathname === landing ? paper : '<main><h1>Workshop talk</h1></main>')))
  vi.stubGlobal('fetch', fetch)
  const result = await p.search({ query })
  expect(fetch.mock.calls[0]?.[0].href).toBe(domain + '/publications/proceedings/differential%20privacy')
  expect(result.truncated).toBe(true)
  expect(result.works).toHaveLength(1)
  expect(result.works[0]).toMatchObject({ metadata: { abstract: { value: 'Formal privacy guarantees.' } },
    academicWork: { authors: ['Bargav Jayaraman', 'David Evans'], firstPublicDate: { status: 'unknown' } },
    workVersion: { releaseDate: { value: { iso: '2019' } }, sourceRecords: [{ provider: 'usenix', recordId: domain + landing }] } })
  expect(p.fullTextUrls(domain + landing)).toEqual([pdf])
  expect((await p.search({ query, maxResults: 1 })).works).toHaveLength(1)
  expect(fetch.mock.calls.filter(([url]) => url.pathname === landing)).toHaveLength(1)
})

it('preserves readable siblings when a metadata request fails and distinguishes confirmed empty results from a changed site', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(new Response(index([landing, '/conference/fast24/presentation/missing'])))
    .mockResolvedValueOnce(new Response(paper)).mockResolvedValueOnce(new Response('', { status: 503 }))
    .mockResolvedValueOnce(new Response(form(query) + '<ul><li>Check if your spelling is correct, or try removing filters.</li></ul>'))
    .mockResolvedValueOnce(new Response(form('') + '<table class="proceedings"></table>'))
    .mockResolvedValueOnce(new Response('', { status: 429 }))
  vi.stubGlobal('fetch', fetch)
  const p = provider()
  const partial = await p.search({ query })
  expect(partial.truncated).toBe(true)
  expect(partial.works.map(w => w.academicWork.title)).toEqual(['Evaluating Differentially Private Machine Learning in Practice'])
  expect(await p.search({ query })).toEqual({ works: [], truncated: false })
  await expect(p.search({ query })).rejects.toMatchObject({ code: 'ACADEMIC_SOURCE_PARSE_ERROR' })
  await expect(p.search({ query })).rejects.toMatchObject({ code: 'ACADEMIC_SOURCE_RATE_LIMIT' })
})

it('cancels a pending query without starting another metadata request', async () => {
  const p = provider(), controller = new AbortController()
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
  const result = p.search({ query }, controller.signal)
  controller.abort()
  await expect(result).rejects.toMatchObject({ code: 'ACADEMIC_SOURCE_ABORTED' })
})
