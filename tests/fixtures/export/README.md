# 导出图片/PDF/单文件 HTML/离线包

- 对应功能：F-95 / F-104 / F-112 / F-113 / F-114 / F-115 / F-119 / F-132
- 夹具根：`tests/fixtures/export/root/`

启动：

```bash
cargo build --release
./target/release/mirador --root tests/fixtures/export/root --trust --port 8003 --port-tries 0
```

- 自动测试：`node tests/run-feature.mjs export`

## 人工复测

1. 打开 `/doc.md`，检查导出菜单：PNG 长图、PDF 打印、单文件 HTML、离线包。
2. 导出单文件 HTML，确认样式/字体/代码高亮/图片/链接文档内嵌、脚本原行为与代码复制按钮；用 `/media.md`、`--export-max-pages 1` 或 `--export-max-bytes 1` 触发降级，确认弹窗列出未内嵌类别、数量与原因（触发上限时显示对应设置项与当前值）；用 `/missing-links.md` 确认 404 链接逐条列出路径与 HTTP 状态、不误报导出上限；取消不下载，确认后才继续导出。
3. 导出离线包，确认可达 Markdown/HTML/静态资源按原路径打包、`_mirador/` 离线资产与链接改写。
4. 导出 PNG / 单文件 HTML / 离线包时，底部出现统一 loading 卡片（与全屏 loading 同一视觉：spinner + 阶段文案 + 进度条；离线包生成阶段为不确定动画）；完成后卡片收起、按钮恢复；导出不阻塞页面滚动。

## 清理

- 停止临时服务，释放测试端口；自动测试使用临时副本，不修改夹具文件。
