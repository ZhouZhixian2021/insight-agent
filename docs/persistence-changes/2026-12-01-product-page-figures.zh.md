---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-01-product-page-figures

[English](2026-12-01-product-page-figures.md) | 中文

## 概述

保存网页原图、同页图片观察，以及随完整正文发送的有序图片附件。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-01-product-page-figures
baseline: false
changes:
  - root: "event:product/checkpoint-v1"
    previous: "2026-11-26-topic-relevance-review"
    after: "70a4901a49e8613040ddce096e75e59f75a0866275e237c32d5631ebeac2be85"
    decision: same-version
  - root: "event:product/image-reading-v1"
    previous: "2026-11-20-product-image-readings"
    after: "abb497feff53b1f80652caf3e3ec5abdea66cf54a516fdb2403baca28f80d9f6"
    decision: same-version
  - root: "event:product/page-image-asset-v1"
    previous: null
    after: "57473c6fb250e83d969781ba7959a81f3905c9b3bad99890a1be6b5eae351f99"
    decision: same-version
  - root: "event:product/page-image-observation-v1"
    previous: null
    after: "24fe265ff96da24b091992c72c5c0391795025c9730fd6099fd8dafd62509f49"
    decision: same-version
  - root: "event:product/page-summary-request-v1"
    previous: "2026-11-23-product-page-summary-review"
    after: "2b75ef9f4c04d957bb911e0d192a46ffb3bd88f50cf3d117a9c9adde1ebd8234"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

既有检查点和单独读图记录沿用来源网址。新抓取记录保存候选页编号，以关联发生跳转的网页。没有图片附件的旧请求继续按文字回放。两个新增的必需事件标记了恢复图文阅读及离线配图所需的数据。旧版读取器遇到未知必需事件时会在恢复前停止。

<a id="verification"></a>
## 验证

产品工作流的 visual-material 用例验证同页图文请求、单图失败、请求回放和离线原图，page-content 用例验证图片的候选页归属。

<a id="dev-note"></a>
## 开发备注

无。
