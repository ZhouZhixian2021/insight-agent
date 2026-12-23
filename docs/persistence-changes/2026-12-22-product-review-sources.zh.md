---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-22-product-review-sources

[English](2026-12-22-product-review-sources.md) | 中文

## 概述

产品调查可记录从评测目录和以往公开引文中选出的页面，来源汇总记录这些网页的读取数和引用数。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-22-product-review-sources
baseline: false
changes:
  - root: "event:product/checkpoint-v1"
    previous: "2026-12-16-product-official-search"
    after: "683a2b84151743f70b4b6e1137ddd14f4d96d8836016e0daa40919abe1164bfb"
    decision: same-version
  - root: "event:product/source-funnel-v1"
    previous: "2026-12-16-product-official-search"
    after: "ce227c170dbf865a7efb8d3c03f3ac550bcc6e592ea185bcad92a029f2d754b3"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

旧检查点没有历史索引记录、评测入口和订阅源入选页编号。读取时跳过缺失字段。新增渠道名称仅说明发现途径，旧版按已知渠道名称比较，候选网址单独保留。本地网址索引可从已完成的会话重建。

<a id="verification"></a>
## 验证

评测发现和来源统计测试覆盖了来源重合、接口失败、无历史索引和重复引用。历史索引测试核对了作用域隔离及原文重新读取失败的处理。

<a id="dev-note"></a>
## 开发备注

无。
