# QA-B 独立集成回归报告（task-12）

> 被测提交：`9f299fc23bedf0d9cd106cb3d9c2cf5c01b618f1`（refactor: 拆分 server.rs——抽出 page 页面外壳与 PageHead 子域）  
> 固定二进制：`/tmp/mirador-qa-9f299fc-bin`（mirador 3.7.0，sha256 `9e90abd8a41e28455bc65b78e214bc42d35f67c69f5f05425329b59a929376ce`）  
> 工作目录：`/tmp/mirador-qa-refactor-b`（detached 9f299fc；**未修改任何 tracked 文件**）  
> 浏览器：Google Chrome 159.0.8154.108（`--headless=new`，经 `tests/features/harness.mjs` 的 `launchBrowser` 驱动 CDP）；Node v22.22.3；macOS 27.2.1  
> 运行时间：2026-12-21 22:11–22:44（Asia/Shanghai）

## 1. 结论速览

- **交互场景：33 个；通过 32，失败 1。断言：202/203 通过，1 失败。**
- **发现 1 个可复现的产品缺陷（BUG-01，中严重度）**：长文档（TOC 列表溢出时）桌面常驻 TOC 岛里用鼠标点 TOC 链接不会跳转；键盘 Enter、1200 细轨、1000 内联和「回到顶部」正常。该缺陷来自既有 ripple 状态层与 flex 布局的交互（`web/src/app.ts` + `web/src/styles/app.css`），**不是本次 browse/page 拆分引入**。
- **另 1 个低严重度 UX 疑点（OBS-01，非拆分回归）**：压缩包虚拟目录页的顶栏搜索会把不存在的 `dir=archives/...` 带入搜索 URL；搜索页忽略它并回退为全局结果，地址栏参数与页面表单不一致。
- **browse/page 拆分相关行为未见回归**：目录/压缩包/文档/源码/搜索/错误/Trust 页面外壳、`data-page`/`data-islands`/`data-current-path`、面包屑、顶栏标题、island-head、meta、顶栏搜索范围，以及 HTML trusted/untrusted 第二 origin、raw/source、压缩包虚拟路径/解压/下载、媒体、编码、响应式、主题、TOC 滚动 spy 均通过独立断言。
- 基线（与本次同二进制）：`html archives media encoding layout security` 6 个 feature 套件 **PASS=140, FAIL=0**（14.3s）。

| 分组 | 场景数 | 通过 | 失败 |
|---|---|---|---|
| A. 页面壳 / 目录 / 压缩包（browse + page 拆分） | 10 | 10 | 0 |
| B. HTML Trust / 第二 origin / raw-source / Trust 页面 | 8 | 8 | 0 |
| C. --safe 模式 / CSP / 安全边界 | 3 | 3 | 0 |
| D. 媒体预览 | 3 | 3 | 0 |
| E. 编码检测显示 | 2 | 2 | 0 |
| F. 响应式布局 / TOC / 主题 | 5 | 4 | 1 |
| G. 顶栏搜索 / 错误页 / 页面身份矩阵 | 2 | 2 | 0 |
| **合计** | **33** | **32** | **1** |

## 2. 方法与范围

- 通过 `tests/features/harness.mjs` 的 `startServer` / `launchBrowser` 拉起 4 个真实实例（trusted、untrusted、trusted+`--safe`、untrusted+`--safe`）和 headless Chrome；页面交互用 CDP 真实输入：`Input.dispatchMouseEvent`（click/press/release/mouseWheel）、`Input.dispatchKeyEvent`、`Input.insertText`、`Emulation.setDeviceMetricsOverride`、`Browser.setDownloadBehavior`，不是只调用 `el.click()`。
- 夹具：脚本每次运行把 `tests/fixtures/{html,archives,media,encoding,layout,security}/root` 复制进临时根 `/tmp/qa-b-root-*/root/{site,archives,media,encoding,layout,security}`，另加 `empty-dir/`、`.qa-hidden-dir/`、`.qa-hidden.txt`、symlink `layout/escape.txt -> 外部临时秘密文件`；**tracked 夹具未改**。
- 每个场景记录「操作 → 预期 → 实际 → 证据」；逐条断言与实际值在 `qa-b-results.json`，截图 45 张（`qa-b-*.png`，都在本目录）。脚本：`qa-b-run.mjs`（可重跑，见 §7）。
- 范围覆盖：HTML trusted/untrusted 第二 origin 与 raw/source、压缩包虚拟路径/解压/下载/错误、媒体预览、编码检测显示、响应式布局/主题/TOC、`--safe` 与 Trust 页面、CSP/SVG/路径边界、顶栏搜索、错误页，以及 browse/page 拆分后的页面身份矩阵。

### 代表截图

| 场景 | 截图 |
|---|---|
| 未信任 HTML 第二 origin 运行 | ![S13](qa-b-14-untrusted-second-origin.png) |
| 压缩包内 Markdown 渲染 | ![S03](qa-b-04-archive-markdown.png) |
| 390 移动「信息」面板 | ![S31](qa-b-37-mobile-meta.png) |
| 深色 + 苔绿色板 | ![S30](qa-b-36-theme-dark-moss.png) |
| BUG-01 按下瞬间（首条 TOC 压扁、Long Section 02 被按下） | ![BUG-01](qa-b-34b-toc-ripple-pressed.png) |

## 3. 缺陷与疑点

### BUG-01（中严重度）长文档 TOC 岛：鼠标点击 TOC 链接不跳转（ripple 把 flex 子项压扁）

**结论**：在 ≥1280px 的常驻 TOC 岛中，只要目录列表发生纵向溢出（本夹具 `layout/long.md` 有 60 个 h2，列表 scrollHeight 2294 > clientHeight 734），当列表处于 `scrollTop=0`（例如刚打开文档、点前几条标题）或手动滚到中间位置时，**左键点击 TOC 链接不会触发跳转**；按住瞬间链接高度 36→16px，指针下的目标换成下一条链接，`click` 被派发到 `<nav class="toc-island-list">`，链接的 `onClick` 不执行。键盘 Enter 激活同一链接正常；1200 细轨 pop、1000 内联目录和「回到顶部」按钮正常。

**严重度**：中。桌面宽屏下用鼠标点长文档 TOC 的常见操作失效；可用键盘/细轨/内联绕开；无数据/安全影响。**非本次 9f299fc 的 browse/page 拆分引入**（`initRipple` 与 `.is-rippling` 来自 #133 Material 3 状态层），但固定二进制实测存在。

**最简复现（文档停在顶部，自然状态）**：

1. 用 `/tmp/mirador-qa-9f299fc-bin --root <copy of tests/fixtures/layout/root> --trust --port <p> --port-tries 0` 启动；用 headless Chrome 1440×900 打开 `/layout/long.md`。
2. 内容保持滚动在顶部（scrollTop=0，TOC 列表 scrollTop=0，active=Long Section 01）。
3. 鼠标点击右侧 TOC 岛中可见的 **Long Section 05**（其中心 y 约 288）。
4. 预期：内容滚到 Section 05（scrollTop≈484），active=long-section-05。
5. 实际：`scrollTop` 仍为 0，active 仍为 long-section-01；点击日志的 target 是 `NAV.toc-island-list`（不是 A）。按住鼠标可测得：链接 class 变为 `toc-link toc-h2 is-rippling`、computed `overflow:hidden`、高度 36→16px，指针下元素变成 **Long Section 06**。

