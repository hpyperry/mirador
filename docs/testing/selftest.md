# SELFTEST —— 自动验收记录

最近一次本地全量验收结果。测试方法和模块夹具说明见 [`agent-guide.md`](agent-guide.md)、[`../../tests/README.md`](../../tests/README.md) 与 [`../../tests/fixtures/README.md`](../../tests/fixtures/README.md)。

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-20 |
| 分支 | `feat/mobile-folded-data` |
| 平台 | macOS arm64 |
| Rust / Node | rustc 1.96.0 / Node v22.22.3 |
| 浏览器 | Google Chrome 159（headless） |

## 命令与结果

```bash
npm --prefix web run typecheck
cargo fmt --all --check
cargo clippy --all-targets -- -D warnings
cargo test
node tests/check-doc-links.mjs
node tests/check-css-baseline.mjs
node tests/check-js-baseline.mjs
node tests/run-feature.mjs
bash tests/trust-tty.sh
node tests/perf-source.mjs
bash tests/smoke-artifact.sh target/release/mirador
```

- `cargo test`：157 单元 + 138 渲染兼容 + 32 golden 语料通过。
- 模块 feature 测试：15 个模块，617 项断言通过（`markdown` 13、`directory` 41、`search` 16、`source` 109、`encoding` 9、`layout` 41、`navigation` 15、`html` 20、`archives` 19、`media` 16、`export` 10、`security` 17、`settings` 179、`plugins` 109、`baseline` 3）。
- 文档链接、CSS/JS 基线、TTY Trust、源码页性能 4 项预算、artifact 冒烟 7 项通过。
- 全量命令：`bash tests/run-all.sh` → `ALL LOCAL CHECKS PASSED`。
- 独立探针复测：`format-probe.mjs` 33 个格式化夹具（含 `Sample.java`）通过；`baseline-probe.mjs --profile=111` 通过；`visual-walkthrough.mjs` 34/34 通过。
- 格式化压力探针（macOS arm64，固定夹具 `tests/tmp-format-stress/`）：PATH/配置路径中有 Biome/Ruff/shfmt/StyLua/Tombi/clang-format 时 5 MB JSON 约 0.7 s、2 MB JS 约 0.4 s、1 MB Markdown 约 0.2 s、2 MB TOML 约 0.5 s、2 MB Java 约 1.3 s；未安装对应工具或外部执行失败时按候选链降级到内置 Prettier，内置也不支持时才保留原文并提示；实测过慢的 Black（2 MB Python 约 72 s）、Google Java Format（2 MB Java 约 4 s）、Taplo（大 TOML 极慢）与 ktfmt（1 MB 约 5.5 s）已移出内置探测白名单。大格式化结果改用分块视图后不再同步高亮/逐行锚点，2 MB JSON 从约 7.2 s 降到约 0.5 s；分块格式化视图恢复可见块懒高亮，长 Rust 格式化后保持语法着色。

## 说明

- 多实例整体回归已由 `settings` 模块覆盖：两个真实实例共享基础配置目录同时运行、独立实例配置目录与运行码、`instances` 列表、`settings-link` 按运行码定位、同一浏览器双标签页设置 Cookie 隔离、全局插件保存版本冲突、Trust 双根目录合并、A 实例重启时 B 实例继续服务和会话保持、重复实例锁与陈旧运行文件清理；设计见 ADR 0050。
- 模块级测试的夹具与断言以 `tests/fixtures/README.md` 与各模块 README 为准；旧日期报告和旧合并探针已移除。
- `format-probe.mjs`、`visual-walkthrough.mjs` 与 `baseline-probe.mjs --profile=109|105` 属于独立/可选验证，按需单独运行，不包含在 `run-all.sh` 中。
