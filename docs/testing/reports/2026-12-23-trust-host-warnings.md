# Trust 与局域网暴露后果说明 手工验收报告（2026-12-23）

- 关联：Issue #162 / F-03 / F-07
- 模块夹具：`tests/fixtures/security/README.md`
- 自动测试：`node tests/run-feature.mjs security`、`bash tests/trust-tty.sh`
- 类型：browser（全量后自动截图/动图对比，必须）

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-23 |
| 分支 / commit | `fix/trust-host-warnings` @ `59e3858` + 未提交工作树改动 |
| 平台 | macOS 27.2.1 arm64 |
| Rust / Node / 浏览器 | rustc 1.96.0 / Node v22.22.3 / Chrome for Testing 159.0.8154.112（headless） |
| 被测根 | `docs/`（`./target/release/mirador --root ./docs --host 127.0.0.1 --port 8162 --trust`）与 `tests/fixtures/security/root` |

## 结果

| 编号 | 场景 | 操作 | 预期 | 结果 | 证据 |
|---|---|---|---|---|---|
| F-07 | 启动 TTY Trust 询问 | 无已存配置时在 pty 启动 | 询问前置一行说明「信任 = 允许 HTML 同源脚本运行」，再问「是否信任该目录？」 | 通过 | `docs/testing/evidence/2026-12-23/trust-host-warnings/tty-prompt.txt` |
| F-07 | CLI `--trust` 帮助 | `mirador --help` | 写明信任允许 HTML 在主站点无 CSP、以同源脚本运行 | 通过 | `cli-help.txt`（第 67–68 行） |
| F-07 | 设置页 Trust 说明 | 设置页「内容与预览」展开 | 复选框下方说明同源脚本后果，并澄清 Trust 不是访问控制、raw/download 仍可读 | 通过 | `settings-trust-note.png` |
| F-03 | CLI `--host` 帮助 | `mirador --help` | 写明 `0.0.0.0` 无认证、整个 root 可读 | 通过 | `cli-help.txt`（第 11–12 行） |
| F-03 | 设置页监听范围说明 | 设置页「服务」展开 | 下拉下方写明对外开放无登录认证、局域网可直接读整个根目录（含隐藏文件与 .git） | 通过 | `settings-host-note.png` |
| F-03 | install 指南 | 打开 `/guides/install.md` 的「运行」段 | 正文与参数表都提示 `0.0.0.0` 无认证、整个 root 对局域网可读、第二 origin 镜像含隐藏文件与 .git | 通过 | `install-host-warning.png` |
| F-07 | install 指南 Trust 段 | 打开「Trust：为什么第一次打开会问一次」 | trusted 写明 HTML 同源脚本可读全站数据；untrusted 写明 raw/download 仍可读原文 | 通过 | `install-trust-section.png` |
| F-07 | 自动回归 | `node tests/run-feature.mjs security`、`bash tests/trust-tty.sh`、`bash tests/run-all.sh` | security 27 项、TTY trust 11 项、全量 16 模块 2636 项、cargo test 402 项全过 | 通过 | `docs/testing/evidence/2026-12-23/trust-host-warnings/full-run-summary.txt` |

## 覆盖缺口与结论

- 文案层改动，未改 Trust/CSP/第二 origin 行为；行为回归由 `security`、`settings` 模块与 TTY trust 测试覆盖。
- `--host` 说明只在文档、CLI 帮助与设置页展示，没有新增认证或访问控制。
- 是否把「渲染 Markdown 权限」与「允许 HTML 脚本执行」拆成两个决定，按 Issue #162 另行讨论，不在本报告范围。
