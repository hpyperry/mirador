# SELFTEST —— 自动验收记录

最近一次本地全量验收结果（mirador **4.2.0** 反馈批次，release #229 收口中）。测试方法和模块夹具说明见
[`agent-guide.md`](agent-guide.md)、[`../../tests/README.md`](../../tests/README.md) 与
[`../../tests/fixtures/README.md`](../../tests/fixtures/README.md)。本批完整报告见
[`reports/2026-12-23-4.2.0-feedback.md`](reports/2026-12-23-4.2.0-feedback.md)。

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-23 |
| 分支 / commit | `docs/4.2.0-qa-report`（集成 base `5973d62`；含 #215–#225 全部实现与 4.2.0 原型文档；版本号待 release #229 收口） |
| 平台 | macOS 27.2.1 arm64 |
| Rust / Node | rustc 1.96.0 (ac68faa20 2026-05-25) / Node v22.22.3 |
| 浏览器 | Chrome for Testing 159.0.8154.112（headless） |
| 被测二进制 | `/tmp/mirador-420-integration/target/release/mirador`（`mirador 4.1.0`，版本号待 release #229 收口；已含全部 4.2.0 实现；由集成 base 全量构建） |

## 命令与结果

```bash
bash tests/run-all.sh
```

- `cargo test`：**401 passed** = 238 单元 + 4 `archive_folder_zip` + 13 `archive_special_entries` + 5
  `directory_empty` + 1 golden + 2 `plugin_formats` + 138 `render_compat`。
- 模块 feature 测试：16 个模块，**PASS=2630 FAIL=0**（86.1s）：`archives` 596、`baseline` 3、`directory` 83、
  `encoding` 9、`export` 156、`html` 107、`layout` 298、`limits` 52、`markdown` 20、`media` 25、
  `navigation` 15、`plugins` 137、`search` 77、`security` 21、`settings` 628、`source` 403。
- 文档链接（**745 checked**）、CSS 基线（3 stylesheets，Chromium 111+）、JS 基线（target chrome111 / API baseline 111+）、
  typecheck、fmt、clippy、代码规模门禁（生产文件 92 个 / 测试文件 41 个 / 生产函数 1659 个；超限文件 11 项、
  超限函数 24 项，与基线一致）、TTY Trust 10 项、源码页性能 4 项预算（100 KB 142ms、1 MB 83ms、10 MB 160ms、
  1 MB Rust 108ms；预算 1500/1500/3000/1500ms）、artifact 冒烟 7 项全部通过。
- 全量命令输出：`ALL LOCAL CHECKS PASSED`（exit 0）；日志 `/tmp/420-runall-3.log`，摘要
  [`docs/testing/evidence/2026-12-23/qa-feedback/full-run-summary.txt`](evidence/2026-12-23/qa-feedback/full-run-summary.txt)。
- 全量后集成 QA：`docs/testing/evidence/2026-12-23/qa-feedback/capture.mjs` 用集成二进制 + 真实 headless Chrome
  重跑加密 ZIP/7z、Trust 软链与非 Trust 跳过、xhtml/xht、错误页返回与压缩包回位、表头 hover 对称、
  无格式化器入口、设置页 `?` 浮层/内联、5 个 loading 场景 + reduced motion、设置确认后错误内联，
  **PASS=90 FAIL=0**；新增 33 张 PNG 与 `checks.txt`、`measurements.json`、`full-run-summary.txt`；
  复用空态 A（14 PNG + `measurements.json`）、表头 hover/无格式化器（11 PNG + `metrics.json`）、
  loading 补充帧（5 PNG）。证据索引见
  [`qa-feedback/README.md`](evidence/2026-12-23/qa-feedback/README.md)、[`empty/README.md`](evidence/2026-12-23/empty/README.md)、
  [`hover-format/README.md`](evidence/2026-12-23/hover-format/README.md)、[`loading/README.md`](evidence/2026-12-23/loading/README.md)。
