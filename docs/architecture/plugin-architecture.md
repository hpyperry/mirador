# mirador 插件架构与能力库存

- Status: current design（2026-12-19；配套 [ADR 0049](adr/0049-plugin-capability-model.md)）
- 关联：[插件能力模型 ADR 0049](adr/0049-plugin-capability-model.md)、[架构总览](overview.md)、[功能矩阵](../reference/features.md)、[基础与插件划分图](feature-map.html)、[源码临时格式化 ADR 0048](adr/0048-temporary-source-formatting.md)、[设置页与受控重启 ADR 0047](adr/0047-settings-page-and-restart.md)

## 1. 范围与现状

mirador 继续以一个单文件、离线、零外部请求的只读浏览服务器交付。插件化不改变
产物形态、路由安全边界和功能验收口径，只改变能力的组织方式：

- **内核（core）**：HTTP/TLS 监听、路径解析与夹紧、只读文件读取、Trust/CSP、
  HTML 第二 origin、内部 URL 判歧、页面外壳/资产/岛屿宿主、搜索、目录与导航、
  主题与设置。核心不变量由内核服务强制执行，不可被插件关闭或放宽。
- **插件宿主（`src/plugin.rs`）**：包含 `PluginHost`、`Context`、`Effect`、
  `Plugin` 与 `FormatProvider`；启动时组合内置清单、PATH 系统工具与插件目录
  清单，检查 `requires`、注册/回滚格式化提供者并解析当前文件可用 provider。
  内置插件通过 `Context` 注册类型化端口：预览处理器（`PreviewProcessor`）、
  动作（`ActionContribution`）、岛屿（`IslandContribution`）、资产
  （`AssetContribution`）与服务（`ServiceContribution`），全部返回可撤销
  `Effect`；`server.rs` 只查询 `preview/action/island/asset/service` 端口，
  不再按插件 id 或能力字符串硬编码判断。
- **内置插件**：声明与贡献注册在 `src/plugins/`（`core.rs`、`markdown.rs`、
  `source.rs`、`highlight.rs`、`search.rs`、`media.rs`、`archive.rs`、`html.rs`、
  `export.rs` 与 `format/{mod,core,java}.rs`），使用同一套注册与生命周期规则；
  资产仍通过 `include_str!`/`include_bytes!` 嵌入。Web 格式化提供者同样按模块拆分：
  `web/src/format/worker-core.ts` 与 `worker-java.ts` 各自构建为独立模块 Worker 与
  WASM 资产，一个语言升级不会影响其他提供者。具体渲染/打包实现复用核心模块
  （`render.rs`、`archive.rs`、`offline.rs`、`server.rs`、`web/src/`），html 子资源
  判定与 media 类型识别位于对应插件模块；入口选择、回退与页面贡献由插件端口决定。
  目录排序、表头、文件类型图标、触屏行操作与文件夹 zip 属于基础目录功能，留在
  内核，不是插件。
- **可选外部插件**：v1 已支持 PATH 系统工具探测与配置目录/可执行文件旁
  `plugins/*.toml` 格式化清单，不从被浏览根目录加载；其他能力类型仍为后续扩展点。
- **未实现的后续扩展点**：外部 WASM 预览处理器、外部客户端资产包等**目前不存在**，
  本文只把它们标为后续扩展点；不得按已实现能力编写代码、文档断言或验收。

## 2. 概念模型

### 2.1 Context、Plugin、Effect 与 coeffect

| 概念 | 含义 | 在 mirador 中的落点 |
|---|---|---|
| Plugin | 可独立激活的能力单元，声明 `requires`/`provides` 与贡献项；内置与外部插件共用同一描述语义 | 内置插件清单编译进二进制；外部插件由 v1 清单 + 可选命令描述 |
| Context | 插件激活期拿到的受控上下文：可读取核心服务、注册能力与贡献、获取取消/生命周期作用域；不暴露绕过内核校验的裸文件访问 | `PluginHost` 为每个激活实例创建独立 `Context`，插件只通过它接触宿主 |
| Effect | 一次注册返回的可撤销句柄；释放时移除对应的路由/能力/action/island/asset/设置项/提供者登记 | 所有注册都返回 `Effect`；回滚按逆序、幂等执行 |
| coeffect | 插件对其它服务/能力的声明式依赖（`requires`）；提供者出现/消失时依赖方自动激活或失活 | 启动依赖排序；运行期提供者注销时触发响应式失活与 effect 清理 |
| Service Definition | 稳定的能力契约，例如 `FormatProvider`；后续还有 `PreviewProcessor` 等 | 由 `src/plugin.rs`/内核定义；插件实现定义而不是互相直接调用 |
| Provider / Consumer | 提供者注册定义实现；消费者只按定义查询当前活跃提供者 | Prettier 内置提供者、系统工具提供者、manifest 命令插件都是 `FormatProvider`；源码页是消费者 |
| Profile / Bundle | bundle 是可组合的插件集合，profile 是运行场景选定的 bundle 组合 | 内置 bundle/profile 描述默认能力；外部插件需显式纳入 profile/配置才激活 |

这套模型对应 Cordis 论文（arXiv:2608.25512）的两个组合维度：

- **时间可组合（revertible effects）**：插件激活期间的所有变更都是可撤销 effect。
  中途失败、依赖失活或停止时，宿主按注册逆序释放 effect，不留下半注册的路由、
  按钮、岛或提供者。
- **空间可组合（reactive coeffects）**：插件之间只通过 `requires`/`provides` 与
  服务定义相连；某个提供者不可用时，依赖它的插件进入未激活状态，入口从页面和
  设置页消失；提供者恢复后按依赖顺序重新激活。没有“启动顺序写死”的隐式耦合。

### 2.2 激活、回滚与隐藏入口（v1 已实现范围）

1. `PluginHost::load()` 组装插件列表：内核与 `builtin_plugins()` 的内置插件清单
   （含 `format-prettier`、`format-prettier-java`）→ PATH 命中允许列表的系统工具（每个工具一个插件）
   → 插件目录 TOML 清单（按目录顺序、文件名排序）。清单校验 `api_version=1`（缺省按 1）、id 合法且不重复、至少
   声明一个扩展名/文件名；解析失败、版本不支持或缺少字段写入诊断并跳过。
2. 读取当前运行单元 `settings.toml` 的 `[plugins]` 开关：非核心插件设为 `false` 时
   标记 `disabled` 并跳过后续检查，核心插件不可关闭（只记诊断）。其余插件按
   注册顺序检查 `requires` 是否已被已激活插件提供，缺失时标记 `blocked` 并记录
   原因；通过依赖检查后调用 `Plugin::check` 做能力探测（命令是否存在等），失败
   标记 `unavailable`。v1 不做拓扑重排或主动环检测，配置开关在重启后生效。
3. 激活前保存 `Context` 快照；插件执行 `activate` 并返回/登记可撤销 `Effect`，
   格式化提供者通过 `Context::register_format_provider` 注册，预览处理器、动作、
   岛屿、资产与服务分别通过 `register_preview`/`register_action`/
   `register_island`/`register_asset`/`register_service` 注册。激活返回错误时
   恢复快照并标记 `failed`，不保留半注册贡献。
4. 页面渲染与路由只查询当前活跃端口：没有匹配 `FormatProvider` 时不渲染格式化
   按钮，没有活跃预览处理器/动作/岛屿/资产/服务时走内核回退或不输出对应入口。
