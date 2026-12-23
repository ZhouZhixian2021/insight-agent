---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-23-conference-discovery

[English](2026-12-23-conference-discovery.md) | 中文

## 概述

会议洞察可以在检查点和页面记录中保存场次资料链接、页面读取尝试和各渠道的搜索结果。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-23-conference-discovery
baseline: false
changes:
  - root: "event:product/checkpoint-v1"
    previous: "2026-12-22-product-review-sources"
    after: "0188fa1fdee434b859655d4f3200cb619374d5252f5e9006f29fd332bc467e07"
    decision: same-version
  - root: "event:product/pages-v1"
    previous: "2026-12-02-web-reading-materials"
    after: "41e01e53338fbf7d462f62d90e5bbd63a1c4e5a73581738eafc7e47692094f11"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

新增字段均为可选项。旧记录缺少会议链接或重试详情时，读取端仍可恢复调查。旧版读取端可以忽略这些字段，继续使用已保存的页面和摘要，但无法恢复新增的导航和重试详情。

<a id="verification"></a>
## 验证

对比检查点和页面结构与各自的前一份记录。会议导航、重试和 WWDC24 测试覆盖资料发现与页面读取。

<a id="dev-note"></a>
## 开发备注

无。
