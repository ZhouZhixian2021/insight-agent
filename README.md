# Insight Agent

English | [中文](README.zh.md)

**[Windows user guide · From download to your first report](docs/user/guide/insight.md)**

Insight Agent investigates products, technologies, and conferences and reviews papers in full. Choose **Insight / 洞察**, ask a research question, and approve the plan. Follow progress, check the sources, and download the report in the same session.

## DeepSeek Harness

Insight Agent builds on DeepSeek Harness. You may see the framework name in the browser.

DeepSeek Harness (`dsh`) is an open-source agent harness developed by [DeepSeek AI](https://deepseek.com).

It is built on an **everything-is-a-plugin** architecture and powered by [Cordis](https://github.com/cordiverse/cordis), whose design is described in [_A Programming Paradigm for Spatiotemporal Composability_](https://arxiv.org/abs/2608.25512).

Documentation: [https://deepseek-harness.github.io/deepseek-harness/](https://deepseek-harness.github.io/deepseek-harness/)

## Developer preview

DeepSeek Harness is in _developer preview_ and iterating rapidly. **THERE WILL BE COMPATIBILITY-BREAKING CHANGES.**

Review the [safety notice](SAFETY.md) before running the project.

## Run

On Windows, follow the [user guide](docs/user/guide/insight.md) for first-time installation and model setup. After setup, run `pnpm run insight:web` in the original project folder.

### Run from source

With [Node.js, Git, and pnpm](docs/development.md) installed, build from this repository.

```sh
git clone https://github.com/ZhouZhixian2021/insight-agent.git
cd insight-agent
pnpm install
pnpm run build:artifacts
```

On Windows, run `pnpm run insight:web`. It defaults to `http://localhost:3080` and stores data in the project’s `.dsh-runtime` folder. On other platforms, run `pnpm dsh web`. Both commands use the built files. Use the same launcher each time to find your existing sessions.

### Upstream DeepSeek Harness on npm

`npx @deepseek-ai/dsh web` starts the general Web UI published upstream. Follow the steps above for this repository’s **Insight / 洞察** mode. See the [Web UI guide](docs/user/guide/index.md) for general usage.

## Community and support

- Submit feedback or bug reports through [GitHub Discussions](https://github.com/deepseek-ai/deepseek-harness/discussions).
- Add the [`dsh-plugin`](https://github.com/topics/dsh-plugin) topic to your plugin repository for discoverability.
- Join <a href="https://discord.gg/4MrtZUhpxg">DeepSeek Harness Discord community</a>.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Development

Start with the [development guide](docs/development.md) and [architecture documentation](docs/architecture.md).

`pnpm run dev:web` builds, serves, and rebuilds client bundles on source edits in one terminal, and `make help` lists the matching Make targets for Web and Desktop; the guide's application commands section owns the full table.

For agents, follow [AGENTS.md](AGENTS.md).

## Citation

```bibtex
@misc{deepseek-harness2026,
  title={DeepSeek Harness: Everything is a Plugin},
  author={DeepSeek-AI},
  year={2026},
  publisher={GitHub},
  howpublished={\url{https://github.com/deepseek-ai/deepseek-harness}},
}
```

## License

[MIT](LICENSE)

Third-party dependencies and their licenses are disclosed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
