# SELFTEST —— 自动验收记录

最近一次本地全量验收结果（mirador **4.2.0** + 代码规模门禁清零 #226）。测试方法和模块夹具说明见
[`agent-guide.md`](agent-guide.md)、[`../../tests/README.md`](../../tests/README.md) 与
[`../../tests/fixtures/README.md`](../../tests/fixtures/README.md)。本次报告见
[`reports/2026-12-24-code-size-baseline-cleanup.md`](reports/2026-12-24-code-size-baseline-cleanup.md)。

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-24 |
| 分支 / commit | `chore/code-size-p0-tests` @ `2a835e6` |
| 平台 | macOS 27.2.1 arm64 |
| Rust / Node | rustc 1.96.0 (ac68faa20 2026-05-25) / Node v22.22.3 |
| 浏览器 | Chrome for Testing 159.0.8154.112（headless） |
| 被测二进制 | `target/release/mirador`（`mirador 4.2.0`） |

## 命令与结果

```bash
bash tests/run-all.sh
```

- `cargo test`：**401 passed** = 238 单元 + 4 `archive_folder_zip` + 13 `archive_special_entries` + 5
  `directory_empty` + 1 golden + 2 `plugin_formats` + 138 `render_compat`。
- 模块 feature 测试：16 个模块，**PASS=2630 FAIL=0**（454.5s）。
- 文档链接（863 checked）、CSS 基线（11 stylesheets，Chromium 111+）、JS 基线、typecheck、fmt、clippy、
  代码规模门禁（生产文件 140 个 / 测试文件 42 个 / 生产函数 1821 个；**超限文件 0 项、超限函数 0 项**，
  `tests/code-size-baseline.json` 为空）、TTY Trust 11 项、源码页性能 4 项预算、artifact 冒烟 7 项全部通过。
- 全量命令输出：`ALL LOCAL CHECKS PASSED`（exit 0）；摘要
  [`docs/testing/evidence/2026-12-24/code-size-cleanup/full-run-summary.txt`](evidence/2026-12-24/code-size-cleanup/full-run-summary.txt)。

## 本轮改动（#226）

- Rust 单测从各模块内联迁出（P0，`src/<module>/tests.rs`、`src/server/tests/*.rs`）。
- Rust 生产代码按职责拆分子模块：`server`（tls/mime/dirzip/paths/content/boot/routing）、`settings_ui`
  （process/form/plugins/overrides/page_form/editor/save/save_form）、`archive`、`plugin`、`offline`。
- 前端岛拆分：`settings-help`、`toc`、`nav`、`source`、`cardscroll`、`minimap`、`media`、`export`、`settings`；
  `web/src/styles/app.css` 按层拆为 9 个 CSS 文件并由 `app.ts` 按原顺序导入。
- `tests/features/settings.test.mjs` 拆出运行期场景 helper。
- 最终 `tests/code-size-baseline.json` 为 `{"files": {}, "functions": {}}`，门禁在无豁免下通过。
