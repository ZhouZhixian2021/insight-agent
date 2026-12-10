/** Free-text routing and local planning material for the shared Insight preset. */
import { readFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-academic-research-controller'
import type {} from '@deepseek-ai/dsh-plan-mode'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { classifyInsightIntent, insightIntents, type InsightIntent } from './insight-intent.ts'
import { registerPlanSubmission } from './plan-submission.ts'

export const name = 'academic-plan-guide'
export const inject = ['tools', 'planMode', 'llm', 'sessionQuery', 'systemPrompt']

type RoutingState = InsightIntent | 'awaiting-main-model'
const routeTool = 'select_insight_route'
const instructions: Record<RoutingState, string> = {
  chat: '对话。直接交付这轮要的回答、候选清单或解释。用户要选题时给出具体候选和理由；选择多个类别就按这些类别推荐。时效性事实用可用的联网工具核实，查不到就说明。需要时读取本会话保存的报告。',
  research: '调查。按计划模式的指引准备或修订研究计划，交给用户审批。',
  clarify: '需要澄清。用用户的语言确认这轮想拿到的结果，例如先拿候选清单，还是现在开展调查。只问尚未明确的选择，等用户回答。',
  control: '已有任务。按用户的明确要求查看或操作已有调查；论文任务的操作入口在任务卡中。',
  'awaiting-main-model': '意图分类调用失败，由主对话模型结合最新请求及对话上下文判断。此步只调用 select_insight_route 选择处理方式，无需用户确认分支。'
    + '用户选定产品或论文主题并明确委托洞察时，直接选 research，即使有关发布日期等事实仍待核实；关注方向可在计划阶段确定。'
    + '用户想要候选清单、解释或简要比较时选 chat；操作已有任务选 control；仅当用户想要哪种结果确实无法判断时选 clarify。',
}

function allowsTool(route: InsightIntent, name: string): boolean {
  if (name === 'web_search' || name === 'web_fetch') return route === 'chat'
  if (name === 'ask_user_question' && route === 'clarify') return false // The free-text reply is routed on its own turn.
  if (name === 'exit_plan_mode' || name === 'read_academic_plan_template') return route === 'research'
  if (name === 'run_product_investigation' || name === 'cancel_product_investigation' || name === 'get_product_investigation') {
    return route === 'control'
  }
  return true
}

/**
 * Route a human message before the next request's planning instructions and tools are assembled.
 * @param ctx - Planning scope within the shared Insight preset.
 */
export function apply(ctx: Context): void {
  const decisions = new WeakMap<Agent, { route: RoutingState; trace: string }>()
  const submission = registerPlanSubmission(ctx, (agent) => {
    const decision = decisions.get(agent)
    const mode = ctx.planMode.get(agent)
    return (mode.pending ?? mode.active) && (!decision || decision.route === 'research')
  })
  function setRoute(agent: Agent, route: RoutingState, origin: string): void {
    ctx.planMode.set(agent, route === 'research')
    decisions.set(agent, { route, trace: origin + instructions[route] })
  }
  function canUseTool(agent: Agent, name: string): boolean {
    const decision = decisions.get(agent)
    if (decision?.route === 'awaiting-main-model') return name === routeTool
    if (name === routeTool) return false
    if (decision) return allowsTool(decision.route, name) && (decision.route !== 'research' || submission.allows(agent, name))
    // A restored plan can continue with a tool result, before any new human message is routed.
    const plan = ctx.planMode.get(agent)
    if (!(plan.pending ?? plan.active)) return true
    return name !== 'web_search' && name !== 'web_fetch' && submission.allows(agent, name)
  }
  ctx.on('agent/prepare-step', async ({ agent, messages, turn, step, signal }) => {
    const userInput = messages.filter(message => message.source.kind === 'user')
    if (!userInput.length) return
    let route: RoutingState
    try {
      route = await classifyInsightIntent(ctx, agent, userInput, signal)
    } catch (error) {
      signal.throwIfAborted()
      ctx.logger.warn('Insight intent classification failed: %o', error)
      route = 'awaiting-main-model'
    }
    signal.throwIfAborted()
    setRoute(agent, route, `第 ${turn} 轮第 ${step} 步，`)
  })
  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'idle') decisions.delete(agent)
  })
  ctx.systemPrompt.context({
    name: '洞察意图判断',
    order: ctx.systemPrompt.getContextOrder('APPROVAL_POLICY'),
    required: true,
    text: ({ agent }) => agent ? [decisions.get(agent)?.trace, submission.guidance(agent)].filter(Boolean).join('\n') : '',
  })
  ctx.on('system-prompt/assemble', async (_assembly, { agent }, next) => {
    const assembled = await next()
    if (!agent) return assembled
    return {
      ...assembled,
      tools: assembled.tools.filter(tool => canUseTool(agent, tool.name)),
      sections: assembled.sections.filter(section => (section.name !== 'tool:web_search' && section.name !== 'tool:web_fetch')
        || canUseTool(agent, section.name.slice('tool:'.length))),
    }
  })
  ctx.tools.guard(({ agent, name }) => {
    if (agent && !canUseTool(agent, name)) return '当前用户请求未进入此工具对应的洞察分支。'
  })
  ctx.tools.register(defineTool({
    name: routeTool,
    description: 'Choose how to handle the current user request from the conversation. Call this tool alone, then continue in the selected route. Selecting research enters planning and leaves execution subject to user approval.',
    parameters: { route: { type: 'string', required: true, enum: insightIntents } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: ({ route }, { agent, signal }) => {
      signal.throwIfAborted()
      if (!agent || decisions.get(agent)?.route !== 'awaiting-main-model') throw new Error('当前没有等待主对话模型判断的洞察请求。')
      setRoute(agent, route, '主对话模型已接手分流。')
      return Promise.resolve(instructions[route])
    },
    presentCall: () => ({ card: 'generic', title: '选择洞察处理方式', kind: 'read' }),
  }))
  ctx.inject(['academicResearchController'], academic => academic.tools.register(defineTool({
    name: 'read_academic_plan_template',
    description: 'Read the installed Research Brief template before planning a paper-based investigation. This reads the local template only.',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: (_args, exec) => readFile(new URL('../presets/academic/skills/academic-insight-report/references/research-brief.md', import.meta.url),
      { encoding: 'utf8', signal: exec.signal }),
    presentCall: () => ({ card: 'generic', title: '读取论文研究计划模板', kind: 'read' }),
  })))
}
