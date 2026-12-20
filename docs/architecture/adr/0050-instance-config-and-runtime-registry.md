# 实例配置隔离、运行码与实例运维

- Status: accepted（2026-12-20），由 [0051](0051-ephemeral-instances-and-shared-profiles.md) 修订

## 背景

早期所有 mirador 进程共用配置目录根下的 `settings.toml`、`settings-link.toml` 和
`runtime-origin`。同一台机器同时启动两个服务时会争用端口、覆盖根目录配置、抢走
一次性设置链接，设置页重启也可能读到另一个实例刚保存的配置。插件开关与格式化器
路径属于跨实例共享的机器级配置，不应随实例隔离；Trust 按根目录记录，也不应因
`--profile` 不同得出相反结论。

## 决定

1. **配置分两层**。基础配置目录沿用平台默认（macOS
   `~/Library/Application Support/mirador/`、Linux `$XDG_CONFIG_HOME/mirador/`
   或 `~/.config/mirador/`、Windows `%APPDATA%\mirador\config\`）并可用
   `MIRADOR_CONFIG_DIR` 覆盖。根下保留全局共享的 `plugins.toml` 与 `trust.toml`：
   前者保存所有实例共享的插件开关与 `[formatter_paths]`；后者按规范化根目录保存
   Trust 与安全级别，写入时对 `trust.lock` 加文件锁并只合并当前根目录条目。
   `plugins.toml` 保存带版本校验：设置页表单带文件内容哈希，锁内比对失败返回
   409 并提示刷新，避免两个实例的旧表单互相覆盖。
2. **临时实例与共享 profile**。按 0051，不带 `--profile` 启动的是临时实例，不创建
   实例配置文件、`tls/` 或 `settings-link.toml`，参数与 root 只保存在内存。
   `--profile <名称>` 使用 `<基础目录>/instances/<名称>/`；`--profile <路径>`（绝对
   路径或带分隔符的相对路径）直接把该目录当作 profile 配置目录，不存在时首次保存
   再创建，已有 `settings.toml` 直接读取，传入文件则报错。profile 目录保存
   `settings.toml`、`tls/` 与 `settings-link.toml`；多个实例可以同时加载同一个
   profile，各自使用配置快照，保存时对 `settings.toml` 加文件锁原子写，重启后
   生效。根目录由启动参数、当前目录或 profile 里记录的 root 决定（命令行显式
   `--root` 优先），设置页中根目录只读，保存时写入当前实例根目录。
3. **实例存活锁与运行码**。每个进程启动时生成 8 位短运行码，按运行码持有
   `<基础目录>/run/locks/<运行码>.lock` 直到退出；不按 root 或 profile 加实例锁，
   同一 root 或同一 profile 可以同时运行多个实例。设置页上传的外部可执行工具保存
   到基础配置目录全局共享的 `tools/<command>-<内容哈希>`（0600→0755 可执行，Windows 加
   `.exe`）并把绝对路径写入全局 `plugins.toml` 的 `[formatter_paths]`。每次启动写入
   `<基础目录>/run/<运行码>.toml`（0600、原子替换），记录 PID、版本、根目录、实例
   类型、可选 profile 与配置路径、锁路径、主地址/端口、设置页 origin/端口与启动
   时间。正常退出、受控重启和错误返回通过守卫删除运行文件并释放锁；崩溃或被强杀
   留下的文件由启动、`mirador instances` 与 `settings-link` 扫描时通过非阻塞试锁
   识别并删除，临时实例遗留的 `run/<运行码>.link.toml` 与锁文件一并清理，残留
   `.tmp` 一并清理。锁文件本身保留复用，不靠 PID 存在与否判断存活。
4. **顶栏实例信息与运维命令**。普通页面顶栏调色盘按钮右侧提供独立 `info` 图标
   按钮，点击弹出「实例信息」浮层，显示实例类型（临时实例/持久实例）、profile
   名称（临时实例显示「无（仅内存配置）」）与短运行码，不显示根目录或任何服务器
   绝对路径；浮层与外观浮层互斥，点击外部或 Esc 关闭，由 appearance 岛管理。
   管理员有界面时直接读取该运行码。
   `mirador instances` 扫描在线实例并输出运行码、类型、配置标识、根目录、主地址、
   设置页地址与配置目录；临时实例的配置列显示「无（内存配置）」与「—」。
   `mirador settings-link <运行码>` 从运行记录读取设置页 origin，持久实例在 profile
   目录、临时实例在 `run/<运行码>.link.toml` 生成 10 分钟内可重复打开的设置链接并
   打印；刷新、重新打开与多标签页均可继续使用。会话绑定当前链接哈希与链接过期
   时间，重新生成链接或链接过期立即使旧链接与旧会话失效；只有“保存并重启”成功后
   才删除链接并清空会话，“保存”保留链接。设置会话 Cookie 名按运行码哈希区分，
   避免同主机不同端口的设置页 Cookie 互相覆盖。后续状态由服务端会话一次性状态
   渲染，地址栏保持干净的 `/settings?__mirador=settings`，不用 `saved=1` 等查询
   参数。
   上传工具使用内容哈希文件名，旧实例继续使用旧路径，不会在运行中被另一实例覆盖。
   彻底移除 `--url`：找不到运行码、设置页未启动或不可达时直接报错，不再猜测地址。
   命令行 `settings-link` 与 `instances` 需与服务使用同一配置目录
   （`MIRADOR_CONFIG_DIR` 或平台默认）与可访问的运行文件权限。
5. **设置页配置展示**。横幅分为“当前实例配置”（临时实例显示内存来源与根目录；
   持久实例显示 profile 名称、共享 profile 提示、配置目录、`settings.toml` 已保存/
   尚未创建状态、运行码、根目录）与“全局共享配置”（`plugins.toml`、`trust.toml`）
   两部分，路径提供复制按钮。可执行工具路径支持手动输入或上传；TLS 证书/私钥支持
   手动输入服务器绝对路径或上传，上传写入目标 profile 目录的 `tls/`；临时实例点击
   “保存”或“保存并重启”时弹出对话框要求填写 profile 名称，校验名称与重名后以暂存
   目录原子创建新 profile，并把当前实例过渡为该 profile 的持久实例。设置保存写入目标 profile 的 `settings.toml`，
   Trust 写入全局 `trust.toml` 当前根条目，插件配置按版本校验写入全局
   `plugins.toml`，均随“保存并重启”生效。
6. **受控重启**。Unix 先清理旧运行文件并释放锁，再以当前根目录和生效的 `--profile`
   重新 exec 自身；Windows 启动新进程后退出。临时实例升格为 profile 后重启使用新建
   的 profile 名称。重启后重新读取当前 profile 配置并生成新运行码。

## 后果

- 旧版根目录 `settings.toml` 与 `runtime-origin` 不再读取或写入；多实例共享基础
  配置目录时只共享 `plugins.toml`、`trust.toml`、插件目录与运行时目录。
- Windows 下服务账户与管理员账户的默认配置目录不同，无界面运维需要用同一账户或
  显式设置相同的 `MIRADOR_CONFIG_DIR`；文件锁与原子重命名均使用标准库跨平台能力。
- 不指定 `--profile` 的设置只在本次运行或升格成 profile 前有效；要持久保留必须在
  首次保存时填写 profile 名称。设置页会明确提示，避免误以为默认启动会记住设置。
- 复测夹具 `tests/fixtures/settings/README.md`、`tests/fixtures/plugins/README.md`；
  自动测试 `node tests/run-feature.mjs settings` 与 `node tests/run-feature.mjs plugins`。
