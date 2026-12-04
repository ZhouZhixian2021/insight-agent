---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-04-academic-ranked-reading

[English](2026-12-04-academic-ranked-reading.md) | 中文

## 概述

学术选文可记录有原文依据的逐方向判断，精读检查点可保留递补所需的全文入口。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

当前读取器兼容旧摘要判断和缺少候补的旧检查点。旧版可显示原有逐篇结果，无法按旧审核格式解释新增的逐方向结果或继续处理新候补。恢复时仅使用已提交的决策和可用入口。投影状态版本变化后从事件重建。

<a id="verification"></a>
## 验证

本地运行候选审核、精读名单、检查点恢复和研究进度投影的定向测试，覆盖旧判断、逐方向引文、全文递补和按目标显示进度。

<a id="dev-note"></a>
## 开发备注

无。
