# 运行单元模型验收证据（2026-12-26）

- `run-unit-settings-1440.png`：Chrome 159、1440×900，`mirador run <名字>` 生成的运行单元，
  经 `mirador settings-link <名字>` 打开的设置页；显示运行单元名、配置目录、运行状态与表单入口。
- `global-settings-1440.png`：同一浏览器，无运行单元的独立配置目录下执行
  `mirador settings-link --global` 打开的全局设置页；显示格式化器路径、Trust 与安全级别。
- `error-page-icon-1440.png`：修复后的「页面不存在」404 页面（Chrome 159、1440×900）。红色
  `.trust-icon` 不再被 `.empty-state:not([data-empty-kind]) > div` 的正文规则命中，图标字形
  与 72×72 圆底的中心同为 (719.5, 191.5)，computed `line-height:14px`、`margin-bottom:18px`
  与蓝底信任页一致；`layout.test.mjs` 已补回归断言。
- `full-run-summary.txt`：`bash tests/run-all.sh` 最终全量输出（含 cargo test、feature 16 模块、
  TTY、性能、artifact 冒烟与 `ALL LOCAL CHECKS PASSED`）。

同轮还修正了全局设置页「配置文件位置」的排版：改为复用设置页 `.settings-config-banner` /
`.settings-config-path` 样式（11px 等宽胶囊），不再使用裸 `<code>` 继承大号正文样式；
`global-settings-1440.png` 已更新，`settings-global.mjs` 已补断言。

截图由真实二进制 + headless Chrome（CDP）打开设置链接后 `Page.captureScreenshot` 生成；
未使用原型图替代实现截图。交互（链接失效、409 刷新、保存并重启）以 `tests/features/settings*.mjs`
断言与报告中的命令为准。