5. 生命周期以启动期为主；磁盘清单增删改在重启后生效，不监听文件热加载。
   `Effect::revert` 与失败回滚已落地；提供者消失后依赖方响应式失活、依赖图
   拓扑排序与运行期重载是后续目标设计。

### 2.3 Service Definition / Provider / Consumer seam

`FormatProvider` 是第一个落地的服务定义（位于 `src/plugin.rs`）：

- **定义**：格式化能力的匹配规则（文件名/扩展名/语言/parser）、优先级、来源
  身份与执行方式；宿主负责解析当前文件可用提供者、统一超时和边界，不把具体
  工具名写进源码页。
- **Provider**：
  - 内置 `format-prettier`：把现有 Prettier standalone/官方与社区解析器声明为
    提供者；实际格式化仍在浏览器按需创建的专用 Worker 内执行，保持 F-123 的
    语言覆盖、解析行为、基础 5 秒超时并随内容大小放宽（最多 30 秒）、失败保留原文与不写回磁盘。
  - 可选系统工具提供者（插件 id `format-system-rustfmt`、`format-system-gofmt`
    等）：按内置白名单探测 PATH，命中即注册对应提供者；未探测到的不注册、不显示
    入口，并在设置页列出缺失工具。当前只保留实测较快的外部工具：`biome`（JS/TS/
    JSX/TSX/CSS/SCSS/Markdown/YAML/GraphQL）、`biome-json`（JSON/JSONC，强制展开）、
    `rustfmt`、`gofmt`、`ruff`、`clang-format`（C/C++/Java/C#/Proto）、`shfmt`、
    `fish_indent`、`stylua`、`tombi`。Black（大文件 Python 约 72 秒）、Google Java
    Format（2 MB Java 约 4 秒且易超时）、Taplo（大 TOML 极慢）与 ktfmt（1 MB 约
    5.5 秒）已移出白名单；用户仍可通过插件目录清单接入。系统探测提供者优先级 300，
    高于内置 Prettier（200）与 manifest 命令插件（100）；同优先级按注册顺序取第一个
    匹配。每个命令的程序路径按“设置页保存的 `plugins.toml` `[formatter_paths]`
    绝对路径（必须可执行）→ PATH 同名命令”解析。白名单内所有系统工具都注册为插件
    记录：找不到可执行文件时状态为不可用，卡片仍显示原因；路径在全局设置页配置。
  - manifest 命令插件：插件目录中的 v1 清单字段为 `api_version`、`id`、
    `name`、`description`、`extensions`、`file_names`、`command`、`args`、
    `timeout_ms`；`command` 为相对路径时按清单所在目录解析（Windows 缺少扩展名
    自动尝试 `.exe`），找不到再按绝对路径或 PATH 解析；由宿主在隔离执行边界内
    调用，输入经 stdin 传入，结果只作为纯文本返回。
- **Consumer**：源码页“格式化/原文”入口。页面只渲染当前活跃且匹配该文件的
  提供者对应的入口，并把所有匹配的活跃提供者按优先级列出为候选链（`data-format-candidates`）；
  点击后逐个尝试：外部工具失败或超时自动继续下一候选，再尝试内置 Prettier，
  全部失败才保留原文并提示；格式化结果是当前页面临时视图（F-123），不写磁盘；
  没有活跃提供者时不渲染按钮。

后续预览处理器沿用同一模式：内核固定预处理与安全门禁，插件实现
`PreviewProcessor` 并注册 effect；消费者（路由/页面组装）只按服务和优先级选择。

### 2.4 bundle 与组合（目标模型，v1 未实现配置）

v1 没有插件 bundle/组合配置文件或 `core-only` 启动参数；各运行单元在自己的
`settings.toml` `[plugins]` 中开关非核心插件（见 ADR 0055）。内置插件默认启用，
系统工具在 PATH 命中时自动启用，manifest 插件放入插件目录即启用。下面表格是
后续把内置能力拆成可组合 bundle 的目标，不是当前运行时行为。

bundle 是插件分组；组合预设是 bundle 的命名组合（这里的预设与运行单元无关）。
组合只选择插件能力与贡献，不覆盖内核策略；`--safe`、`--no-search` 等仍是内核
开关，不由预设取代。

| 类型 | 名称 | 包含内容 | 说明 |
|---|---|---|---|
| bundle | `core` | 内核全部核心服务 | 始终激活、不可被外部替换或卸载 |
| bundle | `preview` | `markdown`、`source`、`media`、`archive`、`html` | 预览与页面类型能力 |
| bundle | `export` | `export` 导出动作与离线包服务入口 | 打印/PDF、单文件 HTML、离线包 |
| bundle | `format` | `format-prettier` 内置提供者 | 格式化能力定义与源码页入口 |
| profile | `default` | `core` + `preview` + `export` + `format` | 现有功能基线；不执行外部命令 |
| profile | `extended` | `default` + 显式启用的外部插件（`format-system`、插件目录/PATH 的 manifest 命令提供者等） | 外部能力需显式纳入；仍遵守内核门禁与 `--safe` |
| profile | `core-only` | 仅 `core` | 诊断/最小能力集；核心只读服务与搜索仍可用 |

系统工具探测 provider 与 manifest 命令插件都属于外部可选能力，归入 `extended`
或显式配置的 profile；不放进 `default`，避免默认行为因本机 PATH 变化而漂移。
`format-system` 即使在 `extended` 中也只有探测到白名单工具时才出现提供者。

## 3. 分层：核心、内置插件与可选外部插件

### 3.1 核心服务（内核，不可被插件替换）

- **运行时与交付**：单文件二进制、内嵌资产、零外部请求；HTTP/HTTPS 监听、
  主端口与 HTML 第二 origin 端口冲突时直接报错并提示换端口（不自动顺延）、TLS 与
  同端口 308 明文重定向；HTML 第二 origin 只读静态镜像；内部 URL 标记判歧。
- **只读文件树与路径**：`--root`、canonicalize 与根夹紧、拒绝 NUL/反斜杠与
  symlink 逃逸、目录 301/尾斜杠规则、文件读取、下载 `Content-Disposition`、
  MIME/文本嗅探、大小格式化、编码检测与解码、文件扩展名分类（`.md`/`.markdown`）。
- **目录与导航基础**：目录索引骨架与固定列布局、表头排序、40 个文件类型图标、
  触屏行操作、文件夹 zip 打包、面包屑/PageHead/错误与空目录外壳、`dirrows`/
  `dirzip` 岛；全站导航分层预载、按需展开、导航记忆与容错。
- **搜索**：文件名搜索（全部文件）+ 文本内容搜索、编码感知、分批 cursor、
  2000 文件/约 1.2 秒/40 组/200 条/单文件 5 条上限、目录优先排序、过滤隐藏目录/
  `SKIP_DIRS`/超限文件、`--no-search` 门禁。
- **主题、设置与外壳**：Material 3 单一种子色与三态明暗、字体与基础图标、顶栏/
  主岛/TOC 几何、固定主岛与岛内滚动、自定义滚动条宿主、响应式与打印外壳、
  no-JS/焦点/减少动态效果契约；设置页、配置持久化与受控重启、`MIRADOR_CONFIG_DIR`。
- **安全边界**：Trust 拦截面与一次性令牌、CSP 四档与 nonce-only `script-src`、
  `nosniff`、`--safe` 放行规则、裸 HTML 信任边界、SVG sandbox CSP、协议白名单
  与相对目标重写管线（`rewrite_target` 是唯一 URL 管线）。
- **资产与岛屿宿主**：按页面组装 `data-islands`、内嵌资产版本 `?__mirador=asset&v=`、
  响应压缩、按需加载、内嵌字体/图标；`app.js` 中 19 个岛的加载框架与
  19 个岛的公共运行时契约。

