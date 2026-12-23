# mirador 4.2.0 交互原型：空目录空态 · 设置项 `?` 说明 · 按功能 loading

> **状态**：可审阅原型，**尚未确认、尚未实现**。只改 `docs/research/4.2.0-prototypes/**`，没有改产品代码 / 测试，没有 push / PR。
> **日期**：2026-12-23 · **分支**：`docs/4.2.0-prototypes` · **base**：`main` `51f20a7`（4.1.0）
> **对应 issue**：#222 按功能 loading ・ #223 空目录空态 ・ #224 设置页 `?` 说明
> **审阅入口**：[`index.html`](index.html)（先看这个） · [`empty-state.html`](empty-state.html) · [`settings-help.html`](settings-help.html) · [`loading.html`](loading.html) · [`loading-storyboard.html`](loading-storyboard.html)

## 0. TL;DR — 需要你拍板的 5 件事

1. **空态方向选 A 还是 B？** 推荐 **A「安静留白」**（居中、克制、图标圆底几何居中、主/次操作分明）。B「目录名片」把“状态 / 位置 / 下一步”摊开成一张信息卡，适合更偏“运维告知”的口味。A 里过滤后 / 安全模式的“已隐藏 N 项”小徽标是否保留？根目录只给说明、不放“刷新”按钮可以吗？
2. **设置项 `?` 的桌面浮层位置。** 当前贴在**当前字段下方**（不盖本字段的标签和输入，但会盖住相邻的下一项）；移动端是字段下**内联展开**。能接受这个“瞬时遮挡相邻项”的取舍吗，还是桌面也改成点击后内联展开（零遮挡，但每次点都推布局）？
3. **帮助里的“建议值”请逐项确认。** 例如压缩包最大体积建议 `200 MB–2 GB`、搜索单批扫描时间建议 `800–2000 ms`、格式化并发建议 `1–2`（笔记本）/ `2–4`（工作站）。这些是 UX 建议，不是产品硬限制；默认值与范围取自当前代码。
4. **loading 的比喻是否对味？** 六类动画都是“小场景 + 统一卡片”，只动 `transform / opacity`；导出保持底部 dock。是否还要给“保存 / 重启”和“目录导航”做更专属的场景（当前是兜底级小动画）？“预览导航”标题保留 `正在加载…`（少改测试）可以吗？
5. **过滤后空态的计数。** 现在服务端只有一个 `filtered` 总数，文案用“N 项被过滤掉了”。若要更精确（隐藏目录 / 跳过目录 / 读取失败分开说），需要服务端多返回计数——要不要一起做？

复现证据：`node docs/research/4.2.0-prototypes/tools/capture.mjs`（PNG + GIF + `shots/measurements.json`）、`node docs/research/4.2.0-prototypes/tools/verify.mjs`（交互 / 几何 / 基线检查，当前 **PASS=169 FAIL=0**，日志见 [`shots/verify.txt`](shots/verify.txt)）。

---

## 1. 怎么审阅

三页都是**纯静态 HTML/CSS/JS**（没有构建、没有网络请求、没有外链资源），直接双击打开或在本目录跑 `python3 -m http.server 8137` 即可（不要占用 8000/8002/8004 预览端口）。

| 看什么 | 打开 | 交互 / 小提示 |
|---|---|---|
| 总览 | [`index.html`](index.html) | 三张卡进入各自原型 |
| 空目录空态（A / B × 5 态） | [`empty-state.html`](empty-state.html) | 底部控制器切方向 A/B 与状态：深层空 / 浅层空 / 根目录空 / 过滤后 / 安全模式过滤；可切深色 |
| 设置页逐项 `?` | [`settings-help.html`](settings-help.html) | 悬停或 Tab 聚焦 `?` 预览、点击固定、`Esc` / 点空白关闭；底部“跳到说明”一键展开压缩包 / 搜索 / 格式化 / 服务端口 / 根目录；≤720px 点击 `?` 在字段下内联展开 |
| 按功能 loading（可播放） | [`loading.html`](loading.html) | 底部控制器切 9 个场景（解压 / 格式化 / 搜索 / 预览 / 文件夹 zip / 导出 / 保存 / 目录导航 / 错误）、“减弱动效”、重播；导出是底部 dock |
| 动效分镜（长图） | [`loading-storyboard.html`](loading-storyboard.html) | 每场景 4 个代表时刻 + 时长 / 进度 / 取消 / 文案 / 语义说明 |
| 设计说明 | 本文件 | 设计决策、交互 / 无障碍、实现建议、待确认点 |

**截图模式**：URL 加 `?capture=1` 会隐藏底部“原型控制器”（截图里不出现审阅 UI）；`?theme=dark` 切深色。截图统一 1440×900 与 390×844，另跑 320×720 窄屏；动效 GIF 由 20 帧确定性定格（`freeze` 用 Web Animations 的 `currentTime`，不是录屏时赌帧）。

**目录地图**

```
docs/research/4.2.0-prototypes/
├─ index.html                 审阅总览
├─ empty-state.html           空态（2 方向 × 5 状态）
├─ settings-help.html         设置页 + 逐项 ? 说明（36 个触发器 / 33 个字段）
├─ loading.html               按功能 loading 可播放原型（9 场景）
├─ loading-storyboard.html    动效分镜（长图源）
├─ assets/                    tokens.css（取自 app.css）· base / empty / settings / loading.css
│                             proto.js · settings-data.js · loading-scenes.js · loading.js · fonts/*
├─ shots/                     关键屏 PNG（1440 / 390 / 320 / 深色）· gifs/*.gif · measurements.json · verify.txt
└─ tools/                     capture-lib.mjs · capture.mjs · verify.mjs
```

**字体**：Roboto / Roboto Mono / Material Symbols Rounded UI 子集拷贝自 `assets/fonts/`（本地 woff2，无外部请求）。**颜色**：`assets/tokens.css` 从 `web/src/styles/app.css` 的 `:root` 与 `html[data-theme="dark"]` 逐字提取（tide 默认色板；浅色 + 深色），原型不发明新色。

---

## 2. 共用设计原则

- **贴现有视觉，不另起炉灶**：顶栏、缝隙面包屑、`--md-sys-color-surface-container-low` 主岛、设置页 860px 卡片 / 折叠分组、底部浮岛按钮都按当前 `app.css` 的尺寸与 token 复刻；只改被 issue 点名的部分。
- **M3 / Chromium 111**：只用 111 内可用的语法（flex / grid / 自定义属性 / `color-mix()`（111）/ `:has()`（105）/ `@supports` / `clamp`）；没有 `light-dark()`、`@starting-style`、`@scope`、`subgrid`、`field-sizing`、`interpolate-size`、`@view-transition`、anchor positioning、CSS 嵌套。`verify.mjs` 里有静态扫描。原型截图用 Chrome for Testing `159.0.8154.112`（wrapper 见任务约定），但代码按 111 基线写。
- **动效克制**：仅 `transform / opacity`；循环 1.3–1.9s；`prefers-reduced-motion` 下关闭循环并保留可读的静态代表帧。
- **无 JS 可读**：空态与说明内容都是真实 DOM 文本（服务端可直出）；loading 仍是“JS 才渲染的纯客户端遮罩”，不会让无 JS 页面出现死遮罩。
- **原型 ≠ 实现**：页面里的“原型 · 示例数据”标签、底部控制器、`force-focus` 截图辅助都不会进产品；实现落点见各节“实现建议”。

---

## 3. 空目录空态（#223）

> 用户原话：“目录为空时图标不居中、文案也有问题、整个设计太差，重新设计，先出原型图”。

