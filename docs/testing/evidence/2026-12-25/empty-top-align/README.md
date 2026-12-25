# 空目录空态「统一靠上」验收截图（2026-12-25）

对应 Issue #241 / F-140。全量验收通过后用真实 `target/release/mirador` + Chrome 159 headless 重新截图
（1440×900，另注明 390×844）。全量命令输出见 [full-run-summary.txt](full-run-summary.txt)，测量原值见
[measurements.json](measurements.json)，报告见
[2026-12-25-empty-state-top-align.md](../../../reports/2026-12-25-empty-state-top-align.md)。
审核通过的改前/改后原型在 [../empty-top-align-prototype/](../empty-top-align-prototype/README.md)。

| 截图 | 看什么 |
|---|---|
| [1440-empty.png](1440-empty.png) | 1440 空目录：`topGap=0`（改前 223），与未信任/错误/搜索空态一样靠上 |
| [1440-empty-deep.png](1440-empty-deep.png) | 1440 深层空目录：`topGap=0`（改前 223） |
| [1440-filtered.png](1440-filtered.png) | 1440 过滤后：`topGap=0`（改前 202），徽标与文案不变 |
| [1440-safe.png](1440-safe.png) | 1440 安全模式：`topGap=0`（改前 202），安全模式徽标不变 |
| [1440-archive-empty.png](1440-archive-empty.png) | 1440 压缩包内空目录：`topGap=60`（60px 表头下，改前 253），不再剩余区域内居中 |
| [390-empty.png](390-empty.png) | 390 空目录：`topGap=0` 不变，无横向溢出 |
| [390-archive-empty.png](390-archive-empty.png) | 390 压缩包内空目录：`topGap=60` 不变，无横向溢出 |

`measurements.json` 同时记录了 `centerDeltaY`、`block` / `card` 矩形、`headHeight`、`overflow` 与
`hasEmptyClass=false`（`content-card--empty` 已不存在）。全部 7 张截图的 `overflow` 均为 `false`。
390 移动端的前后数值不变；360/320、深浅色与无 JS 由既有 layout / directory 自动断言覆盖并通过。
