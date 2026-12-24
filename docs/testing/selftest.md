# SELFTEST —— 自动验收记录

最近一次本地全量验收结果（mirador **4.2.0** + #234 全站文案与设置页收尾，含 #232、#233 的前置改动与 #238 的 CI 调整）。测试方法和模块夹具说明见
[`agent-guide.md`](agent-guide.md)、[`../../tests/README.md`](../../tests/README.md) 与
[`../../tests/fixtures/README.md`](../../tests/fixtures/README.md)。本次报告见
[`reports/2026-12-24-copy-audit.md`](reports/2026-12-24-copy-audit.md)。

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-24（全量完成于 2026-12-25 00:13） |
| 分支 / commit | `fix/234-settings-copy` @ `3055655` |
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
- 模块 feature 测试：16 个模块，**PASS=2686 FAIL=0**（471.9s）；settings 641、plugins 145、archives 611、search 77、limits 52、export 156、source 415、layout 299。
- 文档链接（901 checked）、CSS 基线（12 stylesheets，Chromium 111+）、JS 基线、typecheck、fmt、clippy、
  代码规模门禁（生产文件 144 个 / 测试文件 43 个 / 生产函数 1864 个；**超限文件 0 项、超限函数 0 项**）、
  TTY Trust 11 项、源码页性能 4 项预算、artifact 冒烟 7 项全部通过。
- 全量命令输出：`ALL LOCAL CHECKS PASSED`（exit 0）；摘要
  [`docs/testing/evidence/2026-12-24/copy-audit/full-run-summary.txt`](evidence/2026-12-24/copy-audit/full-run-summary.txt)。

## 本轮改动（#234）

- 设置帮助、插件描述、校验错误、设置链接失效、导出与格式化失败提示统一为短句；删掉大量重复的
  「保存后重启生效」「0 不表示不限制」「核心能力不可关闭」，字段下方只保留必要的上下文。
- 「配置位置」改为「实例信息」卡；「运行状态」只在存在待重启差异时出现相应区域；端口与根目录支持复制；
  移除 Profile / `settings.toml` 状态、未保存空栏与重复脚注。
- 主站实例信息弹层改成右对齐的普通文字值并去掉底色；删除只有一档的「风格 Material 3」分组；
  格式化失败与导出确认弹窗统一图标、标题、副标题和按钮。
- 未信任页、空态、搜索空态/继续搜索、压缩包链接/深度提示和 HTML 独立端口回退文案收敛；
  同步 `.github/workflows/ci.yml` 的 PR CI：移除 `macos-15` 矩阵（#238），macOS 发布构建保留。
- 按当前界面更新了 Rust 单测与 JS feature 断言，并同步功能矩阵、手册、现行 ADR 与夹具说明。
  证据 `docs/testing/evidence/2026-12-24/copy-audit/`。

## 未纳入本轮

- #235 命令行实例运维、#237 搜索分页尚未实现。