### 3.2 内置扩展插件（编译进二进制）

| 插件 id（目标） | 能力与贡献 | 主要落点 | 覆盖功能 |
|---|---|---|---|
| `markdown` | `.md`/`.markdown` 渲染管线（comrak、URL 重写、安全链接、表格/标题/任务列表/图片包裹、sourcepos、渲染缓存）；标记页 TOC 岛/代码条/行定位岛 | `render.rs`、markdown 相关 CSS、`toc`/`code`/`linetarget` 岛 | F-17、F-18（deprecated）、F-19、F-20、F-22–F-27、F-33、F-50–F-53、F-94 |
| `source` | 源码页与 `?raw=1`、行号/锚点/高亮、大源码分块与调度、minimap、页内查找、Markdown 源码按行高亮、轻量源码模式、源码页操作与格式化入口宿主 | 源码页渲染、`source`/`minimap` 岛、hlworker | F-28–F-32、F-34、F-35、F-101、F-106–F-109、F-122 |
| `media` | 目录与文档内图片/视频/音频媒体预览岛、目录翻页与快捷键、原字节/懒加载交互 | `media` 岛、目录 `data-media` 属性 | F-105、F-125 |
| `archive` | 压缩包容器检测、虚拟路径、解压缓存、格式扩展、安全上限与文件名编码；真实目录优先、按需逐层嵌套（`archive_max_depth` 默认 2、1–5）、safe 隐藏 | `archive.rs`、`server/browse.rs`、存档错误页与目录视图 | F-81–F-85、F-92、F-131–F-133 |
| `html` | HTML 文件处理插件：可信根原文交接、未信任根第二 origin 重定向、子资源 MIME 判定、搜索/目录源码入口 | HTML 路由与 `fetch_kind` 逻辑；Trust/第二 origin 门禁仍由内核执行 | F-75、F-76、F-79 |
| `export` | 导出 PNG/PDF、单文件 HTML、链接递归内嵌、图片离线内嵌、原始 HTML 行为与代码复制、离线包、导出选项菜单 | `export` 岛、`offline.rs`、导出内部路由 | F-95、F-104、F-112–F-115、F-119 |
| `format` | 格式能力服务定义的消费者入口；内置 `format-prettier` 与独立 `format-prettier-java` Worker 提供者，外加系统工具探测与 manifest 命令提供者 | `src/plugins/format/`、`FormatProvider`、`web/src/format/worker-*.ts`、`formatworker-<id>.js`、源码页格式化视图 | F-123 |

### 3.3 可选外部插件（不在默认二进制内）

| 外部插件/能力 | 形态 | 行为与边界 |
|---|---|---|
| 系统工具提供者 | 内置探测逻辑 + 本机 PATH 白名单（biome/biome-json、rustfmt、gofmt、ruff、clang-format、shfmt、fish_indent、stylua、tombi） | 命中即注册 `format-system-<tool>` 提供者并按优先级优先于内置 Prettier；未命中不注册；源码页按匹配出现入口；执行走统一命令隔离与限制；执行失败自动降级下一候选；`--safe` 下隐藏系统提供者并回落内置入口，端点拒绝 |
| manifest 命令插件（format 清单） | 配置目录与可执行文件旁 `plugins/*.toml`；命令按绝对路径或 PATH 解析 | v1 清单声明 id/名称/扩展名/文件名/命令/参数/超时；只在用户触发格式化时于隔离临时 cwd 执行，stdin 输入、stdout 纯文本结果；缺失命令记录未启用原因；失败/超时保留原文并提示 |
| 未来外部能力 | WASM/沙箱预览处理器、外部导出/目录贡献、外部客户端资产包 | **尚未实现**的后续扩展点；需要新的 ADR 明确沙箱、签名、CSP 与资产嵌入/分发规则，不能默认假设存在 |

核心、内置与外部的关系：核心服务始终存在且不可被覆盖；内置插件与外部插件都经
`PluginHost` 的 `requires`/`provides`、`Effect` 与能力列表参与组合；外部插件不
获得新文件权限、不注入脚本、不改变搜索范围、不参与核心资产路由。

格式化工具按两层边界组织：第一层是内置 Web/WASM 提供者（Prettier core + Java，
跨平台单一资产）；第二层是本机 PATH 探测工具，优先探测可能更快的快速实现
（Biome/biome-json、clang-format、Ruff、Tombi 等），命中即优先
于内置 Prettier，否则逐层回落内置提供者或插件目录清单。不随包附带原生格式化器或
额外插件目录，发布产物保持单个二进制。

## 4. 能力组合与优先级

### 4.1 内核前置门禁（不可被插件覆盖）

所有请求先经过固定内核管线：内部 URL 标记判歧 → URL 解码与路径解析 →
canonicalize/根夹紧/尾斜杠规则 → `--safe`/Trust/HTML 门禁 → 大小策略与 HTML
第二 origin 判定 → 资产/内部路由或文件预览选择。插件只能在这一管线之后参与
“如何预览/提供什么格式化能力”，不能改变路径解析、可见文件集合、Trust 响应、
CSP 头或第二 origin 行为。压缩包容器段检测发生在预览处理器之前；嵌套包按路径段
逐层进入，最多 `archive_max_depth` 层（默认 2），到上限按普通文件；真实目录优先于
同名压缩包虚拟路径。

### 4.2 预览处理器优先级

迁移为内置插件后，预览选择按“内核门禁 → 匹配的活跃处理器按优先级降序 →
同一处理器可拒绝并回落到下一个 → 最终内核兜底错误或轻量源码”执行。同优先级
内置插件优先于外部插件，再按插件 id 字典序，保证结果确定。当前内置默认顺序与
现有实现一致：

| 优先级 | 处理器 | 归属 | 匹配与说明 |
|---|---|---|---|
| 900 | 压缩包容器 | 内置 `archive` | 第一段为受支持归档容器时进入虚拟路径；真实目录优先；`--safe` 下不可见 |
| 800 | HTML 文件 | 内置 `html` | `.html`/`.htm` 经内核 Trust 门禁：可信根顶层原文，未信任根 302 第二 origin；`?raw=1`/safe 交给源码处理器 |
| 700 | Markdown 文档 | 内置 `markdown` | 仅 `.md`/`.markdown`；经 Trust/CSP/大小门禁后渲染；超 `--max-preview` 拒绝并回落轻量源码；`.mdx` 不匹配 |
| 600 | 媒体文件 | 内置 `media` | 图片/音频/视频/PDF 原字节内联与媒体预览岛；不受 `--max-preview` 强制降级；`?download=1` 仍强制下载 |
| 100 | 源码页 | 内置 `source` | 文本源码、非 Markdown、`?raw=1`、超限回落与包内文本；自定义快捷键/行锚点/轻量模式 |
| 未来 | 外部预览处理器 | 可选外部（未实现） | 仅作为后续扩展点；必须位于内核门禁之后，不得抢占/绕过压缩包与 HTML 安全边界；内置源码兜底始终可用 |

### 4.3 格式化能力组合（v1 行为）

- 消费者查询 `PluginHost::format_provider_for(path)`：在所有匹配的活跃提供者中取
  `priority` 最高者，同优先级按注册顺序取第一个；未激活插件、失败插件、未探测到的
  系统工具都不在 `providers` 中，入口隐藏。`--safe` 查询会跳过系统引擎
  提供者，被排除后仍可回落内置 Prettier。
