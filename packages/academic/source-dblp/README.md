# @deepseek-ai/dsh-academic-source-dblp

English | [中文](README.zh.md)

## Summary

DBLP contributes computing publications to the academic discovery pool for each approved query. Its bibliography spans journals and conference series across computing disciplines. The research workflow owns selection and downloads.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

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

The research workflow selects which bibliographic metadata and abstracts reach paper screening.

#### Token effect

Provider requests and DOI lookups consume no model tokens.

#### KV Cache effect

The workflow owns the prompts and their cache behavior.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

Coverage depends on DBLP's index and the supplied terms. Edition links without a recognized full-text route remain bibliographic references. Registered locations can require publisher access; actual readability is checked during acquisition. Publication search can return edited volumes; the provider excludes those from the paper pool.
