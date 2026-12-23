# SELFTEST —— 自动验收记录

最近一次本地全量验收结果（mirador **4.2.0** + Trust/局域网暴露后果说明 #162）。测试方法和模块夹具说明见
[`agent-guide.md`](agent-guide.md)、[`../../tests/README.md`](../../tests/README.md) 与
[`../../tests/fixtures/README.md`](../../tests/fixtures/README.md)。本次报告见
[`reports/2026-12-23-trust-host-warnings.md`](reports/2026-12-23-trust-host-warnings.md)。

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-23 |
| 分支 / commit | `fix/trust-host-warnings` @ `59e3858` + 工作树改动 |
| 平台 | macOS 27.2.1 arm64 |
| Rust / Node | rustc 1.96.0 (ac68faa20 2026-05-25) / Node v22.22.3 |
| 浏览器 | Chrome for Testing 159.0.8154.112（headless） |
| 被测二进制 | `target/release/mirador`（`mirador 4.2.0`） |

## 命令与结果

```bash
bash tests/run-all.sh
```

- `cargo test`：**402 passed** = 239 单元 + 4 `archive_folder_zip` + 13 `archive_special_entries` + 5
  `directory_empty` + 1 golden + 2 `plugin_formats` + 138 `render_compat`。
- 模块 feature 测试：16 个模块，**PASS=2636 FAIL=0**（404.9s）：`archives` 596、`baseline` 3、`directory` 83、
  `encoding` 9、`export` 156、`html` 107、`layout` 298、`limits` 52、`markdown` 20、`media` 25、
  `navigation` 15、`plugins` 137、`search` 77、`security` 27、`settings` 628、`source` 403。
- 文档链接（**866 checked**）、CSS 基线（3 stylesheets，Chromium 111+）、JS 基线（target chrome111 / API baseline 111+）、
  typecheck、fmt、clippy、代码规模门禁（生产文件 92 个 / 测试文件 41 个 / 生产函数 1659 个；超限文件 11 项、
  超限函数 24 项，与基线一致）、TTY Trust 11 项、源码页性能 4 项预算（100 KB 101ms、1 MB 77ms、10 MB 155ms、
  1 MB Rust 143ms；预算 1500/1500/3000/1500ms）、artifact 冒烟 7 项全部通过。
- 全量命令输出：`ALL LOCAL CHECKS PASSED`（exit 0）；摘要
  [`docs/testing/evidence/2026-12-23/trust-host-warnings/full-run-summary.txt`](evidence/2026-12-23/trust-host-warnings/full-run-summary.txt)。
- 截图证据：设置页 Trust/监听范围说明、install 指南 `--host` 与 Trust 段、TTY 询问文本、CLI 帮助，见
  [`trust-host-warnings/`](evidence/2026-12-23/trust-host-warnings/)（`settings-trust-note.png`、`settings-host-note.png`、
  `install-host-warning.png`、`install-trust-section.png`、`tty-prompt.txt`、`cli-help.txt`）。

## 本轮改动（#162）

- 启动 TTY Trust 询问前置一行后果说明：信任允许该目录 HTML 在主站点无 CSP、以同源脚本运行（可读全站数据）。
- CLI `--trust` / `--host` 帮助、设置页 Trust 与监听范围字段说明、`README.md`、`docs/guides/install.md` 补齐
  「信任 = 允许 HTML 同源脚本」与「`0.0.0.0` 无认证、整个 root 对局域网可读（第二 origin 镜像含隐藏文件与 .git）」。
- 行为不变：不新增认证，不改 Trust/CSP/第二 origin 实现；`docs/reference/features.md` 的 F-03/F-07 行同步描述。
- 新增断言：`trust::tests::trust_prompt_explains_same_origin_html_consequence`、`trust-tty.sh` 的 TTY 后果说明检查、
  `tests/features/security.test.mjs` 的 CLI 帮助与设置页文案检查（security 21 → 27 项）。
