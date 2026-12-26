# AGENTS.md —— mirador 改动指南

给在这个仓库里干活的 agent。用户文档看 `README.md`；文档地图看
[`docs/README.md`](docs/README.md)，功能编号与验收口径看
[`docs/reference/features.md`](docs/reference/features.md)，浏览器/自动化测试流程看
[`docs/testing/agent-guide.md`](docs/testing/agent-guide.md)。

## 这是什么

`mirador` 是一个单文件、离线、零外部请求的只读目录/工作区浏览服务器：浏览目录、
预览 Markdown、查看源码与 HTML、搜索全文、浏览压缩包、预览媒体、导出静态内容；
Markdown 是一等渲染能力，而不是唯一主题。检测文件编码、Trust 拦截、CSP 与 HTML
第二 origin 属于同一条只读浏览主线。产物只有 `target/release/mirador`，运行时零
外部请求。

项目在 2026-12-19 从 `mdview` 更名为 `mirador`，不做旧名兼容。`CHANGELOG.md`、
`docs/releases/`、`docs/archive/` 与 ADR 正文保留决策当时的旧名和示例；现行代码、
测试与文档以 `mirador` 为准（配置目录 `mirador`、环境变量 `MIRADOR_*`、内部查询
标记 `__mirador`）。

```bash
npm --prefix web ci
npm --prefix web run typecheck
cargo build --release
bash tests/run-all.sh
```

`tests/run-all.sh` 包含 Rust 测试、fmt/clippy、文档链接检查、黑盒 HTTP、TTY Trust、
浏览器探针、性能预算与 artifact 冒烟；也可以按需单跑。

`build.rs` 默认在编译时执行 `web/` 的 esbuild 构建；没有 Node/npm 依赖时先
`npm --prefix web ci`。跨平台 musl 构建用
`npm --prefix web run build:web` + `MIRADOR_WEB_PREBUILT=web/dist`。

本机 `target/` 是本地副产物，不进交付物。体积基线、清理时机与命令见
[`docs/guides/build-hygiene.md`](docs/guides/build-hygiene.md)。

必须全绿：`cargo test`（含 32 golden 语料）、全部 16 个模块 feature 验收
（HTTP + headless Chrome）、11 项 pty 信任测试、4 项源码页性能预算；具体计数
以 `docs/testing/selftest.md` 的最近一次全量记录为准，不在这里重复维护。

## 协作流程

### 文案与前端原型的强制审核（硬门禁）

- **凡是界面文案**（新增、改写、删除、统一措辞等，含页面、弹窗、按钮、提示与 CLI/TTY 文案）都属于文案改动：必须使用产品语言，短句、主动语态、少术语；同一事实只说一次，不堆叠重复说明，不铺解释性长段。改文案前，先提交逐项清单（位置、原文、新文或删除项）交用户审核；审核通过前不得落代码。
- **凡是新增页面，或改动页面组件**（布局、区块、控件、交互、样式等前端内容）都属于前端改动：动手前必须先生成原型图（含关键状态）交用户审核；审核通过前不得继续开发。不得用最终实现后的截图代替原型审核。
- 两项同时触发时，先交原型图和文案清单，经用户确认后再改代码；用户只反馈方案或原型时，继续改方案或原型，不改代码。
- 主站页面文案还必须：同一屏不重复说明，不堆砌技术术语（必要的术语用通俗说法），不出现设置页或设置链接的命令行，不使用口语化表达。

### 交互式开发节奏（每轮开发必须遵守）

1. **先确认方案**：收到开发点后，先用整体方案、改动范围和验证方式回复用户，不改代码；用户明确允许后再继续。用户不满意就修改方案，直到确认。
2. **局部验证并交付预览**：实现完成后只跑与本轮改动直接相关的测试；没有对应测试时先构建并启动服务，用浏览器让用户看到实际效果。能启动才交付预览，启动不了先修复。预览阶段不跑全量测试。
3. **用户确认后再全量测试**：等用户明确表示对效果满意后，才更新必要断言/夹具/报告/证据并运行 `tests/run-all.sh` 全量验收。
4. **全量后自动截图验收并出报告（必须）**：`tests/run-all.sh` 全绿后，必须自己用真实浏览器/自动化脚本对本次改动做截图对比验证；截图无法体现交互过程或动画时录制动图（GIF）。证据放 `docs/testing/evidence/<YYYY-MM-DD>/`，按 `docs/testing/reports/TEMPLATE.md` 写验收报告放到 `docs/testing/reports/` 并登记 `docs/testing/reports/README.md`。功能/fix 改动不再允许省略这一步；只有纯文档改动可只更新 `docs/testing/selftest.md`。

1. **需求先建 Issue**：写清目标、范围与验收标准；Issue 是需求的唯一入口。
2. **从 main 拉分支**：分支名用 `feat/…`、`fix/…`、`docs/…`、`chore/…` 或
   `release/…`；不在 main 上直接开发。
3. **feature/fix 配模块夹具与模块测试**：功能或修复完成前必须交付：
   - 模块夹具：`tests/fixtures/<module>/README.md` 与 `root/`；夹具按功能/模块拆分
     （`markdown`/`directory`/`search`/`source`/`encoding`/`layout`/`navigation`/`html`/
     `archives`/`media`/`export`/`security`/`baseline`），不要用日期、版本号或 Issue
     命名；`root/` 必须能直接作为 `--root` 启动；
   - 模块自动测试：`tests/features/<module>.test.mjs`，覆盖该功能的真实 HTTP 与
     headless Chrome 断言；运行 `node tests/run-feature.mjs <module>`。新模块同时更新
     `tests/fixtures/README.md`；
   - 全量验收后按上一步必须完成浏览器截图/动图对比，并按
     `docs/testing/reports/TEMPLATE.md` 在 `docs/testing/reports/` 写报告、在
     `docs/testing/reports/README.md` 登记；截图放 `docs/testing/evidence/<YYYY-MM-DD>/`，
     截图体现不出的交互/动画放 GIF；
   - PR 描述、受影响 `F-xx` 的测试映射与夹具 README 互相链接；`docs/testing/selftest.md`
     只记录最近一次全量结果。纯文档改动可以只更新 `docs/testing/selftest.md`。
4. **PR 关联 Issue**：PR 描述写 `Closes #N`；CI 全绿、required checks 通过后合并。
   main 由 ruleset 保护：必须 PR、禁 force push/删除、禁止直接 push；审批数为 0
   （单人维护者可自我合并）；合并方式固定 **squash**，main 保持线性。
5. **CI 只在 PR 跑**：`ci.yml` 只监听 `pull_request`（可手动 `workflow_dispatch`）；
   main 合并后不再重复跑测试/构建；tag 的 Release workflow 负责 4 个 artifact。
6. **不直接推 main、不打 tag、不发 Release**：除非用户明确要求。
7. **发布节奏按需批量**：累计一组 feature/fix 后发 release PR，更新版本号、
   `CHANGELOG.md` 与 `docs/releases/<tag>.md`；合并后打 annotated tag；Release
   workflow 读取 notes 文件并核对 `SHA256SUMS`。不是每个 PR 都发版。
8. **紧急修复**也走 PR；直接推 main 或改历史必须得到用户明确授权。

## Agent skills

### Issue tracker

GitHub Issues in this repo. See `docs/agents/issue-tracker.md`.

### Triage labels

