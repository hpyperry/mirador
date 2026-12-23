# 表头 hover 对称与无格式化器入口证据（#220 / #221 → F-118 / F-123）

来源：`fix/4.2.0-header-format-entry` 实现分支的采集结果（`/tmp/mirador-420-hover-evidence/`），
为最终集成 QA 复用副本；同一实现已合入集成 base `5973d62`。最终集成二进制上由
[`../qa-feedback/capture.mjs`](../qa-feedback/capture.mjs) 重新量测（`checks.txt` ⑤-1440/1280/390、
⑥-1–⑥-7 与 `../qa-feedback/measurements.json → dirSort / noFormatter`），数值与 `metrics.json` 一致。

## 文件

### 目录表头 hover（`tests/fixtures/layout/root`）

- `1440-hover-time-unsorted.png`、`1440-hover-size-sorted.png`
- `1280-hover-time-unsorted.png`、`1280-hover-size-sorted.png`
- `390-hover-time-unsorted.png`、`390-hover-size-sorted.png`
- `metrics.json → dirSort`：`visualPadLeft` / `visualPadRight` 是文字（排序后含箭头）
  到 hover 状态层 `::before` 可见边缘的像素；`cssPad` 是按钮 `padding-left/right`。

| 宽度 | 未排序时间表头 | 排序后大小表头 | 状态层 `::before` | 结论 |
|---|---|---|---|---|
| 1440 | 6 / 6 px（cssPad 6/6） | 6 / 6 px，箭头 ↑ | opacity 0.08 | 对称 |
| 1280 | 6 / 6 px（cssPad 6/6） | 6 / 6 px，箭头 ↑ | opacity 0.08 | 对称 |
| 390 | 4 / 4 px（cssPad 4/4） | 4 / 4 px，箭头 ↑ | opacity 0.08 | 对称、无横溢 |

### 无格式化器源码页（`tests/fixtures/source/root`，无 shfmt / 无 XML formatter 的 PATH）

- `1440-source-deploy-no-formatter.png`、`390-source-deploy-no-formatter.png`：
  `/format/deploy.sh` 无“格式化”按钮、无缺失格式化器提示；仍保留“搜索/复制”。
- `1440-source-dtd-no-formatter.png`、`390-source-dtd-no-formatter.png`：
  `/format/legacy.dtd` 同样隐藏按钮与提示。
- `1440-source-data-with-formatter.png`：有内置 Prettier 的 `/format/data.json`
  仍显示“格式化”，`data-format-provider="prettier-json"`。
- `metrics.json → source`：`formatButton/notes/copy/find/actions` 与上述一致
  （deploy 1440：`actions=["搜索","复制"]`；data.json：`actions=["搜索","格式化","复制"]`）。

结论：无可用格式化器时入口与“请安装 shfmt/无内置格式化器”式提示都已收起；有 provider 时
入口保留；`--safe`/轻量/失败/超时路径由 `source` 403 与 `plugins` 137 自动断言覆盖。
