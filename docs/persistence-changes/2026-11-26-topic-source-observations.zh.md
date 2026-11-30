---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-26-topic-source-observations

[English](2026-11-26-topic-source-observations.md) | 中文

## 概述

在产品调查发现检查点中新增可选的结构化来源扫描计数和获接纳链接元数据。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-26-topic-source-observations
baseline: false
changes:
  - root: "event:product/checkpoint-v1"
    previous: "2026-11-24-product-paragraph-review-repair"
    after: "2646a85c234caf83bed87d9033892523467511934823c79c4539f633180b55be"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

旧检查点缺少这些字段仍可读取。恢复流程沿用已保存的发现结果，不要求扫描数据；新检查点保留数据供诊断。新增字段不改变候选页或网页身份。

<a id="verification"></a>
## 验证

来源与工作流针对性测试通过（110 项）；build:artifacts 和 build:check 通过。

<a id="dev-note"></a>
## 开发备注

无。