- 两层优先级：系统 PATH 探测工具 300（按 `SYSTEM_TOOLS` 顺序：`biome`、
  `biome-json`、`rustfmt`、`gofmt`、`ruff`、`clang-format`、`shfmt`、`fish_indent`、
  `stylua`、`tombi`）→ 内置 Prettier 200（`format-prettier` / `format-prettier-java`）
  → manifest 命令插件 100（按插件目录与文件名顺序）。每个 PATH 工具的路径先取
  `plugins.toml` `[formatter_paths]` 中配置的绝对路径；配置缺失或不可执行时回退
  PATH 同名命令；仍找不到时该工具不注册，继续回落内置 Prettier，内置也不支持该
  类型时不显示格式化入口。运行期按候选链逐个尝试：外部工具失败或超时继续下一个
  候选，内置 Prettier 之后还会尝试 manifest 命令插件；全部失败才保留原文并提示。
- 提供者选择只影响“用哪个格式化实现”，不改变文件可见性、Trust/CSP/大小限制
  或结果只读语义；格式化输出仅在当前页面临时展示，退出回到原文。PATH 探测命中
  覆盖同一扩展名时优先于内置 Prettier，未命中才回落到内置提供者或 manifest 插件。

## 5. 贡献点与按需加载

### 5.1 预览、action、island、asset 与服务贡献（已落地类型化端口）

`Context` 与 `PluginHost` 已实现类型化贡献注册：`PreviewKind`（archive/html/
markdown/media/source）及优先级、`ActionKind`（htmlSource/export）、
`IslandKind`（media/toc/code/linetarget/source/minimap/export）、
`AssetKind`（highlight CSS/JS）与 `ServiceKind`（contentSearch/highlight）；
内置声明在 `src/plugins/` 各模块。内置插件在激活时通过 `Context::register_*` 注册并返回 `Effect`，
`server.rs` 与 `html_page` 只查询 `preview/action/island/asset/service` 或
`highlight_enabled()`，不再出现插件 id 字符串。设置项由设置页按插件记录展示，
非核心插件可在此启停；外部插件 v1 仍只开放格式化提供者。下表给出各贡献类型的约束。


| 贡献类型 | 注册内容 | 生效与撤销 | 约束 |
|---|---|---|---|
| Action | 页面操作区的按钮/菜单项描述：id、适用页面（目录/文档/源码/搜索）、图标/文案、顺序、触发的岛或内部请求 | 注册返回 `Effect`；插件失活/失败即从服务端渲染中移除，不留下死按钮 | 声明式描述由服务端外壳渲染；无 JS 时保持可读或隐藏；不注入任意 HTML/内联脚本 |
| Island | 岛名称与挂载入口：页面满足条件时加入 `body[data-islands]`，由 `app.js` 按 immediate/idle/visible 水合 | 插件活跃且当前页需要时才列出；effect 释放后不再列出 | 内置插件的岛代码编译进 `app.js`；岛失败不阻断其它岛；无 JS 基线保留；外部插件 v1 不贡献客户端 JS/island |
| Asset | 内嵌资产（JS/CSS/字体/Worker/图标）并登记版本与 MIME | 资产访问走 `?__mirador=asset&v=<hash>`；插件未激活不渲染引用 | 一律 `include_str!`/`include_bytes!` 编进二进制；不出现外部 `<link>`/`<script src>`；CSP 只信任 per-response nonce，worker 仅 `worker-src 'self'` |
| 设置项 | 插件状态、版本/API、来源、`requires`/`provides`、失败原因 | 能力注册自动进入设置页能力视图；effect 释放即移除 | 运行单元设置页可开关插件；全局设置页可配置白名单系统工具路径或上传；外部清单不支持任意设置表单 |

### 5.2 岛屿归属（目标）与当前清单

当前 `web/src/islands.ts` 注册 19 个岛；迁移后按目标插件归属组织，全部仍由
内核岛宿主统一水合：

| 归属 | 岛 | 加载策略 |
|---|---|---|
| 核心外壳/宿主 | `appearance`、`nav`、`search`、`islandhead`、`filetools`、`more`、`dirrows`、`dirzip`、`totop`、`scrollbar`、`settings` | 按页面即时或 idle 水合；`--no-search` 省略 `search`；目录增强能力属于核心 |
| 内置 `markdown` | `toc`、`code`、`linetarget` | 仅 Markdown 文档页；按标题/代码块/搜索定位需要 |
| 内置 `source` | `source`、`minimap` | 仅源码页且非轻量模式；分块高亮按可见块懒加载 |
| 内置 `media` | `media` | 目录页仅带 `data-media` 行时挂载；文档页有媒体时 idle 挂载 |
| 内置 `archive` | `archive` | 仅加密压缩包密码弹窗页，正文有 `data-archive-unlock` 时挂载 |
| 内置 `export` | `export` | 文档页 idle 挂载；无 JS 隐藏导出按钮 |

### 5.3 按需加载

- 页面只声明当前活跃插件与当前页面真正需要的岛；未激活/不匹配页面的插件贡献
  不进入 HTML。
- 重资产按需：highlight.js/highlight.css 只在源码页与含代码的文档加载（F-102）；
  大源码高亮在空闲时逐块进行，超大单块交给 Worker；格式化 Worker 只在用户点击
  “格式化”时创建并在单次请求后终止（F-123）；Prettier 不进入主 `app.js`。
- 外部命令提供者只在用户请求格式化且选中该提供者时执行；不在页面加载、搜索或
  目录浏览时预热执行。
- 资产版本统一计入 `asset_version()`；构建时 minify 与 `MIRADOR_WEB_PREBUILT`
  交叉构建路径保持不变。

## 6. 搜索：基础文件名搜索 + 内容搜索插件

文件名搜索、分批游标、目录过滤与安全限制属于核心；正文内容扫描由内置插件
`ext-search-content` 通过 `search.content` 能力提供，关闭后搜索路由只返回文件名
命中、不读取文件内容（在该运行单元 `settings.toml` 的 `[plugins]` 中关闭）。搜索不开放外部索引器：

- 覆盖范围固定：文件名覆盖所有文件（含图片/PDF/二进制）；正文只扫可识别文本
  （Markdown、文本扩展名/已知文件名与嗅探为文本的文件），按核心编码检测解码，
  跳过隐藏目录、`SKIP_DIRS`、超 `--max-preview` 的文件与 UTF-32/二进制；
  压缩包内部不参与搜索（F-36、F-37、F-44、F-85、F-89）。
- 分批与游标由核心掌控（F-99、F-124）：每批上限、40 组/200 条/单文件 5 条、
  `cursor` 续扫与目录优先阶段编码都不随插件变化；`--no-search` 由内核关闭入口与
  路由。
- 搜索结果的行定位消费内置 `markdown` 的 sourcepos/`linetarget` 与内置 `source`
  的行锚点（F-40、F-41、F-79），但搜索范围、排序、URL 生成与安全过滤不交给插件。
- 插件提供的预览/格式化结果不写回磁盘、不进入搜索索引；未来若要扩展搜索只能
  在核心服务内追加显式契约并另立 ADR，不能绕过路径、Trust、safe 与分批上限。

## 7. 设置页能力展示

设置页（`/settings?__mirador=settings`，F-126）在配置表单下方显示
`#settings-plugins` 插件与能力面板，非核心插件可在其中启停：

- 列出活跃插件的名称、类别（核心/内置扩展/外部能力）与处理的文件类型/语言说明；
  格式化器卡片直接写清支持的格式和扩展名，不显示“N 个格式化器”数量徽标。
