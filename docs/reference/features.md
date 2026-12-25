# 功能矩阵

**适用版本**：mirador（2026-12-19 由 mdview 更名；功能基线 v4.2.0）
**最后核对**：2026-12-23
**产品定位**：单文件、离线、零外部请求的只读目录/工作区浏览服务器，Markdown
是一等渲染能力。功能分类先列目录与文件服务，再列 Markdown 渲染。
**用途**：后续需求、回归测试和 agent 验收都从这里取编号；新增功能追加编号，不重排旧编号。

状态说明：

- **✅ 自动**：有可重复的自动断言（`cargo test`、feature 测试或性能脚本）。
- **◐ 部分**：有自动断言，但仍有平台、视觉或人工检查缺口。
- **○ 待补**：目前只有人工/文档结论，没有可直接执行的断言。

## A. 交付与 CLI

| ID | 功能 | 验收要点 | 测试映射 | 状态 |
|---|---|---|---|---|
| F-01 | 单文件二进制 | CSS、highlight.js、岛屿前端全部内嵌；运行时无外部请求 | `cargo build --release`、`smoke-artifact.sh`、feature 测试外部请求检查 | ✅ 自动 |
| F-02 | `--root` / 默认当前目录 | 根目录相对 URL 与路径夹紧正确 | CLI 单测、`tests/run-feature.mjs` | ✅ 自动 |
| F-03 | `--host` / `--port` / `--port-tries` | 默认 `127.0.0.1:8000`（只监听本机），局域网访问需显式 `--host 0.0.0.0`（CLI/文档/设置页均明确提示无认证、整个 root 可读）；端口占用时按次数回退，日志与设置页显示启动时实际端口（设置页以实际值作为保存基线，主端口回退值保存时写入 profile） | CLI 单测、feature 测试端口回退与安全文案 | ✅ 自动 |
| F-04 | `--safe` | 只放行 `.md`/`.markdown`、图片与 HTML/XHTML 源码；文本/其他文件 404 | feature 测试 safe server | ✅ 自动 |
| F-05 | `--max-preview` | 超限不再强制下载：Markdown 直接显示轻量源码，HTML/XHTML 正常渲染而源码页轻量，源码/文本输出全文但关闭语法高亮、缩略图、页内搜索与行锚点；图片与音视频不受上限约束仍按原字节内联与预览；`?download=1` 才强制下载；搜索跳过超限文件；`0` 表示不限制（ADR 0044） | feature 测试 max-preview、服务端单测；[复测文档](../../tests/fixtures/source/README.md) | ✅ 自动 |
| F-06 | `--no-search` | 关闭带 `__mirador=search` 的搜索页与搜索入口；不带标记的 `/search` 仍是文件路径；岛清单省略 `search` | feature 测试 no-search | ✅ 自动 |
| F-07 | `--trust` / `--untrusted` | 本次运行强制信任状态，不写配置；CLI/TTY 提示/设置页/文档均写明信任允许该目录 HTML 在主站点无 CSP、以同源脚本运行 | `trust-tty.sh`、Trust 单测、feature 测试 | ✅ 自动 |
| F-08 | `--security-level` | 0–3 档 CSP；配置持久化；`script-src` 只用 nonce | CSP 单测、TTY/配置往返 | ✅ 自动 |

## B. 目录与文件服务

| ID | 功能 | 验收要点 | 测试映射 | 状态 |
|---|---|---|---|---|
| F-09 | 目录索引 | 统一列表，目录在前；名称/大小/mtime/操作固定列，HTML/XHTML 源码入口不改变列宽；无分组标题；文件预览的面包屑保持普通目录 URL（不写文件名）；点面包屑时用 `sessionStorage` 记录来源文件，返回目录时滚动到该文件并短暂高亮 | feature 测试、视觉；[复测文档](../../tests/fixtures/directory/README.md) | ✅ 自动 |
| F-10 | 目录 301、文件尾斜杠与 URL 编码 | 目录缺尾斜杠 301；文件带尾斜杠（字面 `/` 或 `%2f`）404；空格/CJK 目录只编码一次；目录不自动寻找 `index.html`/`index.htm` | 服务端单测、feature 测试 301/编码/尾斜杠断言 | ✅ 自动 |
| F-11 | 面包屑 | 根目录、子目录、文档、源码、搜索页有完整路径；错误页/Trust 页目前没有面包屑 | feature 测试 | ◐ 部分 |
| F-12 | 文件下载 | `Content-Disposition`、原始字节、Markdown 类型 | feature 测试下载、artifact 冒烟 | ✅ 自动 |
| F-13 | MIME 与文本嗅探 | 已知文本/JSON/TS/无扩展名；前 512 字节无 NUL 视为文本 | feature 测试 MIME/嗅探 | ✅ 自动 |
| F-14 | 图片 / PDF 内联 | 按 MIME 直接返回 | feature 测试 MIME、浏览器视觉 | ✅ 自动 |
| F-15 | 空目录与错误页 | 空目录与过滤后为空都使用图标、标题、说明与主要操作的空态（4.2.0 方向 A 重设计见 F-140）；空目录不显示表头；404/400/403/405 错误页仍用独立红色 `.trust-icon` 与用户语言 | 服务端单测、feature 测试；[复测文档](../../tests/fixtures/directory/README.md) | ✅ 自动 |
| F-16 | 文件大小显示 | 1024 进制、KB 起步、1 位小数；`0 KB` / `<1 KB` | 服务端单测、feature 测试目录 | ✅ 自动 |
| F-118 | 目录表头与排序 | 列表顶部显示名称/大小/修改时间/操作表头；滚动列表时表头吸顶（≥901px 固定在主岛滚动容器顶部，≤900px 固定在 sticky 顶栏下方；有压缩包顶部操作栏时顺延其下；不透明底色、层级低于行内更多菜单与自定义滚动条）；默认行按名称升序（文件夹在前）但三列表头均 `aria-sort="none"` 无箭头/强调色；默认未选中时首次点击“名称”直接降序，再点回升序；大小/时间首次点击升序再点降序；其他列活跃时点“名称”首次升序；箭头与 `aria-sort` 同步；文件夹始终在前，同类按值排序、同值按名称升序；文件夹行显示修改时间与 `—` 大小占位；空目录不显示表头；≤720px 目录行改为图标/名称/操作三列，文件名完整换行不截断，大小与修改时间显示在名称下方两行，表头保留大小/修改时间排序按钮，行操作显示文字标签；无 JS 仅名称升序、表头可读且无排序箭头/可点击样式 | 服务端单测、feature 测试；[复测文档](../../tests/fixtures/directory/README.md) | ✅ 自动 |

## C. Markdown 渲染

| ID | 功能 | 验收要点 | 测试映射 | 状态 |
|---|---|---|---|---|
| F-17 | comrak 语义 | 标题、段落、列表、引用、代码、表格、删除线、自动链接；语义以 comrak 为准，不再逐字节对齐 VS Code | `render_compat`、`golden`、ADR 0040 | ✅ 自动 |
| F-18 | VS Code 语义基准（历史） | 已被 F-17 取代：语义与扩展集以 comrak 为准（ADR 0040），不再逐字节对齐 VS Code；历史基准仅作背景，安全/URL 契约仍保留 | `render_compat`、`golden`、ADR 0040 | deprecated |
| F-19 | 裸 HTML 透传 | 不转义；由 Trust + CSP 约束 | `render_compat`、CSP/浏览器检查 | ✅ 自动 |
| F-20 | 相对目标重写 | 切 `?`/`#` → 解码两次 → 相对解析 → 编码一次 | `render_compat` URL 用例 | ✅ 自动 |
| F-21 | 协议白名单 | 拒绝 `javascript:`/`vbscript:`/`file:`/非法 `data:`/`vscode:`；`data:image/*;…` 放行 | `render_compat` 安全用例 | ✅ 自动 |
| F-22 | comrak 扩展集 | footnotes、alerts、description lists、shortcodes、highlight/insert/spoiler、上下标；输出结构由 comrak 决定 | `render_compat`、golden、feature 测试 | ✅ 自动 |
| F-23 | 表格对齐与描边 | 输出 `style="text-align:…"`，不使用 `align=`；单元格四边 `1px solid var(--border)`，表头浅底、下边框加深 | `render_compat`、feature 测试 | ✅ 自动 |
| F-24 | 标题与任务列表 | 标题生成 `id` 与锚点（`[x](#标题)` 可跳转），TOC 复用标题 id；任务列表渲染只读 checkbox（`disabled`，保留 `checked`），条目去掉项目符号 | `render_compat`、golden、feature 测试 | ✅ 自动 |
| F-25 | 图片放大包裹 | 非链接图片包 `<a class="zoom">`；徽章不嵌套；`<dialog>.showModal` 不可用时放行图片链接、直接打开原图 | `render_compat`、feature 测试； | ✅ 自动 |
| F-26 | 渲染缓存 | 以 `(path, rel, mtime, size)` 失效；软链接别名或 `..` 拼写按各自 URL 基路径渲染 | 服务端单测 | ✅ 自动 |
| F-27 | 渲染行定位数据 | 服务端按需输出 `data-sourcepos`；默认渲染不带 | render 单测、浏览器行定位 | ✅ 自动 |

## D. 源码查看页

