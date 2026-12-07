---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-01-product-source-funnel

[English](2026-12-01-product-source-funnel.md) | 中文

## 概述

在产品调查检查点的结构化来源尝试中，增加可选的 GitHub 逐条解析决定，同时保留原有的来源诊断与结算漏斗。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-01-product-source-funnel
baseline: false
changes:
  - root: "event:product/checkpoint-v1"
    previous: "2026-12-02-web-reading-materials"
    after: "cf6ed82400b1a5daa512ec996480d3a4b714eeed1ee6e0784c89f060bff787df"
    decision: same-version
  - root: "event:product/source-funnel-v1"
    previous: null
    after: "d569b9ee9ff4dbd4b5e2bffe0145207e21e94cd2ffc1ed2e57a34e792e2a304d"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

旧检查点缺少 githubParse 仍可读取。新检查点保留原有的入选链接和计数；githubParse 只用于诊断。忽略该可选字段的读取方仍使用原有的搜索、报告与结算记录。现有判别字段和必填字段均未改变。

<a id="verification"></a>
## 验证

技术来源定向检查和来源 TypeScript 编译通过；固定 GitHub 返回样本确认链接结果不变且逐条解析决定被记录。原有发现、计划、审核和漏斗检查仍属于本记录。

<a id="dev-note"></a>
## 开发备注

无。
