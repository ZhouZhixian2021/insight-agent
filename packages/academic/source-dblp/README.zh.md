# @deepseek-ai/dsh-academic-source-dblp

[English](README.md) | 中文

## 概述

每组获批查询均可从 DBLP 获取计算机领域的论文，覆盖多个研究方向的期刊和会议论文集。研究工作流负责选文和下载。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)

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

研究工作流决定哪些书目信息和摘要进入论文初筛。

#### Token 影响

检索和 DOI 查询不消耗模型 Token。

#### KV 缓存影响

工作流负责构造提示词以及相应的缓存行为。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延后工作

覆盖范围取决于 DBLP 已收录的出版物和查询词。未识别出全文入口的版本链接仅供书目查询，已登记的全文位置可能受出版方访问权限限制，实际可读性在获取时检查。检索返回的整本文集会从论文候选中排除。
