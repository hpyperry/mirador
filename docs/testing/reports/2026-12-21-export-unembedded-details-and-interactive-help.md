# 单文件导出未内嵌明细与可交互帮助气泡验收报告（2026-12-21）

- 关联：Issue #165 / F-104、F-114、F-126
- 模块夹具：`tests/fixtures/export/README.md`（新增 `root/missing-links.md`）
- 自动测试：`node tests/run-feature.mjs export settings plugins`
- 类型：browser（全量后自动截图对比）

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-21 |
| 分支 / commit | `fix/export-issue-details` @ `260b346` + 本轮改动 |
| 平台 | macOS arm64 |
| Rust / Node / 浏览器 | rustc 1.96.0 / Node v22.22.3 / Google Chrome 159（headless） |
| 被测根 | `docs/`（复现 12 条 404 链接），`tests/fixtures/export/root/`（缺链接与阈值夹具） |

## 结果

| 编号 | 场景 | 操作 | 预期 | 结果 | 证据 |
|---|---|---|---|---|---|
| #165 / F-104、F-114 | 404 链接的明细 | `docs/releases/2.3.0.md` → 导出 HTML → 单文件 | 弹窗标题为「文档不存在或已移动（12）」，逐条列出 12 个路径；不再笼统只给数量 | 通过 | `docs/testing/evidence/2026-12-21/export-help/00-before-user-report.webp`（用户修复前截图）、`.../01-export-unembedded-details.png` |
| #165 / F-126 | 问号触发与气泡内容 | 悬停分组旁的 info 图标 | 触发使用与主页实例信息一致的 Material `info` 图标；气泡按行显示「原因：…」「建议：…」「诊断信息：HTTP 404」，可见且不被裁剪 | 通过 | `docs/testing/evidence/2026-12-21/export-help/02-export-tooltip-info-icon.png` |
| #165 / F-126 | 反馈信息复制 | 点击「复制反馈信息」 | 显示「已复制反馈信息」toast，复制内容含来源页面、路径、原因、建议与诊断信息 | 通过 | `docs/testing/evidence/2026-12-21/export-help/03-export-copy-feedback.png` |
| #165 / F-126 | 设置页问号统一与可选中 | 设置页展开分组，悬停 `.settings-help` | 使用 Material `info` 图标与真实 `.help-tip` DOM 气泡；文本可选中复制，指针移入气泡不消失 | 通过 | `docs/testing/evidence/2026-12-21/export-help/04-settings-help-info-tooltip.png`、`.../evidence-checks.txt` |
| #165 / F-104、F-114 | 上限原因与当前值 | `--export-max-pages 1` / `--export-max-bytes 1` | 弹窗显示对应设置项与当前值（导出最大页数：当前 1；导出资源上限：当前 1 B），并与 404 等非上限原因区分 | 通过 | `docs/testing/evidence/2026-12-21/export-help/evidence-checks.txt` |
| 全量回归 | `bash tests/run-all.sh` | — | `ALL LOCAL CHECKS PASSED`：170 单元 + 138 渲染兼容 + 32 golden、15 模块 976 项、TTY 10、性能 4、artifact 7 | 通过 | `docs/testing/selftest.md` |

## 说明

- 截图对比确认：修复前弹窗只显示「检测到有 12 篇链接文档未内嵌」；修复后分组列出原因和 12 个路径，悬停信息图标显示分行的原因/建议/诊断信息。
- 修复过程中发现并处理：内联展开 tooltip 会撑高居中的弹窗导致问号在鼠标下消失→闪烁，最终改为与站点一致的 `.help-tip` 真实 DOM 气泡，导出弹窗使用 fixed 定位（滚动容器裁剪不到），并固定 `.export-confirm-groups` 高度。
- 设置页 `.settings-help` 与 `.fmt-card-info` 的旧 `::after` 文本改为真实 DOM 气泡后，支持选中复制、`aria-describedby`、悬停/聚焦打开与指针移入保持；新增回归断言覆盖；补充处理了气泡监听器清理、点击固定/再次点击收起、Escape 关闭、滚动后固定态复位、无链接资源预算时的「部分资源超出导出资源上限」分组，以及复制反馈 toast 的层级。
- docs 下 `../../tests/...` 的 12 个 404 是 docs 站点根路径的独立问题，本轮未处理。

## 覆盖缺口与结论

- 仅 macOS arm64 + Chrome 159 headless 截图验证；Windows/Linux 由 CI 自动测试覆盖。
- 结论：#165 的导出明细、问号交互与 47 条新增 feature 断言全部通过，全量验收通过。
