/**
 * Import selected, completed product Sessions from one local profile without opening a Session for writing.
 * node --import tsx/esm scripts/product-insight/import-source-history.mjs <profile> <session.v4.jsonl[.zstd]> ...
 */
import { realpath } from 'node:fs/promises'
import { basename, dirname, join, relative, sep } from 'node:path'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { sessionFormatCatalog } from '@deepseek-ai/dsh-session-format-catalog'
import { parseGenerationLogFilename, sessionDir } from '../../packages/session/session-persistence-jsonl/src/format.ts'
import { readDecodedJsonlSource } from '../../packages/session/session-persistence-jsonl/src/generation.ts'
import { latestApprovedProductPlan, productPlanFromApproval } from '../../packages/product-insight/workflow/src/approved-plan.ts'
import { productSourceHistory } from '../../packages/product-insight/workflow/src/source-history.ts'

// Older reports linked [P23] to #sources. Resolve only with the source table used for that very report.
function resolveLegacyLinks(markdown, events) {
  const refs = /\[\\\[(P\d+)\\\]\]\(<#sources>\)/gu
  if (!markdown.includes('](<#sources>)')) return markdown
  for (const event of events.toReversed()) {
    if (event.type !== 'product/synthesis-request-v1') continue
    const pages = JSON.parse(event.data.user).pageSummaries
    if (!Array.isArray(pages)) continue
    const links = new Map(pages.map(({ source }) => [source.sourceId, source.url]))
    return markdown.replace(refs, (original, id) => {
      const url = links.get(id)
      return typeof url === 'string' && !/[\s<>]/u.test(url) ? '[' + id + '](<' + url + '>)' : original
    })
  }
  return markdown
}

async function importGeneration(file, home) {
  const sessions = join(home, 'sessions')
  const compression = file.endsWith('.zstd') ? 'zstd' : 'none'
  const version = parseGenerationLogFilename(basename(file), compression)
  if (version !== SESSION_FORMAT_VERSION || relative(sessions, file).split(sep)[0] === '..') {
    throw new Error('Expected a current generation inside the selected profile.')
  }
  const { artifact: { header, events } } = await readDecodedJsonlSource(file, version, compression, {
    createRestore: header => sessionFormatCatalog.createRestore(header, { recovery: 'strict', validation: 'transformed' }),
  })
  if (!header.cwd || dirname(file) !== sessionDir(sessions, header.cwd, header.id)) {
    throw new Error('The stored workspace or Session identity does not match its directory.')
  }
  let imported = 0
  for (const [index, event] of events.entries()) {
    if (event.type !== 'product/run-settlement-v1' || event.data.status !== 'final') continue
    const prior = events.slice(0, index)
    const approved = latestApprovedProductPlan(prior)
    if (!approved) continue
    const { plan, product } = productPlanFromApproval({ ...approved, sessionId: header.id })
    if (event.data.planId !== plan.planId || !plan.focus || plan.conference || !product.officialUrl) continue
    const run = prior.filter(e => e.data.planId === plan.planId)
    const report = run.findLast(e => e.type === 'product/report-v1')?.data
    const pages = run.findLast(e => e.type === 'product/pages-v1')?.data
    if (!pages || !report || report.contentRef !== event.data.reportRef || typeof report.markdown !== 'string') continue
    const history = productSourceHistory({ directory: join(home, 'cache', 'product-source-history'), cwd: header.cwd,
      product, plan, warn: message => { throw new Error(message) } })
    const before = await history.read()
    await history.record({ markdown: resolveLegacyLinks(report.markdown, run), candidates: pages.candidates, snapshots: pages.snapshots })
    imported += (await history.read()).length - before.length
  }
  return imported
}

const [profile, ...files] = process.argv.slice(2)
if (!profile || !files.length) throw new Error('Supply a local profile root and one or more explicit Session generation files.')
const home = await realpath(profile)
let added = 0
for (const file of files) added += await importGeneration(await realpath(file), home)
console.log(JSON.stringify({ sessions: files.length, newLinks: added }))
