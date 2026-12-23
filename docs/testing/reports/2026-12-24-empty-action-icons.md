# 错误页按钮图标被空态大图标规则放大 手工验收报告（2026-12-24）

- 关联：F-140（空态）/ F-141 相邻的错误页样式；由 #228 引入的可见问题
- 模块夹具：`tests/fixtures/layout/`
- 自动测试：`node tests/run-feature.mjs layout`、`bash tests/run-all.sh`
- 类型：browser（真实 headless Chrome 截图对比）

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-24 |
| 分支 / commit | `fix/empty-state-action-icons` @ `4532960` |
| 平台 | macOS 27.2.1 arm64 |
| Rust / Node / 浏览器 | rustc 1.96.0 / Node v22.22.3 / Chrome for Testing 159.0.8154.112（headless） |
| 被测根 | `docs/`（`./target/release/mirador --root ./docs --port 8162 --trust`） |

## 结果

| 编号 | 场景 | 操作 | 预期 | 结果 | 证据 |
|---|---|---|---|---|---|
| F-140 | 404 错误页按钮图标 | 打开不存在的路径 | 「返回上一页」箭头为白色 18px，「返回首页」房子为强调色 18px，无下边距 | 通过 | `404-before.png` / `404-fixed.png` |
| F-140 | 错误页大图标 | 同上 | 粉色圆内的错误图标保持 `on-error-container` 色，不继承按钮规则 | 通过 | `404-fixed.png` |
| F-140 | 同类图标泄漏排查 | 浏览器探针扫描首页、404、Markdown、源码、搜索、未信任拦截面 | 按钮/操作区内没有 >24px 或带下边距的图标 | 通过 | 浏览器探针输出（0 处） |
| 回归 | 全量验收 | `bash tests/run-all.sh` | 全部通过 | 通过 | `full-run-summary.txt` |

## 根因与修复

`.empty-state:not([data-empty-kind]) .icon…` 是后代选择器，把按钮 `<a class="action">` 内的图标也命中并强制为 48px、`outline` 灰色、带 12px 下边距；同文件 3496 行早有收窄为 `> .icon` 的版本。修复把 1132、2521 两处也收窄为 `> .icon`，并在 `tests/features/layout.test.mjs` 增加断言：错误页操作图标必须 18px、颜色等于按钮文字色、无下边距。

## 覆盖缺口与结论

- 只改了 CSS 选择器作用域，无行为变化；全量 16 模块 2631 项、`cargo test` 401 项、TTY trust、性能预算与 artifact 冒烟全部通过。
- 未覆盖：压缩包/媒体/设置页的图标在本次探针之外，但由各自模块的 feature 断言覆盖。