**对照（排除脚本/输入问题）**：

- 同一链接先 `focus()` 再按 Enter → `scrollTop=484`、active=long-section-05（正常）。
- `Emulation.setEmulatedMedia(prefers-reduced-motion: reduce)` 时 `initRipple()` 直接不挂载 → 鼠标点击正常跳转（probe 验证）。
- 临时注入 `.toc-island-list .toc-link { flex: 0 0 auto; }` → 鼠标点击恢复正常（probe 验证）。
- 7 个标题的 `layout/doc.md`（TOC 列表不溢出）→ 点击正常（S27 通过）；1200 细轨 pop（S28）与 1000 内联目录（S28）点击正常。
- 列表被自动滚到底（本夹具 listScroll≈1552）时点击可见项能成功（浏览器 scroll anchoring 在按下时把列表回滚约 12px，抵消了位移）；列表在 `scrollTop=0` 或手动滚到其它位置时失败。因此「文档停在顶部、点前几条」是最稳定的复现。

**根因（已用 DOM/计算样式/注入验证）**：`.toc-island-list` 是 `display:flex; flex-direction:column; overflow:auto`（`web/src/styles/app.css`）；`.toc-link` 是 flex 子项且 `flex-shrink:1`、`min-height:auto`。`initRipple()`（`web/src/app.ts`）在 `pointerdown` 时给链接加 `.is-rippling { overflow:hidden }`；flex 子项一旦成为 overflow 非 visible 的滚动容器，自动最小高度就不再生效，36px 的链接被压缩到 16px（只够一行文字），后续链接上移 20px，`mouseup` 落在下一条链接上，浏览器把 `click` 派发到 mousedown/mouseup 的共同祖先 `<nav>`，React 的链接 `onClick` 不触发。

**证据**：
- 按下瞬间截图：[qa-b-34b-toc-ripple-pressed.png](qa-b-34b-toc-ripple-pressed.png)（首条 TOC 被压扁、Long Section 02 处于 pressed 高亮）。
- S29 断言实际值：before `h=36, overflow=visible`；during `h=16, cls=toc-link toc-h2 is-rippling, overflow=hidden, atPoint="Long Section 02"`；after `scroll=6092, active=long-section-60`；键盘 Enter 对照 `scroll≈36, active=long-section-01`。详见 [qa-b-results.json](qa-b-results.json) 的 S29。
- 文档停在顶部点击 Long Section 05 的 probe 实测：during `h=16, atPoint="Long Section 06"`；after `scroll=0, active=long-section-01, clicks=[NAV]`；随后 Enter → `scroll=484, active=long-section-05`。

**建议修复方向（仅建议，未改代码）**：给 `.toc-island-list .toc-link` 加 `flex: 0 0 auto`（或 `flex-shrink: 0`），或不要用 `overflow: hidden` 承载 flex 子项的 ripple。

### OBS-01（低严重度 UX 疑点，非拆分回归）压缩包页顶栏搜索的 `dir` 范围被静默忽略

- **操作**：在 `/archives/sample.zip/docs/` 点顶栏搜索图标，输入 `Archive` 回车。
- **预期**：搜索范围与当前所在目录一致；或不携带无效范围参数。
- **实际**：URL 为 `/search?__mirador=search&dir=archives%2Fsample.zip%2Fdocs&q=Archive`；搜索页 `search_scope_rel` 把虚拟目录判为无效 → 回退全库搜索：结果包含 `/archives/docs/a.md` 等真实目录结果，搜索表单不再有 `dir`，但地址栏还留着 `dir`。
- **影响/定性**：低。无数据/安全问题；搜索不扫包内是 ADR 0016/F-85 既定行为，但页面仍提交并保留一个被忽略的 dir，用户会以为范围是当前压缩包。建议压缩包页不要向顶栏搜索表单传 `dir`，或显式说明范围不适用。证据：[qa-b-42-search-scoped.png](qa-b-42-search-scoped.png)、[qa-b-43-search-from-archive.png](qa-b-43-search-from-archive.png)、S32/S33 断言。

### 非缺陷观察（符合文档/ADR，不计失败）

- **隐藏路径**：主 origin 目录列表会列出普通隐藏文件 `.qa-hidden.txt`，但跳过隐藏目录 `.qa-hidden-dir`（实现按目录过滤）；第二 origin 静态镜像会暴露整个 root 的隐藏文件（`/.qa-hidden.txt` 200，ADR 0025 的已知边界）。已登记为观察，不是缺陷。
- **安全模式 + 未信任**：`--safe --untrusted` 不启动第二 origin，HTML 返回主 origin 源码页（200、无 Location、无预览）；Markdown 仍受 Trust 一次性令牌保护。
- **第二 origin 也提供压缩包内 HTML**：未信任根 `/archives/sample.zip/docs/page.html` 302 到第二 origin 后脚本可运行（静态镜像对整个 root 生效，按 `/archives/sample.zip/...` 虚拟路径）；符合当前“第二 origin = 只读静态镜像”的语义。
- **编码标签如实**：`gbk` 标签 GBK；`utf16le.txt` 标签 UTF-16LE BOM，而复制用 `data-charset=UTF-16LE`（解码器字符集）；`utf32le.txt` 按 octet-stream 下载、字节不变。
- **`?view=1`** 不可信/可信 HTML 均按普通 HTML 交接；未信任时 302 丢弃 view 参数（S18）。
- **错误页**：`encrypted.zip`/`high-dict.tar.xz` 400、`/missing` 404 均为 `other` 页面壳、无面包屑、有「返回首页」，图标与文案正常。
- **目录 zip** 真实点击的 `#zip-overlay` 流程、`sample.zip`/`inner.zip` 真实下载、`cp437.zip` 文件名解码均通过。

## 4. 场景明细（操作 → 预期 → 实际 → 证据）

说明：「实际」是该场景主要断言的实测摘要（逐条 actual 见 `qa-b-results.json` 中同名 Sxx）；截图均与本报告同目录。

### S01 · 首页目录 → archives 目录 → 根面包屑（目录页面壳与 nav 岛）

- **操作**：1440×900 打开 /；真实点击 archives 文件夹；检查目录页身份、目录列、面包屑、zip 动作；点击根面包屑返回 /。
- **预期**：data-page=dir；data-islands 含 dirrows/dirzip/media 且无 islandhead；无顶栏标题；面包屑 root › archives；返回后为 root；目录行含 9 个压缩包与 docs 目录。
- **实际**：首页 page=dir、islands=appearance nav search dirrows dirzip media more totop scrollbar，无顶栏标题；列出 7 个目录；/archives/ 列出 13 个文件（含 9 种压缩包）与 docs 目录及 zip 动作 `/archives/docs/?download=zip`；根面包屑往返正常。
- **证据**：[qa-b-01-root-listing.png](qa-b-01-root-listing.png)、[qa-b-02-archives-listing.png](qa-b-02-archives-listing.png)
- **结果**：✅ PASS（10/10 断言）

### S02 · 空目录的空态与页面壳

