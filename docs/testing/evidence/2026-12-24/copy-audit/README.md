# 文案与设置页收尾验收截图（2026-12-24）

对应 Issue #234（前置 #232、#233）。截图来自当前 `target/release/mirador` 的真实页面（1440×900）。
自动验收结果和逐项说明见 [2026-12-24 文案审计收尾报告](../../../reports/2026-12-24-copy-audit.md)，完整命令输出见 [full-run-summary.txt](full-run-summary.txt)。图库：[index.html](index.html)。

## 设置页与帮助

| 截图 | 看什么 |
|---|---|
| [40-settings-final.png](40-settings-final.png) | 设置页最终态：实例信息卡、运行状态、共享配置；运行码与 Profile 名称无底色 |
| [02-restart-hint.png](02-restart-hint.png) | 表单底部统一提示「所有设置的修改，保存后需重启 mirador 生效。」 |
| [03-help-port.png](03-help-port.png) | 监听端口 `?`：保留实际绑定、默认与建议，不再重复保存时机 |
| [04-help-trusted.png](04-help-trusted.png) | 信任根目录 `?`：保留无 CSP、脚本与全站数据的安全后果 |
| [05-help-security-level.png](05-help-security-level.png) | 安全级别 `?`：0–3 的差异与一条简短提醒 |
| [06-help-tls-cert.png](06-help-tls-cert.png) | TLS 证书 `?`：上传与手动路径的优先级只在这里说 |
| [07-help-archive-depth.png](07-help-archive-depth.png) | 压缩包嵌套深度 `?`：默认 2、最多 5、超限下载 |
| [08-help-max-preview.png](08-help-max-preview.png) | 预览上限 `?`：压缩后的 20 MB 说明 |
| [09-plugin-prettier-card.png](09-plugin-prettier-card.png) | 格式化器卡片：短描述 |
| [10-plugin-prettier-help.png](10-plugin-prettier-help.png) | Prettier `?`：「适用」保留为唯一的支持格式清单 |
| [11-plugins-group-summary.png](11-plugins-group-summary.png) | 插件与能力分组：不再重复保存时机 |
| [12-plugin-path-help.png](12-plugin-path-help.png) | 工具路径 `?`：保留回退顺序，不再重复保存时机 |
| [15-settings-link-expired.png](15-settings-link-expired.png) | 设置链接失效：统一文案并带当前运行码 |
| [17-cli-help.png](17-cli-help.png) | `mirador --help`：单条「必须大于 0」，不再重复括号解释 |
| [18-validation-zero.png](18-validation-zero.png) | 填 0 的字段错误：「压缩包最大体积必须大于 0」；边界说明集中在资源限制分组 |

## 主站与弹窗

| 截图 | 看什么 |
|---|---|
| [21-source-lite-notice.png](21-source-lite-notice.png) | 超过预览上限：统一的轻量源码提示 |
| [22-archive-depth-notice.png](22-archive-depth-notice.png) | 压缩包最大嵌套层提示：「已达到压缩包最大嵌套层数（2 层）」 |
| [23-archive-password.png](23-archive-password.png) | 加密压缩包密码提示：「密码只用于本次解锁，不会保存」 |
| [26-appearance-popover.png](26-appearance-popover.png) | 外观浮层：去掉只有一个禁用项的「风格」分组 |
| [27-format-failure-unified.png](27-format-failure-unified.png) | 格式化未完成：图标 + 主标题 + 副标题；按钮「确定」「简单格式化」 |
| [28-export-confirm-unified.png](28-export-confirm-unified.png) | 单文件 HTML 导出未内嵌：统一弹窗头部与副标题 |
| [29-export-confirm-details-unified.png](29-export-confirm-details-unified.png) | 带未内嵌明细的导出确认：统一 440px 宽 |
| [30-instance-popover-final.png](30-instance-popover-final.png) | 主站实例信息最终态：三个值文字右边缘对齐，运行码无底色，无设置命令 |
| [32-trust-body-short.png](32-trust-body-short.png) | 未信任页：正文只留「仍要打开吗？」 |
| [33-empty-shallow.png](33-empty-shallow.png) | 普通空目录：「此目录为空」+「暂无文件或子目录。」 |
| [34-empty-filtered.png](34-empty-filtered.png) | 过滤后为空：「目录内容未显示」+「暂无可显示的内容。」 |
| [35-empty-root.png](35-empty-root.png) | 根目录为空：「暂无文件或子目录。添加后刷新页面即可查看。」 |
| [36-empty-safe.png](36-empty-safe.png) | 安全模式空态：「仅显示允许访问的内容。」 |
| [37-search-empty.png](37-search-empty.png) | 搜索无结果：「请换一个更短的关键词。」 |
| [38-search-more.png](38-search-more.png) | 继续搜索：「这一轮搜索了 1 个文件…」「还有更多文件未搜索。」 |
| [39-archive-link-notice.png](39-archive-link-notice.png) | 压缩包链接提示：链接文件 / 特殊文件，去掉 Linux、tar、unzip、FIFO、宿主路径等词 |
