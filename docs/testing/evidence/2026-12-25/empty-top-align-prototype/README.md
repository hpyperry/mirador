# 空目录空态「统一靠上」原型（2026-12-25，已审核）

> **状态：已审核，已按原型实现（Issue #241）。** 以下改前/改后图是审核时的模拟截图（after 为注入拟议样式，
> **不是最终实现截图**）；截图来自 main @ `56d1126` 的真实页面，审核时没有改生产 CSS 或测试。
> 审阅入口：[index.html](index.html)。测量原值：[measurements.json](measurements.json)。
> 实施后的验收证据：[../empty-top-align/README.md](../empty-top-align/README.md)；验收报告：
> [2026-12-25-empty-state-top-align.md](../../../reports/2026-12-25-empty-state-top-align.md)。

## 改动（已按此实现）

把唯一在桌面垂直居中的目录空态改为靠上，与未信任页 / 404 / 搜索空态一致：

- 删除 [settings-help.css:243–246](../../../../../web/src/styles/settings-help.css#L243) 的 `@media (min-width: 721px)` 居中规则。
- 同时去掉只用于它的 `content-card--empty` class（[browse.rs:669](../../../../../src/server/browse.rs#L669)）。
- `.empty-state.empty-a` 自身的 `width:min(560px,100%)`、`margin:0 auto`、`padding` 与所有内部样式不变。
- 未信任页、404/错误页、搜索空态、压缩包提示、密码弹窗都不动；390px 手机端按现状本来就已经靠上，也不会变化。

## 对比（`topGap` = 空态顶到主岛顶；`centerDeltaY` = 空态中心 − 主岛中心）

| 状态 | 修改前 topGap | 修改后 topGap | 修改后 centerDeltaY | 截图 |
|---|---:|---:|---:|---|
| 1440 空目录（浅层） | 223 | 0 | −223 | [before](before-1440-empty.png) → [after](after-1440-empty.png) |
| 1440 空目录（深层） | 223 | 0 | −223 | [before](before-1440-empty-deep.png) → [after](after-1440-empty-deep.png) |
| 1440 过滤后 | 202 | 0 | −202 | [before](before-1440-filtered.png) → [after](after-1440-filtered.png) |
| 1440 安全模式 | 202 | 0 | −202 | [before](before-1440-safe.png) → [after](after-1440-safe.png) |
| 1440 压缩包内空目录 | 253 | 60 | −163 | [before](before-1440-archive-empty.png) → [after](after-1440-archive-empty.png) |
| 390 空目录 | 0 | 0 | −207 | [before](before-390-empty.png) → [after](after-390-empty.png) |
| 390 过滤后 | 0 | 0 | −186 | [before](before-390-filtered.png) → [after](after-390-filtered.png) |
| 390 压缩包内空目录 | 60 | 60 | −104 | [before](before-390-archive-empty.png) → [after](after-390-archive-empty.png) |

- 1440 的空态由“垂直居中”变为“紧跟面包屑 / 表头之后”，下方留白更多，但与未信任页、404、搜索空态的顶部位置逻辑一致。
- 压缩包内空目录保留 60px 表头（下载压缩包），空态紧贴表头下方，不再处于剩余区域中央。
- 390 手机端 8 张前后图完全一致（`measurements.json` 中 before/after 数值相同），无横向溢出。
- 所有 after 状态 `overflow: false`。

## 审核结果（2026-12-25）

1. 确认按这个方向实现：桌面靠上，手机不变。
2. 确认其它页面（未信任 / 404 / 搜索空态）保持现状，只统一目录空态。