- **操作**：从 / 点击 empty-dir 目录，检查空态面板与面包屑；再点根面包屑返回。
- **预期**：空目录输出 .empty-state「这个目录是空的。」，无 dir-list/dir-head/dir-row；仍是 dir 页面壳且带根面包屑。
- **实际**：空态文案「这个目录是空的。」；.dir-row=0、无 dir-list/dir-head；仍为 dir 页面壳且 current=empty-dir；根面包屑返回正常。
- **证据**：—（无截图；以断言实测值为证据）
- **结果**：✅ PASS（4/4 断言）

### S03 · sample.zip 虚拟根 → docs → a.md 渲染 → 源码/预览 → 面包屑逐级返回

- **操作**：在 /archives/ 点击 sample.zip 名称（触发 /sample.zip/ 规范化）；点击 docs 文件夹；点击 a.md 渲染；点击源码查看页内 ?raw=1；点预览返回；依次点击 docs、sample.zip、archives 面包屑。
- **预期**：压缩包根为 dir 页面 + island-head「下载压缩包」、无文件夹 zip、无 zip-overlay；/docs/ 面包屑链完整；a.md 渲染 Archive A 且图片链接指向包内；源码页预览链接回包内条目；逐级面包屑正确。
- **实际**：sample.zip 入口规范化为 `/archives/sample.zip/`，有「下载压缩包」、无 [data-zip]/#zip-overlay；根行 docs+inner.zip；crumbs 为 `/`→`/archives/`（current=sample.zip）。docs 4 文件；a.md 渲染 Archive A、包内图片链接正确；点击源码得到 `?raw=1` source 页并可预览返回；docs→sample.zip→archives 面包屑逐级返回正常。
- **证据**：[qa-b-03-archive-zip-root.png](qa-b-03-archive-zip-root.png)、[qa-b-04-archive-markdown.png](qa-b-04-archive-markdown.png)
- **结果**：✅ PASS（12/12 断言）

### S04 · 压缩包格式矩阵（zip/tar/tar.gz/tar.bz2/tar.xz/7z/jar/epub/cbz/cp437）

- **操作**：对 /archives/ 的 10 个压缩包逐个真实点击名称，进入虚拟根后检查页面身份、包下载动作、行数、无文件夹 zip；cp437.zip 检查文件名解码。
- **预期**：每个格式都能进入 dir 虚拟根，有「下载压缩包」，无 [data-zip]，至少 1 个 .dir-row；cp437.zip 显示 café.txt。
- **实际**：9 种压缩包（cp437.zip / sample.tar / .tar.gz / .tar.bz2 / .tar.xz / .7z / .jar / .epub / .cbz）全部进入虚拟根，均为 dir+islandhead+「下载压缩包」+至少 1 行且无 [data-zip]；cp437.zip 解码出 café.txt。
- **证据**：[qa-b-05-archive-7z.png](qa-b-05-archive-7z.png)
- **结果**：✅ PASS（2/2 断言）

### S05 · 可信根压缩包内 HTML：点击即原文顶层运行（无外壳/CSP）

- **操作**：在可信根 /archives/sample.zip/docs/ 点击 page.html；检查 URL 仍在主 origin、脚本改写 #probe、样式生效、无 mirador 外壳；并用 HTTP 校验响应头。
- **预期**：URL 为主 origin /archives/sample.zip/docs/page.html；#probe=script ok；#probe 颜色来自 style.css；无 .topbar；text/html、无 CSP；直接访问返回原文。
- **实际**：HTTP 200 text/html、无 CSP、非附件。点击后 URL 留在主 origin `/archives/sample.zip/docs/page.html`，#probe=script ok，颜色 `rgb(86, 211, 100)` 来自包内 style.css，无 .topbar/[data-islands]。
- **证据**：[qa-b-06-archive-html-trusted.png](qa-b-06-archive-html-trusted.png)
- **结果**：✅ PASS（5/5 断言）

### S06 · 未信任根压缩包内 HTML：第二 origin 交接 + 源码页预览链接委托

- **操作**：未信任根 /archives/sample.zip/docs/ 点击 page.html（应 302 到第二 origin）；返回 docs 点 page.html 的「源码」；检查源码页预览链接指向第二 origin；点击预览在第二 origin 运行。
- **预期**：点击后 location.origin 为第二 origin；脚本运行且无外壳；源码页仍在主 origin 且预览 href 为第二 origin 的 /archives/sample.zip/docs/page.html；点击预览在第二 origin 执行。
- **实际**：未信任包内 page.html 302 到 secondOrigin 的 `/archives/sample.zip/docs/page.html`，脚本执行、样式生效、无外壳；源码页在主 origin（无 iframe），预览 href=`secondOrigin/archives/sample.zip/docs/page.html`；点击预览在第二 origin 执行。
- **证据**：[qa-b-07-archive-html-untrusted.png](qa-b-07-archive-html-untrusted.png)、[qa-b-08-archive-html-source.png](qa-b-08-archive-html-source.png)
- **结果**：✅ PASS（5/5 断言）

### S07 · 包内图片媒体预览 + inner.zip 仅当普通文件下载（不递归）

- **操作**：在 /archives/sample.zip/docs/ 点击 pic.png 名称打开媒体预览、关闭并检查焦点；回到压缩包根点击 inner.zip 名称，观察下载与 URL 不变，并 HTTP 验证 inner.zip/ 不是虚拟目录。
- **预期**：媒体 dialog 打开且图片 naturalWidth>0，关闭后焦点回到 pic.png 行；点击 inner.zip 只下载 122 字节 PK 文件，URL 留在 /archives/sample.zip/；/inner.zip/ 非目录（404），无递归条目。
- **实际**：包内图片点击打开 viewer（pic.png，64×64，单图无 counter）；Esc 关闭焦点回 pic.png 行。点击 inner.zip 只下载 122B PK 文件、URL 留在 `/archives/sample.zip/`；`inner.zip/` 404；直取 inner.zip 为 application/zip PK 原字节。
- **证据**：[qa-b-09-archive-media.png](qa-b-09-archive-media.png)
- **结果**：✅ PASS（6/6 断言）

### S08 · EPUB 内 .xhtml 走源码页（非 HTML 渲染）：点击 OEBPS/chapter1.xhtml

- **操作**：点击 sample.epub 进入虚拟根，点击 OEBPS/ 再点击 chapter1.xhtml；检查 source 页面壳、XHTML 元信息与全文。
- **预期**：data-page=source；.source-wrap 含 xhtmlneedle；meta 类型 XHTML；有行号与 UTF-8 编码；不出现 Markdown 渲染或 HTML 外壳。
- **实际**：sample.epub → OEBPS/ → chapter1.xhtml：data-page=source，meta 类型 XHTML、UTF-8、行锚点存在且全文含 xhtmlneedle，source/minimap 岛存在、无 toc；非 Markdown/非 HTML 渲染。
- **证据**：[qa-b-10-archive-xhtml-source.png](qa-b-10-archive-xhtml-source.png)
- **结果**：✅ PASS（3/3 断言）

### S09 · 真实下载：压缩包「下载压缩包」与文件夹 zip 按钮（dirzip 浮层）

