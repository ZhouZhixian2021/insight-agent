/** Register the DBLP publication-search provider with the academic source service. */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-academic-source'
import { DblpProvider } from './provider.ts'

/** Loader plugin identifier. */
export const name = 'academic-source-dblp'
/** Required provider registry. */
export const inject = ['academicSource']
/** DBLP and Crossref expose public APIs without credentials. */
export const Config = z.object({})

/** @param ctx Academic source registry for this plugin scope. */
export function apply(ctx: Context): void {
  ctx.academicSource.registerSearchProvider(new DblpProvider())
}
