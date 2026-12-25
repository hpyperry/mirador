# 空目录空态「统一靠上」 手工验收报告（2026-12-25）

- 关联：Issue #241 / F-140；接续已完成的 #236 整体回归
- 模块夹具：[tests/fixtures/directory/README.md](../../../tests/fixtures/directory/README.md)、[tests/fixtures/layout/README.md](../../../tests/fixtures/layout/README.md)
- 自动测试：`node tests/run-feature.mjs directory layout`、`bash tests/run-all.sh`
- 类型：browser（全量后自动截图对比，必须）

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-25（全量 20:22–20:29 CST） |
| 分支 / commit | `fix/241-empty-state-top-align`（基于 main @ `56d1126`） |
| 平台 | macOS 27.2.1 arm64 |
| Rust / Node / 浏览器 | rustc 1.96.0 (ac68faa20 2026-05-25) / Node v22.22.3 / Chrome 159.0.8154.113（headless） |
| 被测根 | 临时根：空目录、深层空、过滤后、安全模式、含空 `emptydir/` 的 zip；`target/release/mirador` |

## 结果

| 编号 | 场景 | 操作 | 预期 | 结果 | 证据 |
|---|---|---|---|---|---|
| F-140 | 1440 空目录 | 打开 `/empty/` 读几何 | 从主岛顶部开始（`topGap=0`，改前 223） | 通过（centerDeltaY −223） | [1440-empty.png](../evidence/2026-12-25/empty-top-align/1440-empty.png) |
| F-140 | 1440 深层空目录 | 打开 `/parent/child-empty/` | 同上，`topGap=0`（改前 223） | 通过 | [1440-empty-deep.png](../evidence/2026-12-25/empty-top-align/1440-empty-deep.png) |
| F-140 | 1440 过滤后 | 打开仅含隐藏项的 `/filtered/` | `topGap=0`（改前 202），徽标/文案不变 | 通过 | [1440-filtered.png](../evidence/2026-12-25/empty-top-align/1440-filtered.png) |
| F-140 | 1440 安全模式 | `--safe` 打开仅含 `note.txt` 的目录 | `topGap=0`（改前 202），安全模式徽标不变 | 通过 | [1440-safe.png](../evidence/2026-12-25/empty-top-align/1440-safe.png) |
| F-140 | 1440 压缩包内空目录 | 打开 zip 内 `emptydir/` | 表头下方 `topGap=60`（改前 253，剩余区域内居中） | 通过（centerDeltaY −163） | [1440-archive-empty.png](../evidence/2026-12-25/empty-top-align/1440-archive-empty.png) |
| F-140 | 390 移动端 | 390×844 打开空目录 / 压缩包内空目录 | 与改前一致：`topGap=0` / `60`，无横向溢出 | 通过 | [390-empty.png](../evidence/2026-12-25/empty-top-align/390-empty.png)、[390-archive-empty.png](../evidence/2026-12-25/empty-top-align/390-archive-empty.png) |
| F-140 | 布局自动断言 | `node tests/run-feature.mjs directory layout` | 原“桌面垂直居中”断言改为“桌面 48px / 移动 52px 顶部内边距”后通过 | 通过（PASS=382 FAIL=0） | [full-run-summary.txt](../evidence/2026-12-25/empty-top-align/full-run-summary.txt) |
| F-140 | 既有覆盖 | layout 的 1440/390/360/320、深浅色、无 JS 空态断言 + directory 的两列/空态文案断言 | 全部保持通过 | 通过 | 同上 |
| 回归 | 全量本地验收 | `bash tests/run-all.sh` | `ALL LOCAL CHECKS PASSED`，exit 0 | 通过 | [full-run-summary.txt](../evidence/2026-12-25/empty-top-align/full-run-summary.txt) |
| 回归 | 全量计数 | cargo test / 16 模块 feature / 其它门禁 | 403 passed / PASS=2686 FAIL=0 / TTY 11、性能 4、冒烟 7、doc links 970、CSS 12 | 通过 | 同上 |

## 实现摘要

- 删除 [settings-help.css](../../../web/src/styles/settings-help.css) 中 `@media (min-width: 721px)` 下的 `.content-card--empty` flex 居中与空态 `margin-top/bottom:auto` 两行，以及该 media block。
- 删除 [browse.rs](../../../src/server/browse.rs) 的 `content-card--empty` class 生成（仅空目录用）并更新注释；`.empty-state.empty-a` 的宽高、内边距、内部图标/徽标/按钮样式未改。
- 更新 [directory.test.mjs](../../../tests/features/directory.test.mjs) 的 1440 空态断言（垂直居中 → `stateTop − cardTop ≤ 1`）与 [layout.test.mjs](../../../tests/features/layout.test.mjs) 的 1440/390/360/320 断言（桌面 48px、移动 52px 顶部内边距）。
- 同步 [directory 夹具 README](../../../tests/fixtures/directory/README.md) 与 [features.md](../../reference/features.md) F-140 描述；未改任何文案，未信任页、404/错误页、搜索空态、压缩包提示气泡、加密压缩包密码弹窗均未动。
- 已删除 `content-card--empty` 的全部引用（`grep -rn` 无结果）。改前/改后已审核原型： [empty-top-align-prototype](../evidence/2026-12-25/empty-top-align-prototype/README.md)；全量后复测数值与原型一致（`measurements.json` 中 `hasEmptyClass=false`）。

## 基线比较

- `cargo test` 403 passed；16 模块 feature **PASS=2686 FAIL=0**（326.3s）；doc links 970 checked（补齐本报告与证据后复查 1003 checked 通过）；CSS 基线 12 stylesheets；JS 基线、typecheck、fmt、clippy 通过；代码规模门禁同基线（生产文件 144 / 测试文件 43 / 生产函数 1864，超限 0，`tests/code-size-baseline.json` 为空）；TTY Trust 11、源码性能 4 项预算、artifact 冒烟 7 项通过。无新增豁免或放宽。

## 覆盖缺口与结论

- 截图证据为 Chrome 159 headless @ 1440×900 与 390×844；360/320、深浅色、无 JS 由既有 layout / directory 断言覆盖，未重复截图。
- 仅调整目录空态的垂直对齐；未触碰其它主岛提示页面。Windows/Linux 由 PR CI 覆盖。
- **结论：全量本地验收通过，可合并。**
