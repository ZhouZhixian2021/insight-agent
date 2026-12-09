---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-01-product-source-funnel

English | [中文](2026-12-01-product-source-funnel.zh.md)

## Summary

Adds optional per-item GitHub parser decisions to structured-source attempts in product investigation checkpoints, alongside the existing optional source diagnostics and settled source funnel.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-01-product-source-funnel
baseline: false
changes:
  - root: "event:product/checkpoint-v1"
    previous: "2026-12-02-web-reading-materials"
    after: "cf6ed82400b1a5daa512ec996480d3a4b714eeed1ee6e0784c89f060bff787df"
    decision: same-version
  - root: "event:product/source-funnel-v1"
    previous: null
    after: "d569b9ee9ff4dbd4b5e2bffe0145207e21e94cd2ffc1ed2e57a34e792e2a304d"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Old checkpoints omit githubParse and remain readable. New checkpoints preserve the existing selected links and counts; githubParse is diagnostic only. Readers that ignore this optional field still use the existing search, report and settlement records. No existing discriminator or required field changes.

<a id="verification"></a>
## Verification

The focused topic-source tests and source TypeScript build passed; a fixed GitHub result fixture confirms the links are unchanged and each parser decision is recorded. The original source discovery, planning, review and funnel checks remain part of the existing record.

<a id="dev-note"></a>
## Dev Note

None.
