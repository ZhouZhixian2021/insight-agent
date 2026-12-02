---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-01-product-page-figures

English | [中文](2026-12-01-product-page-figures.zh.md)

## Summary

Stores original article images, page-local figure observations and the ordered native attachments sent with full-page reading requests.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-01-product-page-figures
baseline: false
changes:
  - root: "event:product/checkpoint-v1"
    previous: "2026-11-26-topic-relevance-review"
    after: "70a4901a49e8613040ddce096e75e59f75a0866275e237c32d5631ebeac2be85"
    decision: same-version
  - root: "event:product/image-reading-v1"
    previous: "2026-11-20-product-image-readings"
    after: "abb497feff53b1f80652caf3e3ec5abdea66cf54a516fdb2403baca28f80d9f6"
    decision: same-version
  - root: "event:product/page-image-asset-v1"
    previous: null
    after: "57473c6fb250e83d969781ba7959a81f3905c9b3bad99890a1be6b5eae351f99"
    decision: same-version
  - root: "event:product/page-image-observation-v1"
    previous: null
    after: "24fe265ff96da24b091992c72c5c0391795025c9730fd6099fd8dafd62509f49"
    decision: same-version
  - root: "event:product/page-summary-request-v1"
    previous: "2026-11-23-product-page-summary-review"
    after: "2b75ef9f4c04d957bb911e0d192a46ffb3bd88f50cf3d117a9c9adde1ebd8234"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing checkpoints and standalone image readings retain their source URLs and remain readable. New captures record candidate identities for redirected pages. Requests without image blocks replay as text. The two new required event types identify runs whose recovery and offline images depend on the joint reading records. Older readers reject an unknown required event before resuming it.

<a id="verification"></a>
## Verification

The product workflow visual-material regression exercises joint requests, per-image failures, request replay and offline original embedding. The page-content regression verifies capture ownership.

<a id="dev-note"></a>
## Dev Note

None.
