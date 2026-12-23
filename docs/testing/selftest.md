# SELFTEST —— 自动验收记录

最近一次本地全量验收结果（mirador **4.2.0** + 错误页按钮图标修复）。测试方法和模块夹具说明见
[`agent-guide.md`](agent-guide.md)、[`../../tests/README.md`](../../tests/README.md) 与
[`../../tests/fixtures/README.md`](../../tests/fixtures/README.md)。本次报告见
[`reports/2026-12-24-empty-action-icons.md`](reports/2026-12-24-empty-action-icons.md)。

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-24 |
| 分支 / commit | `fix/empty-state-action-icons` @ `4532960` |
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
- 模块 feature 测试：16 个模块，**PASS=2631 FAIL=0**（344.0s；layout 增加 1 项错误页图标断言）。
- 文档链接、CSS/JS 基线、typecheck、fmt、clippy、代码规模门禁（与基线一致）、TTY Trust 11 项、
  源码页性能 4 项预算、artifact 冒烟 7 项全部通过。
- 全量命令输出：`ALL LOCAL CHECKS PASSED`（exit 0）；摘要
  [`docs/testing/evidence/2026-12-24/empty-action-icons/full-run-summary.txt`](evidence/2026-12-24/empty-action-icons/full-run-summary.txt)。

## 本轮改动

- `web/src/styles/app.css`：`.empty-state:not([data-empty-kind])` 的两条图标规则（1132、2521 行）由后代选择器收窄为 `> .icon`，不再命中操作按钮内的图标；3496 行同款规则此前已正确收窄。
- `tests/features/layout.test.mjs`：新增断言，错误页「返回上一页/返回首页」图标必须 18px、颜色与按钮文字一致、无下边距。
- 背景：`353214a`（#228）给错误页加了带图标的按钮，触发了 `310f2a0`（#133）遗留的 48px 灰色图标规则。
