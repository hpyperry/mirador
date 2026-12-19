# 多实例配置隔离、运行码与实例运维

- Status: accepted（2026-12-20）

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
2. **实例配置目录**。默认实例按规范化根目录（`--root`，否则当前目录）取短
   SHA-256，目录为 `<基础目录>/instances/root-<hash>/`。`--profile <名称>` 使用
   `<基础目录>/instances/<名称>/`；`--profile <路径>`（绝对路径或带分隔符的相对
   路径）直接把该目录当作实例配置目录，不存在时首次保存再创建，已有旧
   `settings.toml` 直接读取，传入文件则报错。实例目录保存 `settings.toml`、`tls/`
   与 `settings-link.toml`。没有实例配置文件时使用代码默认值加启动参数；打开设置
   页不会创建文件。根目录由启动参数或当前目录决定（profile 可在配置里记录根目录，
   后续可省略 `--root`），设置页中根目录只读，保存时强制使用当前实例根目录。
3. **实例锁与运行码**。启动时按规范化实例目录路径取锁文件
   `<基础目录>/run/locks/<hash>.lock` 并持有系统文件锁直到退出；同一实例配置目录
   已有存活进程时拒绝启动，提示改用 `--profile`。设置页上传的外部可执行工具保存
   到基础配置目录全局共享的 `tools/<command>-<内容哈希>`（0600→0755 可执行，Windows 加
   `.exe`）并把绝对路径写入全局 `plugins.toml` 的 `[formatter_paths]`。每次启动生成 8 位短运行码并写入
   `<基础目录>/run/<运行码>.toml`（0600、原子替换），记录 PID、版本、根目录、配置
   标识、实例配置目录、设置文件路径、锁路径、主地址/端口、设置页 origin/端口与
   启动时间。正常退出、受控重启和错误返回通过守卫删除运行文件并释放锁；崩溃或被
   强杀留下的文件由启动、`mirador instances` 与 `settings-link` 扫描时通过非阻塞
   试锁识别并删除，残留 `.tmp` 一并清理。锁文件本身保留复用，不靠 PID 存在与否
   判断存活。
4. **页面页脚与运维命令**。普通页面底部只显示短运行码（不显示服务器绝对路径），
   管理员有界面时直接读取该码。新增 `mirador instances` 扫描在线实例并输出运行码、
   配置标识、根目录、主地址、设置页地址与配置目录；新增
   `mirador settings-link <运行码>`，从运行记录读取设置页 origin，在该实例配置目录
   生成 10 分钟一次性链接并打印。设置会话 Cookie 名按实例配置目录哈希区分，避免同
   主机不同端口的设置页 Cookie 互相覆盖。上传工具使用内容哈希文件名，旧实例继续
   使用旧路径，不会在运行中被另一实例覆盖。彻底移除 `--url`：找不到运行码、设置页未启动或
   不可达时直接报错，不再猜测地址。命令行 `settings-link` 与 `instances` 需与服务
   使用同一配置目录（`MIRADOR_CONFIG_DIR` 或平台默认）与可访问的运行文件权限。
5. **设置页配置展示**。横幅分为“当前实例配置”（实例配置目录、`settings.toml`
   已保存/尚未创建状态、运行码、根目录）与“全局共享配置”（`plugins.toml`、
   `trust.toml`）两部分，各自提供复制路径按钮。可执行工具路径支持手动输入或
   上传；TLS 证书/私钥支持手动输入服务器绝对路径或上传，上传写入实例目录 `tls/`；
   `settings-link.toml` 写入实例目录；设置保存写入当前实例的 `settings.toml`，
   Trust 写入全局 `trust.toml` 当前根条目，插件配置按版本校验写入全局
   `plugins.toml`，均随“保存并重启”生效。
6. **受控重启**。Unix 先清理旧运行文件并释放锁，再以当前根目录和 `--profile`
   重新 exec 自身；Windows 启动新进程后退出。重启后重新读取同一实例配置并生成
   新运行码。

## 后果

- 旧版根目录 `settings.toml` 与 `runtime-origin` 不再读取或写入；多实例共享基础
  配置目录时只共享 `plugins.toml`、`trust.toml`、插件目录与运行时目录。
- Windows 下服务账户与管理员账户的默认配置目录不同，无界面运维需要用同一账户或
  显式设置相同的 `MIRADOR_CONFIG_DIR`；文件锁与原子重命名均使用标准库跨平台能力。
- 目录移动或改名会改变默认实例哈希，旧实例配置不会误套；需要稳定身份时使用
  `--profile <名称>` 或显式目录。
- 复测夹具 `tests/fixtures/settings/README.md`、`tests/fixtures/plugins/README.md`；
  自动测试 `node tests/run-feature.mjs settings` 与 `node tests/run-feature.mjs plugins`。
