# Changelog

> 项目自 2026-12-19 起由 `mdview` 更名为 `mirador`（不做旧名兼容）；以下 3.3.0 及
> 更早版本记录、`docs/releases/`、`docs/archive/` 与 ADR 正文保留当时的旧名与示例。

## 4.2.0（2026-12-23）

### 压缩包与 HTML

- **加密 ZIP / 7z 密码预览（#215，F-137，ADR 0054）**：`zip` 官方 AES-256/ZipCrypto
  + `sevenz-rust2` AES-256；每次进入/刷新/新标签弹窗输入密码，密码只在 POST 体与
  进程内存 `Zeroizing` 会话中，不写 URL/日志/profile；错误密码留在弹窗内；嵌套加密层
  逐层询问；部分加密 ZIP 解锁前不显示明文；多卷/损坏包区分格式错误。
- **Trust 压缩包软连接与包内硬链接（#216，F-136，ADR 0053）**：`Trusted && !safe`
  软链接按 Linux unzip/tar 语义跟随（提示宿主路径代价），tar 硬链接支持包内已有普通
  文件；非 Trust 仍全部跳过计数；FIFO/设备/socket 两种策略都跳过；缓存键含链接策略，
  拒绝经过软链接父路径写入。
- **`.xhtml` / `.xht` HTML 预览（#217，F-135，ADR 0052）**：与 `.html` 同 Trust 规则
  （trusted 主 origin `application/xhtml+xml`、untrusted 第二 origin、`--safe` 仅源码），
  压缩包内同规则；`.mf` 仍只走源码页。

### 浏览与交互

- **错误页返回上一页（#218，F-138）**：错误页统一新增「返回上一页」；Chromium 111+
  用 Navigation API `canGoBack`，有历史 `history.back()`，直接打开回首页且不压历史；
  无 JS 可用。
- **压缩包/目录返回原行定位（#219，F-139）**：按 pathname 的 `sessionStorage` 记录；
  返回真实目录/父虚拟目录时恢复滚动并短暂高亮原行；真实/虚拟/嵌套路径隔离；无 JS
  面包屑仍可用。
- **目录表头 hover 对称（#220）**：未排序 `.sort-mark` + gap 占位导致右侧多 14px；
  状态层排除空箭头槽、右对齐列将槽放标签左侧，保持列对齐与排序不跳字；桌面 6/6、
  390 4/4；focus-visible 环同步。
- **无内置格式化器收起入口与提示（#221）**：不显示格式化按钮，也删除页面上的
  “无内置格式化器/请安装 shfmt”等提示；文档支持矩阵保留。

### 设计重做

- **空目录空态（#223，F-140）**：方向 A「安静留白」；专用 `.empty-icon` 修复旧
  `margin-bottom` 造成的 6px 偏移（实测 0.00px）；五态正式文案与操作层级；根目录
  无自链、浅层仅上一级、深层加首页；过滤/安全仅显示“N 项未显示”。
- **设置页配置 `?` 说明（#224，F-141）**：67 个触发器覆盖服务/内容/导出/资源限制/
  TLS/插件；桌面浮层在字段下方、≤720px 内联展开；面板仅“含义/默认/建议/必要边界”，
  正式简洁、不暴露实现细节；aria 与焦点归还；无 JS 说明可见。
- **设置确认后校验错误内联（#225）**：确认弹窗提交改同源 fetch；端口/根目录/TLS/
  CSRF/会话/profile/插件冲突等服务端失败均在当前弹窗就地显示，保留表单值、动作与
  焦点，不再整页重渲染；保存/保存并重启成功语义不变；无 JS POST 降级保留。
- **按功能 loading 动效（#222，F-134 更新）**：仅现有耗时功能有专属场景——解压、
  格式化、搜索、预览导航、导出（底部 dock + 真实进度）；文件夹打包与通用导航用
  通用加载态；移除保存动画；正式标题、不添加解释性 detail；保留 180ms 防闪、取消/
  错误/进度/aria、reduced-motion 静态帧、pagehide/bfcache、无 JS、print 隐藏。
- **4.2.0 原型文档**：`docs/research/4.2.0-prototypes/`（空态 A/B、设置 `?`、loading
  原型与截图/GIF，原型检查 169 项通过）；实现按用户反馈收敛。

### 测试

- 全量 `bash tests/run-all.sh`：`ALL LOCAL CHECKS PASSED`；Rust **401**（238 单元 +
  4 + 13 + 5 + 1 + 2 + 138）；16 模块 **2630** 断言；TTY 10、性能 4、artifact 7；
  集成 QA **90/90** 通过、33 张新截图；三 OS PR CI 全绿。
- 代码规模基线按功能增长显式记录（11 个超限文件 / 24 个超限函数；主要 archive.rs、
  server.rs、settings_ui.rs、app.css 与新增 archive_unlock.rs、settings-help.ts）。
- 依赖：`zip` 启用 `aes-crypto`，新增 `zeroize`，`ctutils` 升至 0.4.9（RUSTSEC-2026-0385）；
  `cargo deny check` 全绿，第三方声明已更新。
- #214 多 root 仅记录设计、未实现；临时实例 TTY 信任维持现状；主题持久化未做。

## 4.1.0（2026-12-22）

### 搜索与设置

- **搜索顺序、统计与高亮（#198）**：文件夹名 → 文件 basename → 内容；新增文件夹
  结果组和当前目录优先；未扫完只显示“已显示 …”，完成且未截断才显示精确总数；
  文件名/路径/内容片段与 JS 追加结果全部高亮；继续搜索区居中排版。
- **设置页实际端口（#199）**：主端口回退、HTML 第二 origin 与设置页端口按启动实际
  值展示/作为基线；未改动 auto 端口保持自动；运行状态卡区分当前运行与已保存待重启。
- **根目录可编辑（#200）**：默认 cwd / profile / 显式 `--root` 均可编辑；保存只写
  profile，不切运行 root；保存并重启只按 profile 重新执行，新 root 生效并清覆盖；
  临时实例改 root 走创建 profile；Trust/安全级别按新 root 的 `trust.toml` 既有条目。

### 压缩包与目录

- **链接/设备条目安全跳过（#201）**：tar/zip/7z 的软链、硬链、设备、FIFO 不拒整包，
  逐条跳过并统计提示，不写出、不跟随。
- **压缩包内文件夹打包下载（#202）**：虚拟目录文件夹行与真实目录一致提供
  `?download=zip`/prepare/token 下载；token 绑定虚拟目录，复用 TTL/大小限制。
- **空目录空态（#203）**：重做空态 + 返回上一级/首页；区分真空白与过滤后为空。
- **嵌套压缩包（#208，F-133）**：按路径段按需逐层进入；`--archive-max-depth`/
  设置页 `archive_max_depth` 默认 2、可配 1–5；到上限按普通文件/下载，目录提示
  “最深嵌套层（N 层）”；嵌套内 Markdown/HTML/媒体/源码/下载/文件夹打包/面包屑/
  跳过计数/预算复用既有管线；`--safe` 整链 404。

### 格式化与源码

- **格式化内容保持（#205）**：只允许空白变化；注释、字符串/数字字面量等非空白
  token 原文必须一致；Prettier 补分号/改引号/尾逗号/折注释候选一律拒绝；统一
  内容保持门 + 原文风格候选 + 保守空白排版兜底；系统 formatter 也过门；修
  properties 长注释 URL、YAML 引号与末尾多一行。
- **高亮与说明（#206）**：补 `.xsd`/`.dtd`/`.bat`/`.cmd` 标签与高亮；xsd 可格式化；
  Shell/DTD/BAT/CMD 无内置格式化器时说明原因与下一步。

### 表格、打印与交互

- **表格列宽/打印（#204）**：屏幕短列/短表头保宽，长 JDBC URL 由 `.table-scroll`
  横向滚动；打印保留 fixed + anywhere 兜底；单文件导出 extra `@media print` 补表格
  规则；离线包打印宽度修正；主页面/单文件 HTML/离线包打印三路径验证。
- **目录表头 hover（#204）**：padding + 负 margin 保持列对齐，状态层覆盖扩大后按钮。
- **统一 loading 遮罩（#209，F-134）**：新增 `web/src/ui/loading.ts` 全屏淡遮罩 +
  居中紧凑卡片（spinner/进度/取消/错误），替换整块格式化骨架；覆盖搜索、压缩包/
  嵌套、预览导航（180ms 防闪）、格式化、文件夹 zip、导出进度；排除下载/新 tab/
  修饰键/外部/hash；pagehide/pageshow/bfcache 清理与 15s 兜底；无 JS/减弱动效兼容。
- **`mirador instances`（#197）**：TTY 宽终端对齐/窄终端摘要/长路径中段截断；非 TTY
  7 列 TSV；`--json` 输出完整路径与 settings origin；未启动设置页提示下一步。

### 配置、协议与测试

- **资源限制配置（#207，F-132）**：14 个上限接入 CLI、Profile、设置页「资源限制」
  与运行时（压缩包 200M/1G/2 万条/100M/4G；搜索 2000/1200ms/40/200/5；folder zip
  256M；format 256M/32M/2）；默认不变，0/非法值明确拒绝；`--max-preview`/
  `--export-max-*` 语义保持；内部安全常量仍固定写入手册。
