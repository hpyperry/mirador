# 安装、运行与 Trust

这篇文档放在 `docs/guides/` 下，同时作为相对链接/图片相对路径的演示样例，并说明
当前 mirador 的启动方式、参数与安全模型。

## 构建

```bash
npm --prefix web ci
cargo build --release
# 产物：target/release/mirador（macOS/Linux）或 mirador.exe（Windows）
```

从源码构建需要 Node 22；`build.rs` 会运行 `web/` 的 esbuild 构建并把
`app.js`/`app.css` 嵌入二进制。跨平台 musl 构建可先在 host 运行
`npm --prefix web run build:web`，再用 `MIRADOR_WEB_PREBUILT=web/dist` 构建。

CI 为四个目标平台构建单文件二进制：

| 平台 | target |
|------|--------|
| macOS Apple Silicon | `aarch64-apple-darwin` |
| Linux x86_64 (musl) | `x86_64-unknown-linux-musl` |
| Linux arm64 (musl) | `aarch64-unknown-linux-musl` |
| Windows x86_64 (static CRT) | `x86_64-pc-windows-msvc` |

二进制内嵌 CSS、highlight.js 与客户端脚本，运行时**不请求任何外部资源**，
也不依赖 Python/Node。

## 运行

```bash
# 服务当前目录，本机访问
mirador --root . --host 127.0.0.1

# 只暴露 Markdown、图片与 HTML 源码
mirador --root docs --host 127.0.0.1 --safe

# 端口被占用时自动 +1 重试（默认 10 次）
mirador --root docs --port 8000
```

默认监听 `127.0.0.1:8000`（只监听本机）；需要局域网访问时显式加 `--host 0.0.0.0`（无登录认证，整个 `--root` 对局域网可读，未信任 HTML 的第二 origin 静态镜像还包含隐藏文件与 `.git` 路径，请勿在含机密的目录对外监听）。

| 参数 | 默认 | 说明 |
|------|------|------|
| `--host` | `127.0.0.1` | 监听地址；局域网访问改为 `0.0.0.0`（无认证，整个 root 可读） |
| `--port` | `8000` | 起始端口 |
| `--port-tries` | `10` | 端口占用时向后尝试次数 |
| `--html-port` | 主端口 +1 | 未信任 HTML 第二 origin 起始端口；冲突时顺延 |
| `--settings-port` | 主端口 +2 | 设置页独立 origin 端口；可保存到配置，冲突时顺延 |
| `--root` | 当前目录 | 服务根目录 |
| `--safe` | 关 | 只放行 `.md`/`.markdown`、图片与 HTML 源码；文本与压缩包等 404 |
| `--max-preview` | `20M` | 超过此大小的 Markdown 直接显示源码，源码页切换轻量模式（关闭语法高亮、缩略图、页内搜索和行锚点）；不再强制下载；`0` 不限制 |
| `--export-max-bytes` | `50M` | 单文件 HTML 导出可内嵌资源总量上限；`0` 不限制 |
| `--export-max-pages` | `200` | 单文件 HTML 导出最多内嵌链接文档篇数；`0` 不限制（配合链接文档内嵌） |
| `--export-max-depth` | `16` | 单文件 HTML 导出链接递归最大层数（根文档为第 0 层）；`0` 不限制（配合链接文档内嵌） |
| `--archive-max-depth` | `2` | 压缩包最大嵌套层数（最外层算第 1 层，默认 `2` = 支持一层嵌套）；取值 `1`–`5`；到达上限的嵌套压缩包按普通文件提供下载 |
| `--no-search` | 关 | 关闭全文搜索 |
| `--trust` / `--untrusted` | — | 本次运行强制信任/不信任（不写入配置；信任允许该目录 HTML 以同源脚本运行） |
| `--security-level` | 配置或 `0` | CSP 级别 0–3 |
| `--tls-cert` | — | TLS 证书链 PEM 文件；必须与 `--tls-key` 同时提供 |
| `--tls-key` | — | TLS 私钥 PEM 文件；必须与 `--tls-cert` 同时提供 |

