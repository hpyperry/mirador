# SELFTEST —— 自动验收记录

最近一次本地全量验收结果（mirador **4.2.0**，`feat/settings-save-feedback-and-global-trust` @
`7a59d43` + 本轮未提交改动）：**设置开关文案精简、格式化器状态标签移除与加载场景白名单**。
测试方法和模块夹具说明见 [`agent-guide.md`](agent-guide.md)、
[`../../tests/README.md`](../../tests/README.md) 与
[`../../tests/fixtures/README.md`](../../tests/fixtures/README.md)。本次报告见
[`reports/2026-12-26-settings-switch-and-loading.md`](reports/2026-12-26-settings-switch-and-loading.md)。

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-26 |
| 分支 / commit | `feat/settings-save-feedback-and-global-trust` @ `7a59d43` + 本轮未提交改动 |
| 平台 | macOS 27.2.1 arm64 |
| Rust / Node | rustc 1.96.0 (ac68faa20 2026-05-25) / Node v22.22.3 |
| 浏览器 | Chrome 159.0.8154.113（headless） |
| 被测二进制 | `target/release/mirador`（`mirador 4.2.0`） |

## 命令与结果

```bash
bash tests/run-all.sh
```

- `cargo test`：**402 passed**（238 单元 + 4 `archive_folder_zip` + 13 `archive_special_entries` +
  5 `directory_empty` + 1 golden + 2 `plugin_formats` + 139 `render_compat`）。
- 模块 feature 测试：16 个模块，**PASS=2229 FAIL=0**；settings 162、plugins 146、limits 57、
  archives 614、search 77、export 156、source 415、layout 310、security 30。
- 文档链接（1004 项）、CSS 基线、JS 基线、typecheck、fmt、clippy、代码规模门禁（生产文件 145 个 /
  测试文件 45 个 / 生产函数 1879 个；超限 0 项）、TTY Trust 11 项、源码页性能 4 项预算、
  artifact 冒烟 7 项全部通过；`ALL LOCAL CHECKS PASSED`（exit 0）。
- 全量摘要：[`evidence/2026-12-26/settings-switch-and-loading/full-run-summary.txt`](evidence/2026-12-26/settings-switch-and-loading/full-run-summary.txt)。
- 全量后视觉验收：Chrome 159 headless 1440 宽打开实例设置页与全局设置页，截图并录制直接下载
  无加载遮罩的 GIF；证据与说明见
  [`evidence/2026-12-26/settings-switch-and-loading/README.md`](evidence/2026-12-26/settings-switch-and-loading/README.md)。

## 本轮改动

- 实例设置页插件开关去掉可见「启用 / 未启用」文字；仍保留开关和可访问名称。
- 格式化器卡片去掉「已生效 / 未生效 / 已禁用」状态标签；开关关闭只由开关表达，不可用时下方
  的失败原因提示继续显示。
- 整页加载动画改成服务端场景白名单：服务端只在预览、解压、普通页面、搜索等入口输出
  `data-loading-scene`，前端不再按 URL 后缀猜场景；直接下载文件不进入加载流程。压缩包内导航
  继续用解压场景；场景判断跳过 FIFO 等非普通文件，避免目录渲染时阻塞。
- 全局设置页补回 Trust 脚本执行后果说明（帮助气泡）；此前移到全局页时遗漏。
- 其它全量门禁修复：导航函数参数整理、clippy 警告清理、代码规模门禁拆分，
  以及检查脚本跳过已删除但尚未暂存的已跟踪路径。
- 布局修复：`hidden` 元素此前会被组件自己的 `display` 规则重新显示；无 TOC 页的
  隐藏 `toc-rail` 因此变成网格第二行，把主岛高度压到内容高度。基础 CSS 改为
  `[hidden] { display: none !important; }`，让 `hidden` 语义统一生效。
- CLI 帮助范围：服务器选项只属于 `run`；`instances` 仅 `--json`，`settings-link`
  仅 `--global`，无关参数会由 clap 拒绝，不再出现在子命令帮助里。