| ID | 功能 | 验收要点 | 测试映射 | 状态 |
|---|---|---|---|---|
| F-28 | 非 Markdown 文档文本 / `?raw=1` | 服务端输出带行号的源码页；`.mdx` 默认走这里；头部显示检测编码 | feature 测试 | ✅ 自动 |
| F-29 | 源码页头 | 文件名居中在顶栏，面包屑在顶栏与主岛间隙，主岛顶部 sticky 功能区显示类型/大小/编码/行数/修改时间徽标；操作保留搜索、复制与预览，不再提供下载（轻量源码模式按 F-122 保留复制与下载） | feature 测试；[复测文档](../../tests/fixtures/layout/README.md) | ✅ 自动 |
| F-30 | 行锚点与高亮 | `#L<n>` 锚点、gutter、highlight.js 着色；高亮包延迟到达时在 `DOMContentLoaded` 后补色，不因 island 先启动或慢图而跳过；语言标签与高亮覆盖 `.xsd`/`.dtd`（标签 XSD/DTD、按 XML）与 `.bat`/`.cmd`（标签 BAT、按 DOS） | feature 测试 | ✅ 自动 |
| F-31 | 大源码分块 | >256 KB 全文输出，500 行/块；`content-visibility: auto` 仅在支持 `contain-intrinsic-*` 的引擎启用，不支持 intrinsic-size 的旧内核/厂商内核回退全量渲染；超长单行（>4096 字符）自动软换行，保留高亮、行号高度同步、`#L<n>` 叠加定位与查找 | feature 测试、性能脚本、feature 测试；[复测文档](../../tests/fixtures/baseline/README.md) | ✅ 自动 |
| F-32 | 无 JS 源码 | 无 JS 仍能读全文与行号 | 浏览器无 JS 基线 | ✅ 自动 |
| F-33 | 超大代码块 | >256 KB 代码块不自动高亮，语言条提示“高亮已关闭” | feature 测试 | ✅ 自动 |
| F-34 | 源码行定位 | 分块源码跳到目标行并高亮；小源码也高亮目标行号并叠加目标行底色 | feature 测试、视觉 | ✅ 自动 |
| F-101 | 大源码高亮调度 | 大源码仍按 500 行分块、可见块懒高亮；每轮 `requestIdleCallback` 只高亮一个块，快速滚过时跳过已离开视口的排队块；大块 Worker 串行执行，单块 3 秒超时只终止当前块；单块 >256KB 关闭高亮；滚动阶段不产生多块叠加的长任务 | feature 测试、CDP 长任务对比；[复测文档](../../tests/fixtures/source/README.md) | ✅ 自动 |
| F-102 | 资源按需加载与压缩 | 源码页/含代码文档才加载 highlight.js 与 highlight.css；文本响应 gzip/br、二进制不压缩并带 Vary；vendor CSS 构建时 minify；旧外壳 CSS 清理；meta description | feature 测试、Lighthouse；[复测文档](../../tests/fixtures/baseline/README.md) | ✅ 自动 |
| F-106 | 非文档页无阴影与源码行号 | `source`/`dir`/`search`/`other` 的 `.content-card` 去掉投影只留描边；源码行号 12px、行高与代码统一 21px、等宽右对齐、无分隔线、`position: sticky; left: 0` 横向滚动时固定；行号是 `<pre>`，需显式 `border: 0` 抵消 `markdown.css` 的全局 `pre` 边框 | 服务端单测、feature 测试；[复测文档](../../tests/fixtures/source/README.md) | ✅ 自动 |
| F-107 | 源码页 minimap | 源码页右侧 120px canvas 缩略图（`--minimap-width` 默认 120px、`--minimap-gap` 默认 8px，从页头下方开始）：proportional 模式（对齐 VS Code 默认）：2px/行、1px 字符格、最多 120 列，长文件按 1024 行分块缓存并随滚动滑动窗口；源码列宽度在 CSS 中先预留，外壳随岛屿启动挂载，行模型与首个图块下一帧绘制；dpr 变化重建 canvas/tile，系统明暗变化重采样，布局与滚动使用独立 rAF；ASCII 用粗体字形采样、加权降采样与亮度归一绘制，CJK 等非 ASCII 按 VS Code 小字号规则映射到 ASCII 字形（全宽字符重复两格），读取高亮后的语法色；slider 高度=可视行数×2，悬停/滚动时显示，点击/拖动/滚轮定位；JS 挂载时隐藏原生滚动条，在正文区右侧（页头下方、缩略图右侧）绘制 10px 自定义滚动条，默认隐藏、悬停/滚动时显示，可拖动/滚轮；no-JS 保留原生滚动条；缩略图距主岛底边 8px 且不越过圆角；主题切换与字体加载后重绘；页内查找框与回顶按钮在缩略图左侧留 14px；<900px 隐藏；只在源码页挂 `minimap` 岛 | feature 测试；[复测文档](../../tests/fixtures/source/README.md) | ✅ 自动 |
| F-108 | 页内查找开关与保留 | 工具栏放大镜按钮切换：第一次点开、再次点收起；查询文本、结果次数在当前文件未切换时保留，重开按原查询重新高亮；Esc 与关闭按钮同样收起并清掉防抖；延迟高亮替换代码后自动重跑；切换文件后随页面重置 | feature 测试；[复测文档](../../tests/fixtures/source/README.md) | ✅ 自动 |
| F-109 | Markdown 源码高亮与长行边界 | Markdown 源码按行调用 highlight.js，强调不会跨行配对；`**加粗**` 按行识别；源码内容区在缩略图左侧结束（留 8px），超长行在源码区内部横向滚动，不画到缩略图下面 | feature 测试；[复测文档](../../tests/fixtures/source/README.md) | ✅ 自动 |
| F-110 | 单列正文宽度与宽表格 | <1280px 单列时正文铺满主岛，左右留白对称；宽表格在正文列内横向滚动，窄屏不被主岛裁切；≥1280px 仍居中并限制最大 1200px 阅读行 | feature 测试；[复测文档](../../tests/fixtures/layout/README.md) | ✅ 自动 |
| F-111 | 主岛自定义滚动条 | JS 挂载时隐藏原生滚动条，在 `.content-card` 右边缘内侧绘制 10px 轨道（滑块距岛右缘 12px，落在圆角内）；PC 与窄屏统一使用固定外壳：`html/body` 不滚动，`.content-card` 内部滚动并设置 `overscroll-behavior-y: none` 去掉页面弹性回弹；文档页从 sticky 页头下方开始，目录/搜索/短文件页从主岛顶部内侧 8px 开始（避开圆角），默认隐藏，悬停/滚动时显示，支持拖动与滚轮，回顶按钮与轨道保持 12px 空隙；源码页桌面端由 minimap 岛管理同款轨道，窄屏由 `scrollbar` 岛接管；no-JS 回退原生滚动条 | feature 测试；[复测文档](../../tests/fixtures/layout/README.md) | ✅ 自动 |
| F-35 | 源码页操作 | 主岛功能区提供搜索、复制；Markdown/HTML/XHTML 源码页有“预览”；回到顶部与缝隙面包屑；不提供独立下载按钮（轻量源码模式保留复制与下载） | feature 测试、视觉 | ✅ 自动 |

## E. 搜索

| ID | 功能 | 验收要点 | 测试映射 | 状态 |
|---|---|---|---|---|
| F-36 | 文件夹名与文件名搜索 | 先匹配文件夹名（真实目录，不含根/当前 scope 根），再匹配真正的文件 basename，最后才是内容；文件夹结果单独成组、链接到目录页；文件 basename 命中覆盖所有文件类型（含图片/PDF/二进制），祖先目录名不再算作文件 basename 命中；同一范围内按文件夹名 → 文件 basename → 内容排序，`dir` 作用域仍优先 | feature 测试搜索；[复测文档](../../tests/fixtures/search/README.md) | ✅ 自动 |
| F-37 | 内容搜索 | 按检测编码解码后扫描所有可识别为文字的文件：Markdown 文档、文本扩展名/已知文件名以及任意扩展名但前 512 字节嗅探为文本的文件；UTF-32、含 NUL 的二进制、显式二进制类型不扫描；大小写不敏感 | feature 测试搜索 | ✅ 自动 |
| F-38 | 结果分组与文案 | 按文件夹/文件分组；文件夹结果标题链接到目录页，文件标题行链接到文件开头；显示“条结果”，不出现“命中/实时扫描”；只有整次扫描完成、未截断且从第一页开始时才显示精确的“N 个文件 / N 个文件夹 / M 条结果”，分批中、cursor 页或截断时显示“已显示 …”；单文件内容命中被 5 条上限截断时该组结果数带“+”号（如 `5+ 条结果`） | feature 测试、服务端单测；[复测文档](../../tests/fixtures/search/README.md) | ✅ 自动 |
| F-39 | 文件标题行跳转 | 文件标题整行链接到文件开头；无独立“文件名命中”行 | feature 测试 | ✅ 自动 |
| F-40 | Markdown 行定位 | 渲染页为每个文本行和代码块每一行输出 `L<n>` 锚点，内容结果优先跳到目标行锚点并高亮最小块；目标停在 sticky 页头下方 8px；代码条注入后再定位 | 服务端单测、`linetarget` 岛、浏览器；[复测文档](../../tests/fixtures/search/README.md) | ✅ 自动 |
| F-41 | 文本行定位 | 文本内容结果跳到源码页对应行 | feature 测试 | ✅ 自动 |
| F-42 | 搜索弹层与快捷键 | `/` 打开、Enter 提交、Esc 关闭、统一键帽提示 | feature 测试 | ✅ 自动 |
| F-43 | 空结果/截断 | 空结果与结果过多提示使用用户语言；分批中暂未找到显示“这一轮搜索了 N 个文件”而非“已扫描前 N 个”；单文件 5 条上限标记截断且不冒充精确总数 | 服务端单测、feature 测试 | ✅ 自动 |
| F-44 | 搜索过滤 | 跳过隐藏目录、`SKIP_DIRS`、超 `--max-preview` 文件 | feature 测试搜索 | ✅ 自动 |
| F-99 | 渐进搜索与扫描上限 | 每批最多扫描 2000 个文件或约 1.2 秒、40 个文件组、200 条结果、单文件 5 条；有更多结果时显示「继续搜索」，文案说明“这一轮搜索了 N 个文件，还有更多文件未搜索”且布局居中纵向（文案在上、按钮在下）；统计按文件/文件夹/结果分别显示，未完成或截断时不冒充总数（“已显示 …”），JS 追加后按已加载结果重算并在全部完成且未截断时给出精确总数；JS 追加结果前移除空状态、8 秒超时、`pageshow` 清理 loading，无 JS 链接到下一批 cursor 且 cursor 页只显示“已显示 …”；查询词高亮覆盖文件夹名、文件 basename、目录路径与片段（大小写不敏感），JS 追加的新结果同样高亮，图标/徽标/已有 mark 不被改写；大目录不会一次扫完整棵树 | 服务端单测、feature 测试；[复测文档](../../tests/fixtures/search/README.md) | ✅ 自动 |

## F. 外壳、导航、TOC 与主题

| ID | 功能 | 验收要点 | 测试映射 | 状态 |
|---|---|---|---|---|
| F-45 | 统一页头结构（PageHead） | 服务端 `PageHead` 统一生成四类页面的元信息与操作结构；搜索页使用内容区页头，文档/源码/目录页文件名居中在顶栏、面包屑在顶栏与主岛间隙、元信息与操作固定在主岛顶部 sticky 功能区；长面包屑在缝隙内换行不覆盖标题；内容岛铺满并与顶栏对齐，阅读行最大 1200px | 服务端单测、feature 测试；[复测文档](../../tests/fixtures/layout/README.md) | ✅ 自动 |
| F-46 | 全站导航预取 | 页面空闲时请求 `/_nav?__mirador=nav`；初始只取根 + 三层目录，带 `active` 脊柱；打开时通常无全局“加载中…” | feature 测试 | ✅ 自动 |
| F-47 | 导航树行为 | 目录只展开/收起，文件才导航；第 3 层目录按需加载一层，桌面悬停预热；当前文件高亮 | feature 测试、视觉 | ✅ 自动 |
| F-48 | 导航浮层/抽屉 | 桌面浮岛不挤压正文；≤900px 抽屉 + 遮罩 | feature 测试、视觉 | ✅ 自动 |
| F-49 | 导航记忆 | 展开状态 localStorage；当前路径祖先自动展开；深层记忆在打开时按祖先链补加载 | feature 测试 | ✅ 自动 |
| F-50 | TOC 目录岛/细轨 | 顶栏与主岛铺满视口；≥1280px 的 Markdown 页主岛左边缘不动、右边缘缩进 TOC 宽度 + 32px，TOC 岛与顶栏右边缘对齐，两块面板以 32px 页面底色分隔；正文在主岛内居中、行宽 ≤1200px，其他元素不移动；无标题文档恢复单列；1100–1279px 24px 细轨；h1–h6 全层级、逐级缩进、sticky、独立滚动、scroll-spy、标题跳转（顶栏下约 88px）；常驻岛内“回到顶部”，细轨模式回顶按钮右移 46px；深色未选中刻度用 `--border-strong` | feature 测试；[复测文档](../../tests/fixtures/layout/README.md) | ✅ 自动 |
| F-51 | TOC 文字大纲 | 常驻岛直接列出标题文字；1100–1279px 细轨悬停/聚焦只显示当前刻度标题浮层，完整大纲点击顶部按钮展开，不因悬停自动展开；不挤压正文 | feature 测试、视觉； | ✅ 自动 |
| F-52 | 窄屏内联 TOC | <1100px 回到正文顶部可折叠块 | feature 测试 | ✅ 自动 |
| F-53 | 代码工具条 | 语言条、复制/已复制/复制失败；`clipboard.writeText` 被拒时回退 `execCommand`；无语言不自动高亮 | feature 测试 | ✅ 自动 |
| F-54 | 明暗三态 | 跟随系统/浅色/深色；在 Material 3「外观」浮层里三选一（风格固定为 Material 3）；持久化；状态提示；写入失败仍能切换；无 JS 隐藏按钮 | feature 测试、视觉 | ✅ 自动 |
| F-55 | 回到顶部 | 目录/文档/源码页有回顶按钮；常驻目录岛内回顶，细轨模式右移 46px；即时滚动，不依赖 smooth | feature 测试 | ✅ 自动 |
| F-56 | 响应式布局 | 1440/1200/901–1359/≤900/390 无横向溢出；390 目录长文件名最多两行截断并保留完整 `title` | feature 测试、视觉 | ✅ 自动 |
| F-103 | 外观预设（Xcode / 经典） | 已被 F-121 取代：单一 Material 3 风格，删除 `data-style` / `mirador-style` 与经典预设；仅保留系统 / 浅色 / 深色三态明暗。旧夹具与旧报告已随本次文档整理删除，现行视觉见 ADR 0045 | — | deprecated |
| F-105 | 媒体预览岛 | 目录里的图片/视频/音频行带 `data-media`，点击弹出模态预览岛；同一目录的媒体按当前显示顺序组成混合列表，工具条提供上一项/下一项与位置计数，PageUp/PageDown 切换，首尾不循环，切换时暂停旧媒体并重置图片缩放旋转，关闭焦点回到当前媒体行；默认是居中、圆角、半透明面板（不铺满视口，`--media-bg` 浅色约 18% / 深色约 30% 不透明度 + 10px 背景模糊，工具条透明、舞台透明，顶部 110px 渐变从工具条淡入主体），背景页面可透出；配色跟随浅色/深色主题；入场 220ms 上浮缩放（10px + `.985` 缩放，`cubic-bezier(.2,.8,.3,1)`），内容层 180ms 淡入（位移在 dialog、透明度在内容层，避免 backdrop-filter 被父级 opacity 中断），遮罩 180ms 淡入；关闭 140ms dialog 缩小并与 `::backdrop` 同步淡出（200ms 超时兜底）；`prefers-reduced-motion` 下关闭动画；工具条鼠标点击不抢焦点，图片模式空格不会重复触发刚点过的按钮，关闭后不留焦点；网页全屏与系统全屏瞬时切换；图片支持缩放、适应窗口、1:1、旋转、拖动、快捷键与双击切换；视频/音频用原生控件，打开预览默认暂停不自动播放，空格切换播放/暂停（媒体元素自身聚焦时交给原生处理，避免与全局处理器双切换；dialog/媒体不显示蓝色 focus 描边）；视频与音频卡片相对舞台绝对居中、宽度/高度按舞台百分比限制不溢出；520px 以下工具条换成文件名与操作两行并可换行；工具条提供「网页全屏」（铺满视口）与「全屏」（Fullscreen API）两种模式，视频/音频只留这两个与关闭；Esc/键盘取消关闭把焦点还给触发行，鼠标点关闭按钮/遮罩关闭则不留下焦点框；Ctrl/Cmd/中键与下载链接仍走原字节；无 JS 时链接照常打开原文件；媒体 URL 始终返回原字节；图片/音视频不受 `--max-preview` 限制，超限仍可进预览岛与直接内联，`?download=1` 强制下载 | 服务端单测、feature 测试；[复测文档](../../tests/fixtures/media/README.md) | ✅ 自动 |
| F-57 | 打印样式 | 打印时隐藏顶栏/页头/导航/TOC/浮层/操作按钮；强制浅色、A4 页边距、代码块/表格/图片不跨页 | feature 测试打印媒体断言；[复测文档](../../tests/fixtures/export/README.md) | ✅ 自动 |