- **操作**：在 /archives/sample.zip/ 点击 island-head「下载压缩包」；在 /layout/ 点击 sub 行的 zip 图标（真实点击触发 dirzip prepare→token 下载）；检查落盘文件名/内容与浮层状态。
- **预期**：成功下载 sample.zip（PK，含 docs/a.md 与 docs/page.html）且页面不动；点击文件夹 zip 后下载 sub.zip（PK，含 sub/child.md），浮层隐藏、URL 留在 /layout/。
- **实际**：真实下载：sample.zip 1096B（PK，含 docs/a.md、docs/page.html），页面留在压缩包根；点击 `/layout/` 的 sub 文件夹 zip 后落盘 sub.zip 225B（PK，含 sub/child.md），#zip-overlay 隐藏、URL 留在 `/layout/`。
- **证据**：—（无截图；以断言实测值为证据）
- **结果**：✅ PASS（7/7 断言）

### S10 · 压缩包错误页：加密 zip 与高字典 tar.xz 拒绝 + 返回首页

- **操作**：在 /archives/ 点击 encrypted.zip 名称，检查 400 错误面板与提示；点击「返回首页」；再直接打开 high-dict.tar.xz/ 检查同样被拒绝。
- **预期**：两者均返回 400 错误页（empty-state「请求无法处理」+「压缩包无法预览：…」）；encrypted 提示 Password/加密，high-dict 提示内存上限；返回首页链接可点击回 /。
- **实际**：encrypted.zip → 400 错误页「请求无法处理 / 压缩包无法预览：ZIP 条目读取失败…Password…」，other 页面壳、无面包屑、返回首页可点回 `/`；high-dict.tar.xz → 400「…needed memory too big for mem_limit_kb…」；均非目录列表。
- **证据**：[qa-b-11-archive-error.png](qa-b-11-archive-error.png)
- **结果**：✅ PASS（6/6 断言）

### S11 · 可信 HTML：从目录点击后原文顶层运行（脚本/storage/fetch 正常，无外壳无 CSP）

- **操作**：在可信根 /site/ 真实点击 index.html 名称；等待 module/storage/fetch/mime 探针写入 DOM；HTTP 校验响应头与原文内容。
- **预期**：URL 留在主 origin /site/index.html；title 探针、module/storage/fetch/mime 全 ok；无 .topbar/[data-islands]；200 text/html 无 CSP、无附件头。
- **实际**：HTTP：可信 `/site/index.html` 200 text/html、无 CSP、无 Content-Disposition。点击进入后主 origin `/site/index.html`，title/module/storage/fetch/mime 探针全 ok（title=HTML second origin ok），无 .topbar/[data-islands]。
- **证据**：[qa-b-12-trusted-html.png](qa-b-12-trusted-html.png)
- **结果**：✅ PASS（3/3 断言）

### S12 · 可信 HTML 源码（?raw=1）→ 预览：预览链接留在主 origin

- **操作**：在 /site/ 点击 index.html 行的「源码」动作；检查 source 页面壳与行锚点；点击「预览」回到主 origin 原文。
- **预期**：源码页 URL 为 /site/index.html?raw=1、data-page=source、.source-wrap 含原文、有 #L 行锚点；预览 href 为主 origin /site/index.html（非第二 origin）；点击后脚本运行。
- **实际**：`/site/index.html?raw=1`：data-page=source、title=index.html · 源码 · mirador、行锚点存在、原文含 `<title>HTML second origin</title>`；预览链接解析为 `mainOrigin/site/index.html`（不是第二 origin）；点击后回主 origin 原文并运行脚本。
- **证据**：[qa-b-13-trusted-html-source.png](qa-b-13-trusted-html-source.png)
- **结果**：✅ PASS（3/3 断言）

### S13 · 未信任 HTML：点击 → 第二 origin（module/storage/fetch/SW 正常）；history 返回主 origin 且存储隔离

- **操作**：未信任根 /site/ 点击 index.html 名称；等待跳转第二 origin 与全部探针；写入第二 origin localStorage；history.back() 返回目录并检查主 origin 读不到该键。
- **预期**：302 到 secondOrigin /site/index.html；module/storage/fetch/mime/sw 全 ok；无 .topbar；端口不同；返回主 origin /site/ 后 localStorage 探针为 null。
- **实际**：HTTP 未信任 HTML 302 → `secondOrigin/site/index.html`。点击后第二 origin，module/storage/fetch/mime/sw 全 ok，端口与主 origin 不同、无外壳；写入 secondOrigin localStorage 后 history.back 回主 origin `/site/`，该 key 在主 origin 读为 null（存储隔离）。
- **证据**：[qa-b-14-untrusted-second-origin.png](qa-b-14-untrusted-second-origin.png)
- **结果**：✅ PASS（5/5 断言）

### S14 · 未信任 HTML 源码页（?raw=1 留在主 origin）→ 预览链接指向第二 origin → 点击运行

- **操作**：在未信任 /site/ 点击 index.html「源码」；检查 source 页面壳与预览 href；点击「预览」落到第二 origin 并运行。
- **预期**：源码页在主 origin、data-page=source、无 iframe；预览 href 为 secondOrigin /site/index.html；点击后 location.origin=secondOrigin，脚本探针 ok 且无 raw 参数。
- **实际**：未信任源码页留在主 origin、data-page=source、行锚点/原文齐全、无 iframe；预览 href=`secondOrigin/site/index.html`；点击预览落第二 origin 并运行，`location.search` 为空、无 .topbar。
- **证据**：[qa-b-15-untrusted-html-source.png](qa-b-15-untrusted-html-source.png)
- **结果**：✅ PASS（3/3 断言）

### S15 · 未信任 HTML 内容搜索命中 → ?raw=1#L6 源码行定位（跳转主 origin 源码页）

- **操作**：在未信任根搜索 "HTML second origin"；检查 HTML 命中链接为 ?raw=1#L 形式；真实点击 index.html 命中行，检查主 origin 源码页、hash 与高亮目标。
- **预期**：命中链接指向 /site/index.html?raw=1#L6；点击后主 origin source 页，hash=#L6，行锚点 #L6 与 .line-target/.source-target-line 高亮存在，不出现 Trust 拦截面。
- **实际**：未信任搜索命中含 `/site/index.html?raw=1#L6`；点击 → 主 origin source 页，hash #L6，`a.target#L6` 与 `.source-target-line` 高亮，代码第 6 行含 HTML second origin；无 Trust 拦截面。
- **证据**：[qa-b-16-html-search-hit.png](qa-b-16-html-search-hit.png)
- **结果**：✅ PASS（3/3 断言）

### S16 · 第二 origin 静态镜像边界：legacy 脚本/CSS、目录与内部路由 404、真实 MIME；主 origin 的 CSS 仍走源码页

- **操作**：打开 secondOrigin /site/legacy.html 验证经典脚本与 style.css；HTTP 检查第二 origin 的 /site/、/_nav、/search、_assets 均 404、CSS MIME；再在主 origin 直接导航 style.css，比较 Sec-Fetch-Dest: style 响应。
- **预期**：legacy #app=ok 且 body 颜色生效；第二 origin 目录/内部路由/资产 404，CSS=text/css；主 origin 直接导航 style.css 是 source 页，子资源请求才是 text/css。
- **实际**：secondOrigin legacy.html 200 text/html 无 CSP、#app=ok、body 颜色 `rgb(31, 35, 40)` 来自 style.css；secondOrigin 的 `/site/`、`/_nav?__mirador=nav`、`/search?__mirador=search`、`_assets` 全 404，app.css=text/css。主 origin 直开 style.css 为 source 页；`Sec-Fetch-Dest: style` 返回 text/css；`*/*` docs.js → javascript。
- **证据**：—（无截图；以断言实测值为证据）
- **结果**：✅ PASS（7/7 断言）

