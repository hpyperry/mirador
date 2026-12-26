# 媒体预览岛与 PDF/图片内联

- 对应功能：F-14 / F-105 / F-125 / F-130 / F-135
- 夹具根：`tests/fixtures/media/root/`

启动：

```bash
cargo build --release
MIRADOR_CONFIG_DIR=/tmp/mirador-media-config ./target/release/mirador run media --root tests/fixtures/media/root --trust --port 8003
```

- 自动测试：`node tests/run-feature.mjs media`

## 人工复测

1. 打开 `/`，点击图片/视频/音频行（包括文件名、图标或大小/修改时间区域），检查媒体预览岛打开、居中面板、工具条、缩放/旋转/网页全屏/系统全屏与关闭动画；工具条上一项/下一项与 `n / total` 可跨图片/视频/音频切换，PageUp/PageDown 也可切换，首尾按钮禁用，切换会暂停旧媒体并重置图片状态。
2. 视频/音频默认暂停不自动播放，空格切换播放/暂停；Esc 关闭并把焦点还给触发行。
3. 打开 `/sample.pdf` 与 `/demo.md` 中的图片，确认原字节内联与 PDF 预览。
4. 打开 `/embed.xhtml`：trusted 根以 `application/xhtml+xml` 原文运行内联脚本与相对图片，
   目录行不标 `data-media` 且保留 HTML 源码入口（`?raw=1`）；`.xhtml` 不是媒体类型。

## 清理

- 停止临时服务，释放测试端口；自动测试使用临时副本，不修改夹具文件。
