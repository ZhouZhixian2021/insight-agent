---
description: "Academic ingestion: deduplication and version merging over provider-normalized records."
kind: "package-library"
---

# @deepseek-ai/dsh-academic-ingestion

English | [中文](README.zh.md)

## Summary

`dsh-academic-ingestion` deduplicates provider-normalized `AcademicWork`/`WorkVersion` records into stable work identities and merges their versions. It is a library, not a Cordis service or plugin, and performs no network requests or model calls. Exact external-identifier collisions merge automatically; a title/author/year collision without a shared identifier is reported and retained as a separate suspected duplicate. Planned query IDs on contributing records remain available after version merging.

## Table of Contents

- [Use this package](#use-this-package)
- [API](#api)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Academic retrieval feeds each captured record through `ingestWorks()` against a caller-held `IngestIndex`. The index links external-identifier keys and fuzzy keys to the `AcademicWorkId` already assigned, so a work keeps one identity across provider searches and across records; a deployment that needs durability persists the index itself.

```text
// First search returns a preprint and its published version:
const first = ingestWorks(createIngestIndex(), recordsFromFirstSearch)

// A later search returns another version of the same DOI:
const second = ingestWorks(first.index, recordsFromSecondSearch)
```

For a Web reference verified by an Academic Provider, the hybrid workflow adds `{ discoveryUrl, verificationProvider }` to the record's `verifiedDiscoveries`. Repeated direct and verified records sharing a provider-namespaced record ID resolve to one version; newly verified exact identifiers and distinct discovery URLs remain on that version. `IngestOutcome.verifiedDiscoveries` exposes each URL, verification Provider, assigned work ID, and retained version ID. Ingestion does not verify URLs or provider claims.

Independent catalog records can also describe a single published edition when they share a version-level DOI and have compatible revision labels, release dates and content hashes. The merged version retains both source records and their full-text routes. A work-level DOI alone is insufficient to merge versions.

Each outcome also reports the deduplicated works, the re-pointed versions, and an audit of what was created, merged, or flagged as suspected. `summarizeIngestAudit()` turns that audit into progress counters, keeping merged work identities, merged version records, suspected duplicates, and the retained version total as four independent facts.

`metadataForVersion(index, version)` reads retained scholarly abstracts and keywords for that version. Same-version duplicates preserve the first available abstract and union available keywords; unavailable fields do not erase known values. Metadata from another version, including a preprint, never fills a canonical published version's missing abstract.

-----

<a id="api"></a>
## API

| Export | Role |
|---|---|
| `IngestRecord` | One provider-produced `{ academicWork, workVersion }` pair, optionally carrying planned query IDs and verified Web discoveries. |
| `metadataForVersion()` | Reads version-scoped scholarly abstract and keyword availability from retained records. |
| `IngestIndex` | The in-memory deduplication and merge state. |
| `createIngestIndex()` | Creates an empty index. |
| `ingestWorks()` | Deduplicates a batch into the index and returns the outcome. |
| `IngestOutcome` | Updated index, deduplicated works and versions, verified Web discoveries, and the audit. |
| `dedupKeys()` | Derives exact and fuzzy keys for one work. |
| `selectCanonicalVersion()` | Picks the canonical version by type and date. |
| `reconcileWork()` | Reconciles one work's records into a single `AcademicWork`. |
| `IngestAudit` / `IngestAuditEntry` | Traceable per-record decisions. |
| `summarizeIngestAudit()` | Aggregates one outcome's audit into the four progress counters. |
| `IngestAuditCounts` | `mergedWorkIdentities`, `mergedVersionRecords`, `retainedWorkVersions`, `suspectedDuplicateRecords`, each with one meaning. |

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the retrieval or workflow consumer that renders deduplicated works into model-visible context; this library contributes no prompt or schema of its own.

#### KV Cache effect

No direct invalidation; the consumer owns record ordering and serialization into prompts.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No durability** — the index is in-memory; a caller that needs persistence serializes it. The durable mapping record and merge-audit fields await a separate accepted design.
- **Fuzzy matches are only flagged** — a title/author/year collision is reported as `suspected_duplicate`, never auto-merged; each record remains available under a separate work identity.
- **`firstPublicDate` is lexicographic** — the earliest available ISO string wins; mixed year/day precision is compared as text rather than parsed.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No companion is published. This pure library owns no event stream or mutable runtime data; the index is an immutable value passed in and out, and focused unit tests pin dedup, merge, and canonical-selection behavior.
