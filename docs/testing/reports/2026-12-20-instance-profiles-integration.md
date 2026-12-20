# 实例/profile 集成验收报告（2026-12-20）

> 历史快照说明：本报告是 PR #158 合并前的验收记录（当时分支 `fix/review-hardening`，基线 `76f1da6`，含未提交改动），合并后的提交是 `7c94b48`。文中 916/386/115 是当时的断言计数，后续计数以 [`docs/testing/selftest.md`](../selftest.md) 为准。

- 关联：F-126、F-129、ADR 0050、ADR 0051
- 模块夹具：`tests/fixtures/settings/README.md`、`tests/fixtures/plugins/README.md`
- 自动测试：`node tests/run-feature.mjs settings plugins`、`bash tests/run-all.sh`
- 类型：browser（真实二进制 + HTTP + headless Chrome 截图）

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-20 |
| 分支 / commit | `fix/review-hardening` @ `76f1da6`（含本轮未提交改动） |
| 平台 | macOS arm64 |
| Rust / Node / 浏览器 | rustc 1.96.0 / Node v22.22.3 / Google Chrome 159（headless） |
| 被测根 | `tests/fixtures/settings/root`、`tests/fixtures/plugins/root` |
| 启动方式 | 临时 `MIRADOR_CONFIG_DIR` + `target/release/mirador`，不写用户配置目录 |

## 集成场景结果

独立集成脚本使用真实 release 二进制启动临时主服务、按需设置进程、真实设置链接和 headless Chrome，共 29 项断言全部通过；测试结束后删除临时配置目录与测试实例，保留以下截图证据。

| 编号 | 场景 | 操作 | 预期 | 结果 | 证据 |
|---|---|---|---|---|---|
| F-126/F-129 | 按需设置进程与临时实例 | 不带 `--profile` 启动主服务，确认运行记录无设置 origin 且设置端口未监听；执行 `settings-link` 后才启动设置进程；打开顶栏 `info` 浮层 | 主服务不监听设置端口；按需设置进程提供设置页；顶栏只显示「临时实例」与运行码，不泄露绝对路径 | 通过 | `docs/testing/evidence/2026-12-20/instance/01-ephemeral-info-popover.png` |
| F-129 | 设置链接可复用 | 同一链接连续打开两次、再通过浏览器打开 | 10 分钟内均返回 303，不删除链接文件；首次会话仍有效 | 通过 | — |
| F-126 | 临时实例摘要卡 | 打开设置页 | 紧凑摘要卡显示临时实例、内存来源、首次保存命名 profile 提示；无根目录、无巨大路径框；URL 无查询状态标记 | 通过 | `docs/testing/evidence/2026-12-20/instance/02-settings-ephemeral-banner.png` |
| F-126 | 弹窗内重名校验 | 已存在 `aaa` profile 时点击保存，输入 `aaa` 并确认 | 错误「profile 已存在：aaa」直接显示在弹窗内，URL 保持干净，对话框保持打开，后台分组不展开 | 通过 | `docs/testing/evidence/2026-12-20/instance/03-profile-dialog-duplicate.png` |
| F-126/F-129 | 保存升格 profile | 输入新名称 `demo` 保存 | 创建 `instances/demo/settings.toml`；摘要卡变为共享 profile 与已保存；保存提示由服务端一次性渲染，刷新后消失；链接仍可复用 | 通过 | `docs/testing/evidence/2026-12-20/instance/04-settings-profile-saved.png` |
| F-126 | 保存并重启与 profile 优先级 | 点击「保存并重启」；正常启动带 profile 同时传入冲突命令行参数；保存新端口后重启 | 当前设置页立即失效并显示「设置会话已失效或服务已重启」；设置进程退出、旧链接不可用；命令行参数覆盖 profile 并在设置页标记原值，保存/保存并重启弹按设置页分组的二次确认，只列最终写入的名称与生效值；折叠分组摘要显示“已修改 N 项 / 命令行覆盖 N 项”标记，字段内显示原配置值；数字输入改为文本 numeric（光标落到末尾）；监听范围改为“仅本机 / 对外开放”两项选择；大小配置拆分为数值输入 + B/K/M/G 单位选择；输入框失焦即校验并显示行内错误，保存前整体校验阻止无效提交；确认弹窗加宽、按设置页分组、组内每行两项且窄屏单列、长路径按分隔符换行并可滚动；确认后当前生效值写入 profile、覆盖标记消失；重启只带 profile（继承环境变量/工作目录），改端口后旧端口停止、新端口服务 | 通过 | `docs/testing/evidence/2026-12-20/instance/05-save-and-restart-session-ended.png`、`docs/testing/evidence/2026-12-20/instance/10-settings-section-flags.png`、`docs/testing/evidence/2026-12-20/instance/11-settings-cli-override-mark.png`、`docs/testing/evidence/2026-12-20/instance/12-settings-inline-validation.png`、`docs/testing/evidence/2026-12-20/instance/13-settings-confirm-overrides-edits.png`、`docs/testing/evidence/2026-12-20/instance/14-settings-confirm-validation-error.png` |
| F-126 | TLS 配置状态与移除 | 上传/手动路径配置 TLS；在 HTTPS 设置页勾选移除 TLS，先保存再重启；另验证手动外部路径 | 未配置 TLS 不显示移除复选框；手动路径只存路径不复制文件；保存时清空路径、删除 profile 自管 `tls/cert.pem` 与 `key.pem`，外部路径文件保留；只保存时明确提示当前仍为 HTTPS、重启后切回 HTTP；重启后主服务切回 HTTP 且新设置链接为 HTTP；确认弹窗按“TLS 与诊断”分组只列最终值 | 通过 | `docs/testing/evidence/2026-12-20/instance/15-tls-configured-https-listener.png`、`docs/testing/evidence/2026-12-20/instance/16-tls-removal-confirmation.png`、`docs/testing/evidence/2026-12-20/instance/17-tls-removal-saved-waiting-restart.png` |
| F-129 | 多临时实例 | 同一根目录同时启动两个不带 `--profile` 的实例 | 两者均为临时实例、运行码不同、无 `instances/` 目录；顶栏浮层各自显示实例信息 | 通过 | `docs/testing/evidence/2026-12-20/instance/06-multi-ephemeral-info.png` |
| F-129 | 共享 profile 多实例 | 同一配置目录启动两个 `--profile shared` 实例（不同根目录） | 同时启动成功并共用 `instances/shared/`；共享 token 在两个设置 origin 独立建立会话；摘要卡标注共享 profile | 通过 | `docs/testing/evidence/2026-12-20/instance/07-shared-profile-banner.png` |
| F-126/F-129 | 共享 profile 快照与并发保存 | A 保存 `max_preview=4K`；A/B 并发保存 5K/6K；读取 B 设置页 | 文件写入且在并发保存后保持完整；B 仍显示启动时旧快照；两个保存均成功 | 通过 | — |
| F-126 | 端口预检 | HTML 端口等于主端口；HTML 端口被占用进程占用 | 均返回 400 中文错误，不写配置、不重启 | 通过 | — |
| F-126 | 共享 profile 重启隔离 | 对共享 profile 的 A 实例执行保存并重启 | 303 到干净 URL；A 重启后继续服务；B 实例继续服务；共享旧链接被撤销返回 404 | 通过 | — |
| UI 视觉 | 深色与移动端 | 共享 profile 设置页切换深色主题；390px 宽度刷新 | 摘要卡对比度、截断、复制图标与上下堆叠正常，无横向溢出 | 通过 | `docs/testing/evidence/2026-12-20/instance/08-shared-profile-banner-dark.png`、`docs/testing/evidence/2026-12-20/instance/09-shared-profile-banner-mobile.png` |

