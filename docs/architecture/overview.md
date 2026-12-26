# mirador 架构总览

**Status**: current（2026-12-19 重整；产品定位：单文件、离线、零外部请求的只读
目录/工作区浏览服务器，Markdown 是一等渲染能力）
**Supersedes**: 旧 Python 单文件实现（历史记录见 [`docs/archive/`](../archive/README.md)）
与 2026-10-19 的 Rust 重写设计说明

本文是当前实现的架构入口；具体决策与替代方案见
[`docs/architecture/adr/`](adr/README.md)，功能验收口径见
[`docs/reference/features.md`](../reference/features.md)，启动与参数见
[`docs/guides/install.md`](../guides/install.md)。

## 1. 定位与边界

mirador 把一个本地目录变成一个只读、可浏览的站点：目录浏览、全文搜索、Markdown
渲染、源码/HTML/媒体/压缩包预览、导出静态内容都在浏览器里完成。它的特点是单文件
可执行、运行时零外部请求、默认只监听本机，并用 Trust 与 CSP 约束不可信内容。

明确不在范围内：浏览器内编辑或保存、认证与多用户权限、在线协作、运行时下载或热加载外部插件；格式化插件只支持编译进二进制的内置提供者、配置目录或可执行文件旁 `plugins/*.toml` 的 manifest 插件与本机 PATH 探测工具，release 不随包附带插件目录。

## 2. 运行形态

```bash
MIRADOR_CONFIG_DIR=/tmp/mirador-overview-config ./target/release/mirador run docs --root docs --host 127.0.0.1
```

- 产物只有 `target/release/mirador`（macOS、Linux musl、Windows 静态 CRT）。
- 所有 CSS、JavaScript、高亮包、字体与 Worker 都编进二进制；运行时只请求本站
  `/_assets/…?__mirador=asset`。
- 默认监听 `127.0.0.1:8000`；局域网访问需显式 `--host 0.0.0.0`。
- 支持 `--tls-cert`/`--tls-key` 启用 HTTPS；同端口明文 HTTP 请求返回 308 跳转
  `https://`，未信任根的 HTML 第二 origin 与设置页独立 origin 同样使用 TLS。
- 只有**运行单元**：`mirador run <名字> [--from <名字>]` 创建或启动，
  独占 `instances/<名字>/settings.toml`；没有 profile、临时实例或共享可写配置。
  设置页由按需进程在系统临时端口提供独立 origin，主 origin 没有 `/settings` 路由；
  `mirador settings-link <名字>` 生成运行单元设置页链接，`settings-link --global`
  生成独立全局设置页链接（10 分钟链接、进程内会话，保存并重启后失效）。运行单元
  配置保存本单元的字段与 `[plugins]` 开关；`plugins.toml` 的提供者/格式化器路径/上传上限、
  `trust.toml` 与 `tools/` 全局共享。详见
  [ADR 0055](adr/0055-run-unit-model.md)。
- CLI 参数、Trust 配置与完整路由契约以 [`install.md`](../guides/install.md) 与
  `src/cli.rs` 为准；内部页面与资产 URL 必须带 `?__mirador=search|nav|asset|settings|format|archive` 等
  查询标记，不带标记的同路径是普通文件路径。

## 3. 技术栈与模块

| 层 | 选择 |
|---|---|
| HTTP | axum + tokio；TLS 用 rustls |
| CLI | clap |
| Markdown | comrak（扩展集见 [ADR 0040](adr/0040-comrak-as-baseline.md)）+ 自定义 URL/协议/表格格式化层 |
| 配置/Trust | `directories` + serde + TOML（配置目录 `mirador`） |
| 前端 | Preact 岛屿（局部状态）+ 原生 TypeScript；esbuild 打包进二进制 |
| 压缩包 | 纯 Rust 解码 ZIP 容器、tar 家族与 7z |

