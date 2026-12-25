# SELFTEST —— 自动验收记录

最近一次本地全量验收结果（mirador **4.2.0**，main @ `56d1126` 之后的空目录空态「统一靠上」修复 #241）。测试方法和模块夹具说明见
[`agent-guide.md`](agent-guide.md)、[`../../tests/README.md`](../../tests/README.md) 与
[`../../tests/fixtures/README.md`](../../tests/fixtures/README.md)。本次报告见
[`reports/2026-12-25-empty-state-top-align.md`](reports/2026-12-25-empty-state-top-align.md)。

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-25（全量 20:22–20:29 CST） |
| 分支 / commit | `fix/241-empty-state-top-align`（基于 main @ `56d1126`） |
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
- 模块 feature 测试：16 个模块，**PASS=2686 FAIL=0**（326.3s）；settings 641（含 TTY）、plugins 145、archives 611、search 77、limits 52、export 156、source 415、layout 299。
- 文档链接（全量 970 checked；补齐报告与证据后复查 1003 checked 通过）、CSS 基线（12 stylesheets，Chromium 111+）、JS 基线、typecheck、fmt、clippy、
  代码规模门禁（生产文件 144 个 / 测试文件 43 个 / 生产函数 1864 个；**超限文件 0 项、超限函数 0 项**，基线仍为空豁免）、
  TTY Trust 11 项、源码页性能 4 项预算、artifact 冒烟 7 项全部通过。
- 全量命令输出：`ALL LOCAL CHECKS PASSED`（exit 0）；摘要
  [`docs/testing/evidence/2026-12-25/empty-top-align/full-run-summary.txt`](evidence/2026-12-25/empty-top-align/full-run-summary.txt)。
- 全量后浏览器视觉验收：Chrome 159 headless 复测 1440×900 的空目录/深层空/过滤后/安全模式与压缩包内空目录、
  390×844 的手机空态；7 张截图与测量见 [`evidence/2026-12-25/empty-top-align/`](evidence/2026-12-25/empty-top-align/README.md)，
  改前/改后已审核原型见 [`evidence/2026-12-25/empty-top-align-prototype/`](evidence/2026-12-25/empty-top-align-prototype/README.md)。

## 本轮改动（#241）

- 删除桌面（≥721px）目录空态的垂直居中（`content-card--empty` 的 flex / `margin:auto`），目录空态统一从主岛顶部开始：桌面 48px、移动 52px 顶部内边距，与未信任页、404/错误页、搜索空态一致；390 手机端、深浅色、无 JS 不变。
- 压缩包内空目录从“表头以下剩余区域居中”改为紧贴 60px 表头下方（`topGap=60`）；未信任页、错误页、搜索空态、压缩包提示气泡、加密压缩包密码弹窗均未动，未改文案。
- 同步 directory / layout 回归断言（PASS=382 FAIL=0）与 directory 夹具 README、features.md F-140。

## 未纳入本轮

- #235 命令行实例运维、#237 搜索分页尚未实现（#235 已从 #236 验收范围移除）。
