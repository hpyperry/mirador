# 4.2.0 反馈批次集成 QA 证据（2026-12-23）

对应报告：[`docs/testing/reports/2026-12-23-4.2.0-feedback.md`](../../../reports/2026-12-23-4.2.0-feedback.md)。
上游：#215–#225（加密压缩包、Trust 链接、xhtml、错误页返回/压缩包回位、表头 hover、
无格式化器入口、空态 A、设置 `?`、按功能 loading、确认后错误内联）。全量结果摘要见
[`full-run-summary.txt`](full-run-summary.txt)（来自 `/tmp/420-runall-3.log`）。

## 采集方式

```bash
cd /tmp/mirador-420-qa   # 分支 docs/4.2.0-qa-report @ 5973d62
CHROME=/Users/hpy/dev/PROJECTS/vibes/md-preview/.chrome-for-testing/bin/chrome \
MIRADOR_BIN=/tmp/mirador-420-integration/target/release/mirador \
node docs/testing/evidence/2026-12-23/qa-feedback/capture.mjs
```

- 采集脚本：[`capture.mjs`](capture.mjs)（真实 headless Chrome 159 + 真实集成 release 二进制；
  每个场景用 harness 的 `startServer` 在随机端口起临时实例，夹具为 `tests/fixtures/{archives,html,directory,layout,source,settings,search,export}/root`；
  设置页用临时 config 目录 + 临时 profile，结束后清理；未触碰任何预览进程）。
- 断言清单：[`checks.txt`](checks.txt)（**PASS=90 FAIL=0**）；全部数值/几何： [`measurements.json`](measurements.json)。
- 导航类 loading（解压/进入文档/搜索）用脚本里的 204-hold 代理把下一次文档请求挂住，
  让当前页上的 loading 卡片可截图/测量（与 4.1 loading 证据同法；CDP 在真实 pending
  navigation 期间会延迟 Runtime.evaluate）；`Escape` 关闭遮罩后页面留在原页，真实落地由
  自动测试与同页其它场景覆盖。
- 设置确认错误场景带临时 `--profile`（否则 `保存` 会先弹 profile 命名弹窗，进不到确认框）。
- 复用证据：空态 A 在 [`../empty/`](../empty/README.md)；表头 hover、无格式化器源码页在
  [`../hover-format/`](../hover-format/README.md)；loading 错误/通用态与早期 format/search
  帧在 [`../loading/reuse/`](../loading/README.md)。

## 场景与截图（①–⑩）

### ① 加密 ZIP / 7z 密码弹窗与解锁（F-137）

| 截图 | 内容 |
|---|---|
| [`encrypted-aes-dialog-1440.png`](encrypted-aes-dialog-1440.png) | `/encrypted-aes.zip/` 首次进入：模态“压缩包已加密”，焦点在密码框，页面无目录行/正文 |
| [`encrypted-aes-wrong-1440.png`](encrypted-aes-wrong-1440.png) | 错误密码：弹窗内“密码不正确，或加密数据已损坏，请重试”，弹窗保持打开 |
| [`encrypted-aes-unlocked-1440.png`](encrypted-aes-unlocked-1440.png) | `aes-pass` 解锁后目录：`docs/`、`pic.png`、`secret.md`；URL 不含密码 |
| [`encrypted-7z-dialog-1440.png`](encrypted-7z-dialog-1440.png) | `/encrypted.7z/`（加密文件头）进入即弹窗，解锁前无条目 |
| [`encrypted-7z-wrong-1440.png`](encrypted-7z-wrong-1440.png) | 7z 错误密码：同一弹窗内报错、焦点回密码框、无条目泄漏 |
| [`encrypted-7z-unlocked-1440.png`](encrypted-7z-unlocked-1440.png) | `7z-pass` 解锁后目录 |
| [`encrypted-nested-inner-dialog-1440.png`](encrypted-nested-inner-dialog-1440.png) | `double-encrypted.zip` 外层解锁后点 `inner.zip`：内层单独弹窗、标题显示 `inner.zip` |
| [`encrypted-aes-dialog-390.png`](encrypted-aes-dialog-390.png) | 390×844：弹窗宽 356、left 17/right 373、页面 scrollWidth 390 不横溢 |

