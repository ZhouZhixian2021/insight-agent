---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-30-academic-authored-html

[English](2026-11-30-academic-authored-html.md) | 中文

## 概述

学术报告快照可保存最终写作模型生成并经过校验的独立 HTML 文档。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

html 为可选字段。只有 Markdown 的历史快照继续按原方式展示和下载。新快照同时保留 Markdown、评估及证据记录。

<a id="verification"></a>
## 验证

通过逐篇提要的正文与原图用例检查写作链路。重新打开报告时返回已保存的 HTML。

<a id="dev-note"></a>
## 开发备注

无。
