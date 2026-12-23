# 压缩包虚拟目录、格式与安全

- 对应功能：F-81 / F-82 / F-83 / F-84 / F-85 / F-92 / F-131 / F-132 / F-133 / F-134 / F-135 / F-136
- 夹具根：`tests/fixtures/archives/root/`

启动：

```bash
cargo build --release
./target/release/mirador --root tests/fixtures/archives/root --trust --port 8003 --port-tries 0
# 验证更深嵌套（1–5，默认 2）：
./target/release/mirador --root tests/fixtures/archives/root --trust --port 8003 --port-tries 0 --archive-max-depth 5
```

- 自动测试：`node tests/run-feature.mjs archives`

## 夹具说明

- `links.tar.gz`：`docs/ok.md`、`docs/note.txt` + `link-sym -> /etc/passwd` 软链接、`link-hard -> docs/ok.md` 硬链接、FIFO、字符设备、块设备各 1 个。未信任根应跳过 5 个（软链接 1、硬链接 1、设备/FIFO 3）且全部 404；可信根跟随软链接/硬链接（Trust 提示 2 个），只跳过 3 个设备/FIFO。
- `links.zip`：`docs/ok.md`、`docs/note.txt` + `link-sym -> /etc/passwd` 软链接 1 个、FIFO/字符设备/块设备 3 个（ZIP 不保存硬链接）。未信任根应跳过 4 个；可信根跟随软链接，只跳过 3 个设备/FIFO。
- `links.7z`：`docs/ok.md`、`docs/note.txt` + `leak` 软链接（指向 `/etc/passwd`）、`pipe` FIFO（7-Zip 用 Unix `st_mode` 高 16 位保存类型）。未信任根应跳过 2 个；可信根跟随 `leak`，只跳过 `pipe`。
- `trusted-links.tar.gz`：`docs/ok.md`、`docs/note.txt`、`docs/sub/x.md`，相对软链接 `docs/sub-link -> sub`、`docs/rel.md -> ok.md`、`alias.md -> docs/ok.md`，宿主软链接 `host-link -> /etc/passwd`，包内硬链接 `hard-copy.md -> docs/ok.md`，缺失目标硬链接 `missing-hard -> docs/missing.md`，FIFO `pipe`、字符设备 `dev-null`、块设备 `block-dev`。可信根跟随 5 个链接（软链接 4、硬链接 1），跳过 4 个（硬链接 1、设备/FIFO 3）；未信任根跳过全部 9 个（软链接 4、硬链接 2、设备/FIFO 3）。
- `trusted-links.zip`：`docs/ok.md`、`docs/note.txt`、`docs/sub/x.md`，相对软链接 `docs/sub-link -> sub`、`alias.md -> docs/ok.md`，宿主软链接 `host-link -> /etc/passwd`，FIFO `pipe`、字符设备 `dev-null`、块设备 `block-dev`、socket `socket`。可信根跟随 3 个软链接、跳过 4 个特殊条目；未信任根跳过全部 7 个（软链接 3、设备/FIFO 4）。
- `trusted-links.7z`：`docs/ok.md`、`docs/note.txt`、`docs/sub/x.md`，相对/目录/宿主软链接 `docs/sub-link -> sub`、`alias.md -> docs/ok.md`、`host-link -> /etc/passwd`，FIFO `pipe`（7z 无标准硬链接条目）。可信根跟随 3 个软链接、跳过 `pipe`；未信任根跳过全部 4 个（软链接 3、设备/FIFO 1）。
- `folders.zip`：`docs/a.md`、`docs/pic.png`、`docs/sub/b.md`、`root.txt` 与空目录 `empty/`，用于压缩包虚拟目录打包下载、嵌套目录与包内空目录空态。
- `nested.zip`：6 层嵌套链 `nested.zip → inner.zip → deep.zip → deeper.zip → deepest.zip → beyond.zip`。第 2 层 `inner.zip` 含 `note.md`（相对图片 `pic.png`、相对链接 `deep.zip/deep.md` 与 `docs/sub/b.md`）、`page.html`/`style.css`、`pic.png`、`docs/a.md`、`docs/sub/b.md`、`docs/pic.png`；第 3 层 `deep.md` 含 `../note.md` 回链；更深层仅含下一层与 `deepest.md`/`beyond.md`。用于默认 2 层、`--archive-max-depth 1/3/5`、超限按普通文件、嵌套内 Markdown/HTML/媒体/下载/文件夹下载/面包屑。
- `nested-tar.zip`：外层 ZIP 含 `outer.txt` 与 `inner.tar.gz`；内层 tar.gz 含 `inside.md`（相对图片 `pic.png`、相对链接 `sub/x.md`）、`pic.png`、`sub/x.md`，用于验证 ZIP → tar.gz 嵌套；`sample.tar`/`sample.tar.gz` 内的 `inner.zip` 覆盖 tar → ZIP 方向。
- `nested-links.zip`：外层软链接 `outer-link` + `inner-links.zip`（`ok.md`、`leak` 软链接、`pipe` FIFO）。进入内层时目录提示合并为“已跳过 3 个不支持的链接或设备条目（软链接 2、设备/FIFO 1）”；跳过条目 404。
- `evil-nested.zip`：外层含 `inner-evil.zip`，其条目含 `../escape.txt` 越界路径；进入内层应 400 并显示“越界路径”，外层仍可预览。
- `nested-budget.zip`：外层含 `big.tar`，tar 头声明单个条目 100 MB + 1 字节（截断包）；进入内层应 413 并显示“压缩包无法预览：压缩包单个条目超过 100 MB 上限”，用于验证每层沿用同一预算。
- `encrypted.zip`、`high-dict.tar.xz`：分别验证加密拒绝与 xz 内存上限拒绝；真实文件 `docs/page.xhtml` 验证上下文外的 `.xhtml` 预览。
- `xhtml.zip`：`page.xhtml`、`page.xht`、`manifest.mf`，验证压缩包内 `.xhtml`/`.xht` 与外部同规则（trusted 原字节 `application/xhtml+xml` / untrusted 302 第二 origin、源码页「预览」入口）与 `.mf` 源码页；`sample.epub` 的 `OEBPS/chapter1.xhtml` 同样覆盖 EPUB 内 XHTML。