**现状**：旧证据 [`shots/before-empty-1440.png`](shots/before-empty-1440.png)（取自 2026-12-22 验收证据）；带十字标注的对照见 [`shots/empty-icon-centering.png`](shots/empty-icon-centering.png)。当前实现：`src/server/browse.rs::empty_state_html` 输出 `.empty-state` + `.trust-icon.empty-icon`（72px 圆、`secondary-container`）+ folder 图标 + h1 + 一句说明 + 返回上一级 / 返回首页；拷贝为“这个目录是空的 / 这里还没有文件或子目录。”、“没有可显示的内容”、“这个目录里有内容，但都被隐藏或跳过了（隐藏目录与跳过目录不会显示）。”

### 3.1 现状的三个问题（可验证）

1. **图标确实不居中**：在 `main 51f20a7` 的空目录页用 CDP 量到：圆底 72×72（`y=164..236`，中心 200），图标 36×36（`y=176..212`，中心 194）→ **向上偏 6px**。原因是 `web/src/styles/app.css:2521` 还留着旧堆叠布局的 `margin-bottom: 12px`（外加宽高规则被后面的 36px 规则覆盖），在 flex 居中里把 icon 占了 12px 的下边距。`line-height` 并不是问题（已是 `1`）。**原型里新 `.empty-icon` 不再带任何 margin，结果见 `shots/measurements.json`：A/B 两个方向、1440 与 390 下圆心与图标中心偏差均为 0.00px。**
2. **文案“不像人话”，也没有区分场景**：真实空和过滤后共用同一套壳；“隐藏或跳过”这种实现术语直接对用户说；安全模式只写“没有可显示的文件或目录”，不解释安全模式只放行什么；根目录与深层目录的操作一样，根目录没有可执行的下一步。
3. **操作层级弱**：两个胶囊按钮并列，根目录直接没有动作；移动端两个按钮仍然挤在一行；没有“主操作 / 次操作”的明确优先级。

### 3.2 两个方向

- **方向 A「安静留白」（推荐）**：[`empty-state.html?dir=A`](empty-state.html) · 截图 [`shots/empty-1440-A-deep.png`](shots/empty-1440-A-deep.png) / [`shots/empty-390-A-deep.png`](shots/empty-390-A-deep.png)
  垂直居中、72px 圆底（外圈一圈 42% `secondary-container` 的柔光环）+ 36px folder；24px 标题、14/22 说明；过滤后 / 安全模式在标题上方加一枚 28px 的高 28px 小徽标（`已隐藏 3 项` / `安全模式 · 已隐藏 2 项`）；主操作是 filled 胶囊、次操作是文字按钮；移动端主操作整行 48px、次操作居中文字按钮；**根目录不出现任何链接**，用一句“把文件或文件夹放进根目录后刷新页面”交待下一步。
- **方向 B「目录名片」**：[`empty-state.html?dir=B`](empty-state.html) · 截图 [`shots/empty-1440-B-deep.png`](shots/empty-1440-B-deep.png) / [`shots/empty-390-B-deep.png`](shots/empty-390-B-deep.png)
  居中一张 620px 的 `surface-container-lowest` 信息卡（圆角 24、border + 轻阴影、左对齐）：56px 圆底图标 + 标题、说明、徽标；下面 3 列事实栏 `已隐藏 / 位置 / 过滤规则`（或 `状态 / 位置 / 下一步`、`显示范围`）；操作左对齐。更像“目录信息”，适合需要把原因讲清楚的运维 / 排错场景。

| | A 安静留白（推荐） | B 目录名片 |
|---|---|---|
| 气质 | 轻、空、像一页纸 | 信息优先、像一张状态卡 |
| 视觉重心 | 垂直居中，72px 圆 | 左对齐信息卡，56px 圆 |
| 解释力 | 说明 + 徽标 + 安全模式脚注 | 说明 + 徽标 + 3 个事实字段（位置、规则、下一步） |
| 移动端 | 居中、主按钮整行、次按钮文字 | 卡片占满、事实栏纵向、操作整行 |
| 风险 | 纯空态较“静”，信息少 | 卡片边框 / 阴影与现有“无边框主岛”相比更重 |
| 适合 | 日常空目录、默认方案 | 过滤 / 安全模式、需要解释规则时 |

**推荐**：A 为主（它把现有 M3 空态继续做干净，且没有把“空”变成一张告警卡）；**把 B 的“位置 / 过滤规则”信息块作为 A 在过滤后 / 安全模式下的可选增强**——原型 A 已用徽标 + 说明承担同等信息，不额外加卡。若评审更看重解释密度，可整体换 B。

### 3.3 状态矩阵与最终文案

数据条件来自 `src/server/browse.rs::empty_state_html`：`filtered > 0` 即 `data-empty-kind="filtered"`，`safe` 是服务端 `--safe`；`data-empty-action="parent|home"` 沿用现有属性，方便测试迁移。

| 状态 | 数据条件 / 原型参数 | 徽标 | 标题 | 说明 | 主操作 | 次操作 |
|---|---|---|---|---|---|---|
| 深层空 | `filtered=0`、非根、`parent != "/"`（`state=deep`） | — | 这里还是空的 | 文件夹里还没有文件或子目录。返回上一级，或回到首页看看别处。 | 返回上一级 | 回到首页 |
| 浅层空 | 非根、`parent == "/"`（`state=shallow`） | — | 这里还是空的 | 文件夹里还没有文件或子目录。回到上一级，换一个文件夹看看。 | 返回上一级 | —（上一级就是首页，不重复给） |
| 根目录空 | `rel == ""`（`state=root`） | — | 根目录还是空的 | 把文件或文件夹放进根目录后刷新页面，就能在这里看到它们。 | —（不渲染自链） | — |
| 过滤后空（非 safe） | `filtered > 0 && !safe`（`state=filtered`，示例 N=3） | `已隐藏 3 项`（info 图标） | 这里的内容没有显示 | 目录里有 3 项被过滤掉了：以 . 开头的隐藏目录，以及 node_modules 这类被跳过的目录不会出现在列表里。 | 返回上一级 | 回到首页 |
| 安全模式过滤后空 | `filtered > 0 && safe`（`state=safe`，示例 N=2） | `安全模式 · 已隐藏 2 项`（lock、tertiary 容器） | 安全模式隐藏了这里的内容 | 当前只显示 Markdown、图片和 HTML 源码。这个目录里的 2 个文件不在可显示范围内。 | 返回上一级 | 回到首页 |

补充：

- **安全模式脚注**：“需要查看全部文件时，请用非安全模式重新启动 mirador。”（原型 A 显示在说明下方，12px 小字 + info 图标）。
- **压缩包内空目录**沿用同一组件：面包屑已经给出虚拟路径；返回上一级回到虚拟父目录，**不特殊加“回压缩包根”按钮**（现有面包屑 / `..` 链已覆盖）。若后续想看更精确的“压缩包内为空”文案，可在 `ArchiveView` 上加一个布尔传给 `empty_state_html`（不在此原型范围）。
- **浅层 / 深层**是同一个 `parent` 动作的两种文案；<220px 或更窄时不做特殊处理，320 已验证不溢出。
- 失败统计：目前 `filtered` 也把“读 metadata 失败”的条目算进去；文案用中性的“被过滤掉了”，不承诺全是隐藏目录。若要精确拆分见 Q5。

### 3.4 响应式 / 视觉规格