| 文件 | 职责 |
|---|---|
| `src/main.rs` / `src/lib.rs` | 二进制入口；模块暴露给集成测试 |
| `src/cli.rs` | 参数与大小解析 |
| `src/trust.rs` | Trust 配置读写与安全级别 |
| `src/server.rs` | 路由、页面外壳、PageHead/岛屿清单、目录、源码页、搜索、下载、HTML 第二 origin、CSP、token 与缓存 |
| `src/plugin.rs` | 插件宿主/Context/Effect、类型化 preview/action/island/asset/service 端口、内置/系统工具/manifest 格式化提供者与受限执行；详见 [plugin-architecture.md](plugin-architecture.md) 与 [ADR 0049](adr/0049-plugin-capability-model.md) |
| `src/plugins/` | 内置插件声明与贡献注册；`format/` 拆分 Prettier core 与独立 Java 提供者 |
| `src/settings.rs` / `src/settings_link.rs` / `src/instance.rs` | 运行单元配置读写、全局配置路径、设置页 10 分钟可复用链接/会话、运行锁与 `instances` 运维 |
| `web/src/format/` | 按提供者拆分的 Prettier Worker（core / Java）与 WASM 资产 |
| `src/render.rs` | comrak 配置、自定义 formatter、URL 重写与协议白名单 |
| `src/assets.rs` | 内嵌资产、字体与 `asset_version()` |
| `src/encoding.rs` | BOM/UTF-8/UTF-16 启发式/chardetng 检测与解码标签 |
| `src/archive.rs` | 压缩包识别、解压、虚拟路径与缓存 |
| `src/offline.rs` | 离线包导出、HTML 内容改写与字体内嵌 |
| `src/file_icons.rs` | 目录文件类型图标映射 |
| `build.rs` / `web/` | 编译期 esbuild 构建；Preact/TS 岛屿与 M3 样式 |

## 4. 内容管线

- **目录**：统一列表（名称/大小/修改时间/操作固定列、文件类型图标、表头排序）、
  面包屑、下载与目录 zip（目录增强属于内核基础功能，不是插件）；目录始终列目录，
  不自动寻找 `index.html`。
- **Markdown**：语义以 comrak 为准；标题生成 `id` 与锚点，任务列表渲染只读
  checkbox，扩展集含表格、删除线、自动链接、脚注、提示块、定义列表、emoji、
  上下标、高亮/插入/剧透与数学标记；裸 HTML 透传，由 Trust/CSP 约束。
- **源码页**：非 Markdown 文本与 `?raw=1` 显示行号、`#L<n>` 锚点与 highlight.js
  着色；大源码全文分块、可见块懒加载，超大单块交给同源 Worker，超时回落纯文本；
  超过 `--max-preview` 进入轻量源码模式。
- **搜索**：文件名覆盖所有文件；正文覆盖 Markdown 与文本，按检测编码解码；
  分批扫描（2000 文件/约 1.2 秒/40 组/200 条）并用 cursor 继续；Markdown 命中
  通过 sourcepos 定位到渲染块。
- **HTML 与媒体**：可信根 `.html` 顶层返回原文；未信任根 `.html` 302 到第二
  origin 只读静态镜像；图片/PDF 内联，图片/音视频可在媒体预览岛查看；SVG 直开带
  sandbox CSP。
- **压缩包**：ZIP 容器（`.jar`/`.epub`/`.cbz` 等）、tar 家族与 `.7z` 以虚拟目录
  浏览；解压到进程私有缓存，按路径/mtime/size/链接策略/密码指纹复用，带 200 MB/
  1 GB/2 万条/单条 100 MB 上限；穿越/重复拒绝，链接条目按 Trust 策略处理（F-136），
  加密包按密码预览（F-137）。
- **编码**：只作用于 mirador 生成的预览/搜索；HTML 原文不转码；UTF-32 按二进制
  下载。
- **临时格式化**：源码页按需加载独立 Worker；第一层内置 Prettier core 与 Java Worker
  （`prettier-plugin-java` + tree-sitter WASM）覆盖 Web/文档/配置/Java；第二层本机
  PATH 探测只保留实测较快的 Biome、rustfmt、gofmt、Ruff、clang-format、shfmt、
  fish_indent、StyLua、Tombi，命中即优先于内置 Prettier；外部失败或超时自动继续
  下一候选，再回落内置 Prettier，全部失败才保留原文；设置页可为受支持工具配置
  服务器绝对路径（`plugins.toml` `[formatter_paths]`，优先于 PATH）；格式化不写回文件。

## 5. 安全边界

