/** Deliver planning actions through the tool channel, including on adapters that also stream prose. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { BlockAssembler, isAgentLoopRequest, type GenerateOptions, type StreamChunk, type ToolCallId } from '@deepseek-ai/dsh-llm'
import { validateInsightPlanSubmission } from '@deepseek-ai/dsh-product-insight-workflow'

const invalidSubmission = 'INSIGHT_PLAN_SUBMISSION_INVALID'
const submit = 'exit_plan_mode'
type Focus = 'open' | 'selected' | 'submit'
interface PlanningState {
  focus: Focus
  correction?: string
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function answeredFocus(args: unknown, answer: string): Focus {
  if (!record(args) || !Array.isArray(args.questions)) return 'open'
  let result: unknown
  try { result = JSON.parse(answer) } catch { return 'open' }
  if (!record(result) || !Array.isArray(result.answers)) return 'open'
  const answered = new Set(result.answers.filter(record).map(item => item.id))
  const choices = args.questions.filter(record).filter(q => q.multi_select === true && answered.has(q.id))
  if (choices.some(q => q.id === 'product-focus')) return 'submit'
  return choices.length ? 'selected' : 'open'
}

/** Recover a clarification committed before the current planning step was restored. */
function restoredFocus(agent: Agent): Focus {
  const messages = agent.session.deriveMessages()
  const replies = new Map<ToolCallId, string>()
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message === undefined) continue
    if (message.role === 'user' && message.source.kind === 'user') break
    if (message.role === 'tool' && !message.isError) {
      const text = message.content.find(block => block.type === 'text')
      if (text) replies.set(message.toolCallId, text.text)
    }
    if (message.role !== 'assistant') continue
    for (const call of message.content) {
      if (call.type !== 'tool-call' || call.name !== 'ask_user_question') continue
      const answer = replies.get(call.id)
      if (!answer) continue
      let args: unknown
      try { args = JSON.parse(call.arguments) } catch { continue }
      const focus = answeredFocus(args, answer)
      if (focus !== 'open') return focus
    }
  }
  return 'open'
}

function acceptsTool(focus: Focus, name: string): boolean {
  return focus === 'open' || name === submit || (focus === 'selected' && name === 'read_academic_plan_template')
}