## G. 安全与 Trust

| ID | 功能 | 验收要点 | 测试映射 | 状态 |
|---|---|---|---|---|
| F-58 | Trust 拦截面 | 未信任目录一次性令牌，60 秒、路径绑定、消费一次；raw/download 绕过 | `trust-tty.sh`、feature 测试 Trust | ✅ 自动 |
| F-59 | CSP 四档 | Strict 默认；nonce-only `script-src`；`frame/base/object 'none'`（HTML 预览页仅放宽 `frame-src 'self'`）；`form-action 'self'` | 服务端 CSP 单测、feature 测试 | ✅ 自动 |
| F-60 | 路径安全 | NUL/反斜杠拒绝；canonicalize 后夹紧；symlink 逃逸 403；FIFO 不阻塞 | feature 测试文件系统边界 | ✅ 自动 |
| F-61 | safe 模式 | 只服务 `.md`/`.markdown`、图片与 HTML/XHTML 源码；压缩包/文本 404；搜索也只覆盖放行类型 | feature 测试 safe server | ✅ 自动 |
| F-62 | 安全响应头 | `X-Content-Type-Options: nosniff`；无外部资源请求 | feature 测试 | ✅ 自动 |
| F-63 | 裸 HTML 信任边界 | raw HTML 透传但不执行未授权脚本 | `render_compat`、CSP 检查 | ✅ 自动 |

## H. 构建、发布与质量

