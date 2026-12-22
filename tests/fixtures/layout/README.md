# 外壳布局、TOC、主题、响应式与阅读排版

- 对应功能：F-45 / F-50 / F-51 / F-52 / F-54 / F-55 / F-56 / F-57 / F-94 / F-98 / F-100 / F-105? / F-110 / F-111 / F-121 / F-130 / F-132
- 夹具根：`tests/fixtures/layout/root/`

启动：

```bash
cargo build --release
./target/release/mirador --root tests/fixtures/layout/root --trust --port 8003 --port-tries 0
```

- 自动测试：`node tests/run-feature.mjs layout`

## 人工复测

1. 打开 `/doc.md`，检查顶栏 home/导航/文件名/搜索/外观、缝隙面包屑、主岛 sticky 功能区与 1200px 阅读行。
2. 在 1280/1200/1000px 宽度检查常驻 TOC 岛、24px 细轨、内联目录与回顶按钮；打开 `/long.md` 检查 scroll-spy，滚动时确认自定义滚动条在主岛内侧、回顶按钮与滚动条之间留有间隙。
3. 外观浮层切换浅色/深色并刷新保持；检查引用块留白、宽表格、移动端 390px 与打印样式。
4. 在 390/360/320px 检查 `/doc.md`：“更多”和“信息”按钮同高同圆角并水平对齐；点击“信息”浮层能看到类型/大小/编码/行数/修改时间全部字段；滚动主岛确认页面本身不回弹、滚动条在主岛右缘内侧的圆角轨道、回顶按钮让出间距；点击按钮无矩形高亮且松手后无 tooltip/悬停阴影残留；检查 `/search?__mirador=search&q=Layout` 页头左对齐；打开长路径夹具确认面包屑自动增高且不遮挡主岛。
5. 打开 `/no-toc.md` 确认无标题文档单列。
6. 在 DevTools 限速（Slow 3G）下点击同源预览链接：约 180ms 后出现全屏淡遮罩 + 居中紧凑 loading 卡片（“正在加载…”），页面刷新后遮罩消失；快速导航不闪烁；下载链接、`target=_blank`、Ctrl/Cmd 点击、外部链接与 `#` 锚点不触发遮罩；后退（含 bfcache 恢复）后不留遮罩；`prefers-reduced-motion` 下不播放淡入/spinner 动画。

## 清理

- 停止临时服务，释放测试端口；自动测试使用临时副本，不修改夹具文件。
