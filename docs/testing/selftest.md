# SELFTEST —— 自动验收记录

最近一次本地全量验收结果。测试方法和模块夹具说明见 [`agent-guide.md`](agent-guide.md)、[`../../tests/README.md`](../../tests/README.md) 与 [`../../tests/fixtures/README.md`](../../tests/fixtures/README.md)。

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-21 |
| 分支 | `fix/copy-feedback` |
| 平台 | macOS arm64 |
| Rust / Node | rustc 1.96.0 / Node v22.22.3 |
| 浏览器 | Google Chrome 159（headless） |

## 命令与结果

```bash
npm --prefix web run typecheck
cargo fmt --all --check
cargo clippy --all-targets -- -D warnings
cargo test
node tests/check-doc-links.mjs
node tests/check-css-baseline.mjs
node tests/check-js-baseline.mjs
node tests/check-code-standards.mjs
node tests/run-feature.mjs
bash tests/trust-tty.sh
node tests/perf-source.mjs
bash tests/smoke-artifact.sh target/release/mirador
```

- `cargo test`：170 单元 + 138 渲染兼容 + 32 golden 语料通过。
- 模块 feature 测试：15 个模块，999 项断言通过（`markdown` 20、`directory` 41、`search` 16、`source` 115、`encoding` 9、`layout` 55、`navigation` 15、`html` 20、`archives` 19、`media` 16、`export` 125、`security` 21、`settings` 399、`plugins` 125、`baseline` 3）。
- 文档链接、CSS/JS 基线、代码规模门禁（超限文件 9 项、超限生产函数 24 项，与基线一致）、TTY Trust、源码页性能 4 项预算、artifact 冒烟 7 项通过。
- 全量命令：`bash tests/run-all.sh` → `ALL LOCAL CHECKS PASSED`。
- 独立探针复测（2026-12-20 记录，本轮未重跑）：`format-probe.mjs` 33 个格式化夹具（含 `Sample.java`）通过；`baseline-probe.mjs --profile=111` 通过；`visual-walkthrough.mjs` 34/34 通过。
- 格式化压力探针（2026-12-20 记录，macOS arm64，固定夹具 `tests/tmp-format-stress/`）：PATH/配置路径中有 Biome/Ruff/shfmt/StyLua/Tombi/clang-format 时 5 MB JSON 约 0.7 s、2 MB JS 约 0.4 s、1 MB Markdown 约 0.2 s、2 MB TOML 约 0.5 s、2 MB Java 约 1.3 s；未安装对应工具或外部执行失败时按候选链降级到内置 Prettier，内置也不支持时才保留原文并提示；实测过慢的 Black（2 MB Python 约 72 s）、Google Java Format（2 MB Java 约 4 s）、Taplo（大 TOML 极慢）与 ktfmt（1 MB 约 5.5 s）已移出内置探测白名单。大格式化结果改用分块视图后不再同步高亮/逐行锚点，2 MB JSON 从约 7.2 s 降到约 0.5 s；分块格式化视图恢复可见块懒高亮，长 Rust 格式化后保持语法着色。

## 说明

- 本轮改动（issue #181）：全站复制按钮统一为共享 `web/src/copy-feedback.ts` 反馈控制器：成功后 `content_copy → check`、文案/aria/tooltip →「已复制」类状态，3 秒后恢复；失败显示 `×` /「复制失败」并在 3 秒后恢复；对号有约 200ms 回弹动效并尊重 `prefers-reduced-motion`。覆盖 Markdown 代码块、单文件 HTML 导出内联脚本、离线包内联脚本、源码/文档页复制全文、设置页配置路径复制、导出确认弹窗「复制反馈信息」六处；成功不再弹 toast，失败保留 toast。本轮 feature 断言 976 → 999（`markdown` 13 → 20、`source` 112 → 115、`settings` 396 → 399、`export` 115 → 125）。
- 本轮同时包含 #168 代码规模门禁（`tests/check-code-standards.mjs`，`run-all.sh` 与 CI 接入）与 #161/#170–#174 的 server 子域拆分（`src/server.rs` 12,624 → 6,742 行，新增 settings_ui/nav/search/source/browse/page 六个模块）；全量 999 项 feature 断言、290 项 Rust 测试通过。
- 本轮改动（issue #165）：单文件导出确认弹窗按链接失败原因分组并列出路径；404、超时、解析失败与页数/深度/大小上限分别说明，并在触发上限时显示对应设置项与当前值；导出弹窗与设置页的问号统一为 Material info 触发 + 可选中复制的真实 DOM 气泡（悬停/聚焦可打开，鼠标可移入气泡）。新增 `tests/fixtures/export/root/missing-links.md`；本轮新增 47 条 feature 断言（`export` 75 → 115、`settings` 395 → 396、`plugins` 119 → 125）；含非链接资源预算提示、帮助气泡清理/固定/关闭与点击固定断言。
- 本轮改动（issues #159 / #163）：设置保存先完成 plugins revision 校验与准备再写 settings/trust，失败不再留下半保存状态；命令行覆盖以「profile 保存值 → 内置默认值」为基线，与默认值相同的显式参数不再标记，确认弹窗共用同一基线。新增 2 个 Rust 单测与 7 条 settings feature 断言（`settings` 388 → 395）。
- 多实例整体回归已由 `settings` 模块覆盖：同一根目录多个临时实例共存且不创建 `instances/` 目录、临时实例通过保存弹窗命名并升格为 profile（重名/格式在弹窗内预检并在服务端兜底重开弹窗，不展开设置分组）、并发创建/目录与权限失败、共享 profile 多实例并发保存、TLS 升格路径改写、10 分钟内可重复打开的设置链接与会话绑定、保存保留链接/保存并重启撤销链接、主服务不监听设置页端口、`settings-link` 按需启动独立设置进程、带 profile 时显式命令行参数覆盖 profile 字段并在设置页标记原值/触发保存二次确认、保存把当前生效值（含命令行覆盖与页面修改）写入 profile 并清除覆盖标记、保存并重启立即失效且只带 profile 重执行（继承工作目录与环境变量）、服务端渲染保存状态且 URL 无查询标记（保存提示位于摘要卡上方）、HTML 第二 origin 端口冲突与占用预检先于 TLS 写入、`instances` 列表与 `settings-link` 按运行码定位、同一浏览器双标签页设置 Cookie 隔离、全局插件保存版本冲突、Trust 双根目录合并、A 实例重启时 B 实例继续服务和会话保持、陈旧运行文件与暂存目录清理；设计见 ADR 0050/0051。
- 模块级测试的夹具与断言以 `tests/fixtures/README.md` 与各模块 README 为准；旧日期报告和旧合并探针已移除。
- `format-probe.mjs`、`visual-walkthrough.mjs` 与 `baseline-probe.mjs --profile=109|105` 属于独立/可选验证，按需单独运行，不包含在 `run-all.sh` 中。
- 本轮全量在 macOS 沙箱需要用完整访问权限运行（`trust-tty.sh` 需要分配 pty）；`tests/baseline-probe.mjs` 改为始终使用临时 Chrome profile，避免依赖用户默认 Chrome 数据目录。