- **MITNC-1.0（#210）**：`LICENSE`、Cargo license-file + publish=false、npm metadata、
  README/THIRD-PARTY 与 deny private ignore 同步；依赖许可白名单不变。
- **测试工程**：Chrome for Testing 独立浏览器放 `.chrome-for-testing/` 并 gitignore；
  Linux 无头 hover 指针声明、后台标签页回前台与平台化修饰键用例修复假失败。

### 测试

- 全量：`ALL LOCAL CHECKS PASSED`；Rust **380** 项（224 单元 + 4 + 6 + 5 + 1 + 2 + 138）；
  16 个 feature 模块 **1791** 项断言通过；TTY 10、性能 4、artifact 7；三 OS CI 全绿。
- 证据与验收报告：`docs/testing/evidence/2026-12-22/` 与
  [`docs/testing/reports/2026-12-22-4.1.0-feedback.md`](docs/testing/reports/2026-12-22-4.1.0-feedback.md)。

## 4.0.0（2026-12-22）

### 架构与共享基础

- **server.rs 拆分与代码规模门禁**：#161/#170–#174 将 `src/server.rs` 从 12,624 行
  拆至 6,336 行，新增 `settings_ui`/`nav`/`search`/`source`/`browse`/`page` 子域；
  #168 接入生产文件/测试文件/生产函数规模检查与只许收紧的基线。
- **共享组件审计落地**：主题 manifest 单源（`theme.json` + `src/theme.rs` +
  `web/src/theme.ts`）与 `document.rs` 文档头收口；前端 `ui/layers.ts` 浮层栈与
  `ui/modal.ts` 焦点陷阱；服务端 `http.rs`/`asset_routes.rs`/`html_escape.rs`/
  `util.rs` 收口重复 helper/响应/资产路由；新增 `fsutil.rs` 统一私有写、原子写与
  文件锁。修复设置页 `ping`/`check_profile`/`lock` 缺失的 nosniff 头。
- **审计与 QA 报告入库**：共享组件审计（前端 + Rust）与三组 102 场景独立集成 QA
  的报告、截图/GIF、脚本与结果 JSON 收入 `docs/research/` 与 `docs/testing/reports/`。

### 体验与一致性

- **全站复制反馈（#181）**：六处复制统一为对号/失败状态与约 200ms 回弹，3 秒后
  恢复；文案/aria/tooltip 同步，失败保留 toast，尊重 `prefers-reduced-motion`。
- **主题与页面外壳**：默认色板统一为 tide，修掉 CSS `:root` 默认 fog 与 HTML 默认
  tide 的漂移；六套色板由同一 manifest 驱动；页面与设置页共用 document head。
- **浮层与弹窗**：Escape/外部点击按层栈只关栈顶，移除多处 `stopPropagation`；
  导出确认框统一 Tab 循环与焦点归还；设置/媒体 dialog 补 `aria-modal`。
- **导出与设置**：导出确认弹窗按失败原因分组列路径，帮助气泡改为可选中 DOM 文本；
  设置保存失败保持原子，命令行覆盖以 profile 值与内置默认值共用基线。

### 缺陷修复

- **TOC 常驻岛鼠标点击（#183）**：ripple 压扁 flex 子项导致 click 落空；加
  `flex: 0 0 auto` 并补真实鼠标回归。
- **压缩包虚拟目录搜索范围（#188）**：不再携带无效 `dir`；搜索页收到无效 `dir` 时
  302 到规范 URL，地址栏与表单一致。
- **设置页安全头**：补齐 `ping` / `check_profile` / `lock` 的 nosniff 与长度头。

### 测试

- Rust 333 项（194 单元 + 1 golden + 138 渲染兼容）；15 个 feature 模块 1054 项断言；
  TTY Trust 10、源码性能 4、artifact 冒烟 7；三 OS PR CI 全绿。详见
  [`docs/releases/4.0.0.md`](docs/releases/4.0.0.md)。

## 3.7.0（2026-12-20）

### 实例与配置

- **临时实例、共享 profile 与运行码（F-129）**：不带 `--profile` 启动为临时
  实例，不创建 `instances/` 目录或实例链接；`--profile <名称|路径>` 使用持久
  profile，多实例可共享同一 profile 并各自保持启动快照。首次保存弹出 profile
  命名弹窗并在客户端/服务端双重校验；临时实例通过私有暂存目录原子升格。
- **按需设置进程与可复用链接（F-126）**：主服务不监听设置页端口；执行
  `mirador settings-link <运行码>` 才按需启动独立设置进程，生成 10 分钟内可
  重复打开的设置链接，会话绑定链接哈希与过期时间，服务重启、重新生成链接或
  保存并重启后旧链接与会话失效；新增 `mirador instances` 运维命令。
- **保存与重启**：提供“保存”和“保存并重启”；保存保留链接并提示尚未重启，
  保存并重启立即失效旧页面并只按目标 profile 重新执行；显式命令行参数覆盖
  profile 时在设置页标记原值，确认保存后写入当前生效值并清除覆盖标记。
- **实例信息浮层**：顶栏 `info` 按钮显示实例类型、profile 名称与运行码，不显示
  根目录和服务器绝对路径。

### 设置页体验

- **监听范围与大小配置**：监听地址改为“仅本机/对外开放”两项选择；预览上限与
  导出资源上限拆分数值输入 + B/K/M/G 单位选择，兼容 `0` 不限制和原配置格式。
- **表单校验与确认弹窗**：为端口、整数、大小、路径等字段补输入级/失焦级校验和
  保存前整体校验；二次确认弹窗按设置分组只展示最终生效值，组内每行两项、长路径
  换行、窄屏单列，服务端校验错误保留在当前弹窗内。
- **配置摘要卡**：去掉重复说明与只读徽标，保留实例类型、运行码、配置目录与全局
  共享配置路径；临时实例配置来源为“内存”、配置文件为“无”；分组摘要去掉重复
  说明与问号。
- **TLS 配置**：仅在已配置 TLS 时显示移除选项，勾选后禁用并忽略路径/上传字段；
  保存时清理 profile 自管 `tls/` 文件而保留外部路径文件；只保存未重启时明确
  提示当前监听协议与重启后切换目标。
- **格式化器插件卡片**：重做卡片结构，插件名与分组标题统一字号/字体，能力说明
  收进 info 图标提示（无阴影、不裁切），不可用提示与可执行文件路径卡片保持
  紧凑层级。

### 测试

- `cargo test`：168 单元 + 138 渲染兼容 + 32 golden 语料通过。
- 模块 feature 测试：15 个模块 922 项断言（`settings` 388、`plugins` 119）。
- TTY 信任 10 项、源码页性能 4 项预算、artifact 冒烟 7 项通过；发布说明见
  `docs/releases/3.7.0.md`。

## 3.6.1（2026-12-20）

### 仓库与发布流程

- **格式化工具归档独立仓库**：各平台格式化探测工具预编译二进制迁到
  `mirador-projects/mirador-format-tools`，主仓库以 submodule 挂在 `format-tools/`，
  克隆主仓库不再下载 263 MB 二进制；按需 `git submodule update --init format-tools`。
  该仓库已发布 `v1.0.0`，提供 macOS arm64/x64、Linux x64/arm64、Windows x64/arm64
  归档与 `SHA256SUMS`。
- **发布说明链接**：mirador Release 说明末尾自动附上格式化工具 Release 链接，
  README 同步入口，不再把工具归档塞进 mirador Release 附件。
- **CI 精简**：PR CI 只做测试、基线、依赖审计与文档验证，四平台构建、打包与
  artifact 冒烟移到 tag 触发的 Release workflow；仅 `.github/` 与文档变更只跑
  文档链接检查。
- 修复 Release 说明附加链接步骤的 heredoc 缩进。

### 说明

- 本次不改变浏览、渲染、格式化与配置行为；自动验收基线沿用 3.6.0。

## 3.6.0（2026-12-20）

### 新增与改进

- **手机窄屏折叠不丢数据（F-130）**：≤900px 文档/源码页操作收进带“更多”文字的
  圆角菜单，元数据收进同高同圆角“信息”按钮与浮层，浮层保留类型、大小、编码、
  行数、修改时间，桌面端空间不足时也可折叠；≤720px 目录保留大小/修改时间与排序，
  长文件名完整换行，行操作显示文字标签，整行图标/元数据/空白区点击触发文件名链接；
  全局去掉移动端矩形点按高亮，hover 收进 `@media (hover: hover)`，目录行触屏按压
  保持整行高亮到导航；长面包屑换行不遮挡主岛。
- **固定外壳与主岛内滚动（F-111/F-130）**：PC 与移动端统一固定 `html/body`，
  `.content-card` 内部滚动并设置 `overscroll-behavior-y: none` 去掉页面弹性回弹，
  自定义滚动条内缩在主岛圆角内；源码页窄屏由 `scrollbar` 岛接管轨道，格式化后
  回顶/查找按钮不跳位；≤900px 首帧前按折叠单行头部渲染，避免头部高度跳变。
