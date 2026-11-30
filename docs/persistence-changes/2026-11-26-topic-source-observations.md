---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-26-topic-source-observations

English | [中文](2026-11-26-topic-source-observations.zh.md)

## Summary

Adds optional structured-source scan counts and accepted link metadata to product investigation discovery checkpoints.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-26-topic-source-observations
baseline: false
changes:
  - root: "event:product/checkpoint-v1"
    previous: "2026-11-24-product-paragraph-review-repair"
    after: "2646a85c234caf83bed87d9033892523467511934823c79c4539f633180b55be"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing checkpoints omit these fields and remain readable. Resume uses the saved discovery result and does not require scan data; new checkpoints retain it for diagnosis. The fields do not change candidate or page identities.

<a id="verification"></a>
## Verification

Focused source and workflow tests passed (110 tests); build:artifacts and build:check passed.

<a id="dev-note"></a>
## Dev Note

None.
