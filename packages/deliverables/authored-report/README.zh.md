---
description: "将研究报告中的角标和原图关联到本轮保存的来源。"
kind: "package-library"
---

# @deepseek-ai/dsh-authored-report

[English](README.md) | 中文

## 概述

学术与产品写作流程使用本库校验完整的静态 HTML 并生成对应的 Markdown。调用方提供本轮的论文或网页清单及原图。

## 目录

- [使用本包](#use-this-package)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

将来源清单和写作回调传给 `writeAuthoredHtml`。它绑定句末角标、合并参考文献、清理 HTML，并为无效引用请求替换对应片段。`inspectAuthoredHtml` 可离线校验已保存的回复。学术流程绑定具体摘录，在保存时读取选用的原图。

网页报告可提供原网页中具名的延伸阅读入口。写作模型在报告中选用的入口在 HTML 和 Markdown 中保留捕获的网址和阅读状态。正文中的 `[P3]` 等编号指向材料原文。如果包住编号的外部链接指向另一页，写作模型会收到原段落和双方可核对的材料，并修订该处引用。文末按来源去重，列出文字和配图实际引用的来源。

启用 `bindEvidence` 的流程可通过 `validatePassages` 核对每段引用的来源编号及其用途。校验返回的原因会随整篇修订请求交给写作模型，修订后的文档也须通过同一校验。

<a id="model-experience"></a>
## 模型体验

### 撰写和修订报告

#### 模型看到的内容

调用方把本轮证据和写作要求交给 `writeAuthoredHtml`。局部修订提供出错片段、校验原因、相邻正文及各片段可用的证据和原图编号。

#### Token 影响

程序按片段引用、邻文及涉及的来源选取材料。模型只需返回出错片段的替换内容。

#### KV 缓存影响

局部修订省略完整参考报告和无关材料。后续写作提示中无需加入已渲染的 HTML、图片字节和 Markdown。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- 程序检查来源身份及静态标记。论文审核和综合写作环节负责判断原文是否支持具体解读。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护上下文</summary>

各调查流程自行管理证据准入、写作样稿和出版信息。

</details>
