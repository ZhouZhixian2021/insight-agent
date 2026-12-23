---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-16-product-official-search

English | [中文](2026-12-16-product-official-search.zh.md)

## Summary

Product discovery records optional manufacturer search details on each query. The final source record joins its selections to successful reads and report citations.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-16-product-official-search
baseline: false
changes:
  - root: "event:product/checkpoint-v1"
    previous: "2026-12-09-product-news-searches"
    after: "55ebe9405401e1e822d899bb1ac0c9b23852c4db37651eff13fee4b5feca3a4a"
    decision: same-version
  - root: "event:product/source-funnel-v1"
    previous: "2026-12-01-product-source-funnel"
    after: "392b59283d05d49c620382ca4cabdd34a68bbab49465b3079de3dd03a9ff4c65"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Previously saved checkpoints and source counts have no manufacturer detail. Readers skip the missing detail, and existing readers can ignore the new optional fields. Page IDs refer to the existing candidate list. Official searches do not spend evidence-gap retries.

<a id="verification"></a>
## Verification

The focused official discovery tests passed for deduplicated queries, scoped destinations and failures. The source funnel and investigation suites passed for both historical records and new per-query citation counts.

<a id="dev-note"></a>
## Dev Note

None.