| 项 | 桌面（≥721px） | 移动（≤720px） | 验证 |
|---|---|---|---|
| 容器 | 主岛内垂直 + 水平居中；A 内容宽 ≤560，B 卡宽 ≤620 | 主岛内上对齐；左右 16/14px；A 为 52px 顶距；B 卡 padding 20 | 1440 / 390 截图 |
| 图标圆底 | A 72×72、图标 36×36；B 56×56、图标 28×28 | A 64×64 / 30×30；B 48×48 / 24×24 | A 1440/390 偏差 0.00px；B 同 |
| 标题 | A 24/32、500；B 22/30、500 | 21/28 | 截图 |
| 说明 | 14/22，A 最宽 460；`overflow-wrap:anywhere` | 同，自然换行 | 390 两行 |
| 徽标 | 28px 高、圆角全、label-medium | 同 | filtered / safe 截图 |
| 操作 | A 居中，主 filled 42px 高 + 次 text；B 左对齐 | 主按钮 100% 宽 48px 高；次按钮文字居中；B 同 | 390 / 320 截图 |
| 320 宽 | — | 320×720 无横向溢出；按钮 / 文案不溢出 | `verify` 32 项空态断言 + 截图 |

**图标几何居中的实现要点**（给实现）：不要再给圆里的 `.icon` 加任何 `margin`；用 `display:grid;place-items:center;line-height:1` 的固定方形内框包住字形（原型 `.empty-icon > .icon` 设死 `width/height/font-size` 与 `margin:0`）。旧规则 `app.css:2521` 的 `margin-bottom:12px` 只能留给“图标在标题上方、不在圆底里”的旧堆叠用法，或直接删除。验收时可以量 `getBoundingClientRect()` 的圆心 / 图标中心（原型阈值 ≤0.5px；实测 0.00px）。Material Symbols 的字形本身有 1px 级视觉偏移，属于字体度量；如果要更“光学居中”可再加 `-0.5px` 的 `translateY`——原型没有加，先以几何居中为准。

### 3.5 交互 / 无障碍

- 语义：`<section class="empty-state" aria-labelledby>` + `<h1 id="empty-title">`；图标 `aria-hidden="true"`（标题/说明已表达含义，不重复念“空文件夹”）；面包屑是 `<nav aria-label="面包屑"><ol>`，当前项 `aria-current="page"`。
- 操作是原生 `<a href>`：真链接、可中键 / 新标签 / 无 JS；主操作 `返回上一级` 的 href 沿用现有 `directory_parent_href`（编码目录），根目录不渲染自链；浅层不重复给“回到首页”。
- 无动画、无 `prefers-reduced-motion` 负担；状态切换（原型控制器是审阅 UI）不算产品交互。
- 对比度：标题 `on-surface`、说明 `on-surface-variant`、徽标 `on-secondary-container` / `on-tertiary-container` 均用 M3 对；安全模式徽标从蓝色系切到紫色系（tertiary），过滤后徽标保持中性。
- 焦点环：`a:focus-visible` 2px `focus-ring`。

### 3.6 实现建议

- **服务端** [`src/server/browse.rs`](../../../src/server/browse.rs)：`empty_state_html(rel, filtered, safe)` 的输出改成“标题 + 说明 + 可选徽标 + 可选脚注 + 操作”；kind / filtered / root 的 `data-empty-*` 保持，便于测试。`filtered` 计数来自 `list_dir` 已有统计，根判断用 `rel.trim_matches('/').is_empty()`，父链沿用 `directory_parent_href`（不要拼 `//`）。图标容器换成专用 `.empty-icon`，不要再用 `.trust-icon.empty-icon` 继承错误页的样式；旧 `.empty-state .trust-icon { background: error-container }` 规则要一起删或改成显式类。
- **CSS** [`web/src/styles/app.css`](../../../web/src/styles/app.css)：新增 `.empty-icon`、`.empty-chip`、`.empty-a` / `.empty-b` 与 720 断点；把 `:root` 之外的旧 `.empty-state .icon.material-symbols-rounded { margin-bottom:12px }` 移除（或限制为 legacy 选择器）；清理 `.empty-state .trust-icon` 的错误色覆盖。不要动 `.trust-panel`（错误 / 信任页仍要用红色/黄色语气）。
- **失败/根/过滤判断**保持在服务端，客户端不需要新增 JS（全静态、仍无 JS 可用）；若要做“刷新”之类动作，直接链回当前路径即可，但推荐根目录维持无动作（避免自链，也符合现有测试）。
- **测试**：[`tests/features/directory.test.mjs`](../../../tests/features/directory.test.mjs) 187–245 行、[`tests/features/archives.test.mjs`](../../../tests/features/archives.test.mjs) 的空目录断言需要跟着新文案改（当前断言 `'这个目录是空的'`、`'没有可显示的内容'`、`'隐藏或跳过'`、`'安全模式'`）。建议新增：`icon` 圆心 / 圆底中心偏差 ≤0.5px（1440 与 390）；根目录 0 个 `[data-empty-action]`；浅层只有 parent；320px `scrollWidth <= innerWidth`；过滤 / safe 的徽标文本。**不要恢复** `.DS_Store` 计数、根目录自链、把过滤后说成“空”。
- **文档**：`docs/reference/features.md`（F-133 附近空态描述）、`docs/manual/README.md` 的目录页章节；截图证据建议放 `docs/testing/evidence/<日期>/` 并在验收报告登记（本轮只交原型，不在 `docs/testing/` 写东西）。

### 3.7 待确认（空态）

- A vs B（推荐 A）；A 的徽标 / 安全模式脚注是否保留；B 是否只在过滤 / safe 时作为“增强版”出现。
- 根目录只给说明、不放按钮（当前无自链）——是否希望加一个“刷新”/“在设置里更换根目录”的入口？（后者需要把设置页链接带进正文，会扩大暴露面，默认不做。）
- 过滤后文案是否要把“隐藏 / 跳过 / 读取失败”拆开（Q5）；`filtered` 总数是否要精确到“隐藏 2 项、跳过 1 项”。
- 压缩包内空目录是否要单独的标题 / 脚注。

---

## 4. 设置页逐项 `?` 说明（#224）

> 用户原话：“设置页里都有配置但我看不懂；每个小条目（压缩包、搜索）后加问号，hover 看到含义与建议大小；出原型图”。

**现状**：设置页已有大量字段和几段 `settings-path` 说明（例如“端口显示当前实例启动时的实际绑定值……”），但字段标题后没有统一的 `?`；现存的 `.settings-help` 只用于**插件依赖**（`settings_ui.rs:1024` 的“依赖：……”）与 `fmt-card-info`，走 `web/src/help-tip.ts` 的纯文本气泡，“含义 / 默认值 / 建议值 / 示例”都没有。用户面对“压缩包最大体积 200 MB”“搜索单批最多扫描文件数 2000”只能猜。

### 4.1 设计：统一 `?` + 结构化说明

- **每个配置条目的标题后**放一个 22×22 的圆形 `?` 按钮（`—` 视觉 1px `outline-variant` 描边，12px 600 字重；hover 变 `surface-container-high`；展开时填充 `primary`）。移动端放大到 28×28；`:focus-visible` 2px `focus-ring`。伪元素把点击区扩到 **36×36（桌面）/ 42×42（移动）**，不改变行高。
- **覆盖范围**：服务 6 项、内容与预览 6 项、导出 3 项、资源限制 14 项（压缩包 5 + 搜索 5 + 文件夹打包 1 + 格式化 3）、TLS 与诊断 3 项、插件示例 4 项（3 个插件卡 + rustfmt 路径）——共 **36 个 `?` / 33 个字段 + 3 个插件**。字段值 / 默认值 / 范围全部取自 `main 51f20a7` 的 `cli.rs` / `limits.rs` / `settings_ui.rs` / `docs/manual`；每个 `?` 的内容在 [`assets/settings-data.js`](assets/settings-data.js)（可逐项审改）。
- **内容模板**（5 段，最多 300–380 字，面板内可滚动）：
  1. **标题**（字段名）+ info 小图标 + 右上 `×`；
  2. **是什么**：1–2 句人话（不出现未解释的实现词）；
  3. **默认 / 建议**：两格小卡（默认值来自代码；建议值是 UX 推荐，带单位与范围；无单位字段写“1–5”这类范围；`0 的含义` 单独一格说明“不限制”还是“不允许”）；
  4. **例如**：用具体数字 / 文件名举例（`一个 1.2 GB 的设计素材包 → 调到 2 GB`；`8000 被占用时回退 10 → 8001–8010`）；
  5. **边界 / 提示**：必须 >0、1024 进制、保存后重启生效、是否影响当前运行、安全提示等。