- 列出未启用插件及状态（已禁用/缺少依赖/不可用/初始化失败）与原因；未探测到的
  系统工具以不可用插件卡片展示（含原因）；同时列出 manifest 解析/版本/重复 id、
  核心插件关闭忽略与 `plugins.toml` 解析等诊断，以及扫描的插件目录路径。
- 插件分组（核心能力/内容与预览/格式化器）本身也是可折叠子项；格式化器卡片
  不显示“已生效/未生效”标签，未探测到的工具仍以不可用插件卡片与原因提示显示。运行单元设置页
  只提供插件开关与状态，不再提供格式化器路径输入或上传。路径与上传在全局设置页
  「格式化器与工具」配置，保存到全局 `plugins.toml` 的 `[formatter_paths]`，保存
  带版本校验；插件开关写在各运行单元 `settings.toml` 的 `[plugins]`，只影响该单元。
  每个外部二进制对应一个可开关插件（Biome 的 Web/文档与 JSON 打印模式共享同一个
  `biome` 路径）。
- 设置页运行在按需进程的临时端口 settings origin（`127.0.0.1:0`），主 origin 不
  注册设置路由；通过 `mirador settings-link <名字>` 或 `settings-link --global`
  生成的 10 分钟链接换取进程内会话进入。不提供上传清单、编辑插件目录或触发布局/
  命令执行的表单；表单提供“保存”（仅落盘并保持会话）与“保存并重启”按钮，要求
  CSRF 令牌与同源 `Origin`；配置目录隔离通过 `MIRADOR_CONFIG_DIR`。v1 不展示
  manifest 版本/优先级矩阵或 bundle 生效结果。
- 基础配置目录的 `plugins.toml`（提供者/格式化器路径/上传上限）与 `trust.toml` 是全局共享
  的，保存带文件内容版本校验，其他实例已修改时返回冲突并提示刷新；运行单元自己
  的端口、根目录、TLS、插件开关与设置链接位于 `instances/<名字>/`。

## 8. 插件目录发现与安全

### 8.1 发现位置与清单 v1

- **内置插件**：编译期注册表，不读取磁盘清单，不依赖外部文件。
- **插件目录**：可选的可执行文件旁 `plugins/` 与 `<基础配置目录>/plugins`
  （`MIRADOR_CONFIG_DIR` 可覆盖配置目录）；只扫描这两个目录顶层下的 `*.toml`
  清单，按目录顺序与文件名排序。被浏览根目录及其子目录永远不参与发现。Release
  产物不附带 `plugins/` 目录，保持单文件分发；用户需要扩展时可自行放入清单，
  清单用相对命令即可使用。
- **系统 PATH**：只用于内置白名单系统工具探测，以及解析清单中声明的命令名；
  裸二进制若没有清单声明不会被当作通用插件加载。
- **开关与深层设置**：插件开关位于各运行单元 `settings.toml` 的 `[plugins]`，可按插件 id
  （如 `format-prettier`、`format-system-rustfmt`、`plugin.<manifest-id>`）写布尔
  值，`false` 关闭非核心插件；核心插件关闭会被忽略并写诊断。旧版全局 `plugins.toml`
  里的 `[plugins]` 开关不再生效，也不会影响任何运行单元。全局 `plugins.toml` 的
  `[formatter_paths]` 按工具命令名（如 `biome = "/opt/homebrew/bin/biome"`、
  `ruff = "/usr/local/bin/ruff"`）保存服务器绝对路径，在全局设置页配置并带版本校验，
  重启后生效；未知工具名忽略并写诊断。
  全局设置页每个格式化器路径行还提供文件选择上传：上传的本机可执行文件保存到基础配置目录
  全局共享的 `tools/<command>-<内容哈希>` 并自动写入 `[formatter_paths]`，与手动输入同时提供
  时上传文件优先。
- **清单 v1**（不提供 v0 兼容层）：字段为 `api_version`（缺省按 1，其他值拒绝；旧 `api` 字段忽略，不据此拒绝）、
  `id`（仅字母数字/`-`/`_`，重复 id 第二个忽略）、`name`、`description`、
  `extensions`、`file_names`、`command`（程序名或相对/绝对路径，无 shell 字符串；
  相对路径相对清单目录解析）、`args`（字面量参数数组，可用 `{filename}` 占位符
  替代为文件 basename）、`timeout_ms`（100–60000，默认 5000）；至少声明一个扩展名或文件名。未知
  版本、缺字段、解析失败与重复 id 记录诊断并跳过。v1 不支持 manifest 声明
  `requires`/`provides`/优先级/bundle；超时、大小与并发由宿主固定上限。

### 8.2 执行与安全边界

- **路径**：插件不直接获得根路径参数；文件内容由核心按正常路径解析、Trust/
  safe/大小门禁读取后交给能力层。外部命令不读取被浏览根目录内的配置文件
  （如 `.prettierrc` 等），也不写根目录；所有文件写入仅限插件自身入口与系统
  临时目录。
- **隔离临时 cwd**：每次命令型格式化在系统临时区下新建 0700 目录作为 cwd，
  结束后清理；stdin 传入待格式化文本，stdout 收取纯文本结果；参数与环境变量中
  不暴露根路径，环境变量按白名单清理，不读取用户根外任意配置。
- **超时、大小与并发**：系统工具服务端默认 5 秒超时（清单可配 100–60000 ms）；客户端系统工具请求基础 8 秒、内置 Worker 基础 5 秒，并随内容大小放宽（最多 30 秒），超时终止子进程
  并清理临时目录；输入受当前文件与 `--max-preview`/轻量模式约束（F-122 轻量源码
  不显示格式化入口），服务端端点另有 32 MB 输入硬上限，输出上限 32 MB，超限
  失败并保留原文；全局并发上限 2，忙碌时返回错误提示。
- **Trust / CSP / safe**：插件不能改变 Trust 拦截面、CSP nonce、`nosniff`、
  第二 origin 或 SVG sandbox；格式化结果是文本节点，不按 HTML 解析，不刷新
  页面外壳，不注入 CSS/JS。`--safe` 下查询时排除外部命令型提供者、源码页隐藏入口，`/_format` 端点拒绝；`--no-search`
  与 Trust 状态不受插件影响；所有插件入口沿用内部 URL 标记、同源校验与路径
  夹紧。
- **失败隔离**：发现/激活失败在启动期回滚并隐藏入口；单次格式化失败只提示并
  保留原文，不卸载已激活插件，不影响其它请求。插件目录缺失或不可读只导致
  外部插件不可用，不影响内核与内置插件启动。
- **信任声明**：外部命令插件是用户本机安装的代码，以当前用户权限运行，不是
  OS 级沙箱；不要把不可信来源的工具放进插件目录/PATH 后启用。WASM/沙箱外部
  插件是后续扩展点，当前未实现；未来实现需另行定义沙箱、签名与资产注入规则。

## 9. 功能全量盘点

下表覆盖 `docs/reference/features.md` 当前全部 141 条（F-01–F-142；F-97 无条目、
编号空缺），包括乱序编号 F-118 等；F-18 与 F-103 已 deprecated，明确标注且不计为
现行能力。归属按插件端口划分；具体渲染实现仍在单二进制内的 `src/server.rs` 与
核心模块中，但入口选择与回退已通过类型化端口完成。

### 9.1 核心服务（76 项）

