# 源码页、行锚点、分块与轻量模式

- 对应功能：F-28 / F-29 / F-30 / F-31 / F-32 / F-33 / F-34 / F-35 / F-101 / F-106 / F-107 / F-108 / F-109 / F-122 / F-123 / F-128 / F-130 / F-134
- 夹具根：`tests/fixtures/source/root/`

启动：

```bash
cargo build --release
MIRADOR_CONFIG_DIR=/tmp/mirador-source-config ./target/release/mirador run source --root tests/fixtures/source/root --trust --port 8003
```

- 自动测试：`node tests/run-feature.mjs source`
- 格式化截图巡检：`node tests/format-probe.mjs <out-dir>`（逐夹具触发格式化并输出 PNG）
- 大文件格式化压力探针：`MIRADOR_BIN=<mirador> node tests/format-stress.mjs`（1–5 MB 夹具固定写到 git 忽略的 `tests/tmp-format-stress/`，可直接用 `--root tests/tmp-format-stress` 启动预览；系统工具由本机 PATH 探测）

## 人工复测

1. 打开 `/demo.rs`，检查行号、语法高亮、点击行号 `#L3` 跳转、页内查找与复制、minimap/large 文件表现；打开 `/minimap-long.rs`（约 2900 行）检查长源码滚动、缩略图定位与自定义滚动条。
2. 打开 `/format.json` 点击「格式化」确认换行缩进与行号更新，再点「原文」恢复；大文件/慢 Worker 下超过 180ms 才出现统一 loading 卡片（全屏淡遮罩 + 居中紧凑状态卡，`role=status`，不再出现占满正文的骨架色块），完成后自动消失，快速完成不闪烁；`/demo.rs` 不支持格式化不显示按钮；轻量模式不显示格式化。
   全部格式化夹具在 `/format/` 目录：`data.json`、`normal.css`、`script.js`、`no-semi.js`、`mixed-quotes.js`、`module.mjs`、`legacy.cjs`、`component.jsx`、`types.ts`、`component.tsx`、`styles.css`、`styles.scss`、`styles.less`、`page.html`、`legacy.htm`、`page.xhtml`、`page.xht`、`config.yaml`、`config.yml`、`mixed.yaml`、`doc.mdx`、`data.json5`、`data.jsonc`、`tag.vue`、`widget.svelte`、`schema.graphql`、`query.gql`、`config.xml`、`schema.xsd`、`settings.ini`、`legacy.cfg`、`legacy.conf`、`app.properties`、`long.properties`、`app.env`、`.editorconfig`、`Sample.java`；Markdown 的 `notes.md`、`guide.markdown`、`doc.mdx` 以及 HTML/XHTML 的 `page.html`、`legacy.htm`、`page.xhtml`、`page.xht` 需要加 `?raw=1`（或点目录行的「源码」）进入源码页再格式化；可信根下直接打开 HTML/XHTML 原文按设计不强制 charset，夹具自身带 `<meta charset="utf-8">` 或 XML 声明。
   `schema.xsd` 类型徽标为 `XSD`、按 XML 高亮并可格式化为多行；`legacy.dtd`（`DTD`、XML 高亮）与 `script.bat`/`helper.cmd`（`BAT`、DOS 高亮）不显示格式化按钮，也不显示“无内置格式化器/请安装 shfmt”等页面提示；`deploy.sh` 在没有 `shfmt` 的 PATH 下同样不显示按钮与提示（支持矩阵见 `docs/manual/README.md`）。
   **内容保持硬规则**：格式化只允许改变空白/缩进/换行；注释原文、字符串/数字字面量原文（引号、转义、`.aspx` 长 URL、YAML 单双引号、块标量缩进）以及非空白 token 必须逐字一致。Prettier 候选按原文风格选项生成，过不了统一内容保持门就丢弃；仍不通过时走保守排版（只重排空白），否则保留原文。`no-semi.js`、`mixed-quotes.js`、`mixed.yaml`、`long.properties` 分别覆盖无分号单引号 JS、混合引号 JS、YAML 单双引号/块标量与 properties 长注释 URL；`normal.css` 验证正常 CSS 仍走 Prettier。格式化视图不再把 Prettier 结尾换行显示成多一行，行号、分块与代码文本保持一致。
3. 打开 `/plain.txt`、`/notes`、`/mdx.mdx` 确认源码页头与编码/行数信息；`?raw=1` 查看 Markdown 源码。320px 下打开 `/minimap.rs` 确认“更多”“信息”按钮同一行对齐，点击“信息”能看到类型/大小/编码/行数/修改时间全部字段，滚动时圆角滚动条在主岛右缘内。
4. 自动测试会在临时副本生成 >256KB 且 >500 行文件与 >20MiB 文件，分别验证分块懒加载与 `data-source-lite` 轻量模式。另生成 3.6MB 单行 JSON 与 5000 字符长行混合文本：长行自动软换行、首屏可见、行号随换行高度对齐、`#L<n>` 定位与页内查找仍可用。
5. 格式化失败时弹出 M3 弹窗（图标、标题“格式化未完成”、副标题原因、「确定」/「简单格式化」；不再显示旧提示、尝试次数或设置命令）；不把 `Broken pipe`、语法版本错误等原始 stderr 展示给用户。系统 rustfmt 先试 edition 2024 再回退 2021；tombi 以 `TOMBI_OFFLINE=true` 强制离线。

## 清理

- 停止临时服务，释放测试端口；自动测试使用临时副本，不修改夹具文件。