- **不与现有 `settings-path` 说明打架**：原页面的段落（端口实际值、资源限制总述、根目录/Trust 说明）保留；`?` 负责“这个字段是什么、填多少”，段落负责“当前实例的状态 / 全局规则”。若后续觉得重复，可以再把段落收进 `?` 的 footnote（本轮不动）。

**资源限制字段示例（完整表在 `settings-data.js`）**

| 分组 · 字段 | 默认 | 建议 | 示例（面板原文） |
|---|---|---|---|
| 压缩包最大体积 | 200 MB | 200 MB – 2 GB | 一个 1.2 GB 的设计素材包 → 调到 2 GB；只看代码压缩包，保持 200 MB 即可。 |
| 解压后总量上限 | 1 GB | 1–4 GB | 200 MB 的素材包解压后有 1.8 GB → 调到 2 GB。 |
| 最多条目数 | 20000 | 20000–100000 | 打包了 node_modules 的包可能有 5 万条 → 调到 100000。 |
| 单条目大小上限 | 100 MB | 100–500 MB | 压缩包里有个 300 MB 的视频 → 调到 500 MB。 |
| 解压缓存上限 | 4 GB | 4–16 GB | 经常翻大素材包、临时盘充足 → 8 GB 减少重复解压。 |
| 搜索单批最多扫描文件数 | 2000 | 2000–5000 | 4 万文件的笔记库：默认要多次“继续搜索”；5000 每次更久但点击更少。 |
| 搜索单批扫描时间上限 | 1200 ms | 800–2000 ms | 大文件多时约 1.2 秒一批；想少点几次可到 2000，但要接受每次更久。 |
| 搜索结果最多组数 | 40 | 30–60 | 命中 120 个文件：默认先给 40 组。 |
| 搜索结果最多条数 | 200 | 100–300 | 结果很密时默认最多 200 条。 |
| 搜索单文件最多条数 | 5 | 3–10 | 长文档命中 80 次：默认只列前 5 条。 |
| 文件夹打包临时 zip 上限 | 256 MB | 256 MB – 1 GB | 600 MB 素材文件夹 → 1 GB；超出提示“文件夹过大，无法打包下载”。 |
| 格式化器上传上限 | 256 MB | 256 MB | rustfmt 通常十几 MB；只影响上传格式化器。 |
| 格式化输出上限 | 32 MB | 32–64 MB | 20 MB 生成代码输出可能 >32 MB，调到 64 MB。 |
| 格式化并发数 | 2 | 1–2（笔记本）/ 2–4（工作站） | 多人同时格式化大文件 2 够用；想安静填 1。 |

其余关键字段：`监听范围`（默认 127.0.0.1，建议保持）、`监听端口`（8000）、`端口回退次数`（10）、`HTML 第二 origin 端口`（留空自动，主端口 +1）、`设置页端口`（留空自动，主端口 +2）、`根目录`（启动时目录，建议单独只读资料目录）、`安全模式`（关）、`预览上限`（20 MB，建议 20–64 MB，0 不限制）、`压缩包最大嵌套深度`（2，1–5）、`关闭搜索`（关）、`信任当前根目录`（跟随已有 Trust）、`安全级别`（0 Strict）、`导出资源上限`（50 MB，0 不限制）、`导出最大页数`（200，0 不限制）、`导出最大深度`（16，0 不限制）、`TLS 证书` / `TLS 私钥`（留空）、`输出请求日志`（关）、`Markdown 渲染`（始终启用）、`Prettier 格式化`（启用）、`系统工具 · rustfmt`（启用 / PATH 自动探测）及其路径字段。

### 4.2 交互状态机

**桌面（>720px，有 hover）**

| 触发 | 行为 |
|---|---|
| 鼠标移入 `?` | 立即打开（可加 80–120ms 意图延迟，原型为即时）；非固定。鼠标可以移入浮层；离开 trigger 后 170ms 才考虑关闭，移入浮层取消关闭 |
| 键盘 Tab 到 `?` | `focus` 打开非固定浮层；`:focus-visible` 焦点环 |
| 键盘继续 Tab | 焦点可以先到本字段输入框、再到浮层关闭按钮；**只要焦点还在本字段内，浮层保持**；离开字段 170ms 后关闭（便于“开着说明对照输入”） |
| 点击 `?` | 固定（pinned）；再点一次 / 点 `×` / 点空白 / `Esc` 关闭；固定后移开鼠标不关 |
| 滚动 / 视口 resize | 关闭浮层（避免脱离 trigger；不跟滚动做 sticky） |
| `Esc` | 关闭浮层；如焦点在 trigger 或浮层内，焦点回到 trigger；不冒泡到别处 |
| 鼠标离开（未固定） | 170ms 后若鼠标 / 焦点都不在 trigger 或浮层 → 关闭 |

**移动 / 窄屏（≤720px）**

- 没有 hover；点击 `?` 在**该字段控件正下方**内联展开（`position: static`，在文档流里，把后面的字段推下去），不覆盖任何输入；`×`、再次点击 `?`、`Esc`、点空白都会收起；同一时刻只展开一个。
- 展开后不会自动滚动走；如果用户手动滚走，内联面板留在原位（不是浮层，无需跟随）。
- 触屏 Tablet（>720px 但有 touch）：点击 `?` 就是固定浮层，同样可用；不依赖 `(hover: hover)`。

**浮层定位（关键，决定“不遮挡”）**

- 宽 360px、圆角 16、`surface-container-lowest` 背景 + 1px border + elevation-3；`max-height: min(72vh, 470px)`，内部 `.field-help__scroll` 独立 `overflow-y:auto`，`overscroll-behavior:contain`（长内容可滚动，不把页面带着滚）。
- **优先贴在“当前字段控件”的正下方**：`top = 控件底 + 10`，`left = trigger 左缘` 并 clamp 在视口内；顶部 12px 小箭头指向 `?`（`--arrow-x` 随 trigger 位置）。下面放不下时**翻到字段上方**（箭头朝下，`bottom` 贴 trigger 上方 10px）；上下都放不下才退化为视口底部 clamp。
- 因为定位用 `position: fixed` 并挂在字段 DOM 内，**祖先不能有 `overflow: hidden/clip` 或 `transform`**（原型卡片特意不设 `overflow: clip`）；实现时若设置页有滚动容器，用 fixed + 视口坐标 / 或 portal 到 `body`。`z-index` 低于原型控制器，在产品里应高于 sticky 设置头部（原型 `.settings-standalone-head` z=12，浮层 z=80）。
- **取舍**：浮层不会盖住本字段的标签与输入（`verify` 的 `overlap=false`），但会盖住下一行相邻字段——这是瞬时层，移出 / Esc / 点空白即关；如果你更在意“一点都不能盖”，选 Q2 的桌面内联方案（代价是每次点 `?` 表单会跳动）。原型在 390 下已经证明内联展开不会破布局。
- 不裁切：`verify` 在 1440 下检查浮层 `top/bottom/left/right` 全在视口内；浮层内容自身可滚动，长字段（搜索扫描时间、压缩包上限）都能看完整。深色截图 [`shots/settings-1440-help-archive-dark.png`](shots/settings-1440-help-archive-dark.png) / [`shots/settings-390-inline-archive-dark.png`](shots/settings-390-inline-archive-dark.png) 已覆盖。

### 4.3 无障碍

