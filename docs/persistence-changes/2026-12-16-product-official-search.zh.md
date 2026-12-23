---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-16-product-official-search

[English](2026-12-16-product-official-search.md) | 中文

## 概述

产品调查可记录每条官网定向查询的匹配结果和入选页面。来源统计将入选记录与成功读取和报告引用关联。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-16-product-official-search
baseline: false
changes:
  - root: "event:product/checkpoint-v1"
    previous: "2026-12-09-product-news-searches"
    after: "55ebe9405401e1e822d899bb1ac0c9b23852c4db37651eff13fee4b5feca3a4a"
    decision: same-version
  - root: "event:product/source-funnel-v1"
    previous: "2026-12-01-product-source-funnel"
    after: "392b59283d05d49c620382ca4cabdd34a68bbab49465b3079de3dd03a9ff4c65"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

旧检查点和来源统计没有官网查询明细，读取时跳过缺省字段。旧版读取程序可忽略新增的可选字段。页面标识沿用候选列表，官网搜索不占用证据补搜次数。

<a id="verification"></a>
## 验证

官网检索测试覆盖查询合并、域名和路径筛选、请求失败。来源统计与调查测试通过，覆盖历史记录和新增的逐条引用计数。

<a id="dev-note"></a>
## 开发备注

无。