| ID | 功能 | 核心服务与落点 |
|---|---|---|
| F-01 | 单文件二进制 | 内核构建约束：资产与内置插件全部内嵌，运行时零外部请求 |
| F-02 | `--root` / 默认当前目录 | 路径服务 `resolve_root` 与 canonicalize |
| F-03 | `--host` / `--port` / `run` | HTTP 监听器、主端口冲突报错与启动日志 |
| F-04 | `--safe` | 安全策略门禁与放行白名单 |
| F-05 | `--max-preview` | 预览大小策略与轻量判定，供预览插件消费 |
| F-06 | `--no-search` | 搜索门禁与岛清单省略 `search` |
| F-07 | `--trust` / `--untrusted` | Trust 服务本次运行覆盖 |
| F-08 | `--security-level` | CSP 档位与 Trust 配置持久化 |
| F-09 | 目录索引 | 目录服务与页面外壳（排序、图标、打包操作属于核心目录能力） |
| F-10 | 目录 301、文件尾斜杠与 URL 编码 | 路径与路由规则 |
| F-11 | 面包屑 | 页面外壳与缝隙面包屑 |
| F-12 | 文件下载 | 核心文件读取、流式响应与 `Content-Disposition` |
| F-13 | MIME 与文本嗅探 | 文件分类与读取服务 |
| F-14 | 图片 / PDF 内联 | 核心原字节内联响应（`media` 插件提供交互预览岛） |
| F-15 | 空目录与错误页 | 页面外壳与错误面板 |
| F-16 | 文件大小显示 | 核心格式化工具 `format_size` |
| F-21 | 协议白名单 | 安全层 URL/协议校验，Markdown 渲染必须调用，插件不可替换 |
| F-36 | 文件名搜索 | 搜索服务（全文件类型） |
| F-37 | 内容搜索 | 搜索服务 + 核心编码解码与文本判定 |
| F-38 | 结果分组与文案 | 搜索服务与搜索页面 |
| F-39 | 文件标题行跳转 | 搜索服务结果链接 |
| F-40 | Markdown 行定位 | 搜索服务（消费 `markdown` 的 sourcepos 与行定位数据） |
| F-41 | 文本行定位 | 搜索服务（消费 `source` 的行锚点） |
| F-42 | 搜索弹层与快捷键 | 搜索服务与 `search` 岛 |
| F-43 | 空结果 / 截断 | 搜索服务用户提示 |
| F-44 | 搜索过滤 | 搜索服务：隐藏目录、`SKIP_DIRS`、超限文件、safe 限制 |
| F-99 | 渐进搜索与扫描上限 | 搜索服务分批、cursor 与全局/单文件条数上限 |
| F-124 | 搜索目录优先与全文本扫描 | 搜索服务 `dir` 参数、阶段游标与排序 |
| F-45 | 统一页头结构（PageHead） | 页面外壳与 `PageHead`/`PageMeta`/`PageAction` |
| F-46 | 全站导航预取 | 导航服务与 `/_nav` 预载接口、`nav` 岛 |
| F-47 | 导航树行为 | 导航服务与 `nav` 岛（目录展开、文件导航、按需单层加载） |
| F-48 | 导航浮层/抽屉 | 导航岛与外壳布局 |
| F-49 | 导航记忆 | 导航岛 localStorage 与祖先链补加载 |
| F-54 | 明暗三态 | 主题服务、`appearance` 岛与 token |
| F-55 | 回到顶部 | 外壳 `totop` 岛 |
| F-56 | 响应式布局 | 外壳 CSS 与媒体查询 |
| F-57 | 打印样式 | 外壳 `@media print`（`export` 的打印/PDF 复用） |
| F-71 | 无 JS 基线 | 页面外壳与岛宿主的无 JS 契约 |
| F-72 | 焦点与键盘 | 外壳/岛宿主公共交互行为 |
| F-73 | 减少动态效果 | 外壳 CSS `prefers-reduced-motion` |
| F-74 | 失败状态 | 外壳与公共反馈（复制/导航/搜索空态） |
| F-100 | 干净顶栏与页面身份布局 | 页面外壳、顶栏与 gap 面包屑 |
| F-98 | 固定主岛与岛内滚动 | 外壳与 `scrollbar` 岛滚动容器契约 |
| F-110 | 单列正文宽度与宽表格 | 外壳布局与正文容器（Markdown 表格规则归 `markdown`） |
| F-111 | 主岛自定义滚动条 | 外壳 `scrollbar` 岛（源码页由 `minimap` 复用） |
| F-121 | Material 3 视觉系统 | 主题/外壳/内嵌字体与基础图标资产（文件类型图标属于核心目录能力） |
| F-126 | 设置页与重启 | 设置服务、`settings` 岛、配置持久化与受控重启；新增插件与能力面板 |
| F-103 | 外观预设（deprecated） | 已被 F-121 取代的历史外观预设，不再提供，保留编号作废说明 |
| F-58 | Trust 拦截面 | Trust 服务与一次性令牌 |
| F-59 | CSP 四档 | 安全响应层 `csp_header`/nonce 策略 |
| F-60 | 路径安全 | 核心路径解析、canonicalize、根夹紧与 FIFO 防护 |
| F-61 | safe 模式 | 安全策略门禁（与 F-04 同源）及搜索/压缩包可见性约束 |
| F-62 | 安全响应头 | 安全响应层 `nosniff` 等响应头 |
| F-63 | 裸 HTML 信任边界 | Trust/CSP 内核约束 + Markdown 渲染输出边界 |
| F-77 | HTML 第二 origin 隔离 | 内核第二 origin 监听、静态镜像与安全边界（`html` 负责交接） |
| F-78 | SVG 直开 sandbox | 文件响应安全头 `SVG_SANDBOX_CSP` |
| F-96 | HTML 第二 origin 端口/回退 | 内核端口分配、回退与错误提示 |
| F-87 | 内部 URL 查询消歧 | 内核路由与内部标记 |
| F-88 | Markdown 扩展名口径 | 内核文件分类（`.md`/`.markdown` 与 `.mdx`）供 `markdown` 消费 |
| F-89 | 编码检测与 UTF-8 预览 | 编码服务（BOM/UTF-8/UTF-16/chardetng） |
| F-90 | 编码感知下载/raw charset | 编码服务与文件响应 charset |
| F-116 | HTTPS / TLS 服务 | 内核 HTTP/TLS 监听与证书校验 |
| F-117 | HTTPS 同端口明文 308 | 内核监听层协议嗅探与 308 重定向 |
| F-86 | 导航容错 | 导航服务 `partial` 与不可读目录处理 |
| F-91 | 导航分层预载与按需展开 | 导航服务、`/_nav?__mirador=nav` 与 `nav` 岛 |
| F-102 | 资源按需加载与压缩 | 内核资产/岛宿主与响应压缩（构建期 minify 属基础设施） |
| F-128 | 插件宿主与格式化能力 | `src/plugin.rs`：PluginHost/Context/Effect、内置清单、系统工具插件（每个外部二进制一个可开关插件，未探测到也以不可用记录展示）、插件目录 manifest、全局设置页写入 `plugins.toml` `[formatter_paths]` 的路径配置（配置路径→PATH→内置 Prettier→manifest 按优先级回落）、运行期候选降级链与受限执行；manifest 相对命令按清单目录解析，release 保持单文件、不附带插件目录 |
| F-129 | 运行单元与 `--from` | 运行单元配置目录、`run`/`--from`、运行锁与 `instances` 运维 |
| F-130 | 手机窄屏折叠不丢数据与触屏交互 | 页面外壳与响应式 CSS、移动端折叠与触屏交互 |
| F-132 | 资源限制配置 | 核心限制解析/校验与运行状态接线；运行单元资源限制表单 |
| F-134 | 统一耗时操作 loading | `loading.ts` 统一遮罩与场景，接入核心页面操作 |
| F-138 | 错误页返回上一页 | 页面外壳、错误页与历史返回处理 |
| F-139 | 目录/压缩包返回原行定位 | 目录/虚拟目录的返回目标与 `.is-return` 高亮 |
| F-140 | 空目录空态重设计 | 目录页外壳、`.empty-icon` 空态与操作 |
| F-141 | 设置页配置项 `?` 说明 | 设置页外壳、帮助面板与字段呈现 |
| F-142 | 设置页保存反馈与全局 Trust 目录编辑 | 设置服务/控制器保存反馈、全局 Trust 行编辑 |


