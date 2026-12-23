# Insight Agent

[English](README.md) | 中文

**[Windows 使用说明 · 从下载到生成第一份报告](docs/user/guide/insight.zh.md)**

Insight Agent 支持产品洞察、技术洞察、会议洞察和论文精读。选择「Insight / 洞察」，提出研究问题并确认计划后，就能在会话中跟踪调查进度、核对原文并下载报告。

## DeepSeek Harness

本项目基于 DeepSeek Harness 构建，网页上可能会显示这个框架的名称。

DeepSeek Harness（`dsh`）是由 [DeepSeek AI](https://deepseek.com) 开发的开源 agent harness（智能体框架）。

它构建于**一切皆插件**的架构之上，由 [Cordis](https://github.com/cordiverse/cordis) 驱动，其设计参见论文 [_A Programming Paradigm for Spatiotemporal Composability_](https://arxiv.org/abs/2608.25512)。

文档：[https://deepseek-harness.github.io/deepseek-harness/](https://deepseek-harness.github.io/deepseek-harness/)

## 开发者预览

DeepSeek Harness 处于 _开发者预览_ 阶段，正在快速迭代。**未来将出现破坏兼容性的变更。**

运行本项目前，请阅读[安全说明](SAFETY.zh.md)。

<a id="run"></a>

## 运行

Windows 用户请按[使用说明](docs/user/guide/insight.zh.md)完成首次安装和模型配置。已安装时，在原项目目录中运行 `pnpm run insight:web`。

<a id="run-from-source"></a>

### 从源码运行

已准备好 [Node.js、Git 和 pnpm](docs/development.zh.md) 的用户可以从本仓库构建。

```sh
git clone https://github.com/ZhouZhixian2021/insight-agent.git
cd insight-agent
pnpm install
pnpm run build:artifacts
```

Windows 上运行 `pnpm run insight:web`，默认使用 `http://localhost:3080` 和项目内的 `.dsh-runtime` 数据目录。其他平台可用 `pnpm dsh web` 启动。两条命令都使用已构建的文件。请固定使用同一种启动方式，方便找回原来的会话。

### 上游 DeepSeek Harness 的 npm 入口

`npx @deepseek-ai/dsh web` 启动上游发布的通用 Web UI。要使用本仓库的「Insight / 洞察」，请按上面的步骤启动。通用界面操作见 [Web UI 指南](docs/user/guide/index.zh.md)。

## 社区与支持

- 通过 [GitHub Discussions](https://github.com/deepseek-ai/deepseek-harness/discussions) 提交反馈或 bug 报告。
- 为你的插件仓库添加 [`dsh-plugin`](https://github.com/topics/dsh-plugin) 话题，便于被发现。
- 欢迎加入 DeepSeek Harness 企微群！扫描下方二维码填写入群问卷，小助手会定期发送入群邀请。

<table>
  <thead>
    <tr>
      <th align="center">入群问卷</th>
      <th align="center">微信公众号</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td align="center"><a href="https://trtgsjkv6r.feishu.cn/share/base/form/shrcnIt5twSVdLGD52KJBckGCgg"><img src="https://cdn.deepseek.com/harness/readme/community-wecom-survey.png" alt="DeepSeek Harness 入群问卷二维码" width="180" height="180"></a></td>
      <td align="center"><img src="https://cdn.deepseek.com/harness/readme/community-wechat-official-account.png" alt="DeepSeek Harness 团队微信公众号二维码" width="180" height="180"></td>
    </tr>
  </tbody>
</table>

## 参与贡献

参见 [CONTRIBUTING.md](CONTRIBUTING.zh.md)。

## 开发

请先阅读[开发指南](docs/development.zh.md)与[架构文档](docs/architecture.zh.md)。

`pnpm run dev:web` 会在一个终端里完成构建、启动，并在源码修改时重建 client bundle；`make help` 列出 Web 与 Desktop 对应的 Make target。完整表格见开发指南的「应用命令」一节。

面向 agent：请遵循 [AGENTS.md](AGENTS.md)。

## 引用

```bibtex
@misc{deepseek-harness2026,
  title={DeepSeek Harness: Everything is a Plugin},
  author={DeepSeek-AI},
  year={2026},
  publisher={GitHub},
  howpublished={\url{https://github.com/deepseek-ai/deepseek-harness}},
}
```

## 许可证

[MIT](LICENSE)

第三方依赖及其许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
