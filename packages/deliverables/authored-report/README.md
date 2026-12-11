---
description: "Bind the citations and original images in an authored research report to its captured sources."
kind: "package-library"
---

# @deepseek-ai/dsh-authored-report

English | [中文](README.zh.md)

## Summary

The academic and product writers use this library to validate a complete static HTML document and derive its Markdown. The caller supplies the current catalog of papers or web pages and original images.

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Pass the catalog and the writing callback to `writeAuthoredHtml`. It resolves sentence citations, groups bibliography entries, sanitizes static markup and requests fragment replacements for invalid references. `inspectAuthoredHtml` checks a saved reply locally. Academic callers bind exact passage IDs and supply the selected original bytes when saving.

Web reports can supply named reading links found in a captured page. When the writer places a reading link in the report, its observed address and reading status appear in both HTML and Markdown. Bracketed material IDs such as `[P3]` link to the original source. If an enclosing external link points elsewhere, the writer receives the affected passage and the available material for both references to resolve the conflict. The bibliography lists each source cited by text or figures once.

With `bindEvidence`, a workflow can supply `validatePassages` to check the cited source IDs and the role of each passage. A diagnostic requests a revised document with the reason. The same check applies after repairs.

## Model Experience

### Writing and correcting a report

#### What the model sees

The caller supplies its evidence and writing instructions to `writeAuthoredHtml`. A local repair contains the rejected fragments, validation reasons, adjacent text and the evidence and original image identifiers available for each edit.

#### Token effect

A correction selects evidence cited by the fragment, nearby citations and relevant material for each named source. Only replacements for those fragments need to be returned.

#### KV Cache effect

Local repairs omit the complete reference document and unrelated material. Rendered HTML, image bytes and Markdown stay out of subsequent writing prompts.

## Known Limitations and Deferred Work

- Validation checks source identities and permitted static markup. Paper review and synthesis determine whether a passage supports an interpretation.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers</summary>

Keep domain-specific evidence admission, style examples and publication metadata in the owning workflow.

</details>
