---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-22-product-review-sources

English | [中文](2026-12-22-product-review-sources.zh.md)

## Summary

Product investigations can record which selected pages came from review indexes and earlier public citations. The source summary records how many of these pages were read and cited.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-22-product-review-sources
baseline: false
changes:
  - root: "event:product/checkpoint-v1"
    previous: "2026-12-16-product-official-search"
    after: "683a2b84151743f70b4b6e1137ddd14f4d96d8836016e0daa40919abe1164bfb"
    decision: same-version
  - root: "event:product/source-funnel-v1"
    previous: "2026-12-16-product-official-search"
    after: "ce227c170dbf865a7efb8d3c03f3ac550bcc6e592ea185bcad92a029f2d754b3"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Older checkpoints lack history, review indexes and selected-page identifiers on feed attempts. Readers skip missing fields. The new feed channel labels describe discovery only. Older readers compare known channel names and retain candidate URLs independently. The local URL index can be rebuilt from completed Sessions.

<a id="verification"></a>
## Verification

The review discovery and source funnel tests cover overlapping sources, a failed API, a missing history index and repeated citations. The history tests check isolation and failed reacquisition.

<a id="dev-note"></a>
## Dev Note

None.
