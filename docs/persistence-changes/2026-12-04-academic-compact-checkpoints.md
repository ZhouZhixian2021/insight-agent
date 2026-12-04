---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-04-academic-compact-checkpoints

English | [中文](2026-12-04-academic-compact-checkpoints.zh.md)

## Summary

Academic research saves a full recovery baseline and references it from subsequent checkpoints.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-04-academic-compact-checkpoints
baseline: false
changes:
  - root: "event:academic/recovery-checkpoint-delta-v1"
    previous: null
    after: "03641fda70188906c157e5032bb62d16c0c6e72d2cf2450b081ea0976815d09f"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Current readers can resume runs with the earlier full checkpoints. Each new update requires its matching baseline and preserves the ranked reserve, pending papers and settled outcomes. Earlier readers reject sessions containing an unrecognized required update before continuing.

<a id="verification"></a>
## Verification

Fixed reading list and recovery tests cover old checkpoints, recovery after a replacement, and refusal when a baseline is missing or mismatched. An offline replay compared recovery at all six checkpoint boundaries of one interrupted run.

<a id="dev-note"></a>
## Dev Note

None.
