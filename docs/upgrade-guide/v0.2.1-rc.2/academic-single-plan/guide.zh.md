---
kind: upgrade-guide
description: "学术洞察改为一次批准研究计划，旧领域勘察执行入口只读取已保存的方向图。"
---

# 学术洞察使用一份研究计划

[English](guide.md) | 中文

## 变更

领域和专题请求都直接生成一份研究计划。批准后开始检索并阅读全文。历史勘察卡和 `getDomainSurvey()` 可以读取已保存的结果。对未执行的旧勘察调用 `runDomainSurvey()` 会返回错误。

## 迁移

1. 使用版本 10 的 `academic-research-brief-json` 提交研究问题及其检索词。查询安排在同一轮，`maximumIncludedWorks` 最多为 12。`stopConditions.maximumElapsedMinutes` 省略或为 `null` 时不限总耗时。
2. 将 `channels` 设为 `["academic"]`，列出获批的学术数据库，将 `verificationProviders` 设为 `[]`，两项网页查询上限设为 `0`。如果旧计划只批准了普通网页搜索，需重新确认一份计划。
3. 批准后可在研究卡中看到论文检索进度。查看已保存的旧图谱使用 `getDomainSurvey()`。