- **首帧字体与图标加载**：页面 `<head>` 一次预载 Roboto 正体/斜体、Roboto Mono 与
  54 KB 的 61 个在用图标子集（约 175 KB），首页加载一次取齐并长期缓存；全量
  5.2 MB Material Symbols 仅作未知图标回退，日常页面不再下载；文档/源码页去掉
  240ms 整卡透明淡入，PC 与移动端首帧直接显示内容。
- **文档与测试**：更新 F-111/F-118/F-125/F-126/F-130、AGENTS 约束、夹具说明与
  移动端视觉证据；新增图标子集生成脚本与布局/目录/源码/搜索/媒体回归断言。

### 修复

- 媒体预览工具条改为三段独立布局，切换媒体时前后切换按钮位置保持固定，≤760px
  分行显示；页脚“实例运行码”文案改为“运行码”；PC 文件名去掉矩形焦点框，
  目录行保持整行圆角高亮。

### 测试

- `cargo test`：157 单元/集成 + 138 渲染兼容 + 32 golden 语料；
- 模块 feature 测试：15 个模块 617 项断言（`settings` 179、`plugins` 109、
  `source` 109、`directory` 41、`layout` 41、`html` 20、`archives` 19、`security` 17、
  `search` 16、`media` 16、`navigation` 15、`markdown` 13、`export` 10、`encoding` 9、
  `baseline` 3）；
- TTY 信任 10 项、源码页性能 4 项预算、artifact 冒烟 7 项；
- 文档链接、CSS/JS 基线与格式/静态检查通过；本地 `bash tests/run-all.sh` 与 PR CI
  全绿后合并发布。发布说明见 `docs/releases/3.6.0.md`。

## 3.5.0（2026-12-20）

### 新增与改进

- **源码临时格式化（F-123，ADR 0048）**：内置 Prettier core 与独立 Java Worker 覆盖
  JSON/JSON5/JSONC、JS/JSX/MJS/CJS、TS/TSX、CSS/SCSS/Less、HTML/Vue/Svelte、
  Markdown/MDX、YAML、GraphQL、XML、INI/CFG/CONF、Properties/ENV/.editorconfig
  与 Java；新增 PATH 系统工具探测（Biome、rustfmt、gofmt、Ruff、clang-format、
  shfmt、fish_indent、StyLua、Tombi）与插件目录 TOML 清单；源码页暴露候选降级链，
  外部工具失败或超时自动继续下一候选，再回落内置 Prettier，全部失败才保留原文并
  提示。按性能实测移出过慢的 Black、Google Java Format、Taplo、ktfmt。
- **插件能力与设置页（F-126/F-128，ADR 0047–0049）**：引入 PluginHost/Context/Effect
  与类型化端口，内置插件声明与贡献拆分到 `src/plugins/`；新增设置页独立 origin、
  一次性链接与会话、配置位置横幅、插件能力面板、每工具路径配置（手动输入服务器
  绝对路径或上传到全局 `tools/<command>-<内容哈希>`）、TLS 手动路径/上传到实例
  `tls/`、配置路径与文件选择合并控件、“保存”与“保存并重启”两个操作。
- **多实例配置隔离与运行码（F-129，ADR 0050）**：每个实例使用独立配置目录
  （默认规范化根目录哈希 `instances/root-<hash>/`，支持 `--profile <名称|目录>`），
  保存 `settings.toml`、`tls/` 与设置链接；全局 `plugins.toml`（文件锁与版本冲突
  检测）和 `trust.toml`（按根目录加锁合并）共享；实例锁拒绝重复启动，运行码写入
  `run/<运行码>.toml` 并显示在页脚，新增 `mirador instances` 与
  `mirador settings-link <运行码>`（移除 `--url`），异常退出按锁清理陈旧运行文件；
  设置 Cookie 按实例隔离、配置目录规范化、上传工具内容哈希化避免覆盖运行中实例。
- **文档与测试**：新增 ADR 0047–0050、插件架构与功能矩阵，更新 README、安装指南、
  使用手册、夹具与测试；补充多实例整体回归（双实例并发、浏览器双标签页 Cookie
  隔离、全局插件版本冲突、Trust 双根合并、实例重启互不影响）。

### 修复

- 修复同一主机多个实例设置会话 Cookie 互相覆盖、符号链接配置目录锁分裂与上传工具
  覆盖运行中实例的问题；修复并发设置保存竞争。
- 升级被 yanked 的 `spin` 到 0.9.9；修复 Windows Clippy 条件编译告警；格式化加载
  覆盖层在布局变化后重新对齐；视觉巡览为 trusted/untrusted 服务使用独立配置目录。
- 修复配置位置横幅样式、路径选择控件焦点框与依赖提示气泡裁切。

### 测试

- `cargo test`：157 单元/集成 + 138 渲染兼容 + 32 golden 语料；
- 模块 feature 测试：15 个模块 568 项断言（`source` 104、`settings` 179、
  `plugins` 109、`markdown` 13、`directory` 22、`search` 15、`encoding` 9、
  `layout` 21、`navigation` 15、`html` 20、`archives` 19、`media` 12、`export` 10、
  `security` 17、`baseline` 3）；
- TTY 信任 10 项、源码页性能 4 项预算、视觉巡览 34/34、artifact 冒烟 7 项；
- 文档链接、CSS/JS 基线与格式/静态检查通过；本地 `bash tests/run-all.sh` 与 PR CI
  全绿后合并发布。发布说明见 `docs/releases/3.5.0.md`。

## 3.4.1（2026-12-19）

### 新增与改进

- **目录表头吸顶（F-118）**：目录页滚动时，名称/大小/修改时间/操作表头固定在主岛
  顶部；≥901px 固定在 `.content-card` 滚动容器顶部，≤900px 固定在 sticky 顶栏下方；
  压缩包目录页顺延顶部操作栏；表头使用不透明底色与页面表面色一致，层级低于行内
  更多菜单和自定义滚动条，排序按钮与行内操作不受影响。移除目录列表顶部 4px 内边距，
  避免吸顶启动时表头向上漂移。

### 修复

- **主岛自定义滚动条（F-111）**：轨道向主岛内侧缩进 10px，滑块距主岛右缘 12px，
  落在圆角内，修复滚动条看起来越过主岛右侧边缘的问题；源码页 minimap 的同款轨道、
  查找面板与 minimap 预留宽度同步调整。
- **回到顶部按钮（F-111）**：按滚动条轨道位置动态定位，与轨道保持 12px 空隙；
  窄屏恢复默认右侧位置；源码页仍位于 minimap 左侧 14px。
- 目录与源码模块夹具/自动测试补齐：目录测试增加表头无漂移、滚动条内缩、回顶间距
  与窄屏吸顶断言，源码测试增加 minimap 滚动条与回顶间距断言；同步 F-118、F-111、
  手动使用说明与夹具复测步骤。

### 测试

- `cargo test`：140 单元/集成 + 138 渲染兼容 + 32 golden；
- 模块 feature 测试：13 个模块、179 项断言（较 3.4.0 新增 9 项）；
- TTY 信任 10 项、源码页性能 4 项预算、artifact 冒烟 7 项；
- 文档链接、CSS/JS 基线与格式/静态检查通过；本地 `bash tests/run-all.sh` 与 PR CI
  全绿后合并发布。发布说明见 `docs/releases/3.4.1.md`。

## 3.4.0（2026-12-19）

### 更名与重新定位

- **项目更名为 mirador**：`mdview` 正式更名为 `mirador`，不做旧名兼容。Cargo 包名、
  二进制、配置目录、环境变量（`MIRADOR_*`）、内部查询标记 `__mirador`、本地存储
  `mirador-theme`、离线包 `_mirador/`、构建占位符与 GitHub 仓库地址统一为新名；
  历史文档、旧发布说明与 ADR 正文保留当时的 `mdview` 称呼。
- **定位调整为只读目录/工作区浏览服务器**：README、架构总览与功能矩阵改为
  “单文件、离线、零外部请求的只读目录/工作区浏览服务器，Markdown 是一等渲染能力”，
  覆盖目录、搜索、Markdown、源码、HTML/媒体、压缩包与导出整条浏览主线。

### 浏览器基线

- **Chromium 111 基线（F-93，ADR 0046）**：最低支持版本从 Chromium 88 提升到 111；
  JS/CSS 构建 target 固定 `chrome111` 并重建 `assets/highlight.min.js`。≤111 的
  `color-mix()`/`@container`/`:has()`/`dvh`/`overflow: clip` 可直接使用，>111 的
  `light-dark()`/`text-wrap`/`subgrid`/`@starting-style`/完整 CSS 嵌套等由
  `tests/check-css-baseline.mjs` 与 `tests/check-js-baseline.mjs` 拦截；保留
  `color-mix()`/`dvh` 与缺失可选 API 的低成本回退。CI 增加真实 Chromium 111 门禁
  与 109/105 诊断。

### 文档、夹具与测试

