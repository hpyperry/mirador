# 空目录空态 A 证据（#223 / F-140）

来源：空态实现分支（`feat/4.2.0-empty-state`）的采集结果，`docs/testing/evidence/2026-12-23/empty/`
为最终集成 QA 复用副本；同一实现已合入集成 base `5973d62`，全量 `directory` 83 / `archives` 596
用例覆盖五态与压缩包空目录。

采集方式：临时 root 构造 deep/shallow/root/filtered/safe 五种状态（另含压缩包空目录），
用 `CHROME=<Chrome for Testing>` 与真实 release 二进制 headless 截图，并测量 `.empty-icon` /
`.icon` 的圆心与实际渲染尺寸（脚本逻辑见 `/tmp/capture-empty-420.mjs`，不随证据入库）。

## 文件

- 1440×900：`empty-1440-A-deep.png`、`empty-1440-A-shallow.png`、`empty-1440-A-root.png`、
  `empty-1440-A-filtered.png`、`empty-1440-A-safe.png`、`empty-1440-A-archive.png`；
  深色：`empty-1440-A-deep-dark.png`、`empty-1440-A-safe-dark.png`。
- 390×844：`empty-390-A-deep.png`、`empty-390-A-shallow.png`、`empty-390-A-root.png`、
  `empty-390-A-filtered.png`、`empty-390-A-safe.png`、`empty-390-A-archive.png`。
- 测量：`measurements.json`（键为 `1440-<state>` / `390-<state>`）。

## 关键测量（`measurements.json`）

| 状态 | 标题 | 徽标 | 操作 | 圆/图标 | 圆心偏差 |
|---|---|---|---|---|---|
| deep | 此目录为空 | — | 返回上一级（主）+ 返回首页 | 72/36（1440）、64/30（390） | dx=dy=0 |
| shallow | 此目录为空 | — | 仅返回上一级 | 同上 | dx=dy=0 |
| root | 根目录为空 | — | 无（不渲染自链） | 同上 | dx=dy=0 |
| filtered | 目录内容未显示 | `2 项未显示` | 返回上一级 | 同上 | dx=dy=0 |
| safe | 安全模式已隐藏部分内容 | `安全模式 · 1 项未显示` | 返回上一级 | 同上 | dx=dy=0 |
| archive（仅截图） | 此目录为空 | — | 返回上一级 + 返回首页 | 与 deep 一致（截图） | 未写入 measurements（见下） |

`measurements.json` 覆盖 1440/390 × deep/shallow/root/filtered/safe 共 10 个状态，`dx=0, dy=0`；
`overflow` 字段是 `scrollWidth <= innerWidth + 1` 的布尔值，全部为 `true`，即均无横向溢出。
压缩包空目录（`/folders.zip/empty/`）另由 `empty-1440-A-archive.png` / `empty-390-A-archive.png`
截图覆盖（标题“此目录为空”，面包屑带虚拟路径，操作“返回上一级 + 返回首页”），该两张截图的
几何未写入 `measurements.json`，由 `archives` 自动测试与布局断言补齐。说明与
[`docs/testing/reports/2026-12-23-4.2.0-feedback.md`](../../../reports/2026-12-23-4.2.0-feedback.md)
一致；方向 A「安静留白」的正式文案、主/次操作与深色 token 以截图为证。
