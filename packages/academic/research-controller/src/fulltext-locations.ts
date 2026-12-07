/** Resolve already discovered locations for the exact version immediately before acquisition. */
import { fetchAcademicFullText } from '@deepseek-ai/dsh-academic-evidence'
import type { AcademicSourceRuntime } from '@deepseek-ai/dsh-academic-source'
import type { DraftPipelineAdapters } from '@deepseek-ai/dsh-academic-workflow'

type AcquireFulltext = NonNullable<DraftPipelineAdapters['acquireFulltext']>

/**
 * Retain the selected provider's URLs first, followed by distinct URLs from other records of the same version.
 * @param source Scholarly providers that discovered the selected version, when mounted.
 * @param acquire Version-aware cached fetcher, or the ordinary HTML/PDF acquisition.
 * @returns An acquisition function that attributes the accepted body to the provider of its URL.
 */
export function academicFulltextAcquirer(
  source: Pick<AcademicSourceRuntime, 'resolveFullText'> | undefined,
  acquire: AcquireFulltext = (input, _version, fetcher, signal, observer) =>
    fetchAcademicFullText(input, fetcher, signal, observer),
): AcquireFulltext {
  return (input, version, fetcher, signal, observer) => {
    const providersByUrl = new Map(input.urls.map(url => [url, input.sourceProvider] as const))
    for (const record of version.sourceRecords) {
      if (record.provider === input.sourceProvider) continue
      // An optional location must not invalidate the primary provider's working handoff.
      try {
        const location = source?.resolveFullText({ ...version, sourceRecords: [record] })
        if (!location) continue
        for (const url of location.urls) {
          if (!providersByUrl.has(url)) providersByUrl.set(url, location.sourceProvider)
        }
      } catch { /* A provider can lose its resolution after selection. */ }
    }
    return acquire({ ...input, urls: [...providersByUrl.keys()], providersByUrl }, version, fetcher, signal, observer)
  }
}
