/** Read-only planning material for the shared Insight preset. */
import { readFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-academic-research-controller'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'academic-plan-guide'
export const inject = ['tools', 'academicResearchController']

/**
 * Expose the installed academic planning template without enabling web searches or workspace file tools.
 * @param ctx - Agent scope containing the academic controller and tool registry.
 */
export function apply(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: 'read_academic_plan_template',
    description: 'Read the installed Research Brief template before planning a paper-based investigation. This reads the local template only.',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: (_args, exec) => readFile(new URL('../presets/academic/skills/academic-insight-report/references/research-brief.md', import.meta.url),
      { encoding: 'utf8', signal: exec.signal }),
    presentCall: () => ({ card: 'generic', title: '读取论文研究计划模板', kind: 'read' }),
  }))
}