## 集成中发现并修复的问题

- 设置页已从主服务拆成按需独立进程：主服务不占设置页端口，`settings-link` 才启动设置进程；保存并重启立即让当前设置页失效并退出设置进程，主服务只带新 profile 重新执行；命令行覆盖与页面修改在保存前二次确认并写入 profile；保存成功提示移到配置摘要卡上方。

- 设置页刷新时 `pagehide` 的锁定请求可能在重新加载后清除会话 Cookie，导致刷新后看似页面仍在但随后保存提示会话过期。已改为锁定请求不清理 Cookie，服务端延迟确认锁定并忽略刚刷新过的会话；新增单测与集成回归覆盖刷新后继续保存。

- 移除 TLS 后只点“保存”时页面曾提前显示为 HTTP，但运行中的监听仍为 HTTPS；且移除后 profile 自管 `tls/` 下的证书私钥残留。已区分已保存配置与实际监听并显示“重启后切换”提示；只在已配置 TLS 时显示“移除 TLS 配置（改回 HTTP）”，勾选后禁用并忽略路径/上传字段；保存时清理 profile 自管 TLS 文件，同时保留外部绝对路径文件。

- 二次确认弹窗改为按设置页分组（服务、内容与预览、导出、TLS 与诊断、插件与能力），只列最终生效值，标签在上、值在下，长路径按分隔符换行，组内两项一行、窄屏单列；修复标题下多余横线与 `11K`/`50M` 等未格式化显示。

## 全量回归

`bash tests/run-all.sh` → `ALL LOCAL CHECKS PASSED`：168 单元 + 138 渲染兼容 + 32 golden 语料、15 个 feature 模块 916 项断言（`settings` 386、`plugins` 115）、10 项 TTY Trust、4 项源码性能预算、7 项 artifact 冒烟全部通过；web typecheck、fmt、clippy、文档链接、CSS/JS 基线通过。

## 覆盖缺口与结论

- 仅在本机 macOS arm64 + Chrome 159 headless 验证；Windows/Linux 文件锁、路径截断与真实浏览器差异未做人工视觉验收。
- 结论：临时/持久实例、profile 弹窗校验、可复用设置链接、保存/保存并重启、共享 profile 多实例、端口预检与摘要卡视觉均通过集成与全量自动回归；无阻塞发布问题。