Five canonical roles: `needs-triage` / `needs-info` / `ready-for-agent` /
`ready-for-human` / `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: root `GLOSSARY.md` + `docs/architecture/adr/`. See
`docs/agents/domain.md`.

## 规格来源

按优先级读：

1. [`docs/architecture/overview.md`](docs/architecture/overview.md) 与
   [`docs/architecture/adr/README.md`](docs/architecture/adr/README.md)：当前架构与
   现行 ADR 索引。与当前实现不一致的历史 ADR 已删除，编号不复用。
2. 现行 ADR：`0040`（comrak 语义基准与扩展集）、`0006`（裸 HTML 透传与 Trust/CSP）、
   `0009`（搜索与同源表单）、`0035`（大源码分块与 Worker）、`0020`（全站导航分层
   预载）、`0014`（搜索行定位）、`0016`（压缩包）、`0017`（内部 URL 标记）、
   `0018`（Markdown 扩展名）、`0019`（编码检测）、`0025`（HTML 第二 origin）、
   `0034`（顶栏文件名 + 缝隙面包屑 + 主岛功能区）、`0029`/`0036`（固定主岛与宽屏
   布局）、`0038`（资源按需加载）、`0041`（媒体预览）、`0043`/`0045`（home 入口与
   Material 3 视觉系统）、`0044`（超大文件轻量源码）、`0046`（Chromium 111 基线）、
   `0047`（设置页与重启）、`0048`（临时源码格式化）、`0049`（插件能力模型）、
   `0052`（`.xhtml`/`.xht` 纳入 HTML 预览）、`0055`（运行单元模型、`run`/`--from`、
   两层设置页与端口规则）。
3. `docs/research/comrak-vs-markdown-it.md`：P0 差分证据；历史重写计划与旧实现归档在
   `docs/archive/`。

**不要“顺手修”记录在案的取舍。** 典型：`www.` 链接化、字面 `%xx` 文件名
不可达。它们都有 ADR/测试钉着。

## 代码地图

| 文件 | 职责 |
|------|------|
| `src/main.rs` / `src/lib.rs` | 二进制入口；`lib.rs` 暴露模块给集成测试 |
| `src/cli.rs` | clap 参数与大小解析 |
| `src/trust.rs` | Trust 配置读写、flag/存储/询问优先级 |
| `src/server.rs` | axum 路由、`PageHead` 页头构建器、目录索引、分层全站导航 JSON、源码页/大源码分块、搜索、下载、CSP、token、缓存 |
| `src/encoding.rs` | BOM/UTF-8/UTF-16 启发式/chardetng 检测、UTF-32 拒绝、UTF-8 解码与编码标签 |
| `src/render.rs` | comrak 配置 + 自定义 formatter（链接/图片/表格/删除线）+ URL 重写 |
| `src/assets.rs` | 内嵌 vendor 资产与 `OUT_DIR` 的 `app.js`/`app.css` |
| `src/plugin.rs` | 插件宿主/Context/Effect、类型化端口、FormatProvider 与系统工具/manifest 插件探测执行 |
| `src/plugins/` | 内置插件声明与贡献注册；`format/` 拆分 Prettier core 与 Java 提供者 |
| `src/settings.rs` / `src/settings_link.rs` / `src/instance.rs` | 运行单元配置读写、全局配置路径、设置页一次性链接/会话、运行锁/注册表/`instances` 运维；`web/src/format/` 为分提供者 Worker |
| `src/fsutil.rs` | 配置文件私有写（Unix 0600）、原子写 temp+rename+回退、文件锁（阻塞/立即/400×5ms 重试）helper |
| `src/archive.rs` | 压缩包检测、ZIP/tar 家族/7z 解压、路径/编码/上限、临时缓存与淘汰 |
| `build.rs` | 编译时执行 web 构建；支持 `MIRADOR_WEB_PREBUILT` |
| `web/src/` | TypeScript/Preact 岛屿源码与应用 CSS |
| `web/build.mjs` | esbuild 单入口 `app.ts` → `app.js` + `app.css` |
| `assets/` | VS Code CSS、highlight.js bundle |
| `tools/build-assets/` | 重建 highlight.js bundle |
| `tools/spike/` | P0 差分探针（不参与构建） |
| `scripts/git-hooks/` | 本地 git hooks：post-merge 在 `target/debug` 超阈值时清理 |

## 硬约束

1. **单文件、零外部请求**：所有 CSS/JS/图片资产 `include_str!`/`include_bytes!`
   进二进制；页面不得出现外部 `<link>`/`<script src>`。
2. **安全边界是自定义层，不能交给 comrak**：
   - 链接/图片一律过 `is_safe_link`；拒绝 `javascript:`/`vbscript:`/`file:`/
     非法 `data:`/`vscode:`；`data:image/*;…` 是唯一放行例外；
   - 裸 HTML 虽然透传，但 CSP 的 `script-src` 只信任 per-response nonce，
     不得加 `'self'` 或 `'unsafe-inline'`；只有高亮 Worker 使用
     `worker-src 'self'`，不要改成 `blob:` 或放宽 `script-src`；
   - 未信任目录的一次性令牌绑定路径、60 秒、消费一次；
   - 路径必须 canonicalize 后检查 `starts_with(root)`；拒绝 NUL/反斜杠。
3. **URL 管线只有 `rewrite_target` 一条路**：切 `?`/`#` → 解码两次 → 相对解析 →
   编码一次 → 根相对。链接与图片共用；不要在别处再实现一份。
4. **渲染缓存**以 canonical `path` 为表键，并校验 `(rel, mtime, size)`；改动渲染器后确认
   `render_cache_invalidates_on_mtime_and_size` 仍绿。
5. **服务端不生成高亮 HTML**：只输出 `language-…` 类名，highlight.js 在浏览器执行；
   语言条、复制按钮、TOC 由 `web/src/` 的 island 运行时生成，服务端 Markdown 输出
   不得为了排版自行改写标题内容；标题 id 与锚点由 comrak 生成。

   外壳布局约束：`.app` 不设最大宽度、只保留 16px 外边距，顶栏与主岛铺满视口；
   顶栏 sticky `top:12`；正文始终是主网格。**≥1280px** 的 Markdown 页：主岛左边缘
   保持贴外壳左侧，右边缘只向左让出“TOC 岛宽度 + 32px”，TOC 岛
   `clamp(160px, 13vw, 240px)` 作为右侧独立面板、与顶栏右边缘对齐；两块面板之间
   露出 32px 页面底色，正文在主岛内居中、行宽最大 1200px，主岛/面包屑/工具栏/
   TOC 位置不因正文居中而移动；`.no-toc` 恢复单列。
   面包屑与主岛左边缘对齐。**1100–1279px** 使用 24px TOC
   细轨，悬停刻度显示单条标题浮层，点击顶部按钮展开大纲；**<1100px** 单列并回到
   正文顶部内联目录（≤900 为移动布局）。搜索页页头与结果限宽到
   `--read-width + 32px + TOC 宽度` 并居中。常驻 TOC 岛的“回到顶部”在岛内；
   细轨模式全局回顶按钮右移 46px，其他宽度保持右下。TOC 岛挂载时只播放约 240ms
   的 `toc-island-in` 淡入，两列轨道首帧就存在。阅读行最大 1200px。
   全宽度固定顶栏与主岛：`.content-card` 作为滚动容器，页面 body 不滚动（窄屏同样使用主岛内部滚动与 `overscroll-behavior-y: none`）。
   顶栏最左是 home 首页图标与导航、居中文件名、全局搜索与主题；不使用自定义品牌标与 favicon；面包屑左对齐放在顶栏与主岛之间
   的缝隙，长路径换行时缝隙自然增高。文件信息右对齐、操作左对齐，固定在主岛顶部
   sticky 栏；窄屏先收「更多」再隐藏文件信息。目录页列表限宽 1100px 居中，文件
   预览页铺满且首帧直接显示，不做整卡淡入。顶栏、主岛、TOC 岛间距统一 32px。
   TOC 岛与主岛同高，目录列表在岛内滚动；**≤900px** 保留移动布局但不再切回整页滚动。
   全站导航是默认收起的浮层（桌面浮岛 / 移动抽屉），不占用正文列。改布局后跑浏览器探针。
6. **目录 `rel` 带尾斜杠**：`list_dir` 入口会 `trim_end_matches('/')`；新增目录页逻辑
   注意不要拼出 `//` 或把 `/sub/` 的上级算成 `/sub/`。
7. **搜索范围**：文件名覆盖所有文件；正文只扫 Markdown 文档（`.md`/`.markdown`）
   与文本文件，跳过隐藏目录、`SKIP_DIRS` 与超 `--max-preview` 的文件；结果按文件分组。
   搜索必须分批：每批最多 2000 个文件/约 1.2 秒、40 组、200 条、单文件 5 条；用
   `cursor` 续扫，结果底部「继续搜索」；有 JS 时追加，无 JS 时下一页。不要恢复
   一次遍历完整 root 再返回。
8. **大文本源码页全文分块**：>256 KB 且 >500 行才按 500 行分块（1 MB/11 行这类
   文件保持单块，不显示「文件较大」提示），仍由服务端输出全文，用 CSS
   `content-visibility: auto` 跳过离屏布局与绘制；行锚点与语法高亮由
   `web/src/islands/source.ts` 按可见块懒加载。高亮必须每轮空闲只处理一个块，
   排队前/出队时检查是否仍在视口附近，快速滚过时跳过；不要把多个可见块在一次
   同步循环里全部 `highlightElement`。单块文本 >256K 字符交给
   `web/src/worker-highlight.ts` 的 Worker（3 秒超时，超时/出错回落纯文本），
   不要在主线程高亮大块，也不要重新加 `blob:` worker。`content-visibility` 必须放在
   `@supports (contain-intrinsic-width: none) and (contain-intrinsic-height: 1px)`
   里（长属性 95/98 才支持，86–97 要回退全量渲染）；`replaceChildren` 要有
   `textContent` + `appendChild` 回退。不要恢复服务端截断、`?text=1`
   文本通道、`connect-src` 或 highlightAuto；无 JS 必须仍能读全文。
9. **岛屿边界**：19 个岛（appearance/nav/search/islandhead/filetools/dirzip/dirrows/more/totop/toc/linetarget/code/media/source/minimap/scrollbar/archive/settings/export，以 `web/src/islands.ts` 为准；`archive` 只挂在加密压缩包密码弹窗页，由正文 `data-archive-unlock` 触发）
   由 `body[data-islands]` 清单控制；岛只接管自己的控制区，服务端 HTML 是权威。
   新增交互先判断是否能归入现有岛，不要回到一个全局 DOMContentLoaded 初始化器。
10. **全站导航（分层预载）**：`/_nav?__mirador=nav` 只预载根 + 三层目录；第 3 层目录是
    占位，展开未加载目录请求 `/_nav?__mirador=nav&dir=<相对路径>`，每次只取一层；带
    `active=<当前路径>` 时额外返回祖先链脊柱，深页一次定位。客户端在本页缓存已加载
    子树、合并同一目录的在途请求；桌面端悬停约 150ms 预热下一层。页面空闲预取只取
    三层 + 脊柱，不跨页缓存。`dir` 必须是根内真实目录：拒绝 `..`、绝对路径、反斜杠与
    NUL，逐段拒绝隐藏目录/`SKIP_DIRS`，canonicalize 后必须 `starts_with(root)`。不要
    恢复整树递归或全量预取。目录行只展开、文件行才导航；每次加载默认收起，展开状态
    才存 localStorage。导航不挤压正文。读不了的目录/条目跳过并返回 `partial: true`，
    只有根目录本身不可读才 500。不要恢复“当前目录侧栏”或“目录/文件”分组文字。
11. **HTML 文件（Trust 门控，含 `.xhtml`/`.xht`）**：`trusted` 根下 `/x.html` 直接以
    原字节 `text/html` 顶层返回，`.xhtml`/`.xht` 以 `application/xhtml+xml` 顶层返回；
    无 mirador 外壳、无 sandbox、无 CSP——这是 Python 版/静态服务器的行为，脚本、
    localStorage、同源 fetch、下载与顶层链接都正常。`untrusted` 根下 `/x.html` 与
    `.xhtml`/`.xht` **302 到 HTML 第二 origin**（见 12），不再套沙箱外壳。`?raw=1`
    始终是主 origin 的源码页；`?view=1` 不再有独立语义，按普通 HTML 请求交接；
    `--safe` 只给源码。Trusted raw 是顶层同源，脚本能读站点数据；不要让未信任根在
    主 origin 直出原文，也不要把 Markdown 的一次性令牌扩展成 HTML/XHTML raw。
12. **HTML 第二 origin**：未信任根的独立 HTML 由第二个监听端口承载，主 origin
    只做 302。第二 origin 是**只读静态镜像**：整个 root 按真实 MIME 返回，只
    允许 GET/HEAD；不挂 mirador 外壳、导航、搜索、`__mirador` 内部路由与内嵌资产；
    目录请求 404；HTML 原文不套 mirador CSP，SVG 仍带现有 sandbox CSP，其他文件
    也不套 mirador CSP。
    端口默认实际主端口 + 1，可用 `--html-port` 覆盖；冲突时启动/重启直接报错并提示
    换端口，不顺延；只在未信任且非 safe 时检查。第二 origin 的路径仍走
    `resolve_path` 的 canonicalize + `starts_with(root)`。第二 origin 暴露整个
    root（含隐藏文件与 `.git`），和静态服务器一致；不要在含机密的根里运行未信任
    HTML。端口是 origin 边界，不是 cookie 边界；反向代理要单独暴露第二端口。
    `--safe` 与 trusted 根不启动第二 origin。
13. **HTML 子资源**：主 origin 的相对 CSS/JS/JSON 按 `Sec-Fetch-Dest`（退化看
    `Accept`）返回原字节与真实 MIME；无 `Sec-Fetch-*` 时，`Accept: */*` + 子资源
    扩展名（`js/mjs/cjs/css/json/map/webmanifest/xml`）也判为子资源；直接导航仍是
    源码页。`--max-preview` 只用于轻量源码阈值，不强制下载，也不限制子资源。第二 origin 是纯静态镜像，
    所有文件都按扩展名返回真实 MIME（`.xhtml`/`.xht` 为 `application/xhtml+xml`）。
    HTML/XHTML 内容命中在搜索里必须链到 `?raw=1#L<n>`。