## 人工复测

1. 依次打开 `/sample.zip/`、`/sample.tar.gz/`、`/sample.tar.bz2/`、`/sample.tar.xz/`、`/sample.7z/`、`/sample.jar/`、`/sample.epub/`、`/sample.cbz/`。
2. 检查包内 Markdown 渲染、HTML/XHTML 原文/第二 origin、源码页、图片与下载；`/sample.epub/OEBPS/chapter1.xhtml` 与 `/xhtml.zip/page.xhtml`、`page.xht` 在 trusted 根返回 `application/xhtml+xml` 原字节、无 CSP；`/xhtml.zip/manifest.mf` 仍是源码页。压缩包可下载原包、条目可下载。
3. 未信任根（`--untrusted` 启动）打开 `/links.tar.gz/`、`/links.zip/`、`/links.7z/`、`/trusted-links.*`：整包仍可预览，目录页顶部出现“已跳过 N 个不支持的链接或设备条目（软链接/硬链接/设备/FIFO 计数）”提示；`docs/ok.md`、`docs/note.txt` 可读；`link-sym`、`link-hard`、`leak`、`alias.md`、`hard-copy.md`、`host-link`、`pipe`、`dev-null`、`block-dev`、`socket` 等全部 404，不出现 `Trust 模式` 提示；系统临时目录的解压缓存里不能出现这些链接/设备文件（也绝不能跟随 `leak` 读 `/etc/passwd`）。
4. 打开 `/folders.zip/` 与 `/folders.zip/docs/`：文件夹行的下载按钮带 `data-zip` 并使用 `?download=zip`，点击走同一 `dirzip` 统一 loading（可取消按钮/Escape、120s 超时与错误关闭）/prepare/token 流程；`/folders.zip/docs/?download=zip` 下载 `docs.zip`（前缀 `docs/`，含 `docs/sub/b.md`），`/folders.zip/docs/sub/?download=zip` 下载 `sub.zip`（前缀 `sub/`）；`?download=1` 仍下载原压缩包，条目单文件下载不变。未信任根下没有打包按钮且直接请求返回 403；`--safe` 下压缩包完全不可见（404）。
5. 打开 `/folders.zip/empty/`：沿用真实目录的空态（方向 A「安静留白」）——标题“此目录为空”、主要操作“返回上一级”回到 `/folders.zip/`、次要操作“返回首页”回到 `/`，面包屑已给出虚拟路径，不额外加“回压缩包根”按钮；对比真实空目录与过滤/安全模式的“N 项未显示”徽标文案。
6. 默认启动（`archive_max_depth=2`）：打开 `/nested.zip/inner.zip/`，应能进入第 2 层并看到 `note.md`、`deep.zip` 与“最深嵌套层（2 层）”提示；打开 `/nested.zip/inner.zip/note.md` 检查面包屑为“站点 / nested.zip / inner.zip / note.md”、图片与相对链接指向 `/nested.zip/inner.zip/...`；`/nested.zip/inner.zip/page.html`（trusted）原文渲染；`/nested.zip/inner.zip/docs/?download=zip` 下载 `docs.zip`；`/nested.zip/inner.zip/deep.zip` 作为普通文件返回（`application/zip` 内联，`?download=1` 附件），`/nested.zip/inner.zip/deep.zip/` 与更深路径 404；`/nested.zip/inner.zip`（无尾斜杠）301 到目录。
7. 用 `--archive-max-depth 3` 重启，`/nested.zip/inner.zip/deep.zip/` 可进入、`deep.md` 渲染且 `../note.md` 回到内层；`deeper.zip` 成为普通文件边界。`--archive-max-depth 1` 时 `/nested.zip/inner.zip` 回到普通文件、外层根目录提示 1 层上限；`--archive-max-depth 5` 可到 `deepest.zip/deepest.md`，`beyond.zip` 为普通文件。
8. 打开 `/nested-links.zip/` 与 `/nested-links.zip/inner-links.zip/`：提示分别为 1 个与合并后的 3 个；`outer-link`、`leak`、`pipe` 404，`ok.md` 可读。打开 `/nested-budget.zip/big.tar/` 应 413 并说明 100 MB 单条上限；`/evil-nested.zip/inner-evil.zip/` 应 400 并说明越界路径。
9. 未信任根下 `/nested.zip/inner.zip/note.md` 出现 Trust 确认页、`page.html` 与 `xhtml.zip/page.xhtml`、`page.xht` 302 到第二 origin 且原文可读（XHTML 保持 `application/xhtml+xml`、无 CSP）；`--safe` 下 `/nested.zip/`、`/nested.zip/inner.zip/note.md` 均 404。
10. 检查 `encrypted.zip` 拒绝、`high-dict.tar.xz` 拒绝；`docs/page.xhtml` 在 trusted 根原文预览、未信任根 302 第二 origin，`?raw=1` 仍是源码页且「预览」指向原文；`sample.zip/inner.zip` 与 `sample.tar/inner.zip` 可进入其 `inner.txt`。
11. 资源限制（F-132）：用 `--archive-max-bytes 100`、`--archive-max-entries 2`、`--archive-max-entry-bytes 30`、`--archive-max-extracted-bytes 300` 等启动并打开 `/sample.zip/`，应分别返回 413 且错误页显示实际生效的上限（默认 200M / 1G / 2 万条 / 100M / 4G 保持不变）；`--archive-cache-bytes` 控制解压缓存 LRU 上限；`--folder-zip-max-bytes 1` 时文件夹 `?download=zip&prepare=1` 返回 413“文件夹过大，无法打包下载”。这些值也可在设置页「资源限制」保存后重启生效，0 会被拒绝，见 [limits 夹具](../limits/README.md)。
12. 慢网络下从目录进入压缩包、进入包内嵌套目录：约 180ms 后出现统一 loading 卡片（“正在解压…”）；回到真实目录时显示“正在加载…”而不是“正在解压…”。
13. Trust（`--trust` 且非 `--safe`）下验证 #216：打开 `/links.tar.gz/`、`/links.zip/`、`/links.7z/`，目录页应出现“Trust 模式已解压 N 个链接条目（…）”提示（含“可指向压缩包外的宿主路径”代价说明），跳过提示只统计尚未写出的类型（`links.7z` 只剩设备/FIFO）；`link-sym`/`leak` 返回 200 且内容来自宿主 `/etc/passwd`（含 `root:`），`link-hard` 与 `docs/ok.md` 内容一致，`pipe`/`dev-null`/`block-dev` 仍 404。打开 `/trusted-links.tar.gz/`：`alias.md`、`docs/rel.md` 渲染出 `Safe entry`，`docs/sub-link/` 可进入并看到 `x.md`，`hard-copy.md` 内容同 `docs/ok.md`，`host-link` 读宿主 `/etc/passwd`，`missing-hard` 计入硬链接跳过且 404，设备/FIFO 404；`/trusted-links.zip/` 与 `/trusted-links.7z/` 同样验证相对/目录/宿主软链接与特殊条目跳过（ZIP 含 socket；7z 只有软链接，无硬链接）。可信根下 `/nested-links.zip/inner-links.zip/` 的提示合并为 2 个跟随软链接 + 1 个设备/FIFO 跳过，`outer-link`/`leak` 可读、`pipe` 404。再以未信任根打开 `/trusted-links.*`：所有链接/特殊条目跳过并 404（计数见上）；`--safe` 下这些压缩包仍全部 404。浏览器中打开 `/trusted-links.tar.gz/`，确认软链接/硬链接/目录软链接以普通行出现且提示可见，点击 `alias.md` 渲染 Markdown、`docs/sub-link/` 正常列目录。

## 清理

- 停止临时服务，释放测试端口；自动测试使用临时副本，不修改夹具文件。
