---
description: "在 DBLP 检索计算机领域的出版物，并按版本标识匹配出版方摘要与全文入口。"
kind: "package-reference"
---

# @deepseek-ai/dsh-academic-source-dblp

[English](README.md) | 中文

## 概述

每组获批查询均可从 DBLP 获取计算机领域的论文，覆盖多个研究方向的期刊和会议论文集。研究工作流负责选文和下载。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

配合[学术来源服务](../source/README.zh.md)挂载此插件，并在检索来源列表中设置 `dblp`。提供方将获批搜索词发送至[DBLP 出版物检索接口](https://dblp.org/faq/13501473.html)。调用方指定每组查询的条数，上限采用接口的 1,000 条。DBLP 按书目信息匹配关键词。

<a id="understand-the-implementation"></a>
## 理解实现

DBLP 提供题名、作者、出版年份、刊会和版本标识。[来源适配器](src/provider.ts)通过 Crossref 接口按同一 DOI 补充出版方登记的摘要和全文入口。仍缺少摘要时，按相同的 DOI 或 arXiv 编号查询 Semantic Scholar。两项补充查询共用七秒预算，失败时保留 DBLP 书目。发表时间精确到年，首次公开日期保持未知。

<a id="model-experience"></a>
## 模型体验

### 学术检索

#### 模型看到什么

研究工作流决定哪些记录进入论文初筛。匹配到的摘要存放在 `metadata.abstract` 中，与书目信息一同提供。

#### Token 影响

检索和 DOI 查询不消耗模型 Token。

#### KV 缓存影响

工作流负责构造提示词以及相应的缓存行为。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- 覆盖范围取决于 DBLP 的索引和查询词。提供方会从论文候选中排除整本文集。
- 一些版本只有书目链接。即使已登记全文入口，出版方也可能限制访问。获取文档时会检查全文是否可读。

<a id="dev-note"></a>
### 开发备注

[提供方测试](tests/provider.spec.ts)覆盖 DOI 和 arXiv 编号匹配、摘要缺失、限流及取消请求。
