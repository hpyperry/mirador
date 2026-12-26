# 运行单元、设置页与重启

- 对应功能：F-126、F-129、F-141、F-142
- 夹具根：`tests/fixtures/settings/root/`

启动一个运行单元（终端前台；`--from` 复制已有配置）：

```bash
cargo build --release
MIRADOR_CONFIG_DIR=/tmp/mirador-settings-config ./target/release/mirador run docs --root tests/fixtures/settings/root --trust --port 8003
MIRADOR_CONFIG_DIR=/tmp/mirador-settings-config ./target/release/mirador instances
MIRADOR_CONFIG_DIR=/tmp/mirador-settings-config ./target/release/mirador settings-link docs
MIRADOR_CONFIG_DIR=/tmp/mirador-settings-config ./target/release/mirador settings-link --global
```

`run` 创建/读取 `instances/<名字>/settings.toml`，本次选项写回该文件；同一运行单元
同一时刻只允许一个进程，重复 `run` 只提示已有实例。主端口冲突直接报错（用 `--port`
换端口），HTML 第二 origin 端口只在未信任且非 safe 时检查。`instances` 输出当前在
线运行单元；非 TTY 保持 5 列 TSV，`--json` 输出完整字段，TTY 宽终端列对齐、窄终端
多行摘要。

`settings-link <名字>` 与 `settings-link --global` 分别按需启动独立的设置进程，
在 `127.0.0.1:0` 取系统临时端口并打印 10 分钟可重复打开的链接（重新生成链接、离开
设置页或保存并重启后失效）。设置页只保留独立「设置」页头与表单，不展示全站顶栏；
运行单元设置页只改该单元 `settings.toml`（含插件开关），不写全局配置；全局设置页
只改 formatter 路径/工具、格式化器上传上限与 Trust 条目（带 `plugins_revision`、
`trust_revision`）。运行单元页不再显示 Trust/安全级别或格式化器上传上限。保存时
锁内比对必需的 `settings_revision`（全局 `plugins_revision`/`trust_revision`），
缺字段返回 400、过期页面返回 409，校验通过前不写 TLS 或上传工具文件；保存只落盘
并保持会话，保存并重启按同一运行单元名重启并使旧链接失效。初始值读磁盘配置；
运行状态卡区分当前运行值与已保存待重启值。实例设置普通「保存」只落盘并保持会话，
确认成功后关闭弹窗，在原页面显示约 1 秒的「保存成功」Toast，不刷新或替换 DOM；
「保存并重启」仍按原流程重启并使旧链接失效。全局设置页的 formatter 路径行提供路径
选择/上传控件，并新增「格式化器上传上限」；Trust 行可编辑路径、信任开关和安全级别，可添加与删除
但不能排序，按内容高度限制滚动，适配桌面、平板与手机宽度。全局设置没有插件提供者区块。
全局保存前显示分组修改清单和「保存不影响正在运行的实例，重启后生效。」；成功后同样
只显示 Toast，并更新 `plugins_revision` / `trust_revision` 供下一次保存使用。

- 自动测试：`node tests/run-feature.mjs settings`；全局设置页场景
  `tests/features/settings-global.mjs`；按名链接场景
  `tests/features/settings-named-link.mjs`。

自动测试同时覆盖 F-141：设置页 53 个 `?` 触发器与说明面板一一对应（服务 4、
内容与预览 4、导出 3、资源限制 13、TLS 与诊断 3、插件与能力 26），
每个面板有标题/含义/默认/建议，空 note 不渲染空段落且默认隐藏；桌面 hover 打开贴在
字段下方且不遮本字段控件、可移入面板、170ms 离开延迟、点击固定、Esc/外部点击/滚动
关闭、焦点归还；≤720px 内联展开、不横向溢出、只开一项；关闭 JavaScript 时说明内联
可见；字段下方不再重复长说明，端口/根目录/嵌套层/TLS/工具回退等事实在 `?`
面板内单源维护。

## 人工复测

1. 顶栏没有设置按钮；主站 `/settings?__mirador=settings` 应 404；设置页在独立端口、
   页面不带全站顶栏。
2. 不带 `run` 直接启动（如 `mirador --root …`）会提示使用 `mirador run <名字>`；
   不再有 Profile、临时实例或运行码入口。
3. `settings-link docs` 打印链接并可重复打开；`settings-link --global` 不依赖运行
   单元即可打开全局设置页。两个页面互不影响。
4. 修改预览上限与导出限制后保存：确认后弹窗关闭，原页面显示「保存成功」Toast，约
   1 秒内消失，页面不刷新、滚动位置不变、会话保持、服务行为未变，没有页面顶部成功
   提示；再「保存并重启」后旧会话失效、重新生成链接后显示保存值。
5. 并发/冲突：同一单元两个标签页先后保存，旧页面收到 409 并提示刷新；全局设置页
   的旧 `plugins_revision`/`trust_revision` 同样得到 409 且不覆盖文件。
6. 端口与根目录：主端口被占用时启动直接报错（请用 `--port`）；设置页保存不预检
   HTML 端口，只在未信任且非 safe 的启动/重启检查。只保存改端口/根目录后当前服务
   不变，运行状态卡显示已保存待重启；重启后生效。
7. TLS 证书/私钥可填写绝对路径或上传到该单元 `tls/`，保存校验证书与私钥匹配；只
   保存不重启时显示当前监听协议与重启后切换目标。
8. 不带 CSRF 或跨站 Origin 的设置提交返回 403。
9. 单元隔离：运行单元 A 关掉插件不影响 B；formatter 路径、上传上限与 Trust 全局共享；A 的
   `settings.toml` 与 B 互不覆盖。
10. 资源限制（F-132）：设置页「资源限制」分组显示默认值；任一项改为 0 或非法值
    会被拒绝，不写入 `settings.toml`；合法保存并重启后生效（见 [limits 夹具](../limits/README.md)）。
11. 设置页配置项 `?` 说明（F-141）：桌面 hover/focus 浮层、点击固定、170ms 离开、
    Esc/外部点击/滚动关闭；≤720px 内联展开；无 JS 内联显示；说明覆盖全部字段与插件
    卡片（见上文自动测试计数）。
12. 实例设置「实例信息」标题右侧不再有运行单元标识；「保存并重启」按钮仍在。普通
    保存确认后页面的节点身份、滚动位置不变，`settings_revision` 更新，可继续编辑并保存。
13. 全局设置：所有 formatter 路径行都有路径输入 + 选择文件；「格式化器上传上限」
    可按数值 + 单位修改并保存；Trust 可改路径、信任
    开关和安全级别，可添加/删除行且没有排序控件；高度超出后出现可见滚动条，手机
    宽度下路径/删除一行、信任/级别下一行且无横向溢出。删除行、编辑行和页面无修改时
    分别检查确认弹窗的修改清单。弹窗始终含重启说明；确认后 Toast 约 1 秒消失，页面
    不刷新；`trust.toml` 与两个 revision 已更新。页面上不再出现「插件提供者」。

## 清理

- 停止临时服务并删除临时配置目录；自动测试使用临时副本与临时配置目录。
