---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-26-topic-relevance-review

English | [中文](2026-11-26-topic-relevance-review.zh.md)

## Summary

Adds optional topic-neutral metadata relevance judgments to discovery checkpoints and records each model request and response before page acquisition.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-26-topic-relevance-review
baseline: false
changes:
  - root: "event:product/checkpoint-v1"
    previous: "2026-11-26-topic-source-observations"
    after: "cf7c60b15995aec0a6401cabcec231afa784e43f870b0d7b8260770cc863f83f"
    decision: same-version
  - root: "event:product/topic-review-request-v1"
    previous: null
    after: "2129e03108a9ea61e324b3dd63015cba8ae0ccb54b8f8f434cf534843df16d3a"
    decision: same-version
  - root: "event:product/topic-review-result-v1"
    previous: null
    after: "7df867d01e024740b8c7a380fd10519468bb0c7481fbe4865f0c51f0b481c79d"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing checkpoints omit the optional review list and remain readable. Historical sessions contain no topic-review events. New event types are independently identified; readers that do not consume them may ignore them. Model failure falls back to the prior lexical screen, and saved candidate identities remain unchanged.

<a id="verification"></a>
## Verification

Focused discovery and topic-review tests passed; build:artifacts and build:check passed.

<a id="dev-note"></a>
## Dev Note

None.
