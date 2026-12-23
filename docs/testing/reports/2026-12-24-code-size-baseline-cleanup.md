# 代码规模门禁清零：P0–P4 全部拆分 手工验收报告（2026-12-24）

- 关联：Issue #226（#167 建立的代码规模门禁）
- 模块夹具：不涉及（纯结构拆分，无用户可见变化）
- 自动测试：`cargo test`、`npm --prefix web run typecheck`、`node tests/check-code-standards.mjs`、`bash tests/run-all.sh`
- 类型：refactor（无 UI 变化，不做截图；证据为门禁输出与全量日志摘要）

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-24 |
| 分支 / commit | `chore/code-size-p0-tests` @ `2a835e6` |
| 平台 | macOS 27.2.1 arm64 |
| Rust / Node / 浏览器 | rustc 1.96.0 / Node v22.22.3 / Chrome for Testing 159.0.8154.112（headless） |

## 结果

| 编号 | 场景 | 操作 | 预期 | 结果 | 证据 |
|---|---|---|---|---|---|
| #226 | 最终门禁 | `node tests/check-code-standards.mjs` | `files` 与 `functions` 均为空，无豁免通过 | 通过 | `code standards: ok（生产文件140个、测试文件42个、生产函数1821个；超限文件0项、超限函数0项，与基线一致）` |
| #226 | 全量回归 | `bash tests/run-all.sh` | 全部通过 | 通过 | `full-run-summary.txt` |

## 主要拆分（行为等价）

- **Rust**：`src/server.rs` 拆出 `tls`/`mime`/`dirzip`/`paths`/`content`/`boot`/`routing` 子模块；`settings_ui` 拆出 `process`/`form`/`plugins`/`overrides`/`page_form`/`editor`/`save`/`save_form`；`archive`/`plugin`/`offline` 各自拆出提取、发现与配置、HTML/重写子模块；P0 已把单元测试迁到各模块 `tests` 子目录。
- **超限函数**：`run`、`render_page`、`handle_file`、`html_page`、`icon`、`source_page`、`archive_unlock_route`、`apply_stored`、`build_zip`、`run_settings_process`、`render_settings_page`、`settings_save`、`plugin_card_html`、`build_override_displays`、`settings_baseline_map` 等全部拆到 150 行以内。
- **前端**：`settings-help` 改为 `HelpController` 类；`toc` 拆出 `useScrollSpy`/`useKeepActiveVisible`；`nav` 拆出 `useNavData`/`useNavExpansion`；`source` 拆出 `FormatController` 与分块高亮；`cardscroll`/`minimap` 改为类；`media` 拆出 `media-hooks.ts` 与工具栏/舞台组件；`export` 拆出 `export/{embed,assets,run}.ts`；`settings` 拆出 `settings-session.ts`/`settings-controller.ts`。
- **样式**：`web/src/styles/app.css` 按层拆成 9 个文件（`tokens`/`base`/`shell`/`m3`/`m3-components`/`settings`/`palettes-dark`/`loading`/`settings-help`），由 `web/src/app.ts` 按原顺序导入，esbuild 仍产出单一 `app.css`；`tests/check-css-baseline.mjs` 与 `src/theme.rs` 的单测改为读取整包文本。
- **测试**：`tests/features/settings.test.mjs` 拆出 `settings-runtime-scenarios.mjs`（运行期/TLS/实例 CLI 场景）。

## 覆盖缺口与结论

- 全量测试通过，行为无变化；无截图需求（纯重构）。
- 后续新增代码直接受 1000/1500/150 门禁约束，无需再登记基线。