- **文档与 ADR 重整**：删除偏离当前实现或只含旧版本测量快照的 ADR，保留 22 篇现行
  ADR 并清理旧名与过期引用；删除旧日期验收报告、旧截图、已完成计划与非现行调研，
  `docs/testing/reports/` 改为可选人工验收模板，自动结果统一记录在
  `docs/testing/selftest.md`。
- **按功能模块重建夹具与自动测试**：夹具拆为 `markdown`/`directory`/`search`/
  `source`/`encoding`/`layout`/`navigation`/`html`/`archives`/`media`/`export`/
  `security`/`baseline` 13 个模块，统一 `README.md` + `root/`；新增共享 harness、
  13 个 `tests/features/*.test.mjs` 与 `tests/run-feature.mjs`，移除旧单体
  `browser-probe.mjs` 与 `selftest-rust.sh`；`run-all.sh` 与 CI 改为构建 release
  二进制后运行模块 feature 套件、TTY Trust、视觉巡览、性能预算与 artifact 冒烟。

### 测试

- `cargo test`：140 单元/集成 + 138 渲染兼容 + 32 golden；
- 模块 feature 测试：13 个模块、170 项断言；TTY 信任 10 项、源码页性能 4 项预算、
  artifact 冒烟 7 项；
- 文档链接、CSS/JS 基线与格式/静态检查通过；本地 `bash tests/run-all.sh` 与 PR CI
  全绿后合并发布。发布说明见 `docs/releases/3.4.0.md`。

## 3.3.0（2026-12-18）

### 新增

- **统一 Material 3 设计语言（F-121，ADR 0045）**：色彩收敛为低饱和雾蓝灰单一种子色
  `#5E6E82`：浅色 primary `#4F5F73`/background `#F8F9FB`/container-lowest `#FFFFFF`，
  深色 primary `#B9C8DD`/background `#121417`/container-lowest `#0D0F12`，系统深色与
  手动深色逐项一致；28px 圆角、40px 圆形图标按钮、tonal 元信息 chips、统一按钮/
  菜单/搜索条/对话框/错误页状态层与 ripple，继续遵守 Chromium 88 基线；源码页行号
  透明底、M3 条形 minimap、搜索高亮统一 primary 色系；新增评审原型
  `docs/prototypes/material-unified/` 与 ADR 0045。
- **文件类型图标（F-120/F-121）**：目录改用 40 个 Material Design Icons 7.4.47
  （Pictogrammers，Apache-2.0）单色 SVG，`fill="currentColor"` 覆盖各编程语言与
  常见格式；所有文件与文件夹统一放在 40px 中性 `surface-container-highest` 圆角
  底块内，不按类别区分底色；未知/无后缀回退 Material Symbols `draft`，文件夹用
  `folder`；新增 `assets/file-icons/LICENSE-material-design-icons.txt` 并更新许可。
- **导出改进**：单文件 HTML 内嵌同源目录列表页，离线包生成 `<目录>/index.html`
  并改写链接；离线 ZIP 使用 Deflate；导出字体按文档实际使用按需内嵌（正体必选，
  斜体与等宽字体按需）。

### 修复

- TOC 滚动到底自动激活最后一项，修复短页面尾部标题首次点击无法保持选中的问题。
- 审计修复：64 KiB UTF-8 边界、离线包 GBK HTML 解码与转义、tar `./` 根目录项、
  7z 大字典拒绝、目录 zip 前缀与归档子目录、未信任 HTML 子资源不绕过第二 origin、
  TLS 空闲连接不阻塞 308、Trust 非 TTY 不落盘、token 配额、日志脱敏等。
- 依赖升级：`comrak` 1.4（空 front matter 按新语义消费为空输出）、`sevenz-rust2`
  0.28、`lzma-rust2` 0.26、`rand` 0.10、`toml` 1、`tower-http` 0.7、`walkdir` 3 等。

### 维护

- CI 增加文档链接、CSS 基线与视觉巡览；更新 ADR 0045、AGENTS 协作流程、F-120/
  F-121、复测夹具、测试报告与截图证据。
- 本地验收：140 单元/集成 + 138 渲染兼容 + 32 golden、黑盒 362、TTY 10、浏览器
  探针 627、视觉巡览 34/34、artifact 7、源码页性能 4 项预算，`tests/run-all.sh`
  全绿。发布说明见 `docs/releases/3.3.0.md`。

## 3.2.0（2026-12-17）

### 新增

- **Material 3 全站迁移（F-121，ADR 0042）**：浅色采用 GitHub 配色、深色采用
  Dracula 配色；单一 Material 3 风格保留系统/浅色/深色三态，删除 xcode/classic
  预设与 `data-style`/`mdview-style`；全站内嵌 Roboto（正体/斜体）与 Roboto Mono
  （中文系统回退），单文件 HTML 导出与离线包内嵌两套文字字体；全量 Material
  Symbols Rounded 图标字体（3,949 个，woff2 约 5.2 MB）与 40 个彩色文件类型图标；
  M3 状态层、ripple 与标准动效支持 `prefers-reduced-motion`；保留可交互原型画廊与
  图标目录在 `docs/prototypes/material/`。
- **首页入口与品牌标（ADR 0043）**：顶栏返回首页入口改用 Material Symbols `home`
  图标，移除自定义品牌标、favicon 资产与路由。
- **超大文件轻量源码（F-05 / F-122，ADR 0044）**：`--max-preview`（默认 20 MiB，
  `0` 不限）不再强制下载。超限 Markdown 直接显示源码；HTML 直接访问仍正常渲染，
  其源码页与其他源码/文本超限后进入轻量模式：输出完整文本、保留分块加载/复制/
  下载，关闭语法高亮、minimap 缩略图、页内查找与 `#L` 行锚点，并使用岛内自定义
  滚动条；图片/音视频继续放行；仅显式 `?download=1` 返回附件。
- **媒体预览岛完善（F-105）**：图片/视频/音频相对舞台绝对居中自适应；视频/音频
  打开默认暂停、不自动播放，空格切换播放/暂停；窄屏 520px 以下工具条换行；
  关闭动画 dialog 与遮罩同步淡出；工具按钮鼠标点击不抢焦点且预览岛无蓝色 focus
  描边。

### 修复

- 导出图片底部不再被裁切：按克隆正文实际高度生成 SVG/画布，并内嵌 Roboto /
  Roboto Mono data URI。
- 打印/导出 PDF 时宽表格不再右侧裁切；Markdown 表格三列短列不再被压成竖排。
- 1100–1279px 细轨 TOC 浮层与提示定位到视口内；外观浮层宽度避免明暗选项换行；
  面包屑文件夹间隔收紧。
- 主岛顶部间距统一为 38px；顶栏左右图标间距统一为 4px 且位于同一水平线；
  源码页行号统一 Roboto Mono 12px/21px；正文/标题字重与顶栏背景不透明度调整。
- 压缩包超限错误页标题改为“无法预览”/“服务异常”，保留具体原因，不再误报
  “页面不存在”。

### 维护

- 新增 ADR 0042（Material 3）、ADR 0043（home 入口）、ADR 0044（超大文件轻量源码）；
  Material 3 原型画廊、图标目录、字体与图标许可说明更新。
- 新增视觉巡览脚本与超大文件轻量源码夹具/报告；测试矩阵同步到 121 单元 + 137
  渲染兼容 + 32 golden、360 黑盒、9 TTY、603 浏览器探针、4 性能预算。

### 测试

- `cargo test`：121 单元 + 137 渲染兼容 + 32 golden；
- 黑盒 HTTP 360、TTY 9、浏览器探针 603、artifact 7、源码页性能 4；
- 本地 `bash tests/run-all.sh` 与 PR #133 CI 全绿。

## 3.1.1（2026-12-17）

### 新增

- 目录列表增加表头，支持按名称/大小/修改时间排序与升降序切换；文件夹始终在
  前并显示修改时间与 `—` 大小占位；默认名称升序但表头无选中态，首次点击名称
  直接倒序，大小/时间首次升序；日期与大小列等宽数字对齐（F-118）。
- 目录列表按扩展名/文件名显示 Material Icon Theme 常用子集（40 个内联彩色 SVG），
  未知或无后缀回落通用线性图标；文件夹线性图标、目录行操作与媒体属性不变，
  无外部图标请求（F-120）。
- 导出 HTML 改为点击后弹出菜单，选择「单文件 HTML」或「离线包」；安全模式下
  禁用离线包选项；原独立「导出离线包」按钮移除（F-119）。
- HTTPS 同端口明文 HTTP 请求返回 308 跳转到 `https://`，保留方法/路径/查询（F-117）。

### 修复

- 修复离线包提示「无法生成离线包」：链接提取按字符边界扫描，中文链接/代码示例
  不再触发 UTF-8 切片 panic；离线包可包含并改写中文目标页。
- 手机/窄屏目录表头隐藏大小与时间列；无 JS 时排序按钮禁用且表头保持可读。

### 维护

- `THIRD-PARTY-NOTICES.md` 补充 Material Icon Theme 5.41.0（MIT）版权、上游与
  内联 SVG 说明；发布二进制约增加 32 KB。

### 测试

