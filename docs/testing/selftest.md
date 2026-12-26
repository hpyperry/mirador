# SELFTEST —— 自动验收记录

最近一次本地全量验收结果（mirador **4.2.0**，main @ `0b62658` + #246 收尾）：**运行单元模型**
（`run` 唯一入口、`--from`、两层设置页/链接、端口规则、插件开关归属、revision 409）。
测试方法和模块夹具说明见 [`agent-guide.md`](agent-guide.md)、
[`../../tests/README.md`](../../tests/README.md) 与
[`../../tests/fixtures/README.md`](../../tests/fixtures/README.md)。本次报告见
[`reports/2026-12-26-run-unit-model.md`](reports/2026-12-26-run-unit-model.md)。

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-26 |
| 分支 / commit | `main` @ `0b62658` + 本轮验收收尾提交 |
| 平台 | macOS 27.2.1 arm64 |
| Rust / Node | rustc 1.96.0 (ac68faa20 2026-05-25) / Node v22.22.3 |
| 浏览器 | Chrome 159.0.8154.113（headless） |
| 被测二进制 | `target/release/mirador`（`mirador 4.2.0`） |

## 命令与结果

```bash
bash tests/run-all.sh
```

- `cargo test`：**406 passed**（243 单元 + 4 `archive_folder_zip` + 13 `archive_special_entries` +
  5 `directory_empty` + 1 golden + 2 `plugin_formats` + 138 `render_compat`）。
- 模块 feature 测试：16 个模块，**PASS=2149 FAIL=0**；settings 103（含 run/--from CLI、
  `settings-link <名字>`、全局设置页场景）、plugins 146、limits 51、archives 611、search 77、
  export 156、source 415、layout 299。
- 文档链接、CSS 基线、JS 基线、typecheck、fmt、clippy、代码规模门禁（生产文件 145 个 /
  测试文件 45 个 / 生产函数 1902 个；超限 0 项）、TTY Trust 11 项、源码页性能 4 项预算、
  artifact 冒烟 7 项全部通过；`ALL LOCAL CHECKS PASSED`（exit 0）。
- 全量摘要：[`evidence/2026-12-26/run-unit-model/full-run-summary.txt`](evidence/2026-12-26/run-unit-model/full-run-summary.txt)。
- 全量后视觉验收：Chrome 159 headless 1440×900 打开运行单元设置页与全局设置页截图；
  证据与说明见 [`evidence/2026-12-26/run-unit-model/README.md`](evidence/2026-12-26/run-unit-model/README.md)；
  `node tests/visual-walkthrough.mjs` 34 项全通过。

## 本轮改动（#246）

- 只有**运行单元**：`mirador run <名字> [--from <名字>]` 创建/读取 `instances/<名字>/settings.toml`，
  选项写回配置；`--profile` 与顶层直接启动入口删除；主端口冲突直接报错，`--port-tries` /
  `--settings-port` 删除；HTML 第二 origin 端口只在未信任且非 safe 启动/重启时检查。
- 两个设置页：`settings-link <名字>`（运行单元）与 `settings-link --global`（全局页），
  均按需进程 + `127.0.0.1:0` 临时端口 + 10 分钟链接/会话；`settings_revision`、
  `plugins_revision`、`trust_revision` 锁内校验，冲突 409。
- 插件开关存运行单元 `[plugins]`；`plugins.toml` 的格式化器路径/tools 与 `trust.toml` 全局共享。
- 文档：新增 ADR 0055，删 0050/0051，更新 README/manual/install/features/overview/
  plugin-architecture/AGENTS/夹具 README；`tests/features/settings.test.mjs` 重写为运行单元模型，
  harness 及 trust TTY / visual / perf / smoke 全改用 `run`。
- 本机完整验收记录与截图已写入报告；残留的旧内部类型名（`InstanceKind` 等）与
  `instances` CLI 的旧列名列为后续命名清理，不影响已验证入口。