### S17 · 未信任 Markdown 拦截面：取消 / 仍要打开 / 一次性令牌刷新再拦截；压缩包内 Markdown 同样受控

- **操作**：未信任根 /security/ 点击 doc.md → 检查拦截面 → 点取消回目录 → 再点 doc.md → 点「仍要打开」→ 渲染文档 → 刷新 → 再次拦截；再进 /archives/sample.zip/docs/ 点击 a.md 验证同样用令牌打开。
- **预期**：拦截面显示路径 security/doc.md、取消/仍要打开；取消回 /security/；仍要打开后 URL 带 ?open= 且渲染 Trusted Doc；刷新后再次出现拦截面；包内 a.md 拦截面路径为 archives/sample.zip/docs/a.md，令牌后渲染 Archive A。
- **实际**：拦截面：h1 此目录尚未受信任、path=security/doc.md、取消=/security/、仍要打开=/security/doc.md?open=…；取消回目录；仍要打开后 page=doc、h1 Trusted Doc、body 含 secret doc body、URL 带 ?open=；刷新后令牌已消费再次拦截。压缩包内 a.md 拦截面 path=archives/sample.zip/docs/a.md，令牌后渲染 Archive A。
- **证据**：[qa-b-17-trust-interstitial.png](qa-b-17-trust-interstitial.png)、[qa-b-18-trust-opened.png](qa-b-18-trust-opened.png)
- **结果**：✅ PASS（6/6 断言）

### S18 · Trust/HTML/第二 origin 的 HTTP 边界矩阵（raw/download/view=1/隐藏文件/内部路由标记）

- **操作**：HTTP 校验：未信任 doc.md 拦截面、?raw=1 与 ?download=1 绕过、HTML ?view=1 重定向丢参数、?download=1 不重定向、第二 origin 暴露隐藏文件（已知 ADR 边界）、无标记内部路由 404；浏览器验证 ?raw=1 绕过、CSS 源码页与 ?view=1 交接。
- **预期**：raw/download 均绕过 Trust 且原字节一致；view=1 302 到第二 origin 同一路径且不带 view=1；HTML download=1 返回附件原文；secondOrigin 隐藏文件可读（ADR 0025）；/search 与 /_nav 无标记 404；浏览器三项符合。
- **实际**：未信任 doc.md 200 拦截面；?raw=1 为 source 页；?download=1 附件且字节与 fixture 一致。?view=1 → 302 到第二 origin 同路径且不含 view=1；HTML ?download=1 200 附件原文。secondOrigin `/.qa-hidden.txt` 200（ADR 0025 已知暴露）；无标记 /search、/_nav 404，带标记搜索 200。浏览器 raw 绕过、CSS 源码页、?view=1 交接均符合。
- **证据**：—（无截图；以断言实测值为证据）
- **结果**：✅ PASS（11/11 断言）

### S19 · --safe（可信根）：只列放行类型；压缩包/文本 404；HTML 仅源码；Markdown 仍渲染

- **操作**：安全模式服务上依次打开 /archives/、/encoding/、/site/、/layout/：检查列表过滤、无源码/zip 动作；点击 index.html 检查只是 source 页且无预览；点击 doc.md 检查渲染；直接访问 sample.zip/ 检查 404。
- **预期**：/archives/ 仅 docs 目录（无 zip、无 data-zip）；/encoding/ 仅 gbk.md 与 utf16.md；HTML 无 ?raw=1 行动作，点击得 source 页、无预览；Markdown 正常渲染；sample.zip/ 404 页面不存在。
- **实际**：safe 可信：/archives/ 仅 docs 目录（无 zip、无 data-zip）；/encoding/ 仅 gbk.md、utf16.md；/site/ 可见 HTML 但没有源码/zip 动作，点击 index.html 是 source 页（无预览、不运行原文）；/layout/doc.md 正常渲染 Layout Doc；sample.zip/ 404 错误页。
- **证据**：[qa-b-19-safe-site-listing.png](qa-b-19-safe-site-listing.png)、[qa-b-20-safe-html-source.png](qa-b-20-safe-html-source.png)
- **结果**：✅ PASS（7/7 断言）

### S20 · --safe + --untrusted：HTML 仅源码（不启动第二 origin 交接）；Markdown 仍走 Trust 令牌；压缩包不可见

- **操作**：安全模式未信任服务上：HTTP 检查 /site/index.html 非 302 且为 source 页；浏览器进入 index.html 检查同 origin 源码页、无预览；进 layout/doc.md 走拦截面并「仍要打开」；/archives/ 与 sample.zip/ 检查。
- **预期**：HTML 请求 200 无 Location、source-wrap，浏览器 origin 仍是主 origin、无预览；/layout/doc.md 先拦截面、令牌后渲染 Layout Doc；/archives/ 仅 docs，直接 sample.zip/ 404。
- **实际**：safe+untrusted：/site/index.html 200 无 Location、返回 source-wrap 源页；浏览器同 origin 源码页、无预览。layout/doc.md 先显示拦截面，令牌后渲染 Layout Doc；/archives/ 仅 docs；sample.zip/ 404。
- **证据**：—（无截图；以断言实测值为证据）
- **结果**：✅ PASS（6/6 断言）

### S21 · 严格 CSP（nonce-only）/ 内联脚本拦截 / SVG 直开 sandbox / 路径穿越与 symlink 逃逸

- **操作**：HTTP 读 CSP 与 nosniff；浏览器确认 app 岛运行后注入 blob 内联 <script> 检查被 CSP 拦截；直开 evil.svg 检查脚本不执行；检查 ../ 穿越、symlink 逃逸 403 且不泄露外部内容、隐藏目录不在主目录列表。
- **预期**：CSP 含 default-src none、script-src 仅 nonce（两次 nonce 不同）、无 script-src self；内联脚本 window.__qaCsp 保持 0；SVG 带 sandbox CSP 且 dataset.x 未设置；穿越 4xx；symlink 403 不含外部秘密；隐藏目录不列在目录（隐藏文件按实现可见，单独记录）。
- **实际**：CSP：default-src none、script-src 仅 nonce（两次响应 nonce 不同）、form-action/connect-src/frame-src/worker-src/base-uri/object-src 齐全、nosniff。动态内联 script 被拦截（window.__qaCsp 保持 0），app 岛已挂载。SVG 直开 CSP=sandbox… 且 dataset.x 未设置、contentType=image/svg+xml。穿越 4xx；symlink 403 且不含外部秘密；隐藏目录 .qa-hidden-dir 不列出（隐藏文件按实现列出，见观察）。
- **证据**：—（无截图；以断言实测值为证据）
- **结果**：✅ PASS（10/10 断言）

### S22 · 媒体预览：点击图片行 → dialog（2/4）→ PageDown/PageUp 切音频/图片 → 缩放/旋转快捷键 → Esc 焦点回归

