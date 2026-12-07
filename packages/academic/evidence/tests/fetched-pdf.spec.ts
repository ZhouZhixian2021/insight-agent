import { createHash } from 'node:crypto'

import { describe, expect, it, vi } from 'vitest'

import { createAcademicWorkId, createWorkVersionId } from '@deepseek-ai/dsh-academic-model'

import {
  fetchAcademicFullText,
  openPaperFigurePdf,
  prepareFetchedAcademicPdf,
  type FetchedAcademicFullTextInput,
  type AcademicFullTextObservation,
} from '../src/index.ts'

const base: Omit<FetchedAcademicFullTextInput, 'fetched'> = {
  academicWorkId: createAcademicWorkId(),
  workVersionId: createWorkVersionId(),
  sourceProvider: 'arxiv',
  retrievedAt: '2026-09-14T00:00:00Z',
  extractionMethod: { method: 'pdfjs', methodVersion: '6.3.289' },
}

function onePagePdf(text: string, plotCommands = ''): Uint8Array {
  const escaped = text.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)')
  const stream = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET\n${plotCommands}`
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ]
  let body = '%PDF-1.4\n'
  const offsets = objects.map((object) => {
    const offset = Buffer.byteLength(body, 'latin1')
    body += object
    return offset
  })
  const xref = Buffer.byteLength(body, 'latin1')
  body += `xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n `).join('\n')}\n`
  body += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new Uint8Array(Buffer.from(body, 'latin1'))
}

function fetched(content: Uint8Array): FetchedAcademicFullTextInput['fetched'] {
  return { url: 'https://arxiv.org/pdf/2406.12345v1', statusCode: 200, body: { kind: 'pdf', content }, truncated: false }
}

