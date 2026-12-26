# 设置开关与加载场景白名单验收证据（2026-12-26）

- `instance-content-switches-1440.png`：实例设置页展开「内容与预览」；Chrome 159、1440×1050，
  19 个 `.plugin-toggle`，无可见 `启用/未启用` 文本标签、无格式化器状态标签。
- `instance-formatter-switches-1440.png`：同一设置页展开「格式化器」，卡片只保留名称、说明、
  `?` 帮助和开关；不显示「已生效 / 未生效 / 已禁用」。
- `instance-formatter-missing-reason-1440.png`：空 `PATH` 且配置的 biome 路径不存在时，开关仍开启，
  卡片下方的「找不到可执行文件 / 系统无法找到 biome，请检查可执行文件路径配置。」仍在；没有状态标签。
- `global-trust-help-1440.png`：全局设置页「Trust 与安全级别」打开「信任当前根目录」说明，
  显示主站点同源执行脚本、可读取全站数据的警告（F-07）。
- `no-toc-main-fills-1440.png`：无 TOC 文档页在 1440×900 下主岛撑满高度（shell 与卡片同为 776px，
  `toc-rail` 为 `display: none`，网格只有一行）。根因是 `hidden` 属性被作者样式
  `display: block` 覆盖；修复为基础 CSS 的 `[hidden] { display: none !important; }`。
- `direct-download-no-loading.gif`：布局夹具主页点击 `unknown.junk` 的真实 CDP 点击后，
  在 0 / 60 / 130 / 220 / 360 / 560 ms 截图；页面停在 `/`，192px 延迟后没有出现加载遮罩。
  为便于观看，帧底部叠加快照时刻说明、行外加红框；页面内容未改动。
- `direct-download-trace.json`：对应帧时间和事件记录：`loadingEvents: []`，点击后
  `path: "/"`、`overlay: false`，`unknown.junk` 链接无场景标记，`doc.md` 链接为 `preview`。
- `full-run-summary.txt`：最终 `bash tests/run-all.sh`（exit 0）关键结果；
  cargo test 401 项、feature 16 模块 2229 项、TTY 11 项、性能 4 项、artifact 7 项全通过。

截图由真实二进制 + headless Chrome 159（CDP）打开对应设置链接后截取；设置页两个截图直接取自
`tests/fixtures/settings/root` 的运行单元，缺工具截图使用空 `PATH` + 不存在路径配置的临时运行单元。