- **操作**：在 /media/ 点击第一张图片行名称；检查 dialog/图片/counter；用 PageDown 切到音频、PageUp 回图片；点击「放大」，按 r、0、ArrowRight；Esc 关闭并检查焦点回到像素图行。
- **预期**：dialog open、图片 naturalWidth>0、计数 2/4；PageDown 后 audio + 3/4，PageUp 回 2/4；放大 125%，r 后 rotate(90deg)，0 后 100% 且 0deg，ArrowRight 有位移；Esc 关闭且 activeElement 在 pixel.png 行。
- **实际**：点击 pixel.png 行 → dialog open、2/4、图片 naturalWidth>0、has-nav；PageDown → audio + 3/4（paused）；PageUp → image + 2/4；点放大 → 125%；r → rotate(90deg)；0 → 100%/0deg；ArrowRight → transform 含 -20px；Esc 关闭、焦点回 pixel.png 行。
- **证据**：[qa-b-22-media-image.png](qa-b-22-media-image.png)
- **结果**：✅ PASS（8/8 断言）

### S23 · 媒体预览：视频行 metadata 点击 → 暂停/空格播放/再暂停；音频行同理；Esc 焦点回归

- **操作**：在 /media/ 点击 clip.mp4 行的修改时间区域开视频 viewer；等待元数据就绪，检查初始 paused；按空格播放再按空格暂停；Esc 关闭检查焦点。再点 tone.wav 行 metadata 检查音频并空格播放。
- **预期**：视频 dialog 打开、1/4、paused=true、readyState>=1；空格后 paused=false 且 currentTime 推进，再空格 paused=true；Esc 关闭焦点回 clip.mp4 行；音频 3/4、paused=true、空格后播放。
- **实际**：视频 meta 点击 → 1/4、paused、readyState≥1、prev 禁用；空格后 paused=false 且 currentTime 推进，再空格 paused=true；Esc 关闭焦点回 clip.mp4 行。音频 meta 点击 → 3/4、paused；空格后播放；Esc 关闭。
- **证据**：[qa-b-23-media-video.png](qa-b-23-media-video.png)、[qa-b-24-media-audio.png](qa-b-24-media-audio.png)
- **结果**：✅ PASS（7/7 断言）

### S24 · Markdown 图片点击 zoom 弹层（Esc 焦点回 a.zoom）+ PDF 点击内联（contentType=application/pdf）

- **操作**：在 /media/demo.md 点击第一张图片（a.zoom）；检查 dialog 名称/图片加载，Esc 关闭检查焦点回到锚点；回 /media/ 点击 sample.pdf 名称，检查浏览器落在 PDF 且 content-type 内联。
- **预期**：demo.md 有 2 个 a.zoom；点击后 dialog 名称 pixel、图片 naturalWidth=64；Esc 关闭焦点在 A.zoom；sample.pdf 点击后 URL /media/sample.pdf、document.contentType=application/pdf、HTTP 200 application/pdf 无附件头。
- **实际**：demo.md 有 2 个 a.zoom；点击 pixel 图片 → viewer（name=pixel、64px、无 playlist counter）；Esc 关闭焦点回 A.zoom。sample.pdf 点击 → `/media/sample.pdf`、document.contentType=application/pdf；HTTP 200 application/pdf、无附件头。
- **证据**：[qa-b-25-media-markdown-zoom.png](qa-b-25-media-markdown-zoom.png)、[qa-b-26-media-pdf.png](qa-b-26-media-pdf.png)
- **结果**：✅ PASS（5/5 断言）

### S25 · 编码检测：GBK Markdown 预览 / GBK 文本源码 / GBK CSS / 下载 charset / 搜索行定位

- **操作**：在 /encoding/ 依次点击 gbk.md、gbk.txt、gbk.css；检查检测编码标签、正文解码与复制 charset；HTTP 验证下载 charset；搜索「中文」点击 gbk.md 命中检查 #L1 定位。
- **预期**：gbk.md 渲染「中文标题」且标签 GBK（title 检测编码：GBK）；gbk.txt/gbk.css 是 source 页、GBK 标签、正文正确、#copy-file data-charset=GBK；下载 charset=gbk 原字节一致；搜索命中 /encoding/gbk.md#L1 并高亮中文。
- **实际**：gbk.md 解码中文标题/正文、芯片 GBK（title 检测编码：GBK）、顶栏 gbk.md；gbk.txt source 页 GBK、data-charset=GBK、正文正确；gbk.css source 页解码中文；下载字符集 charset=gbk 且字节一致；搜索「中文」命中 gbk.md#L1，点击后 .line-target 含中文标题。
- **证据**：[qa-b-27-encoding-gbk.png](qa-b-27-encoding-gbk.png)、[qa-b-28-encoding-gbk-source.png](qa-b-28-encoding-gbk-source.png)
- **结果**：✅ PASS（6/6 断言）

### S26 · 编码检测：UTF-16LE BOM（md/txt）标签；UTF-32 按二进制下载不预览且字节不变

- **操作**：依次点击 utf16.md、utf16le.txt 检查标签与正文；点击 utf32le.txt 观察下载（不进入预览），比较下载字节与 fixture；HTTP 检查 octet-stream。
- **预期**：utf16.md 渲染「UTF-16 标题」+ UTF-16LE BOM 标签；utf16le.txt source 页同标签；utf32le.txt 点击只落盘 utf32le.txt、页面留在 /encoding/、字节完全一致，响应 application/octet-stream。
- **实际**：utf16.md 渲染「UTF-16 标题」+ UTF-16LE BOM 标签；utf16le.txt source 页标签正确、copy charset=UTF-16LE；点击 utf32le.txt 仅落盘 utf32le.txt（字节一致、页面留在 /encoding/、无预览），响应 application/octet-stream。
- **证据**：[qa-b-29-encoding-utf16.png](qa-b-29-encoding-utf16.png)
- **结果**：✅ PASS（4/4 断言）

### S27 · 1440 桌面 Markdown：TOC 岛几何、1200 阅读行、点击 TOC 跳转与 scroll-spy、回到顶部

- **操作**：1440×900 打开 /layout/doc.md；测量主岛/TOC/顶栏位置与阅读行宽；点击 TOC 的 Section B 观察 scrollTop、active 与标题落点；点击 TOC 岛内「回到顶部」。
- **预期**：TOC 岛可见 7 链接、sticky island-head；TOC 右边=顶栏右边、与主岛间隙 32px、主岛左边=顶栏左边、正文宽≤1201；点击 Section B 后 scrollTop>0、active=section-b、标题落在 sticky 头下方；回顶后 scrollTop=0、active=layout-doc。
- **实际**：1440：hasToc/split=1、7 链接、island-head sticky；tocRight=topbarRight=1424、gap=32、proseW≤1201、tocW≈187、主岛左缘对齐顶栏；点 Section B → scroll=524、active=section-b、标题位于 sticky 头下方；点「回到顶部」→ scroll=0、active=layout-doc。
- **证据**：[qa-b-30-toc-desktop.png](qa-b-30-toc-desktop.png)、[qa-b-31-toc-section-b.png](qa-b-31-toc-section-b.png)
- **结果**：✅ PASS（4/4 断言）

