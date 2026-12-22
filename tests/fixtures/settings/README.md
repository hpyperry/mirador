# 设置页与重启

- 对应功能：F-126、F-129
- 夹具根：`tests/fixtures/settings/root/`

启动：

```bash
cargo build --release
MIRADOR_CONFIG_DIR=/tmp/mirador-settings-config ./target/release/mirador --root tests/fixtures/settings/root --trust --port 8003 --port-tries 0
MIRADOR_CONFIG_DIR=/tmp/mirador-settings-config ./target/release/mirador instances
MIRADOR_CONFIG_DIR=/tmp/mirador-settings-config ./target/release/mirador settings-link <运行码>
```

顶栏调色盘按钮右侧的 `info` 按钮打开实例信息浮层，显示实例类型、profile 名称与当前实例短运行码（不显示根目录或绝对路径）；`instances` 列出在线实例的运行码、类型、配置标识、根目录、端口与配置目录；`mirador settings-link <运行码>` 会打印 10 分钟内可重复打开的设置链接。非 TTY 下 `instances` 保持 7 列完整 TSV，设置页未启动时设置页列显示 `未启动（mirador settings-link <运行码>）`；`--json` 输出完整字段；TTY 宽终端列对齐、窄终端多行摘要，长路径截断为 `…` 并提供完整值获取方式（`--json`/重定向）。不带 `--profile` 启动为临时实例，不创建实例配置文件，可在一个根目录下同时启动多个；主服务不监听设置页端口；只有运行 `settings-link` 才按需启动独立设置进程并打印

链接，设置进程在独立端口/origin 提供页面（默认主端口 +2，可用 `--settings-port`
并在 profile 设置页持久化），不再支持 `--url`。刷新、重新打开或多标签页可用，
重新生成链接、主服务退出或“保存并重启”后设置进程退出、旧链接失效；保存并重启
只带 profile 重新启动主服务。显式命令行参数覆盖 profile 字段时设置页会打标记并在保存/保存并重启前弹出加宽二次确认（按设置分组、组内每行两项，只列最终写入的名称与生效值，不展示原值或来源；长路径按分隔符换行），确认后把当前生效值写入 profile 并清除标记。持久实例使用 `--profile <名称|目录>`，多个实例可共享同一 profile，配置文件在基础配置目录的 `instances/<名称>/` 或指定目录；临时实例首次在设置页保存时必须填写 profile 名称并创建该 profile。

- 自动测试：`node tests/run-feature.mjs settings`

## 人工复测

1. 确认顶栏没有设置按钮；主站 `/settings?__mirador=settings` 应为 404，设置页运行在独立端口且页面不带全站顶栏。
   终端里运行 `mirador instances`：宽终端应看到列对齐表格，窄终端（如 `COLUMNS=60`）应看到多行摘要与 `mirador settings-link <运行码>` 下一步；长路径被截断时可用 `mirador instances --json` 或重定向查看完整值；设置页尚未启动时状态不应为空。
2. 不带 `--profile` 启动两个同 root 实例都应成功，运行码不同，`instances` 两者类型均为「临时」、配置标识为「无（内存配置）」、配置目录为「—」；基础配置目录下不应出现 `instances/`。
3. 运行 `settings-link` 打开临时实例的设置链接，应进入只保留“设置”页头的独立设置页，横幅显示临时实例与内存来源；链接状态位于 `run/<运行码>.link.toml`，10 分钟内刷新、重新打开或重新粘贴同一链接都应有效。
4. 临时实例设置页表单里不应有内联 profile 名称输入框；点击“保存”或“保存并重启”应弹出对话框要求填写 profile 名称，取消不发请求；不合法名称与已存在重名都应在对话框内直接报错，页面其余分组保持折叠且不顶部报错；确认新名称保存后应创建 `instances/<名称>/settings.toml`，横幅变为共享 profile，重启后继续使用该 profile。
5. 修改 `预览上限` 与导出限制后点击“保存”，页面提示“设置已保存，尚未重启”，当前会话保持有效且服务行为未变；再点击“保存并重启”后旧会话失效，页面提示重新生成链接；重新打开新链接应显示保存值。
6. 端口与根目录：占用主端口启动触发回退后，设置页端口字段应显示实际回退端口，HTML 第二 origin / 设置页自动端口应显示实际绑定值；不变更直接保存后 `settings.toml` 中主端口为实际回退值、`html_port`/`settings_port` 仍缺省（auto），不对自动端口写入实际值。只保存改端口/根目录后，当前服务仍在原端口与原根目录提供内容，“运行状态”卡的“当前运行”不变而“已保存待重启”显示新值；重启后新端口/新根目录生效。根目录字段可编辑，默认当前目录、profile 与显式 `--root` 三种来源都可修改；显式 `--root` 保存后清除覆盖，保存并重启只带 profile。更改根目录时 Trust/安全级别按新根目录在 `trust.toml` 的既有条目解析（同一次保存中明确修改的字段写入新根条目）；不存在、非目录或不可读的根目录应报错且不写 profile。
7. TLS 证书与私钥既可手动填写服务器绝对路径（只保存路径、不复制文件），也可用文件选择器上传 PEM 文件保存到 profile 配置目录 `tls/`（同时提供时上传优先）；相对路径或不存在的路径应报错；临时实例首次保存上传 TLS 时，重启后 `settings.toml` 中的路径应指向最终 profile 目录。仅在已配置 TLS 时显示“移除 TLS 配置（改回 HTTP）”，勾选后禁用路径/上传字段；保存后清空配置并删除 profile 自管 `tls/` 下的证书私钥，外部路径文件保留；只保存未重启时页面需提示当前监听协议与重启后切换目标。
8. 在 `/small.txt` 验证新上限是否生效；确认全局共享配置路径仍指向基础配置目录的 `plugins.toml`、`trust.toml`。
9. 不带 CSRF 令牌或跨站 Origin 提交设置应返回 403。
10. 多实例回归：两个实例同时使用 `--profile shared` 指向不同根目录都应启动成功且共用同一配置目录；同一浏览器两个标签页分别打开各自设置链接，刷新后保持各自会话；A 保存 profile 后 B 仍按启动快照运行，重启后才读到新值；A 实例保存全局插件路径后，B 实例用旧页面保存应提示版本冲突且不覆盖 A 的值；两个根目录的 Trust/安全级别应分别保留；A 实例保存并重启时 B 实例仍正常浏览且设置会话不失效。
11. 资源限制（F-132）：设置页「资源限制」分组显示默认 200M / 1G / 20000 / 100M / 4G、2000 / 1200 / 40 / 200 / 5、256M、256M / 32M / 2；大小类字段是数值 + B/K/M/G 单位控件。把任一项改为 `0` 或非法值，失焦/保存都会在字段或确认弹窗内报“必须大于 0（0 不表示不限制）”，不写 `settings.toml`；合法修改保存后写入 Profile，重启后生效（详见 [limits 夹具](../limits/README.md)）。
12. 以 `--profile` 启动并传入 `--archive-*` / `--search-*` / `--folder-zip-*` / `--format-*` 时，对应字段显示“命令行覆盖 · 原配置值/默认值”标记，确认弹窗把变更归入「资源限制」分组；保存后覆盖标记清除，只带 profile 重启仍使用已保存值。

## 清理

- 停止临时服务并删除临时配置目录；自动测试使用临时副本与临时配置目录。
