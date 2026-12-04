import { afterEach, describe, expect, it, vi } from 'vitest'
import { DblpProvider } from '../src/provider.ts'

const publication = (info: Record<string, unknown>) => ({ info: {
  key: 'conf/nlp/Example', title: 'Language Learning &amp; Evaluation', authors: { author: { text: 'Ada Example 0001' } },
  year: '2024', venue: ['NLP'], type: 'Conference and Workshop Papers', ...info,
} })
const envelope = (hits: unknown[], total = hits.length) => Response.json({
  result: { status: { '@code': '200' }, hits: { '@total': String(total), ...(hits.length ? { hit: hits } : {}) } },
})
afterEach(() => vi.unstubAllGlobals())

describe('DBLP publication search', () => {
  it('searches outside systems and pairs publisher materials only to the matching work', async () => {
    const provider = new DblpProvider()
    const doi = '10.1000/language'
    const query = 'language representation'
    const mock = vi.fn<typeof fetch>().mockResolvedValueOnce(envelope([
      publication({ doi, ee: ['https://doi.org/' + doi, 'https://arxiv.org/abs/2301.01234'] }),
      publication({ key: 'conf/ml/Volume', type: 'Editorship' }),
      publication({ key: 'conf/ml/Train', title: 'Training models', ee: 'https://proceedings.mlr.press/v200/model23a.html' }),
    ], 20)).mockResolvedValueOnce(Response.json({ message: { items: [
      { DOI: '10.1000/different', abstract: 'Wrong article', link: [{ URL: 'https://other.org/wrong.pdf' }] },
      { DOI: doi.toUpperCase(), abstract: '<jats:p>Evaluates language models.</jats:p>', link: [
        { URL: 'https://journal.example/model.pdf', 'content-type': 'application/pdf', 'content-version': 'vor' },
        { URL: 'https://journal.example/accepted.pdf', 'content-version': 'am' },
        { URL: 'file:///tmp/invalid.pdf' },
      ] },
    ] } }))
    vi.stubGlobal('fetch', mock)
    const result = await provider.search({ query, maxResults: 3 })
    const request = mock.mock.calls[0]?.[0]
    if (!(request instanceof URL)) throw new Error('Expected a DBLP API URL')
    expect(request.origin + request.pathname).toBe('https://api.dblp.org/v1/search/publ/api')
    expect(request.searchParams.get('q')).toBe(query)
    expect(request.searchParams.get('h')).toBe('3')
    expect(result.truncated).toBe(true)
    expect(result.works).toHaveLength(2)
    const first = result.works[0]!
    expect(first.academicWork).toMatchObject({ title: 'Language Learning & Evaluation', authors: ['Ada Example'],
      firstPublicDate: { status: 'unknown' }, venue: { value: 'NLP' } })
    expect(first.workVersion.releaseDate).toEqual({ status: 'available', value: { iso: '2024', precision: 'year' } })
    expect(first.metadata?.abstract).toEqual({ status: 'available', value: 'Evaluates language models.' })
    expect(first.academicWork.externalIdentifiers).toContainEqual(expect.objectContaining({ kind: 'arxiv', normalizedValue: '2301.01234' }))
    expect(first.workVersion.externalIdentifiers.some(id => id.kind === 'arxiv')).toBe(false)
    expect(provider.fullTextUrls('conf/nlp/Example')).toEqual(['https://journal.example/model.pdf'])
    expect(provider.fullTextUrls('conf/ml/Train')).toEqual(['https://proceedings.mlr.press/v200/model23a/model23a.pdf'])
  })

  it('keeps bibliography on optional metadata failure and exposes only known publication routes', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValueOnce(envelope([
      publication({ doi: '10.1145/example', ee: 'https://doi.org/10.1145/example' }),
      publication({ key: 'journals/corr/abs-2201-12345', type: 'Informal and Other Publications',
        ee: ['https://arxiv.org/abs/2201.12345v2', 'https://publisher.example/formal-edition.pdf'] }),
      publication({ key: 'conf/ml/Missing', ee: ['https://journal.example/abstract', 'javascript:alert(1)'] }),
    ])).mockRejectedValueOnce(new Error('publisher offline')))
    const provider = new DblpProvider()
    const result = await provider.search({ query: 'neural networks' })
    expect(result.works).toHaveLength(3)
    expect(result.works[0]?.metadata?.abstract.status).toBe('unknown')
    expect(provider.fullTextUrls('conf/nlp/Example')).toEqual(['https://dl.acm.org/doi/pdf/10.1145/example'])
    expect(result.works[1]?.workVersion.versionType).toBe('preprint')
    expect(provider.fullTextUrls('journals/corr/abs-2201-12345')).toEqual([
      'https://arxiv.org/pdf/2201.12345v2', 'https://arxiv.org/html/2201.12345v2',
    ])
    expect(provider.fullTextUrls('conf/ml/Missing')).toEqual([])
  })

  it('distinguishes a successful empty search, bad responses, throttling, and cancellation', async () => {
    const mock = vi.fn<typeof fetch>().mockResolvedValueOnce(envelope([])).mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
    vi.stubGlobal('fetch', mock)
    const provider = new DblpProvider(), request = { query: 'astronomy' }
    await expect(provider.search(request)).resolves.toEqual({ works: [], truncated: false })
    await expect(provider.search(request)).rejects.toMatchObject({ code: 'ACADEMIC_SOURCE_PARSE_ERROR' })
    await expect(provider.search(request)).rejects.toMatchObject({ code: 'ACADEMIC_SOURCE_RATE_LIMIT' })
    await expect(provider.search(request, AbortSignal.abort())).rejects.toMatchObject({ code: 'ACADEMIC_SOURCE_ABORTED' })
    await expect(provider.search({ query: ' ' })).rejects.toMatchObject({ code: 'ACADEMIC_SOURCE_INVALID_REQUEST' })
    expect(mock).toHaveBeenCalledTimes(3)
  })

  it('recovers abstracts only for exact DBLP DOI or arXiv identifiers without introducing new papers', async () => {
    const mock = vi.fn<typeof fetch>().mockResolvedValueOnce(envelope([
      publication({ doi: '10.18653/V1/N19-1423', ee: 'https://doi.org/10.18653/v1/n19-1423' }),
      publication({ key: 'journals/corr/abs-1810-04805', type: 'Informal and Other Publications', ee: 'https://arxiv.org/abs/1810.04805' }),
    ])).mockResolvedValueOnce(Response.json({ message: { items: [] } })).mockResolvedValueOnce(Response.json([
      { externalIds: { DOI: '10.1000/wrong' }, abstract: 'A different study' },
      { externalIds: { DOI: '10.18653/v1/N19-1423', ArXiv: '1810.04805' }, abstract: 'BERT abstract' },
    ]))
    vi.stubGlobal('fetch', mock)
    const provider = new DblpProvider()
    const result = await provider.search({ query: 'BERT language understanding' })
    expect(result.works.map(p => p.metadata?.abstract)).toEqual(Array.from({ length: 2 }, () => ({ status: 'available', value: 'BERT abstract' })))
    expect(mock.mock.calls[2]?.[1]?.body).toBe(JSON.stringify({ ids: ['DOI:10.18653/v1/n19-1423', 'ARXIV:1810.04805'] }))
    expect(provider.fullTextUrls('conf/nlp/Example')).toEqual(['https://aclanthology.org/N19-1423.pdf'])
  })
})