### S28 · 1200 细轨（点击展开大纲/选择/Esc 焦点）与 1000 内联目录（展开 details + 点击跳转）

- **操作**：1200×900 打开 doc.md：检查细轨显示、点击按钮展开大纲、点击 Section B、再开并 Esc 关闭检查焦点；1000×900：检查内联目录、点 summary 展开、点击 Section B。
- **预期**：1200：toc-island 隐藏、toc-rail-btn 可见；pop 打开含 7 链接；点击后 pop 关闭、scroll>0、active=section-b；Esc 关闭 pop 且 activeElement 为 toc-rail-btn。1000：inline 可见、rail/island 隐藏；details 展开、点击后 scroll>0 且 active=section-b。
- **实际**：1200：toc-island/inline 隐藏、细轨可见；点细轨 → pop 7 链接；点 Section B → 滚动且 pop 关闭、active=section-b；再开并按 Esc → pop 关闭、activeElement=toc-rail-btn、aria-expanded=false。1000：inline 可见、rail/island 隐藏；点 summary 展开，点 Section B → scroll≈846、active=section-b。
- **证据**：[qa-b-32-toc-rail-pop.png](qa-b-32-toc-rail-pop.png)、[qa-b-33-toc-inline.png](qa-b-33-toc-inline.png)
- **结果**：✅ PASS（6/6 断言）

### S29 · 长文档 TOC（60 标题）滚动 spy 到底；鼠标点击首标题（发现 BUG：ripple 压缩 flex 项导致 click 落空）与键盘 Enter 对照；no-toc 单列

- **操作**：1440×900 打开 long.md：确认 60 链接，鼠标滚轮滚到底，检查 active 到 Long Section 60 且 TOC 列表已滚动；对首标题链接做真实 mousePressed/mouseReleased 并记录按下期间高度；随后 focus 首链接按 Enter 对照；再打开 no-toc.md 检查无 TOC、单列。
- **预期**：long.md 60 个 .toc-link、初始 active 为第一个；滚到底后 active=Long Section 60、toc-island-list scrollTop>0；鼠标点击应 scrollTop≈0、active=首项（实际失败：mousedown 加 .is-rippling 后 flex 项 36px→16px，click 落到 nav）；键盘 Enter 应可回顶。no-toc：body 无 hasToc/split、.shell.no-toc、TOC 岛隐藏、无 .toc-link、正文与顶栏右缘对齐。
- **实际**：long.md 60 链接、初始 active=Long Section 01；滚轮滚到底 active=Long Section 60、TOC 列表 auto scroll。鼠标点击首标题失败（实测见 BUG-01）：按下时链接 36→16px、指针下变 Long Section 02；释放后 scroll 仍 6092、active 仍 long-section-60。键盘 Enter 对照 → scroll≈36、active=long-section-01。no-toc：无 hasToc/split、shell.no-toc、TOC 隐藏/0 链接、单列。
- **证据**：[qa-b-34-toc-long-bottom.png](qa-b-34-toc-long-bottom.png)、[qa-b-34b-toc-ripple-pressed.png](qa-b-34b-toc-ripple-pressed.png)、[qa-b-34c-toc-click-after-bug.png](qa-b-34c-toc-click-after-bug.png)、[qa-b-35-toc-no-toc.png](qa-b-35-toc-no-toc.png)
- **结果**：❌ FAIL（BUG-01）（6/7 断言）
  - 失败断言：BUG：长文档 TOC 岛鼠标点击首标题应回到顶部并 active=首项（实际 click 落空） — 点击后 scroll=6092（max=6092）、active=long-section-60；按下时指针下元素“Long Section 02”

### S30 · 主题切换：外观浮层 → 深色 → 苔绿色板 → 刷新保持 → 切回跟随系统/潮蓝 → prefers-color-scheme 深色

- **操作**：1440×900 打开 doc.md 并清空 localStorage；点外观按钮打开浮层，点深色、苔绿；Esc 关闭检查焦点；刷新验证保持；切回 system/tide；模拟 prefers-color-scheme: dark 刷新验证跟随；最后清理存储。
- **预期**：初始 tide/跟随系统；浮层 6 色板 3 模式且 system 选中；深色后 data-theme=dark、localStorage=dark、背景变化、状态含深色；moss 后 data-palette=moss 且 primary token 变化；Esc 焦点回按钮；刷新保持；system 下模拟深色背景变暗；清理后恢复 tide。
- **实际**：初始 tide/系统；浮层 6 色板 3 模式、system 选中；点深色 → data-theme=dark、localStorage=dark、状态「主题：深色」、背景变化；点苔绿 → data-palette=moss、primary 变化、localStorage=moss；Esc 回焦 appearance-toggle；刷新保持 dark+moss（样式一致）；切回 system/tide 更新；模拟 prefers-color-scheme: dark 背景变深；清 localStorage 后恢复默认潮蓝浅色。
- **证据**：[qa-b-36-theme-dark-moss.png](qa-b-36-theme-dark-moss.png)
- **结果**：✅ PASS（9/9 断言）

### S31 · 响应式断点 1280/1279/1100/1099/901/900/390；390 移动菜单/信息/appearance；320 长面包屑；390 宽表格

- **操作**：依次设置 1280/1279/1100/1099/901/900/390 宽度打开 doc.md，测量 TOC 形态与横向溢出；390 下点击「信息」「更多」「外观」检查浮层与 7 个动作；320 打开长路径文档检查面包屑增高；390 打开 wide-table.md 检查表格容器。
- **预期**：≥1280 常驻岛（1280 缝隙 32px 与顶栏右对齐）；1279/1100 细轨；1099/901/900/390 内联；各宽度无横向溢出。390：信息面板 5 chip 全可见在视口内，更多 7 个动作，外观浮层在视口内且 Esc 归焦；320 长面包屑高 >38 且在正文上方；wide-table 无页面溢出、容器可横向滚动。
- **实际**：断点：1280 常驻岛（gap=32、右缘对齐）、1279/1100 细轨、1099/901/900/390 内联，全部无横向溢出。390：藏 meta、5 个元信息 chip 全可见且在视口内、更多 7 个动作齐全、外观浮层在视口内且 Esc 归焦；320 长路径面包屑 gapH>38 且在正文上方；390 wide-table 页面无溢出、容器 overflowX=auto。
- **证据**：[qa-b-37-mobile-meta.png](qa-b-37-mobile-meta.png)、[qa-b-38-mobile-more.png](qa-b-38-mobile-more.png)、[qa-b-39-mobile-appearance.png](qa-b-39-mobile-appearance.png)、[qa-b-40-mobile-long-crumb.png](qa-b-40-mobile-long-crumb.png)、[qa-b-41-mobile-wide-table.png](qa-b-41-mobile-wide-table.png)
- **结果**：✅ PASS（11/11 断言）

### S32 · 顶栏搜索：文档页带 dir=layout 范围提交；压缩包页提交回退全局（范围参数被忽略）观察

