# 运行单元模型设计草案（2026-12-25）

- 状态：设计定稿，待实现；拟作为 ADR 0055（实现落地时登记并取代 ADR 0050 / 0051）
- 关联：Issue #246；讨论中被取代：#235、#243、#245
- 本轮只改文档，未改产品代码 / 测试 / 夹具

## 1. 结论

取消「profile / 临时实例 / 持久实例 / 运行码 / 实例码」这些概念，只保留**运行单元**。
一个运行单元就是一份长期存在的配置；想要「多个实例用同一套配置」，用 `--from`
复制出一份新的运行单元配置（复制，不是共享）。不再有多个进程同时改同一份可写
`settings.toml` 的共享模型。

## 2. 术语与数据

- **运行单元**：用户命名，名称即身份；重名报错。对外文案只用「运行单元」。
  （名称校验沿用现 profile 名规则：ASCII 字母数字 `-_.`，≤64，不能以 `.` 结尾，
  系统保留名拒绝。）
- 路径：`<配置目录>/instances/<运行单元名>/settings.toml`（这个名字是运行单元独占配置）。
  同一个目录里也可以放 `tls/`（上传的证书/私钥）与设置链接记录。
- 全局配置仍是 `<配置目录>/plugins.toml`、`trust.toml`、`tools/`。
- 没有 profile、模板、临时/持久、共享快照等概念；也不再区分「运行码」与「实例码」。
- **不兼容旧模型**：旧配置已清空；旧 CLI 参数不保留别名。

## 3. 命令

```text
mirador run <名字> [--from <已有名字>] [选项…]
mirador settings-link <名字>
mirador settings-link --global
```

- `run` 默认**前台**运行（和之前一样，Ctrl+C 停）；`-d` / `--detach` 这类后台开关以后再说。
- 没有 `--from`、名字不存在：用默认值 + 命令行选项生成该运行单元的配置并启动。
- 有 `--from <来源>`、目标名字不存在：复制来源的 `settings.toml`，叠加本次选项，生成新
  运行单元自己的配置，再启动。来源不必在运行。
- 目标名字已存在：`run 名字` 直接启动已有配置（命令行选项**直接写回它自己的配置**）；
  `run 名字 --from …` 报「运行单元已存在」的正式错误，不覆盖。
- 没有「只本次生效的命令行覆盖」：`run` 收到的选项就是这份配置的修改，立即持久化。
  因此旧「命令行覆盖 · 原配置值」标记、覆盖记录与相关确认项可以移除。
- 同一运行单元同一时刻只跑一个进程；已运行时再 `run` 只提示已有实例地址，不重复拉起。
- 列/停用等命令命名由实现决定（不再是 profile / 临时/持久语义）。

## 4. 端口

- **主端口**：冲突直接报错并提示用户用 `--port` 换一个端口；**不自动顺延**，
  `--port-tries` 与顺延逻辑删除。
- **HTML 第二 origin 端口**：
  - 只在当前 root 未信任且非 safe 时生效；root 已信任或 `--trust` 时忽略（不检查、不监听）；
  - 设置页保存时不做它的预检/不因它报错；等它**真正要生效**（启动或重启）时再检查冲突，
    冲突则同样报错，提示用户换 `--html-port`；
  - 未配置时默认主端口 + 1。
- **设置页端口**：从设置页字段、运行单元配置与 CLI 里移除（`--settings-port` 没了）；
  每次生成设置链接时，在 `127.0.0.1:0` 上让系统分配一个临时空闲端口，把实际端口写进
  链接；不写配置。全局设置页同样。端口不是安全边界，链接里的 access token 才是。

## 5. 配置分层

| 层 | 内容 |
|---|---|
| 运行单元 `settings.toml` | host、root、主端口、html_port、safe、no_search、max_preview、导出上限、资源限制、verbose、TLS 证书/私钥路径、**插件开关** |
| 全局 | 插件提供者与可用性、`formatter_paths`、上传的 `tools/`、`trust.toml` 按 root 的信任与安全级别 |

- 插件开关从全局 `plugins.toml` 移到各运行单元的 `settings.toml`（例如 `[plugins]` 布尔项）。
  「用哪个格式化器、它在哪」仍是全局。「这个运行单元开不开它」由运行单元自己决定。
