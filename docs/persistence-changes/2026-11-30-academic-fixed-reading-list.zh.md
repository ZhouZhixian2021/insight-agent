---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-30-academic-fixed-reading-list

[English](2026-11-30-academic-fixed-reading-list.md) | 中文

## 概述

学术调查的后台快照可以标明固定选文名单。调查界面按该标识显示已保存的选文记录。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

固定名单任务可以写入可选字段 fixedReadingList。旧快照缺省时继续使用原来的自适应视图。旧读取器可忽略该字段，继续读取已有结构的轮次、决策和分区。任务恢复以选文时保存的决策为准。

<a id="verification"></a>
## 验证

离线用例验证了固定 12 篇、2 篇获取失败、恢复后只处理剩余 9 篇。界面用例验证固定名单调查显示选文记录并隐藏逐题覆盖和动态停止面板。

<a id="dev-note"></a>
## 开发备注

无。
