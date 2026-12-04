---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-04-academic-compact-checkpoints

[English](2026-12-04-academic-compact-checkpoints.md) | 中文

## 概述

学术调查保存一份完整的恢复基线，后续检查点引用这份基线。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

当前版本可从旧版全量检查点恢复。每条新记录都需要对应的基线，并保留备选排序、已安排论文和已结算结果。旧版读取器在遇到无法识别的必读记录时拒绝继续。

<a id="verification"></a>
## 验证

固定阅读名单与恢复测试覆盖旧检查点、递补后的恢复，以及基线缺失或错误时拒绝恢复。离线回放逐一比较了一次中断运行全部六个检查点的恢复结果。

<a id="dev-note"></a>
## 开发备注

无。
