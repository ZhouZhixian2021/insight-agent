---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-09-product-news-searches

English | [中文](2026-12-09-product-news-searches.zh.md)

## Summary

Product investigation checkpoints can record the product-wide and per-question Bing News requests. Each entry identifies the query, its approved questions and the outcome. Successful requests can record the number of parsed items and the number of distinct publisher links accepted.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-09-product-news-searches
baseline: false
changes:
  - root: "event:product/checkpoint-v1"
    previous: "2026-12-03-product-feed-observability"
    after: "3be9c98c07f69ab85d4c3d7a177973bc6946ac6690490611135dee08314a6949"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The newsSearches field is optional. Current readers can resume earlier checkpoints with unknown news request counts. Older checkpoint readers ignore the added discovery metadata. To execute a plan containing newsSearchPhrases, the plan parser must support that field. Earlier parsers reject such a plan before starting discovery.

<a id="verification"></a>
## Verification

The discovery tests cover shared queries, model screening, duplicate publisher links, failed feeds and skipped requests. The investigation tests resume a checkpoint without repeating completed searches.

<a id="dev-note"></a>
## Dev Note

None.
