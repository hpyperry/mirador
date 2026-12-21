# QA-A 独立集成回归报告 — 9f299fc（server.rs 五刀 + settings_ui 拆分后）

- **日期**：2026/12/21 22:37:28（Asia/Shanghai）
- **被测提交**：`9f299fc` — refactor: 拆分 server.rs——抽出 page 页面外壳与 PageHead 子域 (#174) (#180)
- **被测二进制**：`/tmp/mirador-qa-9f299fc-bin`（固定 `MIRADOR_BIN`，未现场构建）
- **工作目录**：`/tmp/mirador-qa-refactor-a`（detached `9f299fc`；**未改写任何 tracked 文件**）
- **功能范围**：home、目录页与面包屑、全站导航（展开/懒加载/悬停预取/深链脊柱/持久化）、全局搜索（浮层、dir 范围、光标分页、结果→目标）、Markdown 渲染/TOC/行定位、源码页（行锚点、页内查找、高亮、分块）、复制按钮（代码块、全文、GBK 解码）
- **方法**：真实 headless Chrome + CDP `Input.*` 模拟输入——`Input.dispatchMouseEvent`（真实点击/悬停/滚轮）、`Input.insertText`（输入）、`Input.dispatchKeyEvent`（Enter / Shift+Enter / Escape / `/`）；用 `tests/features/harness.mjs` 的 `startServer` / `launchBrowser` 起真实二进制；断言来自只读 `Runtime.evaluate`、计算样式、`performance`、CDP Network 事件与剪贴板读取，不用 JS 注入改 DOM 状态。
- **环境**：macOS 27.2.1 (arm64)，Google Chrome 159.0.8154.108，Node v22.22.3；视口：桌面 1440×900、细轨 1180×800、移动 390×844
- **夹具**：临时自建 `/tmp/mirador-qa-a-root`（未进仓库）——`docs/guide.md`（渲染/行定位/代码复制）、`docs/long.md`（53 个标题）、`batch/`（45 个同名关键词文件，触发光标分页）、`source/demo.rs`（8 处 add）、`source/chunked.ts`（308508 B / 620 行，2 块）、`gbk.txt`（GBK 编码）、4 层深链 `level1/…/deep.md`、`page.html`、`a#b.md` 等

## 0. 结论

- **场景**：25 个（≥20 要求满足）；**断言**：101 条，**通过 100 / 失败 1**。唯一失败项即下方 BUG-01（既有 UI 缺陷，非本次拆分引入）。
- **截图**：39 张，位于 `/tmp/mirador-qa-refactor-a/qa-a-evidence/`；另有 BUG-01 的 4 帧标注动图 `S15-toc-bug.gif` 与 4 张指针过程截图。
- **运行期诊断**：控制台/未捕获异常 **0** 条；非本站请求 **0** 条（共捕获同源请求 629 条）。全程无 console error、无外部资源请求。
- **拆分回归结论**：nav / search / source / page / browse 五个拆分文件的外部行为与既有 feature 断言口径一致；未发现由 9f299fc 及 #170–#174 拆分引入的功能回归。唯一失败是独立的既有页面层（web/src）缺陷。

## 1. 发现（bugs / 观察 / 工具链）

### BUG-01 — ≥1280px 常驻 TOC 岛：真实点击目录链接不跳转（pointerdown ripple 使 flex 项收缩，mouseup 落到下一标题）

- **严重度**：中高（P2；默认宽屏桌面 TOC 主导航失效，可绕过）
- **模块**：markdown / toc / 状态层 ripple（web/src/styles/app.css + web/src/app.ts）
- **是否既有缺陷（非本次拆分引入）**：不是本次拆分引入（既有缺陷）。9f299fc 与 #170–#174 的 4 个拆分提交只改了 src/server*.rs 与 tests/code-size-baseline.json；`git diff --name-only 2a4f772..9f299fc -- web/src` 为空（0 个文件）。`git log -S "is-rippling"` / `-S "toc-island-list"` 显示相关 ripple 与 TOC 岛 flex 布局来自更早的 310f2a0（#133，Material 3 设计系统）与 1edbd1b（3.3.0）；与本次 server 拆分无关。
- **复现步骤**：
  1. 以 1440px 宽打开任意有多个标题的 Markdown 文档（本 QA 用 /docs/long.md，53 个标题）。
  2. 在右侧常驻 TOC 岛中，用鼠标普通单击任意一个不是“最后一项”的目录链接（例如「第 10 节 章节目标」）。
  3. 观察：正文 content-card.scrollTop 不变化、TOC 高亮不变、URL hash 不变。
  4. 按住鼠标左键（pointerdown）瞬间可见该链接高度从 36px 塌到 16px；松开时鼠标已在下一标题链接上，click 事件目标是 .toc-island-list 而非链接。
- **期望**：点击 TOC 岛条目应调用 TOC 的 select()：滚动 content-card 到对应标题并把 active 设置到该条目。
- **实际**：点击无效。S15 实测：点击「第 10 节 章节目标」后 scrollTop=0（点击前 0），active 仍为「长文档目录测试」；pointerdown 后链接高度 36→16px，elementFromPoint 变成“第 20 节 子标题”链接；click target=nav.toc-island-list。
- **根因**：.toc-island-list 是 flex column + overflow:auto 的固定高度滚动容器；.toc-link 作为 flex 子项默认 flex-shrink:1、min-height:auto。initRipple() 在 pointerdown 给 host 加 .is-rippling（overflow:hidden），使 flex 子项的自动最小高度变为 0，因此当前链接被压缩 36→16px，其余链接整体上移 20px；mouseup 落在位移后的另一条链接上，click 的目标变成列表容器，Preact 的 onClick 不触发。在链接顶部 3px 边缘点击（收缩后仍落在链接内）可正常跳转，证实了该因果。
- **绕过**：点击 TOC 链接最上方约 16px 区域；或使用 1100–1279px 细轨浮层 / <1100px 内联目录；或直接滚动正文。
- **证据**：[S15-toc-click-fail.png](qa-a-evidence/S15-toc-click-fail.png)、[S15-toc-topedge.png](qa-a-evidence/S15-toc-topedge.png)、[S15-toc-scrollspy.png](qa-a-evidence/S15-toc-scrollspy.png)
- **建议（未改代码）**：给 .toc-island .toc-link 加 flex:0 0 auto / flex-shrink:0，或把 ripple 的 overflow 限制在 ::before 上而不改变 host 的 flex 尺寸（或 .is-rippling 仅对非 flex 子项生效）。

### OBS-01 — 搜索 dir 范围是“当前目录优先 + 同目录先扫”，不是排除其他目录；搜索页没有可见的范围提示（仅隐藏 input 与排序）

- **严重度**：观察（非 bug，符合既有测试口径）
- **模块**：—
- **期望**：按 tests/features/search.test.mjs 的既有断言，“current directory results rank before other results”；本次未把此行为当 bug。
- **证据**：[S08-search-scoped.png](qa-a-evidence/S08-search-scoped.png)、[S11-search-batch1.png](qa-a-evidence/S11-search-batch1.png)

### BUG-01 补充测量（独立复核脚本 `qa-a/toc-bug-evidence.mjs`）

| 阶段 | 目标链接高度 | 目标元素 rect.top | 鼠标下元素（elementFromPoint） | content-card.scrollTop | TOC active |
| --- | ---: | ---: | --- | ---: | --- |
| before（悬停/未见 ripple） | 36px | 459 | toc-link toc-h2 · 第 10 节 章节目标 | 0 | 长文档目录测试 |
| mousedown（ripple 出现，链接收缩） | 16px | 459 | toc-link toc-h3 · 第 10 节 子标题 | 0 | 长文档目录测试 |
| mouseup 后（未滚动） | 16px | 459 | toc-link toc-h3 · 第 10 节 子标题 | 0 | 长文档目录测试 |
| 同条目点击顶部 3px 边缘后（正常滚动） | 36px | 459 | toc-link toc-h2 active · 第 10 节 章节目标 | 2692 | 第-10-节-章节目标 |

- 视口 / 点击位置：1440x900；目标链接 rect: left=1245, top=459, width=171, height=36；点击中心 (1330, 477)；同一链接顶部 3px 边缘 (1330, 462)
- 4 帧标注动图（before → mousedown → mouseup → 顶部边缘可用的对照）：[S15-toc-bug.gif](qa-a-evidence/S15-toc-bug.gif)
- 截图：[S15-bug-01-before.png](qa-a-evidence/S15-bug-01-before.png)
- 截图：[S15-bug-02-mousedown.png](qa-a-evidence/S15-bug-02-mousedown.png)
- 截图：[S15-bug-03-mouseup.png](qa-a-evidence/S15-bug-03-mouseup.png)
- 截图：[S15-bug-04-topedge-after.png](qa-a-evidence/S15-bug-04-topedge-after.png)

关键帧（mousedown，ripple 收缩后链接 16px、mouseup 将落在下一条）：

![BUG-01 mousedown](qa-a-evidence/S15-bug-02-mousedown.png)

### 工具链说明（不是产品 bug 证据）— 早期自定义 probe 卡死已定位

排查过程中早期 `probe10.mjs` 曾卡在 `page.goto(/docs/long.md)` 之后（lead 已结束该进程）。复盘确认：在 headless Chrome 中通过 CDP 发送**合成 Escape** 后，`document.visibilityState` 变成 `hidden`（`document.hasFocus()` 仍为 true）；此后 IntersectionObserver 不再回调，`Input.dispatchMouseEvent` 永远不返回，而 `Runtime.evaluate` 仍可用；再导航到新文档也保持 hidden。`Page.bringToFront` 可将 visibility 恢复为 `visible`，随后一切正常（probe17/18 已复现并验证）。因此 probe10 之后看到的「分块源码页 source island 未挂载 / 滚轮超时」是同一 headless 工具现象，**不是产品 bug**。
最终 QA 脚本对每次合成 Escape 后自动 `Page.bringToFront`，并给 `goto` / `evaluate` / `waitFor` / `point` / `screenshot` / CDP `send` 全部加了 `Promise.race` 硬超时；最终一轮 25 场景无卡死、无超时。

## 2. 统计与场景总览

- 场景 **25** 个；断言 **101** 条：**通过 100**，**失败 1**；截图 **39** 张。
- 失败断言：S15「S15 [BUG] 真实点击 TOC 岛条目「第 10 节 章节目标」应滚动到该节并激活」。

| ID | 场景 | 类别 | 断言（通过/总） | 结果 | 截图 |
| --- | --- | --- | ---: | --- | --- |
| S01 | 首页入口：顶栏 home 图标、根目录与面包屑 | home 首页 | 4/4 | PASS | [S01-home-root.png](qa-a-evidence/S01-home-root.png) |
| S02 | 目录页：文件夹/文件名/元信息点击、面包屑与返回高亮 | 目录/面包屑 | 5/5 | PASS | [S02-docs-dir.png](qa-a-evidence/S02-docs-dir.png) [S02-return-highlight.png](qa-a-evidence/S02-return-highlight.png) |
| S03 | 目录页：排序按钮（大小升/降、名称升）与滚动粘性表头 | 目录/面包屑 | 5/5 | PASS | [S03-sort-size.png](qa-a-evidence/S03-sort-size.png) [S03-sticky-head.png](qa-a-evidence/S03-sticky-head.png) |
| S04 | 目录页：长列表滚动后进入文件，面包屑返回保留滚动并高亮目标行 | 目录/面包屑 | 3/3 | PASS | [S04-return-row.png](qa-a-evidence/S04-return-row.png) |
| S05 | 全站导航：默认关闭→打开→逐层展开→悬停预取→导航文件 | 全站导航 / 历史 | 7/7 | PASS | [S05-nav-open.png](qa-a-evidence/S05-nav-open.png) [S05-nav-expanded.png](qa-a-evidence/S05-nav-expanded.png) |
| S06 | 全站导航：深链自动展开脊柱、Escape 关闭并归还焦点、点遮罩关闭 | 全站导航 / 历史 | 3/3 | PASS | [S06-deep-spine.png](qa-a-evidence/S06-deep-spine.png) |
| S07 | 全站导航：目录行只展开、文件行才导航，展开状态持久化 | 全站导航 / 历史 | 5/5 | PASS | [S07-nav-root.png](qa-a-evidence/S07-nav-root.png) |
| S08 | 全局搜索：/ 快捷键打开、输入回车、目录优先、命中高亮与行定位、后退 | 搜索 / dir 范围 / 光标分页 | 6/6 | PASS | [S08-search-scoped.png](qa-a-evidence/S08-search-scoped.png) [S08-line-target.png](qa-a-evidence/S08-line-target.png) |
| S09 | 全局搜索：点击搜索按钮打开、输入关键词、点击提交、文件名结果打开 | 搜索 / dir 范围 / 光标分页 | 3/3 | PASS | [S09-search-filename.png](qa-a-evidence/S09-search-filename.png) |
| S10 | 搜索页：三击全选改词、回车重新搜索 | 搜索 / dir 范围 / 光标分页 | 2/2 | PASS | [S10-research.png](qa-a-evidence/S10-research.png) |
| S11 | 搜索：从 batch/ 目录发起范围搜索，真点击「继续搜索」追加 40→45 条 | 搜索 / dir 范围 / 光标分页 | 2/2 | PASS | [S11-search-batch1.png](qa-a-evidence/S11-search-batch1.png) [S11-search-batch2.png](qa-a-evidence/S11-search-batch2.png) |
| S12 | Markdown 渲染：标题 id/锚点、表格对齐、任务列表、代码语言、图片与相对链接点击 | Markdown 渲染 / 行定位 | 2/2 | PASS | [S12-markdown-guide.png](qa-a-evidence/S12-markdown-guide.png) |
| S13 | Markdown 代码块复制按钮：剪贴板内容、已复制状态与 1.2s 回退 | 复制按钮 | 4/4 | PASS | [S13-code-copied.png](qa-a-evidence/S13-code-copied.png) |
| S14 | 全文复制按钮（当前版本）：fetch ?download=1、剪贴板逐字节一致、状态回退、GBK 解码 | 复制按钮 | 5/5 | PASS | [S14-copy-done.png](qa-a-evidence/S14-copy-done.png) [S14-gbk-copy.png](qa-a-evidence/S14-gbk-copy.png) |
| S15 | Markdown TOC 岛（1440px）：真实点击失效 bug、边缘点击、回到顶部、滚动高亮 | TOC | 5/6 | **FAIL×1** | [S15-toc-click-fail.png](qa-a-evidence/S15-toc-click-fail.png) [S15-toc-topedge.png](qa-a-evidence/S15-toc-topedge.png) |
| S16 | TOC 细轨（1180px）：刻度悬停浮层、按钮展开大纲、点击跳转、关闭 | TOC | 5/5 | PASS | [S16-toc-tip.png](qa-a-evidence/S16-toc-tip.png) [S16-toc-pop.png](qa-a-evidence/S16-toc-pop.png) |
| S17 | 移动端（390px）：内联 TOC 展开/跳转、按 / 进入搜索页 | TOC | 4/4 | PASS | [S17-toc-mobile.png](qa-a-evidence/S17-toc-mobile.png) [S17-mobile-search.png](qa-a-evidence/S17-mobile-search.png) |
| S18 | Markdown 行定位：直接打开 #L67 定位代码围栏内行并临时高亮 | Markdown 渲染 / 行定位 | 2/2 | PASS | [S18-line-target.png](qa-a-evidence/S18-line-target.png) |
| S19 | 源码页：标题/元信息/语法高亮、行号锚点真实点击定位与源码操作 | 源码页 / 高亮 / 分块 | 2/2 | PASS | [S19-line-target.png](qa-a-evidence/S19-line-target.png) |
| S20 | 源码页页内查找：打开聚焦、输入、Enter/Shift+Enter、上/下按钮、Esc 清除、按钮切换 | 页内查找 | 9/9 | PASS | [S20-find-active.png](qa-a-evidence/S20-find-active.png) |
| S21 | 源码页全文复制：剪贴板与源文件一致、data-tip/class 状态、重置、可重复复制 | 复制按钮 | 3/3 | PASS | [S21-source-copy.png](qa-a-evidence/S21-source-copy.png) |
| S22 | 大源码分块：初始只渲染首块、滚轮到底懒加载末块并高亮、#L600 定位末块 | 源码页 / 高亮 / 分块 | 3/3 | PASS | [S22-chunk-top.png](qa-a-evidence/S22-chunk-top.png) [S22-chunk-bottom.png](qa-a-evidence/S22-chunk-bottom.png) |
| S23 | 移动端（390px）：目录列表、导航抽屉打开/关闭、导航进入文件、目录行点击 | 移动端 | 5/5 | PASS | [S23-mobile-nav.png](qa-a-evidence/S23-mobile-nav.png) [S23-mobile-doc.png](qa-a-evidence/S23-mobile-doc.png) |
| S24 | 搜索结果：文本文件命中 → 源码页 #L2 行定位 | 搜索 / dir 范围 / 光标分页 | 2/2 | PASS | [S24-search-source-line.png](qa-a-evidence/S24-search-source-line.png) |
| S25 | 浏览器历史：目录→文档真实点击后 history.back/forward 恢复各页 | 全站导航 / 历史 | 4/4 | PASS | [S25-history-forward.png](qa-a-evidence/S25-history-forward.png) |

## 3. 场景明细（操作 → 预期 → 实际 → 证据）

### S01 — 首页入口：顶栏 home 图标、根目录与面包屑

- 类别：home 首页；断言：4/4；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S01 打开文档页后顶栏文件名、正文 H1 与面包屑正确 | topbar=guide.md；正文 h1=QA 验收指南；crumbs=[根目录, docs, guide.md] | {"title":"guide.md","h1":"QA 验收指南","crumbs":["mirador-qa-a-root","docs","guide.md"]} | PASS | — |
| 2 | S01 点击顶栏 home 图标返回根目录 | path=/ 且根目录列表可见（>=12 行，>=7 个目录） | {"path":"/","dirs":7,"files":6,"head":true,"currentDir":"1","title":"mirador-qa-a-root · mirador"} | PASS | — |
| 3 | S01 根目录点击 welcome.md 进入文档 | path=/welcome.md；H1=根目录入口 | {"path":"/welcome.md","h1":"根目录入口","crumbLinks":1} | PASS | — |
| 4 | S01 文档页再次点击 home 图标回首页 | path=/ | / | PASS | — |

**截图证据**：
- [S01-home-root.png](qa-a-evidence/S01-home-root.png) — 根目录（home 入口）


### S02 — 目录页：文件夹/文件名/元信息点击、面包屑与返回高亮

- 类别：目录/面包屑；断言：5/5；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S02 点击 docs 目录行名称进入目录 | path=/docs/；行含 guide.md/long.md/plain.txt/img.png；crumb current=docs | {"path":"/docs/","rows":["guide.md","img.png","long.md","plain.txt"],"current":"docs","crumbsLinks":["mirador-qa-a-root"]} | PASS | — |
| 2 | S02 点击 guide.md 文件名打开文档，面包屑链完整 | crumbs=[mirador-qa-a-root, docs, guide.md] | ["mirador-qa-a-root","docs","guide.md"] | PASS | — |
| 3 | S02 点击面包屑 docs 返回目录并按来源文件高亮行 | guide.md 行带 is-return | {"path":"/docs/","ret":"guide.md"} | PASS | — |
| 4 | S02 点击 plain.txt 行的大小元信息仍打开源文件页 | path=/docs/plain.txt；data-page=source | {"path":"/docs/plain.txt","page":"source","title":"plain.txt"} | PASS | — |
| 5 | S02 特殊文件名 a#b.md 行点击后路由正确编码 | pathname=/a%23b.md，页面标题 a#b.md | {"path":"/a%23b.md","title":"a#b.md","h1":"特殊文件名"} | PASS | — |

**截图证据**：
- [S02-docs-dir.png](qa-a-evidence/S02-docs-dir.png) — docs 目录页
- [S02-return-highlight.png](qa-a-evidence/S02-return-highlight.png) — 从 guide.md 面包屑返回，guide.md 行高亮


### S03 — 目录页：排序按钮（大小升/降、名称升）与滚动粘性表头

- 类别：目录/面包屑；断言：5/5；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S03 点击大小排序：升序并更新 aria-sort 与行顺序 | aria-sort=ascending；文件按 data-size 升序 | {"sort":"ascending","order":[["gbk.txt",18],["a#b.md",54],["zeta.txt",93],["alpha.md",130],["page.html",140],["welcome.md",277]]} | PASS | — |
| 2 | S03 再次点击大小排序：降序 | aria-sort=descending；文件大小非增 | {"sort":"descending","order":[277,140,130,93,54,18]} | PASS | — |
| 3 | S03 点击名称排序：恢复升序（目录在前，文件按名称） | aria-sort=ascending；文件名称升序 | {"sort":"ascending","order":["a#b.md","alpha.md","gbk.txt","page.html","welcome.md","zeta.txt"]} | PASS | — |
| 4 | S03 初始文件顺序按名称升序（对照） | 名称升序 | ["a#b.md","alpha.md","gbk.txt","page.html","welcome.md","zeta.txt"] | PASS | — |
| 5 | S03 目录滚动后表头保持 sticky 且未滚动整页 | content-card.scrollTop>0；.dir-head 顶部贴合 content-card 顶部 | {"top":1992,"headTop":108,"cardTop":108,"position":"sticky","winY":0} | PASS | — |

**截图证据**：
- [S03-sort-size.png](qa-a-evidence/S03-sort-size.png) — 按大小升序排序后的根目录
- [S03-sticky-head.png](qa-a-evidence/S03-sticky-head.png) — batch/ 滚动后表头粘性


### S04 — 目录页：长列表滚动后进入文件，面包屑返回保留滚动并高亮目标行

- 类别：目录/面包屑；断言：3/3；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S04 长目录底部点击 batch-40.md 进入文档 | path=/batch/batch-40.md；H1=batchneedle 40 | {"path":"/batch/batch-40.md","h1":"batchneedle 40"} | PASS | — |
| 2 | S04 面包屑返回：保留滚动位置并高亮来源行 | scrollTop>1000；batch-40.md 行 is-return 且位于视口内 | {"path":"/batch/","top":1992,"ret":"batch-40.md","rect":562,"cardTop":108} | PASS | — |
| 3 | S04 返回前滚动位置记录 | 大于 1000 | 1992 | PASS | — |

**截图证据**：
- [S04-return-row.png](qa-a-evidence/S04-return-row.png) — 返回 batch/ 后滚动到 batch-40.md 并高亮


### S05 — 全站导航：默认关闭→打开→逐层展开→悬停预取→导航文件

- 类别：全站导航 / 历史；断言：7/7；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S05 导航默认收起 | aria-hidden=true；aria-expanded=false | {"hidden":"true","expanded":"false"} | PASS | — |
| 2 | S05 点击导航按钮打开面板，并显示当前文件与脊柱 | aria-hidden=false；active=guide.md；docs 展开；焦点在关闭按钮 | {"hidden":"false","active":"guide.md","docsExpanded":"true","focus":"nav-close"} | PASS | — |
| 3 | S05 逐层展开 level1/level2 不离开当前页，level3 行出现 | path 仍 /docs/guide.md；level1/level2 展开；level3 行存在且未展开 | {"path":"/docs/guide.md","dirs":[["batch","false"],["docs","true"],["empty-folder","false"],["folder with space","false"],["level1","true"],["level2","true"],["level3","false"],["search","false"],["source","false"]]} | PASS | — |
| 4 | S05 悬停 level3 约 150ms 触发单层目录预取 | 发生 1 次 /_nav?__mirador=nav&dir=level1/level2/level3；未整树预取 | {"dirReqs":["http://127.0.0.1:57984/_nav?__mirador=nav&dir=level1%2Flevel2%2Flevel3"],"allNav":2} | PASS | — |
| 5 | S05 点击已预取的 level3 立即展开 level4，且不重复请求 | level4 行出现；dir 请求仍为 1 次 | {"dirs":[["batch","false"],["docs","true"],["empty-folder","false"],["folder with space","false"],["level1","true"],["level2","true"],["level3","true"],["level4","false"],["search","false"],["source","false"]],"dirReqs":1} | PASS | — |
| 6 | S05 展开 level4 后出现 deep.md 文件行 | deep.md 在导航中 | 4 | PASS | — |
| 7 | S05 点击导航中的 deep.md 跳转深页并自动收起导航 | path=/level1/level2/level3/level4/deep.md；panel aria-hidden=true；H1=深链目标 | {"path":"/level1/level2/level3/level4/deep.md","hidden":"true","h1":"深链目标"} | PASS | — |

**截图证据**：
- [S05-nav-open.png](qa-a-evidence/S05-nav-open.png) — guide.md 打开全站导航，docs 展开且当前文件高亮
- [S05-nav-expanded.png](qa-a-evidence/S05-nav-expanded.png) — 导航展开到 level3 并悬停预取
- [S05-nav-deep.png](qa-a-evidence/S05-nav-deep.png) — 通过全站导航进入四层深页


### S06 — 全站导航：深链自动展开脊柱、Escape 关闭并归还焦点、点遮罩关闭

- 类别：全站导航 / 历史；断言：3/3；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S06 深链打开导航：level1..level4 自动展开，deep.md 激活且在面板可视范围内 | active=deep.md；4 个祖先 expanded=true；active 在面板内 | {"active":"deep.md","dirs":[["batch","false"],["docs","true"],["empty-folder","false"],["folder with space","false"],["level1","true"],["level2","true"],["level3","true"],["level4","true"],["search","false"],["source","false"]],"inPanel":true} | PASS | — |
| 2 | S06 Escape 关闭导航并把焦点还给导航按钮 | aria-hidden=true；activeElement=nav-toggle | {"hidden":"true","focus":"nav-toggle","vis":"visible"} | PASS | — |
| 3 | S06 点击导航外遮罩关闭面板 | aria-hidden=true | true | PASS | — |

**截图证据**：
- [S06-deep-spine.png](qa-a-evidence/S06-deep-spine.png) — 深链页面打开导航：祖先脊柱自动展开，deep.md 激活


### S07 — 全站导航：目录行只展开、文件行才导航，展开状态持久化

- 类别：全站导航 / 历史；断言：5/5；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S07 根目录首次打开导航：所有目录默认收起 | 所有 .nav-dir 行 aria-expanded=false | [["batch","false"],["docs","false"],["empty-folder","false"],["folder with space","false"],["level1","false"],["search","false"],["source","false"]] | PASS | — |
| 2 | S07 点击导航目录行只展开、不导航，并显示子文件 | path 仍为 /；docs expanded=true；出现 guide.md 文件行；localStorage 记录 docs | {"path":"/","expanded":true,"files":["guide.md","img.png","long.md","plain.txt","a#b.md","alpha.md","gbk.txt","page.html","welcome.md","zeta.txt"],"ls":"[\"docs\"]"} | PASS | — |
| 3 | S07 再次点击 docs 折叠：docs 子文件消失（根文件保留），仍不导航 | path=/；docs expanded=false；无 /docs/ 文件行；.nav-file 只有 6 个根文件 | {"path":"/","files":["a#b.md","alpha.md","gbk.txt","page.html","welcome.md","zeta.txt"],"expanded":"false"} | PASS | — |
| 4 | S07 刷新后展开状态经 localStorage 恢复 | docs 仍 expanded=true，子文件可见 | {"expanded":"true","files":["guide.md","img.png","long.md","plain.txt","a#b.md","alpha.md","gbk.txt","page.html","welcome.md","zeta.txt"]} | PASS | — |
| 5 | S07 点击导航文件行才导航，并收起面板 | path=/docs/guide.md；aria-hidden=true | {"path":"/docs/guide.md","hidden":"true","h1":"QA 验收指南"} | PASS | — |

**截图证据**：
- [S07-nav-root.png](qa-a-evidence/S07-nav-root.png) — 根目录导航：docs 展开，路径仍为 /


### S08 — 全局搜索：/ 快捷键打开、输入回车、目录优先、命中高亮与行定位、后退

- 类别：搜索 / dir 范围 / 光标分页；断言：6/6；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S08 按 / 打开搜索浮层并聚焦输入框 | search-pop 可见；activeElement=search-input；aria-expanded=true | {"hidden":false,"focus":"search-input","expanded":"true"} | PASS | — |
| 2 | S08 真实输入关键词 | search-input.value=qaneedle | qaneedle | PASS | — |
| 3 | S08 回车提交带 dir=docs 的搜索；当前目录结果排序在前；命中高亮 | q=qaneedle，dir=docs；首组 docs/guide.md；第一组为 docs 前缀；mark>0；hidden dir=docs | {"path":"/search","search":"?__mirador=search&dir=docs&q=qaneedle","dir":"docs","dirInput":"docs","groups":["docs/guide.md","docs/plain.txt","level1/level2/level3/level4/deep.md","source/chunked.ts","source/demo.rs"],"marks":8,"badges":["5 个文件","8 条结果"]} | PASS | — |
| 4 | S08 点击搜索结果命中：跳转到文档 #L85 并高亮/滚动到目标块 | hash=#L85；.line-target 文本含 qaneedle；scrollTop>500；目标在视口内 | {"path":"/docs/guide.md","hash":"#L85","target":"P","text":"Kappa 段落，补充内容。搜索关键词 qaneedle 在文档靠后的位置再次出现。","top":2269,"targetTop":172.203125,"cardTop":108} | PASS | — |
| 5 | S08 行定位高亮为瞬时（约 2.4s 后清除） | .line-target 数量=0 | 0 | PASS | — |
| 6 | S08 浏览器后退返回搜索页，查询与 dir 范围保留 | path=/search；q=qaneedle；dir=docs；结果组恢复 | {"path":"/search","search":"?__mirador=search&dir=docs&q=qaneedle","dir":"docs","groups":5,"qval":"qaneedle"} | PASS | — |

**截图证据**：
- [S08-search-scoped.png](qa-a-evidence/S08-search-scoped.png) — 从 guide.md 的搜索浮层提交：带 dir=docs，目录优先且高亮命中
- [S08-line-target.png](qa-a-evidence/S08-line-target.png) — 搜索结果命中跳转到 guide.md#L85，目标段落高亮


### S09 — 全局搜索：点击搜索按钮打开、输入关键词、点击提交、文件名结果打开

- 类别：搜索 / dir 范围 / 光标分页；断言：3/3；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S09 点击顶栏搜索图标打开浮层并聚焦输入框 | pop 可见；activeElement=search-input | {"hidden":false,"focus":"search-input","openHref":"/search?__mirador=search"} | PASS | — |
| 2 | S09 点击搜索提交按钮：离开根目录时搜索无 dir 限制，文件名结果出现 | q=welcome，无 dir；结果组含 welcome.md；badge=1 个文件/1 条结果 | {"path":"/search","search":"?__mirador=search&q=welcome","dir":null,"dirInput":null,"groups":["welcome.md"],"badges":["1 个文件","1 条结果"],"headText":"welcome.md文档1 条结果"} | PASS | — |
| 3 | S09 点击文件名结果打开文档：/welcome.md | path=/welcome.md；H1=根目录入口 | {"path":"/welcome.md","h1":"根目录入口"} | PASS | — |

**截图证据**：
- [S09-search-filename.png](qa-a-evidence/S09-search-filename.png) — 点击提交按钮后的文件名搜索结果


### S10 — 搜索页：三击全选改词、回车重新搜索

- 类别：搜索 / dir 范围 / 光标分页；断言：2/2；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S10 三击搜索输入框全选原关键词 | selectionStart=0, selectionEnd=6 (needle) | {"s":0,"e":6,"v":"needle"} | PASS | — |
| 2 | S10 输入 nested 后回车重新搜索，旧词被替换 | q=nested（非 needlenested）；结果仅 search/nested/child.md | {"search":"?__mirador=search&q=nested","qval":"nested","groups":["search/nested/child.md"]} | PASS | — |

**截图证据**：
- [S10-research.png](qa-a-evidence/S10-research.png) — 搜索页三击改词后重新搜索 nested 的结果


### S11 — 搜索：从 batch/ 目录发起范围搜索，真点击「继续搜索」追加 40→45 条

- 类别：搜索 / dir 范围 / 光标分页；断言：2/2；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S11 目录搜索浮层带 dir=batch；首批 40 组、显示继续搜索、命中高亮 | dirField=batch；URL dir=batch；groups=40；more 存在；badges=40/40；全部路径 batch/ 前缀；mark=40 | {"search":"?__mirador=search&dir=batch&q=batchneedle","groups":40,"more":true,"moreHref":"/search?__mirador=search&q=batchneedle&dir=batch&cursor=41","badges":["40 个文件","40 条结果"],"marks":40,"dirInput":"batch","paths":["batch/batch-00.md","batch/batch-01.md","batch/batch-02.md","batch/batch-03.md","batch/batch-04.md","batch/batch-05.md","batch/batch-06.md","batch/batch-07.md","batch/batch-08.md","batch/batch-09.md","batch/batch-10.md","batch/batch-11.md","batch/batch-12.md","batch/batch-13.md","batch/batch-14.md","batch/batch-15.md","batch/batch-16.md","batch/batch-17.md","batch/batch-18.md","batch/batch-19.md","b… | PASS | — |
| 2 | S11 点击「继续搜索」：AJAX 追加到 45 组并移除按钮、更新徽标，URL 不变 | groups=45；more 移除；badges=45/45；URL 无 cursor；路径唯一且都在 batch/；mark 45 | {"groups":45,"more":false,"wrap":false,"badges":["45 个文件","45 条结果"],"search":"?__mirador=search&dir=batch&q=batchneedle","dirInput":"batch","paths":["batch/batch-00.md","batch/batch-01.md","batch/batch-02.md","batch/batch-03.md","batch/batch-04.md","batch/batch-05.md","batch/batch-06.md","batch/batch-07.md","batch/batch-08.md","batch/batch-09.md","batch/batch-10.md","batch/batch-11.md","batch/batch-12.md","batch/batch-13.md","batch/batch-14.md","batch/batch-15.md","batch/batch-16.md","batch/batch-17.md","batch/batch-18.md","batch/batch-19.md","batch/batch-20.md","batch/batch-21.md","batch/batch-22.md","batch/batc… | PASS | — |

**截图证据**：
- [S11-search-batch1.png](qa-a-evidence/S11-search-batch1.png) — batch/ 范围搜索首页：40 组、继续搜索按钮
- [S11-search-batch2.png](qa-a-evidence/S11-search-batch2.png) — 真点击继续搜索后：45 组，按钮移除，徽标 45/45


### S12 — Markdown 渲染：标题 id/锚点、表格对齐、任务列表、代码语言、图片与相对链接点击

- 类别：Markdown 渲染 / 行定位；断言：2/2；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S12 标题 id/锚点与扩展渲染（表格/任务列表/代码语言/裸 HTML/图片/链接重写） | h1 id=qa-验收指南；td 对齐 left/right/center；checkbox 2 个 disabled；language-python；.raw-html；zoom img；/docs/plain.txt 链接 | {"h1":"qa-验收指南","anchor":"#qa-验收指南","tdAlign":["left","right","center","left","right","center","left","right","center"],"tasks":[[true,true],[true,false]],"code":1,"raw":"raw-html","zoom":true,"plain":true,"codeBars":["python","js"]} | PASS | — |
| 2 | S12 真实点击 Markdown 相对链接 plain.txt → 源码页 | path=/docs/plain.txt；data-page=source；crumb 含 docs | {"path":"/docs/plain.txt","page":"source","title":"plain.txt","crumbs":["mirador-qa-a-root","docs"]} | PASS | — |

**截图证据**：
- [S12-markdown-guide.png](qa-a-evidence/S12-markdown-guide.png) — guide.md 渲染：标题、表格、任务列表、代码块、图片


### S13 — Markdown 代码块复制按钮：剪贴板内容、已复制状态与 1.2s 回退

- 类别：复制按钮；断言：4/4；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S13 代码块带语言条与复制按钮 | lang=python；copy-btn 存在且初始文案=复制 | {"lang":"python","btn":"复制","aria":"复制代码"} | PASS | — |
| 2 | S13 点击代码复制：剪贴板等于代码文本，按钮显示已复制 | clipboard 含 def add(a, b) 与 print(add(1, 2))；按钮文案=已复制 | {"len":76,"first":"def add(a, b):","btn":"已复制"} | PASS | — |
| 3 | S13 约 1.2s 后复制按钮文案回退为复制 | 按钮文案=复制 | 复制 | PASS | — |
| 4 | S13 第二个代码块（js）复制独立：剪贴板含 const qaneedle | clipboard 含 const qaneedle = | {"len":93,"first":"const qaneedle = 'find me in a code block';"} | PASS | — |

**截图证据**：
- [S13-code-copied.png](qa-a-evidence/S13-code-copied.png) — 点击代码块复制后按钮显示已复制


### S14 — 全文复制按钮（当前版本）：fetch ?download=1、剪贴板逐字节一致、状态回退、GBK 解码

- 类别：复制按钮；断言：5/5；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S14 全文复制按钮带检测编码属性 | data-charset=UTF-8；aria-label=复制全文 | {"charset":"UTF-8","aria":"复制全文","tip":"复制"} | PASS | — |
| 2 | S14 点击全文复制：fetch /docs/guide.md?download=1，剪贴板 == 源文件（含结尾换行），未离开页面 | clipboard == guide.md (1628 chars)；请求 ?download=1；path 不变；is-done | {"len":1628,"eq":true,"path":"/docs/guide.md","reqs":["http://127.0.0.1:57984/docs/guide.md?download=1"],"tip":"已复制","done":true} | PASS | — |
| 3 | S14 约 1.5s 后全文复制按钮状态回退 | tip=复制；is-done 已移除 | {"tip":"复制","cls":"action"} | PASS | — |
| 4 | S14 GBK 文本源码页：检测编码标签 GBK、正文解码正常、复制按钮 data-charset=GBK | data-charset=GBK；meta 含 GBK；正文含 编码测试 GBK 文本 | {"charset":"GBK","meta":["文本","<1 KB","GBK","2 行","2026-12-21 22:15"],"text":"编码测试 GBK 文本\n\n"} | PASS | — |
| 5 | S14 点击 GBK 文本的全文复制：按 Content-Type charset 解码后写入剪贴板 | clipboard == "编码测试 GBK 文本\n"（无 U+FFFD） | {"clip":"编码测试 GBK 文本\n","eq":true,"ff":false} | PASS | — |

**截图证据**：
- [S14-copy-done.png](qa-a-evidence/S14-copy-done.png) — 全文复制成功：按钮已复制、提示已复制
- [S14-gbk-copy.png](qa-a-evidence/S14-gbk-copy.png) — GBK 文本复制成功


### S15 — Markdown TOC 岛（1440px）：真实点击失效 bug、边缘点击、回到顶部、滚动高亮

- 类别：TOC；断言：5/6（FAIL×1）；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S15 ≥1280px 显示常驻 TOC 岛，条目数等于标题数 | island 可见；links=53 == headings=53 | {"links":53,"headings":53,"islandVisible":true,"active":"长文档目录测试","stickyTop":0} | PASS | — |
| 2 | S15 [BUG] 真实点击 TOC 岛条目「第 10 节 章节目标」应滚动到该节并激活 | 点击后 content-card.scrollTop>0 且 active=第-10-节-章节目标 | scrollTop=0（点击前 0）；active=长文档目录测试；pointerdown 后链接高度 36→16px；mouseup 时鼠标下是「第 10 节 子标题」(toc-link toc-h3)，不再是目标链接 | **FAIL** | [S15-toc-click-fail.png](qa-a-evidence/S15-toc-click-fail.png) |
| 3 | S15 根因佐证：pointerdown 的 ripple 使 flex 项 overflow:hidden 收缩，链接 36→16px，mouseup 落到下一标题 | pointerdown 后链接高度缩小且 elementFromPoint 指向另一 .toc-link | before h=36px; after h=16px; under=toc-link toc-h3/“第 10 节 子标题”; ripple=1 | PASS | — |
| 4 | S15 同一条目点击链接顶部 3px 边缘可正常滚动（证实只差在收缩后的命中区） | scrollTop>0；active=第-10-节-章节目标；标题落在粘性头下方 | {"scrollTop":2692,"active":"第-10-节-章节目标","headingTop":188,"cardTop":108} | PASS | — |
| 5 | S15 点击 TOC 岛「回到顶部」后滚动归零 | scrollTop=0 | 0 | PASS | — |
| 6 | S15 滚轮滚动后 TOC scroll-spy 激活后续章节 | scrollTop>500；active 不再是首个标题 | {"top":2500,"active":"第-09-节-章节目标"} | PASS | — |

**截图证据**：
- [S15-toc-click-fail.png](qa-a-evidence/S15-toc-click-fail.png) — 点击 TOC 岛链接后页面未滚动（bug 现场）
- [S15-toc-topedge.png](qa-a-evidence/S15-toc-topedge.png) — 点击 TOC 岛链接顶部 3px 边缘：滚动并激活第 10 节
- [S15-toc-scrollspy.png](qa-a-evidence/S15-toc-scrollspy.png) — 滚轮滚动后 TOC 高亮当前章节


### S16 — TOC 细轨（1180px）：刻度悬停浮层、按钮展开大纲、点击跳转、关闭

- 类别：TOC；断言：5/5；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S16 1100–1279px 显示细轨刻度与按钮，隐藏 TOC 岛和内联目录 | toc-ticks display=flex；toc-rail-btn 可见；toc-island display=none；ticks 数=53 | {"island":"none","ticks":"flex","btn":"grid","tickCount":53,"inline":"none"} | PASS | — |
| 2 | S16 悬停细轨刻度：出现 .toc-tip 浮层并显示标题 | .toc-tip 文本=第 03 节 章节目标 | {"tip":"第 03 节 章节目标","rect":268.5} | PASS | — |
| 3 | S16 点击细轨按钮展开 TOC 大纲浮层 | .toc-pop 出现；aria-expanded=true；53 个链接 | {"pop":true,"expanded":"true","links":53} | PASS | — |
| 4 | S16 点击浮层内目录项：滚动正文、激活对应刻度并关闭浮层 | link=第-04-节-子标题；scrollTop>0；tick is-active=第-04-节-子标题；pop 关闭 | {"top":1172,"activeTick":"第-04-节-子标题","pop":false} | PASS | — |
| 5 | S16 浮层关闭按钮可收起大纲 | pop 移除 | false | PASS | — |

**截图证据**：
- [S16-toc-tip.png](qa-a-evidence/S16-toc-tip.png) — 悬停细轨刻度显示标题浮层
- [S16-toc-pop.png](qa-a-evidence/S16-toc-pop.png) — 细轨展开 TOC 大纲浮层


### S17 — 移动端（390px）：内联 TOC 展开/跳转、按 / 进入搜索页

- 类别：TOC；断言：4/4；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S17 <1100px 显示内联目录 details，TOC 岛隐藏 | .toc-inline 可见；details 未展开；summary=本页目录（53）；toc-island display=none；content-card overflowY=auto | {"inline":true,"open":false,"summary":"本页目录（53）","island":"none","overflow":"auto"} | PASS | — |
| 2 | S17 点击内联目录 summary 展开 53 个链接 | details open；links=53 | {"open":true,"links":53} | PASS | — |
| 3 | S17 点击内联目录项：content-card 滚动并激活该项 | scrollTop>0；active=第-03-节-章节目标；window.scrollY=0 | {"top":3041,"active":"第-03-节-章节目标","win":0} | PASS | — |
| 4 | S17 移动端按 / 直接进入全局搜索页（空状态） | path=/search；q 为空；显示“在上方输入关键词开始搜索”；无横向溢出 | {"path":"/search","search":"?__mirador=search","empty":"在上方输入关键词开始搜索。","overflow":true} | PASS | — |

**截图证据**：
- [S17-toc-mobile.png](qa-a-evidence/S17-toc-mobile.png) — 移动端内联 TOC 展开并跳转到第 3 节
- [S17-mobile-search.png](qa-a-evidence/S17-mobile-search.png) — 移动端按 / 进入搜索页空状态


### S18 — Markdown 行定位：直接打开 #L67 定位代码围栏内行并临时高亮

- 类别：Markdown 渲染 / 行定位；断言：2/2；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S18 直接打开 /docs/guide.md#L67：代码块行锚点存在、pre 高亮并滚动到视口 | hash=#L67；#L67 存在且位于 .line-target 中；target=PRE；scrollTop>300；目标在视口内 | {"path":"/docs/guide.md","hash":"#L67","target":"PRE","targetText":"const qaneedle = 'find me in a code block';\nfunction greet(name) { ret","anchorTag":"SPAN","anchorInTarget":true,"top":1791,"targetTop":162.5625,"cardTop":108,"scrollAnchors":75} | PASS | — |
| 2 | S18 直接 hash 定位高亮同样在约 2.4s 后清除 | .line-target 数量=0 | 0 | PASS | — |

**截图证据**：
- [S18-line-target.png](qa-a-evidence/S18-line-target.png) — 直接打开 guide.md#L67：代码块行锚点高亮


### S19 — 源码页：标题/元信息/语法高亮、行号锚点真实点击定位与源码操作

- 类别：源码页 / 高亮 / 分块；断言：2/2；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S19 源码页：顶栏文件名、元信息徽标、行号锚点、Rust 高亮、minimap 与操作按钮 | title=demo.rs；gutter>=30；#L1；code 有 language-rust 且 hljs span>0；meta>=5 含 UTF-8；find/copy 存在；无下载操作 | {"path":"/source/demo.rs","page":"source","title":"demo.rs","meta":["Rust","<1 KB","UTF-8","36 行","2026-12-21 22:15"],"gutter":36,"l1":true,"lang":"language-rust hljs","hl":62,"minimap":true,"find":true,"copy":true,"downloadAction":0} | PASS | — |
| 2 | S19 真实点击行号 #L18：hash 更新，锚点 .target + 行覆盖层，滚到可见位置 | hash=#L18；#L18 含 target；.source-target-line 存在；锚点在卡片可视区内 | {"hash":"#L18","targetClass":"target","overlay":true,"top":14,"anchorTop":525,"cardTop":108,"cardBottom":884} | PASS | — |

**截图证据**：
- [S19-line-target.png](qa-a-evidence/S19-line-target.png) — 点击源码行号 #L18 后的行定位高亮


### S20 — 源码页页内查找：打开聚焦、输入、Enter/Shift+Enter、上/下按钮、Esc 清除、按钮切换

- 类别：页内查找；断言：9/9；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S20 点击搜索按钮打开 find 面板并聚焦输入框 | panel hidden=false；activeElement=find-input | {"hidden":false,"focus":"find-input"} | PASS | — |
| 2 | S20 输入 add 后出现 8 个命中、当前 1/8，首个 mark 激活 | count=1/8；mark.find-hit=8；is-active=1；active 文本忽略大小写=add | {"count":"1/8","marks":8,"active":1,"text":"Add"} | PASS | — |
| 3 | S20 Enter 跳到下一命中 2/8 | count=2/8 | 2/8 | PASS | — |
| 4 | S20 Shift+Enter 回到上一命中 1/8 | count=1/8 | 1/8 | PASS | — |
| 5 | S20 点击「下一个匹配」按钮 → 2/8 | count=2/8 | 2/8 | PASS | — |
| 6 | S20 点击「上一个匹配」按钮 → 1/8 | count=1/8 | 1/8 | PASS | — |
| 7 | S20 Esc 关闭面板、清除所有 mark、计数归零 | panel hidden=true；mark.find-hit=0；count=0/0 | {"hidden":true,"marks":0,"count":"0/0"} | PASS | — |
| 8 | S20 重新打开 find：保留查询 add 并恢复 1/8 | count=1/8 | 1/8 | PASS | — |
| 9 | S20 再点搜索按钮切换关闭并归还焦点到按钮，mark 清除 | panel hidden=true；activeElement=find-open；marks=0 | {"hidden":true,"focus":"find-open","marks":0} | PASS | — |

**截图证据**：
- [S20-find-active.png](qa-a-evidence/S20-find-active.png) — 页内查找 add：1/8 命中并高亮当前项


### S21 — 源码页全文复制：剪贴板与源文件一致、data-tip/class 状态、重置、可重复复制

- 类别：复制按钮；断言：3/3；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S21 点击源码页复制：fetch ?download=1，剪贴板 == demo.rs 原文，按钮已复制，未离开页面 | clipboard == demo.rs (720 chars)；请求含 ?download=1；path 不变；is-done | {"len":720,"eq":true,"tip":"已复制","cls":"action is-rippling is-done","req":["http://127.0.0.1:57984/source/demo.rs?download=1"]} | PASS | — |
| 2 | S21 全文复制状态约 1.5s 后回退 | tip=复制；无 is-done | {"tip":"复制","cls":"action"} | PASS | — |
| 3 | S21 状态回退后可再次复制，内容一致 | 第二次 clipboard == demo.rs | {"eq":true,"len":720} | PASS | — |

**截图证据**：
- [S21-source-copy.png](qa-a-evidence/S21-source-copy.png) — 源码页全文复制成功：已复制状态


### S22 — 大源码分块：初始只渲染首块、滚轮到底懒加载末块并高亮、#L600 定位末块

- 类别：源码页 / 高亮 / 分块；断言：3/3；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S22 大源码页初始：2 个分块（1/500 与 501/121），仅首块有行号与高亮，显示大文件说明 | chunks=2；首块 gutter=500 且 hl>0；末块 gutter=0 且 hl=0；lines=621；note 含 文件较大；minimap 存在 | {"chunks":[{"start":"1","rows":"500","gutter":500,"hl":2500},{"start":"501","rows":"121","gutter":0,"hl":0}],"lines":"621","note":"文件较大（301.3 KB · 621 行），已分块加载完整内容。","class":"source-wrap source-chunked","minimap":true,"l600":false,"find":true} | PASS | — |
| 2 | S22 滚轮滚到底：末块懒生成 121 行号并完成语法高亮；scrollTop 到达底部 | scrollTop≈max；末块 gutter=121 且 hl>0；末块进入视口 | {"top":12418,"max":12418,"chunks":[{"start":"1","gutter":500,"hl":2500,"top":-12250,"bottom":-1722},{"start":"501","gutter":121,"hl":599,"top":-1722,"bottom":847}],"vh":900} | PASS | — |
| 3 | S22 直接打开 /source/chunked.ts#L600：定位末块行锚点、显示行覆盖层、块高亮并滚动到位 | hash=#L600；#L600 带 target；overlay；scrollTop>10000；末块 gutter=121 且 hl>0；锚点在卡片视口内 | {"hash":"#L600","targetClass":"target","overlay":true,"top":12264,"anchorTop":525,"cardTop":108,"cardBottom":884,"chunks":[{"start":"1","gutter":500,"hl":2500},{"start":"501","gutter":121,"hl":599}],"nearText":true} | PASS | — |

**截图证据**：
- [S22-chunk-top.png](qa-a-evidence/S22-chunk-top.png) — 分块源码页初始：首块渲染，末块尚未懒加载
- [S22-chunk-bottom.png](qa-a-evidence/S22-chunk-bottom.png) — 滚轮滚到底后末块懒加载行号与高亮
- [S22-chunk-hash.png](qa-a-evidence/S22-chunk-hash.png) — 直接打开 #L600：末块懒加载并高亮目标行


### S23 — 移动端（390px）：目录列表、导航抽屉打开/关闭、导航进入文件、目录行点击

- 类别：移动端；断言：5/5；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S23 移动端根目录：无横向溢出，文件行保留大小/时间，目录与文件行可点击 | scrollWidth<=innerWidth；size/time display 非 none；dir-row>=12 | {"overflow":true,"rows":13,"size":"block","time":"block"} | PASS | — |
| 2 | S23 点击导航按钮打开移动抽屉，面板在视口内且有遮罩 | aria-hidden=false；panel.left=0；panel.width<390；scrim 全屏；无横向溢出 | {"hidden":"false","rect":{"x":0,"y":0,"width":292,"height":844,"top":0,"right":292,"bottom":844,"left":0},"scrim":{"x":0,"y":0,"width":390,"height":844,"top":0,"right":390,"bottom":844,"left":0},"overflow":true} | PASS | — |
| 3 | S23 移动端导航展开 docs 并点击 guide.md 进入文档，抽屉关闭 | path=/docs/guide.md；nav aria-hidden=true；无横向溢出 | {"path":"/docs/guide.md","hidden":"true","overflow":true,"h1":"QA 验收指南"} | PASS | — |
| 4 | S23 移动抽屉关闭按钮可关闭并把焦点还给导航按钮 | aria-hidden=true；activeElement=nav-toggle | {"hidden":"true","focus":"nav-toggle"} | PASS | — |
| 5 | S23 移动端目录行文件名点击打开文档 | path=/docs/guide.md；H1=QA 验收指南 | {"path":"/docs/guide.md","h1":"QA 验收指南"} | PASS | — |

**截图证据**：
- [S23-mobile-nav.png](qa-a-evidence/S23-mobile-nav.png) — 移动端打开全站导航抽屉
- [S23-mobile-doc.png](qa-a-evidence/S23-mobile-doc.png) — 移动端从目录点击进入 guide.md


### S24 — 搜索结果：文本文件命中 → 源码页 #L2 行定位

- 类别：搜索 / dir 范围 / 光标分页；断言：2/2；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S24 搜索关键词结果中包含文本文件命中 /docs/plain.txt#L2 | hit href=/docs/plain.txt#L2 | /docs/plain.txt#L2 | PASS | — |
| 2 | S24 点击文本搜索结果：进入源码页 #L2，行号 .target 与行覆盖层出现 | path=/docs/plain.txt；hash=#L2；#L2.target；.source-target-line 存在；page=source | {"path":"/docs/plain.txt","hash":"#L2","page":"source","target":"target","overlay":true,"top":0} | PASS | — |

**截图证据**：
- [S24-search-source-line.png](qa-a-evidence/S24-search-source-line.png) — 文本搜索结果跳转源码页并定位 #L2


### S25 — 浏览器历史：目录→文档真实点击后 history.back/forward 恢复各页

- 类别：全站导航 / 历史；断言：4/4；运行期控制台错误：0

| # | 操作 | 预期 | 实际 | 判定 | 证据 |
| ---: | --- | --- | --- | --- | --- |
| 1 | S25 history.back() 返回 /docs/ 目录页 | path=/docs/；含 guide.md 行 | {"path":"/docs/","has":true} | PASS | — |
| 2 | S25 再 back 返回根目录 / | path=/；dir-row>=12 | {"path":"/","rows":13} | PASS | — |
| 3 | S25 history.forward() 回到 /docs/ | path=/docs/ | /docs/ | PASS | — |
| 4 | S25 再 forward 回到 /docs/guide.md，文档内容重新渲染 | path=/docs/guide.md；H1=QA 验收指南 | {"path":"/docs/guide.md","h1":"QA 验收指南"} | PASS | — |

**截图证据**：
- [S25-history-forward.png](qa-a-evidence/S25-history-forward.png) — history.forward() 两次后回到 guide.md


## 4. 覆盖映射（按任务范围）

| 范围 | 覆盖场景 | 关键验证 |
| --- | --- | --- |
| home | S01、S02、S25 | 顶栏 home 图标→`/`；根目录标题/行数/currentDir；再回首页；历史前进后退 |
| 目录页与面包屑 | S02、S03、S04、S23、S25 | 目录行/文件名/元信息点击；面包屑链；返回行高亮 + 滚动保留；排序（大小升/降、名称）；sticky 表头；特殊文件名 `a#b.md` |
| 全站导航 | S05、S06、S07、S23 | 默认收起；打开显示 active；level1→2→3→4 逐层展开；悬停 150ms 单层预取（仅 1 次 `/_nav?...dir=` 请求）；深链自动展开脊柱并滚动到 active；Esc 关闭并归还焦点；遮罩关闭；目录只展开不导航；展开状态 localStorage 持久化；文件才导航 |
| 搜索 / dir 范围 / 光标分页 | S08、S09、S10、S11、S24 | `/` 快捷键与点击图标打开浮层；输入+Enter 与点击提交；hidden `dir` 继承（docs/batch）；同目录优先排序；命中 `<mark>` 高亮；结果命中→`#L` 行定位；三击改词重搜；40→45 真点击「继续搜索」AJAX 追加、徽标与按钮更新、URL 不变、路径唯一且 `dir` 保留；文本结果→源码页 `#L2` |
| Markdown 渲染 / TOC / 行定位 | S12、S13、S15、S16、S17、S18 | 标题 id/锚点、表格 text-align、任务列表、代码语言、裸 HTML、图片 zoom、链接重写；相对链接点击；TOC 三档（≥1280 岛 / 1100–1279 细轨悬停提示+浮层 / <1100 内联 details）；scroll-spy；回到顶部；直接 `#L67` 代码围栏行定位与 2.4s 清除；`#L85` 搜索跳转 |
| 源码页 / 行锚点 / 查找 / 高亮 / 分块 | S19、S20、S22、S24 | 顶栏文件名、元信息徽标、行号锚点、Rust 高亮、minimap；点击 `#L18`→hash+.target+行覆盖层；find 打开聚焦/输入/Enter/Shift+Enter/按钮/Esc 清除/切换/保留查询；大源码 2 块、初始仅首块行号+高亮、滚轮到底懒加载 121 行号+高亮、`#L600` 定位并高亮 |
| 复制按钮（当前版本） | S13、S14、S21 | 代码块：剪贴板=代码文本、已复制→1.2s 回退；全文：fetch `?download=1`、剪贴板==源文件字节解码（UTF-8 精确相等）、is-busy/is-done/data-tip 状态与回退、可重复复制；GBK：按 charset 解码后复制为正确 UTF-8 中文；源码页复制同验 |
| 移动端 | S17、S23 | 390px 内联 TOC 展开/跳转；`/` 进入搜索页；目录行、导航抽屉开/关、抽屉内展开目录并进入文档 |

## 5. 方法与局限

- **真实输入**：所有点击、悬停、滚轮、输入、Enter/Esc 键均通过 CDP `Input.*` 发送到页面，不是 `element.click()` / 直接设置 value。滚动验证读取 `.content-card.scrollTop`（桌面主岛内部滚动）与 `window.scrollY`（应为 0）。
- **断言**：主要读 DOM、计算样式、可见性、`location`、`document.activeElement`、`getBoundingClientRect`、`localStorage`、`navigator.clipboard.readText()`、CDP Network 请求与 `performance`；仅在每场景开始前重置 `localStorage["mirador-nav-expanded"]`（测试准备），不修改页面 DOM/样式来制造结果。
- **既有 feature 断言未作为唯一依据**：每个模块都额外做了真实用户路径（如悬停预取、真点击分页按钮、三击改词、代码块/全文/GBK 复制、分块滚动）。
- **局限**：headless Chrome 的合成 Escape 会让页面 `visibilityState=hidden`（见工具链说明），已通过 `Page.bringToFront` 规避；未测真实触屏手势、Safari/Firefox、网络故障注入、下载落盘与文件系统竞态；设置页不属于本次 task-11 范围。
- **未改代码**：`git status` 仅出现未跟踪的 `qa-a/`、`qa-a-evidence/`、`report.md` 与预先存在的 `web/node_modules`；`git diff --stat` 为空。

## 6. 进程与临时物清理

- 最终一轮由脚本 `finally` 关闭 Chrome 与 mirador 服务（`browser.close()` + `server.stop()`）；运行结束另检查 `--root /tmp/mirador-qa-a-root` 的进程并清理（详见任务返回摘要与 `qa-a/cleanup.txt`）。
- 临时 root 保留在 `/tmp/mirador-qa-a-root` 供复跑；`qa-a/gen-root.mjs` 可重建。URL 基址不入库。
- 未修改 tracked 文件、未 push、未建 PR。

## 7. 附件

- `qa-a/run.mjs`：25 场景真实交互脚本；`qa-a/lib.mjs`：CDP 真实输入封装 + 硬超时；`qa-a/gen-root.mjs`：夹具生成器
- `qa-a/results.json`：完整结构化结果（每条断言预期/实际/证据、控制台错误、网络请求）
- `qa-a/toc-bug-evidence.mjs` / `toc-bug-evidence.json`：BUG-01 独立复核与 4 帧证据
- `qa-a/run.log`：完整运行日志
- `qa-a-evidence/`：全部 PNG 截图与 GIF（文件名与场景 ID 对应）
