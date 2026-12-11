---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-02-web-reading-materials

[English](2026-12-02-web-reading-materials.md) | 中文

## 概述

网页快照保存正文提到的论文、代码、数据集、官网和其他文档入口。首轮逐页阅读可以记录目标网址与跟读目的。跟读页记录提到它的候选页面，并保留自己的快照与审核提要。图片观察可记录是否已经对照原图审核。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-02-web-reading-materials
baseline: false
changes:
  - root: "event:product/checkpoint-v1"
    previous: "2026-12-01-product-page-figures"
    after: "24bfda38278b5d0083f107ba81fe43748ececde2749c75db4bd00bb934626d9a"
    decision: same-version
  - root: "event:product/page-image-observation-v1"
    previous: "2026-12-01-product-page-figures"
    after: "aa64c596ea1817f4601acbc87531c00a98857ba1eea3cc51af7a47fb593f512d"
    decision: same-version
  - root: "event:product/pages-v1"
    previous: "2026-11-06-product-investigation-events"
    after: "f7946d377a8a9d576cab92fcded1be82e490cd22027a8a81353a4da8c1e68e73"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

链接清单、跟读选择、引用该资料的页面以及图片审核标记均为可选。旧快照可从保存的正文恢复仍可识别的入口。缺少跟读选择时，不会据此发起跟读。旧版页面与检查点读取程序可按普通候选处理跟读页，忽略新增的引荐页面链接。恢复网页调查时，旧图片观察仍需对照原图审核。已保存的报告文件仍可阅读。

<a id="verification"></a>
## 验证

page-content.spec.ts 和 extraction-model.spec.ts 定向测试覆盖普通网站文档、导航与静态资源排除、按已观察编号选择、去除重复与虚构目标、仅含线索的提要以及一层跟读。图文审核和报告导出测试覆盖原图核对、局部修订与离线报告。使用 TAAC 检查点离线回放，从已保存的正文找回论文、赛后综述 PDF 和赛事官网。

<a id="dev-note"></a>
## 开发备注

无。
