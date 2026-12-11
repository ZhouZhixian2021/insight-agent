---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-02-web-reading-materials

English | [中文](2026-12-02-web-reading-materials.zh.md)

## Summary

Captured web pages keep links to original papers, code, datasets, official sites and other documents. First-round page readings can record a destination and reading purpose. A followed page identifies its referring candidates and retains its own snapshot and reviewed summary. Page image observations can record a review against the original.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-02-web-reading-materials
baseline: false
changes:
  - root: "event:product/checkpoint-v1"
    previous: "2026-12-01-product-page-figures"
    after: "24bfda38278b5d0083f107ba81fe43748ececde2749c75db4bd00bb934626d9a"
    decision: same-version
  - root: "event:product/page-image-observation-v1"
    previous: "2026-12-01-product-page-figures"
    after: "aa64c596ea1817f4601acbc87531c00a98857ba1eea3cc51af7a47fb593f512d"
    decision: same-version
  - root: "event:product/pages-v1"
    previous: "2026-11-06-product-investigation-events"
    after: "f7946d377a8a9d576cab92fcded1be82e490cd22027a8a81353a4da8c1e68e73"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The link catalog, reading choices, referrers and image-review marker are optional. Historical captures may recover visible links from saved text. An absent reading choice supplies no authorization to follow a link. Older page and checkpoint readers can process followed pages as ordinary candidates and ignore the new links to referring pages. Earlier image observations still need review against the originals on resume. Saved report files remain readable.

<a id="verification"></a>
## Verification

Focused tests in page-content.spec.ts and extraction-model.spec.ts exercise document links on ordinary hosts, navigation and asset exclusions, observed-ID selection, duplicate and invented choices, link-only readings and one-hop termination. Image-review and HTML export tests cover checked observations, local corrections and offline reports. An offline TAAC replay recovered its paper, overview PDF and competition homepage from saved text.

<a id="dev-note"></a>
## Dev Note

None.