- 触发器是真正的 `<button type="button">`（不是 `span[tabindex]`）：`aria-label="查看「压缩包最大体积」的说明"`、`aria-haspopup="dialog"`、`aria-expanded`、`aria-controls`、`aria-describedby`（指向整张说明，读屏聚焦即可听全；展开时 aria-expanded=true 同步）。原 `.settings-help` 的 `span tabindex=0` 只用于插件依赖，建议后续也换成 button。
- 说明面板 `role="dialog"`（非模态）、`aria-labelledby` 指向标题、内部 `×` 按钮有 `aria-label="关闭说明"`；不设 `aria-modal`、不做 focus trap（非模态帮助，不能抢用户输入；Tab 可继续走）。
- 焦点顺序自然：`?` 在 label 之后、控件之前；关闭后焦点回 trigger（`closeHelp({restoreFocus:true})`）；`Esc` 在 trigger / 控件 / 面板内都有效。移动端点 `×` 收起后焦点回 `?`。
- 色 / 对比：说明正文 `on-surface` 13/20；次要信息 `on-surface-variant`；例子的左边 3px primary 竖条 + 表面色差；不靠颜色单独传达状态（`aria-expanded` 同时变）。
- 触控：视觉 22/28px，点击区 36/42px（可再加大到 44）；浮层关闭按钮 28/36px。
- 文字可选中复制；鼠标从 trigger 移到浮层已保持打开（`verify`）。建议实现沿用 `help-tip.ts` 的“选中文本时不关闭”逻辑（原型已省，见 4.5）。

### 4.4 实现建议

- **数据**：在 Rust 侧建 `FIELD_HELP: &[(&str, FieldHelp)]`（或 JSON 内嵌）——每个字段 `id → { title, meaning, default, advice, example, note }`；字段渲染时按 id 查表输出 trigger + 隐藏面板。原有 `settings-path` 段落保留。
- **前端**：新增 `web/src/islands/settings-help.ts`（或扩展现有 `web/src/help-tip.ts`）：
  - 服务端输出 `.field-help-trigger`（`data-field` / `aria-controls`）与相邻的 `.field-help` 结构；JS 只做打开 / 定位 / 关闭 / 焦点，不请求网络 → 内容可直接 no-JS 看到（如果愿意用 `<details>` 降级，可在无 JS 时把面板显示成 details；至少文本在 DOM 里，读屏 `aria-describedby` 可用）。
  - 复用 `web/src/ui/layers.ts` 的 `pushLayer` 做 `Esc` / 外部点击的层级协调（避免与导出确认框 / 导航浮层抢 Esc）；复用 `help-tip.ts` 的 hover 延迟、selection 保护、`aria-describedby` 绑定思路。
  - 位置计算函数（原型 `positionFloating`）直接可搬：字段内控件 rect → below / above；`--arrow-x`；视口 clamp；`max-height` 已由样式控制。窄屏用 `matchMedia('(max-width: 720px)')` 切换 `is-inline`（不依赖 hover 能力）。
  - `aria-describedby` 指向面板且面板 `role=dialog` 时，读屏会先念全部说明再念按钮，可能偏长；若测试反馈啰嗦，可改成 `aria-describedby` 只指向简短 `meaning` + `aria-controls` 展开读余下。**待确认**。
- **样式**：新增 `.field-help-trigger` / `.field-help*` 规则；不要覆盖现有 `.settings-help::after` / `.fmt-card-info::after`（插件依赖气泡还在用）。新 trigger 不要用 `data-tip`，避免两套 tooltip 机制同时响应。
- **测试**（`tests/features/settings.test.mjs` 等）：hover 打开（`Input.dispatchMouseEvent mouseMoved`）、focus（真实 Tab）、click 固定、再点关闭、Esc、外部点击、滚动关闭；`aria-expanded`/`aria-controls`/`aria-describedby` 完整；浮层不遮本字段控件（rect 不交叠）、完全在视口内；390 点击 → 内联、字段高度增长、无横向溢出；深色截屏；每个字段 trigger 数 = 字段数，`missingHelp = 0`。可复用原型 `tools/verify.mjs` 的断言（已在 169 项里覆盖 30+ 条）。
- **文档**：`docs/manual/README.md` 的参数表补“建议值”列或链接；`docs/reference/features.md` 的 F-132 说明补“设置页 `?` 说明”；`docs/testing` 的报告 / 截图按流程补。
- **文案审校**：`assets/settings-data.js` 可直接作为审校稿；改成产品文案时仅需替换字符串（`backtick` → `<code>`、`**` → `<strong>` 的小规则见脚本）。
- **范围**：插件卡片（Markdown / Prettier / rustfmt）以及插件依赖气泡也要有 `?`；TLS、导出、诊断同理。原型已全量覆盖 36 个触发器；“每个配置条目”的实现也要按这张表补全，不要只做资源限制。

### 4.5 待确认（设置 `?`）

- 浮层位置：字段下方（已实现，遮下一项） vs 桌面内联（不遮但推布局） vs 右下角固定面板；见 Q2。
- 建议值（Q3）——“建议”是 UX 用语，是否要写成“常见值”避免被当成官方推荐？是否需要对“安全级别 / 信任根目录”这类安全项加更明显的风险措辞？
- 是否把现有 `settings-path` 段落（如端口实际值说明）并入 `?` 面板以减少页面长度；还是保留原位（本原型保留）。
- 长说明的滚动条是否可接受；390 内联面板会让页面变长（实测把字段撑高 ~400px），是否可以。
- 触发区 36px 是否要加大到 44px（会略微增加 label 行高度）；`aria-describedby` 念全文是否太啰嗦。
- 插件示例只做 3 张卡 + rustfmt 路径，剩余 9 个系统工具 / 其余核心插件卡片是否照同一模板补（预期是；需确认文案）。

---

## 5. 按功能 loading 动效（#222）

> 用户原话：“旧格式化色块已删、统一遮罩太丑、希望每个耗时功能有相关小动画，如打开压缩包往外拿东西”。

**现状**：`web/src/ui/loading.ts` 是统一遮罩：全屏 scrim + 居中卡片（`surface-container-high`，max 340px）+ 20px 圆环 spinner（`loading-spin`）+ `loading-message` + 可选进度条 / 取消。文案只有“正在解压… / 正在搜索… / 正在格式化… / 正在压缩文件夹… / 正在加载…”。旧证据 [`shots/before-loading-1440.png`](shots/before-loading-1440.png)。相关测试：`layout.test.mjs:340-355, 518`、`search.test.mjs:147`、`source.test.mjs:184`、`archives.test.mjs:434`、`export.test.mjs`、`harness.mjs` 的 `installLoadingRecorder` 都直接断言 `.loading-spinner` / `loading-spin`。

### 5.1 设计：一个外壳 + 六种“小场景”

保留**统一的、可复用的**遮罩组件与生命周期；把“转圈”换成**语义相关的动效小画**，并在标题下加一行 12px 的细节（文件名 / 动作 / 阶段）：

- **卡片**：`surface-container-lowest` 白底（深色为 `#0a0f12`）+ 1px `outline-variant` + 圆角 20 + elevation-3；宽 `min(400px, 100vw − 32px)`、padding 14×16、横向布局：**60px 场景圆底** + 标题/细节/进度 + 可选取消按钮；桌面高 88–110px（在现有“≤420 宽 / <140 高 / 居中 ±2px”的断言范围内）。导出保持**底部 dock**（同样的卡，不挡正文、不拦截点击）。
- **遮罩**：`scrim 27%`（`color-mix`，带 rgba 回退）+ `blur(2px)`（比原来更轻）；入场 160ms 淡入 + 180ms 卡片上浮；**离场保持立即移除**（不做延迟淡出，避免旧遮罩留在 bfcache / 下一次导航）。
- **场景圆底**按语义分三组色：`secondary-container`（解压 / 预览 / 保存 / 目录）、`tertiary-container`（格式化 / 文件夹 zip）、`primary-container`（搜索 / 导出）——同一套 M3 token，不引入新色。
- **文案**：主标题全部沿用现有字符串（`正在解压…`、`正在搜索…`、`正在格式化…`、`正在压缩文件夹…`、`正在加载…`、`正在保存…`、`正在导出单文件 HTML… 68%`），以避免大规模改测试；新增的只是 `.loading-detail` 一行（不参与 `role=status` 的主消息朗读? 实际在卡片内会被一起读；如担心太啰嗦，实现时可 `aria-hidden` detail 或用 `aria-describedby`）。
- **导出**不改成居中：它是非阻塞进度，底部 dock 的语义保留（进度条 + 阶段 + %）；离线包的不确定进度同样走 export 场景。