describe('academic PDF full text', () => {
  it('extracts page-located text and falls back from unavailable arXiv HTML to PDF', async () => {
    const pdf = onePagePdf('Methods and results from the arXiv PDF.')
    const direct = await prepareFetchedAcademicPdf({ ...base, fetched: fetched(pdf) })
    expect(direct.contentHash).toBe(`sha256:${createHash('sha256').update(pdf).digest('hex')}`)
    expect(direct.segments).toEqual([{
      text: 'Methods and results from the arXiv PDF.',
      locator: { kind: 'page_section', sectionTitle: 'PDF page 1', pdfPage: 1 },
    }])

    const fetcher = vi.fn(async (url: string) => url.includes('/html/')
      ? { url, statusCode: 404, body: { kind: 'html' as const, content: 'not found' }, truncated: false }
      : fetched(pdf))
    const result = await fetchAcademicFullText({
      ...base,
      urls: ['https://arxiv.org/html/2406.12345v1', 'https://arxiv.org/pdf/2406.12345v1'],
    }, fetcher)
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      'https://arxiv.org/html/2406.12345v1',
      'https://arxiv.org/pdf/2406.12345v1',
    ])
    expect(result.segments).toEqual(direct.segments)
    expect(result.contentHash).toBe(direct.contentHash)
  })

  it.each([false, true])('skips a references-only PDF and tries the next mirror (cached: %s)', async (cached) => {
    const urls = ['https://example.test/refs.pdf', 'https://example.test/full.pdf']
    const pages = new Map([
      [urls[0]!, onePagePdf('References [1] A cited paper.')],
      [urls[1]!, onePagePdf('We evaluated the proposed method.')],
    ])
    const fetcher = async (url: string) => ({ ...fetched(pages.get(url)!), url })
    const cache = cached ? new Map(await Promise.all(urls.map(async url =>
      [url, await prepareFetchedAcademicPdf({ ...base, fetched: await fetcher(url) })] as const))) : undefined
    const prepare = cache === undefined ? undefined : async (input: FetchedAcademicFullTextInput) => cache.get(input.fetched.url)!
    const events: AcademicFullTextObservation[] = []
    const result = await fetchAcademicFullText({ ...base, urls }, fetcher, undefined, event => events.push(event), prepare)
    expect(result.sourceUrl).toBe(urls[1])
    expect(events.filter(event => event.phase === 'settled')).toMatchObject([
      { candidateIndex: 1, settlement: 'failed', category: 'fulltext_unavailable' },
      { candidateIndex: 2, settlement: 'success', bodyKind: 'pdf' },
    ])
    await expect(fetchAcademicFullText({ ...base, urls: [urls[0]!] }, fetcher, undefined, undefined, prepare))
      .rejects.toThrow(expect.objectContaining({ code: 'EVIDENCE_FULLTEXT_UNCONFIRMED' }))
  })

  it('renders actual pixels for a captioned figure page and preserves the original bytes', async () => {
    const pdf = onePagePdf('Figure 2: Measured latency.')
    const parsed = await prepareFetchedAcademicPdf({ ...base, fetched: fetched(pdf) })
    expect(parsed.figures).toEqual([{ kind: 'pdf', page: 1, number: '2', caption: 'Figure 2: Measured latency.' }])
    const reader = await openPaperFigurePdf(parsed.figurePdfBytes!)
    try {
      const image = await reader.render(1)
      expect(image.data.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
      expect(image.data.byteLength).toBeGreaterThan(500)
      expect(parsed.figurePdfBytes?.length).toBe(pdf.length)
    } finally { await reader.close() }
  })

  it('renders distinct right-column plots by caption and leaves ambiguous boundaries unset', async () => {
    const pdf = onePagePdf('Left-column prose stays outside the figures.', [
      '1 0 0 rg 336 600 170 85 re f', '0 0 0 rg BT /F1 11 Tf 330 578 Td (Figure 1. Red plot.) Tj ET',
      '0 0 1 rg 336 420 170 85 re f', '0 0 0 rg BT /F1 11 Tf 330 398 Td (Figure 2. Blue plot.) Tj ET',
      'BT /F1 11 Tf 330 120 Td (Figure 3. Caption only.) Tj ET',
    ].join('\n'))
    const file = await openPaperFigurePdf(pdf)
    try {
      const first = await file.renderFigure(1, '1'), second = await file.renderFigure(1, '2')
      expect(first?.data.readUInt32BE(16)).toBeGreaterThan(300)
      expect(first?.data.readUInt32BE(20)).toBeLessThan(first!.data.readUInt32BE(16))
      expect(second?.data.readUInt32BE(16)).toBeGreaterThan(300)
      expect(first?.data.equals(second!.data)).toBe(false)
      expect(await file.renderFigure(1, '3')).toBeUndefined()
    } finally { await file.close() }
  })

  it('rejects invalid, truncated, and textless PDFs', async () => {
    await expect(prepareFetchedAcademicPdf({ ...base, fetched: fetched(new Uint8Array([1, 2, 3])) }))
      .rejects.toThrow(expect.objectContaining({ code: 'EVIDENCE_PDF_PARSE_FAILED' }))
    await expect(prepareFetchedAcademicPdf({ ...base, fetched: { ...fetched(onePagePdf('x')), truncated: true } }))
      .rejects.toThrow(expect.objectContaining({ code: 'EVIDENCE_FETCH_TRUNCATED' }))
    await expect(prepareFetchedAcademicPdf({ ...base, fetched: fetched(onePagePdf('')) }))
      .rejects.toThrow(expect.objectContaining({ code: 'EVIDENCE_FULLTEXT_UNCONFIRMED' }))
    await expect(prepareFetchedAcademicPdf({ ...base, fetched: { ...fetched(onePagePdf('x')), statusCode: 404 } }))
      .rejects.toThrow(expect.objectContaining({ code: 'EVIDENCE_FETCH_STATUS' }))
    await expect(prepareFetchedAcademicPdf({
      ...base,
      fetched: { ...fetched(onePagePdf('x')), body: { kind: 'text', content: 'not pdf' } },
    })).rejects.toThrow(expect.objectContaining({ code: 'EVIDENCE_FETCH_BODY_UNSUPPORTED' }))
  })

  it('rejects empty candidates and reports the last candidate failure', async () => {
    await expect(fetchAcademicFullText({ ...base, urls: [] }, vi.fn()))
      .rejects.toThrow(expect.objectContaining({ code: 'EVIDENCE_FULLTEXT_UNCONFIRMED' }))
    await expect(fetchAcademicFullText({ ...base, urls: ['https://arxiv.org/html/x'] }, async url => ({
      url, statusCode: 404, body: { kind: 'html', content: 'not found' }, truncated: false,
    })))
      .rejects.toThrow(expect.objectContaining({ code: 'EVIDENCE_FETCH_STATUS' }))
  })
})
