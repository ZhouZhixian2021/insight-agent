---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-30-academic-authored-html

English | [中文](2026-11-30-academic-authored-html.zh.md)

## Summary

Academic report snapshots can include the validated, self-contained document produced by the final writing model.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-30-academic-authored-html
baseline: false
changes:
  - root: "event:academic/background-run-state"
    previous: "2026-11-27-academic-reviewed-summaries"
    after: "366823652afb7f363df33ea085373b62e92e4abe1cfa16985e2426f6f4da0e3e"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The html string is optional. Existing Markdown-only snapshots keep their renderer and download behavior. A new snapshot also retains a Markdown version and the existing evaluation and evidence records.

<a id="verification"></a>
## Verification

The reviewed-paper workflow fixture covers text and original figures. Reopening a stored HTML report returns the captured document.

<a id="dev-note"></a>
## Dev Note

None.
