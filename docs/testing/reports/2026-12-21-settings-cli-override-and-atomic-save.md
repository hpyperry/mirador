# 设置命令行覆盖基线与保存失败原子性验收报告（2026-12-21）

- 关联：Issue #159、#163 / F-126、F-129
- 模块夹具：`tests/fixtures/settings/README.md`
- 自动测试：`node tests/run-feature.mjs settings`（395 项）
- 类型：browser（全量后自动截图对比）

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-21 |
| 分支 / commit | `fix/atomic-settings-save` @ `7c94b48` + 本轮改动 |
| 平台 | macOS arm64 |
| Rust / Node / 浏览器 | rustc 1.96.0 / Node v22.22.3 / Google Chrome 159（headless） |
| 被测根 | `tests/fixtures/settings/root`；临时 profile，启动参数含 `--host 127.0.0.1 --port <p> --port-tries 0 --trust --profile <fresh>` |

## 结果

| 编号 | 场景 | 操作 | 预期 | 结果 | 证据 |
|---|---|---|---|---|---|
| #163 / F-126 | 新 profile 的命令行覆盖标记 | `--host 127.0.0.1`（等于默认值）、非默认 `--port`、`--port-tries 0`、非默认 `--root` | host 不标覆盖；port 显示「默认值：8000」、port_tries 显示「默认值：10」、root 显示默认根目录、trusted 显示「默认值：不信任」；不再出现「未设置（使用默认值）」；汇总 4 项 | 通过 | `docs/testing/evidence/2026-12-21/settings/00-before-user-report.webp`（修复前用户截图）、`docs/testing/evidence/2026-12-21/settings/01-override-marks-after.png` |
| #163 / F-126 | 确认弹窗的 CLI 变更与覆盖标记一致 | 点“保存” | 弹窗列出 4 项：服务 3（port / port_tries / root）、内容与预览 1（trusted），与标记一致 | 通过 | `docs/testing/evidence/2026-12-21/settings/02-confirm-dialog-cli-overrides.png` |
| #163 / F-126 | 保存后覆盖标记清空 | 在确认弹窗点“确认保存” | 显示“设置已保存，尚未重启”，返回 `?__mirador=settings`，覆盖标记 0 项 | 通过 | `docs/testing/evidence/2026-12-21/settings/03-after-save-overrides-cleared.png` |
| #159 / F-129 | stale `plugins_revision` 的保存原子性 | 同一配置目录下 A/B 两个 profile；A 保存并改写 `plugins.toml`（表单带旧 revision），B 用打开过的旧页面提交 | B 返回 409 并显示中文冲突错误；`settings.toml`、`trust.toml`、`plugins.toml` 与提交前逐字节一致 | 通过 | `docs/testing/evidence/2026-12-21/settings/04-stale-revision-conflict.png`、`docs/testing/evidence/2026-12-21/settings/evidence-checks.txt`（前后 sha256） |
| 全量回归 | `bash tests/run-all.sh` | — | `ALL LOCAL CHECKS PASSED`：170 单元 + 138 渲染兼容 + 32 golden、15 模块 929 项、TTY 10、性能 4、artifact 7 | 通过 | `docs/testing/selftest.md` |

## 说明

- #159 修复前先补失败断言：`settings` 2 条失败（stale 保存后 `settings.toml` / `trust.toml` 已被写），修复后 `settings` 395/395。plugins 配置改为 prepare（锁内校验 revision、写临时文件）→ commit 两阶段，settings/trust 等校验与准备都在写入之前。
- #163 修复：无 stored 值时以内置默认值为基线；大小按解析后的字节比较（20M == 20480K）；确认弹窗 `baseline_map` 共用同一基线；启动 cwd 写入 runtime record 的 `default_root`，供独立设置进程比较 root 默认值。
- #159 截图中的红色冲突错误显示在确认弹窗内部，这是既有的弹窗校验约定；文件“未被改写”的字节级结论见 `evidence-checks.txt`。
- 全量在 macOS 沙箱下需要 pty 权限运行 `trust-tty.sh`，本轮以完整访问权限运行 `bash tests/run-all.sh`；`tests/baseline-probe.mjs` 改为始终使用临时 Chrome profile，避免依赖用户默认 Chrome 数据目录。

## 覆盖缺口与结论

- 仅 macOS arm64 + Chrome 159 headless 截图验证；Windows/Linux 由 CI 自动测试覆盖，无人工视觉验收。
- root 的默认值判断依赖新 runtime record 的 `default_root`；旧记录缺少该字段时回退到 effective root，不虚构覆盖。
- 结论：#159、#163 的自动断言与浏览器证据全部通过，全量验收通过。
