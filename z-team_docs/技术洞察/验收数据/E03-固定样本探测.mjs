import { writeFileSync } from 'node:fs'
import { discoverCandidatePages } from '../../../packages/product-insight/source/src/index.ts'

const cases = [
  { name: 'binary-decompilation', subject: 'binary decompilation', year: '2026',
    query: '2026 binary decompilation method',
    topic: [
      { url: 'https://arxiv.org/abs/2601.10001', title: '2026 binary decompilation method benchmark survey', judgment: 'direct', kind: 'adjacent' },
      { url: 'https://arxiv.org/abs/2601.10002', title: '2026 binary decompilation method function naming study', judgment: 'direct', kind: 'adjacent' },
    ], web: [
      { url: 'https://papers.example/2026/binary-decompilation-method', title: 'Binary decompilation method', judgment: 'direct', kind: 'direct' },
      { url: 'https://papers.example/2026/binary-decompilation-survey', title: 'Binary decompilation survey 2026', judgment: 'unrelated', kind: 'adjacent' },
    ] },
  { name: 'protein-folding', subject: 'graph neural network protein folding prediction', year: '2025',
    query: '2025 graph neural network protein folding prediction',
    topic: [
      { url: 'https://arxiv.org/abs/2501.10001', title: '2025 graph neural network protein folding prediction secondary structure', judgment: 'direct', kind: 'adjacent' },
      { url: 'https://arxiv.org/abs/2501.10002', title: '2025 graph neural network protein folding prediction representation learning', judgment: 'direct', kind: 'adjacent' },
    ], web: [
      { url: 'https://papers.example/2025/protein-folding-gnn', title: 'Protein folding prediction method', judgment: 'direct', kind: 'direct' },
      { url: 'https://papers.example/2025/protein-secondary-structure', title: 'Protein secondary structure prediction 2025', judgment: 'unrelated', kind: 'adjacent' },
    ] },
  { name: 'sodium-electrolyte', subject: 'solid-state sodium battery electrolyte', year: '2025',
    query: '2025 solid-state sodium battery electrolyte', topic: [], web: [
      { url: 'https://papers.example/2025/sodium-electrolyte', title: 'Solid-state sodium battery electrolyte material 2025', judgment: 'direct', kind: 'direct' },
    ] },
]

const results = []
for (const fixture of cases) {
  const reviewCalls = []
  const all = new Map([...fixture.topic, ...fixture.web].map(row => [row.url, row]))
  const product = { schemaVersion: 1, productId: fixture.name, name: fixture.subject, developer: 'Research community' }
  const plan = { schemaVersion: 1, planId: fixture.name + '-plan', productId: product.productId,
    version: 1, scope: `${fixture.year} ${fixture.subject}`, focus: { categories: ['performance'] },
    questions: [{ questionId: fixture.name + '-question', text: `${fixture.year} ${fixture.subject} method progress?`,
      searchQueries: [fixture.query] }], limits: { maximumCandidatePages: 2 },
    approval: { status: 'approved', approvedPlanVersion: 1, reviewedBy: 'user',
      reviewedAt: '2026-11-27T00:00:00Z', comment: null } }
  const result = await discoverCandidatePages({ product, plan, maxResultsPerQuery: 20 }, {
    now: () => '2026-11-27T00:00:00Z',
    web: { search: async () => ({ sources: fixture.web.map(({ url, title }) => ({ url, title })), truncated: false }) },
    topicFeed: async () => ({ links: fixture.topic.map(({ url, title }, i) => ({ url, title, source: 'arxiv', sourceId: String(i) })),
      scans: [{ source: 'arxiv', status: 'success', returnedCount: fixture.topic.length, parsedCount: fixture.topic.length }] }),
    reviewTopicLinks: async (_question, _query, links) => {
      reviewCalls.push(links.map(link => link.url))
      return links.map(link => ({ url: link.url, judgment: all.get(link.url).judgment, reason: 'Fixed E03 fixture judgment.' }))
    },
  })
  results.push({ name: fixture.name, returned: { topic: fixture.topic.length, web: fixture.web.length },
    reviewed: { topic: reviewCalls.flat().filter(url => fixture.topic.some(row => row.url === url)).length,
      web: reviewCalls.flat().filter(url => fixture.web.some(row => row.url === url)).length },
    reviewCalls, selected: result.candidates.items.filter(page => page.screening.status === 'selected')
      .map(page => ({ url: page.url, channel: page.discoveryChannel, kind: all.get(page.url)?.kind ?? 'unknown' })),
    judgments: result.topicRelevanceReviews?.map(review => ({ url: review.url, judgment: review.judgment })) ?? [],
    failures: result.candidates.failures.map(item => item.message) })
}
writeFileSync(process.argv[2], JSON.stringify(results, null, 2) + '\n')
