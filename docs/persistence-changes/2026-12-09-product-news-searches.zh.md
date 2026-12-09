---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-09-product-news-searches

[English](2026-12-09-product-news-searches.md) | 中文

## 概述

产品调查检查点可记录针对产品和各个获批问题发出的 Bing 新闻请求。每条记录包含查询词、对应问题和请求结果。成功的请求可记录解析出的条目数和接纳的不同原文链接数。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-09-product-news-searches
baseline: false
changes:
  - root: "event:product/checkpoint-v1"
    previous: "2026-12-03-product-feed-observability"
    after: "3be9c98c07f69ab85d4c3d7a177973bc6946ac6690490611135dee08314a6949"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

newsSearches 字段为可选。当前读取器可以恢复早期检查点，其中的新闻请求数量未知。旧版检查点读取器会忽略新增的发现记录。执行带有 newsSearchPhrases 的计划，需要支持该字段的计划解析器。早期解析器会在启动搜索前拒绝这类计划。

<a id="verification"></a>
## 验证

发现流程测试覆盖多题共享查询、型号筛选、原文链接去重、请求失败和跳过请求。调查流程测试验证恢复检查点后会接续已完成的搜索。

<a id="dev-note"></a>
## 开发备注

无。
