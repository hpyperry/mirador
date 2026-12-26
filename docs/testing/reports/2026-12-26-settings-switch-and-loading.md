# 设置开关文案精简与加载场景白名单验收报告（2026-12-26）

- 关联：F-07、F-45、F-128、F-134
- 模块夹具：`tests/fixtures/{settings,layout,plugins,security}/README.md`
- 自动测试：`node tests/run-feature.mjs layout`、`plugins`、`search`、`archives`、`security`、`settings`、`source`
- 类型：browser（全量后自动截图/动图对比）

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-26 |
| 分支 / commit | `feat/settings-save-feedback-and-global-trust` @ `7a59d43` + 本轮未提交改动 |
| 平台 | macOS 27.2.1 arm64 |
| Rust / Node / 浏览器 | rustc 1.96.0 / Node v22.22.3 / Chrome 159.0.8154.113 headless |
| 被测根 | `tests/fixtures/settings/root`、`tests/fixtures/layout/root`、`tests/fixtures/plugins/root`；临时配置目录由 harness 创建 |

## 结果

| 编号 | 场景 | 操作 | 预期 | 结果 | 证据 |
|---|---|---|---|---|---|
| F-128 | 实例插件开关文案 | 展开「内容与预览」 | 开关旁没有「启用 / 未启用」文字，只有开关本身 | 通过 | `docs/testing/evidence/2026-12-26/settings-switch-and-loading/instance-content-switches-1440.png` |
| F-128 | 格式化器开关与状态 | 展开「格式化器」 | 不显示「已生效 / 未生效 / 已禁用」；保留开关与帮助 | 通过 | `docs/testing/evidence/2026-12-26/settings-switch-and-loading/instance-formatter-switches-1440.png` |
| F-128 | 不可用格式化器原因 | 临时运行单元配置不存在的 biome 路径并清空 PATH | 下方仍显示「找不到可执行文件」原因；没有状态标签 | 通过 | `docs/testing/evidence/2026-12-26/settings-switch-and-loading/instance-formatter-missing-reason-1440.png` |
| F-134 | 直接下载不显示加载 | 主页真实点击 `unknown.junk` | 链接无 `data-loading-scene`；点击后停在 `/`，无加载遮罩 | 通过 | `docs/testing/evidence/2026-12-26/settings-switch-and-loading/direct-download-no-loading.gif`、`direct-download-trace.json` |
| F-134 | 白名单与场景保留 | layout / search / archives / source 自动断言 | 只对带场景标记的链接/表单延迟显示；未标记链接不启动计时；预览、解压、搜索、格式化/导出场景保留 | 通过 | `layout` PASS=310、`search` 77、`archives` 614、`source` 415 |
| F-45 | 无 TOC 文档主岛高度 | 1440 / 1200px 打开 `no-toc.md`，检查隐藏的 TOC 轨道是否仍占网格行 | `toc-rail` 的 `hidden` 生效（display:none），网格只有一行，主岛和卡片高度等于 shell | 通过 | `docs/testing/evidence/2026-12-26/settings-switch-and-loading/no-toc-main-fills-1440.png` |
| F-07 | Trust 脚本后果提示 | 全局设置页打开 Trust 说明 | 显示「主站点直接执行脚本（无 CSP）」「可读取全站数据」及风险说明 | 通过 | `docs/testing/evidence/2026-12-26/settings-switch-and-loading/global-trust-help-1440.png`；`security` PASS=30 |
| 回归 | FIFO 目录项不阻塞 | security 临时根含 FIFO，加载目录并请求它 | 目录渲染和请求均不打开 FIFO 造成挂起 | 通过 | `security` PASS=30（2026-12-26 复测） |
| CLI | 子命令帮助范围 | `--help`、`instances --help`、`settings-link --help`、`run --help` | `instances` 只列 `--json`；`settings-link` 只列 `--global`；服务器选项只在 `run`；其它子命令传这些参数被拒绝 | 通过 | `docs/testing/evidence/2026-12-26/cli-help-scope/instances-help.png`；CLI 单测 |
| 全量 | 本地全量验收 | `bash tests/run-all.sh` | fmt、clippy、cargo test、16 个 feature 套件、TTY Trust、性能、artifact 冒烟全部通过，`ALL LOCAL CHECKS PASSED` | 通过 | `docs/testing/evidence/2026-12-26/settings-switch-and-loading/full-run-summary.txt` |

最终全量结果：cargo test **402 passed**，feature 16 模块 **PASS=2229 FAIL=0**，
TTY Trust 11 项、源码页性能 4 项、artifact 冒烟 7 项；doc links（1004 项）、CSS/JS 基线、
typecheck、fmt、clippy、代码规模门禁均通过；`ALL LOCAL CHECKS PASSED`（exit 0）。

## 覆盖缺口与结论

- 本机只覆盖 macOS + headless Chrome 159；其它平台交给 CI。移动端和深色主题未针对本轮重新截图，
  由全量 feature 套件中的既有视口/主题断言覆盖。
- 本机命令沙箱禁止打开 `/dev/ptmx`，会让 TTY Trust 用例报“系统没有更多 pty”；本轮最终用允许
  分配 pty 的完整权限执行同一 `bash tests/run-all.sh` 并通过，不是产品问题。
- 本轮通过；设置开关剩余显示只由开关状态表达，直接下载文件不进入加载流程，其它专属加载场景保留。