| ID | 功能 | 验收要点 | 测试映射 | 状态 |
|---|---|---|---|---|
| F-64 | Web 构建 | `build.rs` 调 esbuild；`MIRADOR_WEB_PREBUILT` 支持 musl 交叉构建 | CI 配置、构建日志 | ◐ 部分 |
| F-65 | CI 矩阵 | PR CI：Linux/Windows 测试、baseline、audit、npm typecheck；macOS 仅保留发布构建（PR macOS 任务因超时关闭，#238） | GitHub Actions | ◐ 部分 |
| F-66 | Release 工作流 | tag `v*` 构建四平台包、SHA256SUMS、GitHub Release；v3.0.0 已实跑 | GitHub Actions Release run、[v3.0.0 Release](https://github.com/hpyperry/mirador/releases/tag/v3.0.0) | ✅ 自动 |
| F-67 | Artifact 冒烟 | 发布二进制目录/渲染/资产/下载/CSP | `smoke-artifact.sh` | ✅ 自动 |
| F-68 | 文档链接/状态检查 | 内部链接可解析；测试计数/分支状态一致 | `tests/check-doc-links.mjs` | ✅ 自动 |
| F-69 | 性能预算 | 100KB/1MB/10MB/1MB Rust 源码页在预算内 | `perf-source.mjs` | ✅ 自动 |
| F-70 | 测试可追踪 | 功能矩阵、自动套件、视觉报告互相引用 | features + report + run-all | ✅ 自动 |

## I. 无 JS 与可访问性

| ID | 功能 | 验收要点 | 测试映射 | 状态 |
|---|---|---|---|---|
| F-71 | 无 JS 基线 | 正文、搜索页、源码全文可读；无死按钮/浮层 | feature 测试无 JS 段 | ✅ 自动 |
| F-72 | 焦点与键盘 | 弹层焦点、Esc/外部关闭、焦点归还、修饰键不劫持 | feature 测试 | ✅ 自动 |
| F-73 | 减少动态效果 | `prefers-reduced-motion` 时关闭过渡/动画；卡片入场动画与过渡为 none | feature 测试 | ✅ 自动 |
| F-74 | 失败状态 | 复制失败（含底部 toast）、导航加载失败、搜索空结果有明确反馈 | feature 测试、视觉 | ◐ 部分 |


## J. HTML 文件与压缩包

| ID | 功能 | 验收要点 | 测试映射 | 状态 |
|---|---|---|---|---|
| F-75 | HTML 文件 Trust 门控 | `.html`/`.htm`（`text/html`）与 `.xhtml`/`.xht`（`application/xhtml+xml`）同规则：trusted 根原文顶层返回，无外壳/沙箱，脚本/localStorage/同源 fetch/下载正常；untrusted 根：302 到 HTML 第二 origin；`?raw=1` 主 origin 源码；`--safe` 只给源码；`.mf` 仍只走源码页（F-135） | 服务端单测、feature 测试；[复测文档](../../tests/fixtures/html/README.md) | ✅ 自动 |
| F-76 | HTML 子资源 MIME | 相对 CSS/JS/JSON 按 `Sec-Fetch-Dest`/`Accept` 返回真实 MIME；无 `Sec-Fetch-*` 的旧客户端用 `Accept: */*` + 子资源扩展名兜底；非 HTML 文本 charset 用检测值，HTML/XHTML 保持无 charset；直接导航仍是源码页；第二 origin 按扩展名返回真实 MIME（`.xhtml`/`.xht` 为 `application/xhtml+xml`） | 服务端单测、feature 测试；[复测文档](../../tests/fixtures/html/README.md) | ✅ 自动 |
| F-77 | HTML 第二 origin 隔离 | 仅 untrusted 根且非 `--safe`；不同端口是不同 origin；module/sessionStorage/Service Worker/同源 fetch 正常；不暴露 mirador 导航/搜索/资产；目录 404；SVG 仍 sandbox；`.xhtml`/`.xht` 与 `.html` 同走第二 origin 且保留 XHTML MIME | feature 测试；[复测文档](../../tests/fixtures/html/README.md) | ✅ 自动 |
| F-78 | SVG 直开 sandbox | `CSP: sandbox`；`<script>` 不执行；`<img>` 内嵌不受影响 | 服务端单测、feature 测试 | ✅ 自动 |
| F-79 | HTML 搜索/目录入口 | 搜索正文行到 `?raw=1#L<n>`；目录行有源码入口；`.xhtml`/`.xht` 同规则 | 服务端单测、feature 测试 | ✅ 自动 |
| F-80 | 触屏下载可见性 | `@media (hover: none)` 下目录行动作常显 | CSS/视觉 | ◐ 部分 |
| F-81 | 压缩包虚拟路径 | `/a.zip/docs/x.md`；真实目录优先；第一个压缩包段是最外层（第 1 层），按需逐层进入嵌套包（`/outer.zip/inner.zip/docs/x.md`，默认最多 2 层，见 F-133）；ZIP/tar 家族/7z 统一 | 服务端单测、feature 测试；[复测文档](../../tests/fixtures/archives/README.md) | ✅ 自动 |
| F-82 | 压缩包解压缓存 | 0700 临时根、单飞、mtime/size 失效、LRU 清理；驱逐跳过仍被请求持有的条目，命中先校验解压根目录，失效则重解压；锁中毒可恢复 | 单测 | ✅ 自动 |
| F-83 | 压缩包安全与上限 | 多卷/穿越/重复/炸弹拒绝（加密 ZIP/7z 按 F-137 输入密码预览，不再整包拒绝）；链接条目按 Trust 策略处理（F-136，ADR 0053）：非 Trust（未信任根）下软链接、硬链接、字符/块设备、FIFO、socket 等不支持的条目安全跳过并统计数量/类型，不拒整包、不写出不跟随，压缩包目录页提示“已跳过 N 个无法处理的文件（链接文件 x、特殊文件 y）”（7z 按 Unix `st_mode` 属性识别）；目录页提示统一收敛为右上角提醒标记与气泡（合并跳过/Trust/嵌套层提示，带计数；hover/focus/点击展开，无提示不显示，无 JS 用原生 details 可展开）；Trusted && !safe 下软链接与包内已有普通文件的硬链接按 Linux unzip/tar 语义解压并提示链接可能指向压缩包以外的文件，设备/FIFO/socket 与无法解析的链接仍跳过；默认上限 200 MB / 1 GB / 2 万条 / 100 MB / 解压缓存 4 GB（可用 `--archive-*` 或设置页「资源限制」调整，0 不允许；与 `--max-preview` 无关）；嵌套每层独立套用同一预算，嵌套目录提示合并各层跳过计数；错误页按类型给出正式标题、原因说明与建议（分卷/损坏/不支持格式/超限/路径不安全等），不直接展示底层库错误，不误报“页面不存在” | 服务端单测、集成测试、feature 测试、浏览器；[复测文档](../../tests/fixtures/archives/README.md) | ◐ 部分（穿越/重复/嵌套/加密密码与错误密码/CP437/体积上限/错误页标题/LRU/链接与设备跳过/Trust 链接跟随/嵌套单条 100 MB 预算已测；真实分卷组合与炸弹组合未夹具覆盖） |
| F-84 | 压缩包文件名编码 | UTF-8 → GBK → CP437 回退 | 单测 | ◐ 部分（GBK 单测；CP437 委托 zip） |
| F-85 | 压缩包导航/搜索边界 | 导航只显示包文件；搜索不扫包内；`--safe` 不可见 | feature 测试 | ✅ 自动 |
| F-137 | 加密压缩包按密码预览 | ZIP（ZipCrypto 与 AES-256，含 `.jar`/`.epub` 等 ZIP 容器）与 7z（加密文件头与仅数据加密）加密包进入虚拟目录前须输入密码：服务端渲染“压缩包已加密”弹窗（`<dialog open>`，JS 升级为模态，焦点在密码框），密码只通过 POST 到 `/_archive?__mirador=archive` 的请求体提交，不写入 profile/设置/日志/URL；错误密码在弹窗内明确提示“密码不正确，或加密数据已损坏，请重试”并保持弹窗打开、焦点回到密码框，不显示任何条目名/正文，空密码提示“请输入密码”；每次进入（新标签/地址栏）、刷新（`Cache-Control: max-age=0` / `no-cache` 或 `Pragma: no-cache`）都清除解锁 Cookie 并从最外层重新询问，包内链接、图片/样式子资源、下载与文件夹打包沿用同一 HttpOnly/SameSite=Lax 进程内会话（30 分钟过期、上限 32 个），服务端只对同包 Referer 的站内链接复用会话；嵌套加密层各自弹窗询问并显示层名（如 `inner.zip`），取消返回外层或真实父目录；部分条目加密的 ZIP 按整包加密处理（解锁前明文条目也不可见/不可读，正确密码后明文与加密条目均可读）；解压仍套用 200MB/1GB/2万条/100MB 预算、LRU、0700 私有缓存与路径安全，缓存键含密码的 SHA-256 指纹（明文不进入缓存键/Debug），密码仅保存在进程内存会话并在撤销时清除；多卷 ZIP、损坏包、错误密码分别按格式/损坏/密码错误报告，不误报；`--safe` 下压缩包与解锁端点均 404；非加密包与既有 Trust/第二 origin/下载/嵌套/路径安全行为不变；无 JS 时原生表单 POST 仍可用 | Rust 单测、feature 测试（HTTP + 无头 Chrome）、`--safe`/`--verbose` 检查；[复测文档](../../tests/fixtures/archives/README.md) | ✅ 自动 |
| F-131 | 压缩包虚拟目录打包下载 | 压缩包内目录列表的文件夹行与真实目录一致显示打包下载（`data-zip`、`?download=zip`、dirzip 统一 loading/prepare/token）；仅 `trusted && !safe` 显示与可访问，safe 下压缩包不可见、untrusted 返回 403；从已解压缓存子树安全打包，前缀/下载文件名与目录名一致（嵌套目录 `sub/` 与 `sub.zip`），token 绑定虚拟目录、一次性、复用现有 TTL 与 256 MB 限额，路径校验拒绝 `..` 越界与跨目录 token；真实目录打包下载不变，压缩包单文件下载不受影响，`?download=1` 仍是原压缩包下载；嵌套目录同样支持（token 绑定嵌套虚拟目录，如 `/outer.zip/inner.zip/docs`） | 服务端单测、feature 测试、浏览器；[复测文档](../../tests/fixtures/archives/README.md) | ✅ 自动 |
| F-132 | 资源限制配置（CLI + 设置页） | 用户可调资源/行为上限接入同一份 effective 配置：压缩包 `--archive-max-bytes`（默认 200M）/`--archive-max-extracted-bytes`（1G）/`--archive-max-entries`（20000）/`--archive-max-entry-bytes`（100M）/`--archive-cache-bytes`（4G）；搜索 `--search-scan-files`（2000）/`--search-scan-time-ms`（1200）/`--search-max-groups`（40）/`--search-max-hits`（200）/`--search-hits-per-file`（5）；文件夹打包 `--folder-zip-max-bytes`（256M）；格式化 `--format-max-upload-bytes`（256M）/`--format-max-output-bytes`（32M）/`--format-max-concurrency`（2，1–16）。默认值与历史常量一致；CLI 显式覆盖 Profile、设置页显示“命令行覆盖 · 原配置值/默认值”标记与“资源限制”折叠分组；设置页大小字段为数值 + B/K/M/G 单位控件，正整数/大小输入级与失焦校验、保存前整体校验、二次确认按分组汇总（含资源限制）；保存写 `settings.toml` 并清除覆盖，保存并重启后压缩包上限、搜索分批上限、文件夹 zip 上限与格式化输出/并发上限实际生效；命令行或设置页的 0/非法值均被明确拒绝且不能写入 Profile，0 不表示不限制（仅保留 `--max-preview`/`--export-max-*` 的 0=不限制语义）；搜索与格式化另有硬性防误配边界；缓存陈旧年龄 24h、zip token TTL 600s/8 个、打开令牌 60s/1024 个、TLS 握手超时/并发与 xz/7z 128MiB 内存等内部安全值保持固定并写入手册；不实现 `archive-max-depth`（见 #208）；默认值、现有 `--max-preview`/`--export-max-*` 语义不变 | Rust 单测、feature 测试（limits/settings/search/archives/source/plugins/export）；[复测文档](../../tests/fixtures/limits/README.md) | ✅ 自动 |
| F-133 | 嵌套压缩包与 `archive-max-depth` | `/outer.zip/inner.zip/...` 按路径段逐层进入，最外层算第 1 层；`--archive-max-depth` / 设置页 `archive_max_depth` 默认 2、可配 1–5；只在请求到该层时解压，不自动递归；到上限的压缩包按普通文件内联（`application/zip`）并可 `?download=1` 下载，目录页提示“已达到压缩包最大嵌套层数（N 层）”，`/…/deep.zip/` 与更深路径 404；嵌套内 Markdown 相对链接/图片、HTML/XHTML（trusted 原文 / untrusted 第二 origin）、媒体、单文件下载、目录与文件夹打包下载、面包屑（含各层虚拟根链接与 `../` 回链）均复用既有管线；每层独立套用 200 MB/1 GB/2 万条/100 MB 预算与密码（F-137）/穿越/重复/链接策略（F-136）规则；嵌套加密层逐层分别询问各自密码（F-137）；嵌套缓存按解压后路径+mtime+size 复用并计入 LRU，祖先树在请求期间保持存活；目录页在极限层提示，`--safe` 下整条链路 404；嵌套路径 `..` 400；Trust 链接计数/跳过提示与跳过计数合并各层 | 服务端单测、feature 测试、浏览器；[复测文档](../../tests/fixtures/archives/README.md) | ✅ 自动 |
| F-86 | 导航容错 | 初始树与 `dir` 响应都跳过读不了的目录/条目并标 `partial: true`，导航浮岛显示提示；被请求目录本身不可读 500；根目录不可读 500 | 服务端单测 | ✅ 自动 |
| F-96 | HTML 第二 origin 端口/回退 | 默认实际主端口 + 1，冲突时最多 10 个候选端口；`--html-port` 覆盖；全部占用时回退源码页并提示；压缩包内 HTML 同走第二 origin | 服务端单测、feature 测试；[复测文档](../../tests/fixtures/html/README.md) | ✅ 自动 |

## K. 静态服务器兼容与内部 URL

| ID | 功能 | 验收要点 | 测试映射 | 状态 |
|---|---|---|---|---|
| F-87 | 内部 URL 查询消歧 | `/search?__mirador=search`、`/_nav?__mirador=nav`、`/_assets/<name>?__mirador=asset` 才是内部请求；无标记同路径是普通文件路径，同名文件/目录优先，缺失 404；旧无标记 URL 失效 | 服务端单测、feature 测试碰撞用例 | ✅ 自动 |
| F-88 | Markdown 扩展名口径 | `.md`/`.markdown` 渲染并进 Doc 搜索；`.mdx` 源码/MDX；导航、语言标签与搜索分组一致 | 服务端单测、feature 测试 | ✅ 自动 |

## L. 文件编码

| ID | 功能 | 验收要点 | 测试映射 | 状态 |
|---|---|---|---|---|
| F-89 | 编码检测与 UTF-8 预览 | BOM → UTF-8 校验 → UTF-16 启发式 → chardetng；GBK/Shift_JIS/UTF-16 BOM 正确预览；Markdown 页头/源码页显示编码、BOM 与“有替换”；搜索使用同一解码；UTF-32 按二进制下载；HTML/XHTML 原文不转码 | 单测、feature 测试 | ✅ 自动 |
| F-90 | 编码感知下载/raw charset | 非 HTML 文本保留原始字节，`Content-Type` charset 用检测值；HTML/XHTML 响应保持 `text/html` / `application/xhtml+xml` 无 charset；流式检测只读前 64 KiB | 服务端单测、feature 测试 | ✅ 自动 |

## M. 导航分层预载

| ID | 功能 | 验收要点 | 测试映射 | 状态 |
|---|---|---|---|---|
| F-91 | 导航分层预载与按需展开 | 初始只返回根 + 三层目录，第 3 层目录内容不返回；`&dir=<相对路径>` 只返回直接子项；`active=<当前路径>` 附带祖先链脊柱；`dir` 拒绝 `..`/绝对路径/反斜杠/NUL/隐藏目录/根外软链，canonicalize 后必须在根内；前端页面内缓存、合并并发请求、加载/错误/空目录状态；桌面悬停约 150ms 预热下一层 | 服务端单测、feature 测试 | ✅ 自动 |

## N. 压缩包格式扩展

| ID | 功能 | 验收要点 | 测试映射 | 状态 |
|---|---|---|---|---|
| F-92 | 压缩包格式扩展 | tar 家族：`.tar`、`.tar.gz`/`.tgz`、`.tar.bz2`/`.tbz2`/`.tbz`、`.tar.xz`/`.txz`；ZIP 容器：`.jar`/`.war`/`.ear`/`.apk`/`.aar`/`.whl`/`.nupkg`/`.vsix`/`.xpi`/`.ipa`/`.aab`/`.epub`/`.cbz`/`.kmz`；包内 `.xhtml`/`.xht` 按 HTML 规则预览（trusted 原字节 `application/xhtml+xml` / untrusted 第二 origin），`.mf` 走源码页；tar 标签归一、ZIP 容器用扩展名标签；纯 Rust 解码，xz 内存上限 128 MiB；不做 `.tar.zst`/RAR/单文件流/Office 容器；嵌套按 F-133 逐层按需进入，沿用现有上限与 safe 隐藏 | 服务端单测、feature 测试；[复测文档](../../tests/fixtures/archives/README.md) | ✅ 自动 |

## O. 浏览器兼容基线

| ID | 功能 | 验收要点 | 测试映射 | 状态 |
|---|---|---|---|---|
| F-93 | Chromium 111 基线 CSS/JS 回退 | 支持基线 Chromium 111（4.0 起不再承诺 88–110）；JS/CSS 构建 target 固定 `chrome111`，只维护单一现代构建；≤111 的 `color-mix()`/`@container`/`:has()`/`dvh`/`overflow: clip` 可直接使用，>111 的 `light-dark()`/`text-wrap`/`subgrid`/`@starting-style`/完整 CSS 嵌套等不得裸用；`color-mix()` 派生 token 放在 `@supports` 并保留静态 rgba 旧值，`dvh` 前保留 `vh`；色板仍为两份深色逐项一致，打印/导出回落浅色；`tests/check-css-baseline.mjs` 与 `tests/check-js-baseline.mjs` 拦截基线外用法，`content-visibility` 保留 intrinsic-size `@supports` 门禁，`replaceChildren`/剪贴板/观察器/`showModal` 等低成本回退保留 | CSS/JS lint、`run-all.sh`、feature 测试降级模拟；[111 自检夹具](../../tests/fixtures/baseline/README.md) | ✅ 自动（lint、Chrome 探针、缺失 API 模拟；真实 111/109/105 由基线探针与报告覆盖） |

## P. 阅读排版

| ID | 功能 | 验收要点 | 测试映射 | 状态 |
|---|---|---|---|---|
| F-94 | 引用块留白 | 底色引用块上下内边距对称（8px）；块内首/末子元素的外边距收口，列表末项也不残留空带；块后间距 16px、多段引用段间距 16px；嵌套引用同样对称 | feature 测试；[复测文档](../../tests/fixtures/layout/README.md) | ✅ 自动 |
| F-100 | 干净顶栏与页面身份布局 | 顶栏最左是 Material Symbols home 首页按钮与导航、右侧搜索/外观；home 图标链接 `/`；不提供自定义品牌标与 favicon（`link rel="icon"` 为 `data:,` 占位，避免 404）；文档/源码文件名居中在顶栏，面包屑在顶栏与主岛之间缝隙，元信息与操作在主岛顶部 sticky 功能区；搜索页使用内容区 `PageHead`；长面包屑在缝隙内换行；顶栏/主岛/TOC 间距 24px；顶栏按钮提示浮层贴按钮右侧，窄屏不伸出视口、不撑宽页面 | 服务端单测、feature 测试； | ✅ 自动 |
| F-98 | 固定主岛与岛内滚动 | ≥901px 桌面端顶栏、主岛与 TOC 岛固定；`.content-card` 是唯一滚动容器，body 不滚动；纵向关闭弹性回弹（`overscroll-behavior-y: none`），横向保持 `auto` 以放行浏览器后退/前进手势；正文、目录、源码与搜索结果在岛内滚动；≤900px 保留普通文档滚动；回顶、TOC 跳转与 scroll-spy、大源码懒加载都感知滚动容器 | feature 测试；[复测文档](../../tests/fixtures/layout/README.md) | ✅ 自动 |
| F-95 | 导出图片 / PDF | 文档页导出 PNG 长图（白底、2x、超长自动降级并提示）；PDF 走浏览器打印，打印样式隐藏顶栏、岛页头、面包屑、TOC、代码条与卡片外框，只留正文；导出前等待图片 load/error（3 秒上限），失败兜底绝对 URL；导出图片时底部显示进度条（阶段 + 百分比），完成后收起；下载/导出完成后图标变绿色对勾并禁用约 500ms，随后恢复；导出过程与成功都不显示状态文案；无 JS 隐藏按钮 | feature 测试、Rust 服务端断言；[复测文档](../../tests/fixtures/export/README.md) | ✅ 自动 |
| F-104 | 单文件 HTML 导出 | 导出正文、样式、已高亮代码与图片（原字节 data URI，同源必嵌、外链 CORS 尽力、失败/超限兜底绝对 URL）为单个自包含 `.html`，导出过程按读取正文、收集链接文档、内嵌资源、字体与组装分阶段更新进度；不依赖服务器与网络；主题跟随当前 Material 3 明暗；内嵌 Roboto 正体/斜体与 Roboto Mono 拉丁子集（data URI），不嵌入界面图标字体；只含正文，不含文件名、路径、TOC、文件信息与操作按钮；导出 CSS 按正文 DOM 匹配裁剪，只保留命中选择器、当前主题色板与命中的 `@media` 规则，剥掉外壳/目录/搜索/源码等未用规则；导出保留原始 HTML 可执行内容（`script`/事件属性/iframe/form/协议按原行为，见 F-113），但 mirador 预览页仍受 Trust/CSP 保护；文件内相对链接改写为绝对 URL；覆盖整站 `height:100%; overflow:hidden`，打开后可直接滚动 | feature 测试、服务端断言；[复测文档](../../tests/fixtures/export/README.md) | ✅ 自动 |
| F-112 | 导出 HTML 图片离线内嵌 | 同源图片（Markdown 图片、裸 HTML `<img>`、`srcset`、`picture/source`）fetch 原始字节按原 MIME 生成 data URI，保留 PNG/JPEG/GIF 动画/SVG 矢量/WebP 字节与尺寸；外链尽力 fetch、失败/404/超时/超预算保留绝对 URL；data URI 原样保留；内嵌总量受 `--export-max-bytes`（默认 `50M`，0 不限制）约束，导出按钮通过 `data-export-max-bytes`/`data-export-max-pages` 传递单 HTML 导出限制；PNG/PDF 导出不走此预算与路径 | feature 测试、Rust 单测、feature 测试；[复测文档](../../tests/fixtures/export/README.md) | ✅ 自动 |
| F-113 | 导出 HTML 原始行为与代码复制 | 导出阶段不再剥离 Markdown 裸 HTML 的 `script`/事件属性/iframe/form/链接协议，导出后脱离 mirador Trust/CSP 按原始 HTML 行为执行（mirador 预览页保护不变）；导出器追加唯一白名单内联脚本，为 Markdown 代码块重建 `.code-bar`/`.copy-btn` 并复制 `<code>` 原文（clipboard + textarea/execCommand 回退，已复制/复制失败 1.2 秒恢复）；无 JS 时根正文可读且复制按钮隐藏；打印隐藏代码栏与复制按钮；独立 HTML 页不注入复制 UI（F-114 沿用） | feature 测试（file:// 脚本执行/复制/回退/无 JS/打印）、服务端断言；[复测文档](../../tests/fixtures/export/README.md) | ✅ 自动 |
| F-117 | HTTPS 同端口明文 HTTP 308 重定向 | 开启 TLS 后主端口与 HTML 第二 origin 在同一端口嗅探首字节：`0x16` TLS 握手走 HTTPS；明文 HTTP 请求在监听层返回 `308 Permanent Redirect`，`Location: https://<原 Host/端口><原路径与查询>`，保留方法/路径/查询，不进入 axum 业务路由；Host 缺失回退本地地址与端口，非法 Host/畸形请求关闭；未开启 TLS 行为不变；不新增端口参数 | Rust 单测、手工 curl 验证；[复测文档](../../tests/fixtures/security/README.md) | ✅ 自动 |
| F-116 | HTTPS / TLS 服务 | `--tls-cert <cert.pem>` 与 `--tls-key <key.pem>` 分别指定 PEM 证书链和私钥（未加密 PEM）；两者必须同时提供，只给一个报错拒绝启动；启用后主端口只监听 HTTPS，未信任根 HTML 第二 origin 使用同证书 HTTPS 监听且 302 Location 为 `https://`；不传参数保持纯 HTTP；证书/私钥解析失败或证书与私钥不匹配拒绝启动；使用纯 Rust rustls（ring provider） | 单元测试、feature 测试S/第二 origin 断言；[复测文档](../../tests/fixtures/security/README.md) | ✅ 自动 |
| F-115 | 完整离线包导出 | 文档页「导出 HTML」菜单的「离线包」选项由服务端生成当前文档可达集合的 zip（仍为原始资源文件，不转 data URI）：Markdown 生成离线 HTML（共享 `_mirador/offline.css` 与 `highlight.min.js`，重建复制按钮并高亮），HTML 按原字节复制并改写相对/根相对链接与 CSS `url()`/`@import`，静态资源按原路径字节复制；未信任根只打包当前文档及直接静态资源（一次性 open 令牌）、`--safe` 拒绝；`prepare=1` 返回 token/name/size/files，>1 GiB 前端确认，token 一次性流式下载并清理临时 zip；不设硬上限 | Rust 单测、feature 测试；[复测文档](../../tests/fixtures/export/README.md) | ✅ 自动 |
| F-119 | 导出 HTML 选择菜单与离线包多字节修复 | 文档页不再单独显示「导出离线包」；点击「导出 HTML」弹出选项菜单（单文件 HTML / 离线包），支持 Esc/点击外部关闭、焦点归还、方向键切换与视口内定位；离线包服务端生成期间进度条使用不确定动画而非固定 10% 百分比；两个选项分别沿用既有单文件 HTML 与离线包流程；安全模式下离线包选项禁用并说明当前模式下不可用；离线包链接提取按字符边界扫描，中文链接/代码示例不再触发 UTF-8 切片 panic，离线包可包含并改写中文目标页 | Rust 单测、服务端断言、feature 测试；[复测文档](../../tests/fixtures/export/README.md) | ✅ 自动 |
| F-120 | 目录文件类型图标 | 目录列表按后缀/文件名显示 40 个内联单色 Material Design Icons（Pictogrammers，`@mdi/js` 7.4.47，Apache-2.0）SVG：覆盖 Rust/Python/TypeScript/Go/Java/C++ 等编程语言与配置、Docker/Makefile、归档、办公、图片/SVG/音视频/字体/数据库/文本，扩展名大小写不敏感；`fill="currentColor"` 继承统一前景色并放在 40px 中性 `surface-container-highest` 圆角底块内，不按文件类别区分底色；未知/无后缀回落 Material Symbols `draft`，文件夹使用 Material Symbols `folder` 且共用同一底块；独立 `file-type-icon` class 不受 `.icon` fill/stroke 影响，22px 居中；保留 HTML 源码入口、媒体 `data-media-*`、下载/更多菜单与 `data-file`；无外部图标请求，许可记录在 `THIRD-PARTY-NOTICES.md` 与 `assets/file-icons/LICENSE-material-design-icons.txt` | Rust 单测、feature 测试、视觉；[复测文档](../../tests/fixtures/layout/README.md) | ✅ 自动 |
| F-114 | 单文件 HTML 链接文档递归内嵌与文件内导航 | 仍为单个自包含 `.html`；已信任根递归内嵌同源 `.md`/`.markdown`/`.html`/`.htm`（最多 `--export-max-pages` 篇、最大 `--export-max-depth` 层、内嵌总量 `--export-max-bytes`，默认 200/16/50 MB，0 不限制），按规范化路径去重并忽略 fragment，循环指向已内嵌页；未信任根 `data-export-follow-links="0"` 只导出当前页，`?__mirador=export` 仅可信非 safe 根返回渲染页；Markdown 复用服务端 comrak 渲染、worker 高亮与复制按钮，HTML 完整文档保留 head/body 脚本并按原行为在当前 Document 切换；静态子资源离线内嵌（CSS/`@import`/`url()`、经典/内联脚本、图片/srcset/picture），音视频保留绝对 URL；外链/缺失/超限降级绝对 URL，并在下载前按类别和数量弹出确认框，说明未内嵌的图片、样式资源、脚本、链接文档与音视频（超上限时注明大小或页数/深度原因，说明离线打开会缺失并建议改用导出离线包）；取消则不下载文件，确认后才继续导出；不透明 `#pN`/`#pN-anchor` hash 导航、后退与深链；无 JS 根正文可读 | feature 测试、Rust 单测、feature 测试；[复测文档](../../tests/fixtures/export/README.md) | ✅ 自动 |

## Q. 视觉系统

| ID | 功能 | 验收要点 | 测试映射 | 状态 |
|---|---|---|---|---|
| F-121 | Material 3 视觉系统与统一设计原型 | 全站统一 Material 3 风格与六套色板（默认潮蓝 `tide`，以及雾蓝灰 `fog`、苔绿 `moss`、暖陶 `clay`、暮紫 `dusk`、玫灰 `rose`），雾蓝灰基准种子色 `#5E6E82`：浅色 primary `#4F5F73`/primary-container `#DDE5F0`/background `#F8F9FB`/surface-container-lowest `#FFFFFF`，深色 primary `#B9C8DD`/primary-container `#37475A`/background `#121417`/surface-container-lowest `#0D0F12`，中性色为蓝灰冷灰，链接用深一档 primary 并保留下划线，每套色板的系统深色与手动深色逐项一致；错误保留语义红；不使用自定义品牌标与 favicon，首页入口使用 home 图标（ADR 0043）；手写 CSS + M3 token，跟随 Chromium 111 基线并保留现有外壳/TOC/滚动/操作顺序；顶栏与主岛 28px 圆角、40px 圆形图标按钮、tonal meta chips、按后缀/文件名区分的 40 个内嵌单色 Material Design Icons 文件类型图标 + 统一中性 `surface-container-highest` 圆角底块（`currentColor`，不按类型区分底色；未知回退 Material Symbols，文件夹用 folder 且共用底块）；统一按钮/菜单/搜索条/弹层/状态层与 ripple，正文标题 500 字重、表格横向分隔线与圆角容器；单一 Material 风格、六套色板与系统/浅色/深色三态；全站内嵌 Roboto（正体/斜体）与 Roboto Mono（中文系统回退），单文件 HTML 导出与离线包也内嵌两套字体（data URI）；全量 3,949 个 Material Symbols Rounded 可变字体离线内嵌，产品内不新增图标路由；支持 prefers-reduced-motion。设计评审原型已删除，现行视觉以生产实现与 ADR 0045 为准 | 单元/渲染/feature 测试、CSS 基线、导出字体断言、视觉截图；[复测文档](../../tests/fixtures/layout/README.md) | ✅ 自动 |

| F-122 | 超大文件轻量源码 | 超过 `--max-preview`（默认 20 MiB，0 不限）的 Markdown 点击直接输出源码页不渲染 Markdown；HTML 直接访问仍正常渲染（可信原文/未信任第二 origin），`?raw=1`/回退源码页轻量；图片/音视频保持原字节内联与媒体预览；所有源码/文本超限进入轻量模式：输出完整文本、保留 500 行分块与 `content-visibility`、复制和下载，关闭语法高亮（不加载 highlight.js/css、无语言 class、无 source 岛）、minimap（改用 scrollbar 岛）、页内查找与 `#L` 行锚点；页面含 `data-source-lite="1"` 与轻量模式提示；仅显式 `?download=1` 强制附件；压缩包条目同规则；搜索仍跳过超限正文 | 服务端单测、feature 测试；[复测文档](../../tests/fixtures/source/README.md) | ✅ 自动 |
| F-123 | 源码临时格式化 | 非轻量源码页提供「格式化/原文」切换；第一层内置 Web 提供者拆分声明与独立 Worker：core Prettier 覆盖 JSON/JSON5/JSONC、JS/JSX/MJS/CJS、TS/TSX、CSS/SCSS/Less、HTML/HTM/XHTML/XHT、Vue、Svelte、Markdown/MDX、YAML/YML、GraphQL/GQL、XML/XSD、INI/CFG/CONF、Properties/ENV/.editorconfig，`format-prettier-java` 覆盖 Java（固定 `prettier-plugin-java` 2.12.0 + tree-sitter WASM，`formatworker-java.js` 与 WASM 资产按需加载），JSON 用 `json-stringify` 逐层展开；第二层 PATH 探测只保留实测较快的实现（biome/biome-json 覆盖 JS/TS/JSX/TSX/JSON/JSONC/CSS/SCSS/Markdown/YAML/GraphQL，clang-format 覆盖 Java/C/C++ 等，另有 rustfmt/gofmt/ruff/shfmt/fish_indent/stylua/tombi；Black/Google Java Format/Taplo/ktfmt 因大文件性能差已移出内置探测，可由插件目录清单接入），命中时优先级 300 高于内置 Prettier 200；源码页渲染所有匹配候选链（`data-format-candidates`），点击后外部工具失败或超时自动继续下一候选，再回落内置 Prettier，全部失败才保留原文并提示；每个工具程序路径按“设置页配置的 `plugins.toml` `[formatter_paths]` 绝对路径（可执行才采用）→ PATH 同名命令”解析，两者都找不到则该工具不注册，最终回落内置 Prettier，内置不支持该类型时不显示入口；Shell（`.sh/.bash/.zsh/.fish`）、DTD（`.dtd`）与批处理（`.bat/.cmd`）无内置格式化器：没有可用提供者时源码页既不显示“格式化”按钮，也不显示“无内置格式化器/请安装 shfmt”等页面提示（支持矩阵保留在文档与设置页插件说明中），`.zsh`/DTD/BAT/CMD 无自动探测项，`.dtd` 按 XML 高亮但不可用 XML 格式化器；设置页插件与能力面板把核心能力/内容与预览/格式化器收为可折叠分组，每个系统工具插件卡片内提供可展开的路径配置（服务器绝对路径，未探测到的工具也显示不可用卡片并可配置），并显示“已生效/未生效”状态与生效路径（配置路径或 PATH 探测结果及来源），仅允许白名单工具和绝对路径，随“保存并重启”生效；不随包附带原生格式化器或插件目录；夹具覆盖 `tests/fixtures/source/root/format/` 全部语言（含 `Sample.java`、`schema.xsd`、`legacy.dtd`、`script.bat`、`helper.cmd`），不写回文件，格式化后重建行号与高亮，退出恢复原文；大格式化结果使用分块视图（content-visibility）避免逐行锚点与同步高亮阻塞，超时按文件大小放宽至 30 秒上限；点击后按钮立即进入活动态，统一 loading 卡片（全屏淡遮罩 + 居中状态卡 + `format` 场景，见 F-134）延迟 180ms 才显示，小文件快速完成不闪烁，超过阈值仍在处理时才出现；失败或超时保留原文并弹出 M3 失败弹窗（图标、标题“格式化未完成”、分类原因；按钮“确定” / “简单格式化”，不展示原始 stderr）；系统 rustfmt 按 edition 2024→2021 候选回退，tombi 强制 `TOMBI_OFFLINE=true` 离线；超过 `--max-preview` 的轻量模式不显示入口，语言不支持时不显示按钮；无 JS 时不显示 | 服务端单测、feature 测试；[复测文档](../../tests/fixtures/source/README.md) | ✅ 自动 |
| F-124 | 搜索目录优先与全文本扫描 | 顶栏搜索表单、搜索页表单和「继续搜索」链接携带当前目录 `dir`；结果按当前目录子树优先排序，同一范围内按文件夹名 → 文件 basename → 内容排序，其余目录同样规则；盘点仍分批，游标按阶段编码先扫当前目录再扫其余树并去重；`dir` 经路径校验，非法值忽略回到全局 | 服务端单测、feature 测试；[复测文档](../../tests/fixtures/search/README.md) | ✅ 自动 |
| F-125 | 媒体预览目录翻页 | 目录页打开媒体时收集当前目录所有 `data-media` 行（图片/视频/音频混合）按当前显示顺序组成列表；工具条显示上一项/下一项和 `n / total`，文件名在左侧弹性省略、上一项/下一项居中固定槽位、右侧操作独立对齐，切换媒体导致文件名或操作按钮变化时前后切换按钮位置不变（≤760px 改为分行布局）；PageUp/PageDown 切换，首尾禁用不循环；切换暂停旧音视频并重置图片缩放旋转；Markdown 单图预览保持单图；关闭焦点归还当前触发行 | feature 测试；[复测文档](../../tests/fixtures/media/README.md) | ✅ 自动 |
| F-126 | 设置页与重启 | 主服务启动时不绑定设置页端口也不提供 `/settings` 路由，主 origin 仍按普通文件路径处理；执行 `mirador settings-link <运行码>` 才按需启动独立设置进程，绑定设置页端口形成独立 origin（`--settings-port` 可持久化到当前 profile 的 `settings.toml`，默认主端口 +2 冲突顺延），该进程只提供 `/settings`、`/settings/lock` 与设置页内嵌资产、不暴露根目录文件，读取运行记录的当前生效配置快照，主进程退出、链接过期、新链接替换或保存并重启后退出；设置页响应带 `frame-ancestors 'none'`、`X-Frame-Options: DENY` 与 `Referrer-Policy: same-origin`；普通页面顶栏调色盘按钮右侧提供独立 `info` 实例信息按钮，点击弹出浮层只显示实例类型（`临时实例`/`持久实例`）、profile 名称（临时实例为「无（仅内存配置）」）与运行码，不显示根目录或服务器绝对路径，浮层与外观浮层互斥且支持外部点击/Esc 关闭；命令行 `mirador instances` 扫描在线实例并输出运行码、类型、配置标识、根目录、主地址、设置页地址与配置目录（非 TTY 保持 7 列完整 TSV、列顺序不变，设置页未启动列写作 `未启动（mirador settings-link <运行码>）`；`--json` 输出含完整路径、`settings_started`/`settings_origin`/`settings_link_command` 的 JSON 数组；TTY 宽终端列对齐、窄终端多行摘要，长路径中部截断为 `…` 并提示用 `--json`/重定向取完整值，未启动时给下一步命令；不改变实例发现/存活判定），`mirador settings-link <运行码>` 生成该实例的 10 分钟设置链接（持久实例写 profile 目录 `settings-link.toml`，临时实例写 `run/<运行码>.link.toml`；运行记录 `run/<运行码>.toml` 提供设置页 origin，不再支持 `--url`；找不到/连不上运行中实例时报错，再次生成替换旧链接）；有效期内链接可重复打开、刷新与多标签页使用，不自动删除链接文件；打开链接校验哈希与过期时间并 303 到干净的 `/settings?__mirador=settings`，发 HttpOnly/SameSite=Strict 进程内会话 Cookie；会话绑定当前链接哈希与链接过期时间，重新生成链接、链接过期、离开设置页（只注销当前会话）或服务重启后旧会话失效，无会话/过期链接返回带样式的明确失效提示；只有“保存并重启”成功后删除链接文件并清空会话，“保存”保留链接；保存/重启状态由服务端会话状态渲染，地址栏保持干净不使用 `saved=1`/`restarting=1`；保存成功提示渲染在实例信息卡上方；保存并重启时写入重启请求并立即返回干净的设置会话失效提示页，设置进程退出且旧链接不可用，不再在旧页面轮询；设置页为独立页面，只保留“设置”页头、实例信息卡、运行状态卡与设置表单（无全站顶栏/导航/搜索/主题）；顶部“实例信息”卡显示类型标签（临时实例/持久实例）、运行码、profile 名称与 profile 配置目录（临时实例不显示 Profile 与配置目录行），以及“共享配置”区的插件与格式化器路径、Trust 与安全级别路径两条单行截断文本与复制图标；根目录在表单“服务”分组中可编辑；运行状态卡始终显示实际绑定的端口与根目录，存在待重启差异时再显示“已保存待重启”区域及对应的根目录/端口行；表单用“监听范围”二选一（仅本机 127.0.0.1 / 对外开放 0.0.0.0，不暴露任意主机地址配置）并展示保存 host/port/port-tries/html-port/settings-port、safe、max-preview、no-search、trusted、security-level、导出上限/页数/深度、资源限制（压缩包/搜索/文件夹 zip/格式化）与 verbose 到目标 profile 的 `settings.toml`（端口字段以启动时实际绑定值（主端口回退、HTML/设置页自动分配）展示并作为保存基线：主端口回退值写入 profile，未改动的自动 HTML/设置页端口保存后仍保持 auto；根目录字段可编辑并写入 profile；Trust/安全级别加锁合并写入全局 `trust.toml` 对应根条目——更改根目录时按新根目录既有条目解析，同一次保存明确改动的字段才以表单值为准；插件开关与格式化路径经版本校验冲突检测写入全局 `plugins.toml`；各系统工具可手动填写服务器绝对路径或选择本机可执行文件上传到全局 `tools/`，TLS 可手动输入服务器绝对路径或文件上传到 profile `tls/`，同时提供时上传文件优先；临时实例不内联显示 profile 输入框，点击“保存”或“保存并重启”时弹出对话框要求填写合法且未占用的 profile 名称（可取消，客户端先校验格式并通过设置页会话 `check_profile` 预检重名/合法性，错误直接显示在对话框内且不改页面；服务端二次校验拒绝路径、保留名、非法字符与已存在 profile，并发撞名返回带 `data-open` 的设置页由脚本重开对话框并保留错误与待执行动作，不展开设置分组），把设置与 TLS 写入私有暂存目录再原子改名为 `instances/<名称>/` 并更新当前运行记录，TLS 路径改写为最终目录；权限不足或目录冲突时返回中文错误并清理暂存目录，启动时清理超时遗留暂存目录），前端校验覆盖整数/端口/大小/路径等字段：max-preview 与导出资源上限拆为数值输入 + B/K/M/G 单位选择，失焦显示行内错误，保存前执行整体校验并展开定位首个错误字段，校验未通过不打开确认弹窗；提供“保存”与“保存并重启”两个按钮：保存只落盘并更新设置页展示快照（不改变运行中 root 与监听端口）、保持当前会话并提示“设置已保存。”，运行状态卡区分当前运行的实际根目录/端口与已保存待重启的 profile 值，保存并重启触发受控重启；提交前预检监听地址解析、主端口/设置页端口/HTML 第二 origin 端口冲突与占用（当前进程自身端口跳过、端口 0 视为自动），校验根目录存在、为目录且可读，预检先于 TLS 写入与配置落盘，失败回显中文错误且不写配置；TLS 证书与私钥可手动填写服务器绝对路径（仅保存路径，不复制文件）或用文件选择器上传（multipart，保存到 profile `tls/cert.pem` 与 `tls/key.pem`，0600），重启前校验证书与私钥匹配；设置页只在当前已配置 TLS 时显示“移除 TLS 配置（改回 HTTP）”，勾选后禁用并忽略证书/私钥路径与上传字段，保存时清空路径并删除 profile 自管 `tls/` 下的 `cert.pem`/`key.pem`（外部路径文件保留）；已保存 TLS 配置与实际监听不一致时明确显示“当前监听：HTTP/HTTPS”和重启后切换提示；正常启动时显式命令行参数覆盖 profile 同名字段；主服务把显式覆盖字段写入运行记录，设置页展示当前生效值，被覆盖字段打上“命令行覆盖 · 原配置值/默认值”标记并显示顶部汇总提示（生效值与 profile 保存值或内置默认值相同则不标记，确认弹窗共用同一基线）；折叠分组摘要同步显示“已修改 N / 命令行覆盖 N”标记；整数输入使用文本 numeric 输入避免光标跳到头部；点击“保存”或“保存并重启”时弹出加宽二次确认弹窗，按设置页分组（服务、内容与预览、导出、资源限制、TLS 与诊断、插件与能力）只显示有改动的分组，每个分组标题带变更数量，组内每行两项、名称在上最终值在下、长路径按分隔符换行、可滚动；只列出最终写入 profile 的实际生效值（大小显示为 `20 MB` 等可读单位，下拉配置显示选项文案；不展示原值、来源或修改前后对照），取消不发请求；确认弹窗内提交走同源 `fetch`（`Accept: application/json`）：客户端先整体校验并定位首个错误字段；服务端最终校验失败（端口占用/冲突、根目录不存在或不可读、TLS 配置无效、profile 冲突、插件版本冲突、保存/重启失败等）返回 JSON 错误，错误就在当前确认弹窗内就地显示，保留表单值、待执行的保存/保存并重启动作与弹窗焦点，出错字段标记 `aria-invalid`、展开所在分组并提供「定位到字段」按钮聚焦该字段，不整页重渲染、不关闭旧窗再开新窗；成功返回 JSON 后按原语义跳转回干净设置页显示已保存，或触发受控重启并失效旧会话；无 JS 的原生 POST 降级仍由服务端返回带 `data-open-confirm`（profile 弹窗为 `data-open`）与表单值的页面重新打开同一弹窗并在弹窗内显示错误，不关闭弹窗也不在页面外层报错；确认保存把当前生效值全部写入 profile（含命令行覆盖与页面修改）并清除覆盖标记，根目录字段可编辑，`--root` 覆盖不锁定编辑并随保存写入 profile；只保存不切换当前运行根目录，保存并重启只以目标 profile 重新执行同一可执行文件（继承工作目录与环境变量，不重放旧命令行设置项），临时实例升格时使用新建名称；重启后旧会话失效，需重新运行 settings-link 启动新的按需设置进程；保存要求 CSRF 令牌与同源 Origin，拒绝无效值并回显错误；`MIRADOR_CONFIG_DIR` 隔离基础配置目录 | Rust 单测、feature 测试；[复测文档](../../tests/fixtures/settings/README.md) | ✅ 自动 |
| F-127 | 并行 feature 测试运行器 | `tests/run-feature.mjs` 默认按 CPU 启动最多 4 个隔离子进程并行运行模块，可 `--jobs N` 或 `MIRADOR_FEATURE_JOBS` 覆盖，输出按模块顺序缓冲并汇总 PASS/FAIL 与耗时；harness 使用独立临时配置目录、每页轮询 30ms；`tests/run-all.sh` 输出各阶段耗时；全量覆盖不缩减 | 本地运行器、CI | ✅ 自动 |
| F-128 | 插件宿主与格式化能力 | 引入 PluginHost/Context/Effect：插件声明 requires/provides，按依赖激活；激活通过 `Context` 注册可撤销贡献，失败整体回滚；内置插件声明与贡献注册拆分到 `src/plugins/`（core/markdown/source/highlight/search/media/archive/html/export），具体渲染/打包实现复用于核心模块，html 的 MIME/子资源判定与 media 类型识别归对应插件模块；目录排序、表头、文件类型图标、触屏行操作与文件夹 zip 属于基础目录功能留在内核，不列为插件；可选系统工具（rustfmt/gofmt/ruff/clang-format/shfmt/fish_indent/stylua/tombi/biome）与配置目录/可执行文件旁 `plugins/*.toml` 外部格式化插件（API v1，只读 stdin/stdout、无 shell、超时、输出上限、并发限制、隔离临时 cwd，不从被浏览根加载）；`/_format?__mirador=format` 服务端格式化系统语言，源码页仅在存在 provider 时显示格式化按钮（Prettier 继续走浏览器 Worker）；配置目录 `plugins.toml` 的 `[plugins]` 可关闭单个非核心插件（核心插件不可关闭并记诊断）；插件状态区分已启用/已禁用/缺少依赖/不可用/初始化失败，启用前执行依赖与可执行文件等检查，激活失败回滚；内置插件通过类型化端口注册贡献：archive/html/markdown/media/source 注册预览处理器（优先级 900/800/700/600/100），source 注册 HTML 源码动作与源码/minimap 岛，markdown 注册 TOC/代码条/行定位岛，media 注册媒体岛，export 注册导出动作与岛，ext-highlight 注册 highlight 服务与 CSS/JS 资产，ext-search-content 注册内容搜索服务，`server.rs` 只查询 `preview/action/island/asset/service` 等端口，不再按插件 id 硬编码；内置 `ext-highlight` 依赖 `ext.source`，源码/Markdown 高亮颜色由 highlight.css 自带浅/深色回退，只单向观察主题 `data-theme` 与系统偏好；内置 `ext-search-content` 关闭后基础搜索只匹配文件名；关闭 `ext-source`/`ext-markdown`/`ext-media`/`ext-archive`/`ext-export`/`ext-html` 分别回退原文件/隐藏对应入口；第一层 Prettier 提供者拆分为 `format-prettier` 与 `format-prettier-java` 两个独立内置插件及各自 Worker，XML 提供者同时覆盖 `.xsd`；Shell（`.sh/.bash/.zsh/.fish`）、DTD（`.dtd`）与批处理（`.bat/.cmd`）无内置格式化器：没有可用提供者时源码页不显示“格式化”按钮，也不显示缺失/安装提示（支持矩阵见 manual 与设置页插件说明），shfmt/fish_indent 系统工具卡片说明需本机安装并配置路径，`.zsh`/DTD/BAT/CMD 需通过插件目录清单接入；外部 manifest 的 `command` 支持相对清单目录路径（Windows 自动补 `.exe`）；格式化提供者按优先级选择（PATH 探测 300 > 内置 Prettier 200 > manifest 100）并形成运行时候选降级链（外部失败/超时继续下一候选，最后回落内置 Prettier，全部失败才保留原文），`--safe` 排除系统命令提供者后回落内置 Prettier；release/CI 保持单文件产物，不随包附带原生格式化器或插件目录；设置页“插件与能力”按核心能力/内容与预览/格式化器分组并支持折叠，核心项只读锁定，其余项用开关保存到 `plugins.toml`，各系统工具插件卡片内支持可展开的路径配置（`[formatter_paths]`，手动填写服务器绝对路径或上传本机可执行文件到全局 `tools/`，写入全局共享 `plugins.toml` 并带版本校验），未探测到的工具仍显示为不可用插件记录并可在卡片内配置路径，随“保存并重启”生效，显示状态原因、未探测工具计数与清单诊断；无标记 `/_format` 仍是普通文件路径 | Rust 单测、feature 测试；[复测文档](../../tests/fixtures/plugins/README.md) | ✅ 自动 |
| F-129 | 临时实例、共享 profile 与运行码 | 实例是一次运行，由运行码标识；不带 `--profile` 启动为临时实例，不创建 `instances/` 配置目录、`settings.toml`、`tls/` 或实例链接文件，host/port/root/安全级别等全部来自命令行参数、当前目录与代码默认值并写入运行记录的当前生效快照供按需设置进程读取；同一 root 可同时启动多个临时实例，互不拒绝。`--profile <名称>` 使用 `instances/<名称>/`，`--profile <路径>` 直接使用该目录（不存在时首次保存创建，已有 `settings.toml` 直接读取，传文件报错）；profile 是共享配置，多个实例可同时加载同一 profile，各自持有启动快照，互不加实例锁，保存 `settings.toml` 用文件锁与原子替换，重启后读取最新配置。基础配置目录的 `plugins.toml`（含上传工具 `tools/<command>-<内容哈希>`）、`trust.toml` 全局共享，Trust 按根目录加锁合并；设置页根目录可编辑并始终以 profile 为基准，改根只保存写入 profile、不切换当前运行 root，保存并重启只带 profile 并以新 root 生效（显式 `--root` 覆盖不锁定编辑，保存后清除），Trust/安全级别按新 root 的 `trust.toml` 既有条目解析并写入新根条目（同一次保存明确改动的字段才以表单值为准）。每次启动生成短运行码并持有 `run/locks/<运行码>.lock`，写入 `run/<运行码>.toml` 记录类型（`ephemeral`/`profile`）、可选 profile 与配置路径、PID、根目录、主 origin/实际主端口、实际 HTML 端口、设置页进程实际端口、当前生效配置快照与 Trust/安全级别、锁路径；设置页 origin 由按需设置进程写入，主服务本身不启动设置页端口；正常退出/受控重启删除运行文件与临时链接，异常退出由启动及运维命令按锁存活清理陈旧记录、临时 `.link.toml`/锁与 `.tmp`。普通页面顶栏调色盘按钮右侧提供独立 `info` 实例信息按钮，点击弹出浮层只显示实例类型（临时实例/持久实例）、profile 名称（临时实例为「无（仅内存配置）」）与运行码，不显示根目录或服务器绝对路径；`mirador instances` 输出运行码、类型、配置标识、根目录、主地址、设置页地址与配置目录（临时实例配置标识为“无（内存配置）”、配置目录为“—”，持久实例显示 profile 名与目录）：非 TTY 保持 7 列 TSV 与完整值，设置页未启动列写作 `未启动（mirador settings-link <运行码>）`；`--json` 输出含完整路径、`settings_started`/`settings_origin`/`settings_link_command` 的 JSON 数组；TTY 宽终端（≥120 列）列对齐、窄终端多行摘要，长路径中部截断为 `…` 并提示用 `--json`/重定向取完整值，未启动时给 `mirador settings-link <运行码>` 下一步；不改变实例发现/存活判定，`mirador settings-link <运行码>` 对两种实例生成 10 分钟内可重复打开的设置链接，会话与链接过期绑定，重新生成链接或“保存并重启”后旧链接与会话失效；Windows/Linux/macOS 使用同一套标准库文件锁与原子写入 | Rust 单测、feature 测试；[复测文档](../../tests/fixtures/settings/README.md) | ✅ 自动 |
| F-130 | 手机窄屏折叠不丢数据与触屏交互 | ≤900px 文档/源码页操作收进带“更多”文字的圆角菜单，右侧元数据收进同高同圆角的“信息”按钮/浮层，二者同处一行水平对齐；浮层内完整显示类型、大小、编码、行数、修改时间，桌面端空间不足时也可自动折叠；面包屑容器高度随换行自动增高，长路径不遮挡主岛；搜索页头在移动端左对齐；≤720px 目录列表保留大小/修改时间与排序入口、长文件名完整换行不截断、行操作显示文字标签，整行图标/元数据/空白区点击都触发文件名链接（行内操作与媒体行保持各自目标）；全局 `-webkit-tap-highlight-color: transparent` 去掉移动端矩形点击高亮，全部 hover 视觉收进 `@media (hover: hover)`，触摸后不残留 tooltip/悬停阴影；窄屏与 PC 同为固定外壳主岛内部滚动，无页面弹性回弹且滚动条内缩在岛内圆角内；移动端目录行按压保持整行圆角背景直到导航；≤900px 首帧前就按折叠单行头部渲染；文档/源码页所有宽度都不播整卡淡入，首帧直接显示内容；390/360/320px 无横向溢出；Chromium 111 基线通过；视觉截图与录屏见 `docs/testing/evidence/2026-12-20/mobile/` | feature 测试（directory/layout/search/source/media）；[复测文档](../../tests/fixtures/layout/README.md) | ✅ 自动 |
| F-134 | 统一耗时操作 loading | `web/src/ui/loading.ts` 统一遮罩 + `web/src/ui/loading-scenes.ts` 内联 SVG 场景：全屏轻 scrim + 居中紧凑状态卡（60px 场景圆底 + 正式简洁文案，可选真实进度/取消，`role=status`/`aria-live=polite`/`aria-atomic=true`），替换旧 spinner；仅现有耗时功能有专属动效：解压（进入压缩包/内嵌包，正在解压…）、格式化（正在格式化…，180ms 防闪）、搜索（正在搜索…）、预览导航（文档/源码/媒体/`?raw=1`，正在加载…，180ms 防闪）、导出（底部 dock，标题 `正在导出… N%` + `.loading-detail` 真实阶段，单文件/离线包/PNG 共用 export 场景，未知进度走 indeterminate）；目录导航、文件夹 zip 等无专属场景复用克制的通用三点加载态（zip 保留“正在压缩文件夹…”文案与取消/超时/失败流程），不设保存场景、不添加解释性 detail；场景 keyframes 仅 transform/opacity，无新网络请求、位图、canvas 或 rAF；`prefers-reduced-motion` 关闭全部动画与过渡、保留静态代表帧；`tone=error` 切同一卡片的静态 error 图标与 error 色标题（不自动消失、可关闭/Escape）；仅 zip 与错误态可取消，Escape 走 `ui/layers`；整页导航用 capture click/submit 拦截同源普通导航，排除下载、`download`/`data-zip`/`search-more` 等 JS 接管项、新 tab、修饰键/中键、外部链接、`#` 锚点；`data-loading` 覆盖文案、`data-loading="off"` 关闭、`data-loading-scene` 覆盖场景；`pageshow`/`pagehide` 清理（bfcache 返回与快照不留遮罩）、15s 兜底超时；无 JS 时仍为原生表单/链接，服务端不输出死遮罩；`@media print` 隐藏；不放宽 CSP；不改搜索匹配/表格/格式化内容算法 | feature 测试（layout/search/source/archives/export）；[复测文档](../../tests/fixtures/layout/README.md) | ✅ 自动 |
| F-135 | `.xhtml`/`.xht` 纳入 HTML 预览 | `.xhtml`/`.xht` 与 `.html`/`.htm` 同规则：trusted 根主 origin 原字节顶层返回 `application/xhtml+xml`（无外壳/sandbox/CSP，不强制 charset）；untrusted 根 302 到 HTML 第二 origin 只读静态镜像，按 `application/xhtml+xml` 返回原文、无 mirador CSP；`--safe` 只给源码、不启动第二 origin；`?raw=1` 仍是主 origin 源码页，源码页类型标签 XHTML 且「预览」指向 trusted 主 origin / untrusted 第二 origin；目录行有 `?raw=1` 源码入口；搜索命中链到 `?raw=1#L<n>`；`?view=1` 按普通 HTML 请求交接；`?download=1` 原字节附件；压缩包内 `.xhtml`/`.xht` 同规则；`.mf` 仍只走源码页，`.epub` 不做阅读器；不新增/放宽 CSP | 服务端单测、feature 测试（html/archives/source/plugins）；[复测文档](../../tests/fixtures/html/README.md) | ✅ 自动 |
| F-136 | Trust 模式压缩包软链接与包内硬链接 | Trusted && !safe 下按 Linux unzip/tar 常见语义解压链接：软链接保留原目标字节并跟随（相对/绝对/宿主目标均可，相对目标相对链接所在目录）；tar 硬链接仅指向包内已解压的普通文件（目标缺失、目录、非普通文件、包外路径或经软链接逃逸时跳过并计数；ZIP 无标准硬链接、7z reader 不暴露硬链接元数据）；FIFO/字符块设备/socket 两种策略都跳过计数；非 Trust 仍全部跳过并计入跳过提示；Trust 目录页显示实际处理的链接数及“链接可能指向压缩包以外的文件、只信任来源可靠的压缩包”提示，非 Trust 不显示该提示；解压缓存键含链接策略且两种策略不共享解压树；嵌套合并已进入各层的链接/跳过计数；后续条目不能穿过已物化软链接父路径写入（普通文件/目录整包拒绝、链接条目跳过计数，含大小写不敏感别名）；`--safe` 下压缩包仍不可见；软链接目标内的相对 Markdown 资源按虚拟 URL 解析（已知限制）；目录列表、嵌套压缩包、文件夹打包、HTML 第二 origin/Trusted 原文、Markdown 与返回定位不回归 | 服务端单测、集成测试、feature 测试、浏览器；[复测文档](../../tests/fixtures/archives/README.md) | ✅ 自动 |
| F-138 | 错误页返回上一页 | 404/400/405/403/413/500 等错误页沿用统一模板，在保留「返回首页」入口的同时新增「返回上一页」：Chromium 111+ 用 Navigation API `canGoBack` 判断是否有可回退历史（不支持时退回 `document.referrer` + `history.length` 启发式），有历史时 `history.back()` 回到真实上一页，首次直接打开等无可回退历史时 `location.replace` 回首页且不把错误页再压入历史（不产生往返）；链接 `href` 始终是首页 fallback，无 JS 可用；两个按钮键盘可聚焦、Enter 可触发，360–1440 不横向溢出、深浅色 token 跟随主题；「返回首页」始终直达首页；搜索关闭等复用 `error_page` 的路径同样生效 | feature 测试（layout/search/archives）；[复测文档](../../tests/fixtures/layout/README.md) | ✅ 自动 |
| F-139 | 目录/压缩包返回原行定位 | 目录页点击文件/文件夹/压缩包/包内条目时，在 `sessionStorage` 来源记录中按当前 pathname 保存行名与滚动位置（`mirador:dir-return` 为按目录的数组，TTL 10 分钟、最多 24 条）；返回该目录（浏览器返回/前进、bfcache `pageshow`、面包屑或其他返回入口）时只消费当前 pathname 的记录：恢复原滚动位置并短暂高亮原行（`.is-return` 约 2.2 秒；有滚动记录时按原偏移恢复，不额外改变滚动位置）；真实目录与压缩包虚拟目录、包内各嵌套层按完整 pathname 隔离互不串；从真实目录进入压缩包/包内目录/文件/嵌套压缩包再返回原真实目录时仍高亮原压缩包行；包内返回父虚拟目录同样定位；文件页面包屑返回目录的既有定位不回归；无 JS 时行链接与面包屑仍可正常导航；目录行新增 `data-name` 作为行键（文件行沿用 `data-file`） | feature 测试（directory/archives）；[复测文档](../../tests/fixtures/directory/README.md) | ✅ 自动 |
| F-140 | 空目录空态重设计（方向 A「安静留白」） | 空目录空态采用方向 A：专用 `.empty-icon` 圆底（图标几何居中，圆心偏差 ≤0.5px，桌面 72/36px、移动 64/30px）、正式简洁的五态文案与主/次操作——真正空目录按 deep/shallow/root 区分（标题“此目录为空”/“根目录为空”；浅层仅“返回上一级”，深层另给“返回首页”，根目录不渲染自链）；过滤后与安全模式只显示“N 项未显示”/“安全模式 · N 项未显示”徽标（安全模式说明当前仅显示允许访问的内容），不暴露隐藏/跳过规则、不把过滤后说成空；主操作 filled 胶囊、次操作文字按钮，移动端主操作整行 48px；压缩包内空目录沿用同一组件；保留 `data-empty-kind`/`filtered`/`root`/`state`/`action`；空态从主岛顶部开始排列（桌面 48px、移动 52px 顶部内边距，不再桌面垂直居中），与未信任/错误/搜索空态一致；1440/390/360/320、深浅色、无 JS 可用 | 服务端单测、feature 测试（directory/archives/layout）；[复测文档](../../tests/fixtures/directory/README.md) | ✅ 自动 |
| F-141 | 设置页配置项 `?` 说明 | 设置页每个配置条目的标题后提供 `?` 触发器与说明面板，覆盖服务 6、内容与预览 6、导出 3、资源限制 14、TLS 与诊断 3（配置 TLS 时含「移除 TLS 配置」1 项）以及「插件与能力」的全部插件卡片与系统工具路径字段；面板由服务端渲染（标题、含义、默认值、建议值；需要时再给边界或适用类型；无附注时不渲染空段落），文案正式简洁，不暴露实现细节、不使用示例式长文；字段下方不再重复铺说明，安全后果、上限规则、Profile 生效时机、工具回退顺序统一在 `?` 面板里维护，分组说明与弹窗提示取短句；触发器为真实 `button`，带 `aria-label`、`aria-haspopup="dialog"`、`aria-expanded`、`aria-controls`、`aria-describedby`，面板 `role="dialog"`、`aria-labelledby` 与「关闭说明」按钮；桌面（>720px）hover / 键盘 focus 打开贴在当前字段控件下方的浮层（下方空间不足翻到上方；不遮本字段控件、在视口内、360px 宽、内部可滚动），可移入面板，离开触发器/字段 170ms 后关闭；点击固定，再点/关闭按钮/Esc/外部点击/滚动/resize 关闭，Esc 或关闭按钮把焦点归还触发器，同一时刻只开一个；≤720px 点击在字段下方内联展开（不覆盖字段、不横向溢出、滚动不关闭）；无 JS 时隐藏触发器并内联显示全部说明文本；保留现有 `settings-path` 段落、校验、确认弹窗与保存行为；插件依赖既有 `.settings-help` 气泡保留，格式化器旧 `fmt-card-info` 提示统一为 `?` 面板（支持类型移入面板「适用」），新前端模块 `web/src/islands/settings-help.ts`、数据与渲染在 `src/server/settings_help.rs`；前端交互复用 `pushLayer` 管理 Esc/外部点击；Chromium 111 基线 | feature 测试（settings/plugins/limits）与浏览器几何/交互断言；[复测文档](../../tests/fixtures/settings/README.md) | ✅ 自动 |

## 变更规则

- 改变行为时先在这里找到对应 `F-xx`，更新“验收要点”和“测试映射”，再改代码。
- 新增/修改 `F-xx` 时，必须同步更新对应模块夹具的 `tests/fixtures/<module>/README.md`
  与自动测试 `tests/features/<module>.test.mjs`，并在本表“测试映射”列链接该模块夹具。
- 新功能追加编号，不重排已有编号；删除功能保留编号并标记 `deprecated`。
- 自动化套件数量/模块变化时同步 `tests/README.md`、`docs/testing/selftest.md` 与
  `tests/fixtures/README.md`。
