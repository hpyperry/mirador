# 全站文案与设置页收尾 手工验收报告（2026-12-24）

- 关联：Issue #234；前置 #232、#233 已合入本分支；同期 #238 关闭 PR CI 的 macOS 矩阵
- 模块夹具：`tests/fixtures/{settings,search,directory,archives,source,export,limits}/README.md`
- 自动测试：`node tests/run-feature.mjs settings search limits security plugins archives source directory export layout`、`cargo test`、`bash tests/run-all.sh`
- 类型：browser（真实 Chrome + 截图）

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-24（全量完成于 2026-12-25 00:13） |
| 分支 / commit | `fix/234-settings-copy` @ `3055655` |
| 平台 | macOS 27.2.1 arm64 |
| Rust / Node / 浏览器 | rustc 1.96.0 (ac68faa20 2026-05-25) / Node v22.22.3 / Chrome 159.0.8154.113（headless） |
| 被测根 | 各模块夹具的临时副本；截图在 1440×900 下打开最终构建 |

## 结果

| 编号 | 场景 | 操作 | 预期 | 结果 | 证据 |
|---|---|---|---|---|---|
| F-141 | 设置帮助收敛 | 打开设置页并展开各字段的 `?` | 长段和重复的保存/上限说明收敛；默认、建议仍在；无 note 不渲染空段；资源限制边界与保存时机各说一次 | 通过 | `docs/testing/evidence/2026-12-24/copy-audit/03-help-port.png`–`12-plugin-path-help.png`、`18-validation-zero.png` |
| F-126 | 实例信息与运行状态 | 打开临时/持久实例设置页，保存端口或根目录 | 顶部为「实例信息」卡（类型、运行码、Profile、共享配置，可复制路径）；运行状态始终显示当前实际值；仅存在待重启差异时出现「已保存待重启」相关行 | 通过 | `docs/testing/evidence/2026-12-24/copy-audit/40-settings-final.png`；settings-runtime-scenarios 断言 |
| F-141 | 实例信息去底色右对齐 | 打开主站实例信息弹层 | 三个值的文字右边缘对齐；运行码无底色；不显示设置命令或副标题 | 通过 | `docs/testing/evidence/2026-12-24/copy-audit/30-instance-popover-final.png` |
| F-123 | 格式化失败弹窗 | 系统格式化器全部失败 | 标题「格式化未完成」、原因副标题、无旧 hint/尝试次数/设置命令，按钮「确定」「简单格式化」 | 通过 | `docs/testing/evidence/2026-12-24/copy-audit/27-format-failure-unified.png` |
| F-113 | 导出确认弹窗 | 打开含未内嵌内容的单文件 HTML 导出 | 统一图标、标题、副标题、正文与 440px 宽度；无旧「检测到有」长句 | 通过 | `docs/testing/evidence/2026-12-24/copy-audit/28-export-confirm-unified.png`、`29-export-confirm-details-unified.png` |
| F-43/F-99 | 搜索空态与继续搜索 | 分批搜索产生空结果及更多文件 | 空态只说明「暂未找到」，继续搜索区为「这一轮搜索了 N 个文件，还有更多文件未搜索」 | 通过 | `docs/testing/evidence/2026-12-24/copy-audit/37-search-empty.png`、`38-search-more.png` |
| F-83/F-136 | 压缩包提示 | 打开含链接/特殊条目的信任与未信任压缩包 | 文案统一为链接文件、特殊文件及「已在信任模式下处理 N 个链接文件」；不再暴露 Linux tar/unzip/FIFO/宿主路径说法 | 通过 | `docs/testing/evidence/2026-12-24/copy-audit/39-archive-link-notice.png`、`22-archive-depth-notice.png` |
| F-126 | 主站空态与未信任页 | 打开 trust、普通空目录、过滤、根、安全模式空态 | 标题不重复解释；正文缩为短句 | 通过 | `docs/testing/evidence/2026-12-24/copy-audit/32-trust-body-short.png`–`36-empty-safe.png` |
| F-65 / #238 | PR CI macOS 矩阵 | 查看 `.github/workflows/ci.yml` | `test` 矩阵只保留 Ubuntu 24.04 与 Windows；同步功能矩阵；发布构建不变 | 通过 | `.github/workflows/ci.yml`；PR check 结果 |
| 回归 | 全量本地验收 | `bash tests/run-all.sh` | 全部门禁通过，无新增豁免 | 通过 | [full-run-summary.txt](../evidence/2026-12-24/copy-audit/full-run-summary.txt) |

## 改动摘要

- 设置帮助、插件描述、校验错误、设置链接失效、导出与格式化失败提示统一为短句；删掉大量重复的「保存后重启生效」「0 不表示不限制」「核心能力不可关闭」。
- 「配置位置」改为「实例信息」卡；「运行状态」只在存在待重启差异时出现相应区域；端口和根目录行提供复制按钮；移除 Profile /`settings.toml` 状态与运行脚注。
- 实例信息弹层、主站外观浮层、导出确认弹窗与格式化失败弹窗统一 M3 样式；实例信息右侧三个值改为普通文字并按文字右边缘对齐；运行码与 Profile 名称去底色。
- 主站未信任页、空态、搜索、压缩包链接/深度提示与 HTML 独立端口回退文案同步收敛。
- 按当前界面更新了 Rust 单测与 JS feature 断言，并同步功能矩阵、手册、现行 ADR 与夹具说明。
- `.github/workflows/ci.yml` 从 PR `test` 矩阵移除 `macos-15`（原因与后续见 #238）；`release.yml` 的 macOS 发布构建未改。

## 全量结果

- `bash tests/run-all.sh`：**ALL LOCAL CHECKS PASSED**（exit 0）。
- `cargo test`：**403 passed** = 240 单元 + 4 + 13 + 5 + 1 + 2 + 138。
- 模块 feature 测试：16 个模块，**PASS=2686 FAIL=0**（471.9s）；settings 641、plugins 145、archives 611、search 77、limits 52、export 156、source 415、layout 299。
- 文档链接 901 项、CSS 基线 12 个 stylesheet、JS 基线、typecheck、fmt、clippy、代码规模门禁（生产文件 144 / 测试文件 43 / 生产函数 1864，超限 0）、TTY Trust 11 项、源码页性能 4 项预算、artifact 冒烟 7 项全部通过。

## 覆盖缺口与结论

- 视觉证据使用桌面 Chromium headless 的 1440×900 截图；窄屏、深色、交互与无 JS 由模块自动断言覆盖。截图位于 `docs/testing/evidence/2026-12-24/copy-audit/`，当前索引见该目录 [README.md](../evidence/2026-12-24/copy-audit/README.md)。
- 依 #238 暂不在 PR CI 跑 macOS；macOS 发布构建仍保留。Windows/Linux PR CI 和 required `ci` 聚合检查照常运行。
- #235 命令行实例运维、#237 搜索分页不在本 PR 范围；本 PR 只更新搜索的既有批次文案。

**结论：全量本地验收通过，可合并。**
