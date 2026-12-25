# main 分支整体回归验收截图（2026-12-25）

对应 Issue #236：对 **main @ 1737cf4**（已合入 #232–#234 的最终代码）做一次整体回归。自动结果和逐项说明见
[2026-12-25 main 分支整体回归验收报告](../../../reports/2026-12-25-main-regression.md)，完整命令输出见
[full-run-summary.txt](full-run-summary.txt)。所有截图来自当前 `target/release/mirador` 的真实页面（Chrome 159 headless，1440×900，除非另行注明）。

## 全站视觉巡览

[walkthrough/index.html](walkthrough/index.html) 是 34 个状态的画册（逐项检查结果在
[walkthrough/manifest.json](walkthrough/manifest.json)，命令输出在
[walkthrough/console-summary.txt](walkthrough/console-summary.txt)）：**TOTAL=34 PASS=34 FAIL=0**。
覆盖目录（浅/深/移动/排序/导航/搜索/外观浮层）、压缩包虚拟目录、Markdown 文档（浅/深/代码复制/查找/导出菜单/图片预览/大图/1200 细轨/1180 刻度/390 移动）、
搜索（结果/空态/深色）、源码（浅/深/查找/大文件分块/HTML 源码页）、受信任 HTML 原文、未信任中断页、404 与打印介质布局。
每一步同时断言无横向溢出、无坏图、字体/图标可用、无 JS/console/network 错误。

## #232–#234 关键视觉

度量原值见 [key-visuals/metrics.json](key-visuals/metrics.json)。

| 截图 | 看什么 |
|---|---|
| [key-visuals/field-help-trigger-closeup.png](key-visuals/field-help-trigger-closeup.png) | #232：设置页 `?` 触发器 22×22、50% 圆、1px solid 细边、透明底、600 12px（截图为 2 倍放大） |
| [key-visuals/field-help-trigger-state.png](key-visuals/field-help-trigger-state.png) | #232：滚动到「资源限制」字段后的完整上下文 |
| [key-visuals/field-help-panel-hover.png](key-visuals/field-help-panel-hover.png) | #232：悬停打开该字段的说明面板 |
| [key-visuals/field-help-panel-click.png](key-visuals/field-help-panel-click.png) | #232：点击固定说明面板；`aria-expanded` 状态生效 |
| [key-visuals/field-help-mobile-inline.png](key-visuals/field-help-mobile-inline.png) | #232：390 宽下点击 `?` 在字段下方内联展开，无横向溢出 |
| [key-visuals/field-help-nojs.png](key-visuals/field-help-nojs.png) | #232：无 JS 时触发器隐藏、说明文字内联显示 |
| [key-visuals/settings-page.png](key-visuals/settings-page.png) | #234：设置页字段下方无大段重复说明，说明收在 `?` 面板内 |
| [key-visuals/validation-inline-error.png](key-visuals/validation-inline-error.png) | #234 / F-132：资源限制填 `0` 时字段下就地显示「压缩包最大体积必须大于 0」，`aria-invalid=true` |
| [key-visuals/format-failure-dialog.png](key-visuals/format-failure-dialog.png) | #233：格式化失败弹窗「格式化未完成 / 格式化器没有返回结果。」，不含原始 stderr 与旧设置命令 |
| [key-visuals/long-line-soft-wrap.png](key-visuals/long-line-soft-wrap.png) | #233：3.5 MB 单行 JSON 首屏软换行可读，无横向溢出（`data-soft-wrap=1`） |
| [key-visuals/archive-notice-bubble.png](key-visuals/archive-notice-bubble.png) | #233：压缩包右上角感叹号气泡，链接/跳过提示同款；不泄露 Linux/tar/FIFO 等术语 |
| [key-visuals/archive-error-multidisk.png](key-visuals/archive-error-multidisk.png) | #233：多卷压缩包分类错误「暂不支持分卷压缩包」 |
| [key-visuals/archive-error-corrupt.png](key-visuals/archive-error-corrupt.png) | #233：损坏压缩包分类错误「压缩包已损坏或不完整」 |
| [key-visuals/archive-error-limit.png](key-visuals/archive-error-limit.png) | #233：资源限制分类错误「压缩包超出资源限制」 |

## 清理

所有截图均由临时夹具副本、随机端口与临时配置目录产生；脚本退出时已停止服务、关闭 Chrome 并删除临时目录。
