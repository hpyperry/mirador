# 统一 Material 3 设计语言：低饱和雾蓝灰基调、六套色板与统一文件图标

- Status: accepted（已落地：生产样式/模板/图标/测试同步完成）
- Date: 2026-12-18
- 取代：早期 Material 3 迁移中的 GitHub 浅色 + Dracula 深色配色与 40 个彩色文件图标方案。

## 背景

2026-12-17 的生产迁移虽然引入了 M3 token 与 Roboto / Material Symbols，但浅色
GitHub 蓝与深色 Dracula 紫仍是两套色相，文件类型仍使用 40 个彩色 SVG，主岛元信息
仍是点分隔纯文本。2026-12-18 的统一设计原型重新收束设计语言，用户确认进入生产
开发；因长时间阅读紫罗兰色易疲劳，种子色后调整为低饱和雾蓝灰 `#5E6E82`，并保留
“后续可调整种子色”的空间。评审原型已随 2026-12-19 文档整理删除。

## 决定

1. **Material 3 tonal 色板与六套配色**：以低饱和雾蓝灰 `#5E6E82` 为基础种子，
   默认使用潮蓝 `tide`，并支持雾蓝灰 `fog`、苔绿 `moss`、暖陶 `clay`、暮紫 `dusk`、
   玫灰 `rose` 切换；每套色板分别维护浅色与两份逐项一致的深色 token。
   雾蓝灰基准浅色 primary `#4F5F73` / primary-container `#DDE5F0` / background `#F8F9FB` /
   surface-container-lowest `#FFFFFF`；深色 primary `#B9C8DD` /
   primary-container `#37475A` / background `#121417` / surface-container-lowest `#0D0F12`。
   中性色为蓝灰冷灰（浅色 `#F8F9FB`–`#E0E3E8`，深色 `#121417`–`#343840`），
   成功/警告/错误保留语义色容器；系统深色与手动深色两份 token 保持逐项一致。
   链接使用 primary 深一档角色并保留正文下划线：浅色 `#4F5F73` 对 `#F8F9FB` 对比度
   6.2:1，深色 `#B9C8DD` 对 `#121417` 对比度 10.9:1。
2. **保持壳层几何与交互契约**：顶栏、缝隙面包屑、主岛、TOC 岛、目录列宽、操作
   顺序、岛屿清单与滚动规则不变；顶栏/主岛/文件按钮调整为 40×40 圆形图标按钮，
   主岛与顶栏圆角 28px，主岛无描边；仅 Markdown 主岛保留 elevation-1，
   源码/目录/搜索等其他主岛不投影。
3. **组件语言统一**：按钮/菜单/弹层/搜索条/输入框统一 M3 圆角、状态层与 ripple；
   主岛元信息由纯文本改为带 Material Symbols 图标的 tonal assist chips
   （primary-container 高亮文件类型；窄屏把整排元信息收进“信息”浮层，浮层内仍完整显示
   类型、大小、编码、行数、修改时间）。
4. **文件图标按类型独立 + 统一中性容器**：用户明确要求“每一种文件类型都有它自己的
   图标”，而 Material Symbols 官方库没有各编程语言/配置格式的专属标识，因此
   `src/file_icons.rs` 内嵌 40 个 Material Design Icons（Pictogrammers 社区
   Material 风格图标库，Apache-2.0）单色 SVG（`fill="currentColor"`，`file_icon_for`），
   全部渲染在统一的 40px 中性 `surface-container-highest` 圆角底块内，不按文件类别
   区分底色，图标形状本身承担类型识别；未知/无后缀回退 Material Symbols `draft`，
   文件夹保留 Material Symbols `folder` 且共用同一中性底块。其余界面与元信息图标
   继续统一 Material Symbols Rounded。
5. **字体与基线**：继续内嵌 Roboto / Roboto Mono / Material Symbols Rounded，
   浏览器基线为 Chromium 111（[ADR 0046](0046-browser-baseline-chromium-111.md)），
   单文件零外部请求与导出内嵌字体策略不变；正文标题统一 500 字重，表格改为横向
   分隔线与圆角 tonal 容器。
6. **颜色可调整**：颜色集中在 `web/src/styles/app.css` 的 `:root`、`html[data-palette]`
   浅色块与每套色板的两份深色 token 块；更改或新增色板时重新派生整组明暗 color roles，
   并同步 `tests/check-css-baseline.mjs` 的色板同步检查，组件不写死色值。

## 后果

- `web/src/styles/app.css` 追加统一 M3 视觉覆盖层并替换全部 color roles/别名与代码
  高亮 token；`src/server.rs::PageMeta`、`list_dir` 与 `file_icons.rs` 改为 tonal
  chips 与“SVG 文件图标 + 统一中性底块”；单测/黑盒/浏览器探针的旧色值、32px 顶栏、
  表格竖线与图标断言同步更新。评审原型已删除，生产统一使用中性底块。
- `assets/file-icons/` 的 40 个 Material Design Icons 单色 SVG 随二进制打包
  （约 29 KB）并计入图标体积；`THIRD-PARTY-NOTICES.md` 与
  `assets/file-icons/LICENSE-material-design-icons.txt` 记录 Apache-2.0 来源。
- 色板调整需重新生成该色板的浅色与深色 token，并保持系统/手动深色两份逐项一致；
  全站共用同一套语义角色。
- 关联：`tests/fixtures/layout/README.md` 与 `node tests/run-feature.mjs layout`（旧日期报告与原型已随 2026-12-19 文档整理删除）。