- **Trust**：启动时按根目录询问并存入用户配置目录；未信任根打开 Markdown 显示
  拦截面，一次性令牌绑定路径、60 秒、消费一次；`?raw=1`/`?download=1` 不拦截。
- **CSP**：默认 Strict，`script-src` 只用 per-response nonce；安全级别 0–3 按根
  保存；所有 HTML 响应带 `X-Content-Type-Options: nosniff`。
- **HTML 第二 origin**：未信任根的独立 HTML 在默认主端口 + 1 的只读静态镜像运行
  （`--html-port` 可覆盖，冲突报错并提示换端口），不挂外壳、导航、搜索与内部路由；
  `--safe` 与 trusted 根不启动第二 origin。
- **设置 origin**：设置页独立端口只提供 `/settings`、`/settings/lock` 与页面内嵌资产，
  不暴露根目录文件；主 origin 无设置路由，设置响应带 `frame-ancestors 'none'`、
  `X-Frame-Options: DENY` 和同源 Referrer 策略；设置链接 10 分钟内可重复打开、会话绑定链接过期、
  离开设置页或服务重启后失效，保存/重启要求 CSRF 与同源 Origin。实例锁防止同一
  运行单元重复启动，运行记录由试锁清理陈旧项。
- **路径与协议**：canonicalize 后夹紧到 root；拒绝 NUL/反斜杠与 symlink 逃逸；
  Markdown 链接/图片过协议白名单，拒绝 `javascript:`/`vbscript:`/`file:`/非法
  `data:`/`vscode:`，只放行 `data:image/*;…`。

## 6. 前端与视觉

- 页面由服务端渲染 HTML，客户端按 `body[data-islands]` 清单水合 19 个岛
  （`web/src/islands.ts`，含独立设置页的 `settings` 岛与加密压缩包密码弹窗的 `archive` 岛）；一个岛失败不阻断其他岛，
  无 JS 时正文/源码/搜索仍可读。
- 文档/源码/目录页：顶栏居中文件名、缝隙面包屑、主岛顶部 sticky 功能区；
  搜索页保留内容区 `PageHead`；全站导航是默认收起的浮层/抽屉。
- 宽屏 Markdown 页 ≥1280px 为“主岛 + 独立 TOC 岛”，正文行宽上限 1200px；
  1100–1279px 为 24px 细轨；<1100px 回到正文顶部内联目录；≤900px 为移动布局。
- 视觉统一为 Material 3，默认潮蓝色板并支持雾蓝灰/苔绿/暖陶/暮紫/玫灰切换；
  内嵌 Roboto / Roboto Mono / Material Symbols Rounded；文件类型使用 40 个单色
  Material Design Icons 图标；主题为跟随系统/浅色/深色三态。
- 浏览器基线为 Chromium 111（[ADR 0046](adr/0046-browser-baseline-chromium-111.md)）。
  CSS 允许 111 以内语法并对 >111 语法设门禁，改样式后跑
  `node tests/check-css-baseline.mjs`；构建目标与 >111 JS/Web API 由
  `node tests/check-js-baseline.mjs` 检查。

## 7. 导出

- 文档页支持导出 PNG 长图、打印/PDF、单文件 HTML 与离线包。
- 单文件 HTML 内嵌样式、已高亮代码、字体、图片与可达链接文档；离线包由服务端
  生成可达集合 zip，保留原始资源并按原路径组织；未信任与 `--safe` 有各自限制。

## 8. 构建、测试与文档

```bash
npm --prefix web ci
npm --prefix web run typecheck
cargo build --release
bash tests/run-all.sh
```

全量验收包含 Rust 单测/渲染兼容/golden、fmt/clippy、文档链接检查、CSS/JS 基线、
16 个模块 feature 套件、TTY Trust、性能预算与 artifact 冒烟；
`format-probe.mjs` 与 `visual-walkthrough.mjs` 是独立探针，按需运行；各套件命令见
[`tests/README.md`](../../tests/README.md)，最近结果见
[`docs/testing/selftest.md`](../testing/selftest.md)。

决策记录按 [ADR 索引](adr/README.md) 查阅：accepted 且未被取代的条目描述现行
约定；superseded 或部分取代的条目只作历史背景。历史重写计划、旧 Python 台账与
旧名时期的验收快照保存在 [`docs/archive/`](../archive/README.md)。