启用 `--tls-cert` + `--tls-key` 后主端口接受 HTTPS；同端口收到的明文 HTTP 请求会在监听层嗅探首字节并返回 `308 Permanent Redirect` 到对应 `https://<原 Host/端口><原路径与查询>`（保留方法与路径，主端口与第二 origin 一致）。未信任根启动的 HTML 第二 origin 使用同一证书监听独立 HTTPS 端口，重定向地址也是 `https://`。只传其中一个参数会报错退出：`TLS 启动信息不完整：必须同时指定 --tls-cert 和 --tls-key，只提供其中一个无法启动`。

## Trust：为什么第一次打开会问一次

裸 HTML 按 [ADR 0006](../architecture/adr/0006-html-trust-and-csp.md) **原样透传**，
因此“是否信任这个目录”决定了页面能执行什么：

- **trusted**：Markdown 直接渲染；HTML/XHTML 在主 origin 原字节返回、无 CSP，允许以同源脚本运行并读取全站数据（同时启用文件夹打包下载与压缩包软链接跟随）；
- **untrusted**：每个 `.md` 首次打开出现确认页，点“仍要打开”后生成一次性令牌
  （绑定路径、60 秒有效、消费一次），HTML/XHTML 302 到独立第二 origin。Trust 不是访问控制：未信任状态下 `?raw=1` 与 `?download=1` 仍可读取原文。

启动时如果该根目录没有已保存的信任状态，会在 TTY 里问一次并写入全局共享的
`trust.toml`（按规范化根目录记录）；非交互环境默认 **untrusted**。基础配置目录
（`directories` crate，可用 `MIRADOR_CONFIG_DIR` 覆盖）：

| 平台 | 基础配置目录 |
|------|------|
| macOS | `~/Library/Application Support/mirador/` |
| Linux | `$XDG_CONFIG_HOME/mirador/`（默认 `~/.config/mirador/`） |
| Windows | `%APPDATA%\mirador\config\` |

基础目录下 `plugins.toml` 与 `trust.toml` 全局共享；不带 `--profile` 启动为临时
实例，不创建实例配置文件，参数与设置只保存在内存，可在同一根目录启动多个。用
`--profile <名称>` 使用共享的 `instances/<名称>/`，或用 `--profile <目录>` 直接指定
profile 配置目录；多个实例可同时加载同一 profile，各自按启动快照运行。profile
目录保存 `settings.toml`、`tls/` 与 `settings-link.toml`；没有配置文件时使用代码
默认值加启动参数，首次在设置页保存才创建，临时实例首次保存必须填写 profile 名称，
根目录在设置页可编辑并保存到 profile，只保存不切换当前运行根目录，重启后生效
（更改根目录后 Trust/安全级别按新根目录既有 `trust.toml` 条目解析）。

`--trust` / `--untrusted` 只影响本次运行，不写配置；`--security-level` 会写入当前
根目录的全局 Trust 条目。

主服务运行时不启动设置页端口，也不在顶栏提供入口。普通页面顶栏调色盘按钮右侧的
`info` 按钮打开实例信息浮层，显示实例类型、profile 名称与本次启动的短运行码
（不显示根目录或绝对路径）；在服务器运行 `mirador settings-link <运行码>` 才按需
启动独立设置进程，绑定设置端口并打印 10 分钟有效且可重复打开的设置链接，无界面时
先运行 `mirador instances` 查看在线实例的运行码、类型、根目录、主地址与配置目录。
实例之间按运行码加存活锁，同一根目录或同一 profile 可同时运行多个实例，异常退出
留下的运行文件会在下次启动或运维命令扫描时清理。重新生成链接、链接过期、主服务
退出或“保存并重启”后设置进程退出、旧链接失效。设置表单提供「保存」与「保存并
重启」：保存只落盘且不失效会话，保存并重启立即保存并显示失效提示，主服务按用户
只带 profile 重新执行；显式命令行参数覆盖 profile 字段时设置页会标记并二次确认，确认保存后写入 profile；保存前会校验监听地址、端口
占用与 TLS 配置，配置写入当前 profile 的 `settings.toml`（临时实例首次保存需填写
profile 名称并创建目录；Trust/安全级别合并写入全局 `trust.toml`，插件开关与格式化
路径写入经版本校验的全局 `plugins.toml`）。

内置 Prettier 与 Java Worker 不依赖平台二进制，也不随包携带额外插件目录；
本机 PATH 探测优先寻找可能更快的实现（Biome、clang-format、Tombi、Ruff、
shfmt、stylua、rustfmt、gofmt、fish_indent 等），命中时优先于内置 Prettier，未命中或
执行失败再按候选顺序回落，全部失败才保留原文；未安装时不影响单文件二进制运行。
也可以在设置页“插件与能力 → 格式化器 → 各工具插件卡片 → 路径配置”中手动填写服务器
绝对路径，或选择本机可执行文件上传到基础配置目录的全局 `tools/`，配置路径优先于
PATH 探测。TLS 同样支持手动填写证书/私钥的服务器绝对路径或上传 PEM 文件到实例
配置目录的 `tls/`；推荐证书用 `.crt`、私钥用 `.key`，也可用 `.pem`/`.cer`，内容必须是
PEM（`BEGIN CERTIFICATE` / `BEGIN PRIVATE KEY` 等），不支持 `.pfx`/`.p12`/`.jks`/二进制 DER
和带口令私钥。

## CSP（4 档）

| 级别 | 行为 |
|------|------|
| 0 Strict | 脚本只允许 per-response nonce；图片/样式/字体允许 `self`、`https:`、`data:`；`frame/form/base/object 'none'` |
| 1 Allow HTTP | 在 0 的基础上为图片/样式/字体额外允许 `http:` |
| 2 Disable（不推荐） | 不发送 CSP |
| 3 Allow localhost HTTP | 在 0 的基础上额外允许 `http://localhost:*` / `http://127.0.0.1:*` |