**场景表（时长 / 循环 / 进度 / 取消）**

| # | 场景 | 触发 | 标题 → 细节（原型） | 动效一句话 | 循环 | 进度 | 取消 |
|---|---|---|---|---|---|---|---|
| 1 | **解压** `extract` | 点压缩包 / 进入压缩包内目录 / 内层压缩包 | 正在解压… → 资料.zip · 正在取出里面的内容 | 盒子拉链亮起，一张文档从盒口向上抽出来，淡出再循环 | 1.9s | 无（不确定不假装百分比） | 否（浏览器导航，Esc 让浏览器停加载） |
| 2 | **格式化** `format` | 源码页「格式化」，超过 180ms 才显示 | 正在格式化… → app.ts · Prettier · 只调整排版，不改内容 | 错位代码条依次对齐到缩进参考线，末尾弹出对勾 | 1.7s | 无 | 否（沿用现有不可取消；保留按钮“格式化中…”） |
| 3 | **搜索** `search` | 提交顶栏 / 搜索页表单（“继续搜索”仍走行内） | 正在搜索… → 「部署」· 在全部文件中查找 | 放大镜在文字行上扫过，经过处浮出命中高亮，末尾闪两个匹配点 | 1.7s | 无 | 否 |
| 4 | **预览导航** `preview` | 点文档 / 源码 / 媒体链接（延迟 180ms 防闪） | 正在加载… → 正在打开预览：发布说明.md | 一叠纸被掀起：前页抬起、微微倾斜，露出后页一角 | 1.9s | 无 | 否 |
| 5 | **文件夹 zip** `zip` | 目录页文件夹行「打包下载」 | 正在压缩文件夹… → 资料集 · 24 项 → 资料集.zip | 文件从文件夹飞进 zip 盒，拉链头向下拉合；盒体轻弹 | 1.9s | 不确定（细条） | **是**，按钮「取消」，可 Escape |
| 6 | **导出** `export`（底部 dock） | 单文件 HTML / 离线包 / PNG | 正在导出单文件 HTML… 68% → 收集链接文档 · 已内嵌 2 / 3 篇 | 文档向下滑进托盘，箭头向下，托盘轻弹；进度条走真实百分比 | 1.6s | **确定** 68%（aria-valuenow；离线包为 indeterminate） | 否（现有语义：不阻塞、不拦截点击） |
| 7 | 保存设置 `save` | 设置页提交「保存 / 保存并重启」 | 正在保存… → 写入 Profile · 重启后生效 | 开关滑到打开位，右上角弹出对勾 | 1.4s | 无 | 否 |
| 8 | 目录导航 `nav`（兜底） | 普通目录链接，或没有专属场景的链接 | 正在加载… → 正在进入：资料库 / 项目 / | 文件夹 + 两枚向右的路径箭头依次亮起（克制） | 1.3s | 无 | 否 |
| 9 | 错误态 | 压缩超时 / 打包失败 / 导出失败时 | 压缩超时，请重试 → 资料集没有打包完成，可以关闭后重试 | **静态**错误图标（`error-container` 圆底 + error 色）+ 标题 error 色 + 「关闭」 | — | 无 | 是（「关闭」/ Esc） |

**代表帧 / GIF**（`shots/gifs/`，720×448、20 帧、约 50–150KB）：

| 场景 | GIF | 关键屏 1440 | 关键屏 390 |
|---|---|---|---|
| 解压 | [`gifs/loading-extract.gif`](shots/gifs/loading-extract.gif) | [`shots/loading-1440-extract.png`](shots/loading-1440-extract.png) | [`shots/loading-390-extract.png`](shots/loading-390-extract.png) |
| 格式化 | [`gifs/loading-format.gif`](shots/gifs/loading-format.gif) | [`shots/loading-1440-format.png`](shots/loading-1440-format.png) | [`shots/loading-390-format.png`](shots/loading-390-format.png) |
| 搜索 | [`gifs/loading-search.gif`](shots/gifs/loading-search.gif) | [`shots/loading-1440-search.png`](shots/loading-1440-search.png) | [`shots/loading-390-search.png`](shots/loading-390-search.png) |
| 预览 | [`gifs/loading-preview.gif`](shots/gifs/loading-preview.gif) | [`shots/loading-1440-preview.png`](shots/loading-1440-preview.png) | [`shots/loading-390-preview.png`](shots/loading-390-preview.png) |
| 文件夹 zip | [`gifs/loading-zip.gif`](shots/gifs/loading-zip.gif) | [`shots/loading-1440-zip.png`](shots/loading-1440-zip.png) | [`shots/loading-390-zip.png`](shots/loading-390-zip.png) |
| 导出 | [`gifs/loading-export.gif`](shots/gifs/loading-export.gif) | [`shots/loading-1440-export.png`](shots/loading-1440-export.png) | [`shots/loading-390-export.png`](shots/loading-390-export.png) |

另有：保存 / 导航 / 错误 1440 & 390 关键屏（`loading-{1440,390}-save|nav|error.png`）、减弱动效 `loading-{1440,390}-reduced-motion.png`、分镜长图 [`shots/loading-storyboard-1440.png`](shots/loading-storyboard-1440.png)。

> 分镜每个场景取 4 个代表时刻（如解压 0.12s / 0.56s / 0.98s / 1.38s），用 Web Animations 的 `currentTime` 暂停后截图；GIF 用同样方式 20 帧确定性定格编码（不是录屏抽帧）。细节与时间线见 [`loading-storyboard.html`](loading-storyboard.html)。

### 5.2 保留的统一语义（逐条）