function proposalError(request: GenerateOptions, state: PlanningState, response: BlockAssembler): string | undefined {
  if (response.finish.kind === 'max-tokens') return '计划输出被截断，请缩短表述，保留已选方向和完整的执行数据。'
  const calls = response.blocks().filter(block => block.type === 'tool-call')
  const call = calls[0]
  if (calls.length !== 1 || !call || !acceptsTool(state.focus, call.name)
    || !request.tools?.some(tool => tool.name === call.name)) {
    return '模型未返回本步骤要求的单个工具调用。'
  }
  if (call.name !== submit) return
  let args: unknown
  try { args = JSON.parse(call.arguments) } catch { return '审批工具的参数需要是包含 plan 字段的 JSON 对象。' }
  if (!record(args) || typeof args.plan !== 'string' || !/^#{1,6}[\t ]+\S/u.test(args.plan.trimStart())) {
    return '请在 plan 参数中提交带 Markdown 标题的可读计划，并附上对应的执行数据。'
  }
  try { validateInsightPlanSubmission(args.plan) } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

async function* planningResponse(request: GenerateOptions, state: PlanningState,
  stream: AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> {
  const response = new BlockAssembler()
  for await (const chunk of stream) {
    request.signal?.throwIfAborted()
    response.push(chunk)
  }
  const usage: StreamChunk[] = response.usage ? [{ type: 'usage', usage: response.usage }] : []
  if (response.finish.kind === 'error' || response.finish.kind === 'aborted') {
    yield* usage
    yield { type: 'finish', reason: response.finish }
    return
  }
  const problem = proposalError(request, state, response)
  if (problem) {
    yield* usage
    yield { type: 'finish', reason: { kind: 'error', failure: {
      code: invalidSubmission, message: `计划提交失败。${problem}${state.correction ? '可以在本对话中要求重新提交计划。' : ''}`,
    } } }
    return
  }
  delete state.correction
  // Signed reasoning must stay paired with its tool call for the next provider request.
  const blocks = response.blocks()
  const keep = blocks.map(block => block.type === 'tool-call' || block.type === 'reasoning')
  for (const [index, block] of blocks.entries()) {
    if (!keep[index]) continue
    yield { type: 'block-start', index, blockType: block.type }
    yield { type: 'block-end', index, block }
  }
  const replay = response.replayState
  const replayState = replay?.blocks ? { ...replay, blocks: replay.blocks.filter((_, i) => keep[i]) } : replay
  yield* usage
  yield { type: 'finish', reason: { kind: 'tool-calls' }, ...(replayState && { replayState }) }
}

/**
 * Restrict the foreground requests of this Insight preset to planning actions. Invalid proposals
 * get one correction in logged request context, before any assistant text or approval is published.
 * @param ctx - Scope owning the Insight research route.
 * @param isPlanning - Whether this agent is preparing a plan for review.
 * @returns The current tool and prompt restrictions for request assembly and direct execution.
 */
export function registerPlanSubmission(ctx: Context, isPlanning: (agent: Agent) => boolean): PlanSubmission {
  const states = new WeakMap<Agent, PlanningState>()
  const requests = new WeakMap<AbortSignal, PlanningState>()
  function stateOf(agent: Agent): PlanningState {
    let state = states.get(agent)
    if (state === undefined) {
      state = { focus: restoredFocus(agent) }
      states.set(agent, state)
    }
    return state
  }
  ctx.on('agent/prepare-step', ({ agent, messages }) => {
    if (messages.some(m => m.source.kind === 'user')) states.set(agent, { focus: 'open' })
  })
  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'idle') states.delete(agent)
  })
  ctx.on('agent/request', ({ agent, signal }, next) => {
    if (isPlanning(agent)) {
      requests.set(signal, stateOf(agent))
    } else requests.delete(signal)
    return next()
  })
  ctx.on('tools/result', (exec, result) => {
    if (!exec.agent || result.isError || !isPlanning(exec.agent)) return
    const state = states.get(exec.agent)
    if (!state) return
    if (state.focus === 'selected' && exec.name === 'read_academic_plan_template') state.focus = 'submit'
    if (exec.name !== 'ask_user_question') return
    const answer = result.content.find(block => block.type === 'text')
    if (answer) state.focus = answeredFocus(exec.arguments, answer.text)
  })
  ctx.on('llm/stream', (request, next) => {
    const state = request.signal && requests.get(request.signal)
    const stream = next()
    return state && isAgentLoopRequest(request) ? planningResponse(request, state, stream) : stream
  })
  ctx.on('agent/request-error', ({ signal, failure }, next) => {
    const state = requests.get(signal)
    if (!state || failure.code !== invalidSubmission) return next()
    if (state.correction) return Promise.resolve(undefined)
    state.correction = failure.message + (state.focus === 'open'
      ? ' 请通过工具处理计划，信息充足时直接调用 exit_plan_mode。'
      : ' 关注方向已确认，请通过一次 exit_plan_mode 工具调用提交完整计划。')
    return Promise.resolve({ kind: 'retry' })
  })
  return {
    allows: (agent: Agent, name: string) => acceptsTool(stateOf(agent).focus, name),
    guidance(agent: Agent): string {
      const state = isPlanning(agent) ? states.get(agent) : undefined
      if (state?.correction) return state.correction
      return state && state.focus !== 'open' ? '关注方向已确认。请把完整计划直接作为 exit_plan_mode 的参数提交审批。' : ''
    },
  }
}

interface PlanSubmission {
  allows(agent: Agent, name: string): boolean
  guidance(agent: Agent): string
}