14. **SVG 直开**：`image/svg+xml` 响应必须带
    `Content-Security-Policy: sandbox allow-top-navigation-by-user-activation`；
    `<img>` 内嵌不受影响。
15. **压缩包虚拟路径**：`/a.zip/docs/x.md`；真实目录优先；第一个真实压缩包段是最外层
    容器（第 1 层），按需逐层进入嵌套压缩包：`/outer.zip/inner.zip/docs/x.md`，每层只在
    被请求到时才解压，不自动递归整棵树。`--archive-max-depth` / `archive_max_depth`
    （默认 2，最外层算第 1 层，可配 1–5；设置页同一字段）决定最多展开几层：到达上限的
    目录页显示“最深嵌套层（N 层）”提示，更深层压缩包按普通文件内联/下载，`/…/deep.zip/`
    与更深路径 404。支持 ZIP 容器（`.zip`/`.jar`/`.epub`/`.cbz` 等
    自然归档扩展名）、tar 家族（`.tar`/`.tar.gz`/`.tar.bz2`/`.tar.xz`）与 `.7z`；
    `.tar.zst`/RAR/单文件压缩流/Office 容器不在范围，按普通文件下载。压缩包检测发生
    在预览处理之前；包内条目遵循 `--max-preview` 轻量源码规则（Markdown 直接轻量源码、HTML 正常渲染/源码轻量）。
    压缩包虚拟目录与真实目录一样支持文件夹行打包下载（`?download=zip`/`prepare=1`/token，仅
    `trusted && !safe`），从已解压缓存子树打包；嵌套目录同理。
