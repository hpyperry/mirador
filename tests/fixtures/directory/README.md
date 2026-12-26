# 目录列表、排序、图标、下载与返回位置

- 对应功能：F-02 / F-03 / F-09 / F-10 / F-11 / F-12 / F-13 / F-14 / F-15 / F-16 / F-118 / F-120 / F-130 / F-139 / F-140
- 夹具根：`tests/fixtures/directory/root/`

启动：

```bash
cargo build --release
MIRADOR_CONFIG_DIR=/tmp/mirador-directory-config ./target/release/mirador run directory --root tests/fixtures/directory/root --trust --port 8003
```

- 自动测试：`node tests/run-feature.mjs directory`

## 人工复测

1. 打开 `/`，检查名称/大小/修改时间/操作五列、表头排序与文件夹优先、文件类型图标统一中性底块；缩小窗口高度或在移动宽度下滚动目录，确认表头固定在顶部（移动端在 sticky 顶栏下方）。
2. 在 390/360/320px 宽度检查目录：大小与修改时间显示在文件名下方，表头保留大小/修改时间排序按钮，长文件名完整换行不截断（夹具含长文件名文件），行操作显示“源码/下载”文字标签，整行图标/元数据/空白区点击都进入目录或文件且行内“源码/下载”保持各自目标，滚动时圆角滚动条内缩在主岛右缘，页面无横向溢出。
3. 检查中文目录与空格目录、`a#b.md`、无扩展名文本、二进制与图片/PDF 类型表现。
4. 打开 `/sub/`，确认目录始终列目录、不自动寻找 `index.html`；点击文件后从面包屑返回目录高亮来源行。
5. 在可信根下点击文件夹行下载 zip；检查 `/sample.pdf`、`/image.png` 原字节内联与 `/sample.rs` 等下载。
6. 空目录空态（自动测试在临时根中生成，不改动本夹具）：
   ```bash
   mkdir -p /tmp/mirador-empty-root/empty /tmp/mirador-empty-root/parent/child-empty \
     /tmp/mirador-empty-root/filtered/.hidden /tmp/mirador-empty-root/filtered/node_modules
   printf 'hidden\n' > /tmp/mirador-empty-root/filtered/.hidden/keep.md
   printf 'skip\n' > /tmp/mirador-empty-root/filtered/node_modules/x.js
   MIRADOR_CONFIG_DIR=/tmp/mirador-directory-config ./target/release/mirador run directory --root /tmp/mirador-empty-root --trust --port 8004
   ```
   打开 `/empty/`：专用圆底 `.empty-icon` 里的 folder 图标几何居中（圆心/图标中心偏差 ≤0.5px）；标题“此目录为空”、说明“暂无文件或子目录。”，只有主要操作“返回上一级”（父目录 `/`），不出现“返回首页”。`/parent/child-empty/` 的深层空态同时有主要操作“返回上一级”和次要文字操作“返回首页”；根目录显示“根目录为空”、说明“暂无文件或子目录。添加后刷新页面即可查看。”，且没有任何返回入口（不渲染自链）。打开 `/filtered/`：徽标“N 项未显示”、标题“目录内容未显示”、说明“暂无可显示的内容。”；不出现隐藏/跳过规则、`node_modules` 等实现术语，不能声称目录为空。用只含 `note.txt` 的临时根加 `--safe` 启动：徽标“安全模式 · N 项未显示”、标题“安全模式已隐藏部分内容”、说明“仅显示允许访问的内容。”，根目录仍不显示返回入口。检查 1440 与 390 的圆底/图标尺寸、空态统一从主岛顶部开始（桌面内边距 48px、移动 52px，不再桌面垂直居中；压缩包内空目录紧贴表头下方）、390/320 无横向溢出、深浅色 token、无 JS 时链接仍可用。有内容的目录（如 `/`、`/sub/`）表头、排序与行操作保持不变。

## 清理

- 停止临时服务，释放测试端口；自动测试使用临时副本，不修改夹具文件。