关键测量：AES 提示 `open=true, modal=true, focused=archive-unlock-password, rows=0,
leaksName=false`；解锁后 `rows=[docs/, pic.png, secret.md]`、`dialog=null`；刷新后再次弹窗
（`refreshed.dialog=true, rows=0`）；7z 提示 `layer=encrypted.7z, rows=0`；嵌套
`outerLayer=double-encrypted.zip, layer=inner.zip, rows=0`。空密码、错误密码文本与未泄漏
均在 `checks.txt` ①-1–①-15。

### ② Trust 软链 alias 预览 / 非 Trust 跳过提示（F-136）

| 截图 | 内容 |
|---|---|
| [`trust-links-dir-1440.png`](trust-links-dir-1440.png) | Trusted `/trusted-links.tar.gz/`：两条提示（跳过 4 项；Trust 已解压 5 个链接条目 + 宿主路径代价） |
| [`trust-links-alias-1440.png`](trust-links-alias-1440.png) | 点击 `alias.md`（软链）→ 按 Markdown 渲染 `Safe entry`，面包屑仍带虚拟路径 |
| [`trust-links-sublink-1440.png`](trust-links-sublink-1440.png) | 目录软链 `docs/sub-link/` 可进入并列出 `x.md` |
| [`untrusted-links-dir-1440.png`](untrusted-links-dir-1440.png) | 非 Trust 同包：`已跳过 9 个…（软链接 4、硬链接 2、设备/FIFO 3）`，无 Trust 提示、无链接行 |
| [`untrusted-links-missing-1440.png`](untrusted-links-missing-1440.png) | 非 Trust 访问 `alias.md` → 404“页面不存在” |

### ③ `.xhtml` / `.xht` 预览（F-135）

| 截图 | 内容 |
|---|---|
| [`xhtml-preview-1440.png`](xhtml-preview-1440.png) | Trusted `/page.xhtml`：原字节 XHTML 顶层渲染（无 mirador 外壳）；脚本/存储/fetch/CSS 全部 `ok` |
| [`xht-preview-1440.png`](xht-preview-1440.png) | Trusted `/page.xht`：内联脚本 `xht script ok` |
| [`xhtml-source-1440.png`](xhtml-source-1440.png) | `?raw=1` 源码页：类型 XHTML，操作区有“预览”→ `/page.xhtml` |
| [`xhtml-zip-preview-1440.png`](xhtml-zip-preview-1440.png) | 压缩包内 `/xhtml.zip/page.xhtml` 同规则原字节渲染（`Archive XHTML` / `xhtmlzipneedle`） |
| [`xhtml-untrusted-1440.png`](xhtml-untrusted-1440.png) | 非 Trust：主 origin 302 → 第二 origin 后 XHTML 文档脚本仍执行 |

HTTP 断言：trusted `content-type: application/xhtml+xml`、无 CSP、无 `source-wrap`；`.mf`
仍源码页、无“预览”；`/xhtml.zip/page.xhtml`、`page.xht` 均为 `application/xhtml+xml`；
非 Trust `/page.xhtml` 302 到不同 origin，第二 origin 200/`application/xhtml+xml`/无 CSP。

### ④ 错误页返回上一页 + 压缩包返回原行高亮（F-138 / F-139）