16. **压缩包解压缓存**：进程私有 0700 临时根；按 (路径, mtime, size) 复用；
    默认上限 200 MB / 解压 1 GB / 2 万条 / 单条 100 MB / 缓存 4 GB（F-132：可用
    `--archive-*` / 设置页「资源限制」调整，必须 >0，0 不表示不限制）；拒绝多卷、绝对路径、
    `..`、重复路径；链接条目按 `LinkPolicy` 处理（F-136，ADR 0053）：非 Trust 下软链接、
    硬链接、字符/块设备、FIFO、socket 等不支持的条目安全跳过并统计提示，不拒整包、
    绝不写出/跟随；`Trusted && !safe` 下按 Linux unzip/tar 语义解压软链接（相对/绝对/
    宿主目标均可，访问时跟随）与 tar 包内已有普通文件的硬链接，设备/FIFO/socket 与
    无法解析的链接仍跳过计数（7z 按 Unix `st_mode` 属性识别）。解压缓存键包含链接策略与密码指纹，
    不同策略/密码作用域不共享解压树；Trust 目录页必须提示软链接可指向宿主路径的代价。**每层独立套用
    同一预算与安全规则**，层级缓存键是解压后的真实路径 + mtime + size，并与外层共用
    LRU/总量限额；祖先解压树的 `Arc<Extracted>` 在整次请求期间保持存活，避免驱逐删掉正在
    读取的父目录。嵌套目录页的跳过提示合并已进入各层的计数。新增格式沿用同一上限；`.tar.xz` 必须用
    `XzReader::new_mem_limit` 限制 128 MiB 解码器内存，不要为 `.tar.zst` 引入第二套
    zstd 解码器。`--safe` 下压缩包不可见（嵌套链路同样 404）。不要恢复“把临时目录直接暴露成站点路径”
    或“每次请求重新解压”。
    **加密 ZIP/7z（F-137）**：进入加密包先弹出密码框（服务端 `<dialog open>` + `archive` 岛升级为模态），
    密码只经 POST 体提交到 `/_archive?__mirador=archive`，绝不进入 URL、日志、profile、设置或 Cookie；
    Cookie `mirador_archive_unlock` 只保存不透明会话 id（HttpOnly/SameSite=Lax），密码只存在
    `ArchiveUnlocks` 进程内存会话（`Zeroizing`，撤销/过期即释放）与 SHA-256 指纹缓存键中。每次进入/刷新
    （`Cache-Control: max-age=0`/`no-cache`、`Pragma: no-cache` 或没有同包 Referer）都撤销会话并从最外层重问；
    同包站内链接、图片/样式等子资源、下载/文件夹打包和解锁后的首个请求（一次性 entry pass，含原生表单 303
    与第二 origin 交接）沿用会话。嵌套加密层逐层分别询问；错误密码只在弹窗内明确提示并保持弹窗打开，
    不显示任何条目名/正文；部分加密 ZIP 解锁前连明文条目也不可见；多卷/损坏包报格式或损坏错误，不误报
    密码错误；`--safe` 下压缩包与 `/_archive` 均 404。ZIP AES 用 `zip` 的 `aes-crypto` 特性、7z 用
    `sevenz-rust2` 的 AES-256，不要手写加密/解密算法或换库重实现。
17. 文档与提交信息用中文，提交前缀 `feat:` / `fix:` / `docs:` / `refactor:` /
    `style:` / `test:`。
18. **内部 URL 必须带标记**：`/search?__mirador=search`、`/settings?__mirador=settings`、
    `/_format?__mirador=format`、`/_nav?__mirador=nav`、`/_archive?__mirador=archive`、`/_assets/<name>?__mirador=asset`。不带标记的同路径是普通文件路径：真实文件/
    目录优先，缺失即 404；不要给这些路径加回内部回退或“保留命名空间”。搜索表单
    用隐藏字段 `__mirador=search`，因为 GET 表单会替换 action 的查询串。
19. **Markdown 文档只含 `.md`/`.markdown`**：两者渲染并进入 Doc 内容搜索；
    `.mdx` 是源码/MDX，不按 comrak 渲染。
20. **目录始终列目录**：不自动寻找 `index.html`/`index.htm`；文件路径带尾斜杠
    （字面或 `%2f`）返回 404，目录缺尾斜杠仍是 301。
21. **文件编码检测**：BOM → 无 BOM UTF-16 启发式 → UTF-8 校验 → chardetng；只作用于
    mirador 生成的预览/搜索。HTML/XHTML 原文不转码、不强制 charset；非 HTML
    文本的 raw/下载 charset 用检测值，UTF-32 按二进制下载；不做手动编码覆盖。
    无 BOM 中文 UTF-16 可能识别失败，检测标签必须如实写“检测编码”。
22. **`.xhtml`/`.xht` 与 HTML 同规则，`.mf` 仍是文本源码页**：`.xhtml`/`.xht` 与
    `.html`/`.htm` 共用 Trust 门控、第二 origin、源码预览入口、`?raw=1` 与搜索行
    链接（trusted 主 origin 原字节 `application/xhtml+xml`；untrusted 302 到 HTML
    第二 origin 静态镜像；`--safe` 只给源码；压缩包内同样适用）。`.mf`（JAR 清单）
    只进源码页，不要加进 `is_html_path`；不要把 `.epub` 做成阅读器，也不执行
    `.jar`/`.apk`。
23. **CSS 基线是 Chromium 111 + Material 3 单一风格**：`web/src/styles/` 与
    `assets/*.css` 允许 111 以内语法（`color-mix()`、`@container`、`:has()`、`dvh`、
    `overflow: clip` 等）；不得裸用高于 111 的 `light-dark()`、`text-wrap`、`subgrid`、
    `@starting-style`、`@scope`、完整 CSS 嵌套、`field-sizing`、`anchor positioning`、
    `interpolate-size`、`@view-transition` 等，必须按需 `@supports`/特性检测并留回退。
    CSS 构建 target 固定 `chrome111`（`web/build.mjs`、`tools/build-assets`），JS/CSS
    静态检查分别是 `node tests/check-css-baseline.mjs` 与 `node tests/check-js-baseline.mjs`
    （已接入 `run-all.sh`）。只有一套 Material 3 风格，提供六套色板：默认潮蓝 `tide`，
    以及雾蓝灰 `fog`（低饱和 `#5E6E82` 种子）、苔绿 `moss`、暖陶 `clay`、暮紫 `dusk`、
    玫灰 `rose`；每套色板都保持 `prefers-color-scheme` 与 `[data-theme="dark"]` 两份深色
    逐项一致；深色只在 `@media screen` 生效，
    打印/导出回落到浅色 token；`color-mix()` 派生 token 放在 `@supports` 中，静态 rgba
    旧值保留给低于 111 的内核，`dvh` 前保留 `vh`。不再有 `data-style` /
    `data-style="classic"` / `mirador-style`。半透明层次用
    `--topbar-bg`/`--surface-translucent`/`--accent-wash`/`--hover`。
    详见 [ADR 0046](docs/architecture/adr/0046-browser-baseline-chromium-111.md) 与
    [ADR 0045](docs/architecture/adr/0045-unified-material-3-language.md)。

