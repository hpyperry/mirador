# SELFTEST —— 自动验收记录

最近一次本地全量验收结果（mirador **4.2.0** + #232 设置页 `?` 帮助按钮样式回归修复）。测试方法和模块夹具说明见
[`agent-guide.md`](agent-guide.md)、[`../../tests/README.md`](../../tests/README.md) 与
[`../../tests/fixtures/README.md`](../../tests/fixtures/README.md)。本次报告见
[`reports/2026-12-24-field-help-trigger.md`](reports/2026-12-24-field-help-trigger.md)。

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-24 |
| 分支 / commit | `fix/232-field-help-trigger` @ `d9bb1cb` |
| 平台 | macOS 27.2.1 arm64 |
| Rust / Node | rustc 1.96.0 (ac68faa20 2026-05-25) / Node v22.22.3 |
| 浏览器 | Chrome 159.0.8154.113（headless） |
| 被测二进制 | `target/release/mirador`（`mirador 4.2.0`） |

## 命令与结果

```bash
bash tests/run-all.sh
```

- `cargo test`：**402 passed** = 239 单元 + 4 `archive_folder_zip` + 13 `archive_special_entries` + 5
  `directory_empty` + 1 golden + 2 `plugin_formats` + 138 `render_compat`。
- 模块 feature 测试：16 个模块，**PASS=2639 FAIL=0**（348.1s）；其中 settings 630 项。
- 文档链接（857 checked）、CSS 基线（11 stylesheets，Chromium 111+）、JS 基线、typecheck、fmt、clippy、
  代码规模门禁（生产文件 140 个 / 测试文件 42 个 / 生产函数 1821 个；**超限文件 0 项、超限函数 0 项**，
  `tests/code-size-baseline.json` 为空）、TTY Trust 11 项、源码页性能 4 项预算、artifact 冒烟 7 项全部通过。
- 全量命令输出：`ALL LOCAL CHECKS PASSED`（exit 0）；摘要
  [`docs/testing/evidence/2026-12-24/field-help-trigger/full-run-summary.txt`](evidence/2026-12-24/field-help-trigger/full-run-summary.txt)。

## 本轮改动（#232）

- `web/src/styles/loading.css` 删掉被截断残留的 `.field-help-trigger {` 选择器；声明体前的
  选择器补回 `web/src/styles/settings-help.css`，恢复 22×22 圆形 `?` 按钮。
- `tests/check-css-baseline.mjs` 新增逐文件花括号配平 / 顶层裸声明检查（用旧 CSS 反证会拦住）。
- `tests/features/settings.test.mjs` 新增桌面计算样式与窄屏 28×28 的回归断言。
- 证据：`docs/testing/evidence/2026-12-24/field-help-trigger/{before,after}.png`。
