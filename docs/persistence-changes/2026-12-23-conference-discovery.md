---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-23-conference-discovery

English | [中文](2026-12-23-conference-discovery.zh.md)

## Summary

Conference investigations can save links to session materials, page retrieval attempts and search results by channel in checkpoints and page records.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-23-conference-discovery
baseline: false
changes:
  - root: "event:product/checkpoint-v1"
    previous: "2026-12-22-product-review-sources"
    after: "0188fa1fdee434b859655d4f3200cb619374d5252f5e9006f29fd332bc467e07"
    decision: same-version
  - root: "event:product/pages-v1"
    previous: "2026-12-02-web-reading-materials"
    after: "41e01e53338fbf7d462f62d90e5bbd63a1c4e5a73581738eafc7e47692094f11"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

All added fields are optional. Readers can resume older runs without conference links or retry details. Earlier readers can ignore these fields and still use the saved pages and summaries. They cannot restore the extra navigation and retry details.

<a id="verification"></a>
## Verification

Compare the checkpoint and page schemas with their preceding records. The conference navigation, retry and WWDC24 tests exercise material discovery and page retrieval.

<a id="dev-note"></a>
## Dev Note

None.
