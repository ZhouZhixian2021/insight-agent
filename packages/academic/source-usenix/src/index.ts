/** Register USENIX proceedings as a cross-conference scholarly source. */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-academic-source'
import { UsenixProvider, type UsenixOptions } from './provider.ts'

/** Cordis plugin id. */
export const name = 'academic-source-usenix'
/** Scholarly source registry used by the paper research workflow. */
export const inject = ['academicSource']

/** Loader settings for the official proceedings index and its paper metadata pages. */
export type Config = Partial<UsenixOptions>
export const Config: z<Config> = z.object({
  timeoutMs: z.number().default(20_000),
  maxResults: z.number().default(12),
  detailConcurrency: z.number().default(3),
  maxCachedRecords: z.number().default(1000),
})

/** Register an instance-local metadata cache and bounded paper-page loader.
 * @param ctx Cordis context providing the academic source registry.
 * @param config Deployment settings.
 */
export function apply(ctx: Context, config: Config): void {
  const options = { timeoutMs: config.timeoutMs ?? 20_000, maxResults: config.maxResults ?? 12,
    detailConcurrency: config.detailConcurrency ?? 3, maxCachedRecords: config.maxCachedRecords ?? 1000 }
  if (Object.values(options).some(v => !Number.isSafeInteger(v) || v < 1)
    || options.timeoutMs > 2_147_483_647 || options.maxCachedRecords < options.maxResults) {
    throw new Error('Invalid USENIX request timeout, result limit, concurrency or metadata cache size')
  }
  ctx.academicSource.registerSearchProvider(new UsenixProvider(options))
}
