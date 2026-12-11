---
description: "Find computing publications in DBLP and match their edition identifiers to publisher abstracts and full-text locations."
kind: "package-reference"
---

# @deepseek-ai/dsh-academic-source-dblp

English | [中文](README.zh.md)

## Summary

DBLP contributes computing publications to the academic discovery pool for each approved query. Its bibliography spans journals and conference series across computing disciplines. The research workflow owns selection and downloads.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount this plugin with the [academic source service](../source/README.md) and include `dblp` in its discovery provider list. The provider sends the approved search terms to the public [DBLP publication search API](https://dblp.org/faq/13501473.html). The caller controls the result limit up to the API maximum of 1,000 hits. DBLP indexes bibliographic terms rather than paper bodies.

<a id="understand-the-implementation"></a>
## Understand the implementation

DBLP provides titles, authors, publication years, venues and edition identifiers. The [provider](src/provider.ts) matches publisher-deposited abstracts and full-text locations to the returned DOIs using the Crossref works API. If an abstract is missing, it also checks Semantic Scholar for the exact DOI or arXiv identifier. The two optional lookups share a seven-second deadline and preserve DBLP records on failure. Publication year carries year precision; the first public date remains unknown.

<a id="model-experience"></a>
## Model Experience

### Academic discovery

#### What the model sees

The research workflow selects which records reach paper screening. A matched abstract is available in `metadata.abstract` alongside the bibliographic fields.

#### Token effect

Provider requests and DOI lookups consume no model tokens.

#### KV Cache effect

The workflow owns the prompts and their cache behavior.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- DBLP coverage depends on the index and the search terms. The provider excludes edited volumes from the paper pool.
- Some editions have only bibliographic links. Publisher access controls can limit reading even when a full-text location is registered. Acquisition checks whether it can read the document.

<a id="dev-note"></a>
### Dev Note

The [provider tests](tests/provider.spec.ts) cover DOI and arXiv matching, missing abstracts, throttling and cancellation.
