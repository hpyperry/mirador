# 设置页与受控重启

- Status: accepted（2026-12-19；2026-12-20 按 ADR 0050 更新实例配置与链接定位）

## 背景

命令行参数覆盖监听地址、端口、根目录、预览上限、导出限制、安全模式、Trust 与
TLS 等配置。修改这些参数通常要重新启动进程，浏览器端也缺少一个能同时查看当前
生效值与来源的入口。

## 决定

1. 设置页不再由顶栏入口或主站路由进入。服务启动时单独监听设置页端口
   （`--settings-port` 可指定并随当前实例的 `settings.toml` 持久化，默认主端口 +2，
   冲突时顺延），形成独立 origin；主 origin 完全移除 `/settings` 路由，不带标记的
   `/settings` 仍按普通文件路径处理。settings origin 只提供 `/settings`、
   `/settings/lock` 与设置页所需内嵌资产，不提供根目录文件、搜索、导航或主站页面；
   页面只保留独立的“设置”页头与设置表单，不带全站顶栏/导航/搜索/主题外壳。设置页
   按普通文档滚动，不受主站固定外壳的 `overflow-y: hidden` 约束；页头保持 sticky。
   设置响应带 `frame-ancestors 'none'` 与 `X-Frame-Options: DENY`，没有有效会话访问
   返回 404 纯文本。
2. 配置分全局共享与 profile 两层（详见
   [ADR 0050](0050-instance-config-and-runtime-registry.md) 与
   [ADR 0051](0051-ephemeral-instances-and-shared-profiles.md)）：`plugins.toml` 与
   `trust.toml` 留在基础配置目录全局共享；不带 `--profile` 的临时实例不创建实例
   配置文件，参数与 root 保存在内存；`--profile <名称|目录>` 的共享 profile 包含
   `settings.toml`、`tls/`、`settings-link.toml`，可由多个实例同时加载。根目录在
   设置页只读，只由启动参数、当前目录或 profile 已保存的根目录决定；打开设置页
   不创建文件，首次保存才写盘，临时实例首次保存必须命名一个新 profile。
3. 命令行参数只覆盖本次运行；profile 配置文件提供默认值。保存后进行服务端受控重启：
   Unix 清理运行文件并释放存活锁后以当前根目录和生效的 `--profile` 重新 exec 自身，
   Windows 启动新进程后退出；重启后读取当前 profile 配置并生成新运行码。
4. 每次启动生成短运行码并写入运行目录，普通页面顶栏的实例信息浮层显示实例类型、
   profile 名称与运行码（不显示根目录和绝对路径）；管理员
   也可通过 `mirador instances` 查看在线实例的运行码、类型、根目录、端口和配置目录。
   `mirador settings-link <运行码>` 从运行记录读取设置页 origin；持久实例在该 profile
   目录、临时实例在 `run/<运行码>.link.toml` 写入设置链接：随机令牌只保存 SHA-256 哈希与 10 分钟过期，
   10 分钟内可重复打开，重新生成链接或“保存并重启”成功后失效
   时间（0600），终端打印带 `access=<token>` 的完整链接。不再支持 `--url`；找不到
   运行码、运行文件或设置页不可达时直接报错。再次生成会替换该实例旧链接。首次 GET
   带令牌链接时原子消费记录、清空已有会话并签发新的 HttpOnly、SameSite=Strict
   进程内会话 Cookie（10 分钟），303 跳转到不带令牌的 `/settings?__mirador=settings`；
   同一链接第二次访问或过期链接返回 404，旧会话在打开新链接、离开设置页、过期或
   服务重启后失效；刷新页面保留会话，会话过期或重启后页面显示明确的失效提示而不是
   跳到 404。表单仍要求每进程随机 CSRF 令牌与同源 `Origin`；无效输入在原页面回显
   错误，不写配置。
5. 设置页可配置的字段：host / port / port-tries / html-port / settings-port、safe、
   max-preview、no-search、trusted、security-level、导出上限/页数/深度、TLS
   证书与私钥文件、verbose；root 只读展示。插件与能力区域可开关非核心插件并配置
   各系统工具插件卡片内的可展开“路径配置”（保存到全局 `plugins.toml` 的
   `[plugins]` 与 `[formatter_paths]`，保存带版本校验防止多实例覆盖）：可手动填写
   服务器绝对路径，也可选择本机可执行文件上传，保存到基础配置目录全局共享的
   `tools/<command>-<内容哈希>` 并自动写入路径，两者同时提供时上传文件优先。`safe` 与
   untrusted 根的可写性由设置链接换取的会话与令牌约束，不依赖根目录是否受信任。
   TLS 支持手动填写服务器绝对路径，或使用 multipart 文件选择器上传，上传文件
   保存到实例目录 `tls/cert.pem` 与 `tls/key.pem`（0600），两者同时提供时上传文件
   优先；保存时用 `load_tls` 校验证书与私钥匹配，允许只替换其中一个或勾选移除
   TLS。
6. 设置页提供“保存”和“保存并重启”两个按钮：提交时都先校验根目录、TLS、监听
   地址解析、主端口与设置页端口冲突/占用，失败在表单内报错且不写配置；通过后保存
   实例 `settings.toml`、合并写入全局 Trust 当前根条目与经版本校验的全局插件配置。
   “保存”只落盘并更新设置页展示快照，不触发重启、不失效会话，页面提示“设置已保存，
   尚未重启”，运行中的服务行为保持不变；“保存并重启”触发受控重启。重启会清空
   内存会话，页面轮询发现会话失效后显示重新生成链接的提示；端口变化时提示使用
   新地址。

## 后果

- 新增配置目录环境变量，测试与自动化会使用独立临时配置目录；多实例配置隔离、
  运行码与运维命令见 ADR 0050。
- 无界面运维通过 `mirador instances` 获取运行码，再执行
  `mirador settings-link <运行码>`；远程部署时通过 SSH 或同一配置目录执行，反向
  代理或 NAT 需要单独暴露设置页端口。配置目录环境变量需与服务进程一致。
- 重启期间现有请求会中断；进程管理器的自动拉起与自定义启动参数应通过实例
  配置文件管理。
- 复测夹具 `tests/fixtures/settings/README.md`；自动测试
  `node tests/run-feature.mjs settings`。
