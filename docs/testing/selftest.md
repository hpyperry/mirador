# SELFTEST —— 自动验收记录

最近一次本地全量验收结果（mirador **4.0.0**）。测试方法和模块夹具说明见 [`agent-guide.md`](agent-guide.md)、[`../../tests/README.md`](../../tests/README.md) 与 [`../../tests/fixtures/README.md`](../../tests/fixtures/README.md)。本批完整报告见 [`reports/2026-12-22-4.0.0-shared-foundation.md`](reports/2026-12-22-4.0.0-shared-foundation.md)。

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-22 |
| 分支 / commit | `release/4.0.0`（基于 main `d41e866` + 4.0.0 版本标记） |
| 平台 | macOS arm64 |
| Rust / Node | rustc 1.96.0 / Node v22.22.3 |
| 浏览器 | Google Chrome 159（headless） |

## 命令与结果

```bash
bash tests/run-all.sh
```

- `cargo test`：194 单元 + 1 golden + 138 渲染兼容，共 333 项通过。
- 模块 feature 测试：15 个模块，**1054** 项断言通过：`archives` 30、`baseline` 3、`directory` 41、`encoding` 9、`export` 134、`html` 20、`layout` 72、`markdown` 20、`media` 18、`navigation` 15、`plugins` 125、`search` 22、`security` 21、`settings` 409、`source` 115。
- 文档链接（617 checked）、CSS/JS 基线、typecheck、fmt、clippy、代码规模门禁（生产文件 80 个 / 测试文件 34 个 / 生产函数 1304 个；超限文件 8 项、超限函数 24 项，与基线一致）、TTY Trust 10 项、源码页性能 4 项预算、artifact 冒烟 7 项全部通过。
- 全量命令输出：`ALL LOCAL CHECKS PASSED`（exit 0）。
- PR CI：macOS 15 / Ubuntu 24.04 / Windows 全绿（#192 为最后一个功能 PR；#190/#191 亦三 OS 全绿）。

## 本轮（4.0.0）改动

- **架构收口**：`src/server.rs` 由 12,624 行拆至 6,336 行，新增 settings_ui/nav/search/source/browse/page 六个子域；新增 `server/http.rs`、`server/asset_routes.rs`、`server/document.rs`、`theme.rs`、`html_escape.rs`、`util.rs`、`fsutil.rs`；代码规模门禁只许收紧。
- **共享组件 P1**：主题/色板 manifest 单源（`theme.json` + Rust/TS）与 document head 收口；前端 `ui/layers.ts` 浮层栈与 `ui/modal.ts` 焦点陷阱；设置页 ping/check_profile/lock 补齐 nosniff；私有写/原子写/文件锁统一而不改语义。
- **体验与缺陷**：全站复制反馈统一对号/失败与约 200ms 回弹（#182）；TOC 常驻岛真实鼠标点击修复（#183，`flex: 0 0 auto` + pointerdown→up 回归）；压缩包虚拟目录搜索 dir 回退（#188）；默认色板统一 tide、fog 显式块。
- **审计/QA 入库**：共享组件审计两份与 102 场景独立集成 QA（含截图/GIF、脚本、结果 JSON）在 `docs/research/shared-component-audit-2026-12-21/` 与 `docs/testing/reports/2026-12-21-refactor-integration-qa/`；本批验收与截图在 `docs/testing/evidence/2026-12-22/shared-foundation/`。
- 遗留：审计 P2/P3 候选未在本批实施；QA-C O-01/O-02/O-03 作为行为观察保留；QA-B OBS-01 已由 #188 修复。此前各轮 report 见 `docs/testing/reports/`。
