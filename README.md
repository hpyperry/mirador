# mirador

mirador 是一个**单文件、离线、零外部请求**的只读目录/工作区浏览服务器。用 Rust 写成一个
可执行文件，把一个目录变成可浏览的站点：目录浏览、全文搜索、Markdown 渲染、
源码/HTML/媒体/压缩包预览与离线导出都在浏览器里完成，Markdown 是一等渲染能力。

## 能力

- **目录与工作区浏览**：统一目录列表、文件类型图标、表头排序、面包屑、文件下载；
  可信根下可以把整个文件夹打包成 zip 下载，全站导航分层预载、按需展开。
- **Markdown 预览**：语义以 comrak 为准，支持表格、删除线、自动链接、任务列表、
  脚注、提示块、定义列表、emoji、上下标、高亮/插入/剧透与标题锚点；支持右侧 TOC、
  代码块复制、图片放大、导出图片 / PDF / 单文件 HTML 与离线包。
- **源码查看**：行号、`#L<n>` 行锚点、语法高亮；大文件按可见分块懒加载，超大单块
  交给同源 Web Worker 在后台高亮，超时自动回落纯文本。源码页可临时格式化且不写盘：
  第一层内置 Prettier 覆盖 Web/文档/配置格式与 Java；第二层探测本机 PATH，优先采用
  更快的工具（Biome、clang-format、Tombi、Ruff 等），未命中时回落内置 Prettier；
  外部工具失败会继续尝试下一候选，全部失败才保留原文。不随包附带原生格式化器，
  发布产物仍是单个可执行文件。
- **插件与设置**：`src/plugin.rs` 提供类型化插件端口与效果回收，内置插件声明在
  `src/plugins/`。只有**运行单元**：`mirador run <名字> [--from <名字>]` 创建或启动
  一份独享的 `instances/<名字>/settings.toml`。设置页由按需进程在临时端口提供：
  `mirador settings-link <名字>` 生成运行单元设置页链接，`settings-link --global`
  生成全局设置页链接，均为 10 分钟链接并可重复打开。保存/保存并重启前二次确认；
  插件开关存各运行单元自己的 `settings.toml`；全局 `plugins.toml` 存格式化器路径与
  格式化器上传上限，全局设置页可填写服务器绝对路径或上传工具文件，也可修改 Trust。
  `mirador instances` 可列出在线运行单元。
- **全文搜索**：文件名覆盖所有文件，正文覆盖 Markdown 与文本；分批扫描、渐进追加。
- **文件内查找与复制**：在文档/源码页内查找并上下切换匹配，一键复制原始全文。
- **HTML 与媒体**：可信根下独立 HTML 按原文返回；未信任 HTML 在独立的第二 origin
  运行；图片、视频、音频可在媒体预览岛中查看。
- **压缩包浏览**：ZIP（含 JAR/EPUB/CBZ 等容器）、tar 家族与 7z 以虚拟目录浏览，
  包内条目复用 Markdown、源码、图片与下载管线。
- **编码检测**：GBK、Shift_JIS、UTF-16 等文本先检测再预览，下载与 raw 保留原始字节。
- **Trust 与 CSP**：信任目录允许其中 HTML 在主 origin 无 CSP、以同源脚本运行；未信任目录有一次性确认，CSP 默认严格，脚本只信任 per-response nonce。
- **主题与导航**：跟随系统 / 浅色 / 深色，全站导航、TOC、快捷键与响应式布局。
- **离线单文件**：所有 CSS、JavaScript、高亮包与 Worker 都内嵌在二进制里，运行时
  不请求任何外部资源；支持 HTTPS 与同端口 HTTP 308 跳转。

使用手册（含每个功能的操作步骤与截图）：
[`docs/manual/README.md`](docs/manual/README.md)。

## 预编译格式化工具

外部格式化探测工具（Biome、Ruff、gofmt、shfmt、StyLua、Tombi、clang-format）的
按系统和架构分类的独立二进制归档在独立的
[mirador-format-tools](https://github.com/mirador-projects/mirador-format-tools) 仓库，
发布包见其 [Releases](https://github.com/mirador-projects/mirador-format-tools/releases/latest)。
主仓库以 submodule 挂在 `format-tools/`，克隆时不会自动下载；需要时执行
`git submodule update --init format-tools`。校验和、许可证与安装说明见该仓库
README，rustfmt 与 fish_indent 的缺失原因也在其中说明。

## 手动编译与运行

需要 Rust 1.93+ 与 Node.js 22+。

```bash
npm --prefix web ci
cargo build --release
```

启动：

```bash
./target/release/mirador run docs --root ./docs --host 127.0.0.1 --port 8000
# 打开 http://127.0.0.1:8000/
```

`--root` 可以是任意目录；默认只监听本机，需要局域网访问时把 `--host` 改成
`0.0.0.0`（无登录认证，整个 `--root` 对可访问该端口的设备可读，未信任 HTML 的第二
origin 静态镜像还包含隐藏文件与 `.git` 路径）。其余参数（`--trust`、`--safe`、
`--max-preview`、`--export-max-bytes`、`--export-max-pages`、`--export-max-depth`、
`--archive-max-depth`、`--no-search`、`--security-level`、`--tls-cert` / `--tls-key`
（同端口明文 HTTP 自动 308 跳转 HTTPS）等）见使用手册。`run` 的选项会写回该运行
单元的配置；主端口冲突直接报错，可用 `--port` 换端口。
配置分为运行单元与全局两层，基础配置目录为 macOS
`~/Library/Application Support/mirador/`、Linux `$XDG_CONFIG_HOME/mirador/`
（默认 `~/.config/mirador/`）或 Windows `%APPDATA%\mirador\config\`，可用
`MIRADOR_CONFIG_DIR` 覆盖。运行单元在 `instances/<名字>/settings.toml`；基础目录
下 `plugins.toml`（格式化器路径与上传上限）、`trust.toml` 与 `tools/` 全局共享；
Trust/安全级别只在全局设置页修改。设置页不再
有顶栏入口：`mirador settings-link <名字>`（或 `--global`）按需启动独立设置进程并
生成 10 分钟设置链接；`mirador instances` 查看在线运行单元。运行单元页修改配置后
可点「保存」落盘；要让改动生效，点「保存并重启」：设置页立即失效，主服务按同一
运行单元名以已保存配置重新启动。

交叉编译 Linux musl 目标时，先构建 Web 资产并复用：

```bash
npm --prefix web run build:web
MIRADOR_WEB_PREBUILT=web/dist cross build --release --locked \
  --target x86_64-unknown-linux-musl
```

产物只有一个 `mirador` 可执行文件，部署时不需要 Node、Python 或任何动态资源。

## License

本项目采用 [MIT + NO CLAUDE License (MITNC-1.0)](https://github.com/the-shop/mitnc)：对
Anthropic, PBC 及其关联方、代表其行为的个人与自动化系统不作授权，其余使用者仍可按
MIT 风格条款使用、修改、分发与销售；详见 [`LICENSE`](LICENSE) 原文。该协议是
source-available，不是 OSI 认证的开源协议。第三方组件继续适用各自的许可证，见
[`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md)。