24. **资源加载与压缩**：highlight.js/highlight.css 只在源码页与含 `<pre>` 的文档
    加载，无代码页面不加载；响应由 tower-http 默认谓词走 gzip/br（>32 字节且非图片/gRPC/SSE，
    二进制不另排除）并保留 `Vary: accept-encoding`；vendor CSS 在构建时 minify 但保持独立文件；旧侧栏/
    三列外壳的 CSS 已删除，不要恢复。见 ADR 0038。

25. **字体与图标**：Roboto（正体/斜体）与 Roboto Mono 拉丁子集在 `assets/fonts/`，
    全量 Material Symbols Rounded 可变字体（约 5.2 MB，3,949 个名称）也在
    `assets/fonts/`，全部由 `src/assets.rs` 嵌入并计入 `asset_version()`；内部资产
    URL 必须带 `?__mirador=asset&v=<hash>`，字体返回 `font/woff2`；`app.css` 的
    `@font-face` 用 `__MIRADOR_ASSET_VERSION__` 占位符，由 `assets::app_css()` 注入
    版本（源码用 `https://mirador.invalid` 占位主机避免 esbuild 尝试打包字体）。
    常用图标另用 `material-symbols-rounded-ui.woff2` 子集（由
    `tools/build-assets/subset-material-symbols.py` 生成，覆盖 `app.css` 的 UI
    `data-icon` 列表与 `meta-chip`），Roboto 正体/斜体、Roboto Mono 与图标子集都在
    页面 `<head>` 预载，首页加载时一次取齐；新增图标名时同步重新生成子集并更新
    `app.css` 选择器，未收录名称回退全量字体。
    界面图标统一用 `.icon.material-symbols-rounded[data-icon]` + `::before` 连字
    （保持按钮 `textContent` 干净），服务端 `src/server.rs::icon()` 与
    `web/src/icons.tsx` 只做旧名→Symbols 名映射；目录文件类型按后缀/文件名显示
    内嵌的 40 个单色 Material Design Icons（Pictogrammers，`currentColor`）文件
    图标（`src/file_icons.rs` 的 `file_icon_for`，统一放在 40px 中性
    `surface-container-highest` 底块内，不按类型区分底色；未知回退单色 `draft`；
    文件夹用 Material Symbols `folder` 且共用同一底块），其余界面图标仍统一
    Material Symbols Rounded。产品内不新增图标目录路由；设计评审原型已删除。单文件 HTML 导出与离线包内嵌 Roboto / Roboto Mono（data URI），
    不嵌入 5.2 MB 的 Material Symbols；离线包 `offline.rs` 会剥离站点 `@font-face`
    再写入内嵌字体。状态层/ripple 见 `web/src/app.ts` 与 `app.css` 的 M3 视觉层，
    `prefers-reduced-motion` 下关闭动画；不要把 `.totop` 等 fixed 元素塞进
    `position: relative` 的状态层选择器列表。

26. **弹窗校验**：任何弹窗/对话框（设置页 profile 命名弹窗、保存二次确认弹窗及后续新增弹窗）内的校验与提交错误都必须显示在当前弹窗内部并保持弹窗打开，不得把错误移到页面外层、关闭弹窗或让用户失去上下文。客户端先校验，服务端错误通过渲染带 `data-open` / `data-open-confirm` 的同一弹窗、保留表单值、错误信息和待执行动作来兜底；当前弹窗错误优先于页面顶部提示。

27. **设置表单前端校验**：端口、整数、大小、路径等字段必须具备输入级与失焦（blur）级校验，提交/保存前执行整体校验并展开定位首个错误字段；`max-preview` 与导出资源上限必须拆分数值输入 + B/K/M/G 单位选择，不得让用户自由填写 `25Msdhjsad` 这类非法大小；错误显示在对应字段下方并阻止无效提交。

## 改哪里

| 需求 | 落点 |
|------|------|
| 新 Markdown 语法/渲染差异 | `src/render.rs` 的 comrak options 或 formatter |
| 新链接/图片协议规则 | `is_safe_link` + `tests/render_compat.rs` 正反例 |
| URL 编码/相对路径 | `rewrite_target` + `%20/%2520/%23/%3F` 测试 |
| 新路由/页面 | `src/server.rs` 的 `app`/`handle` 与 `Page` 外壳 |
| 文件编码检测/标签 | `src/encoding.rs` + `render_page`/`source_page`/`search_files`/`streaming_charset` |
| 搜索范围/结果/分批 | `search_files`（cursor 批次）/ `render_search` / `search.ts` 追加；正文按检测编码解码后只扫文本文件 |
| 目录行列对齐 | `list_dir` 的五列模板 + `web/src/styles/app.css` 的 `.dir-row` grid |
| 搜索结果行定位 | `render_markdown_with_sourcepos` + `web/src/islands/linetarget.ts` |
| 外观明暗浮层 / M3 token | `web/src/islands/appearance.ts` + `web/src/styles/app.css` 的 `:root` 浅色与两份深色 token + `html_page` 的 `mirador-theme` 内联脚本与浮层标记 |
| 顶栏文件名 / 缝隙面包屑 / 主岛功能区 | `html_page`、`PageHead`、`island_head_html` + `app.css` 的 `.topbar-title`/`.gap-crumb`/`.island-head` |
| 搜索页页头 / 错误页 | `PageHead`/`PageMeta`/`PageAction` + `app.css` 的 `.page-head` |
| 文件查找 / 复制 | `web/src/islands/filetools.ts` + `.find-panel` |
| 主岛自定义滚动条 | `web/src/islands/cardscroll.ts`；源码页在 `minimap.ts` 内管理同款轨道 |
| 大块语法高亮 Worker | `web/build.mjs` 生成 `hlworker.js` + `web/src/worker-highlight.ts` |
| 文件夹打包下载 | `src/server.rs` 的 `directory_zip`/`build_dir_zip` + `web/src/islands/dirzip.ts` |
| 顶部栏/导航/页面 chrome/内容面 | `html_page`、`crumbs_html`、`nav.tsx` |
| TOC 常驻岛/细轨/返回顶部 | `web/src/islands/toc.tsx` + `app.css` 的 `.toc-island`/`.toc-tip`/`.totop` 媒体查询 |
| TOC/行定位/代码条/主题/导航/大源码分块/媒体预览 | `web/src/islands/*` |
| 导出图片 / PDF / HTML | `web/src/islands/export.ts` + `web/src/styles/app.css` 的 `@media print` + 文档页工具栏；PDF 走浏览器打印 |
| 岛屿清单/水合策略 | `src/server.rs` 的 `data-islands` + `web/src/app.ts` |
| 全站导航树/接口 | `src/server.rs` 的 `/_nav?__mirador=nav`、`nav_payload`/`nav_dir_payload` + `web/src/islands/nav.tsx` |
| 内部 URL/搜索/资产路由 | `internal_marker` + `search`/`nav`/`asset_or_file`；表单用隐藏 `__mirador` 字段 |
| HTML 文件路由 | `handle_inner` 的 `Kind::Html`、`html_trusted_document`、`html_origin` / `temporary_redirect` |
| HTML 第二 origin | `app_static` / `handle_static` / `bind_html` / `html_port`；`ServeMode::Static` |
| HTML 子资源 MIME | `fetch_kind` / `raw_mime`；直接导航仍走 `source_page` |
| HTML 页面样式 | `web/src/styles/app.css` 的 `.html-toolbar` / `.segmented` |
| SVG 直开安全 | `serve_file` 的 `SVG_SANDBOX_CSP` |
| 压缩包虚拟路径/解压 | `src/archive.rs` + `handle`/`handle_archive`/`handle_file` |
| 加密 ZIP/7z 密码预览 | `src/archive.rs` 的 `ArchiveUnlocks`/`get_with_password`/`extract_zip`/`extract_7z`、`src/server/archive_unlock.rs`、`web/src/islands/archive.ts`、`app.css` 的 `archive-lock-*` |
| 新压缩格式/扩展名 | `src/archive.rs` 的 `ArchiveKind`/`ZIP_CONTAINER_EXT`/`extract_*`；先补夹具与 xz 内存上限 |
| .xhtml/.xht HTML 预览、`.mf` 源码页 | `src/plugins/html.rs` 的 `is_html_path`/`html_mime`；`src/server.rs` 的 `classify`/`html_trusted_document`/`raw_mime`/`TEXT_EXT` |
| 压缩包页面 | `ArchiveView` + `list_dir_with` 的包根页头 |
| CSP/安全级别 | `csp_header` + `csp_levels` 测试 |
| Trust 配置 | `src/trust.rs` + 配置往返测试（全局 `trust.toml` 按根目录加锁合并） |
| 运行单元 / 设置页 | `src/instance.rs` + `src/settings.rs` + `src/main.rs`；`run <名字>` / `settings-link <名字>` / `settings-link --global`，见 ADR 0055 |
| 页面样式 / M3 组件 / 状态层 / ripple | `web/src/styles/app.css`（M3 视觉层）+ `web/src/app.ts`；VS Code 样式在 `assets/*.css` |
| 图标字体 / 字体资产 / 许可 | `assets/fonts/`、`src/assets.rs`、`src/server.rs::icon()`、`web/src/icons.tsx`、`THIRD-PARTY-NOTICES.md` |
| 导出内嵌字体 | `web/src/islands/export.ts` 的 `embeddedExportFontFaces()` + `src/offline.rs` 的 `offline_fonts_css()`/`strip_font_faces()` |
| 模块夹具与自动测试 | `tests/fixtures/<module>/README.md` + `root/`；`tests/features/<module>.test.mjs`；索引在 `tests/fixtures/README.md` |
| 构建管线 | `build.rs`、`web/build.mjs`、`web/package.json` |
| 高亮语言包 | `tools/build-assets/`，重新生成 `assets/highlight.min.js` |

