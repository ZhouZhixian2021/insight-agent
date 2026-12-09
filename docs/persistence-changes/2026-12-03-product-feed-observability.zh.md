---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-03-product-feed-observability

[English](2026-12-03-product-feed-observability.md) | 中文

## 概述

为产品调查检查点增加可选的官网与 Bing News RSS 探测记录，以及逐条网页查询的来源归属和新增网址计数。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-03-product-feed-observability
baseline: false
changes:
  - root: "event:product/checkpoint-v1"
    previous: "2026-12-01-product-source-funnel"
    after: "2873d004c33720020bcf8f9b279b1fddfba23d3a90d9ad4094fc7aed05528eda"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

旧检查点可以没有 feedAttempts 和新增的搜索尝试字段。新记录仅保留搜索服务状态、按来源归属的返回数和新增网址数用于诊断；候选筛选、证据与结算读取逻辑保持原行为。忽略这些可选字段的读取方仍兼容。

<a id="verification"></a>
## 验证

候选发现和多引擎搜索的定向测试覆盖不同查询重复返回同一批结果及搜索服务状态，共 69 项通过。记录新格式后继续执行构建和文档检查。

<a id="dev-note"></a>
## 开发备注

无。
