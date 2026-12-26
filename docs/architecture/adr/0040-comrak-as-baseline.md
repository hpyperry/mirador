# Markdown 基准：以 comrak 为准

- Status: accepted
- Date: 2026-12-07

## 背景

早期方案以本机 VS Code 1.142.0 的 markdown-it 14.3.2 实测输出为语义基准。它让渲染
结果可以逐字节对照，代价是所有 comrak 扩展都要先证明“VS Code 预览也有”，于是脚注、
定义列表、数学、标题 id、emoji shortcode 全部被排除在范围外；后来虽承认一批硬边角
按 comrak 走，基准实际上已经不纯。

用户决定不再逐字节对齐 VS Code：语义以 comrak 为准，扩展集一次开到位。

## 决定

1. **语义基准是 comrak 1.4 的解析与输出**（2026-12-18 由 0.56 升级；空 front matter 块按 1.4 消费为空输出，表单/表格等边缘差异以 golden 为准）。不再声称与 markdown-it 或 VS Code 逐字节
   一致；`www.` 链接化、全角标点、引用定义、alt 文本、front matter 消费都直接采用
   comrak 行为，不再单列 deviation。comrak 升级时以 golden 差异为准做迁移。
2. **启用的扩展**：`table`、`strikethrough`、`autolink`、`tasklist`、`superscript`、
   `subscript`、`footnotes`、`inline_footnotes`、`description_lists`、`alerts`、
   `shortcodes`、`highlight`、`insert`、`spoiler`、`math_dollars`、`math_latex`，
   以及 `front_matter_delimiter = "---"`。`tasklist_classes` 保持开启，供样式挂钩。
   `shortcodes` 需要 comrak 的 `shortcodes` feature（引入 `emojis` 依赖）。
3. **标题 id**：`header_id_prefix = Some("")`，标题输出 `id` 与一个空锚点
   `<a class="anchor">`，`[跳到某节](#标题)` 可用。锚点只在悬停/聚焦时显示 `#`，
   不改变排版。TOC 岛优先复用标题自己的 id；对没有 id 的标题（例如裸 HTML 标题）继续生成 `toc-N` 临时 id 供点击定位。
4. **数学只输出标记**：`math_dollars` / `math_latex` 产出
   `<span data-math-style="inline|display">`，由 CSS 以等宽样式呈现；不引入 KaTeX
   或任何数学引擎，二进制体积不变。公式排版留给后续独立决定。
5. **视觉层不变**：继续使用 vendored `assets/markdown.css` 与 `assets/highlight.css`；
   脚注、提示块、定义列表、`<mark>`/`<ins>`/剧透、数学标记等新结构在
   `web/src/styles/app.css` 补样式，沿用 Material 3 token（[ADR 0045](0045-unified-material-3-language.md)）。
6. **测试策略**：`tests/golden` 是 comrak 输出快照，扩展或升级后整组重生；
   `tests/render_compat.rs` 是行为套件，只保证安全、URL 重写、图片包裹、表格对齐、
   自动链接边界等契约，不再承担“与 VS Code 一致”的职责。
7. **安全与 URL 契约不动**：协议白名单、`data:image` 例外、双次解码与根相对重写、
   CSP、raw HTML 透传都保持原样。这些由 [ADR 0006](0006-html-trust-and-csp.md)、
   [ADR 0017](0017-internal-url-query-disambiguation.md) 与 `AGENTS.md` 硬约束支撑，
   与语义基准无关。

## 考虑过的替代方案

- **继续用 VS Code 基准**：每次加扩展都要先找 VS Code 的先例，实际已经做不到。
- **改用 GFM 规范文本**：规范覆盖不到 front matter、标题 id、定义列表、剧透等，
  仍要额外定规则；comrak 的输出本身就是可执行基准。
- **只放开视觉层**：解决不了扩展被挡的问题。
- **内置 KaTeX**：数学能排版，但二进制大约多 1 MB，还要处理字体许可证。

## 后果

- 标题现在有 `id`，服务端 HTML 会多出锚点元素；搜索行定位与 TOC 优先使用标题 id，
  无 id 标题仍使用 `toc-N` 临时 id。
- `render_compat` 的 5 个“标题无 id / Setext 对齐”用例改写为行为用例；golden
  从 27 例扩到 32 例，新增脚注、提示块、定义列表、行内扩展、数学。
- 升级 comrak 会改变 golden，这是预期行为，不是回归。
- 视觉上正文仍按 VS Code 排版渲染，但不再承诺“看起来和 VS Code 一模一样”。
