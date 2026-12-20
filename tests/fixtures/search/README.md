# 文件名/正文搜索、分批与行定位

- 对应功能：F-36 / F-37 / F-38 / F-39 / F-40 / F-41 / F-42 / F-43 / F-44 / F-99 / F-124 / F-130
- 夹具根：`tests/fixtures/search/root/`

启动：

```bash
cargo build --release
./target/release/mirador --root tests/fixtures/search/root --trust --port 8003 --port-tries 0
```

- 自动测试：`node tests/run-feature.mjs search`

## 人工复测

1. 按 `/` 打开搜索弹层，搜索 `needle` 并提交，确认结果按文件分组、整行链接、中文与大小写不敏感。
2. 搜索 `CaseNeedle` 与 `关键词`，确认文件名匹配覆盖所有文件；搜索 `HIDDENNEEDLE` 不返回 `.hidden` 与 `node_modules`。
3. 点击 Markdown 内容结果跳到 `/doc.md#L<n>` 高亮对应块；点击文本结果跳到源码页对应行。
4. 搜索扩展名未知的 `notes.foo` 命中正文并跳到源码行；`blob.dat` 等二进制不返回正文命中；带 `dir=nested` 时 `nested/child.md` 排在其余目录之前。
5. 390px 下打开带关键词的结果页，确认页头标题、统计徽标与搜索框左对齐且无横向溢出。
6. 自动测试会在临时副本中生成 45 个文件，验证首批 40 组与“继续搜索”追加。

## 清理

- 停止临时服务，释放测试端口；自动测试使用临时副本，不修改夹具文件。