| 截图 | 内容 |
|---|---|
| [`error-return-1440.png`](error-return-1440.png) | 404 页：主操作“返回上一页”+ 次操作“返回首页”，`canGoBack=true` |
| [`error-returned-1440.png`](error-returned-1440.png) | 点击“返回上一页”后回到真实上一页 `/sub/` |
| [`error-return-390.png`](error-return-390.png) | 390 错误页两操作可见、不横溢（left 10 / right 380） |
| [`archive-return-highlight-1440.png`](archive-return-highlight-1440.png) | 真实目录点 `sample.zip` → 压缩包 → 浏览器返回：`sample.zip` 行 `.is-return` 高亮、滚动 792→792 |
| [`archive-return-parent-highlight-1440.png`](archive-return-parent-highlight-1440.png) | 压缩包内 `/sample.zip/docs/` → 返回父虚拟目录：`docs` 行高亮 |

另断言：无历史的直接打开错误页点“返回上一页”回首页（不压错误页历史）；无 JS 时两个
入口仍是普通链接（`返回上一页` → `/`）；原行高亮约 2.2s 后自动消失。

### ⑤ 表头 hover 左右 padding 对称（F-118）

复用 [`../hover-format/1440-hover-time-unsorted.png`](../hover-format/1440-hover-time-unsorted.png)、
[`1440-hover-size-sorted.png`](../hover-format/1440-hover-size-sorted.png)、
`1280-*`、`390-*` 与 `../hover-format/metrics.json`。最终集成二进制上重新量得
（`measurements.json → dirSort`）：1440/1280 未排序时间表头可见左右 padding **6/6px**、
排序后大小表头 **6/6px**；390 为 **4/4px**；hover 状态层 `::before` opacity 0.08；390 无横溢。

### ⑥ 无格式化器文件隐藏按钮/提示（F-123）

复用 [`../hover-format/1440-source-deploy-no-formatter.png`](../hover-format/1440-source-deploy-no-formatter.png)、
`1440-source-dtd-no-formatter.png`、`390-source-*-no-formatter.png`、
`1440-source-data-with-formatter.png`。最终集成二进制上重测（`measurements.json → noFormatter`）：
无 shfmt 时 `deploy.sh` 无 `#format-toggle`、无 provider、无格式化提示（notes=0）、保留搜索/复制；
`legacy.dtd` 同样隐藏按钮且无提示；有内置 Prettier 时 `format.json` 仍显示“格式化”与
`prettier-json` provider；390 无按钮、无提示、不横溢。

### ⑦ 空目录空态 A（F-140）

复用 [`../empty/`](../empty/README.md)：14 张 PNG（1440/390 × deep/shallow/root/filtered/safe
＋ archive 空目录、1440 深色 deep/safe）与 `measurements.json`。关键：`.empty-icon` 圆心偏差 `dx=dy=0`；
桌面 72/36px、移动 64/30px；五态标题/说明/徽标/操作与 F-140 一致（深：上一级+首页；
浅：仅上一级；根：无操作；过滤后 `2 项未显示`；安全模式 `安全模式 · 1 项未显示`）；
全部宽度 `scrollWidth ≤ innerWidth+1`。

### ⑧ 设置 `?` 桌面浮层 / 移动内联（F-141）

| 截图 | 内容 |
|---|---|
| [`settings-help-desktop-1440.png`](settings-help-desktop-1440.png) | 1440：`压缩包最大体积` 的 `?` 悬浮说明面板（360 宽，贴字段下，不遮控件，z=80） |
| [`settings-help-mobile-390.png`](settings-help-mobile-390.png) | 390：同一 `?` 在字段下内联展开（278 宽 = 字段宽，撑高页面） |

断言：67 个配置条目 ↔ 67 个 `?` 触发器/面板，初始全收起；dialog 语义/aria 关联完整；
hover 打开（`floating=true, below=true, overlap=false, inViewport=true, width=360, z=80`）；
指针移入面板保持打开；点击固定后移开仍在；Esc 关闭且焦点回触发器；390 点击内联展开
（`inline=true, overlap=false, width=278=fieldWidth, overflow=false`，scrollHeight 12168→12391）；
同一时刻仅一个内联面板。文案含“默认/建议”，长度克制（面板标题“压缩包最大体积”）。

### ⑨ loading 5 场景 + reduced motion（F-134 / #222）

