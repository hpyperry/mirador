# 4.1.0 反馈批次（#197–#210）集成 QA 证据

- 采集日期：2026-12-22
- 分支 / 被测代码：`docs/4.1.0-feedback-qa` @ `d4db1ba`（全部 #197–#210 已合入；只新增 `docs/testing` 报告与证据）
- 二进制：`/tmp/mirador-410-integration/target/release/mirador`（`mirador 4.0.0`，含本批全部修复；版本号由 release #212 收口）
- 浏览器：Chrome for Testing 159.0.8154.112（headless；1440×900 与 390×844）
- 报告：[`docs/testing/reports/2026-12-22-4.1.0-feedback.md`](../../../reports/2026-12-22-4.1.0-feedback.md)
- 关联证据：`../table-layout/`（#204）、`../archive-and-empty/`（#201/#202/#203）、`../loading/`（#209/F-134）、`../instances/`（#197）

## 复现

```bash
cd /tmp/mirador-410-qa
ln -sfn /Users/hpy/dev/PROJECTS/vibes/md-preview/web/node_modules web/node_modules
CHROME="/Users/hpy/dev/PROJECTS/vibes/md-preview/.chrome-for-testing/bin/chrome" \
MIRADOR_BIN="/tmp/mirador-410-integration/target/release/mirador" \
  node docs/testing/evidence/2026-12-22/qa-feedback/capture.mjs
```

脚本用真实二进制 + 真实 headless Chrome，经 CDP 真实鼠标/键盘事件操作页面；临时根、配置目录和进程在结束时清理。
输出：`checks.txt`（**PASS=59 FAIL=0**）、`measurements.json`（机器可读测量值，含全部断言与页面数字）、
`full-run-summary.txt`（`/tmp/run-all-wave3.log` 摘要：Rust 380、16 modules 1791/0、TTY 10、perf 4、artifact 7、
`ALL LOCAL CHECKS PASSED`）。

## 截图与文件

