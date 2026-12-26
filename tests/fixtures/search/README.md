# 文件夹名/文件名/正文搜索、分批、统计、高亮与行定位

- 对应功能：F-36 / F-37 / F-38 / F-39 / F-40 / F-41 / F-42 / F-43 / F-44 / F-99 / F-124 / F-130 / F-134 / F-138
- 夹具根：`tests/fixtures/search/root/`

启动：

```bash
cargo build --release
MIRADOR_CONFIG_DIR=/tmp/mirador-search-config ./target/release/mirador run search --root tests/fixtures/search/root --trust --port 8003
```

- 自动测试：`node tests/run-feature.mjs search`
- 夹具要点：
  - `needle-folder/inside.md`：目录名含 `needle`，同时其正文命中 `needle`，用于验证文件夹结果、排序和路径高亮；
  - `needle-notes.md`：只有 basename 命中 `needle`，用于验证文件 basename 排在内容之前；
  - `nested/child.md`：搜索 `nested` 时只应出现文件夹结果，不再因祖先目录名把 `child.md` 当成文件名命中；
  - 其余文件与隐藏目录/二进制覆盖大小写不敏感、中文、未知扩展名、跳过规则。

## 人工复测

1. 按 `/` 打开搜索弹层，搜索 `needle` 并提交，确认结果按文件分组、整行链接、中文与大小写不敏感；排序应为：文件夹 `needle-folder/` → 文件 basename `needle-notes.md` → 内容命中，其余内容命中不排在前面。
2. 搜索 `nested`：只出现文件夹结果 `nested/`（链接到 `/nested/`），`nested/child.md` 不再作为文件名命中出现。
3. 确认文件夹名、文件 basename、目录路径段与片段中的 `needle`/`Needle` 全部高亮（大小写不敏感），图标与“文件夹/文档/条结果”徽标内不出现高亮。
4. 完整且未截断时页头显示精确的 `N 个文件`、`N 个文件夹`、`M 条结果`；有“继续搜索”时或 cursor 页应只显示 `已显示 …`，不冒充总数；继续搜索区文案在上、按钮在下并居中，文案为“这一轮搜索了 N 个文件，还有更多文件未搜索。”。
5. 搜索 `CaseNeedle` 与 `关键词`，确认文件名匹配覆盖所有文件；搜索 `HIDDENNEEDLE` 不返回 `.hidden` 与 `node_modules`。
6. 点击 Markdown 内容结果跳到 `/doc.md#L<n>` 高亮对应块；点击文本结果跳到源码页对应行。
7. 搜索扩展名未知的 `notes.foo` 命中正文并跳到源码行；`blob.dat` 等二进制不返回正文命中；带 `dir=nested` 时 `nested/child.md` 排在其余目录之前。
8. 390px 下打开带关键词的结果页，确认页头标题、统计徽标与搜索框左对齐且无横向溢出；继续搜索区仍居中纵向排列。
9. 自动测试会在临时副本中生成 45 个文件（末尾 5 个 basename 含 `batchneedle`）与 7 行命中的 `manyhits.md`，验证首批 40 组、“继续搜索”追加与高亮、完成后的精确总数、单文件 5 条截断的 `已显示`/`5+ 条结果`、无 JS cursor 页与窄屏布局。
10. 资源限制（F-132）：用 `--search-scan-files 1` / `--search-max-hits 2` / `--search-max-groups` / `--search-hits-per-file 2` 启动 `limits` 夹具做搜索，确认单批扫描文件数、结果组数/条数与单文件条数分别生效，部分批次只显示“已显示 …”且保留“继续搜索”；0 或超过防误配边界（如 `--search-scan-files 0`、`--search-max-groups 0`）会拒绝启动。设置页修改后需重启生效，见 [limits 夹具](../limits/README.md)。
10. 自动测试会在临时副本中生成 45 个文件（末尾 5 个 basename 含 `batchneedle`）与 7 行命中的 `manyhits.md`，验证首批 40 组、“继续搜索”追加与高亮、完成后的精确总数、单文件 5 条截断的 `已显示`/`5+ 条结果`、无 JS cursor 页与窄屏布局。

## 清理

- 停止临时服务，释放测试端口；自动测试使用临时副本，不修改夹具文件。