- 迁移：现有全局 `[plugins]` 开关值抄一份到已有运行单元的配置里；新运行单元按默认值。
- 全局 `plugins.toml` 保留原来的 `plugins_revision` 并发校验；`trust.toml` 仍按 root 加锁合并。
- 旧 `settings.toml` 的 `settings_port` / `port_tries` 字段删除；插件开关落在同一
  `settings.toml` 中（具体字段名实现时定）。

## 6. 两种设置页 / 链接

- **运行单元设置页**：由 `mirador settings-link <名字>` 生成；只改这个运行单元的配置
  （含插件开关）。沿用现有 10 分钟链接、HttpOnly Cookie、设置会话规则。
- **全局设置页**：由 `mirador settings-link --global` 手动生成，不绑定运行单元；
  独立页面，设计风格与规则沿用；只改全局配置（插件提供者/路径、工具、Trust、安全级别）。
- 两个页面、两条链接互相独立；全局链接的端口同样用系统临时端口。

## 7. 保存与并发

- 运行单元配置文件和全局配置文件都需要**文件锁 + revision 版本校验**。
- 设置页打开时的可编辑初始值来自**磁盘上的 settings.toml**（revision 取同一份字节），
  不再来自运行记录里可能过期的 `effective` 快照——运行快照只用于「当前运行」/「已保存待重启」
  的展示与对比。
- 保存时在锁内比对 revision，不一致返回 **409**，提示「配置已被修改，请刷新设置页后重试」，
  不写任何文件、不触发保存并重启；旧页面必须刷新后再保存。无 JS 路径同样。
- `保存` 与 `保存并重启` 都校验；只改插件/Trust 字段的保存同样提交整份表单，也要校验。
- 同一运行单元的多标签页、设置页与 CLI 同时改、重新生成链接后旧页面仍开着等场景都会撞到
  同一文件，所以这层校验保留；跨运行单元的并发不再存在。
- 端口回退不再存在，所以也没有「实际端口自动写回」；`settings.toml` 里的端口只在用户
  显式设置（或 `run` 选项）时改。

## 8. 实现影响（待办）

- CLI/启动：`src/cli.rs`、`src/main.rs`：加 `run`（含 `--from`），删 `--profile` /
  `--port-tries` / `--settings-port`；`settings-link` 支持名字与 `--global`；`instances`
  列表/运维命令按运行单元重做。原 `mirador --root …` 直接启动入口并入 `run`。
- 实例/运行时：`src/instance.rs`、`src/instance/tests.rs`、`src/instances_cli.rs`：
  去 `InstanceKind` / profile 语义 / 随机运行码；改以运行单元名为身份，运行记录/锁按运行单元；
  设置链接路径、设置进程（含全局设置进程）相应调整。
- 配置：`src/settings.rs`、`src/settings_link.rs`、`src/trust.rs`、`src/plugin.rs`、
  `src/plugin/config.rs`：配置分层、插件开关、revision、链接路径、全局链接。
- 服务端与设置页：`src/server/boot.rs`、`src/server.rs`、`src/server/settings_ui/*`
  （`page_form.rs`、`editor.rs`、`overrides.rs`、`save.rs`、`form.rs`、`plugins.rs`、
  `process.rs`、`save_form.rs`）、`src/server/settings_runtime.rs`、
  `src/server/settings_help.rs`：拆运行单元设置页/全局设置页、去端口顺延、删设置页端口字段、
  改保存预检/409、按磁盘读初始值、删 CLI 覆盖标记、改帮助文案。
- 前端：`web/src/islands/settings-controller.ts`、`settings-session.ts`、
  `settings-help.ts`、`settings.ts` 等：两页表单字段、隐藏 revision、客户端校验、提交地址。
- 测试：`tests/features/harness.mjs`（16 模块共用，依赖旧 startServer/settings-link/runtimeCode）必改；
  `settings.test.mjs`（1500 行）、`settings-runtime-scenarios.mjs`（544 行）、
  `settings-helpers.mjs` 大部分重写；`plugins.test.mjs`、`limits.test.mjs`、
  `security.test.mjs`、`archives.test.mjs`、`baseline.test.mjs`、`tests/instances-tty.exp`、
  `tests/trust-tty.sh` 相应改；`src/server/tests/settings.rs`。新增 run/from/重名/三端口/
  插件开关隔离/两页链接/revision 409 的用例。