所有响应带 `X-Content-Type-Options: nosniff`；渲染页与源码页带 per-response nonce，
`script-src` 只信任该 nonce（没有 `'self'`）。

## 相对链接

- 回到上级：[../index.md](../index.md)
- 同级文件：[advanced.md](advanced.md)
- 回到本节：本页开头（标题自动生成 `id` 与锚点，见 [边界](advanced.md)）

## 图片相对路径

相对路径按「**当前文档所在目录**」解析，因此 `../media/logo.svg` 指向
`docs/media/logo.svg`，与用哪个 `--root` 启动无关：

![示例图片](../media/logo.svg)

以 `/` 开头的站内路径按「**服务根**」解析，所以下面这张图只有在
`--root docs` 时才加载得出来：

![示例图片（根路径）](/media/logo.svg)

### 路径里有空格

文件名带空格时，尖括号写法与百分号写法渲染出的 `src` 完全相同：

![带空格的图片（尖括号写法）](<../media/带 空格.png>)

![带空格的图片（百分号写法）](../media/带%20空格.png)

输出都是：

```html
<img src="/media/%E5%B8%A6%20%E7%A9%BA%E6%A0%BC.png" alt="…" />
```

> 相对目标按现行 URL 契约**解码两次、编码一次**。代价是文件名里**字面**含
> `%xx` 的文件（如 `x%20y.png`）不能通过相对 Markdown 目标到达；用目录索引或
> 绝对 URL 访问。理由见 [ADR 0040](../architecture/adr/0040-comrak-as-baseline.md)
> 与 [ADR 0017](../architecture/adr/0017-internal-url-query-disambiguation.md)。

## 目录结构

```text
mirador/
├─ Cargo.toml
├─ src/                     # Rust 实现
│  ├─ main.rs / lib.rs
│  ├─ cli.rs / trust.rs
│  ├─ server.rs / render.rs / assets.rs
│  ├─ encoding.rs / archive.rs / offline.rs / file_icons.rs
├─ assets/                  # 内嵌的 CSS / highlight.js / 字体 / 文件图标
├─ web/                     # TypeScript/Preact 岛屿与 Material 3 样式
├─ tests/                   # 自动套件、golden 与人工复测夹具
└─ docs/                    # 本目录
```

## 返回

[回到首页](../index.md)
