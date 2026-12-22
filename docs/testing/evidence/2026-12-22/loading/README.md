# #209 统一 loading 遮罩视觉证据

复现：在 `/tmp/mirador-410-loading` 中执行

```bash
CHROME="/Users/hpy/dev/PROJECTS/vibes/md-preview/.chrome-for-testing/bin/chrome" \
  node /tmp/mirador-410-evidence-loading/capture.mjs
```

导航/搜索/压缩包状态经由同源代理对目标文档请求返回 `204` 保持旧页面，便于在遮罩显示时截图（真实挂起导航期间 CDP 的 evaluate/screenshot 会被延迟）。格式化、文件夹 zip、导出为页内操作，直接截图。

| 文件 | 内容 |
|---|---|
| `nav-loading.png` | 预览导航加载：全屏半透明遮罩 + 居中紧凑状态卡「正在加载…」 |
| `nav-000-before.png` / `nav-090-anti-flash.png` | 点击前与 90ms 时：未到 180ms 延迟，不出现遮罩（防闪） |
| `nav-190-fade-in.png` / `nav-280-settled.png` / `nav-480-visible.png` | 淡入中、稳定、持续显示 |
| `nav-escape-cleared.png` | Escape 隐藏遮罩并恢复页面 |
| `nav-loading.gif` | 上述帧合成的延迟 → 淡入 → 显示 → Escape 恢复动图（4fps，约 2s） |
| `search-loading-light.png` / `search-loading-dark.png` | 搜索提交「正在搜索…」浅色/深色 |
| `archive-loading.png` / `archive-nested-loading.png` / `archive-loading-dark.png` | 进入压缩包与包内嵌套目录「正在解压…」，含深色 |
| `format-loading.png` | 源码格式化：统一遮罩 + 「正在格式化…」卡片，取代原先占满正文的骨架色块 |
| `zip-loading.png` | 文件夹打包：「正在压缩文件夹…」+「取消」按钮（自动聚焦，支持 Escape） |
| `zip-error.png` | 打包失败/超时态：错误文案 + 「关闭」按钮 |
| `export-loading.png` | 离线包导出：底部停靠同款卡片，不确定进度动画 |
| `export-progress.png` | PNG 导出：同款底部卡片，阶段 + 百分比进度条（「编码图片… 90%」） |