- 118 单元 + 137 渲染兼容 + 32 golden；黑盒 HTTP 329、TTY 9、浏览器探针 577、
  artifact 7、源码页性能 4；`bash tests/run-all.sh` 全绿。

## 3.1.0（2026-12-15）

### 新增

- 导出 HTML 增强：图片原始字节 data URI（保留 GIF/SVG/JPEG/WebP，超限/失败回退绝对 URL）；
  保留原始 HTML 可执行内容并为 Markdown 代码块重建离线复制按钮；递归内嵌同源
  md/html 链接文档，不透明 `#pN` 文件内导航/后退/深链，HTML 静态子资源离线内嵌；
  新增 `--export-max-bytes`（默认 `50M`）、`--export-max-pages`（默认 `200`）、
  `--export-max-depth`（默认 `16`）。
- 新增完整离线包导出：服务端生成当前文档可达集合 zip（Markdown 生成离线 HTML、
  HTML/静态资源按原路径复制并改写链接），>1 GiB 确认、一次性 token 下载与清理。
- 导出 CSS 按正文裁剪未使用规则；新增 HTTPS 服务：`--tls-cert` + `--tls-key`
  （必须成对提供，未信任 HTML 第二 origin 同证书 HTTPS）。

### 修复

- 单文件导出链接文档后退到空 hash 时正确切回根文档；导出根页不再在 body 与
  runtime 数据中重复存放。
- 导出图片/链接内容较大时提示改用导出离线包。

### 维护

- 引入纯 Rust `rustls`（ring）/`tokio-rustls`，使用 `rustls-pki-types` `PemObject`
  解析 PEM，`deny.toml` 放行 ISC 许可证。

### 测试

- 111 单元 + 137 渲染兼容 + 32 golden；黑盒 HTTP 315、TTY 9、浏览器探针 538、
  artifact 7、源码页性能 4；`bash tests/run-all.sh` 全绿。

## 3.0.4（2026-12-09）

### 修复

- highlight.js 延迟到达时在 `DOMContentLoaded` 后补色；大代码块 Worker 串行执行，
  单块超时只终止当前块；延迟高亮后查找自动重跑。
- 源码缩略图 dpr 变化重建 tile/canvas，系统明暗切换重采样，布局与滚动拆独立 rAF。
- 压缩包缓存驱逐跳过在用条目，命中校验解压根目录；锁中毒可恢复；目录 zip token
  先校验路径再消费。
- render 缓存键加入 `rel`，软链接别名与 `..` 拼写不再互相污染。
- 导出等待图片加载并兜底绝对 URL；搜索清理空状态、加 8 秒超时；目录菜单 resize
  保留打开状态；媒体关闭动画与代码块断点观察修正。
- `/_nav` 加 8 秒超时；目录压缩支持取消与 120 秒超时。

### 维护

- serde 1.0.230（1.0.229 已被 yanked）。

### 测试

- 108 单元 + 137 渲染兼容 + 32 golden；黑盒 310；TTY 9；浏览器 482；
  artifact 7；源码页性能 4；全量本地套件通过。

## 3.0.3（2026-12-08）

### 修复

- 源码缩略图对齐 VS Code proportional 窗口与字形：2px/行、1px 字符、120 列，ASCII 用加权字形采样，CJK 映射到 ASCII 字形而不是整块色块。
- 缩略图外壳随岛屿启动挂载，源码列宽度先由 CSS 预留，行模型与首个图块下一帧绘制。
- 390px 目录页长文件名两行截断并保留完整 `title`，操作列不被挤压。
- 新增归档单条/总解压上限与 LRU 淘汰单元测试。

### 测试

- 104 单元 + 137 渲染兼容 + 32 golden；黑盒 310；TTY 9；浏览器 477；
  artifact 7；源码页性能 4；全量本地套件通过。

## 3.0.2（2026-12-08）

### 修复

- Markdown code block 每一行输出 `L<n>` 锚点，搜索命中代码行时精确滚动。
- 新增加密 ZIP 与 CP437 文件名夹具/断言；加密包拒绝，CP437 名称正常解码。
- 无 JS 服务端不着色断言排除行锚点 span。

### 测试

- 101 单元 + 137 渲染兼容 + 32 golden；黑盒 310；TTY 9；浏览器 476；
  artifact 7；源码页性能 4；`bash tests/run-all.sh` 全绿。

## 3.0.1（2026-12-08）

### 修复

- Markdown 渲染页为每个文本行输出 `L<n>` 锚点；搜索结果优先跳到目标行，
  再高亮包含它的最小块，目标仍停在 sticky 页头下方 8px；代码块行回退块级。
- 小源码（不分块）的 `#L<n>` 现在高亮行号并叠加目标行底色。
- 新增 `prefers-reduced-motion: reduce` 断言，卡片动画与过渡必须关闭。
- 新增加密 ZIP 夹具与拒绝断言，避免加密包被当作可浏览归档。
- 更新手册第 17 节、F-34/F-40/F-66/F-73/F-83 与 3.0 后过时的限制说明。

### 测试

- 101 单元 + 137 渲染兼容 + 32 golden；黑盒 310；TTY 9；浏览器 474；
  artifact 7；源码页性能 4；`bash tests/run-all.sh` 全绿。

### 已知限制

- 代码块/行内代码行仍只能按最小块定位；缩略图字形仍是 1px 点近似；
  Chromium 88 无真机视觉回归；压缩包体积上限/CP437/LRU 仍缺完整夹具。

## 3.0.0（2026-12-08）

### 新增

- Markdown 语义基准切换为 comrak（ADR 0040）：开放表格、删除线、自动链接、
  任务列表、脚注、提示块、定义列表、emoji、上下标、高亮/插入/剧透、数学标记
  与稳定标题 id；不再逐字节对照 VS Code/markdown-it。
- 外观预设：Xcode 与经典两套风格，与跟随系统/浅色/深色三态分离，偏好持久化
  （ADR 0039）。
- 文档页导出 PDF（浏览器打印，只含正文、强制浅色）与单文件 HTML（内嵌样式、
  高亮代码、图片，离线可读）。
- 媒体预览岛：图片、视频、音频半透明弹层，支持缩放/旋转/全屏/键盘关闭与焦点
  归还（ADR 0041）。
- 源码页 VS Code 式 proportional 缩略图：120px、2px/行、真实字符与语法色，
  按可视窗口绘制，滑块悬停/滚动显示，支持点击、拖动、滚轮（F-107）。
- 主岛自定义滚动条：文档/目录/搜索页默认隐藏、滚动或悬停显示，从页头下方或
  主岛顶部内侧开始，支持拖动、滚轮，no-JS 回退原生（F-111）。
- 页内查找改为工具栏开关，查询与结果在同一文件内保留。

### 变更

- 最低 Rust 版本提升到 1.93（`sevenz-rust2` 安全修复要求）。
- Markdown 阅读行最多 1200px，单列正文铺满主岛；宽表格在正文列内横向滚动。
- Markdown 源码按行高亮，避免强调跨行配对吞掉加粗；超长行在缩略图左侧截断。
- 搜索 Markdown 行定位改在代码块语言条注入后执行，目标块停在页头下方 8px。
- 两套外观的明暗色板逐项对齐；深色只在屏幕媒体生效，打印回退浅色。
- `--version` 输出 `mdview 3.0.0`。

### 修复

- 390px 顶栏提示浮出视口把页面撑宽。
- 单列正文贴左、右侧留白过大；宽表格被主岛裁切。
- 源码缩略图超出主岛底边/圆角；缩略图与滚动条过于贴边。
- 原生滚动条横跨 sticky 页头、常显且轨道像在正文外。
- 搜索跳转被后插入的代码条推下、被 sticky 页头遮挡。
- 媒体预览关闭后目录行残留焦点框；主题切换不重绘缩略图。

### 测试

- 101 单元 + 137 渲染兼容 + 32 golden；黑盒 310；TTY 9；浏览器 470；
  artifact 7；源码页性能 4；`bash tests/run-all.sh` 全绿。

## 2.6.0（2026-11-11）

### 新增

- 顶栏最左新增 24×24 品牌标记（蓝色圆角方块 + 白色 Markdown “M”），点击回到首页；
  新增 `/_assets/favicon.svg|png?__mdview=asset` 两条嵌入 favicon 接口。
- 文件预览的面包屑/浏览器后退会回到刚刚预览的文件位置：面包屑保持普通目录 URL，
  通过 `sessionStorage` 记录来源文件，目录页滚动到该行并短暂高亮；后退恢复离开
  目录时的滚动位置。

### 变更

- 宽屏布局重做（ADR 0036）：`.app` 去掉 1680px 上限，顶栏与主岛铺满视口；
  ≥1280px 的 Markdown 页主岛左边缘不动，右边缘只向左让出“目录岛宽度 + 32px”，
  目录岛作为右侧独立面板与顶栏右边缘对齐，两块面板之间露出 32px 页面底色；
  正文在主岛内居中，主岛、工具栏、面包屑和目录岛位置不变。搜索页页头与结果同步
  限宽。