## 容易踩的坑

- **内部 URL**：内部请求必须带 `__mirador=search|nav|asset|settings|format|archive`；无标记的 `/search`、
  `/_nav`、`/_assets/*` 是普通文件路径，真实文件优先、缺失 404。GET 搜索表单用
  隐藏字段，不要把标记只放在 action 查询串里。
- **Markdown 扩展名**：只有 `.md`/`.markdown` 渲染并进 Doc 搜索；`.mdx` 是源码/MDX，
  不要按 comrak 渲染。
- **尾斜杠与 index**：文件路径带尾斜杠（含 `%2f`）404；目录缺尾斜杠 301；目录始终
  列目录，不自动寻找 `index.html`/`index.htm`。
- **文件编码**：预览/搜索先按检测编码解码再输出 UTF-8；HTML 原文不转码；非 HTML
  文本 raw/下载 charset 用检测值（小写，如 `charset=gbk`），HTML 不带 charset；
  UTF-32 不预览。标签写“编码”，不要承诺“真实编码”。
- **引用块末元素边距**：`web/src/styles/app.css` 用 `blockquote :first-child/:last-child`
  收掉块内首末外边距；否则最后一段（或列表末项）的 16px/4px 会留在底色里，看起来底部多一行空带。
- **导出配色**：`web/src/islands/export.ts` 在 SVG `foreignObject` 里重建正文，`paletteFor` 按当前主题与当前色板收集 `:root`、对应 `[data-palette]` 与深色 token，不能收集其他色板；单文件 HTML 与离线包写入 `data-theme`/`data-palette` 并只保留当前色板规则；PNG 保持白底浅色，但沿用当前色板的浅色 token；`@media print` 里也要强制浅色。改色板变量名时一起改。
- **图片被包 `<a class="zoom">`**：父节点是链接时不包（徽章）；href 必须与 src
  逐字节相同。
- **表格对齐**：必须输出 `style="text-align:…"`，不是 `align="…"`。
- **`<s>` 不是 `<del>`**。
- **被拒链接**只渲染标签文本，不产出 `href`；被拒图片只渲染 alt 文本。
- **front matter 空块** `---\n---` 按 comrak 1.4 作为空 front matter 消费，输出空串；不要恢复 0.56 的两个 `<hr>`。
- **尖括号引用定义** `[r]: <a b.md>` 是 accepted comrak deviation，不要加预扫描。
- **搜索正文**只扫 Markdown 文档（`.md`/`.markdown`）与按文本处理的文件，跳过隐藏
  目录、`node_modules` 等；超过 `--max-preview` 的文件跳过。Markdown 内容行链接到
  渲染页 `#L<n>`，文本内容行到源码行，文件标题/文件条目到文件开头；不要恢复独立的
  “打开文档/源码 Ln”操作按钮。UI 文案用“结果”，不要写“命中”。
- **`?raw=1` 是 HTML 源码查看页**，不是原始字节；原始字节用 `?download=1`。
- **`serve_file` 的 `Content-Disposition`** 已做 ASCII fallback + RFC 5987 编码；
  文件名来自磁盘，必须继续防 CR/LF/引号注入。
- **客户端代码在 `web/src/`**：不要再改/恢复 `assets/mirador.js`；改完先
  `npm --prefix web run typecheck`，`cargo build` 会自动重跑 esbuild。
- **岛清单**：`body[data-islands]` 与页面实际控制区必须一致；`archive` 只随加密压缩包密码弹窗（`data-archive-unlock="1"`）出现，普通压缩包页不要挂；源码页不要挂 `toc`，
  非文档页不要挂 `toc`/`linetarget`/`code`，否则会出现空岛或错误初始化；目录页挂 `media` 仅供媒体行弹层。
  `minimap` 只挂源码页，`<900px` 自动隐藏。
- **主岛与滚动**：文档页主岛的左边缘贴外壳左侧，右边缘 = 外壳右侧 -（TOC 宽度 +
  32px），不要让主岛 + TOC 整体居中，也不要把 TOC 绝对定位到主岛表面；无标题文档
  （`.no-toc`）恢复单列。源码/目录/搜索页的卡片铺满 `.app`。
  桌面端 `.content-card` 是唯一滚动容器，body 不滚动；纵向用
  `overscroll-behavior-y: none` 关闭弹性回弹，横向保持 `auto` 以放行浏览器
  后退/前进手势。新增滚动相关逻辑要读
  `card.scrollTop`/`card.getBoundingClientRect()`，不要假设 `window.scrollY`。
  大源码的 `IntersectionObserver` 要用 `.content-card` 作 `root`。
- **页面身份**：文档/源码页文件名在顶栏居中，面包屑在缝隙，文件信息与操作在主岛
  顶部 sticky 栏；文档页操作顺序是「搜索 复制 下载 其余」，源码页的实际顺序是
  「搜索 格式化（有提供者时） 复制 轻量模式下载 预览」。搜索页仍用 `PageHead`，
  错误/信任页用专用面板。不要恢复内容区页头岛、把面包屑塞回主岛，或把操作塞回
  顶栏；窄屏先收「更多」再隐藏信息。Markdown 正文的 H1 仍是文档标题。
- **文件夹打包下载**：只在可信根且非 `--safe` 时显示；真实目录与压缩包虚拟目录共用同一
  `data-zip` / `?download=zip` / `prepare` / token / `dirzip` 遮罩流程。压缩包虚拟目录从已解压
  缓存子树打包（前缀/下载名取虚拟目录名，token 绑定虚拟路径、不能跨目录或真实目录使用），
  真实目录从磁盘打包。临时 zip 放系统临时目录，下载结束/中断后删除，token 单次、10 分钟
  过期、总限额 256 MB；打包时继续跳过缓存里的软链接（`WalkDir` 不跟随）。