| 语义 | 原型 / 建议实现 |
|---|---|
| **180ms 防闪** | 导航（`NAVIGATION_DELAY=180`）与格式化（`FORMAT_OVERLAY_DELAY=180`）保持原值；快请求一帧都不闪。压缩包 / 搜索表单 / 保存 / 导出按现状：点击即显示。原型 1440 截图用 `?freeze=` 定格，不参与加载计时。 |
| **取消** | 仅 zip（「取消」）与错误态（「关闭」）是可取消的；打开遮罩后焦点落到取消按钮、关闭后归还焦点；`Esc` 经 `ui/layers` 同一层栈取消；其他场景 `Esc` 不误关（导航由浏览器 Stop，格式化为现有不可取消语义）。 |
| **进度** | 导出确定性进度：`role=progressbar`、`aria-valuenow`、`aria-valuemin/max`、`aria-label="导出进度"`；离线包 `is-indeterminate` + `aria-valuetext="进行中"`；zip 用不确定细条；其余场景**不显示**假进度条。 |
| **错误** | `tone=error`：场景换静态 error 图标 + 标题 error 色；卡片尺寸 / 布局不跳；不自动消失；「关闭」可用；`div[data-tone]` 驱动；不新造错误弹窗或整屏红块。现有 toast / 导出失败文案保持。 |
| **减弱动效** | `prefers-reduced-motion: reduce` 关闭所有循环和入场动画（不动画化），保留 SVG 的**基础静态代表帧**（原型每个 `.sc-*` 都有 base 样式，如解压=抽出半截、格式化=已对齐 + 对勾、搜索=放大镜 + 高亮），进度条变成静态 100% 填充；遮罩仍会显示（`opacity:1`）、文案可读。已用真实 `Emulation.setEmulatedMedia` 验证并截图。 |
| **bfcache / pagehide** | 不改：`installNavigationLoading` 的 pagehide / pageshow 清理、`clearNavigationLoading`、超时兜底 15s 全部保留；`close()` 取消 delay/timeout 定时器；overlay 单例。 |
| **无 JS** | 遮罩只由 JS 创建，服务端 HTML 不出现 `.loading-overlay`；无 JS 页面照常可读 / 搜索 / 源码；原型里的 noscript 仅提示。 |
| **无障碍** | 卡片 `role="status" aria-live="polite" aria-atomic="true"`；场景 / 动画 `aria-hidden="true"`；进度 `role=progressbar`；取消是 `<button>`；错误沿用 status（不突然切换为 assertive 打断）；只可取消的操作才移动焦点。 |
| **`data-loading` 自定义文案** | 继续优先生效；场景按目标 URL 选（archive → extract；文档 / 源码 / 媒体 → preview；其他 → nav）；详情行可省略。 |
| **打印 / 隐藏** | `@media print { .loading-overlay { display:none !important } }` 保留。 |
| **`loading-overlay` / `loading-card` / `loading-message` / `loading-progress` / `loading-cancel` 类名** | 全部保留，只把 `.loading-spinner` 换成 `.loading-stage` + `.scene` SVG，并新增 `.loading-detail`；方便测试渐进迁移。 |

### 5.3 动效实现说明

- 每个场景是 48×48 的 inline SVG（约 8–12 个节点）+ 少量 CSS keyframes（`assets/loading.css`）；**没有 JS rAF 循环、没有 canvas、没有动画位图、没有外部资源**；元素初始样式就是 reduced-motion 的静态代表帧。
- 只动 `transform: translate/rotate/scale` 与 `opacity`；`transform-origin` 用 `view-box` / `fill-box`（Chrome 111 支持）。无布局抖动（卡片高度固定，内容不换行溢出）。
- 循环节奏 1.3–1.9s，无闪烁（最大位移都是缓动，不是快速闪）；hover 不触发场景重播（避免晃眼）。场景在卡片出现时从 0 开始播；`?freeze=` 只用于截图 / GIF 的确定性定格（产品不需要）。
- 修复一个可读性问题：**解压 / 文件夹 zip 的盒子**有阴影椭圆 + 拉链；**预览**用倾斜纸叠区分于“解压”（不是从盒子里出来）；**搜索**用放大镜 + 高亮；**导出**用向下箭头 + 托盘，与 zip 的“飞进盒子”区分。这是评审最该看“是否一眼能认出来”的部分。

### 5.4 实现建议

1. **`web/src/ui/loading.ts`**：`LoadingOptions` 增加 `scene?: 'extract' | 'search' | 'preview' | 'format' | 'zip' | 'export' | 'save' | 'nav'` 与 `detail?: string`；`buildElements` 把 `.loading-spinner` 换成 `.loading-stage` + `sceneSvg(scene)`；新增 `.loading-detail`（`setDetail`），`tone=error` 时 stage 用 error 图标（`<span class="icon" data-icon="error">`）。`setMessage` / `setProgress` / `setCancel` / 超时 / `active` 单例 / delay / focus 逻辑保持。
   - 把场景 SVG 与 `sceneSvg()` 放在新文件 `web/src/ui/loading-scenes.ts`（或与 loading.ts 同目录但拆出以控行数；注意代码规模门禁 ≤1000 行 / 函数 ≤150 行）。
2. **场景选择**（`installNavigationLoading` 里现成的 `navigationMessage(url)`）：`isArchivePath(url)` → extract；`isPreviewNavigation(url)`（`.md`/`.markdown`/源码 / 媒体 / `?raw=1` 等）→ preview；`search` submit → search；`settings` submit → save；其他 → nav。`data-loading` 自定义文案仍覆盖 message；场景可另用 `data-loading-scene` 可选覆盖。
3. **调用点**：
   - `web/src/islands/dirzip.ts`：`showLoading({ scene: 'zip', message: '正在压缩文件夹…', detail: '…', cancelLabel: '取消', onCancel })`；错误时 `setMessage(...)` + `setDetail(...)` + `tone=error`（stage 自动换 error）。
   - `web/src/islands/source.ts`：`showLoading({ scene: 'format', detail: '… · 只调整排版，不改内容', delay: 180 })`；保留 `FORMAT_OVERLAY_DELAY`。
   - `web/src/islands/export.ts`：`startProgress` / `updateProgress` 时 `scene: 'export'`，`detail` 写阶段 / 文件名；离线包 indeterminate 仍用 `updateProgress(0, '生成离线包', { indeterminate: true })`（文案保持不变）；`dock: 'bottom'`。
   - `loading.ts` 的 `onSubmitCapture`：搜索 → `scene: 'search'`；设置 → `scene: 'save'`；`navigation` 里的 `isArchivePath` → `scene: 'extract'`。
4. **测试迁移清单**（经检索）：
   - `tests/features/layout.test.mjs`：`slowShow.spinner`（340）→ `slowShow.stage === 'preview'` 或 stage 存在；`spinnerAnimation === 'loading-spin'`（342 / 518）→ 场景动画名（如 `pv-page`）；`card.width < min(45vw,420)` / `height < 140` 仍满足（400×~100）；`reduced motion` 断言 `spinnerAnimation` 时改为场景动画为 `none`。
   - `tests/features/harness.mjs` 的 `installLoadingRecorder`：`spinner` / `spinnerAnimation` 字段 → `stage` / `sceneAnimation`（建议保留旧字段兼容或一起改）；`card` 量测不变。
   - `tests/features/archives.test.mjs:434`（`navShow.spinner`）、`search.test.mjs:147`、`source.test.mjs:184`（`.loading-spinner`）→ 改场景断言 + `.loading-stage[data-scene]`；`archives.test.mjs:382` 的 `正在压缩文件夹` 文案保持。
   - `tests/features/export.test.mjs` 的进度日志断言看 `label` / `aria-valuenow`：保持 `loading-message` 含阶段与 `aria-valuenow` 不变；新增 `.loading-detail` 不应改这些 log；离线包 indeterminate 断言不变。
   - 新增：每个场景 `data-scene` + `.scene` 存在且互不相同；`prefers-reduced-motion` 下 `.scene` 动画为 none、静态帧可见（`getComputedStyle` + `opacity`）、遮罩仍在；`role=status/live=polite`；取消 focus / Escape；错误态 icon；`pagehide` 清理仍绿。
   - 更新 `docs/testing/evidence`、`docs/testing/reports`、`docs/reference/features.md`（F-134 等 loading 条目）与 `docs/manual/README.md` 的耗时操作说明。
5. **性能 / 安全**：SVG 内联在 JS bundle（约 6–8KB gzip）；无新请求；不涉及 CSP / 外链 / Worker；动画层数少（每场景 3–6 个），不会抢占主线程。
6. **代码规模**：`loading.ts` 已 421 行；新增 scenes 独立文件、样式放 `app.css` 的 loading 区块；跑 `node tests/check-code-standards.mjs` 确认。

### 5.5 待确认（loading）