| 文件 | 内容 |
|---|---|
| `search-order-highlight-1440.png` | `/search?__mirador=search&q=needle`：文件夹 `needle-folder/` → 文件 basename `needle-notes.md` → 内容命中；页头精确统计 `8 个文件 / 1 个文件夹 / 11 条结果`；文件夹名、basename、路径段与片段均高亮，图标/徽标内无 mark |
| `search-order-highlight-390.png` | 同上 390×844：页头标题与搜索框左对齐（leftDelta=0）、12 个 mark、无横向溢出（scrollWidth=390） |
| `search-batch-first-1440.png` | 临时根（45 个 `many/batch-*.md`，末 5 个 basename 含 `batchneedle`）搜索 `batchneedle`：首批 40 组封顶；页头只显示 `已显示 40 个文件 / 已显示 40 条结果`，不冒充总数 |
| `search-batch-continue-1440.png` | 首批底部「继续搜索」区：`本批已扫描 45 个文件，还有更多文件尚未搜索。` 在上、按钮居中（noteCenter=0、buttonCenter=0）；cursor 链接保留 `__mirador=search&q=batchneedle` |
| `search-batch-appended-1440.png` | 真实点击「继续搜索」后追加 5 组到 45 组、按钮消失，统计升级为精确 `45 个文件 / 50 条结果`；追加行文件名与片段均高亮 |
| `search-batch-first-390.png` / `search-batch-continue-390.png` | 390 下分批页头与继续搜索区：说明在上、按钮居中、按钮文字「继续搜索」可见、无横向溢出（scrollWidth=390） |
| `search-truncated-1440.png` | `truncneedle` 单文件 7 行命中只显示 5 条：页头 `已显示 1 个文件 / 已显示 5 条结果`，分组徽标 `5+ 条结果`，无精确总数、无继续搜索 |
| `settings-runtime-actual-port-1440.png` | 占用主端口 65438 后以 `--port-tries 1` 启动：设置页「运行状态」显示实际回退 65439（`由 65438 自动回退`）、HTML 第二 origin 65440、设置页 65441（实际端口与 `settings-link` origin 一致） |
| `settings-root-editable-1440.png` | 展开「服务」分组：根目录 `input[name=root]` 可编辑（非 readonly/disabled，值为当前根 `/private/tmp/qa410-WM9r0w/a`），上方有 `命令行覆盖 · 默认值` 标记 |
| `settings-root-confirm-1440.png` | 把根目录改为 `/private/tmp/qa410-WM9r0w/b` 点「保存」：确认弹窗（`确认保存设置`）列出 3 项，含「根目录」新值与「确认保存」按钮 |
| `settings-root-pending-1440.png` | 确认保存后只保存不重启：「当前运行」根目录仍为 `…/a`、「已保存待重启」根目录为 `…/b`，摘要 `已保存待重启：根目录…`；HTTP 实测 a=200、b=404；`settings.toml` 已写入 b |
| `settings-root-pending-390.png` | 同上 390×844：运行状态两列上下排列、根目录 a/b 同时可读、无横向溢出（scrollWidth=390） |
| `format-long-properties-1440.png` | 打开 `/format/long.properties` 点「格式化」：4 行（行号 1–4），2 条注释中的长 `.aspx` URL 与长 URL 都不折行；`description` 行 112 字符单行；无多余尾行（末尾无换行） |
| `format-mixed-yaml-1440.png` | `/format/mixed.yaml` 格式化后 9 行（行号 1–9）：`name: 'mirador'`、`owner: "perry"` 引号原样，flow map `host:'127.0.0.1'`、flow list `"search"` 原样，块标量 3 行缩进保持，注释 URL 原文保留，末行 `exactly as written` 无多余行 |
| `archive-nested-dir-1440.png` | `/nested.zip/inner.zip/`：提示 `当前已处于允许的最深嵌套层（2 层）…`；面包屑 root › nested.zip › inner.zip；`docs` 文件夹行有打包下载按钮（`data-zip` → `/nested.zip/inner.zip/docs/?download=zip`）；文件行无 `data-zip`；`deep.zip` 作为普通文件列出 |
| `archive-nested-dir-390.png` | 同上 390×844：深度提示完整、`docs` 行「下载」按钮可见（60×40）、无横向溢出（scrollWidth=390） |
| `archive-nested-breadcrumb-1440.png` | `/nested.zip/inner.zip/note.md`：面包屑 `root › nested.zip › inner.zip › note.md`，相对图片解析为 `/nested.zip/inner.zip/pic.png` |
| `archive-nested-folder-zip-1440.png` | `/nested.zip/inner.zip/docs/`：`sub` 文件夹行下载按钮指向 `/nested.zip/inner.zip/docs/sub/?download=zip`，段路径面包屑含 inner.zip |
| `checks.txt` / `measurements.json` | 59 项断言与全部测量值（每次运行重写） |
| `full-run-summary.txt` | `/tmp/run-all-wave3.log` 的阶段摘要（cargo 380、模块 1791/0、TTY 10、perf 4、artifact 7、ALL LOCAL CHECKS PASSED） |
| `../instances/*.txt` | `mirador instances` 的非 TTY TSV、`--json` 与 COLUMNS=60/120/300 的 TTY 文本，见 [`../instances/README.md`](../instances/README.md) |

## 复用证据（本批其他改动）

| 目录 | 关联 | 内容 |
|---|---|---|
| [`../table-layout/`](../table-layout/README.md) | #204 | 13 张 PNG + 3 份打印 PDF + `measurements.json`：1440/1280/390 表格短列保宽与横向滚动、主页面/单文件导出/离线包打印不裁列、目录表头 hover 几何 |
| [`../archive-and-empty/`](../archive-and-empty/) | #201/#202/#203 | 10 张 PNG：真实/嵌套/过滤/根空态、压缩包链接跳过提示、压缩包文件夹打包按钮、包内空目录、390 空态 |
| [`../loading/`](../loading/README.md) | #209/F-134 | 17 张 PNG + 1 个 GIF + `capture.mjs`：导航 loading 延迟/淡入/Escape、搜索浅/深色、进入压缩包/嵌套、格式化、文件夹 zip（loading/error）、导出 loading/进度 |
