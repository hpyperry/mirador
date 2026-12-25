# main 分支整体回归 手工验收报告（2026-12-25）

- 关联：Issue #236；main @ `1737cf4`（#239 已合入 #232–#234 的最终代码）；#235 已从 #236 验收范围移除
- 模块夹具：[tests/fixtures/README.md](../../../tests/fixtures/README.md)（16 个模块，各 `README.md` + `root/`）
- 自动测试：`bash tests/run-all.sh`、`node tests/visual-walkthrough.mjs`
- 类型：browser（全量后自动截图对比，必须）

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-25（全量 19:42–19:46 CST） |
| 分支 / commit | main @ `1737cf4`（回归分支 `chore/236-main-regression`） |
| 平台 | macOS 27.2.1 arm64 |
| Rust / Node / 浏览器 | rustc 1.96.0 (ac68faa20 2026-05-25) / Node v22.22.3 / Chrome 159.0.8154.113（headless） |
| 被测根 | 各模块夹具临时副本；视觉巡览使用临时巡览夹具（`tests/visual-walkthrough.mjs`）；被测二进制 `target/release/mirador` |

## 结果

| 编号 | 场景 | 操作 | 预期 | 结果 | 证据 |
|---|---|---|---|---|---|
| 回归 | 全量本地验收 | `bash tests/run-all.sh` | 输出 `ALL LOCAL CHECKS PASSED`（exit 0），无跳过、无基线放宽 | 通过 | [full-run-summary.txt](../evidence/2026-12-25/main-regression/full-run-summary.txt) |
| 回归 | `cargo test` | 全量运行 | 403 passed：240 单元 + 4 `archive_folder_zip` + 13 `archive_special_entries` + 5 `directory_empty` + 1 golden + 2 `plugin_formats` + 138 `render_compat` | 通过（与基线 403 持平） | 同上 |
| 回归 | 16 模块 feature 测试 | `node tests/run-feature.mjs`（由全量脚本调用） | **PASS=2686 FAIL=0**（235.7s）；16 个模块全部 PASS，settings 641（含 TTY） | 通过 | 同上 |
| 回归 | 静态门禁与附加检查 | typecheck、fmt、clippy、doc links（910 checked）、CSS 基线（12 stylesheets）、JS 基线、代码规模门禁（生产文件 144 / 测试文件 43 / 生产函数 1864，超限 0；baseline 为空）、TTY Trust 11 项、源码页性能 4 项预算、artifact 冒烟 7 项 | 全部通过 | 通过 | 同上；`tests/code-size-baseline.json` 仍为空豁免 |
| 回归 | 全站视觉巡览 | `node tests/visual-walkthrough.mjs`，临时夹具 + 真实 Chrome | 34 个状态全部通过（无横向溢出/坏图/JS 错误/console 错误/失败请求，字体与图标可用） | 通过（TOTAL=34 PASS=34 FAIL=0） | [walkthrough/index.html](../evidence/2026-12-25/main-regression/walkthrough/index.html)、[manifest.json](../evidence/2026-12-25/main-regression/walkthrough/manifest.json) |
| F-141 (#232) | 设置页 `?` 触发器样式 | 展开设置页全部分组，读取 67 个触发器 `getComputedStyle` | 22×22、`border-radius: 50%`、1px solid 细边、透明底、600 12px | 通过（67 个，度量见 metrics） | [field-help-trigger-closeup.png](../evidence/2026-12-25/main-regression/key-visuals/field-help-trigger-closeup.png)、[metrics.json](../evidence/2026-12-25/main-regression/key-visuals/metrics.json) |
| F-141 (#232) | `?` 面板交互与降级 | 悬停、点击固定、390 宽内联、关闭 JS 后刷新 | 悬停/点击打开同一面板；390 内联展开不横向溢出；无 JS 时触发器隐藏、说明内联 | 通过 | [hover](../evidence/2026-12-25/main-regression/key-visuals/field-help-panel-hover.png)、[click](../evidence/2026-12-25/main-regression/key-visuals/field-help-panel-click.png)、[mobile](../evidence/2026-12-25/main-regression/key-visuals/field-help-mobile-inline.png)、[no-js](../evidence/2026-12-25/main-regression/key-visuals/field-help-nojs.png) |
| F-141 / F-126 (#234) | 设置页文案收敛 | 展开全部分组，检查字段下方说明与 `?` 面板 | 字段下方无大段重复说明；说明完整收在 `?` 面板；填 `0` 就地报「压缩包最大体积必须大于 0」且 `aria-invalid=true` | 通过 | [settings-page.png](../evidence/2026-12-25/main-regression/key-visuals/settings-page.png)、[validation-inline-error.png](../evidence/2026-12-25/main-regression/key-visuals/validation-inline-error.png) |
| F-123 (#233) | 格式化失败弹窗 | 令 `rustfmt` 以非零退出，点击「格式化」 | 同一个 M3 失败弹窗：「格式化未完成 / 格式化器没有返回结果。」；按钮「确定」「简单格式化」；不含原始 stderr 与旧设置命令 | 通过 | [format-failure-dialog.png](../evidence/2026-12-25/main-regression/key-visuals/format-failure-dialog.png) |
| F-31 (#233) | 超长单行源码 | 3.5 MB 单行 JSON 源码页 | 首屏可见，软换行、无横向溢出、行号与行锚点高度同步（`data-soft-wrap=1`） | 通过 | [long-line-soft-wrap.png](../evidence/2026-12-25/main-regression/key-visuals/long-line-soft-wrap.png) |
| F-136 / F-83 (#233) | 压缩包提示收敛 | 打开含链接/特殊条目的信任压缩包目录，悬停感叹号 | 右上角感叹号 + 同款气泡；标题为「已跳过部分条目」「链接文件已按信任模式处理」；不出现 Linux/tar/unzip/FIFO/宿主路径等术语 | 通过 | [archive-notice-bubble.png](../evidence/2026-12-25/main-regression/key-visuals/archive-notice-bubble.png) |
| F-83 (#233) | 压缩包分类错误 | 打开多卷 / 损坏 / 超限压缩包 | 「暂不支持分卷压缩包」「压缩包已损坏或不完整」「压缩包超出资源限制」；状态码与安全语义不变 | 通过 | [multidisk](../evidence/2026-12-25/main-regression/key-visuals/archive-error-multidisk.png)、[corrupt](../evidence/2026-12-25/main-regression/key-visuals/archive-error-corrupt.png)、[limit](../evidence/2026-12-25/main-regression/key-visuals/archive-error-limit.png) |
| 回归 | 跨功能不回归 | 16 个模块 feature 套件 + 视觉巡览 | Trust/CSP/HTML 第二 origin、压缩包链接策略与加密解锁、搜索分批、大源码分块与高亮 Worker、导出、六套色板与深浅色、窄屏/移动布局、运行时零外部请求、源码格式化不写盘 | 通过 | full-run-summary.txt；walkthrough 的目录/文档/搜索/源码/HTML/未信任/404/打印/移动/深浅色状态 |

## 基线比较

- `cargo test` 403（基线 403）；模块 feature 16 模块 PASS=2686（基线 2686）；TTY Trust 11；源码页性能 4 项预算；artifact 冒烟 7 项，与 `docs/testing/selftest.md` 的上一轮基线持平。
- 文档链接 910 checked，高于上轮 901（全量运行值）。补齐本次报告/证据索引后再跑 `node tests/check-doc-links.mjs`，950 checked 通过。
- CSS 基线 12 stylesheets（Chromium 111+）；JS 基线、typecheck、fmt、clippy 通过；代码规模门禁生产文件 144 / 测试文件 43 / 生产函数 1864，超限文件 0、超限函数 0，`tests/code-size-baseline.json` 保持空豁免，无新增豁免或放宽。
- 本轮没有生产代码、测试断言或夹具改动；上一轮 #232–#234 的自动断言与夹具 README 保持有效，本轮全量复测通过。

## 执行备注

- 本地遗留一个已合并、干净的旧 agent worktree（`.agents/worktrees/dsh-3d2a0ef9-e752`，分支 `fix/234-settings-copy`）。它在仓库内，文档链接扫描把它当普通目录并报 7 条旧链接；已用 `git worktree remove` 清理（纯本地，不入提交），随后 `check-doc-links` 通过。
- 首次重跑在 workspace-write 沙箱下，`expect`/`pty.openpty()` 报 `The system has no more ptys`（系统仅有少数 pty 占用），导致 settings 的 18 项 TTY 断言失败；放宽执行沙箱后同一 `expect` 最小用例成功，完整 `run-all.sh` 重跑全绿。该失败是执行环境限制，不是产品回归；未改任何断言。
- 截图与状态量：全站视觉巡览 34 个；#232–#234 关键视觉 14 张，度量在 `key-visuals/metrics.json`（`?` 触发器 count=67、22px×22px、50%、1px solid、600 12px；悬停/点击各打开 1 个面板；390 内联且无溢出；无 JS 时 panel=block / trigger=none；校验错误「压缩包最大体积必须大于 0」；格式化失败弹窗无 stderr；长行 `wrap=1` 且无横向溢出）。

## 覆盖缺口与结论

- 视觉证据为 headless Chrome 159 @ 1440×900（另含 1200 / 1180 / 390 宽度与深色）；Chromium 111 基线由 CSS/JS 基线门禁保障，Windows/Linux 由 PR CI 覆盖。
- #235 已从 #236 范围移除；#237 搜索分页不在本轮范围。
- **结论：当前 main 的整体回归全量本地验收通过，可合并。**
