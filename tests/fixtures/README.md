# 功能夹具索引

夹具按功能/模块拆分，目录名不包含版本号、日期或 Issue 编号。每个模块固定为 `README.md` + `root/`；`root/` 可直接作为 `--root` 启动。

| 模块 | 夹具 | 自动测试 | 功能 |
|---|---|---|---|
| markdown | [Markdown 渲染与安全链接](markdown/README.md) | `node tests/run-feature.mjs markdown` | F-17 / F-18 / F-19 / F-20 / F-21 / F-22 / F-23 / F-24 / F-25 / F-27 / F-40 / F-104 |
| directory | [目录列表、排序、图标、下载、空目录空态与返回位置](directory/README.md) | `node tests/run-feature.mjs directory` | F-02 / F-03 / F-09 / F-10 / F-11 / F-12 / F-13 / F-14 / F-15 / F-16 / F-118 / F-120 / F-130 / F-139 / F-140 |
| search | [文件夹名/文件名/正文搜索、分批与行定位](search/README.md) | `node tests/run-feature.mjs search` | F-36 / F-37 / F-38 / F-39 / F-40 / F-41 / F-42 / F-43 / F-44 / F-99 / F-124 / F-130 / F-134 / F-138 |
| source | [源码页、行锚点、分块、临时格式化与轻量模式](source/README.md) | `node tests/run-feature.mjs source` | F-28 / F-29 / F-30 / F-31 / F-32 / F-33 / F-34 / F-35 / F-101 / F-106 / F-107 / F-108 / F-109 / F-122 / F-123 / F-128 / F-130 / F-134 |
| encoding | [文件编码检测与 charset 标签](encoding/README.md) | `node tests/run-feature.mjs encoding` | F-89 / F-90 |
| layout | [外壳布局、TOC、主题、响应式与阅读排版](layout/README.md) | `node tests/run-feature.mjs layout` | F-45 / F-50 / F-51 / F-52 / F-54 / F-55 / F-56 / F-57 / F-94 / F-98 / F-100 / F-105? / F-110 / F-111 / F-121 / F-130 / F-134 / F-138 / F-139 / F-140 |
| navigation | [全站导航分层预载与按需展开](navigation/README.md) | `node tests/run-feature.mjs navigation` | F-46 / F-47 / F-48 / F-49 / F-86 / F-91 |
| html | [HTML 文件 Trust 门控、第二 origin 与子资源](html/README.md) | `node tests/run-feature.mjs html` | F-63 / F-75 / F-76 / F-77 / F-78 / F-79 / F-96 / F-58 / F-59 / F-60 / F-61 / F-62 / F-135 |
| archives | [压缩包虚拟目录、格式与安全](archives/README.md) | `node tests/run-feature.mjs archives` | F-81 / F-82 / F-83 / F-84 / F-85 / F-92 / F-131 / F-132 / F-133 / F-134 / F-135 / F-136 / F-137 / F-138 / F-139 / F-140 |
| media | [媒体预览岛、目录翻页与 PDF/图片内联](media/README.md) | `node tests/run-feature.mjs media` | F-14 / F-105 / F-125 / F-130 / F-135 |
| export | [导出图片/PDF/单文件 HTML/离线包](export/README.md) | `node tests/run-feature.mjs export` | F-95 / F-104 / F-112 / F-113 / F-114 / F-115 / F-119 / F-134 |
| security | [Trust 拦截面、CSP、HTTPS、内部 URL 与路径边界](security/README.md) | `node tests/run-feature.mjs security` | F-04 / F-06 / F-07 / F-08 / F-58 / F-59 / F-60 / F-61 / F-62 / F-87 / F-88 / F-116 / F-117 |
| settings | [设置页与重启](settings/README.md) | `node tests/run-feature.mjs settings` | F-126 / F-141 |
| limits | [资源限制（CLI + 设置页）](limits/README.md) | `node tests/run-feature.mjs limits` | F-83 / F-126 / F-132 / F-141 |
| plugins | [插件宿主与格式化能力](plugins/README.md) | `node tests/run-feature.mjs plugins` | F-128 / F-141 |
| baseline | [浏览器兼容基线自检页](baseline/README.md) | `node tests/run-feature.mjs baseline` | F-93 |

运行全部功能测试：`node tests/run-feature.mjs` 或 `bash tests/run-all.sh`。

新增/修改功能时：先更新 `docs/reference/features.md` 的 F-xx，再更新本模块夹具的 `README.md` 与 `root/`，最后更新 `tests/features/<module>.test.mjs`。不要新建带日期或版本号的夹具目录。