- 默认监听地址从 `0.0.0.0` 改为 `127.0.0.1`，默认只监听本机；局域网访问需显式
  `--host 0.0.0.0`。

### 性能

- highlight.js/highlight.css 改为按需加载：源码页和含代码文档才加载；目录、搜索、
  无代码文档不再下载 1 MB 高亮包。目录页总传输约 41 KB，性能 100。
- 文本响应启用 gzip/brotli；vendor CSS 在构建时 minify；清理旧侧栏/三列外壳 CSS；
  补 meta description。Lighthouse 手册桌面 89→95、移动 LCP 13.2s→8.5s、SEO 91→100。
- 见 ADR 0038。

### 修复

- 关闭主岛纵向滚动回弹（`overscroll-behavior-y: none`），横向仍放行浏览器后退/
  前进手势。
- 剪贴板 `writeText` 被拒时回退 `document.execCommand('copy')`；文件复制失败在
  页面底部显示 toast。
- 图片放大在不支持 `<dialog>.showModal` 的浏览器里退化为直接打开图片，不再拦截
  点击。

## 2.5.2（2026-11-07）

### 文档

- 新增面向使用者的功能手册 `docs/manual/README.md`，覆盖目录、Markdown、查找/
  复制、源码页、搜索、导航、主题、导出、HTML/第二 origin、Trust、压缩包、文件夹
  下载、编码、图片、错误页与无 JS，并附 17 张功能截图。
- README 精简为项目简介与能力、手动编译/运行、License 三部分；功能、边界、测试
  与架构信息移到 `docs/`。
- 新增 `docs/manual/testing-issues-2026-11-07.md`，记录本轮可视化验收发现但不修
  改的问题（功能矩阵/版本文案过期、复制失败提示不易察觉等）。

## 2.5.1（2026-11-07）

### 修复

- 源码页的代码背景与行号栏铺满主岛，短文件不再在下方留下大片空白；
  行号栏改为 46px 最小宽度与等宽数字。
- 只有 >256 KB 且 >500 行才分块；1 MB/11 行这类少行大文件保持单块，
  不再显示“文件较大”提示。
- 单块 >256K 字符的语法高亮迁移到同源 Web Worker，3 秒超时后回落纯文本；
  CSP 仅新增 `worker-src 'self'`，`script-src` 仍只信任 per-page nonce。

## 2.5.0（2026-11-07）

### 新增

- 文件预览页与源码页新增「搜索」「复制」：查找浮层显示匹配计数，支持上一个/
  下一个、Enter / Shift+Enter 与 Esc；复制取回原始全文并给出成功/失败反馈。
- 目录页文件夹支持打包下载：按需生成 zip，压缩期间全屏遮罩；临时文件写入系统
  临时目录，下载结束或中断后删除；一次性 token、10 分钟过期；跳过软链接；
  `--safe` 与未信任根禁用。
- 高亮主题切换为 VS Code Light+ / Dark+，浅色不再复用深色 token。

### 变更

- 页面身份重排：顶栏只保留导航、居中文件名、全局搜索与主题；面包屑左对齐移入
  顶栏与主岛之间的缝隙，换行时缝隙自然增高。
- 文件信息右对齐、操作左对齐，固定在主岛顶部 sticky 栏；Markdown 的源码/下载/
  导出与源码页预览/下载统一在该栏；窄屏先收「更多」再隐藏文件信息。
- 操作默认只显示图标，hover/聚焦显示功能名；搜索改名「全局搜索」，顶栏按钮改用
  即时浮层，去掉延迟的原生 `title`。
- 目录页列表限宽 1100px 居中留白，文件页保持铺满并加入 240ms 淡入转场；目录行
  操作常驻、固定两槽位、超出收进「更多」，移除「目录」「项目数」文字。
- 下载按钮同列右对齐，文件夹与文件下载 hover 只显示「下载」。
- HTML 源码页移除主岛上的「预览/源码」分段条，预览入口进入主岛功能区。
- 预览页补齐行数元信息。

### 修复

- 中文裸 URL 在 Unicode 空白或全角句末标点处截断，不再吞掉后续句子；URL 路径里
  的汉字保留，尖括号与显式 Markdown 链接不受影响。
- 大源码滚动高亮改为单块空闲调度：每轮 `requestIdleCallback` 只高亮一个可见块，
  快速滚过时跳过离开视口的排队块；滚动阶段不再出现多块叠加的 50ms+ 长任务。
- 打包遮罩的关闭按钮不再在压缩期间提前显示；下载完成反馈跟随操作区迁移；
  归档目录 `data-islands` 不再重复 `more`。

## 2.4.0（2026-11-07）

### 变更

- 未信任根的独立 HTML 不再使用 `sandbox` iframe，改为 302 到 **HTML 第二 origin**
  的只读静态镜像（默认主端口 + 1，`--html-port` 可覆盖）。module、sessionStorage、
  Service Worker、同源 fetch 与真实 MIME 恢复正常；主 origin 不直出未信任 HTML。
- 移除沙箱外壳、`?view=1` 裸页与相关 CSS；`?raw=1` 源码页与 `?download=1` 不变。
- 下载/导出图片完成后，工具栏图标换成绿色对勾并短暂禁用（约 500ms）防止重复点击，随后恢复；按钮文字不变；导出过程与成功都不显示右侧状态文案，只保留图标与禁用反馈。
- 页面身份与操作迁入全局顶栏：去掉 logo，左侧导航 + 面包屑，文件名 22px 居中、
  类型/大小/编码/更新时间第二行；四个操作收进 142px 点状二级菜单，搜索/主题保持
  图标；搜索页保留内容面页头与表单。
- 内容岛改为铺满 `.app` 并与顶栏左右对齐；阅读行上限提升到 1200px。Markdown 页
  在 ≥1280px 分出右侧 TOC 岛，主岛只收右边缘并播放分栏动画，正文行宽不变；
  1100–1279px 保留 24px 细轨，<1100px 回到内联目录。
- 源码页移除下载按钮，只保留预览（HTML 源码页保留预览/源码切换）；下载仍可通过
  `?download=1` 直接请求。
- 桌面端主岛固定为视口高度，正文、目录页、源码页与搜索结果都在岛内滚动；顶栏和
  TOC 岛不再随页面移动。移动端保留普通页面滚动。
- TOC 岛目录项较少时，“回到顶部”固定在岛底部，不再紧跟标题列表悬在岛中间。
- 主岛只拦截纵向滚动，横向双指滑动仍可触发浏览器前进/后退。
- 搜索改为分批扫描：每批最多 2000 个文件/约 1.2 秒、40 组、200 条结果；底部
  「继续搜索」有 JS 时追加结果，无 JS 时进入下一批。大目录不再一次扫完整棵树。

## 2.3.0（2026-11-05）

### 新增

- 文档页新增「导出图片」与「导出 PDF」：PNG 为白底长图，固定浅色、自动降级；
  PDF 走浏览器打印/另存为，隐藏应用外壳并自动分页。无 JS 时按钮隐藏。
- 新增 `export` 岛（第 10 个岛），导出不引入外部依赖。

### 修复

- 引用块底色内文字底部多出一行空带：上下内边距改为对称 8px，并收掉块内首/末
  子元素外边距；多段、嵌套与含列表引用块都生效。
- 旧浏览器（无 `Sec-Fetch-*`）把 JS/JSON 子资源当导航：`Accept: */*` + 子资源
  扩展名现在按子资源返回真实 MIME，`docs.js` 等脚本恢复执行。
- Chromium 86–97 的大源码分块：`content-visibility` 放进 intrinsic-size
  `@supports` 门禁，不支持时回退全量渲染，滚动与 `#L<n>` 锚点不再跳。
- `source.ts` 的 `replaceChildren` 增加回退，缺失该 API 时仍生成源码行号。

### 变更

- **浏览器支持基线提升到 Chromium 88**（ADR 0024）；Chromium 86/87 不再承诺，
  低于 88 不支持。构建 target 与 CSS lint 同步为 88；历史 Release 说明保留当时的 86。
- CI 的 rust-cache 按 target 隔离，避免 native 与 cross 互相复用 build script。

### 工程

- 归档旧浏览器兼容性审计与 Chromium 88 实测报告（25/25）。
- 新增 F-95（导出）并更新 F-31/F-57/F-76/F-93 的验收口径。
- 测试基线：90 单元、278 黑盒 HTTP、262 headless Chrome、9 TTY、4 性能、7 artifact。

## 2.2.3（2026-11-02）

### 修复

- 深色主题下文件导航目录行的展开三角不再发黑：`Icon` 组件始终保留 `icon` 基类，
  自定义 class 只叠加，SVG 恢复 `fill: none; stroke: currentColor`。此前
  `class="nav-chevron"` 会整个替换基类，退回浏览器默认的 `fill: black; stroke: none`。
- 右侧 TOC 改为覆盖 `h1`–`h6` 全层级（含正文第一个 `h1`），修复 `h1` 与
  `h4`–`h6` 标题不进入目录的问题。
- 长文档的 TOC 细轨限高独立滚动；scroll-spy 切换时自动把当前刻度滚入视野，
  不再有滚不到的后半段节点。
