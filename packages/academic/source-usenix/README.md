---
description: "Find academic papers across USENIX conferences and resolve publisher-hosted full text."
kind: "package-reference"
---

# @deepseek-ai/dsh-academic-source-usenix

English | [中文](README.zh.md)

## Summary

Adds USENIX conference publications to Academic Insight paper discovery. Every approved query searches the publisher's cross-conference [Papers directory](https://www.usenix.org/publications/proceedings).

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Mount the plugin alongside `@deepseek-ai/dsh-academic-source` and include `usenix` in its `searchProviders`. Each result retains the authors, venue, publication year and scholarly abstract when supplied. Only the publisher's paper PDF links go to full-text retrieval. A paper's publication year does not establish its first public release.

| Setting | Default | Meaning |
|---|---:|---|
| `maxResults` | 12 | Maximum first-page records to inspect per query, additionally bounded by the caller |
| `detailConcurrency` | 3 | Concurrent detail requests across this instance |
| `timeoutMs` | 20000 | Total directory and metadata time for a query |
| `maxCachedRecords` | 1000 | Recent paper records and PDF locations retained by this instance |

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals</summary>

[The directory parser](src/parse.ts) extracts the paper column, reads scholarly citation metadata, and accepts publisher-designated paper PDFs. [The provider](src/provider.ts) shares a concurrency limit and recent metadata cache across queries.

</details>

<a id="model-experience"></a>
## Model Experience

### Scholarly metadata

#### What the model sees

The research workflow can supply normalized publication metadata and `metadata.abstract` to its candidate screener.

#### Token effect

The provider makes no model calls. Selected metadata can increase the consuming workflow's input.

#### KV Cache effect

The provider does not construct prompts or change cache keys.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- USENIX covers its own computing publications. Searches inspect the first results page. A partial metadata failure marks surviving results as truncated.
- Papers without confirmed bibliographic metadata or proceedings indicators are omitted. Missing or evicted PDF locations require rediscovery.

<a id="dev-note"></a>
### Dev Note

The [provider tests](tests/provider.spec.ts) cover directory queries, reuse of publisher PDF locations, partial metadata failures and cancellation.