| 截图 | 场景 / 文案 | 关键测量 |
|---|---|---|
| [`loading-extract-1440.png`](loading-extract-1440.png) | 进入压缩包：`正在解压…` + extract 场景 | scene=extract，动画 `ex-item/ex-tooth/ex-spark`，卡片 400×90 |
| [`loading-preview-1440.png`](loading-preview-1440.png) | 打开文档：`正在加载…` + preview 场景 | scene=preview，`pv-back/pv-page/pv-spark` |
| [`loading-search-1440.png`](loading-search-1440.png) | 提交搜索：`正在搜索…` + search 场景 | scene=search，`se-hit-1/se-hit-2/se-lens/se-spark` |
| [`loading-format-1440.png`](loading-format-1440.png) | 格式化：`正在格式化…` + format 场景 | scene=format，`fm-*` 动画；无整块骨架，卡片 400×90 |
| [`loading-format-reduced-1440.png`](loading-format-reduced-1440.png) | `prefers-reduced-motion: reduce` 静态代表帧 | 全部动画 none、overlay/card animation none、`fm-check` opacity 1、`fm-2 rect` opacity 0.82；仍能完成并移除 |
| [`loading-export-1440.png`](loading-export-1440.png) | 离线包导出：底部 dock，`正在导出…` + `生成离线包` + 不定进度条 | dock=bottom，scene=export，`ex-doc/ex-arrow/ex-tray/ex-spark2`，role=status/live=polite；完成后自动消失 |

全部场景无旧 `.loading-spinner`；`role=status` / `aria-live=polite`；导航 loading 用 Escape
可关闭并留在原页（⑨-3/6/9）。`../loading/reuse/` 另存早期截到的 format/search/zip 错误与
通用态帧（同一实现），可作为错误态/通用态补充。

### ⑩ 设置确认后校验错误内联（F-126 / #225）

| 截图 | 内容 |
|---|---|
| [`settings-confirm-error-1440.png`](settings-confirm-error-1440.png) | 占用端口后确认保存：错误“无法监听 127.0.0.1:59010，端口可能被占用”留在同一确认弹窗内，含“定位到「监听端口」”按钮，表单值与“确认保存”动作保留 |
| [`settings-confirm-error-field-1440.png`](settings-confirm-error-field-1440.png) | 点定位后弹窗关闭、服务分组展开、焦点落到“监听端口”字段并显示字段内错误 |

断言：同一 `document`/同一 dialog 实例（`window.__settingsInlineDocument === document`、
`dataset.inlineMarker='keep'`）无整页重载；`port` 值仍为冲突端口；`aria-invalid=true`、
`#settings-error-port` 可见；焦点仍在 `settings-confirm-confirm`；定位后焦点到字段、分组
展开；把端口改回实际端口后重新保存成功并出现 `settings-saved-status`。

## 断言汇总

`checks.txt` 共 **90 条 PASS / 0 FAIL**，分布（编号与报告 ①–⑩ 对齐；⑦ 空态为复用证据、不在
capture 计数内）：① 15、② 8、③ 11、④ 11、⑤ 7、⑥ 7、⑧ 9、⑨ 16、⑩ 6。加上复用证据的测量（空态 10 状态 ×2 宽度、hover 3 宽度、format 4 张）合计覆盖
任务列出的 ①–⑩。未发现阻断问题；非阻断观察见报告“覆盖缺口与结论”。

## 环境

- 日期：2026-12-23；worktree `/tmp/mirador-420-qa` 分支 `docs/4.2.0-qa-report`（base 集成 `5973d62`，未改产品/测试代码）。
- 二进制：`/tmp/mirador-420-integration/target/release/mirador`（`mirador 4.1.0`，版本号等待 release #229 收口；已含全部 4.2.0）。
- Chrome for Testing 159.0.8154.112 headless；Node v22.22.3；rustc 1.96.0；macOS arm64。
- 全部截图 1440×900，除显式 390×844 的移动截图。
