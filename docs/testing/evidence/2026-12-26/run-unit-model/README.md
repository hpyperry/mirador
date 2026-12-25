# 运行单元模型验收证据（2026-12-26）

- `run-unit-settings-1440.png`：Chrome 159、1440×900，`mirador run <名字>` 生成的运行单元，
  经 `mirador settings-link <名字>` 打开的设置页；显示运行单元名、配置目录、运行状态与表单入口。
- `global-settings-1440.png`：同一浏览器，无运行单元的独立配置目录下执行
  `mirador settings-link --global` 打开的全局设置页；显示格式化器路径、Trust 与安全级别。
- `full-run-summary.txt`：`bash tests/run-all.sh` 最终全量输出（含 cargo test、feature 16 模块、
  TTY、性能、artifact 冒烟与 `ALL LOCAL CHECKS PASSED`）。

截图由真实二进制 + headless Chrome（CDP）打开设置链接后 `Page.captureScreenshot` 生成；
未使用原型图替代实现截图。交互（链接失效、409 刷新、保存并重启）以 `tests/features/settings*.mjs`
断言与报告中的命令为准。