- 新增 `--border-strong` 深浅两套值（深色 `#6e7a86`），未选中刻度不再被
  `--border` 的低对比度吞掉。

### 改进

- TOC 扁平列表逐级缩进（`h3` 20px 起每级 +12px），刻度宽度随级别递减。
- `h1`–`h6` 锚点补齐 `scroll-margin-top`，跳转不被 sticky 顶栏遮挡。
- 浏览器探针新增 10 项断言（238 → 248），覆盖全层级、缩进、刻度宽度、
  深色 `--border-strong`、深色导航三角、长文档细轨滚动与当前项跟随。
- 新增 `tests/fixtures/toc-all-levels/`
  复测文档与夹具；同步 F-50、ADR 0010/0012。

### 兼容性

- 服务端行为、路由、Trust/CSP、编码检测、压缩包范围、配置格式与 CLI 参数不变。
- 唯一可见行为变化是页内目录条目范围扩大；无迁移步骤，替换二进制即可。
- 浏览器基线仍为 Chromium 86+，零外部请求。

### 已知限制

- TOC 由浏览器运行时生成；禁用 JS 时没有目录。
- 正文第一个 `h1` 按约定进入目录，与正文标题重复是预期行为。
- 细轨只表达标题位置；极长标题在展开的文字大纲里换行显示。

### 验证

```text
cargo test                    88 单元 + 27 golden + 134 渲染兼容
cargo fmt --all --check       ok
cargo clippy --all-targets    ok（-D warnings）
npm --prefix web run typecheck  ok
node tests/check-css-baseline.mjs  ok（Chromium 86+，3 份样式表）
node tests/check-doc-links.mjs     327 links ok
bash tests/run-all.sh         ALL LOCAL CHECKS PASSED
  黑盒 HTTP                   274/274
  TTY Trust                    9/9
  浏览器验收                 248/248
  源码页性能                   4/4
  artifact 冒烟                7/7
```

## 2.2.2（2026-10-31）

开发工具链版本，没有用户可见变化；交付二进制与 2.2.1 功能一致，仅 `--version`
输出不同。

### 改进

- 新增 `[profile.dev] debug = 1`：本地 debug 构建只保留行号级调试信息，体积比
  Cargo 默认的 `debug = 2` 小约 18%（干净构建，`cargo build` + `cargo test --no-run`：
  867 MB → 708 MB）。panic backtrace 仍能定位到源码行；需要变量级调试时用
  `CARGO_PROFILE_DEV_DEBUG=2 cargo build`。release profile 与交付物不变。
- 新增 `scripts/git-hooks/post-merge` 与 `scripts/install-git-hooks.sh`：合并或
  `git pull` 后 `target/debug` 超过 2 GB 自动清理，保留 `target/release`；hook
  永远以 0 退出，不阻塞 git；`MDVIEW_NO_AUTO_CLEAN=1` 关闭。
- 新增 `docs/guides/build-hygiene.md`：实测体积基线、清理命令与清理时机；
  ADR 0023 记录 `debug = 1` vs `debug = 0`、incremental 与 sccache 的取舍。
- 新增 `tests/fixtures/dev-build-size/` 与 `tests/fixtures/target-auto-clean/`
  两份复测文档。

### 已知限制

- 自动清理只在安装过 hook 的 clone 生效，且只处理 `target/debug`；阈值 2 GB。
- 体积数字来自 macOS arm64 + rustc 1.96 实测，其他平台只作量级参考。

## 2.2.1（2026-10-30）

### 修复

- 收敛浏览器兼容基线到 Chromium 86（360 信创版、统信 UOS 内置浏览器等旧内核）：
  `app.css` 不再使用 `light-dark()`（12 处）与 `color-mix()`（5 处），改为静态双色板
  和 `--topbar-bg`/`--surface-translucent`/`--accent-wash`/`--hover` 半透明 token；
  `inset: 0` 展开为四边。旧内核不再把整条声明判为无效，修复品牌块、顶栏底色与
  边框、搜索键帽、目录隔线、链接色与代码块底色全部丢失的问题。
- 构建 target 改为 `chrome86`：esbuild 压缩会把 `top/right/bottom/left` 合并回
  `inset` 简写，target 固定后产物不再回退到基线外语法。

### 改进

- 新增 `tests/check-css-baseline.mjs`：拦截基线外 CSS 语法（`light-dark()`、
  `color-mix()`、现代颜色函数、`inset`、`:is`/`:where`/`:has`、`@container`、
  CSS 嵌套、`dvh` 等）并逐项比对两份深色色板，接入 `tests/run-all.sh`。
- 文档：ADR 0022（浏览器兼容基线）、F-93、`tests/fixtures/chromium-baseline/`
  复测文档与旧内核自检页 `probe.html`；README 与 AGENTS 声明 Chromium 86+ 基线。

### 已知限制

- 浏览器基线为 Chromium 86+，Chromium 78 及更早不保证。
- 旧内核复测本轮使用 Ubuntu 26.04 arm64 + Chromium 92（Rosetta 转译）；统信 UOS +
  360 信创版真机尚未复测，失效机制相同。

## 2.2.0（2026-10-28）

### 新增

- 文件编码检测与预览：BOM → UTF-8 校验 → UTF-16 启发式 → chardetng；GBK、
  Shift_JIS、UTF-16 BOM 文件解码为 Unicode 后输出 UTF-8。Markdown 页头与源码页
  显示检测编码（含 BOM/有替换后缀）；搜索正文使用同一解码。
- 非 HTML 文本的 `?download=1` 与 raw 子资源 charset 使用检测值；HTML 响应保持
  `text/html` 不带 charset。UTF-32 按二进制下载。
- 全站导航改为分层预载：初始只取根 + 三层目录，深层目录通过
  `/_nav?__mdview=nav&dir=<相对路径>` 按需展开一层；`active=<当前路径>` 脊柱让深页
  打开导航一次定位当前文件；桌面悬停约 150ms 预热下一层。不再在每个页面空闲时
  递归扫描并传输整棵树。
- 压缩包格式扩展：新增 `.tar`、`.tar.bz2`/`.tbz2`/`.tbz`、`.tar.xz`/`.txz`，以及
  `.jar`/`.war`/`.ear`/`.apk`/`.aar`/`.whl`/`.nupkg`/`.vsix`/`.xpi`/`.ipa`/`.aab`/
  `.epub`/`.cbz`/`.kmz` 等 ZIP 容器；包内 `.xhtml`/`.xht`/`.mf` 按源码页查看。
  `.tar.xz` 使用纯 Rust `XzReader`，128 MiB 解码器内存上限。

### 改进

- 手动测试夹具按 feature 收拢到 `tests/fixtures/<feature>/`，每个目录可直接作为
  `--root` 启动；编码目录补齐 README、UTF-16 Markdown 与 UTF-32 样本，黑盒测试
  从目录整体复制。
- 开发流程固化：每个 feature/fix 在 `tests/fixtures/<slug>/README.md` 新增/更新人工
  复测文档（纯修复可 README-only），PR 描述与受影响 `F-xx` 链接它；`docs/testing/`
  只放执行记录与报告。
- 压缩包夹具补齐 tar.bz2/tar.xz、高字典 xz、JAR/EPUB/CBZ 与 `.xhtml`；黑盒与浏览器
  探针覆盖新格式、包内章节源码页与 `--safe` 隐藏。
- 源码页编码标签与 Markdown 页头统一为编码名（如 `GBK`），不再重复“编码”前缀。
- 文档站重整：当前报告移入 `docs/testing/reports/`；历史报告与证据归档到
  `docs/archive/testing/`；Python 台账、旧截图、已完成的 Rust 重写计划分别归档；
  新增 ADR 索引与归档索引。

### 已知限制

- 编码检测是启发式的；短小 legacy 文件可能误判，无 BOM 的中文 UTF-16 可能识别
  失败；本轮不提供手动编码覆盖。
- 导航第 3 层目录在展开前不知道是否为空，统一显示展开箭头；单个超大目录仍一次
  列出全部条目，未做分页/虚拟滚动。
- 压缩包不支持 `.tar.zst`/RAR/RAR5/单文件 `.gz`/`.bz2`/`.xz`/`.zst` 流与
  Office/ODF 容器（`.docx` 等）；ZIP 容器只做归档浏览，不渲染 EPUB/Office 原生
  格式。嵌套包不递归解包。

### 修复

- 修复导航开关在加载状态变化时重复注册监听器、可能连续 toggle 的竞态。

## 2.1.0（2026-10-27）

静态服务器兼容、内部 URL 查询参数消歧与 Markdown 扩展名口径。

### 变更

- 内部 URL 改用查询参数消歧：搜索页、导航 JSON、内嵌资产分别为
  `/search?__mdview=search`、`/_nav?__mdview=nav`、`/_assets/<name>?__mdview=asset`。
  不带标记的同路径按普通文件处理，同名文件/目录优先。
- `.markdown` 按 Markdown 文档渲染并进入正文搜索；`.mdx` 保持源码页（MDX 标签）。
- 目录始终列目录，不自动寻找 `index.html`/`index.htm`（明确非目标）。

