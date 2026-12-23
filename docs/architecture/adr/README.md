# ADR 索引

本目录只保留**与当前 mirador 实现一致**且仍然值得长期遵循的决策记录。2026-12-19
对照实现逐篇检查后，已被新方案取代、正文与现行行为冲突、或只是旧版本测量值/阈值
快照的 ADR 已整体移除；编号不复用，因此索引存在空缺编号。新增决策继续追加编号，
若新决策使旧 ADR 失效，应删除或改写旧 ADR 并同步本索引，不要留下与实现矛盾或
绑定旧版本的条目。

| 编号 | 决策 | 日期 |
|---|---|---|
| [0002](0002-image-zoom.md) | 图片放大：手写遮罩，不引入 lightbox | 2026-10-20 |
| [0004](0004-rust-rewrite-and-dependencies.md) | Rust 原生重写：单文件可执行、成熟 crate、全平台 | 2026-10-19 |
| [0006](0006-html-trust-and-csp.md) | 裸 HTML、Trust 与 CSP | 2026-10-19 |
| [0009](0009-search-scope-and-form-csp.md) | 搜索：同源表单、文本文件、文档优先 | 2026-10-19 |
| [0014](0014-markdown-line-target.md) | Markdown 搜索命中定位到渲染块 | 2026-10-20 |
| [0016](0016-archive-virtual-paths.md) | 压缩包预览：虚拟包路径 + 临时解压缓存 | 2026-10-21 |
| [0017](0017-internal-url-query-disambiguation.md) | 内部 URL 用查询参数消歧，真实文件优先 | 2026-10-21 |
| [0018](0018-markdown-extension-scope.md) | Markdown 扩展名口径：`.md`/`.markdown` 渲染，`.mdx` 源码 | 2026-10-21 |
| [0019](0019-file-encoding-detection.md) | 文件编码检测与 UTF-8 预览 | 2026-10-27 |
| [0020](0020-nav-layered-preload.md) | 全站导航分层预载与按需展开 | 2026-10-26 |
| [0025](0025-html-second-origin.md) | 未信任 HTML：第二 origin 静态镜像 | 2026-11-06 |
| [0029](0029-fixed-island-inner-scroll.md) | 固定主岛：内容在岛内滚动 | 2026-11-06 |
| [0034](0034-topbar-title-gap-crumb-island-head.md) | 顶栏文件名、缝隙面包屑与主岛功能区 | 2026-11-07 |
| [0035](0035-source-page-fill-and-worker-highlight.md) | 源码页铺满主岛与大块高亮 Worker | 2026-11-07 |
| [0036](0036-wide-content-group.md) | 超宽屏外壳铺满，进入 Markdown 时主岛让出目录岛宽度 | 2026-11-11 |
| [0038](0038-resource-loading-and-compression.md) | 资源按需加载与文本压缩 | 2026-11-11 |
| [0040](0040-comrak-as-baseline.md) | Markdown 基准：以 comrak 为准 | 2026-12-07 |
| [0041](0041-media-preview-island.md) | 媒体预览岛：弹层查看器，原字节不变 | 2026-12-07 |
| [0043](0043-home-icon-no-brand-mark.md) | 顶栏首页入口改用 home 图标，移除品牌标与 favicon | 2026-12-17 |
| [0044](0044-oversized-preview-lite-source.md) | 超大文件取消自动下载，源码切换轻量模式 | 2026-12-17 |
| [0045](0045-unified-material-3-language.md) | 统一 Material 3 设计语言：低饱和雾蓝灰基调、六套色板与统一文件图标 | 2026-12-18 |
| [0046](0046-browser-baseline-chromium-111.md) | 浏览器兼容基线：Chromium 111 | 2026-12-19 |
| [0047](0047-settings-page-and-restart.md) | 设置页、持久化配置与受控重启 | 2026-12-19 |
| [0048](0048-temporary-source-formatting.md) | 源码页临时格式化：按需 Worker 内嵌 Prettier | 2026-12-19 |
| [0049](0049-plugin-capability-model.md) | 插件能力模型：PluginHost/Context/Effect 与可选外部格式化提供者 | 2026-12-19 |
| [0050](0050-instance-config-and-runtime-registry.md) | 实例配置隔离、运行码、实例列表与设置链接定位 | 2026-12-20 |
| [0051](0051-ephemeral-instances-and-shared-profiles.md) | 临时实例、共享 profile 与运行时实例注册 | 2026-12-20 |
| [0052](0052-xhtml-html-preview.md) | `.xhtml`/`.xht` 纳入 HTML 预览 | 2026-12-23 |
| [0053](0053-trust-archive-links.md) | Trust 模式的压缩包软链接与包内硬链接 | 2026-12-23 |
| [0054](0054-encrypted-archive-preview.md) | 加密 ZIP / 7z：按密码预览与进程内解锁会话 | 2026-12-23 |
