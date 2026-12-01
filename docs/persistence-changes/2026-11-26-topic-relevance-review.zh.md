---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-26-topic-relevance-review

[English](2026-11-26-topic-relevance-review.md) | 中文

## 概述

在发现检查点中增加可选的通用元数据相关性判断，并在读取网页前记录每次模型请求与响应。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-26-topic-relevance-review
baseline: false
changes:
  - root: "event:product/checkpoint-v1"
    previous: "2026-11-26-topic-source-observations"
    after: "cf7c60b15995aec0a6401cabcec231afa784e43f870b0d7b8260770cc863f83f"
    decision: same-version
  - root: "event:product/topic-review-request-v1"
    previous: null
    after: "2129e03108a9ea61e324b3dd63015cba8ae0ccb54b8f8f434cf534843df16d3a"
    decision: same-version
  - root: "event:product/topic-review-result-v1"
    previous: null
    after: "7df867d01e024740b8c7a380fd10519468bb0c7481fbe4865f0c51f0b481c79d"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

旧检查点缺少可选判断列表，仍可读取。历史会话没有主题审核事件。新事件有独立类型标识，不消费它们的读取方可忽略。模型失败时沿用原词面筛选，已保存的候选身份不变。

<a id="verification"></a>
## 验证

发现流程与主题审核定向测试通过；build:artifacts 和 build:check 通过。

<a id="dev-note"></a>
## 开发备注

无。
