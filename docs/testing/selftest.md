# SELFTEST —— 自动验收记录

最近一次本地全量验收结果（mirador **4.2.0**，main @ `1737cf4` 的整体回归；含已合入的 #232–#234）。测试方法和模块夹具说明见
[`agent-guide.md`](agent-guide.md)、[`../../tests/README.md`](../../tests/README.md) 与
[`../../tests/fixtures/README.md`](../../tests/fixtures/README.md)。本次报告见
[`reports/2026-12-25-main-regression.md`](reports/2026-12-25-main-regression.md)。

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-25（全量 19:42–19:46 CST） |
| 分支 / commit | `chore/236-main-regression` @ `1737cf4`（main） |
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
- 模块 feature 测试：16 个模块，**PASS=2686 FAIL=0**（235.7s）；settings 641（含 TTY）、plugins 145、archives 611、search 77、limits 52、export 156、source 415、layout 299。
- 文档链接（全量 910 checked；补齐本次报告与证据后复查 950 checked 通过）、CSS 基线（12 stylesheets，Chromium 111+）、JS 基线、typecheck、fmt、clippy、
  代码规模门禁（生产文件 144 个 / 测试文件 43 个 / 生产函数 1864 个；**超限文件 0 项、超限函数 0 项**，基线仍为空豁免）、
  TTY Trust 11 项、源码页性能 4 项预算、artifact 冒烟 7 项全部通过。
- 全量命令输出：`ALL LOCAL CHECKS PASSED`（exit 0）；摘要
  [`docs/testing/evidence/2026-12-25/main-regression/full-run-summary.txt`](evidence/2026-12-25/main-regression/full-run-summary.txt)。
- 全量后浏览器视觉验收：`node tests/visual-walkthrough.mjs` 34 个状态 **PASS=34 FAIL=0**，另补 #232–#234 关键视觉 14 张；
  证据 [`evidence/2026-12-25/main-regression/`](evidence/2026-12-25/main-regression/README.md)。

## 本轮范围（#236 整体回归）

- 按 #236 调整后的范围对当前 main 做整体回归（#235 已从验收范围移除）；没有生产代码、测试断言或夹具改动，只更新报告、证据与 selftest。
- 全量计数与上一轮 4.2.0 基线持平（cargo 403 / feature 2686），无新增豁免；文档链接 910（上轮 901）只增不减。
- 视觉复核：设置页 `?` 触发器/面板、窄屏与无 JS 降级、设置页文案收敛与就地校验、格式化失败弹窗、长行软换行、压缩包提示气泡与分类错误，以及全站 34 状态巡览。

## 未纳入本轮

- #235 命令行实例运维已从 #236 移除（尚未实现）、#237 搜索分页尚未实现。
