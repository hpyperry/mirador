# SELFTEST —— 自动验收记录

最近一次本地全量验收结果（mirador **4.2.0** + 代码规模门禁 P0 单测迁出 #226）。测试方法和模块夹具说明见
[`agent-guide.md`](agent-guide.md)、[`../../tests/README.md`](../../tests/README.md) 与
[`../../tests/fixtures/README.md`](../../tests/fixtures/README.md)。本次报告见
[`reports/2026-12-23-code-size-p0.md`](reports/2026-12-23-code-size-p0.md)。

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-23 |
| 分支 / commit | `chore/code-size-p0-tests` @ `3b80401` + 文档改动 |
| 平台 | macOS 27.2.1 arm64 |
| Rust / Node | rustc 1.96.0 (ac68faa20 2026-05-25) / Node v22.22.3 |
| 浏览器 | Chrome for Testing 159.0.8154.112（headless） |
| 被测二进制 | 工作树 `target/release/mirador`（`mirador 4.2.0`） |

## 命令与结果

```bash
bash tests/run-all.sh
```

- `cargo test`：**401 passed** = 238 单元 + 4 `archive_folder_zip` + 13 `archive_special_entries` + 5
  `directory_empty` + 1 golden + 2 `plugin_formats` + 138 `render_compat`（与迁出前一致）。
- 模块 feature 测试：16 个模块，**PASS=2630 FAIL=0**（172.8s）。
- 文档链接、CSS/JS 基线、typecheck、fmt、clippy、代码规模门禁（生产文件 105 个 / 测试文件 41 个 /
  生产函数 1676 个；超限文件 **10** 项、超限函数 24 项，与收紧后的基线一致）、TTY Trust 11 项、
  源码页性能 4 项预算、artifact 冒烟 7 项全部通过。
- 全量命令输出：`ALL LOCAL CHECKS PASSED`（exit 0）；摘要
  [`docs/testing/evidence/2026-12-23/code-size-p0/full-run-summary.txt`](evidence/2026-12-23/code-size-p0/full-run-summary.txt)。

## 本轮改动（#226 P0）

- `src/server.rs` 的 4682 行内联单测拆为 `src/server/tests.rs`（共享辅助）与 `tests/{archives,archives_nested,browse,content,html_origin,nav_search,security_paths,settings}.rs`。
- `src/archive.rs`、`src/plugin.rs`、`src/offline.rs`、`src/instance.rs` 的单测迁到各自 `<module>/tests.rs` 子模块（`#[cfg(test)] mod tests;`）。
- 行为等价：测试仍通过 `use super::*` 访问私有项，断言未改；`tests/code-size-baseline.json` 由 `--update` 收紧，文件条目 11 → 10（`src/instance.rs` 退出），降低 4 项、移除 1 项，无新增或抬高。
