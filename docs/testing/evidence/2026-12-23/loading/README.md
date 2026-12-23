# 按功能 loading 复用证据（F-134 / #222）

本目录只放实现阶段的补充帧（`reuse/`）；最终集成的 5 场景 + reduced motion 实拍在
[`../qa-feedback/`](../qa-feedback/README.md)（`loading-extract-1440.png`、
`loading-preview-1440.png`、`loading-search-1440.png`、`loading-format-1440.png`、
`loading-format-reduced-1440.png`、`loading-export-1440.png`，由
[`../qa-feedback/capture.mjs`](../qa-feedback/capture.mjs) 在集成二进制上采集并断言）。

## `reuse/`（来自 `/tmp/loading-420-shots/`，实现分支交付的帧）

| 文件 | 内容 |
|---|---|
| `format-light.png` | 延迟 formatter Worker 时 `/format.json` 的 format 场景（浅色，卡片 400×90，无整块骨架） |
| `format-reduced.png` | 同一时刻 `prefers-reduced-motion: reduce` 的静态 format 代表帧（动画 none、对齐线与勾可见） |
| `search-scene.png` | 延迟网络下提交搜索的 search 场景（`正在搜索…`） |
| `zip-error.png` | 文件夹 zip 准备失败：同一 loading 卡片的 `tone=error` 静态错误图标 + 错误标题（可关闭/Escape） |
| `zip-generic.png` | 文件夹 zip 进行中的通用三点 loading（`正在压缩文件夹…`，保留取消/超时语义，无专属场景） |

这些帧与最终集成二进制上的场景实现一致；最终以 `../qa-feedback/` 的整组 5 场景实拍 +
`checks.txt` ⑨-1–⑨-16 为准。`loading` 的自动断言覆盖 `layout` 298 / `search` 77 / `source` 403 /
`archives` 596 / `export` 156，含防闪延迟、Escape、无 JS 无死遮罩、pagehide/bfcache 清理、
`@media print` 隐藏与 reduced motion。
