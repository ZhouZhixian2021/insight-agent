/** Only the approval of the exact current version authorizes execution. */
import type { ExecutableProductPlan, ProductPlan } from './types.ts'

/**
 * Identify the investigation selected by a submitted plan. Ordinary prose and examples inside other fences do not select a workflow.
 * @param markdown - Plan displayed for approval, including its execution block.
 * @returns Its route, an ambiguous submission, a historical survey, or undefined for an unlabelled plan.
 */
export function insightPlanRoute(markdown: string): 'web' | 'academic' | 'survey' | 'ambiguous' | undefined {
  let route: 'web' | 'academic' | 'survey' | undefined
  let open: { fence: string; label: string; bodyStart: number } | undefined
  for (const match of markdown.matchAll(/^[\t ]*(`{3,}|~{3,})([^\r\n]*)/gmu)) {
    const [, fence = '', info = ''] = match
    const label = info.trim()
    if (open !== undefined) {
      if (!fence.startsWith(open.fence) || label) continue
      if (open.label === 'json' || open.label === '') {
        // Older web plans sometimes used a plain JSON fence beside the readable plan.
        let payload: unknown
        try { payload = JSON.parse(markdown.slice(open.bodyStart, match.index)) } catch { /* Ordinary code example. */ }
        if (typeof payload === 'object' && payload !== null && 'product' in payload && 'schemaVersion' in payload
          && 'questions' in payload && Array.isArray(payload.questions)) {
          if (route) return 'ambiguous'
          route = 'web'
        }
      }
      open = undefined
      continue
    }
    open = { fence, label, bodyStart: match.index + match[0].length }
    if (fence !== '```') continue
    const kind = label === 'product-insight-plan-json' ? 'web' : label === 'academic-research-brief-json' ? 'academic'
      : label === 'academic-domain-survey-json' ? 'survey' : undefined
    if (!kind) continue
    if (route) return 'ambiguous'
    route = kind
  }
  return route
}

/**
 * Check whether an investigation plan's current version has explicit approval.
 * @param plan - Plan version about to be executed.
 * @returns Whether the stored approval names this exact version.
 */
export function isExecutableProductPlan(plan: ProductPlan): plan is ExecutableProductPlan {
  return plan.approval.status === 'approved' && plan.approval.approvedPlanVersion === plan.version
}

/**
 * Resolve the first-round page allowance on the review card and when replaying its approval.
 * An explicit "auto" selects the question-based schedule. Earlier plans omitted the field for 30 pages.
 * @param kind - The plan's source policy. Only a named product with an official URL can use "auto".
 * @param questionCount - Number of distinct questions on the plan.
 * @param requested - Value of limits.maximumCandidatePages in the submitted plan.
 * @returns The numeric upper bound on first-round candidates.
 */
export function firstRoundPageLimit(kind: 'product' | 'other' | 'legacy', questionCount: number, requested: unknown): number {
  if (kind !== 'legacy' && requested === undefined) return 30
  if (kind === 'product' && requested === 'auto') {
    if (questionCount <= 3) return 30
    if (questionCount <= 5) return 40
    if (questionCount <= 7) return 50
    if (questionCount <= 9) return 65
    return 80
  }
  if (typeof requested !== 'number' || !Number.isSafeInteger(requested) || requested < 1) {
    throw new RangeError(kind === 'product'
      ? 'maximumCandidatePages must be "auto" or a positive integer'
      : 'maximumCandidatePages must be a positive integer')
  }
  const maximum = kind === 'product' ? 80 : 30
  if (requested > maximum) throw new RangeError(`maximumCandidatePages must be at most ${maximum}`)
  return requested
}

const PLAN_FENCE = 'product-insight-plan-json'

/**
 * Read the one plan block a proposal carries.
 *
 * A planner writes the fence by hand, so it sometimes labels it \`json\`, closes
 * it with trailing text (\`\`\`</plan>\`), indents it, or forgets it entirely. Every
 * recoverable shape below is still validated by JSON.parse and the schema
 * checks that follow, so a lenient fence cannot admit a bad plan; rejecting
 * these shapes only costs a retry loop, and the failure message says how many
 * blocks were found so the model can correct itself.
 * @param markdown - Proposed plan text.
 * @returns The block body to parse.
 */
export function readProductPlanBlock(markdown: string): string {
  const blocks = [...markdown.matchAll(/^(?:\uFEFF)?[ \t]*```([^\n`]*)\r?\n([\s\S]*?)\r?\n[ \t]*```[^\n]*(?:\n|$)/gmu)]
  const label = (block: RegExpMatchArray): string => (block[1] ?? '').trim()
  const planShaped = (body: string): boolean => {
    try {
      const parsed: unknown = JSON.parse(body)
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) && 'schemaVersion' in parsed && 'questions' in parsed
    } catch { return false }
  }
  const named = blocks.filter(block => label(block) === PLAN_FENCE)
  if (named.length === 1) return named[0]?.[2] ?? ''
  const labelled = blocks.filter(block => label(block).startsWith(PLAN_FENCE))
  if (named.length === 0 && labelled.length === 1) return labelled[0]?.[2] ?? ''
  const plans = blocks.filter(block => planShaped(block[2] ?? ''))
  if (named.length === 0 && plans.length === 1) return plans[0]?.[2] ?? ''
  if (named.length === 0) {
    // Last resort: a planner that forgot the fence but wrote the object still
    // stated the plan, so read the outermost object that looks like one.
    const loose = /\{[\s\S]*"schemaVersion"[\s\S]*\}/u.exec(markdown)
    if (loose !== null && planShaped(loose[0])) return loose[0]
  }
  const labels = blocks.map(block => JSON.stringify(label(block))).join(', ')
  throw new RangeError(`Plan must contain exactly one ${PLAN_FENCE} block. Found ${named.length} named, `
    + `${plans.length} plan-shaped of ${blocks.length} fence(s) [${labels}]. Put the opening fence alone on its line, `
    + 'then the JSON, then a closing fence alone on its line with nothing after it.')
}
