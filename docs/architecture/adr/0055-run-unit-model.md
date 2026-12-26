# 运行单元模型：独占 settings.toml、`--from` 复制与两层设置页

- Status: accepted（2026-12-26，#246）；取代并删除 ADR 0050、0051
- Date: 2026-12-26
- 相关：#246、[设计草案](../../research/run-unit-model-design.md)、
  [ADR 0047](0047-settings-page-and-restart.md)

## 结论

只保留**运行单元**：用户命名、名字即身份、重名报错。不再有 profile、模板、临时/持久
实例、共享 profile，也不再区分运行码与实例码。一个运行单元独占一份
`<配置目录>/instances/<名字>/settings.toml`；想复用一份配置就用 `--from` 复制出新的
运行单元，不共享可写配置。

全局配置仍是 `<配置目录>/plugins.toml`（插件提供者/格式化器路径）、`trust.toml`
（按 root 的信任与安全级别）与 `tools/`（上传的工具）。

## 命令与端口

- `mirador run <名字> [--from <已有名字>] [选项…]`：准备配置后前台运行。新名字用默认值
  加选项生成 `settings.toml`；同名且没有在运行时再次 `run`，读取已有配置并把本次选项
  写回该文件（没有“只本次生效的命令行覆盖”）；已在运行时再 `run` 只打印运行信息并
  退出 0，不写回本次选项。`--from` 复制源配置再叠加选项，目标已存在时报错。同一运行
  单元同一时刻只允许一个进程。
- `mirador settings-link <名字>` 与 `mirador settings-link --global`。
- 主端口冲突直接报错（`端口 x 已被占用，请用 --port 换一个端口`），不自动顺延；
  `--port-tries` 与设置页端口字段/配置已删除。
- HTML 第二 origin 端口只在 root 未信任且非 safe、真正启动/重启时检查冲突；trusted
  或 `--safe` 时忽略。冲突报错并提示用 `--html-port` 换一个端口，不顺延。
- 设置页进程每次 `settings-link` 都在 `127.0.0.1:0` 上取系统临时端口；实际端口写进
  链接，不写配置。

## 配置分层

| 层 | 内容 |
|---|---|
| 运行单元 `settings.toml` | host、root、port、html_port、safe、no_search、预览/导出/资源限制、verbose、TLS 路径、`[plugins]` 开关 |
| 全局 `plugins.toml` / `tools/` | 插件提供者、格式化器路径、格式化器上传上限、上传工具 |
| 全局 `trust.toml` | 按 root 的 trusted 与 security_level |

插件开关存在各运行单元的 `[plugins]` 中（存关闭项），只影响该单元；格式化器路径、
上传上限、工具与 Trust 仍是全局共享。各单元配置互不影响。

## 两个设置页

- **运行单元设置页**：`settings-link <名字>` 生成，只改该运行单元的 `settings.toml`
  （含插件开关），不写全局配置，也不显示格式化器上传上限。
- **全局设置页**：`settings-link --global` 生成，不绑定运行单元；编辑 formatter
  路径/工具、格式化器上传上限与 Trust 条目；formatter 路径沿用实例设置的一行输入
  + 文件上传控件，
  Trust 行可手动编辑路径、信任开关与安全级别并添加/删除；不提供运行单元字段，
  也不再显示插件提供者区块。
- 两者都是独立的按需进程，只有 `/settings`、`/settings/lock` 与设置页内嵌资产；
  页面不带主站顶栏/导航/搜索。链接随机令牌只存 SHA-256 哈希与 10 分钟过期，可重复
  打开并 303 到干净的 `?__mirador=settings`；会话 Cookie 为 HttpOnly、
  SameSite=Strict，绑定链接哈希与过期时间，重新生成链接、离开设置页或重启后失效。
  两套页面/链接互相独立。保存要求 CSRF 与同源 Origin。
  两个页面的普通「保存」在确认成功后原地显示现有风格的「保存成功」Toast（1 秒内
  消失），不重载页面；运行单元页仍保留「保存并重启」，其重载与失效流程不变。

## 并发与磁盘来源

- 运行单元 `settings.toml`：隐藏 `settings_revision`（文件字节 SHA-256），保存时在
  文件锁内比对，不一致返回 409 并提示刷新；不写文件、不触发重启。设置页打开/刷新
  的可编辑初始值来自磁盘上的 `settings.toml`（加上默认值），不清用运行快照。
- 全局 `plugins.toml` 保留 `plugins_revision` 锁内校验；全局设置页另带
  `trust_revision`，同样以 409 拒绝过期页面覆盖。

## 后果

- 不兼容旧模型与旧参数；本机旧配置已移走。旧的 profile/临时实例与运行码语义不再
  作为产品模型；`run <名字>`、`settings-link <名字>` 与全局链接是入口。
- 覆盖的自动测试：`tests/features/settings*.mjs`（含 settings-global）、
  `tests/features/plugins.test.mjs` 的单元隔离场景；复测夹具见
  `tests/fixtures/settings/README.md`。
- 数据目录来自 `MIRADOR_CONFIG_DIR` 或平台配置目录；重启由保存并重启触发，新进程以
  运行单元名重新读取配置。
