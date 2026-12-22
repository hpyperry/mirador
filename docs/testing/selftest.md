# SELFTEST —— 自动验收记录

最近一次本地全量验收结果（mirador **4.1.0** 反馈批次，release #212 收口中）。测试方法和模块夹具说明见
[`agent-guide.md`](agent-guide.md)、[`../../tests/README.md`](../../tests/README.md) 与
[`../../tests/fixtures/README.md`](../../tests/fixtures/README.md)。本批完整报告见
[`reports/2026-12-22-4.1.0-feedback.md`](reports/2026-12-22-4.1.0-feedback.md)。

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-22 |
| 分支 / commit | `docs/4.1.0-feedback-qa`（被测代码 `d4db1ba`；#197–#210 已合入，QA 只改 `docs/testing`） |
| 平台 | macOS arm64 |
| Rust / Node | rustc 1.96.0 / Node v22.22.3 |
| 浏览器 | Chrome for Testing 159.0.8154.112（headless） |
| 被测二进制 | `/tmp/mirador-410-integration/target/release/mirador`（`mirador 4.0.0`，含全部反馈修复；版本号待 release #212 收口） |

## 命令与结果

```bash
bash tests/run-all.sh
```

- `cargo test`：**380 passed** = 224 单元 + 4 `archive_folder_zip` + 6 `archive_special_entries` + 5
  `directory_empty` + 1 golden + 2 `plugin_formats` + 138 `render_compat`。
- 模块 feature 测试：16 个模块，**PASS=1791 FAIL=0**（69.6s）：`archives` 231、`baseline` 3、`directory` 54、
  `encoding` 9、`export` 154、`html` 20、`layout` 134、`limits` 51、`markdown` 20、`media` 18、
  `navigation` 15、`plugins` 129、`search` 73、`security` 21、`settings` 516、`source` 343。
- 文档链接（625 checked）、CSS 基线（3 stylesheets，Chromium 111+）、JS 基线、typecheck、fmt、clippy、
  代码规模门禁（生产文件 87 个 / 测试文件 41 个 / 生产函数 1496 个；超限文件 9 项、超限函数 22 项，与基线一致）、
  TTY Trust 10 项、源码页性能 4 项预算（100 KB 152ms、1 MB 85ms、10 MB 154ms、1 MB Rust 105ms；预算
  1500/1500/3000/1500ms）、artifact 冒烟 7 项全部通过。
- 全量命令输出：`ALL LOCAL CHECKS PASSED`（exit 0）；日志 `/tmp/run-all-wave3.log`，摘要
  [`docs/testing/evidence/2026-12-22/qa-feedback/full-run-summary.txt`](evidence/2026-12-22/qa-feedback/full-run-summary.txt)。
- 全量后集成 QA：`docs/testing/evidence/2026-12-22/qa-feedback/capture.mjs` 用集成二进制 + 真实 headless Chrome
  重跑搜索/分批、设置实际端口与根目录编辑、格式化内容保持、嵌套压缩包、`instances` TTY/`--json`，
  **PASS=59 FAIL=0**；新增 19 张 PNG 与 7 份 `instances` 文本，证据索引见
  [`qa-feedback/README.md`](evidence/2026-12-22/qa-feedback/README.md) 与
  [`instances/README.md`](evidence/2026-12-22/instances/README.md)（复用 `table-layout/`、`archive-and-empty/`、`loading/`）。
- PR CI：截至本记录未 push/未开 PR，无 CI 结果；由 lead 在 4.1.0 release 收口时补三 OS CI。

## 本轮（4.1.0 反馈批次，#197–#210）改动

- **搜索（#198）**：文件夹名 → 文件 basename → 内容排序；完整未截断才显示精确总数，分批/cursor/单文件截断显示
  「已显示 …」与 `5+ 条结果`；高亮文件夹名、basename、路径段与片段（JS 追加同样处理）；继续搜索文案在上、
  按钮居中、窄屏保留文字；`dir` 范围优先保持。
- **实例与设置（#197 / #199 / #200）**：`mirador instances` 宽/中/窄 TTY 表格与摘要、截断 + `--json` 完整值、
  未启动与已启动两种状态；设置页端口使用启动实际值（主端口回退 + 自动 HTML/设置页端口）；根目录字段可编辑，
  只保存写 profile 并展示「当前运行 / 已保存待重启」。
- **格式化（#205）**：统一内容保持门（注释、URL、引号、分号、块标量、token 逐字一致），修复 properties 长
  注释 URL 折行、YAML 单双引号归一化与末尾多余空行；失败时保留原文。
- **压缩包与空态（#201 / #202 / #203 / #208）**：链接/设备条目安全跳过并统计提示；压缩包虚拟目录文件夹行
  打包下载（prepare/token、跨目录校验）；真实/过滤/根空态重做与返回入口；嵌套压缩包逐层按需进入与
  `archive-max-depth`（默认 2、1–5），深度提示、面包屑、相对链接/图片、边界 404、每层预算沿用。
- **插件/高亮/上限（#206 / #207）**：`.xsd` 按 XML 高亮、`.dtd`/`.bat`/`.cmd` 语言标签与无内置格式化器说明；
  压缩包/搜索/文件夹 zip/格式化资源上限接入 CLI、Profile 与设置页（数值+单位校验、0/非法拒绝、保存并重启生效）。
- **体验（#204 / #209）**：Markdown 表格短列保宽与横向滚动、主页面/单文件导出/离线包打印不裁列、目录表头
  hover 状态层；统一 loading 遮罩（搜索/解压/预览/格式化/文件夹 zip/导出），格式化骨架色块移除。
- **元数据（#210）**：项目协议更换 MITNC-1.0（LICENSE/README/Cargo/npm 元数据，无 UI/行为变更）。
- **验收与观察**：本批报告与证据见 `docs/testing/reports/2026-12-22-4.1.0-feedback.md` 与
  `docs/testing/evidence/2026-12-22/{qa-feedback,instances,table-layout,archive-and-empty,loading}/`。唯一观察为
  TTY `COLUMNS=60` 提示文案自动换行时中文逗号落在行首（非阻断、宽度与信息均合规）。
