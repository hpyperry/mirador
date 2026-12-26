# Markdown 渲染与安全链接

- 对应功能：F-17 / F-18 / F-19 / F-20 / F-21 / F-22 / F-23 / F-24 / F-25 / F-27 / F-40 / F-104
- 夹具根：`tests/fixtures/markdown/root/`

启动：

```bash
cargo build --release
MIRADOR_CONFIG_DIR=/tmp/mirador-markdown-config ./target/release/mirador run markdown --root tests/fixtures/markdown/root --trust --port 8003
```

- 自动测试：`node tests/run-feature.mjs markdown`

## 人工复测

1. 打开 `/index.md`，检查标题锚点、任务列表只读复选框、表格 `style` 对齐、脚注/提示块/定义列表/emoji/上下标/高亮/剧透/数学标记和代码块。
2. 检查裸 HTML 保留、相对链接改写为根相对 URL、`[跳到 Lists](#lists)` 可跳转。
3. 打开 `/bad-links.md`，确认 `javascript:` 与非法 `data:` 链接不生成可点击 `href`，`data:image/` 图片放行。
4. 打开 `/index.md?raw=1`，确认源码页行锚点与复制/预览入口正常。

## 清理

- 停止临时服务，释放测试端口；自动测试使用临时副本，不修改夹具文件。