- PR CI：截至本记录未 push/未开 PR，无 CI 结果；由 lead 在 4.2.0 release #229 收口时补三 OS CI。

## 本轮（4.2.0 反馈批次，#215–#225）改动

- **加密压缩包（#215 / F-137）**：ZIP（ZipCrypto/AES-256）与 7z（加密头/仅数据）进入前弹密码框，密码只经
  POST 请求体提交、每次进入/刷新重新询问；错误密码/空密码在弹窗内报错并保持打开、不泄漏条目；嵌套层
  各自询问并显示层名；解锁 Cookie 只继承同包站内请求；`--safe` 下端点/包 404。
- **Trust 链接（#216 / F-136）**：Trusted && !safe 下按 tar/unzip 语义跟随软链与包内硬链并提示宿主路径
  代价；非 Trust 继续跳过并计数；设备/FIFO/socket 两种策略都跳过；缓存键含链接策略。
- **xhtml（#217 / F-135）**：`.xhtml`/`.xht` 与 HTML 同规则（trusted 原字节 `application/xhtml+xml`；
  非 Trust 302 到第二 origin；`?raw=1` 源码 + “预览”入口；包内同规则；`.mf` 仍源码页；safe 只给源码）。
- **错误页返回与压缩包回位（#218 / #219 / F-138 / F-139）**：错误页保留“返回首页”并新增主操作
  “返回上一页”（有历史 `history.back()`，无历史/无 JS 回首页）；目录/压缩包虚拟目录按 pathname
  记录来源行与滚动位置，返回时恢复滚动并短暂高亮（`.is-return` ~2.2s）。
- **表头 hover 与无格式化器入口（#220 / #221 / F-118 / F-123）**：`.dir-sort` 状态层左右 padding 对称
  （1440/1280 6/6px、390 4/4px，排序箭头出现后仍对称）；无可用格式化器时不显示按钮、不显示缺失/安装提示，
  保留搜索/复制；有 provider 时入口保留。
- **空态 A（#223 / F-140）**：五态（deep/shallow/root/filtered/safe）+ 压缩包空目录沿用；`.empty-icon`
  专用圆底（圆心偏差 0，桌面 72/36、移动 64/30）、正式文案、主/次操作层级；根目录不自链。
- **设置 `?` 说明（#224 / F-141）**：67 个配置条目各一个 `?` 触发器/对话框面板（含义/默认/建议/边界）；
  桌面 hover/focus 浮层（360 宽、贴字段下、可移入/固定、Esc/外部/滚动关闭）、≤720 点击字段下内联展开、
  无 JS 内联显示；正式简洁文案。
- **按功能 loading（#222 / F-134）**：统一卡片 + 内联 SVG 场景：解压/格式化/搜索/预览导航/导出（底部
  dock + 真实阶段/进度）；目录导航与文件夹 zip 用克制通用态；无保存场景；180ms 防闪、Escape、取消/错误、
  reduced-motion 静态代表帧、无 JS 无死遮罩。
- **设置确认后错误内联（#225 / F-126）**：确认保存后服务端校验失败在当前确认弹窗内就地显示，保留表单值、
  字段定位与待保存动作，同一 document/dialog 不整页重载；成功路径不变。
- **原型文档（#222–#224）**：`docs/research/4.2.0-prototypes/`（空态 A/B、设置 `?`、loading 场景 storyboard）。
- **验收与观察**：本批报告与证据见 `docs/testing/reports/2026-12-23-4.2.0-feedback.md` 与
  `docs/testing/evidence/2026-12-23/{qa-feedback,empty,hover-format,loading}/`。集成 QA 90 条断言全部通过，
  未发现阻断问题；非阻断观察为导航 loading 截图需 204-hold 代理（CDP 在 pending navigation 期间延迟
  evaluate，属采集方法）与 XHTML 原字节页无 mirador 外壳/主题（预期行为），详见报告“覆盖缺口与结论”。