- 六类比喻是否“一眼能认出”；是否要更强的类比（比如解压动画里显示压缩包名 / 文件飞出的数量），还是保持现在的极简小画。
- 保存 / 目录导航是否要专属场景（当前 7/8 是兜底级）；通用导航是否可直接用 `preview` 的纸叠（不合适，目录不是预览）→ 现在用文件夹 + 箭头。
- 预览导航标题保留 `正在加载…`（少改 `layout.test`），还是按功能改成“正在打开预览…”？导出的标题：现有阶段文案（`收集链接文档… 68%`） vs 原型的 `正在导出单文件 HTML… 68%`——需要确认测试与文案取向。
- 是否给 zip 的进度条去掉（原型加了不确定细条）；搜索/解压是否也要不确定细条；是否让导出也可取消（新增取消语义，现状没有）。
- 卡片从 `surface-container-high` 改为 `surface-container-lowest`、scrim 从 32% → 27% 的观感是否接受；是否需要保留一个“极简模式 / 关动画”的用户开关（默认跟随 `prefers-reduced-motion`）。

---

## 6. 证据与复现

### 6.1 产物清单

- **HTML 原型**：`index.html`、`empty-state.html`、`settings-help.html`、`loading.html`、`loading-storyboard.html`
- **代码**：`assets/tokens.css`（从 `app.css` 提取）、`base.css`、`empty.css`、`settings.css`、`loading.css`、`proto.js`、`settings-data.js`、`loading-scenes.js`、`loading.js`；`assets/fonts/` 4 个 woff2（约 180KB）
- **截图 PNG**（`shots/`，共 64 张）：空态 2 方向 × 5 态 × 2 尺寸 = 20 张 + 320 窄屏 2 张 + 深色 3 张（25 张）；图标对比 `empty-icon-centering.png` 1 张；设置 1440 8 张（overview、limits、4 类说明、focus、深色）+ 390 5 张（overview、2 个内联、深色内联、triggers）；loading 1440/390 各 10 张（8 场景 + error + reduced）+ 分镜 1 张；index 2 张；before 引用 2 张。
- **GIF**（`shots/gifs/`）：`loading-extract.gif`、`loading-format.gif`、`loading-search.gif`、`loading-preview.gif`、`loading-zip.gif`、`loading-export.gif`（720×448，20 帧）
- **机器可读**：`shots/measurements.json`（图标圆心偏差、浮层与输入框是否交叠、loading 卡片几何、GIF 帧数 / 大小、深色 / reduced 检查）
- **验证日志**：`shots/verify.txt`（169 项全过）

### 6.2 复现命令

```bash
cd <repo>
# 1) 交互 / 几何 / Chromium 111 静态扫描（约 2–3 分钟，随机端口静态服务）
node docs/research/4.2.0-prototypes/tools/verify.mjs | tee docs/research/4.2.0-prototypes/shots/verify.txt

# 2) 全量 PNG / GIF / 测量（Chrome for Testing + ffmpeg；约 4–6 分钟）
CHROME=/Users/hpy/dev/PROJECTS/vibes/md-preview/.chrome-for-testing/bin/chrome \
  node docs/research/4.2.0-prototypes/tools/capture.mjs

# 只重跑一部分：empty | settings | loading | storyboard | gifs | index
node docs/research/4.2.0-prototypes/tools/capture.mjs gifs
```

- `make-icon-centering.py`（可选）重新生成 `shots/empty-icon-centering.png`。

`capture-lib.mjs` 里的 `gotoProto` 会显式等新 URL + 原型 `ready` 类，避免同标签页连续导航时 `readyState` 仍为旧的 `complete` 导致的竞态（这是这轮踩到的坑，原型脚本已修）。
- 截图用 harness 同款 headless Chrome（`--headless=new`、`--blink-settings=primaryPointerType=4,...` 保证桌面 hover 媒体为 `hover`）；390 用 `Emulation.setDeviceMetricsOverride(mobile:true)`；减弱动效用 `Emulation.setEmulatedMedia` 真实模拟。
- 全程不碰 8000 / 8002 / 8004：静态服务只绑定 `127.0.0.1` 的随机空闲端口，且只读 `docs/research/4.2.0-prototypes/`。

### 6.3 已量测的关键数字（完整见 `shots/measurements.json`）

| 项 | 结果 |
|---|---|
| 现状空态图标偏移（main `51f20a7`，1440） | 圆底中心 y=200，图标中心 y=194 → **−6.00px**（根因见 3.1；对照图 `shots/empty-icon-centering.png`） |
| 原型空态图标居中（A 1440/390、B 1440/390） | 圆心 / 图标中心偏差 **0.00px / 0.00px**（每个组合都量） |
| 空态横向溢出 390 / 320 | 无（`scrollWidth <= innerWidth`） |
| 设置 `?` 1440 浮层 | `overlap=false`（不盖本字段的 number input + 单位 select）；panel 在视口内；`is-below` 生效 |
| 设置 390 内联 | `position` 在文档流、`overlap=false`、字段高度增加（面板 ~400px），`scrollWidth <= innerWidth` |
| loading 卡片 1440 | 宽 400、高 ~90–110、圆心 / 视口中心偏差 ≤1px（且 <140 高、<420 宽） |
| reduced motion | 场景动画 `animation-name: none`，SVG 仍在、遮罩 opacity 1、文案可读，进度静态可见 |
| Chromium 111 静态扫描 | 禁用特性命中 0（light-dark / @starting-style / @scope / subgrid / field-sizing / interpolate-size / @view-transition / anchor / text-wrap） |

### 6.4 当前验证覆盖

`verify.mjs` — **PASS=169 FAIL=0**：
- 空态：2 方向 × 5 态 × 2 宽度的标题 / 操作 / 图标居中 / 无溢出 / kind 属性 / 徽标 / 根目录自链；A/B 320、360 无横向溢出。
- 设置：触发器与面板数量一致（36/36）、`aria-describedby` 全部存在；真实鼠标 hover 打开、可移入浮层、点击固定、移开不关、Esc、外部点击、真实 Tab 聚焦（`:focus-visible` 命中）、Tab 到输入框保持、Escape；390 点击内联、字段撑高、不遮输入、无溢出、关闭按钮、Escape。
- loading：8 场景 + error 的 role / live / 文案 / 专属 SVG / 无 `.loading-spinner` / 取消 / 进度 / dock / 居中紧凑；error 静态图标；取消按钮与 Escape；reduced-motion；390 无溢出。
- 静态：>111 特性扫描 0 命中。

未覆盖（明确说明）：真实触摸设备手势（用 390 + mobile viewport 模拟）、VoiceOver / NVDA 实际朗读（只做 ARIA 结构 + Tab / focus 行为检查）、Chrome 111 实机（本机只有 159 的 Chrome for Testing；静态扫描 + 标准语法约束）、打印样式（沿用现有 `@media print` 隐藏遮罩）。

### 6.5 旧证据引用

- 空态 before：`docs/testing/evidence/2026-12-22/archive-and-empty/02-empty-nested.png` → 拷入 `shots/before-empty-1440.png`（只作对照，不改原证据）
- loading before：`docs/testing/evidence/2026-12-22/loading/archive-loading.png` → `shots/before-loading-1440.png`
- 图标 6px 偏移的现状数字来自本轮在 `main 51f20a7` 临时空目录上的 CDP 量测（未改仓库文件；脚本临时放 `/tmp`）。

---

## 7. 本轮没做的事

- 没有改产品代码 / 测试 / 文档地图 / `docs/testing/**`；没有新增 issue、没有 push、没有 PR。
- 没有动 8000 / 8002 / 8004 或任何已有预览服务器（审核期间只用自己的随机端口静态服务，脚本结束即关）。
- 没有实现“当前方案之外”的增强：过滤计数拆分、设置页 `settings-path` 合并、用户可关动画开关、导出取消、触摸设备专属手势、插件全量说明文案。
- 没有改 `assets/fonts/` 的全量 5MB Material Symbols（原型只用 UI 子集里已有的图标；新场景是自绘 SVG，不依赖新字形）。

---

*原型与说明：2026-12-23 · `docs/4.2.0-prototypes` · 等待用户确认后由 lead 安排实现 issue。*
