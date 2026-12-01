import { brandString } from '@deepseek-ai/dsh-brand'
import type { Product, ProductId, ProductPlan, ProductPlanId, ProductQuestionId } from '@deepseek-ai/dsh-product-insight-model'
import { candidateKey, ProductCandidatePool } from '../../../packages/product-insight/source/src/candidate-pool.ts'

const productId = brandString<ProductId>('e07-product')
const questionId = brandString<ProductQuestionId>('e07-question')
const product: Product = { schemaVersion: 1, productId, name: 'Reverse engineering', developer: 'Research community' }
const plan: ProductPlan = { schemaVersion: 1, planId: brandString<ProductPlanId>('e07-plan'), productId,
  version: 1, scope: '2026 reverse engineering research', focus: { categories: [], custom: ['Methods'] },
  questions: [{ questionId, text: 'Which reverse engineering methods appeared in 2026?',
    searchQueries: ['reverse engineering methods 2026'] }],
  limits: { maximumCandidatePages: 2 },
  approval: { status: 'approved', approvedPlanVersion: 1, reviewedBy: 'session-user',
    reviewedAt: '2026-11-30T00:00:00Z', comment: null } }

const paper = 'Reverse engineering methods in 2026'
const other = 'Different reverse engineering benchmark in 2026'
const variants = [
  { url: 'https://arxiv.org/abs/2608.27889v1', title: paper },
  { url: 'https://arxiv.org/pdf/2608.27889v1', title: paper },
  { url: 'https://arxiv.org/abs/2608.27889', title: paper },
  { url: 'https://arxiv.org/abs/2607.07738v3', title: other },
]

function probe(sources: readonly { url: string; title: string }[]) {
  const pool = new ProductCandidatePool(product, plan, () => '2026-11-30T00:00:00Z')
  for (const [rank, source] of sources.entries()) pool.observe(source, rank, 'topic-feed:arxiv', [questionId], 'direct')
  const selected = [...pool.allocate(2).values()].filter(page => page.screening.status === 'selected')
  return { keys: sources.map(source => candidateKey(source.url)), selected: selected.map(page => page.url) }
}

console.log(JSON.stringify({
  samePaperAliases: probe(variants),
  distinctVersions: probe([
    { url: 'https://arxiv.org/abs/2608.27889v1', title: paper },
    { url: 'https://arxiv.org/abs/2608.27889v2', title: paper },
    { url: 'https://arxiv.org/abs/2608.27889', title: paper },
  ]),
  changedTitle: probe([
    { url: 'https://arxiv.org/abs/2608.27889v1', title: paper },
    { url: 'https://arxiv.org/abs/2608.27889', title: 'A materially different revised title' },
  ]),
  nonArxiv: probe([
    { url: 'https://example.org/abs/2608.27889v1', title: paper },
    { url: 'https://example.org/pdf/2608.27889v1', title: paper },
  ]),
}, null, 2))