- **目录页**：列表限宽 1100px 居中，目录行操作常驻、固定两槽位，超出收进「更多」；
  不要再渲染「目录」「项目数」文字。文件页铺满且首帧直接显示，不做整卡淡入。文件行带
  `data-file`；文件页面包屑保持普通目录 URL，点面包屑时用 `sessionStorage` 记录
  来源文件，目录页 `dirrows` 岛滚动到该行并短暂高亮；后退时恢复 `scrollTop`。
- **搜索结果行**：整条 `.hit` 是链接；Markdown 内容行到渲染页 `#L<n>`，文件标题
  与文件条目到文件开头。不要恢复独立的“打开文档/源码 Ln”按钮。
- **行定位**：`render_markdown` 默认不带 sourcepos，保持 golden/render_compat 不变；
  只有服务端渲染页调用 `render_markdown_with_sourcepos`。`linetarget` 只认块级
  元素，定位是块级近似。
- **主题切换**：模式以当前页面内存为准，localStorage 只负责持久化；写入失败不能
  卡住外观浮层里的三选一切换。按钮旁的状态提示是“看起来有没有生效”的反馈，不要删。
- **导航不要回退**：`/_nav?__mirador=nav` 只预载三层 + 当前路径脊柱，展开走
  `&dir=` 单层接口；`children` 缺失是“未加载”，`children: []` 才是空目录。`dir`
  必须逐段校验（`..`/绝对路径/反斜杠/NUL/隐藏目录/`SKIP_DIRS`）并 canonicalize；
  `active` 只用于选脊柱，无效就忽略。导航只导航文件；目录行只展开。中间目录页
  是一张统一列表，没有“目录/文件”分组标题。
- **源码页头**：文件名居中在顶栏、面包屑在缝隙、类型/大小/编码/行数/修改时间
  徽标在主岛顶部 sticky 功能区；操作只保留搜索/复制与“预览”（HTML 源码页用
  “预览/源码”分段），非轻量源码页不再提供下载按钮（轻量源码模式例外）。
  不要恢复 `查看渲染页` 或把参数重新堆成一行纯文本。
- **源码行号边框**：行号是 `<pre>`，`assets/markdown.css` 有全局 `pre { border: 1px }`；
  去掉分隔线或改行号样式时必须显式 `border: 0`，否则会残留 1px 边框。
- **Markdown 源码高亮**：`assets/highlight.min.js` 的 markdown 语法会把 `_kind` 这类
  代码里的下划线跨几十行配成 `hljs-emphasis`，吞掉后面的 `**加粗**`。源码页对
  Markdown 必须按行高亮（主线程与 Worker 都是），不要退回整篇 `highlightElement`。
- **大源码回退**：`content-visibility: auto` 必须和 `contain-intrinsic-*` 一起放在
  `@supports` 里；单独使用会让 86–97 的离屏分块按 0 高度布局，滚动条与 `#L<n>` 跳。
  `source.ts` 的 `replaceChildren` 要保留回退，否则 <86 直接丢行号。
- **轻量源码模式**：超过 `--max-preview` 的源码页输出 `.source-wrap[data-source-lite="1"]`
  与 body 同名属性，不挂 `source`/`minimap` 岛、不加载 highlight 资产、不出 find
  面板和行锚点，保留完整文本/分块/复制/下载；超限 Markdown 直接走源码页且不显示
  “预览”按钮，HTML 仍正常渲染、源码页轻量。不要改回按大小强制下载。
- **H1 下划线**：`assets/markdown.css` 给全局 `h1` 加了 `border-bottom`；
  `web/src/styles/app.css` 的 `h1` 重置负责外壳标题。新增页面标题不要绕开它。
- **HTML 信任目录**：`/x.html` 在 trusted 根必须是主 origin 的原字节顶层原文，
  不能套外壳/沙箱/CSP；未信任根 302 到第二 origin，不要在主 origin 直出或套
  沙箱 iframe。
- **HTML 编码**：原文强制 `text/html` 但不加 charset，让文档自己的 BOM/meta
  决定编码；不要恢复 Python 的强制 UTF-8。
- **HTML 源码**：`?raw=1` 才是源码页；trusted 的源码页“预览”tab 指向主 origin
  原文，untrusted 指向第二 origin。`?view=1` 不再是裸沙箱页。
- **HTML 子资源**：主 origin 的 `style.css` 直接访问仍是源码页，只有
  `Sec-Fetch-Dest: style` 之类请求才返回 `text/css`；第二 origin 是静态镜像，
  不需要这套判定。旧浏览器不发 `Sec-Fetch-*`，所以 `fetch_kind` 对
  `Accept: */*` + 子资源扩展名兜底；扩展名白名单不能加入 `.md`/`.txt`，否则源码页
  导航会被 raw 响应覆盖。
- **HTML 搜索行**：HTML 内容命中要到 `?raw=1#L<n>`；默认 `/x.html` 现在 302 到
  第二 origin，不带行锚点。
- **SVG**：`serve_file` 对 SVG 加了 CSP sandbox；不要把它挪到所有二进制响应，
  也不要删掉，否则直开 SVG 会恢复同源脚本执行。
- **safe 模式**：`.md`/`.markdown` 渲染，`.html` 只给源码；压缩包与文本仍 404；
  搜索也只覆盖放行类型。safe 下不启动 HTML 第二 origin，也不要把原文预览放进 safe。
- **触屏目录行**：`.dir-row .dl` 由 `@media (hover: none)` 常显；不要改回只靠 hover。目录操作只用图标，用 `title` + `aria-label` 提供悬浮/无障碍文本；每个图标点击区 36×36、间距 8，不要贴在一起；不要再加行内“下载”文字，否则会破坏固定列。
- **目录行固定列**：桌面是 `图标 / 名称 / 大小 / 修改时间 / 操作` 五列；HTML 的源码图标不能挤动大小/时间列。`list_dir` 的行模板必须保持五个 grid 子项（目录行用 `row-kind` 跨 3–4 列），≤720px 才隐藏大小/时间。
- **压缩包路径**：URL 里的条目路径也要过 `safe_entry_path`；不要只依赖解压时的
  canonicalize，否则 `..` 会变成同一包内的别名 URL。
- **压缩包链接/设备条目**：非 Trust（`LinkPolicy::Skip`）下软链接、硬链接、字符/块设备、
  FIFO、socket 安全跳过并计数提示（`archive-notice`），不能恢复整包拒绝，也绝不能写出或
  跟随；`Trusted && !safe`（`LinkPolicy::Trusted`）下软链接按 Linux unzip/tar 语义在缓存
  里真实创建并允许相对/绝对/宿主目标，tar 硬链接只能指向包内已解压的普通文件（目标必须
  canonicalize 后仍在解压根内），设备/FIFO/socket 仍跳过，`walk_archive` 仅在 Trusted 时
  放开解压根包含检查；Trust 目录页用 `archive-link-notice` 明示宿主路径代价，缓存键必须
  带链接策略。后续条目不能穿过已物化的软链接父路径写入（普通文件/目录整包拒绝，链接条目
  跳过计数），最终路径若是既有软链接也拒绝，绝不把宿主目录当解压根写。加密、穿越、重复仍整包拒绝。7z 默认把特殊条目当普通文件写，所以必须按
  `windows_attributes` 的 `0x8000` 标志 + Unix `st_mode` 类型位识别后跳过。
