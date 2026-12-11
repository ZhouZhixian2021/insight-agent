/** Exercise a foreground Insight planning request using the headless recording's model. */
import { registerPlanSubmission } from '../../../packages/academic/bundle/src/plan-submission.ts'

export const name = 'insight-plan-submission-fixture'
export const inject = ['llm', 'systemPrompt']

export function apply(ctx) {
  const submission = registerPlanSubmission(ctx, () => true)
  // The scenario submits a plan without inspecting the host filesystem.
  ctx.on('agent/created', ({ agent }) => {
    agent.ctx.systemPrompt.context({
      name: 'working-directory:current',
      order: ctx.systemPrompt.getContextOrder('WORKING_DIRECTORY'),
      required: true,
      text: () => '',
    })
  })
  ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
    const assembly = await next()
    return {
      ...assembly,
      sections: [{ name: 'insight:submission', text: 'Submit the research plan through exit_plan_mode.' }],
      tools: assembly.tools.filter(tool => tool.name === 'exit_plan_mode'),
    }
  })
  ctx.systemPrompt.context({
    name: '洞察计划提交',
    order: ctx.systemPrompt.getContextOrder('APPROVAL_POLICY'),
    required: true,
    text: ({ agent }) => agent ? submission.guidance(agent) : '',
  })
}
