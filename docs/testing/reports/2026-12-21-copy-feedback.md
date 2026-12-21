# 全站复制按钮统一成功/失败反馈与动效验收报告（2026-12-21）

- 关联：Issue #181 / F-53、F-113、F-115、F-29、F-35
- 自动测试：`node tests/run-feature.mjs markdown source settings export`
- 类型：browser（全量后自动截图对比 + GIF）
- 交互参照：Ant Design `Typography.copyable`（`CopyBtn.tsx` 的 `CheckOutlined` 切换与 `useCopyClick.ts` 的 3 秒恢复；`aria-label` 跟随状态）；不引入任何新依赖

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-21 |
| 分支 / 起点 | `fix/copy-feedback`，基于 `9f299fc` |
| 平台 | macOS arm64 |
| Rust / Node / 浏览器 | rustc 1.96.0 / Node v22.22.3 / Google Chrome 159（headless） |
| 验证根 | `tests/fixtures/markdown/root`、`source/root`、`settings/root`、`export/root` |

## 结果

| 编号 | 场景 | 操作 | 预期 | 结果 | 证据 |
|---|---|---|---|---|---|
| #181 / F-53 | Markdown 代码块复制 | 点击代码块复制 | `content_copy` → `check`，文案/aria →「已复制」，`copy-feedback-pop` 动效；3 秒后恢复 `content_copy` /「复制」/「复制代码」 | 通过 | `docs/testing/evidence/2026-12-21/copy-feedback/01-markdown-copy-idle.png`、`.../02-markdown-copy-check.png`、`.../03-markdown-copy-reverted.png`、`.../copy-feedback.gif` |
| #181 / F-29、F-35 | 源码页「复制全文」 | 点击 `#copy-file` | 先显示「读取中…」，成功后 `check` +「已复制」+ tooltip/aria 同步；3 秒后恢复「复制」/「复制全文」/`data-tip=复制` | 通过 | `.../04-source-copy-check.png` |
| #181 / F-126 | 设置页配置路径复制 | 点击 `[data-copy-config]` | 仅换图标 → `check`，aria/title 变为「已复制」，3 秒后恢复；成功不弹 toast | 通过 | `.../05-settings-path-copy-check.png` |
| #181 / F-104、F-114 | 导出确认弹窗「复制反馈信息」 | 点击 `#export-confirm-copy` | 加回对号图标，文案/aria →「已复制」，成功不弹 toast；3 秒后恢复「复制反馈信息」 | 通过 | `.../06-export-dialog-copy-check.png` |
| #181 / F-113 | 单文件 HTML 导出内联复制 | 打开导出 `file://` 文件点击 `.copy-btn` | SVG 图标切 check、`data-copy-state=copied`、aria →「已复制」；动效生效；3 秒后恢复 | 通过 | `tests/features/export.test.mjs`（exported copy … 断言） |
| #181 / F-115 | 离线包内联复制 | 解压离线 zip 后 `file://` 打开 `index.html` 并点击复制 | 新增 inline SVG 图标，成功/失败态与主站一致；3 秒后恢复 | 通过 | `tests/features/export.test.mjs`（offline package copy … 断言） |
| #181 / F-74 | 失败态与恢复 | 拒绝 `navigator.clipboard.writeText` 且 `execCommand` 返回 false | `close` 图标 +「复制失败」，3 秒后恢复；不进入成功态 | 通过 | `tests/features/markdown.test.mjs` |
| — | 全量回归 | `bash tests/run-all.sh` | `ALL LOCAL CHECKS PASSED`：170 单元 + 138 渲染兼容 + 32 golden、15 模块 **999** 项、代码规模门禁、TTY 10、性能 4、artifact 7 | 通过 | `docs/testing/selftest.md` |
| — | 子代理独立 QA | 9f299fc 的三组真浏览器 QA | 25/44/33 场景等（见 `docs/testing/reports/README.md` 的 QA 报告条目） | 见 QA 报告 | 由 QA 子代理分别产出 |

## 实现要点

- 新增 `web/src/copy-feedback.ts`：统一 `idle → busy → copied / failed → idle`，每按钮单飞 timer、重复点击清旧 timer、成功后才切成功态、失败自动恢复、`aria-label`/`title`/`data-tip` 快照与恢复、共享 `aria-live` 播报。
- 六处入口接入：`code.tsx`（Preact `CodeBar` 改为共享控制器）、`filetools.ts`（复制全文）、`settings.ts`（配置路径）、`export.ts`（确认弹窗 + 单文件导出内联脚本）、`offline.rs`（离线包内联脚本）。
- 样式：`web/src/styles/app.css` 增加 `[data-copy-state]` 成功/失败色、200ms `copy-feedback-pop`、busy 状态与 `prefers-reduced-motion` 降级；单文件导出通过 `keepExportRule` 保留状态规则，离线 CSS 自动继承 APP_CSS。
- 文案与行为：成功不再弹 toast；失败 toast 保留；导出确认弹窗、源码页 tooltip 的 `aria-label`/`data-tip` 均随状态恢复。
- 代码规模：`src/offline.rs`、`web/src/islands/export.ts`、`web/src/styles/app.css` 的预期增长已通过 `--update --allow-growth` 写入基线；`confirmPartialExport` 抽出 `feedbackCopyButton` 后不再超限（超限函数 25 → 24）。

## 说明与缺口

- 截图对比：idle → 成功态 → 3 秒后恢复，`copy-feedback.gif` 记录完整过程；单文件导出/离线包的复制状态由 export 模块真实浏览器断言覆盖（含解压 zip 后 `file://` 打开）。
- 仅在 macOS arm64 + Chrome 159 做了本地截图；三 OS 由 PR CI 覆盖。
- 结论：#181 全站复制反馈统一完成，全量 999 项 feature 断言通过，代码规模门禁通过。