- **空目录空态**：真正空与过滤后为空要区分（隐藏目录、`SKIP_DIRS`、safe 过滤、读取失败计数）；
  非根提供“返回上一级”父目录链接，更深层另给“返回首页”，根目录不渲染自链；空态标题/说明/
  操作不要复用错误页的红色 `.trust-icon`，用 `.empty-icon`。`.DS_Store` 不计入过滤计数。
- **压缩包临时根**：macOS 的 `/var` 与 `/private/var` 会让 `starts_with` 误判；
  缓存里存 canonical 后的 root，再和条目 canonical 比较。
- **大文件与 max-preview**：`--max-preview` 不再触发强制下载；Markdown 超限直接
  显示轻量源码，HTML 正常渲染而源码页轻量，源码/文本超限关闭语法高亮、minimap、
  页内查找与 `#L` 行锚点（仍输出全文、保留分块/复制/下载与显式 `?download=1`）。
  压缩包检测在预览处理之前，包内条目同规则。检测顺序不要反过来。
- **加密压缩包**：密码只在 POST 体（`/_archive?__mirador=archive` 或原生表单）提交，不要放进 URL 查询、Cookie、localStorage、日志或 profile；解压缓存键是 `(路径, mtime, size, sha256(域分隔+密码))`，明文不进 `CacheKey`/Debug。`apply_entry_gate` 只在“同包 Referer 的站内文档导航或一次性 entry pass”时复用会话，刷新、新标签/直接输入、外部链接必须撤销并从最外层重问；静态第二 origin 只接受 entry pass，否则 403 不渲染内容。错误密码必须留在 `archive-lock-dialog` 内（`role=alert`），不关闭弹窗、不显示任何条目；空密码在客户端校验（输入不要加原生 `required`，否则提交事件被浏览器挡住、无法显示弹窗内错误）。部分加密 ZIP 必须先检查加密标记再写任何条目；7z 仅数据加密的错误在 `extract_fn` 回写阶段触发，要映射为 `BadPassword` 而不是通用解压失败。
- **嵌套压缩包**：第一个真实压缩包段是最外层；`/outer.zip/inner.zip/...` 按路径段逐层
  进入，最多 `archive_max_depth`（默认 2，1–5）。到上限的压缩包按普通文件内联/下载
  （目录页有“最深嵌套层”提示），不要再往深处解析；预算与安全逐层独立，不自动递归
  解包；祖先 `Arc<Extracted>` 必须活到请求结束。`--safe` 下整条链路不可见。
- **压缩包格式识别**：tar 别名（`.tbz2`/`.tbz`/`.txz`）先于 `.tar` 判断；ZIP 容器
  只认 `ZIP_CONTAINER_EXT` 白名单；`.tar.zst`、RAR、单文件流、Office 容器不要误加。
  标签：tar 别名归一为 `tar.bz2`/`tar.xz`，ZIP 容器显示扩展名（`JAR`/`EPUB`/`CBZ`）。
- **xz 解码内存**：`.tar.xz` 必须用 `XzReader::new_mem_limit`（128 MiB），不要退回
  无上限的 `XzReader::new`；高字典包应整包拒绝。
- **`.xhtml`/`.xht`/`.mf`**：`.xhtml`/`.xht` 走 `src/plugins/html.rs` 的
  `is_html_path`/`html_mime`，与 HTML 共用 Trust/第二 origin/源码预览路径（不强制
  charset、不加 CSP）；`.mf` 仍在 `TEXT_EXT` 只走源码页，不要加进 `is_html_path`；
  `.epub` 不是阅读器，`.jar`/`.apk` 不执行。
- **文件大小**统一走 `format_size`：1024 进制、KB 起步、1 位小数去尾零；
  不要直接输出 B/KiB。
- **`target/` 体积**：Cargo 不回收陈旧指纹，长期工作副本能到数 GB（干净基线约
  700 MB）。超过 2 GB 或 `deps/` 里指纹套数多于 2–3 套就 `cargo clean` 或
  `rm -rf target/debug`；重建只要几十秒。dev profile 是 `debug = 1`，需要变量级
  调试时用 `CARGO_PROFILE_DEV_DEBUG=2 cargo build`，用完清掉那套指纹。
  仓库带一个 post-merge hook，装一次（`bash scripts/install-git-hooks.sh`）就会在
  合并后按同一阈值自动清；没装时只有文档约定。

## 测试约定

- 功能验收先看 [`docs/reference/features.md`](docs/reference/features.md) 的 `F-xx`；
  新功能追加编号，不重排旧编号。
- 渲染层断言放 `tests/render_compat.rs` 与 `tests/golden/`；路由/安全可以放
  `src/server.rs` 测试模块；真实二进制的 HTTP + 浏览器验收放模块套件
  `tests/features/<module>.test.mjs`（对应夹具 `tests/fixtures/<module>/`）。
- **模块测试流程**：开发时运行 `node tests/run-feature.mjs <module>`；改多个模块跑
  对应模块列表；提交前/用户确认后跑 `bash tests/run-all.sh` 全量验收。每个模块测试
  自己准备临时根、启动真实二进制、跑 headless Chrome 断言，不依赖其他模块夹具，
  不再维护跨全功能的单体浏览器探针或黑盒脚本。
- **夹具规则**：一个功能模块一个目录，固定 `README.md` + `root/`；禁止按日期、
  版本号、Issue 或旧版页面命名；大文件/批量语料/证书在测试临时目录生成，入库只放
  必要的小型源文件与二进制样例。索引由 [`tests/fixtures/README.md`](tests/fixtures/README.md)
  维护。
- **验收报告（必须）**：每次功能/fix 全量测试通过后，都必须自己执行自动化截图对比验证并写日期报告，模板见
  [`docs/testing/reports/TEMPLATE.md`](docs/testing/reports/TEMPLATE.md)，截图与 GIF 放
  `docs/testing/evidence/<YYYY-MM-DD>/`；截图体现不出的交互/动画录 GIF；报告登记到
  `docs/testing/reports/README.md`。
- 纯文档改动可以只更新 `docs/testing/selftest.md`，不需要夹具/报告。
- 全量本地验收跑 `bash tests/run-all.sh`；文档移动/改链接后先跑
  `node tests/check-doc-links.mjs`。
- **代码规模门禁**：`node tests/check-code-standards.mjs`（已接入 `tests/run-all.sh` 与 CI）。
  生产文件（`src/**/*.rs`、`build.rs`、`web/src/**/*.{ts,tsx,css}`、`assets/*.css`）≤1000 行，
  测试文件（`tests/**`，不含 `fixtures/`、`golden/`）≤1500 行，生产函数 ≤150 行（Rust 非测试
  `fn` 在去注释/字符串后按花括号配平，TS 用 TypeScript AST；测试文件不查函数长度）。超限项登记在
  [`tests/code-size-baseline.json`](tests/code-size-baseline.json)，只许下降：新超限、超出基线值、
  低于基线值（未收紧）都会失败。拆分/缩小后用 `--update` 收紧基线；确需新增/增长或首次建基线时
  显式 `--update --allow-growth` 并在 PR 说明。CI 与 `run-all.sh` 只跑检查，不调用 `--update`。
- 浏览器/视觉验收遵循 [`docs/testing/agent-guide.md`](docs/testing/agent-guide.md)：
  全量测试后自动执行真实浏览器截图对比（必要时 GIF）并交付日期报告；browser-use/Computer Use
  + 截图证据；模块自动测试与视觉验收不能互相替代。
- 断言与实现冲突时，先核对 ADR；accepted deviation 必须在测试名/注释里写明。
- 修 bug 时先写能复现的断言，再修。
- 性能断言只拦平方级退化，上界故意宽松（debug 构建也要过）。
- 用户没有明确要求时，不 push、不触发远程 CI。
