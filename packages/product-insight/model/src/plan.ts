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
