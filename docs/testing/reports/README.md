# 验收报告

模块级自动回归在 `tests/features/` 与 `tests/fixtures/`，日常功能改动先跑 `node tests/run-feature.mjs <module>`，用户确认后跑 `bash tests/run-all.sh`。

每次功能/fix 全量测试通过后，**必须**自己执行自动化截图对比验证并提交日期报告：用真实浏览器/脚本对比本次改动的页面与交互，截图放 `docs/testing/evidence/<YYYY-MM-DD>/`；截图体现不出的交互过程或动画录成 GIF。报告按日期命名并在此登记；纯文档改动可以只更新 `docs/testing/selftest.md`。

| 日期 | 主题 | 报告 | 夹具/模块 |
|---|---|---|---|
| 2026-12-26 | 设置开关文案精简、格式化器状态标签移除与加载场景白名单（全量 2224 项） | [`2026-12-26-settings-switch-and-loading.md`](2026-12-26-settings-switch-and-loading.md) | `tests/fixtures/{settings,plugins,layout,security}/README.md`；证据 `docs/testing/evidence/2026-12-26/settings-switch-and-loading/` |
| 2026-12-26 | 运行单元模型重构验收（#246；run 唯一入口、设置页/全局页、插件归属） | [`2026-12-26-run-unit-model.md`](2026-12-26-run-unit-model.md) | `tests/fixtures/settings/README.md`；证据 `docs/testing/evidence/2026-12-26/run-unit-model/` |
| 2026-12-25 | 空目录空态统一靠上，与其它主岛提示对齐（#241；全量 2686 项） | [`2026-12-25-empty-state-top-align.md`](2026-12-25-empty-state-top-align.md) | `tests/fixtures/{directory,layout}/README.md`；证据 `docs/testing/evidence/2026-12-25/empty-top-align/` |
| 2026-12-25 | main 分支整体回归验收（#236；全量 2686 项、视觉 34 状态 + 关键视觉 14 张） | [`2026-12-25-main-regression.md`](2026-12-25-main-regression.md) | 全 16 个模块夹具 `tests/fixtures/*/README.md`；证据 `docs/testing/evidence/2026-12-25/main-regression/` |
| 2026-12-24 | 全站文案审计收尾、实例信息与运行状态整理、统一弹窗（#234；全量 2686 项） | [`2026-12-24-copy-audit.md`](2026-12-24-copy-audit.md) | `tests/fixtures/{settings,search,directory,archives,source,export,limits}/README.md`；证据 `docs/testing/evidence/2026-12-24/copy-audit/` |
| 2026-12-24 | 格式化兼容性、失败弹窗、超长单行与压缩包提示整改（#233；rustfmt 2024→2021 回退、tombi 离线、M3 失败弹窗、长行软换行、提醒气泡、分类错误文案，全量 2672 项） | [`2026-12-24-format-feedback.md`](2026-12-24-format-feedback.md) | `tests/fixtures/source/`、`tests/fixtures/archives/`、`tests/fixtures/plugins/`；证据 `docs/testing/evidence/2026-12-24/format-feedback/` |
| 2026-12-24 | 设置页 `?` 帮助按钮样式回归（#232；CSS 截断规则修复 + 防回归检查，全量 2639 项） | [`2026-12-24-field-help-trigger.md`](2026-12-24-field-help-trigger.md) | `tests/fixtures/settings/`、`tests/features/settings.test.mjs`；证据 `docs/testing/evidence/2026-12-24/field-help-trigger/` |
| 2026-12-24 | 代码规模门禁清零（#226；P0–P4 全部拆分，baseline files/functions 均为空，门禁无豁免通过） | [`2026-12-24-code-size-baseline-cleanup.md`](2026-12-24-code-size-baseline-cleanup.md) | 纯结构拆分；证据 `docs/testing/evidence/2026-12-24/code-size-cleanup/` |
| 2026-12-24 | 错误页按钮图标被空态大图标规则放大（#228 引入；CSS 选择器收窄 + layout 回归断言，全量 2631 项） | [`2026-12-24-empty-action-icons.md`](2026-12-24-empty-action-icons.md) | `tests/fixtures/layout/`、`tests/features/layout.test.mjs`；证据 `docs/testing/evidence/2026-12-24/empty-action-icons/` |
| 2026-12-23 | Trust 与局域网暴露入口补充后果说明（#162；TTY 询问、CLI 帮助、设置页、README/install 文档） | [`2026-12-23-trust-host-warnings.md`](2026-12-23-trust-host-warnings.md) | `tests/fixtures/security/README.md`、`tests/features/security.test.mjs`、`tests/trust-tty.sh`；证据 `docs/testing/evidence/2026-12-23/trust-host-warnings/` |
| 2026-12-23 | 代码规模门禁 P0：单元测试迁出并收紧基线（#226；文件 11→10 项，`instance.rs` 退出基线） | [`2026-12-23-code-size-p0.md`](2026-12-23-code-size-p0.md) | 纯测试迁移（`src/*/tests.rs`、`src/server/tests/*.rs`）；证据 `docs/testing/evidence/2026-12-23/code-size-p0/` |
| 2026-12-23 | 4.2.0 反馈批次集成 QA（#215–#225；集成 90 项断言、全量 2630 项、复用空态/hover/loading 证据） | [`2026-12-23-4.2.0-feedback.md`](2026-12-23-4.2.0-feedback.md) | `tests/fixtures/{archives,html,directory,layout,source,settings,search,export}`；证据 `docs/testing/evidence/2026-12-23/{qa-feedback,empty,hover-format,loading}/` |
| 2026-12-22 | 4.1.0 反馈批次集成 QA（#197–#210；集成截图 59 项、全量 1791 项、复用 #204/#209 等证据） | [`2026-12-22-4.1.0-feedback.md`](2026-12-22-4.1.0-feedback.md) | `tests/fixtures/search`、`settings`、`source`、`archives`、`layout`、`export`、`directory`；证据 `docs/testing/evidence/2026-12-22/{qa-feedback,instances}/` |
| 2026-12-22 | 4.0.0 发布批次验收（TOC 真实鼠标修复、默认 tide/显式 fog、全量 1054 项） | [`2026-12-22-4.0.0-shared-foundation.md`](2026-12-22-4.0.0-shared-foundation.md) | `tests/fixtures/layout/root`、全模块 |
| 2026-12-21 | 全站复制按钮统一成功/失败反馈与动效（#181） | [`2026-12-21-copy-feedback.md`](2026-12-21-copy-feedback.md) | `tests/features/markdown.test.mjs`、`tests/features/source.test.mjs`、`tests/features/settings.test.mjs`、`tests/features/export.test.mjs` |
| 2026-12-21 | server.rs 五刀拆分后独立集成 QA（QA-A/B/C，102 场景，发现既有 TOC 点击 bug #183） | [`2026-12-21-refactor-integration-qa/README.md`](2026-12-21-refactor-integration-qa/README.md) | `tests/features/*`、真实 Chrome/CDP 场景 |
| 2026-12-21 | 单文件导出未内嵌明细与可交互帮助气泡（#165） | [`2026-12-21-export-unembedded-details-and-interactive-help.md`](2026-12-21-export-unembedded-details-and-interactive-help.md) | `tests/fixtures/export/README.md`、`tests/features/export.test.mjs`、`tests/features/settings.test.mjs`、`tests/features/plugins.test.mjs` |
| 2026-12-21 | 设置命令行覆盖默认值基线与保存失败原子性（#163 / #159） | [`2026-12-21-settings-cli-override-and-atomic-save.md`](2026-12-21-settings-cli-override-and-atomic-save.md) | `tests/fixtures/settings/README.md`、`tests/features/settings.test.mjs` |
| 2026-12-20 | 实例/profile 集成验收（临时实例、弹窗校验、可复用链接、共享 profile、多实例、端口预检、移动端/深色截图） | [`2026-12-20-instance-profiles-integration.md`](2026-12-20-instance-profiles-integration.md) | `tests/fixtures/settings/README.md`、`tests/features/settings.test.mjs` |
