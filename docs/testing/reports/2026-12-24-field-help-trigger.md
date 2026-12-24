# 设置页 `?` 帮助按钮样式回归 手工验收报告（2026-12-24）

- 关联：Issue #232 / F-141 / #226 CSS 按层拆分（PR #231）引入
- 模块夹具：`tests/fixtures/settings/README.md`
- 自动测试：`node tests/run-feature.mjs settings`、`node tests/check-css-baseline.mjs`、`bash tests/run-all.sh`
- 类型：browser（全量后自动截图对比）

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-24 |
| 分支 / commit | `fix/232-field-help-trigger` @ `d9bb1cb` |
| 平台 | macOS 27.2.1 arm64 |
| Rust / Node / 浏览器 | rustc 1.96.0 (ac68faa20 2026-05-25) / Node v22.22.3 / Chrome 159.0.8154.113（headless） |
| 被测根 | `tests/fixtures/settings/root` 临时副本；`target/release/mirador --root <root> --trust` |

## 结果

| 编号 | 场景 | 操作 | 预期 | 结果 | 证据 |
|---|---|---|---|---|---|
| F-141 | 桌面 `?` 按钮计算样式 | 设置页展开全部分组，读取 `archive_max_bytes` 触发器 `getComputedStyle` | 22×22、`border-radius: 50%`、1px solid、透明背景、600 12px | 通过 | `docs/testing/evidence/2026-12-24/field-help-trigger/after.png` |
| F-141 | 修复前对照 | 还原 CSS 拆分后的截断状态重截 | 退回 UA 默认样式：22.8×26、0px 圆角、2px outset、14px 字 | 通过（复现） | `docs/testing/evidence/2026-12-24/field-help-trigger/before.png` |
| F-141 | 窄屏命中区 | 390px 宽下读取同一触发器 | 28×28 | 通过 | `tests/features/settings.test.mjs` 断言 |
| F-141 | `?` 交互回归 | 悬停/点击/Esc/焦点归还/内联展开/无 JS 降级 | 与 #224 原行为一致 | 通过 | settings 模块 630 项 |
| #232 | CSS 结构防回归 | 临时还原旧 CSS 后运行 `node tests/check-css-baseline.mjs` | 报 20 条：花括号不配平 + 顶层裸声明 | 通过（旧 CSS 被拒） | 本次检查脚本输出 |
| #232 | 全量验收 | `bash tests/run-all.sh` | 全部通过 | 通过 | `docs/testing/evidence/2026-12-24/field-help-trigger/full-run-summary.txt` |

## 根因与修复

`web/src/styles/loading.css` 末尾残留选择器 `.field-help-trigger {`，它的声明体被拆到
`web/src/styles/settings-help.css` 开头。esbuild 按文件独立解析后丢弃空的截断规则和顶层
裸声明，浏览器拿不到 `.field-help-trigger` 规则，按钮退回 UA 默认样式。

修复：删除残缺选择器并把它补回 `settings-help.css` 声明体之前；`tests/check-css-baseline.mjs`
增加逐文件花括号配平 / 顶层裸声明检查；`tests/features/settings.test.mjs` 增加桌面计算样式与
窄屏 28×28 断言，避免再次只测 DOM 存在不测样式。

## 覆盖缺口与结论

- Chrome 159 headless 实测；Chromium 111 基线由 `tests/check-css-baseline.mjs` 静态门禁保障。
- 全量 16 个 feature 模块 **2639 项全过**；`cargo test` 402 项、TTY Trust 11 项、源码性能 4 项、
  artifact 冒烟 7 项、文档链接 857 项均通过。
- 本次只修复样式规则截断，未改 `?` 交互与保存逻辑。
