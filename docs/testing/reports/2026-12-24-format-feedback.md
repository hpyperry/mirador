# 格式化兼容性、失败弹窗、超长单行与压缩包提示整改 手工验收报告（2026-12-24）

- 关联：Issue #233 / F-31 / F-83 / F-123 / F-136 / F-137
- 模块夹具：`tests/fixtures/source/README.md`、`tests/fixtures/archives/README.md`、`tests/fixtures/plugins/README.md`
- 自动测试：`node tests/run-feature.mjs source`、`node tests/run-feature.mjs plugins`、`node tests/run-feature.mjs archives`、`bash tests/run-all.sh`
- 类型：browser（全量后自动截图对比）

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-24 |
| 分支 / commit | `fix/233-format-and-archive-feedback` @ `0e8afd3` |
| 平台 | macOS 27.2.1 arm64 |
| Rust / Node / 浏览器 | rustc 1.96.0 (ac68faa20 2026-05-25) / Node v22.22.3 / Chrome 159.0.8154.113（headless） |
| 被测根 | `tests/fixtures/{source,archives,plugins}/root` 临时副本，1440×900 |

## 结果

| 编号 | 场景 | 操作 | 预期 | 结果 | 证据 |
|---|---|---|---|---|---|
| F-123 | rustfmt edition 2024 | 用本机 rustfmt 在浏览器打开 `tests/render_compat.rs` 点「格式化」 | 成功得到格式化视图，无 422/失败弹窗 | 通过（view 46528 字符） | 浏览器实测；Rust 单测 |
| F-123 | edition 回退 | 伪 rustfmt 对 2024 返回 let-chain 报错、对 2021 放行 | 自动改试 2021 成功；全失败时分类为 incompatible | 通过 | `rustfmt_edition_fallback_and_offline_env_are_used` |
| F-123 | 离线环境 | 子进程只继承最小环境；tombi 带 `TOMBI_OFFLINE=true` | 工具启动即离线，不联网 | 通过 | 同上单测 |
| F-123 | 格式化失败弹窗 | 令 rustfmt 失败后点「格式化」 | 弹窗显示“格式化未完成”、产品语言原因与建议，不出现原始 stderr；选项：保留原文 / 使用保守排版 / 设置工具路径 | 通过 | `docs/testing/evidence/2026-12-24/format-feedback/format-failure-dialog.png` |
| F-123 | 设置工具路径指引 | 弹窗点「设置工具路径」 | 显示可复制的 `mirador settings-link <运行码>` 命令 | 通过 | `format-failure-settings.png` |
| F-123 | 保守排版 | 弹窗点「使用保守排版」 | 应用只改空白的排版视图，内容保持校验通过 | 通过 | plugins 套件断言 |
| F-31 | 超长单行软换行 | 3.6MB 单行 JSON 首屏 | 首屏有内容、无文档横向溢出、高亮保留、行号高度 556605 与换行 line 高度一致、可滚动/查找 | 通过 | `long-line-soft-wrap.png`、`source` 套件 |
| F-31 | 多行长行与 `#L<n>` | 5000 字符首行 + 后续普通行的 `#L2` | 行号逐行对齐、target 叠加层贴在换行后的第 2 行 | 通过 | `source` 套件 |
| F-83 | 压缩包提醒气泡 | 打开 `/trusted-links.tar.gz/` 悬停右上角标记 | 一个标记（计数 2）合并为两条：已跳过部分条目 / 链接条目已按 Trust 模式解压；带箭头与阴影，不挤动表头 | 通过 | `archive-notice-bubble.png` |
| F-83 | 气泡交互 | hover 离开、键盘 focus、点击固定、Esc/外部点击 | hover/focus 打开、离开关闭、点击可固定/再次关闭 | 通过 | `archives` 套件浏览器断言 |
| F-83 | 分类错误文案 | 打开多卷 ZIP / 损坏 ZIP / 嵌套超限 | 分别显示“暂不支持分卷压缩包”“压缩包已损坏或不完整”“压缩包超出资源限制”+说明+建议，不出现底层英文报错，状态码 400/413 不变 | 通过 | `archive-error-multidisk.png`、`archive-error-corrupt.png`、`archive-error-limit.png` |
| F-137 | 密码错误 | 错误密码解锁 | 弹窗内提示密码错误 + 建议，不泄漏条目，保持弹窗打开 | 通过 | `archives` 套件断言（既有流程） |
| 回归 | 全量验收 | `bash tests/run-all.sh` | 全部通过 | 通过 | `docs/testing/evidence/2026-12-24/format-feedback/full-run-summary.txt` |

## 根因与修复

- 系统 rustfmt 从固定 `--edition 2021` 改为先 2024、失败按候选回退 2021；tombi 子进程
  固定 `TOMBI_OFFLINE=true`。`env_clear()` 后仍只保留 PATH/HOME；stdin 写入与退出等待
  并行，写入失败时仍能读 stderr 并分类，不把原始 stderr 展示给用户。
- 格式化接口 422 改为结构化 JSON（kind/message/hint），服务端按 parse/incompatible/timeout/
  output/unavailable 等分类；前端由原始 toast 换成 M3 失败弹窗（保留原文 / 使用保守排版 /
  设置工具路径）。
- 超长单行：服务端给包含 >4096 字符行的非轻量源码页加 `data-soft-wrap`；source 岛在
  highlight 后把行安全拆成 block span，按真实换行高度同步 gutter 的 `height`，并把
  `#L<n>` 叠加层改为相对锚点计算（超长锚点用 `block:"start"` 滚动）。
- 压缩包提示从通栏横幅合并为 island-head 右上角标记 + `.field-help` 风格气泡；增强
  `islandhead` 岛的 hover/focus/click 行为（closed `<details>` 内容在 Chrome 不绘制，
  因此由既有岛控制 `open`），无 JS 仍可原生点开。
- 压缩包错误通过 `ArchiveError::copy()` 统一分类标题/说明/建议；页码改为 `error_page_titled`，
  解锁 JSON 同传 title/message/advice；测试断言与夹具说明同步。

## 覆盖缺口与结论

- 本机未安装 tombi，离线环境变量用 Runnable 式单测伪工具验证；rustfmt 用本机 1.9.0-stable 验真。
- 多卷/损坏仍是既有小夹具（篡改 EOCD / 截断），不依赖真实物理分卷。
- 无全量失败，16 个 feature 模块 **2672 项**全过；`cargo test` 403 项、TTY Trust 11 项、
  源码页性能预算 4 项、artifact 冒烟 7 项、文档链接 857 项全部通过。