- **操作**：1440 打开 /layout/doc.md，点击顶栏搜索图标，输入 Layout 并按 Enter；检查搜索 URL 带 dir=layout、表单隐藏 dir、结果全在 /layout/。再在 /archives/sample.zip/docs/ 用同样方式搜索 Archive，记录范围表现。
- **预期**：文档页：URL ?__mirador=search&dir=layout&q=Layout，搜索页表单 dir=layout，结果均来自 /layout/。压缩包页：隐藏 dir=archives/sample.zip/docs 被提交，但搜索页忽略无效虚拟目录并返回全局结果、表单无 dir；无错误（记录为低严重度 UX 疑点）。
- **实际**：文档页顶栏搜 Layout → 提交 URL 含 `dir=layout`，搜索页隐藏 dir=layout，7 条结果全部 `/layout/`。压缩包页顶栏搜 Archive → 隐藏 dir=archives/sample.zip/docs 被提交，URL 带 dir 参数，但搜索页忽略该虚拟目录：表单无 dir，结果为全局（含 /archives/docs/a.md 等）。→ OBS-01。
- **备注**：观察（低严重度 UX 疑点，非拆分回归）：压缩包虚拟目录页的顶栏搜索把 dir=archives/sample.zip/docs 带入搜索 URL；search_scope_rel 把不存在的虚拟目录判为无效并回退全局，搜索页表单随即丢掉 dir，但地址栏仍保留该参数。用户从压缩包页搜索得到的是全库结果，与“当前目录”预期不一致。
- **证据**：[qa-b-42-search-scoped.png](qa-b-42-search-scoped.png)、[qa-b-43-search-from-archive.png](qa-b-43-search-from-archive.png)
- **结果**：✅ PASS（6/6 断言）

### S33 · 404 错误页壳 + 「返回首页」；逐页身份/岛清单/顶栏搜索范围矩阵（browse/page 拆分核心）

- **操作**：打开 /missing 检查 404 错误页并用鼠标点击返回首页；随后用 HTTP 抓取 dir/doc/source/search/other 与未信任 trust/raw 页面，核对 data-page、data-islands、current-path、面包屑、顶栏标题、island-head、搜索 dir、meta 图标与 nonce。
- **预期**：错误页：empty-state、页面不存在、data-page=other、无面包屑/无 island-head、有返回首页，点击回 /。矩阵：目录/压缩包根/文档/源码/搜索/错误/未信任 trust/未信任 HTML 源码的 page、islands、path、crumb、topbar-title、island-head、dir、meta 数量全部符合预期；所有页面无空 data-icon、有 nonce 脚本、title 以 · mirador 结尾。
- **实际**：404 错误页：empty-state/h1 页面不存在/other 页/无面包屑/无 island-head/有返回首页；点击返回 `/`。10 个页面案例的 data-page、islands、current-path、crumbs、topbar-title、island-head、搜索 dir、meta 数全部与预期一致；所有页面无空 data-icon、≥1 nonce script、title 以「· mirador」结尾。
- **备注**：页面身份矩阵：根目录 /=dir[9岛]；layout 目录=dir[9岛]；压缩包虚拟根=dir[10岛]；Markdown 文档=doc[13岛]；无标题文档 no-toc=doc[13岛]；Markdown 源码页=source[10岛]；搜索页=search[5岛]；404 错误页=other[5岛]；未信任 Trust 拦截面=other[5岛]；未信任 HTML 源码页=source[10岛]
- **证据**：[qa-b-44-error-404.png](qa-b-44-error-404.png)
- **结果**：✅ PASS（6/6 断言）

## 5. 补充：browse/page 拆分页面身份矩阵（S33 实测）

| 页面 | data-page | data-islands | current-path | 面包屑 | topbar 标题 | island-head | 顶栏搜索 dir | meta 数 |
|---|---|---|---|---|---|---|---|---|
| `/`（根目录） | dir | appearance nav search dirrows dirzip media more totop scrollbar | — | 有 | — | 无 | — | 0 |
| `/layout/` | dir | 同上 | layout | 有 | — | 无 | layout | 0 |
| `/archives/sample.zip/` | dir | appearance nav search islandhead more dirrows dirzip media totop scrollbar | archives/sample.zip | 有 | — | 有 | archives/sample.zip | 0 |
| `/layout/doc.md` | doc | appearance nav search islandhead more totop scrollbar filetools toc code linetarget media export | layout/doc.md | 有 | doc.md | 有 | layout | 5 |
| `/layout/no-toc.md` | doc | 同上（TOC 由 JS 隐藏） | layout/no-toc.md | 有 | no-toc.md | 有 | layout | 5 |
| `/layout/doc.md?raw=1` | source | appearance nav search islandhead more totop scrollbar filetools source minimap | layout/doc.md | 有 | doc.md | 有 | layout | 5 |
| `/search?__mirador=search&q=Layout` | search | appearance nav search totop scrollbar | — | 有 | — | 无 | — | 0 |
| `/missing` | other | appearance nav search totop scrollbar | — | 无 | — | 无 | — | 0 |
| 未信任 `/security/doc.md`（Trust） | other | appearance nav search totop scrollbar | — | 无 | — | 无 | — | 0 |
| 未信任 `/site/index.html?raw=1` | source | appearance nav search islandhead more totop scrollbar filetools source minimap | site/index.html | 有 | index.html | 有 | site | 5 |

10 个案例全部与预期一致；所有页面无空 `data-icon=""`、≥1 个 nonce `<script>`、`<title>` 以 `· mirador` 结尾。

## 6. 基线（既有模块测试）

```
cd /tmp/mirador-qa-refactor-b
MIRADOR_BIN=/tmp/mirador-qa-9f299fc-bin node tests/run-feature.mjs html archives media encoding layout security --jobs 2
# FEATURE SUITES: 6 modules, PASS=140, FAIL=0 (14.3s)
```

## 7. 复现与清理

- 重跑 QA-B：`cd /tmp/mirador-qa-refactor-b && MIRADOR_BIN=/tmp/mirador-qa-9f299fc-bin node qa-b-run.mjs`（约 2 分钟；自行创建/删除临时夹具根、下载目录与临时 Chrome profile；4 个 server 在 `finally` 中 `stop()`，浏览器 `close()`）。
- 本轮最终运行退出码 0（脚本内部汇总；`TOTAL: 33 scenarios, 32 passed, 1 failed; checks 202/203`）。结束后确认本 worktree 下无残留 mirador/Chrome 进程（其他 worktree 的 qa-a/qa-c 进程未触碰）。
- 已清理早期 probe 遗留的 QA-B 实例（端口 50280/50283/51340/52087-52093/53089 等）与 Chrome 进程；临时 `/tmp/qa-b/root` 为早期手工探针用副本，不是 tracked 夹具。
- `git status --short`：仅新增未跟踪的 `qa-b-run.mjs`、`qa-b-results.json`、`qa-b-*.png`、`report.md`（以及原本就未跟踪的 `web/node_modules`）；**无 tracked 文件改动、无 commit、无 push/PR**。

## 8. 证据文件索引

- 结果 JSON（每条断言名称/通过/实际值，场景 steps/expected/notes/evidence）：[qa-b-results.json](qa-b-results.json)
- 复现脚本（真实 CDP 交互）：[qa-b-run.mjs](qa-b-run.mjs)
- 截图 45 张：`qa-b-01`…`qa-b-44`（`qa-b-34b` 为 BUG-01 按下瞬间；`qa-b-34c` 为点击后仍停在底部；`qa-b-34b/34c` 为 BUG-01 专用证据）。