### 破坏性变更

- 旧的不带 `__mdview` 标记的 `/search`、`/_nav`、`/_assets/*` 不再作为内部别名；
  旧搜索书签、旧导航请求与旧缓存页面里的资产请求会失效。

### 修复

- 文件路径带尾斜杠（字面 `/` 或 `%2f`）返回 404，与 Python 静态服务器及压缩包条目一致。
- `--safe` 的帮助文本改为与行为一致：放行 `.md`/`.markdown`、图片与 HTML 源码。
- `--safe` 下搜索不再扫描被拦截的文本/压缩包文件，避免直连 404 但搜索结果泄漏正文。
- `--safe` 现在也放行 `.markdown`，与新的 Markdown 扩展名口径一致。

## 2.0.1（2026-10-21）

HTML 文件 Trust 门控、压缩包虚拟目录、目录行布局与导航容错。

### 新增

- HTML 文件按 Trust 门控：已信任根 `/x.html` 直接以 `text/html` 顶层返回原文，
  无外壳/沙箱/CSP，脚本、localStorage、同源 fetch、下载与顶层链接都正常（Python/
  静态服务器行为）；未信任根才用外壳 + 沙箱 iframe，脚本处于 opaque origin。
  `?raw=1` 始终源码，`?view=1` 在可信时是原文、未信任时是沙箱裸页。
- HTML 预览子资源按真实 MIME 返回：相对 CSS/JS/JSON 可加载，直接导航仍进源码页；
  HTML 内容命中在搜索里跳到 `?raw=1#L<n>`。
- SVG 直开加 `CSP: sandbox`，内嵌 `<script>` 不再以同源执行。
- 压缩包预览：`.zip` / `.tar.gz` / `.tgz` / `.7z` 映射为虚拟目录
  （`/a.zip/docs/x.md`），包内 Markdown、HTML、源码、图片与下载复用现有管线；
  解压到进程私有临时缓存，支持整包与条目下载。嵌套包不递归；`--safe` 下不可见。
- `--verbose` 请求日志：方法、路径、`Sec-Fetch-Dest`、状态、`Content-Type/Length` 与耗时；启动时打印内嵌资产尺寸；`?open=` 一次性令牌脱敏。
- 目录行在触屏设备上常显下载/源码动作（`@media (hover: none)`）。

### 修复

- 构建时拒绝空的 `app.js` / `app.css`，启动时对空内嵌资产输出 warning；
  避免离线自编译产物静默丢样式。
- `--max-preview` 不再误伤预览内的 CSS/JS/图片子资源；直接打开文档仍按上限下载。
- 目录行改为图标/名称/大小/时间/操作五列固定布局；HTML 的源码入口不再把大小与
  修改时间列挤左，≤720px 隐藏大小/时间。下载入口改为图标 + 悬浮提示，与源码图标一致；操作点击区 36×36、间距 8，避免误触。
- `/_nav` 遇到读不了的目录/条目时跳过并标记 `partial`，不再让 `/lost+found`
  这类权限目录导致整树 500；导航浮岛显示“部分目录无法读取，内容未显示”。

### 文档

- ADR 0015（HTML 文件预览与沙箱）、ADR 0016（压缩包虚拟路径与解压缓存）。
- `AGENT.md` 更名为标准 `AGENTS.md`，补“Issue → 分支 → PR → 合并 → tag/Release”
  协作流程。

## 2.0.0（2026-10-20）

Rust 重写。旧 Python 单文件实现已删除，历史台账见
[`docs/archive/python/selftest-python.md`](docs/archive/python/selftest-python.md)。

### 新增

- 单文件原生二进制（macOS arm64 / Linux x86_64+arm64 musl / Windows x86_64 static CRT）；
  内嵌 VS Code `markdown.css`、`highlight.css`、highlight.js 11.11.1 与岛屿前端。
- 源码构建引入 `web/`（TypeScript + esbuild + Preact）与 Node 22；运行时仍不需要
  Node。CI 的 musl 构建使用 `MDVIEW_WEB_PREBUILT` 复用 host 产物。
- Markdown 语义与代码高亮对齐 VS Code 1.142.0；页面外壳改为文档站风格；
  P0 差分 98.07%（1015/1035），25 条 accepted deviations 有记录。
- Trust 模型：目录级信任、未信任 `.md` 的一次性令牌拦截面、用户配置持久化。
- 4 档 CSP：nonce-only `script-src`、`frame/base/object 'none'`、
  `form-action 'self'`（仅搜索表单）、nosniff。
- 非 Markdown 文本统一源码查看页（文件名为标题、类型/大小/行数/时间标签、行号、
  行锚点、客户端高亮）。
- `data:image/*;…` 在链接与图片位置放行（VS Code 1.142 行为）；拒绝 `vscode:` 链接。
- 岛屿前端：TypeScript + esbuild 单入口，Preact 用于 TOC/代码工具条/图片放大/全站导航；
  `body[data-islands]` 控制 9 个岛，外壳立即水合、重岛空闲/可见时启动。
- 内容主导的全宽外壳：内容面最大 1240px、阅读行最大 1000px；页头横跨内容面
  （左右 30px），搜索页表单在页头右侧；≥1360px 为正文 + 24px TOC 细轨，
  901–1359px 与 ≤900px 都为单列；搜索改成顶栏图标 + 弹层，路径移入正文头部。
- 全站导航浮岛：默认收起、页面空闲时预取 `/_nav`，包含所有可见目录与文件；
  目录行只展开、文件行导航，当前路径展开、用户展开状态记忆；桌面浮岛不挤压正文，
  ≤900px 为抽屉 + 遮罩。目录页改为无分组的统一列表。
- 搜索覆盖 Markdown/文本正文与所有文件名，结果按文件分组；每条结果整行可点击，
  Markdown 内容行跳到渲染页对应块并高亮，文件标题与文件条目跳到文件开头；
  不再有独立的“打开文档/源码 Ln”按钮。
- 页内目录（运行时 h2/h3、细轨 + 悬停文字大纲 + 固定 + scroll-spy）、代码块语言条、
  目录统一列表、源码页“预览”回链。
- 渲染页输出 `data-sourcepos`，由 `linetarget` 岛把搜索 `#L<n>` 映射到包含该行的
  最小渲染块；块级近似，无 JS 时仍打开文档但不滚动。
- 文件大小统一按 1024 进制显示 KB/MB/GB，1 位小数去尾零；0 字节为 `0 KB`，
  1–1023 字节为 `<1 KB`。
- 主题三态改为当前页面内存状态：localStorage 写入失败仍能继续切换；每次点击在
  按钮旁短暂显示“跟随系统/浅色/深色”。
- 前端文案去技术化：搜索结果统一用“条结果”，文件标题整行可点击；目录统计用
  “个项目”，错误页、Trust 拦截面、源码大文件提示与代码块提示改为用户语言。
- 文档按用途重组为 `architecture/`、`guides/`、`reference/`、`testing/`、
  `research/`、`archive/`；新增功能矩阵 `docs/reference/features.md`、浏览器验收
  报告与 agent 自主测试指南；`tests/run-all.sh` 和文档链接检查加入本地验收。
- 大文本源码页全文分块：>256 KB 仍输出全文，按 500 行分块并用
  `content-visibility: auto` 跳过离屏绘制；1 MB 文本从约 42 s 降到约 0.08 s，
  10 MB 约 0.11 s（本机基准）。行锚点与高亮由 JS 按可见块懒加载。
- 关闭 highlight.js 自动语言探测，仅对明确 `language-*` 的代码块高亮；
  大源码的每个可见块单独高亮，单块上限 256 KB。
- 资产 URL 内容哈希（`?v=<FNV-1a>`）+ `immutable` 缓存。

### 变更（与 1.x 不兼容）

- 裸 HTML **原样透传**，安全性由 Trust + CSP 承担（旧版一律转义）。
- 不生成标题 `id`；任务列表按字面量显示；`~~x~~` 输出 `<s>` 而非 `<del>`。
- linkify / reference definition / front matter / URL 与 alt 采用 comrak 行为：
  `www.` 与裸邮箱会链接化，全角句号进 URL，front matter 被消费。
- 相对路径解码两次：文件名里字面含 `%xx` 的文件不能通过相对 Markdown 目标到达。
- 非 Markdown 文本不再直接以 `text/plain` 发送，而是源码查看页。
- 删除 Python 实现、`dist/`、`tools/minify.py` 与 Python 测试。
- 不再支持缩进式代码块之外的旧自定义解析边角（转义装饰、标题锚点等）。

### 测试

- `cargo test`：50 项单元/集成 + 134 项渲染兼容 + 27 条 golden。
- `bash tests/selftest-rust.sh`：151 项黑盒 HTTP 断言；`trust-tty.sh` 9 项；
  `browser-probe.mjs` 163 项；性能预算 4 项；artifact 冒烟 7 项。
- CI：macOS / Linux / Windows 测试矩阵、4 目标构建、`cargo audit`。

### 已知后果

见 [README 已知限制](README.md#已知限制) 与
ADR 0007。
