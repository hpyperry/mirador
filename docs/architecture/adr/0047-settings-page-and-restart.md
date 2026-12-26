# 设置页与受控重启

- Status: accepted（2026-12-19；2026-12-26 按 ADR 0055 更新为运行单元与全局两层设置页）
- 相关：[ADR 0055](0055-run-unit-model.md)、[ADR 0049](0049-plugin-capability-model.md)

## 背景

监听地址、端口、根目录、预览上限、导出限制、安全模式、Trust 与 TLS 这些配置不能
都靠重启时重新敲命令行。需要一个不依赖主站登录、只能从本机受控入口进入的设置页，
并且修改配置不能影响正在提供服务的监听参数。

## 决定

1. 设置页不由顶栏入口或主站路由进入。主 origin 没有 `/settings` 路由，不带标记的
   `/settings` 仍按普通文件路径处理。设置页由按需进程在 `127.0.0.1:0` 取系统临时
   端口、形成独立 origin；只提供 `/settings`、`/settings/lock` 与设置页内嵌资产，
   不提供根目录文件、搜索、导航或主站外壳。响应带 `frame-ancestors 'none'`、
   `X-Frame-Options: DENY`、同源 `Referrer-Policy` 与 per-response CSP。
2. 有两种设置页与两种链接（细节见 [ADR 0055](0055-run-unit-model.md)）：
   `mirador settings-link <名字>` 编辑该运行单元的 `settings.toml`（含插件开关）；`mirador settings-link --global` 是独立全局页面，
   只改 formatter 路径/工具、格式化器上传上限与 Trust；全局页只提供「保存」，不提供运行单元页的「保存并重启」。两个进程/链接互不影响，全局页不需要主服务。
3. 设置页显示当前运行值、已保存待重启值与可编辑字段。端口配置只有主端口与
   HTML 第二 origin 端口；设置页端口不进入配置/页面。保存前校验根目录、TLS、
   监听地址解析与主端口占用；HTML 端口只在未信任且非 safe 的真实启动/重启检查。
4. 链接与会话：随机令牌文件只存 SHA-256 哈希与 10 分钟过期（0600）；10 分钟内可
   重复打开并 303 到干净的 `/settings?__mirador=settings`。Cookie HttpOnly、
   SameSite=Strict，绑定链接哈希与过期时间；重新生成链接、离开设置页或重启后失效。
   表单要求每进程 CSRF 令牌，并在请求带 Origin 时要求同源 Origin；过期页面显示重新生成链接的明确提示，
   不跳 404 空白页。
5. 设置页打开时从磁盘 `settings.toml` 重建可编辑初始值（加默认值），不使用可能
   过期的运行快照；运行快照只用于「当前运行」/「已保存待重启」的展示。保存时在
   文件锁内比对必需的 `settings_revision`（全局页则比对 `plugins_revision` 与
   `trust_revision`）：缺字段返回 400，不一致返回 409 并提示刷新；校验通过前不写
   TLS 或上传工具文件。
6. 运行单元设置页提供「保存」与「保存并重启」：保存只原子落盘并更新展示快照，不改正在运行的
   根目录/端口，不结束会话；保存并重启写重启请求并让主进程以同一运行单元名重新
   启动（不重放旧的临时命令行选项，读取已持久化配置）。重启会关闭旧设置链接与
   会话，旧页面显示失效提示。运行中的主进程不改当前监听，只由重启生效。
   全局设置页只有「保存」，不触发重启。
7. 插件开关写入该运行单元的 `[plugins]`。Trust/安全级别只在全局设置页编辑；
   全局设置页使用带版本校验的 `plugins.toml` 与 `trust.toml` 保存；
   formatter 路径可手动填写服务器绝对路径，或上传文件到全局 `tools/`；
   `format_max_upload_bytes` 由全局页的「格式化器上传上限」保存，运行单元页不提供该字段。

## 后果

- 运维通过 `mirador settings-link <名字|--global>` 访问设置页；远程部署需 SSH 或在
  同一配置目录执行，反向代理/NAT 要单独暴露临时端口，链接里的 access token 是
  访问边界。
- 配置目录来自 `MIRADOR_CONFIG_DIR` 或平台配置目录；自动测试
  `node tests/run-feature.mjs settings`，夹具 `tests/fixtures/settings/README.md`。
