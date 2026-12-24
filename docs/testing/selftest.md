# SELFTEST —— 自动验收记录

最近一次本地全量验收结果（mirador **4.2.0** + #233 格式化兼容性、失败弹窗、超长单行与压缩包提示整改）。测试方法和模块夹具说明见
[`agent-guide.md`](agent-guide.md)、[`../../tests/README.md`](../../tests/README.md) 与
[`../../tests/fixtures/README.md`](../../tests/fixtures/README.md)。本次报告见
[`reports/2026-12-24-format-feedback.md`](reports/2026-12-24-format-feedback.md)。

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-24 |
| 分支 / commit | `fix/233-format-and-archive-feedback` @ `0e8afd3` |
| 平台 | macOS 27.2.1 arm64 |
| Rust / Node | rustc 1.96.0 (ac68faa20 2026-05-25) / Node v22.22.3 |
| 浏览器 | Chrome 159.0.8154.113（headless） |
| 被测二进制 | `target/release/mirador`（`mirador 4.2.0`） |

## 命令与结果

```bash
bash tests/run-all.sh
```

- `cargo test`：**403 passed** = 240 单元 + 4 `archive_folder_zip` + 13 `archive_special_entries` + 5
  `directory_empty` + 1 golden + 2 `plugin_formats` + 138 `render_compat`。
- 模块 feature 测试：16 个模块，**PASS=2672 FAIL=0**（266.7s）；source 415、plugins 145、archives 611、limits 52。
- 文档链接（857 checked）、CSS 基线（12 stylesheets，Chromium 111+）、JS 基线、typecheck、fmt、clippy、
  代码规模门禁（生产文件 140 个 / 测试文件 42 个 / 生产函数 1840 个；**超限文件 0 项、超限函数 0 项**）、
  TTY Trust 11 项、源码页性能 4 项预算、artifact 冒烟 7 项全部通过。
- 全量命令输出：`ALL LOCAL CHECKS PASSED`（exit 0）；摘要
  [`docs/testing/evidence/2026-12-24/format-feedback/full-run-summary.txt`](evidence/2026-12-24/format-feedback/full-run-summary.txt)。

## 本轮改动（#233）

- 系统工具：rustfmt edition 先 2024、失败回退 2021；tombi 固定 `TOMBI_OFFLINE=true`；格式化子进程
  stdin 写入失败时仍读取 stderr 并按类型分类，不把原始报错交给用户。
- 格式化失败从 toast 改为 M3 弹窗：标题、原因、建议、`保留原文` / `使用保守排版` / `设置工具路径`
  （含 `mirador settings-link <运行码>` 命令）；接口 422 改为结构化 JSON。
- 超长单行源码：>4096 字符行自动软换行，高亮后行块包裹、gutter 高度同步、`#L<n>` 定位按真实行高计算。
- 压缩包提醒从顶部通栏改为 island-head 右上角标记 + 合并气泡（hover/focus/点击、计数、无 JS 原生 details）；
  压缩包错误按类型改为正式标题/说明/建议（分卷/损坏/不支持/超限/路径不安全）。
- 新增/更新 `tests/features/{source,plugins,archives,limits}.test.mjs`、Rust 单测与夹具说明；
  证据 `docs/testing/evidence/2026-12-24/format-feedback/`。
