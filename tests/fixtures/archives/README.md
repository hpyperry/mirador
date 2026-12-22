# 压缩包虚拟目录、格式与安全

- 对应功能：F-81 / F-82 / F-83 / F-84 / F-85 / F-92 / F-131
- 夹具根：`tests/fixtures/archives/root/`

启动：

```bash
cargo build --release
./target/release/mirador --root tests/fixtures/archives/root --trust --port 8003 --port-tries 0
```

- 自动测试：`node tests/run-feature.mjs archives`

## 夹具说明

- `links.tar.gz`：`docs/ok.md`、`docs/note.txt` + 软链接、硬链接、FIFO、字符设备、块设备各 1 个（应跳过 5 个）。
- `links.zip`：`docs/ok.md`、`docs/note.txt` + 软链接 1 个、FIFO/字符设备/块设备 3 个（应跳过 4 个，ZIP 不保存硬链接）。
- `links.7z`：`docs/ok.md`、`docs/note.txt` + `leak` 软链接（指向 `/etc/passwd`）、`pipe` FIFO（应跳过 2 个；7-Zip 用 Unix `st_mode` 高 16 位保存类型）。
- `folders.zip`：`docs/a.md`、`docs/pic.png`、`docs/sub/b.md`、`root.txt` 与空目录 `empty/`，用于压缩包虚拟目录打包下载、嵌套目录与包内空目录空态。

## 人工复测

1. 依次打开 `/sample.zip/`、`/sample.tar.gz/`、`/sample.tar.bz2/`、`/sample.tar.xz/`、`/sample.7z/`、`/sample.jar/`、`/sample.epub/`、`/sample.cbz/`。
2. 检查包内 Markdown 渲染、HTML 原文/第二 origin、源码页、图片与下载；压缩包可下载原包、条目可下载。
3. 打开 `/links.tar.gz/`、`/links.zip/`、`/links.7z/`：整包仍可预览，目录页顶部出现“已跳过 N 个不支持的链接或设备条目（软链接/硬链接/设备/FIFO 计数）”提示；`docs/ok.md`、`docs/note.txt` 可读；访问 `link-sym`、`link-hard`、`leak`、`pipe`、`dev-null`、`block-dev` 应为 404；系统临时目录的解压缓存里不能出现这些链接/设备文件（也绝不能跟随 `leak` 读 `/etc/passwd`）。
4. 打开 `/folders.zip/` 与 `/folders.zip/docs/`：文件夹行的下载按钮带 `data-zip` 并使用 `?download=zip`，点击走同一 `dirzip` 遮罩/prepare/token 流程；`/folders.zip/docs/?download=zip` 下载 `docs.zip`（前缀 `docs/`，含 `docs/sub/b.md`），`/folders.zip/docs/sub/?download=zip` 下载 `sub.zip`（前缀 `sub/`）；`?download=1` 仍下载原压缩包，条目单文件下载不变。未信任根下没有打包按钮且直接请求返回 403；`--safe` 下压缩包完全不可见（404）。
5. 打开 `/folders.zip/empty/`：显示包内空目录空态并提供“返回上一级”回到 `/folders.zip/`；对比真实空目录（自动测试在临时根创建）与隐藏/跳过/safe 过滤后的空态文案。
6. 检查 `inner.zip` 不递归、`encrypted.zip` 拒绝、`high-dict.tar.xz` 拒绝、`docs/page.xhtml` 走源码页。
7. 资源限制（F-132）：用 `--archive-max-bytes 100`、`--archive-max-entries 2`、`--archive-max-entry-bytes 30`、`--archive-max-extracted-bytes 300` 等启动并打开 `/sample.zip/`，应分别返回 413 且错误页显示实际生效的上限（默认 200M / 1G / 2 万条 / 100M / 4G 保持不变）；`--archive-cache-bytes` 控制解压缓存 LRU 上限；`--folder-zip-max-bytes 1` 时文件夹 `?download=zip&prepare=1` 返回 413“文件夹过大，无法打包下载”。这些值也可在设置页「资源限制」保存后重启生效，0 会被拒绝，见 [limits 夹具](../limits/README.md)。

## 清理

- 停止临时服务，释放测试端口；自动测试使用临时副本，不修改夹具文件。
