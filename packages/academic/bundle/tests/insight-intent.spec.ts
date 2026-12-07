import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, type ConfigureCall, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { describe, expect, it, vi } from 'vitest'
import { classifyInsightIntent } from '../src/insight-intent.ts'

const blocks = (text: string) => [{ type: 'text' as const, text }]

function fixture(chunks: StreamChunk[]) {
  const input = createUserMessage({ source: { kind: 'user' }, content: blocks('上一份报告里的延迟是什么意思？') })
  const events = [
    { type: 'tool/call', data: { name: 'ask_user_question', callId: 'ask', arguments: '更关注延迟还是成本？' } },
    { type: 'tool/result', data: { message: { toolCallId: 'ask', content: blocks('延迟') } } },
    { type: 'tool/ptc-dispatch', data: { name: 'exit_plan_mode', isError: false, meta: { approved: true } } },
    { type: 'academic/background-run-state', data: { state: 'completed', result: { report: { html: 'private report body' } } } },
    { type: 'tool/result', data: { message: { toolCallId: 'report', content: blocks('private report body') } } },
    { type: 'user/message', data: input },
  ]
  const selection = { provider: 'selected', model: 'next' }
  const stateOf = vi.fn((): { pending: typeof selection } | undefined => ({ pending: selection }))
  const dispose = vi.fn()
  const stream = vi.fn(async function* (_request: GenerateOptions) { yield* chunks })
  const prepareCall = vi.fn(async (route: typeof selection, _signal: AbortSignal, controls: ConfigureCall) => ({
    config: { ...route, ...controls({}, { provider: route.provider, id: route.model, name: route.model }) }, stream,
  }))
  const ctx = {
    get: (name: string) => name === 'sessionProjections' ? { stateOf } : { currentSelection: () => ({ provider: 'global', model: 'global' }) },
    sessionQuery: { observeSession: async () => ({ events, inheritedEventCount: 0, [Symbol.dispose]: dispose }) },
    planMode: { get: () => ({ active: false }) },
    llm: { prepareCall },
  } as unknown as Context
  const header = vi.fn((): { config: typeof selection } | undefined => ({ config: { provider: 'old', model: 'old' } }))
  const agent = { session: { id: 'session', requestHeader: header }, id: 'session', options: { provider: 'explicit', model: 'agent' } } as unknown as Agent
  return { classify: (signal = new AbortController().signal) => classifyInsightIntent(ctx, agent, [input], signal),
    header, stateOf, dispose, prepareCall, stream }
}

describe('Insight intent classifier', () => {
  it('uses the pending session route and sends compact conversational state in a separate tool-free request', async () => {
    const f = fixture([{ type: 'reasoning-delta', index: 0, text: 'research?' },
      { type: 'text-delta', index: 1, text: 'chat' }, { type: 'finish', reason: { kind: 'stop' } }])
    await expect(f.classify()).resolves.toBe('chat')
    expect(f.dispose).toHaveBeenCalledOnce()
    const request = f.stream.mock.calls[0]?.[0]
    expect(request).toMatchObject({ provider: 'selected', model: 'next', purpose: 'insight-intent', maxTokens: 256 })
    expect(request?.tools).toBeUndefined()
    const block = request?.messages[0]?.content[0]
    if (block?.type !== 'text') throw new Error('Expected text-only routing input')
    expect(JSON.parse(block.text)).toEqual({
      request: '上一份报告里的延迟是什么意思？',
      recentConversation: [{ role: 'assistant question', text: '更关注延迟还是成本？' }, { role: 'user selection', text: '延迟' }],
      state: { planning: false, planReview: 'approved', hasSavedReport: true, latestTask: { kind: 'papers', state: 'completed' } },
    })
  })

  it('honors explicit per-agent configuration ahead of the global default on the first turn', async () => {
    const f = fixture([{ type: 'text-delta', index: 0, text: 'research' }, { type: 'finish', reason: { kind: 'stop' } }])
    f.stateOf.mockReturnValue(undefined)
    f.header.mockReturnValue(undefined)
    await expect(f.classify()).resolves.toBe('research')
    expect(f.prepareCall.mock.calls[0]?.[0]).toEqual({ provider: 'explicit', model: 'agent' })
  })

  it('rejects an incomplete or unrecognized answer and respects cancellation before dispatch', async () => {
    await expect(fixture([{ type: 'text-delta', index: 0, text: 'research' }]).classify()).rejects.toThrow('Incomplete')
    const f = fixture([{ type: 'text-delta', index: 0, text: 'chat or research' }, { type: 'finish', reason: { kind: 'stop' } }])
    await expect(f.classify()).rejects.toThrow('Invalid')
    await expect(f.classify(AbortSignal.abort(new Error('cancelled')))).rejects.toThrow('cancelled')
    expect(f.stream).toHaveBeenCalledTimes(1)
  })
})
