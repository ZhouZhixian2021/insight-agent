---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-30-academic-fixed-reading-list

English | [中文](2026-11-30-academic-fixed-reading-list.zh.md)

## Summary

Academic background snapshots can identify a fixed paper reading list. The investigation viewer displays the saved selection without an adaptive question-coverage or stop panel.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-30-academic-fixed-reading-list
baseline: false
changes:
  - root: "event:academic/background-run-q6-update"
    previous: "2026-11-27-academic-reviewed-summaries"
    after: "24b7276cac2e4422fa001a7a30771f962e4842fadfe02581493ec6cbd733c329"
    decision: same-version
  - root: "event:academic/background-run-state"
    previous: "2026-11-30-academic-authored-html"
    after: "8c55d630700b3276e78f5029f0c9b6ac4dca9ff9fbd17418b06da6f64cbd2da6"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The optional fixedReadingList field is written only for the fixed strategy. Older snapshots omit it and keep their adaptive presentation. Older readers can ignore it and read their existing section types, rounds and decisions. Recovery uses the decision committed with the list.

<a id="verification"></a>
## Verification

Offline research-controller fixtures covered a twelve-paper list, two failed acquisitions and resuming nine outstanding papers. The Q6 client test rendered the fixed-list selection without question coverage or adaptive-stop diagnostics.

<a id="dev-note"></a>
## Dev Note

None.
