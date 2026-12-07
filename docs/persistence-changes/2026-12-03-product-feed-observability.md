---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-03-product-feed-observability

English | [中文](2026-12-03-product-feed-observability.zh.md)

## Summary

Adds optional official-site and Bing News RSS attempt diagnostics plus per-query web-search source and fresh-URL counts to product investigation checkpoints.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-03-product-feed-observability
baseline: false
changes:
  - root: "event:product/checkpoint-v1"
    previous: "2026-12-01-product-source-funnel"
    after: "2873d004c33720020bcf8f9b279b1fddfba23d3a90d9ad4094fc7aed05528eda"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing checkpoints may omit feedAttempts and the new search-attempt fields. New records retain provider outcome text, per-channel returned counts, and fresh URL counts for diagnosis only; candidate selection, evidence, and settlement readers keep their previous behavior. Readers that ignore the optional fields remain compatible.

<a id="verification"></a>
## Verification

Focused discovery and multi-search tests cover repeated results from distinct queries and provider outcomes: 69 tests passed. Build and documentation checks are run after recording the new schema.

<a id="dev-note"></a>
## Dev Note

None.
