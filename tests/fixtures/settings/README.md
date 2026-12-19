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

页面底部显示当前实例短运行码，`instances` 列出在线实例的运行码、配置目录、根目录与端口；`mirador settings-link <运行码>` 会打印 10 分钟内有效的一次性设置链接。设置页运行在独立端口/origin（默认主端口 +2，可用 `--settings-port` 并在实例设置页持久化），链接使用运行记录中的实际设置页地址，不再支持 `--url`。只有运行 `settings-link` 才会打印链接；链接打开一次后失效。默认实例配置目录按规范化根目录哈希放在基础配置目录的 `instances/root-<hash>/`，也可用 `--profile <名称|目录>` 指定。

- 自动测试：`node tests/run-feature.mjs settings`

## 人工复测

1. 确认顶栏没有设置按钮；主站 `/settings?__mirador=settings` 应为 404，设置页运行在独立端口且页面不带全站顶栏。
2. 运行 `settings-link` 打开一次性链接，应进入只保留“设置”页头的独立设置页；再次打开同一链接应失效。
3. 离开设置页后访问 `/settings?__mirador=settings` 应返回 404；重新运行 `settings-link` 才能再次进入。
4. 修改 `预览上限` 与导出限制后点击“保存”，配置写入实例 `settings.toml`，页面提示“设置已保存，尚未重启”，当前会话保持有效且服务行为未变；再点击“保存并重启”后旧会话失效，页面提示重新生成链接；重新打开新链接应显示保存值。
5. TLS 证书与私钥既可手动填写服务器绝对路径，也可用文件选择器上传 PEM 文件保存到实例配置目录 `tls/`（同时提供时上传优先）；相对路径或不存在的路径应报错。
6. 在 `/small.txt` 验证新上限是否生效；确认设置写入实例配置目录的 `settings.toml`，全局共享配置路径仍指向基础配置目录的 `plugins.toml`、`trust.toml`。
7. 同一根目录再次启动应被实例锁拒绝（提示使用 `--profile`）；`--profile <名称>` 或 `--profile <目录>` 可启动第二个实例，`instances` 能同时看到两者。
8. 不带 CSRF 令牌或跨站 Origin 提交设置应返回 403。
9. 多实例回归：同一基础配置目录下分别启动默认实例与 `--profile second` 实例（可用不同根目录），`mirador instances` 应同时列出两者；同一浏览器两个标签页分别打开两个实例设置链接，再刷新各自页面仍保持各自会话；A 实例保存全局插件路径后，B 实例用旧页面保存应提示版本冲突且不覆盖 A 的值；两个根目录的 Trust/安全级别应分别保留；A 实例保存并重启时 B 实例仍正常浏览且设置会话不失效。

## 清理

- 停止临时服务并删除临时配置目录；自动测试使用临时副本与临时配置目录。
