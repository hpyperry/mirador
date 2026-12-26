# 运行单元模型重构验收报告（2026-12-26）

- 关联：Issue #246 / PR #247–#261；F-03、F-96、F-126、F-129、F-141
- 设计：`docs/research/run-unit-model-design.md`、ADR 0055
- 模块夹具：`tests/fixtures/settings/README.md`
- 自动测试：`node tests/run-feature.mjs settings`（另含 `settings-global.mjs`、`settings-named-link.mjs`、`settings-run-cli.mjs` 场景）
- 类型：browser（全量后截图对比）

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-26 |
| 分支 / commit | `main` @ `0b62658` + 本轮验收收尾提交 |
| 平台 | macOS 27.2.1 arm64 |
| Rust / Node / 浏览器 | rustc 1.96.0 / Node v22.22.3 / Chrome 159 headless |
| 被测根 | `tests/fixtures/settings/root/`（启动命令：`mirador run <名字> --root … --trust`） |

## 结果

| 编号 | 场景 | 操作 | 预期 | 结果 | 证据 |
|---|---|---|---|---|---|
| F-129 / run | 新建 / 同名写回 / `--from` / 重名 | `node tests/run-feature.mjs settings` 中的 `settings-run-cli.mjs` 场景，真实子进程启动 `run` | 新运行单元生成 `instances/<名字>/settings.toml`；同名再次 `run` 写回选项；`--from` 复制并叠加选项；目标已存在报「运行单元已存在」 | 通过 | `docs/testing/evidence/2026-12-26/run-unit-model/full-run-summary.txt` |
| F-03/F-96 | 端口规则 | settings / limits feature | 主端口冲突直接报错并提示 `--port`；HTML 端口只在未信任且非 safe 启动/重启检查；trusted 忽略；保存设置不预检 HTML 端口 | 通过 | 同上（`settings.test.mjs`、`limits.test.mjs`） |
| F-126 | 运行单元设置页 | `settings-link <名字>` 链接/会话、读磁盘值、保存/保存并重启、`settings_revision` 409 | 链接 10 分钟可重复打开；保存初值来自磁盘；旧 revision 返回 409 不覆盖；重启后应用新值；旧会话失效 | 通过 | 同上；截图 `docs/testing/evidence/2026-12-26/run-unit-model/run-unit-settings-1440.png` |
| F-126 | 全局设置页 | `settings-link --global`，改 formatter 路径与 Trust 条目后保存，旧 revision 再保存 | 无需运行单元即可打开；保存写 `plugins.toml` / `trust.toml`；旧 revision 409 且不改文件 | 通过 | 同上；截图 `docs/testing/evidence/2026-12-26/run-unit-model/global-settings-1440.png` |
| F-129 | 插件开关归属 | plugins feature | 开关存运行单元 `settings.toml` 的 `[plugins]`；两单元插件开关互不影响；formatter 路径仍全局共享 | 通过 | 同上（`plugins.test.mjs`，PASS=146） |
| F-141 | 设置页 `?` 说明 | settings feature | 服务 4 / 内容与预览 6 / 导出 3 / 资源限制 14 / TLS 与诊断 3 的 `?` 触发器和帮助面板 | 通过 | 同上 |
| 全量 | 本地全量验收 | `bash tests/run-all.sh` | fmt、clippy、cargo test、16 个 feature 套件、TTY Trust、性能、artifact 冒烟全部通过，`ALL LOCAL CHECKS PASSED` | 通过 | `docs/testing/evidence/2026-12-26/run-unit-model/full-run-summary.txt` |
| 全量 | 视觉 walkthrough | `node tests/visual-walkthrough.mjs` | 34 个状态全部通过 | 通过 | 本地运行输出；本报告证据截图见上 |
| F-126 / 404 | 设置页视觉修正（后续） | 对照蓝底信任页与红底错误页的 `.trust-icon` computed style；修 `m3-components.css` 通用 `> div` 文案规则误伤；全局设置页路径改用 `.settings-config-banner` / `.settings-config-path` | 404 图标中心 = 圆底中心；红/蓝 trust-icon line-height 与 margin 一致；全局路径小号等宽胶囊、不再裸 `<code>`；layout 300、settings 103 | 通过 | `docs/testing/evidence/2026-12-26/run-unit-model/error-page-icon-1440.png`、`global-settings-1440.png` |

本地最终结果：cargo test **406 passed**（243 单元 + 4 + 13 + 5 + 1 + 2 + 138）；feature 16 模块
**PASS=2149 FAIL=0**（settings 103、layout 300）；TTY 11；视觉 walkthrough 34；性能 4 项预算；artifact 7；
`cargo audit` 与 `cargo deny` 通过；doc links 通过。

## 覆盖缺口与结论

- 本机为 macOS；Linux/Windows 由同一 PR 的 GitHub CI（Ubuntu/Windows）通过验证（含 baseline probe）。
- 旧入口已不可用：`--profile` 参数已删除，无子命令的顶层启动直接报错，`run <名字>` 是唯一启动入口；
  `settings-link <名字|--global>`、`run --from`、临时端口、revision 409、全局页与插件归属均有自动场景。
- 残留内部清理（不影响上述入口）：`src/instance.rs` 仍保留 `InstanceKind` 等旧类型名与
  `instances` CLI 的「运行码」列名；后续可作为命名清理单独处理。
