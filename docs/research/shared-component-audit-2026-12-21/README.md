# 共享组件 / 重复实现审计（2026-12-21）

- 审计基线：`9f299fc`（server.rs 五刀与 settings_ui 拆分之后）
- 方式：两个只读子代理分别审计前端 `web/src/**` 与 Rust/server 侧；未改代码、未构建、未跑测试。完整证据、引用行号与验证命令见两份明细。
- 范围：不在本轮的 copy feedback 改造（已单独在 #181 落地）；本报告只列“还有哪些地方各自实现、可以抽公共组件/控制器”。

## 先看这几项

| 优先级 | 候选 | 重复证据 | 建议共享落点 | 代价 |
|---|---|---|---|---|
| P1 · 前端 | 主题/色板 manifest 单源 | 6 个色板 id 硬编码在 **7 处**（TS×2、Rust×3、CSS token+swatch）；两处内联启动脚本白名单已不一致（`page.rs` 缺 `tide`） | `src/theme.rs` + `web/src/theme.ts` + `<html data-palettes>` | 0.5–1 人日，低风险 |
| P1 · 前端 | Escape / 外部点击 layer 栈 | 12 个 Escape handler / 10 个文件；7 处 document click dismiss；8 处 `stopPropagation`；多层可能同时留着 | 新 `web/src/ui/layers.ts` | 1–1.5 人日，中风险 |
| P1 · 前端 | Dialog / 确认框 / focus trap | 3 套 dialog lifecycle + `window.confirm` + zip overlay；`showModal` 12 处、`aria-modal` 仅 1 处、手写 Tab trap 仅 1 处 | 新 `web/src/ui/modal.ts` | 1.5–2.5 人日，中高风险 |
| P2 · 前端 | Popover / menu 控制器 | 5 套 open/close/ARIA；`aria-expanded` 15 处/8 文件；三个岛共写 `.more-menu` | 新 `web/src/ui/popover.ts` | 1.5–2.5 人日 |
| P2 · 前端 | Tooltip 收口 | `[data-tip]` CSS 组重复 3 轮、`::after` 两个近似块、DOM `.help-tip`、4 处 `title` | `help-tip.ts` 与 `app.css` 单块 | 0.5–1 人日 |
| P2 · 前端 | content scroller / 滚动条 | overflowY 判定 5 处、`clamp` 3 份、rail 逻辑双份 | 新 `web/src/ui/scroller.ts` | 0.5–1 人日 |
| P1 · 服务端 | 逐字/近逐字重复 helper | `now_unix`×2、随机 token/hex×3、`descriptor`×2、`escape_html`×2、`root_name`×2 等 | 新 `src/util.rs` | 2–4 小时，低风险 |
| P1 · 服务端 | HTTP 响应/错误构造器 | 16 处手拼 `Response::builder()`；设置页 3 个响应漏 `nosniff`；15 处相同 `plain_error` | 新 `src/server/http.rs` | S–M，低–中风险 |
| P1 · 服务端 | 23 个 asset handler wrapper | main origin 15 + settings origin 8，各自路由表 | 新 `src/server/asset_routes.rs` | S，中风险 |
| P1 · 服务端 | 两份 HTML document shell | `page.rs::html_page` 与 `settings_ui.rs::settings_document` 的 doctype/head/theme boot/asset 链接近重复；`font_preloads` 在 settings_ui 却被 page 使用 | 新 `src/server/document.rs` | M，中风险 |
| P1 · 服务端 | 配置文件原子写 / 私有写 / 文件锁 | 原子写约 10 处、私有写 3 处、文件锁 7 处，重试/阻塞/读回语义不一 | 新 `src/fsutil.rs` | M–L，中高风险 |

完整排序、行号证据、误报风险与建议批次见：

- [前端审计明细](frontend.md)
- [Rust/server 审计明细](server.md)

## 已统一 / 不建议预建

- `toast` 已只有 `web/src/utils.ts` 一处实现（8 个调用点），无需再抽。
- `tabs/segmented` 在本 commit 不存在，不建议预建抽象。
- cookie/session 只有一处解析/签发；`error_page` 是单一入口。
- `export.ts` 与 `offline.rs` 的内联复制/导出模板因“导出必须自包含”与跨语言限制，无法直接共享运行时；先做一致性测试，不强行合并。

## 建议批次（尚未开工）

1. 主题/色板单源 → 2. Escape/layer 栈 → 3. dialog/modal → 4. server S5 小 helper → 5. server S2+S3 → 6. server S1 → 7. server S4（小步）→ 其余 P2。
2. 代码规模门禁已生效：抽离后若文件/函数缩小，要在同一 PR 用 `node tests/check-code-standards.mjs --update` 收紧基线；不要用 `--allow-growth` 掩盖缩小遗漏。
3. `app.css` 四层叠写是独立 CSS 债，不搭车组件抽离。