### 9.2 内置扩展插件（56 项）

| ID | 功能 | 内置插件与落点 |
|---|---|---|
| F-17 | comrak 语义 | `markdown`：`render.rs` comrak 配置与 formatter |
| F-18 | VS Code 语义基准（deprecated） | `markdown`：历史基准，已被 F-17/ADR 0040 取代，不再验收 |
| F-19 | 裸 HTML 透传 | `markdown`：输出透传；Trust/CSP 由核心约束 |
| F-20 | 相对目标重写 | `markdown`：`rewrite_target` 管线（核心安全校验共用） |
| F-22 | comrak 扩展集 | `markdown`：footnotes/alerts/定义列表/shortcodes/上下标等 |
| F-23 | 表格对齐与描边 | `markdown`：表格 formatter 输出 `style="text-align:…"` 与样式 |
| F-24 | 标题与任务列表 | `markdown`：标题 `id`/锚点、只读 checkbox；TOC 复用 id |
| F-25 | 图片放大包裹 | `markdown`：`<a class="zoom">` 包裹与徽章保护 |
| F-26 | 渲染缓存 | `markdown`：按路径/mtime/size 等失效的渲染缓存 |
| F-27 | 渲染行定位数据 | `markdown`：按需输出 `data-sourcepos` |
| F-33 | 超大代码块 | `markdown`：>256 KB 代码块关闭自动高亮并提示 |
| F-50 | TOC 目录岛/细轨 | `markdown`：`toc` 岛；宽屏外壳几何由核心提供 |
| F-51 | TOC 文字大纲 | `markdown`：`toc` 岛悬停浮层与展开大纲 |
| F-52 | 窄屏内联 TOC | `markdown`：<1100px 正文顶部折叠块 |
| F-53 | 代码工具条 | `markdown`：`code` 岛语言条与复制回退 |
| F-94 | 引用块留白 | `markdown`：引用块样式与首末元素外边距收口 |
| F-28 | 非 Markdown 文档文本 / `?raw=1` | `source`：源码页服务端输出与编码标签 |
| F-29 | 源码页头 | `source`：页头元信息/操作（PageHead 外壳由核心提供） |
| F-30 | 行锚点与高亮 | `source`：`#L<n>` 锚点、highlight.js 延迟补色 |
| F-31 | 大源码分块 | `source`：>256 KB 与 >500 行按 500 行分块与 `content-visibility` 门禁 |
| F-32 | 无 JS 源码 | `source`：无 JS 全文与行号可读 |
| F-34 | 源码行定位 | `source`：分块/小源码目标行定位与高亮 |
| F-35 | 源码页操作 | `source`：搜索、复制、预览等操作贡献 |
| F-101 | 大源码高亮调度 | `source`：`source` 岛空闲逐块高亮、Worker 串行与 3 秒超时 |
| F-106 | 非文档页无阴影与源码行号 | `source`：非文档页面无投影、sticky 行号与 12px 列 |
| F-107 | 源码页 minimap | `source`：`minimap` 岛 canvas 缩略图与自定义滚动条 |
| F-108 | 页内查找开关与保留 | `source`：查找框显隐、查询保留与 Esc 收起 |
| F-109 | Markdown 源码高亮与长行边界 | `source`：按行高亮 Markdown 源码与长行横向滚动 |
| F-122 | 超大文件轻量源码 | `source`：轻量模式（不加载高亮/source 岛、保留全文/分块/复制/下载） |
| F-105 | 媒体预览岛 | `media`：`media` 岛、模态查看器与快捷键 |
| F-125 | 媒体预览目录翻页 | `media`：当前目录媒体列表、上一项/下一项与暂停旧媒体 |
| F-81 | 压缩包虚拟路径 | `archive`：容器识别、虚拟路径与真实目录优先 |
| F-82 | 压缩包解压缓存 | `archive`：0700 临时根、单飞、mtime/size 失效与 LRU |
| F-83 | 压缩包安全与上限 | `archive`：加密/多卷/穿越/软链/炸弹拒绝与固定上限 |
| F-84 | 压缩包文件名编码 | `archive`：UTF-8 → GBK → CP437 回退 |
| F-85 | 压缩包导航/搜索边界 | `archive`：导航只列包文件、搜索不扫包内、safe 隐藏 |
| F-92 | 压缩包格式扩展 | `archive`：ZIP 容器、tar 家族、7z、xz 内存上限与标签 |
| F-75 | HTML 文件 Trust 门控 | `html`：可信根原文、未信任根第二 origin、`?raw=1` 与 safe 交接 |
| F-76 | HTML 子资源 MIME | `html`：`fetch_kind` 与子资源 MIME/charset 判定 |
| F-79 | HTML 搜索/目录入口 | `html`：搜索行到 `?raw=1#L<n>`、目录源码入口 |
| F-95 | 导出图片 / PDF | `export`：`export` 岛 PNG 长图、打印/PDF 与反馈 |
| F-104 | 单文件 HTML 导出 | `export`：自包含 HTML、样式裁剪、字体/图片内嵌与链接绝对化 |
| F-112 | 导出 HTML 图片离线内嵌 | `export`：同源/外链图片与 `srcset` 内嵌、预算与绝对 URL 降级 |
| F-113 | 导出 HTML 原始行为与代码复制 | `export`：保留原始 HTML 行为、导出内联复制脚本 |
| F-114 | 单文件 HTML 链接文档递归内嵌 | `export`：链接文档递归、页/深度/字节预算与文件内导航 |
| F-115 | 完整离线包导出 | `export`：服务端可达集合 zip、token 流式下载与临时清理 |
| F-119 | 导出 HTML 选择菜单与离线包多字节修复 | `export`：单文件/离线包菜单、焦点与 UTF-8 边界修复 |
| F-80 | 触屏下载可见性 | 核心目录：`@media (hover: none)` 行操作常显 |
| F-118 | 目录表头与排序 | 核心目录：表头吸顶、排序状态与文件夹优先 |
| F-120 | 目录文件类型图标 | 核心目录：`file_icons.rs` 40 个内嵌单色图标与中性底块 |
| F-123 | 源码临时格式化 | `format`：`FormatProvider`、内置 `format-prettier` 与源码页临时视图；外部提供者按优先级形成候选降级链，见 9.3 |
| F-131 | 压缩包虚拟目录打包下载 | `archive`：已解压子树打包、token 绑定与安全限制 |
| F-133 | 嵌套压缩包与 `archive-max-depth` | `archive`：逐层解压、深度门禁与各层预算 |
| F-135 | `.xhtml`/`.xht` 纳入 HTML 预览 | `html`：与 HTML 同规则、第二 origin 与源码入口 |
| F-136 | Trust 模式压缩包链接 | `archive`：链接策略、包内硬链接、跳过统计与缓存键 |
| F-137 | 加密压缩包按密码预览 | `archive`：密码弹窗、进程内会话与密码指纹缓存键 |


