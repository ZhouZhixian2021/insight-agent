---
description: "跨 USENIX 会议检索论文，获取出版方托管的全文地址。"
kind: "package-reference"
---

# @deepseek-ai/dsh-academic-source-usenix

[English](README.md) | 中文

## 概述

为学术洞察提供 USENIX 会议论文。每组获批查询都检索出版方的[跨会议论文目录](https://www.usenix.org/publications/proceedings)。

## 目录

- [使用](#use-this-package)
- [实现说明](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用

与 `@deepseek-ai/dsh-academic-source` 一起加载此插件，在该服务的 `searchProviders` 中加入 `usenix`。保留论文页提供的作者、会议、发表年和学术摘要。全文获取使用出版方标识的论文 PDF 链接。首次公开日期另行判断。

| 设置 | 默认值 | 含义 |
|---|---:|---|
| `maxResults` | 12 | 每次查询最多核对的首页条目数，还受调用方数量要求约束 |
| `detailConcurrency` | 3 | 此实例同时请求的论文元数据页数 |
| `timeoutMs` | 20000 | 一组词获取目录与元数据的总时间，单位为毫秒 |
| `maxCachedRecords` | 1000 | 实例可保留的近期论文元数据和 PDF 地址数量 |

<a id="understand-the-implementation"></a>
## 实现说明

<details>
<summary>实现细节</summary>

[目录解析器](src/parse.ts)从标题列取得论文链接，读取学术引用信息，识别出版方指定的论文 PDF。[数据源](src/provider.ts)在多组检索词间共用并行额度，缓存近期取到的元数据。

</details>

<a id="model-experience"></a>
## 模型体验

### 学术元数据

#### 模型看到的内容

研究流程可以将规范化的出版信息和 `metadata.abstract` 中的摘要交给选文模型。

#### Token 影响

此来源不调用模型。入选的元数据可能增加调用方的模型输入量。

#### KV 缓存影响

此来源不构造提示词，也不改变缓存键。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- USENIX 收录其出版的计算机领域文献。每组查询检查目录首页。部分元数据请求失败时保留成功的论文，标记结果不完整。
- 缺少正式论文元数据或论文集标记的条目不纳入。PDF 地址缺失或缓存被淘汰时需要重新发现。

<a id="dev-note"></a>
### 开发备注

[提供方测试](tests/provider.spec.ts)覆盖目录检索、出版方 PDF 地址复用、部分元数据获取失败和取消请求。
