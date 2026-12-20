# <主题> 手工验收报告（YYYY-MM-DD）

- 关联：Issue #N / PR #N / F-xx
- 模块夹具：`tests/fixtures/<module>/README.md`
- 自动测试：`node tests/run-feature.mjs <module>`
- 类型：browser（全量后自动截图/动图对比，必须）

## 环境

| 项 | 值 |
|---|---|
| 日期 | YYYY-MM-DD |
| 分支 / commit | `...` @ `<sha>` |
| 平台 | macOS / Linux / Windows + 架构 |
| Rust / Node / 浏览器 | 版本 |
| 被测根 | 夹具路径 / 启动命令 |

## 结果

| 编号 | 场景 | 操作 | 预期 | 结果 | 证据 |
|---|---|---|---|---|---|
| F-xx | ... | ... | ... | 通过/失败 | `docs/testing/evidence/<YYYY-MM-DD>/...png` 或 `.gif`（静态截图无法体现交互/动画时） |

## 覆盖缺口与结论

- 未测平台/浏览器/边界。
- 是否通过，需要哪些后续工作。
