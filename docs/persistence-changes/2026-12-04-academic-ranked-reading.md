---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-04-academic-ranked-reading

English | [中文](2026-12-04-academic-ranked-reading.zh.md)

## Summary

Academic candidate judgments can attach verified question-level support grades and reading checkpoints can retain the remaining full-text handoffs for replacements.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-04-academic-ranked-reading
baseline: false
changes:
  - root: "event:academic/background-run-state"
    previous: "2026-11-30-academic-fixed-reading-list"
    after: "c878820112459c37a8053a4adc94d78506ad78848eb6edae019d56b11aeb5ea4"
    decision: same-version
  - root: "event:academic/candidate-review-selection-v1"
    previous: "2026-10-21-academic-u0-events"
    after: "0ca185d6140dfe972fd9db9486a246a7818d84059807c182d467b94621dd2c3d"
    decision: same-version
  - root: "event:academic/candidate-semantic-review-verified-v1"
    previous: "2026-10-30-academic-publication-dates"
    after: "1d0f6efa272607b01dd30b9fd2ec677ae4b728418349514a8001b0ab766f0f4b"
    decision: same-version
  - root: "event:academic/recovery-checkpoint"
    previous: "2026-11-27-academic-reviewed-summaries"
    after: "81f79844a0f180ed9155421620aa9a9e654042130c934ced8a52e56df12e724d"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The current reader accepts previously stored abstract judgments and checkpoints without a reserve. An older reader can display original outcomes but cannot interpret the new graded review payload as a legacy judgment or continue the new reserve. Fixed-list resume uses only committed decisions and available handoffs. The projection rebuilds from events after its state-version change.

<a id="verification"></a>
## Verification

Focused keyless candidate review, fixed reading list, checkpoint recovery, and academic research projection tests exercise old judgments, grounded directions, full-text replacement, and target-aware progress.

<a id="dev-note"></a>
## Dev Note

None.