- 文档：新 ADR 0055（取代并删除 ADR 0050/0051 及索引条目）、`docs/architecture/overview.md`、
  `plugin-architecture.md`、`docs/reference/features.md`（F-126/F-129/F-141 等）、
  `README.md`、`docs/manual/README.md`、`docs/guides/install.md`、`AGENTS.md`、
  `docs/testing/agent-guide.md`、`tests/README.md`、`tests/fixtures/{settings,limits}/README.md`、
  `docs/architecture/feature-map.html`；最后更新 `selftest.md` + 新验收报告/证据。
- 不受影响的核心：渲染、搜索、压缩包、媒体、导出、编码、导航、TOC/布局实现（除旧文案/旧
  设置调用）。

## 9. 验收要点

- 全新 `run` 用默认值 + 选项生成配置；同名 `run` 持续复用并写回选项；`--from` 复制成功；
  目标已存在 + `--from` 报存在错误。
- 主端口冲突报错不改端口；HTML 端口只在未信任真正生效时检查；设置页端口是临时空闲端口。
- 同一运行单元多个标签页/CLI 并发保存 → 一个成功、另一个 409，文件内容不被旧页面覆盖；
  页面刷新后拿到最新值。设置页初始值来自磁盘。
- 运行单元 A 的插件开关不影响 B；trust/格式化器路径/工具仍是全局。
- `settings-link <名字>` 与 `settings-link --global` 两页互不影响；各自会话规则沿用。
- 全量 `bash tests/run-all.sh` 通过；文档同步；写报告与截图证据。

## 10. 待实现时定

- `instances` 列表 / `stop` / `-d` 的最终命名与输出（维护者已授权由实现决定）。
- `run --trust` / `--security-level` 是只影响本次还是写全局 `trust.toml`（信任本身是全局配置）。
- 运行单元名是否放开中文等非 ASCII 字符（目前沿用旧 profile 名规则）。

## 11. 实现进度（2026-12-25）

已合入 main 的切片（均关联 #246）：

- #248：`mirador run <名字> [--from <名字>] [选项…]`；配置生成/写回/复制/重名错误。
- #249：同运行单元运行中提示；run 不再端口顺延（port_tries=0），端口占用错误文案。
- #250：`settings_revision` 隐藏字段 + 保存锁内比对（409）；设置页初始值读磁盘。
- #251：settings 测试 helper 带 revision + 单测覆盖冲突。
- #252：`--from` 复制时带走并改写管理的 TLS 文件路径。
- #254：设置页端口改 `127.0.0.1:0` 系统临时端口；删除 `--settings-port` / `settings_port` 字段与 help。
- #255：删除 `--port-tries`；主端口冲突直接报错；HTML 第二 origin 端口只在未信任且非 safe 时检查，冲突报错提示 `--html-port`。
- #256：插件开关移入各运行单元 `settings.toml` 的 `[plugins]`；两单元互不影响；formatter 路径仍全局。
- #257：`settings-link <名字>` 按运行单元名查找；`unit_name()` 用于链接失效提示与 `instances` 下一步命令。
- #258：`settings-link --global` 与独立全局设置页（formatter 路径/工具、Trust；`plugins_revision` + `trust_revision` 409）。
- 文档：新增 ADR 0055 并删除 0050/0051；更新 README、manual、install、features、overview、plugin-architecture、AGENTS 与夹具 README。

已做的验证：最新本地 `bash tests/run-all.sh` 全绿（含 feature 16 模块）、visual walkthrough、cargo audit/deny；真实二进制手测 run/from/重名/运行中/端口冲突/revision 409/全局设置页。

尚待做：旧 `--profile` / 临时实例语义仍留在实现与 settings 测试中（现有 harness 仍以顶层启动；把 harness 切换到 `run` 会触发 196 行临时实例/profile 断言，需整体重写 settings 测试）、`instances` 输出语义与运行码旧字段的最终清理、最终全量验收报告/截图证据/关闭 #246。
