# #204 Markdown 表格列宽 / 打印导出与目录表头 hover 证据

- 关联：Issue #204（A. 表格短列/表头换行与 PDF/导出回归；B. 目录表头 hover padding）
- 分支：`fix/table-layout-print-hover`（基于 `c24eaa2`），worktree `/tmp/mirador-410-table`
- 日期：2026-12-22
- 环境：macOS arm64；Chrome for Testing 159.0.8154.112（直接启动 app 内二进制）；Node v22.22.3；release 构建
- 夹具：`tests/fixtures/layout/root/jdbc-table.md`、`tests/fixtures/export/root/jdbc-table.md`（5 列：环境 / 数据库名 / 用户名 / Schema / JDBC URL，3 行含长 JDBC URL）
- 自动测试：`CHROME=<Chrome for Testing 直接路径> node tests/run-feature.mjs layout export --jobs 1` → **PASS=261 FAIL=0**（layout 107 + export 154）
- 机器可读测量：`measurements.json`（本文数字均来自该文件）

> 说明：`00-before-*.png` 是在同一构建上重新注入旧版规则得到的对比图（不是旧 commit 构建），只用于视觉对照。

## A1. 屏幕下短列/表头保宽、长列横向滚动

1440 / 1280 使用主页面 `/jdbc-table.md`；390 为移动端。

| 视口 | `.table-scroll` client/scroll | 表宽 | 表头宽度（环境/数据库名/用户名/Schema/JDBC URL） | 短表头/单元格行数 | 页面 scrollWidth |
|---|---|---|---|---|---|
| 1440 | 1129 / 1250 | 1250 | 63 / 120 / 98 / 79 / 890 | 全部单行 | 1440（不横溢） |
| 1280 | 990 / 1250 | 1250 | 63 / 120 / 98 / 79 / 890 | 全部单行 | 1280（不横溢） |
| 390 | 334 / 1250 | 1250 | 63 / 120 / 98 / 79 / 890 | 全部单行 | 390（不横溢） |

- 修复前（见 `00-before-jdbc-1440.png`）：`Schema` 表头换 2 行、`orders_prod` / `orders_app` 被挤成 2 行、URL 被折成 2 行，`.table-scroll` 不可滚动。
- 修复后（见 `01-jdbc-1440.png` / `02-jdbc-1280.png` / `03-jdbc-390.png`）：短列与短表头按内容保宽单行显示；长 JDBC URL 单行完整保留在表格里，由 `.table-scroll` 横向滚动（`overflow-x: auto`，`scrollLeft` 可移动，390 隐藏部分见 `04-jdbc-390-scrolled.png`）。
- 实现：`.markdown-body table` 屏幕下 `width: max-content; min-width: 100%; table-layout: auto`，`th` `white-space: nowrap`，`th/td` `overflow-wrap: break-word; word-break: normal`。`wide-table.md`（长中文文本 4 列表）同样在 `.table-scroll` 内滚动，390 页面不横溢。

## A2. 打印三路径：固定布局 + anywhere，不裁列/不横向溢出

模拟打印视口宽 688 CSS px（A4 210mm − 左右各 14mm ≈ 688px，与 `@page` 一致），`Emulation.setEmulatedMedia({media:'print'})`，并实际调用 `Page.printToPDF({printBackground:true, preferCSSPageSize:true})` 生成 PDF。

| 路径 | table-layout | table 范围 | cellsClipped / cellsOutside | th white-space | overflow-wrap / word-break / min-width | URL 单元格高 | PDF |
|---|---|---|---|---|---|---|---|
| 主页面（`window.print` 打印媒体） | fixed | 0–688 | 0 / 0 | normal | anywhere / break-word / 0px | 221px | 79432 B，`%PDF-` |
| 单文件 HTML（`file://`） | fixed | 0–688 | 0 / 0 | normal | anywhere / break-word / 0px | 221px | 78897 B，`%PDF-` |
| 离线包（`file://`） | fixed | 0–688 | 0 / 0 | normal | anywhere / break-word / 0px | 221px | 79046 B，`%PDF-` |

- 主页面：`app.css` 末尾 `@media print` 保留并补全 fixed + anywhere 兜底（`min-width:0`、`max-width:100%`、`th *`/`td *`、`break-inside:auto`）。
- 单文件导出：`collectExportCss` 会跳过所有 `@media print`；`web/src/islands/export.ts` 的 extra `@media print` 已补齐同一套表格兜底，导出 HTML 中可检索到 `table-layout: fixed !important` / `overflow-wrap: anywhere !important` / `min-width: 0 !important`。
- 离线包：嵌入完整 app.css，`_mirador/offline.css` 含打印表格规则（`offlineCssHasPrintTableRules=true`）；并在最终 print 块补 `html, body { padding: 0 !important }`，消除 `assets/markdown.css` 遗留的 `0 26px` 打印内边距，使离线包打印同样铺满 688px 可打印宽度（此前只有 584px，`orders_staging` 会被迫折行）。
- 截图：`05-jdbc-main-print.png`、`07-jdbc-export-print.png`、`09-jdbc-offline-print.png`；PDF：`jdbc-main-print.pdf`、`jdbc-export-print.pdf`、`jdbc-offline-print.pdf`。

## B. 目录表头 `.dir-sort` hover padding / 状态层几何

- 桌面：`.dir-sort` `padding: 4px 0; margin: 0` → `padding: 4px 6px; margin: 0 -6px`；≤720px：`padding: 4px 2px` → `padding: 4px 4px; margin: 0 -4px`。负 margin 抵消 padding，标签仍落在原列边界上。
- 1440 hover「大小」（见 `10-dir-sort-hover-1440.png`，旧规则对照 `00-before-dir-sort-hover-1440.png`）：
  - 按钮 54.6×28（旧的 42.6×28）；`::before` inset `0px`、`opacity 0.08`、`border-radius 8px`，按钮自身背景仍透明。
  - hover 前后文字 `left=943.4` 不变；按钮右缘 992 − paddingRight 6 = 986 = `.head-size` 列右缘 = 目录行 `.meta-size` 右缘。
  - 名称文字左缘 250 = 列左缘 = 行 `.nm` 左缘；页面 scrollWidth 1440，不横溢。
- 390 hover（见 `11-dir-sort-hover-390.png`）：按钮 padding 4px、状态层覆盖 50.6×32 按钮、`textAlignedToColumn=true`、页面不横溢。
- 排序：点击「大小」后 `.head-size[aria-sort=ascending]` 正常（layout 测试断言）。

## 证据文件

| 文件 | 内容 |
|---|---|
| `00-before-jdbc-1440.png` / `00-before-dir-sort-hover-1440.png` | 旧规则对照（注入旧 CSS 模拟） |
| `01-jdbc-1440.png` / `02-jdbc-1280.png` | 修复后 1440 / 1280 屏幕表格 |
| `03-jdbc-390.png` / `04-jdbc-390-scrolled.png` | 390 初始与横向滚动后 |
| `05-jdbc-main-print.png` + `jdbc-main-print.pdf` | 主页面打印媒体 |
| `06-jdbc-export-screen-1440.png` / `07-jdbc-export-print.png` + `jdbc-export-print.pdf` | 单文件 HTML `file://` 屏幕与打印 |
| `08-jdbc-offline-screen-1440.png` / `09-jdbc-offline-print.png` + `jdbc-offline-print.pdf` | 离线包 `file://` 屏幕与打印 |
| `10-dir-sort-hover-1440.png` / `11-dir-sort-hover-390.png` | 目录表头 hover 状态层 |
| `measurements.json` | 所有屏幕/打印/PDF/hover 测量值 |