> 说明：文件夹打包下载（`directory_zip`/`dirzip`）属于核心目录能力；
> `docs/reference/features.md` 尚未给它独立 `F-xx` 编号；后续补编号时追加新号，
> 不重排旧号。

### 9.3 可选外部插件（F-123 的可选扩展路径）

| 能力 | 形态 | 对应功能与约束 |
|---|---|---|
| `format-system` 系统工具探测 | 外部可选提供者 | F-123 的扩展路径之一：按白名单探测 PATH 中的 CLI 格式化器；未启用/未探测到不提供入口；`--safe` 下查询时排除、入口隐藏 |
| format 清单命令插件 | 插件目录/PATH 的 v1 清单 + 命令 | F-123 的扩展路径之一：manifest 命令型 `FormatProvider`，仅在用户请求格式化时于隔离临时 cwd 执行，受超时/大小/并发/路径/Trust/CSP 约束 |
| 未来外部能力 | 后续扩展点（未实现） | 外部 WASM/沙箱预览处理器、外部导出/目录贡献、外部客户端资产包等；需要单独 ADR，不占用当前功能编号，当前代码与验收不得假设其存在 |

### 9.4 构建、发布与测试基础设施（9 项）

| ID | 功能 | 基础设施落点 |
|---|---|---|
| F-64 | Web 构建 | `build.rs`、`web/build.mjs` esbuild 构建与 `MIRADOR_WEB_PREBUILT` |
| F-65 | CI 矩阵 | GitHub Actions 跨平台测试、四目标构建与 npm typecheck |
| F-66 | Release 工作流 | tag 构建四平台包、`SHA256SUMS` 与 GitHub Release |
| F-67 | Artifact 冒烟 | `tests/smoke-artifact.sh` 发布二进制目录/渲染/资产/下载/CSP 冒烟 |
| F-68 | 文档链接/状态检查 | `tests/check-doc-links.mjs` 与状态一致性检查 |
| F-69 | 性能预算 | `tests/perf-source.mjs` 源码页性能预算 |
| F-70 | 测试可追踪 | 功能矩阵、自动套件、夹具说明与视觉报告互链 |
| F-93 | Chromium 111 基线 CSS/JS 回退 | CSS/JS 基线 lint、构建 target `chrome111` 与降级探针 |
| F-127 | 并行 feature 测试运行器 | `tests/run-feature.mjs` 并行模块、`MIRADOR_FEATURE_JOBS` 与汇总；`tests/run-all.sh` |

### 9.5 覆盖核对

- 核心服务 76 项（含 F-128 插件宿主）、内置扩展插件 56 项、构建测试基础设施 9 项，
  共 141 项，与 `docs/reference/features.md` 当前的 `F-01`–`F-142`（F-97 空缺）
  逐条对应。
- 可选外部插件当前不独占任何 `F-xx`，是 F-123 的可选提供者路径；未来外部能力
  作为未实现扩展点记录，不进入现行验收。

## 10. 迁移阶段与测试策略

### 10.1 迁移阶段

| 阶段 | 内容 | 保持不变的契约 |
|---|---|---|
| 0. 宿主基础（v1 已完成） | `src/plugin.rs` 落地 `PluginHost`/`Context`/`Effect`/`FormatProvider`、`requires`/`provides` 启动期校验、v1 清单校验、内置/系统工具/manifest 注册、失败快照回滚、类型化 preview/action/island/asset/service 贡献注册（`src/plugins/`）与设置页能力面板；拓扑排序与 profile/bundle 是后续项 | 单文件二进制、零外部请求、内核路由/安全/搜索/设置重启契约 |
| 1. format 垂直切片（v1 已完成） | 源码页格式化迁到 `FormatProvider` 消费者：内置 `format-prettier` 保持 F-123；接入 PATH 系统工具与 manifest 命令插件；隔离 cwd、超时/大小/并发、根配置不读取、`--safe` 隐藏/拒绝；设置页展示能力 | F-122 轻量模式无格式化入口、F-123 支持扩展名/解析/超时/原文恢复/不写盘；`--safe` 行为 |
| 2. 预览处理器迁移（已完成） | `markdown`、`source`、`media`、`archive`、`html` 在 `src/plugins/` 声明并通过类型化 `PreviewProcessor`/action/island/asset/service 端口接入；内核保留固定门禁与兜底 | F-17–F-33、F-28–F-35、F-75–F-79、F-81–F-85、F-92、F-105/F-125、F-122/F-123；路由顺序与安全边界 |
| 3. 导出迁移（已完成） | `export` 经 `ActionKind::Export`、`IslandKind::Export` 接入，离线包实现继续复用 `offline.rs`；目录增强（排序/图标/触屏操作/文件夹 zip）明确留在核心 | F-80、F-118、F-120、F-95、F-104、F-112–F-115、F-119、F-57；目录固定列、无 JS/打印契约 |
| 4. 扩展生态（未来） | 仅在另行 ADR 后考虑外部 WASM/沙箱预览处理器与外部客户端资产包；搜索仍不开放插件化 | 全部现行安全边界、离线零请求与单文件产物；当前文档与代码不假设其存在 |

每阶段完成后现有行为与 URL 不变，不为旧插件 API 保留兼容层；v1 内部调整在
落地前完成，后续破坏性改动只升主版本。

### 10.2 测试策略

- **插件宿主单测（`src/plugin.rs`）**：内置 Prettier 扩展映射、激活失败恢复
  Context 快照、`Effect::revert` 回收 provider/能力、缺失 `requires` 插件标记
  未激活且不影响其他插件；拓扑排序/环检测/运行期重载为后续测试目标。
- **命令与安全集成测试（`tests/features/plugins.test.mjs`）**：临时插件目录
  （`MIRADOR_CONFIG_DIR` 隔离）与 PATH 假工具；验证系统工具/manifest 插件发现、
  清单目录相对命令（`bin/relfmt`）、源码页入口与属性、服务端
  `/_format?__mirador=format` 执行、失败命令 422 错误文本、未知 provider 拒绝、
  未带标记 `/_format` 仍是文件路径、清单解析诊断与设置页能力展示。根目录伪清单、超时、输出超限、并发上限与 `--safe` 端点的
  额外自动化用例是后续补充项。
- **format 功能验收**：F-123 现有 Prettier 全部语言与失败/超时/轻量模式断言
  保持通过；新增系统工具探测与 manifest 命令提供者用例，覆盖“提供者未发现时
  按钮不渲染、发现时渲染、执行失败不切换第二个命令”。
- **设置页与能力清单**：能力面板展示活跃/未激活/失败原因、来源与格式化提供者；
  设置页独立 settings origin、10 分钟可复用链接、单按钮保存重启与 CSRF/Origin 断言不退化。
- **回归与夹具约定**：现有 16 个模块 feature 套件（含新增 `plugins`）、Rust 单测、渲染兼容/golden、
  浏览器探针、性能预算与 artifact 冒烟保持全绿；按仓库规则新增模块夹具使用
  `tests/fixtures/<module>/README.md` + `root/` 与 `tests/features/<module>.test.mjs`
  （不按日期/版本/Issue 命名），新增功能在 `docs/reference/features.md` 追加
  编号，不重排旧号；全量验收跑 `bash tests/run-all.sh`。
- **迁移期保护**：每个阶段先补对应模块的失败用例与安全边界用例，再改实现；
  对照 ADR 与功能矩阵确认无行为漂移，文档只描述已落地或明确的后续扩展点。
