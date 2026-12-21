# Mirador 9f299fc 独立集成 QA 报告（QA-C：设置 / 插件 / 导出 / 实例）

- **执行日期**：2026-12-21（Asia/Shanghai）
- **被测提交**：`9f299fc23bedf0d9cd106cb3d9c2cf5c01b618f1`（`refactor: 拆分 server.rs——抽出 page 页面外壳与 PageHead 子域 (#174) (#180)`）
- **工作目录**：`/tmp/mirador-qa-refactor-c`（detached `9f299fc`；仅新增未跟踪的 `qa-c/` 与 `report.md`，未修改任何 tracked 文件）
- **固定被测二进制**：`/tmp/mirador-qa-9f299fc-bin`（20,551,568 bytes；SHA-256 `9e90abd8a41e28455bc65b78e214bc42d35f67c69f5f05425329b59a929376ce`）
- **交互方式**：`tests/features/harness.mjs` 启动真实二进制与 headless Chrome（Google Chrome 159.0.8154.108，Node v22.22.3，macOS 27.2.1）；鼠标/键盘通过 CDP `Input.dispatchMouseEvent` / `Input.dispatchKeyEvent` / `Input.insertText` 真实输入；单文件 HTML、离线包使用 CDP `Browser.setDownloadBehavior` 真实落盘；每个场景截图 1440×1000。
- **隔离**：临时 root（拷贝 `tests/fixtures/settings/root`、`tests/fixtures/export/root`）与临时 `MIRADOR_CONFIG_DIR`；保存/重启写入的 `settings.toml`、profile 均在临时目录内；不触碰主工作区。

## 结论

**共执行 44 个交互场景，通过 44，失败 0，疑点 0。未发现确认的功能缺陷；9f299fc 的 page 外壳拆分在设置页、插件/依赖、实例信息、导出与导航路径上未见回归。**

- 设置页一次性链接、会话失效/过期/重新生成、profile 升格、保存与保存并重启（含二次确认、弹窗内校验）全部按预期工作。
- 插件卡片/依赖展示、三条 info 帮助气泡（依赖、格式化器、导出未内嵌清单）的真实 hover→移入→拖选→复制/ Esc 行为均正常。
- 导出菜单、单文件 HTML（真实下载并 `file://` 离线打开、内嵌文档导航、代码复制反馈）、离线包（真实 ZIP 下载、解压后 `file://` 可读）、未内嵌确认弹窗/清单/复制反馈/取消与继续导出均正常。
- 记录到 3 项**行为观察/待确认疑点**（见下节，均不阻塞，且非 9f299fc 引入的回归）：O-01 保存未重启后新设置链接显示启动快照；O-02 拖选气泡文本后宿主获焦点导致移开鼠标气泡不自动关闭；O-03 非格式化器插件开关文案固定为「启用」。

## 场景汇总

| 区域 | 场景 | 数量 | 通过 | 失败 |
| --- | --- | ---: | ---: | ---: |
| 实例信息 | INST-01、INST-02、SAVE-09 | 3 | 3 | 0 |
| 设置页一次性链接 | LINK-01、LINK-02、LINK-03、LINK-04、LINK-05、LINK-06、LINK-07、LINK-08 | 8 | 8 | 0 |
| 设置页复制反馈 | C-01、SAVE-10 | 2 | 2 | 0 |
| 插件卡片 | PLG-01、PLG-02、PLG-03、PLG-06 | 4 | 4 | 0 |
| 帮助气泡 | PLG-04、PLG-05 | 2 | 2 | 0 |
| 表单校验 | F-01、F-02、F-03、F-04 | 4 | 4 | 0 |
| 设置表单保存 | SAVE-01、SAVE-02、SAVE-03、SAVE-04、SAVE-05 | 5 | 5 | 0 |
| 保存并重启 | SAVE-06、SAVE-07、SAVE-08 | 3 | 3 | 0 |
| 导出菜单 | EXP-01 | 1 | 1 | 0 |
| 单文件 HTML | EXP-02、EXP-03 | 2 | 2 | 0 |
| 离线包 | EXP-04、EXP-05 | 2 | 2 | 0 |
| 导出确认弹窗 | EXP-06、EXP-07、EXP-08、EXP-09、EXP-10、EXP-11 | 6 | 6 | 0 |
| 全站导航/页面外壳 | NAV-01、PAGE-01 | 2 | 2 | 0 |
| **合计** | — | **44** | **44** | **0** |

> 操作→预期→实际→证据的逐场景记录见下一节；原始结构化结果在 `qa-c/evidence/*.json`，日志在 `qa-c/*.log`。

## 场景明细（操作 → 预期 → 实际 → 证据）


### 1. 实例信息按钮

#### INST-01 — 首页真实点击顶栏 info 实例信息按钮

- **预期**：浮层打开并显示「临时实例」、Profile「无（仅内存配置）」、运行码；不泄露根目录/配置绝对路径
- **实际**：open=true expanded=true kind=ephemeral code=z88u9yzn pathLeak=false；text=实例信息 当前运行的 mirador 实例 类型 临时实例 Profile 无（仅内存配置） 运行码 z88u9yzn 在服务器执行 mirador settings-link z88u9yzn 生成设置页链接。
- **结果**：✅ 通过
- **证据**：[01-instance-popover-ephemeral.png](qa-c/shots/01-instance-popover-ephemeral.png)

#### INST-02 — 依次真实点击外观按钮、实例信息按钮、Esc、外部点击

- **预期**：外观浮层与实例浮层互斥；Esc 与外部点击均能关闭实例浮层
- **实际**：开外观后 instance=false; 开实例后 appearance=false instance=true; Esc 后 instance=false; 外部点击后 instance=false
- **结果**：✅ 通过
- **证据**：[02-instance-closed.png](qa-c/shots/02-instance-closed.png)

#### SAVE-09 — 重启后在普通页面真实点击实例信息按钮

- **预期**：浮层显示「持久实例」、profile 名 qa-c-profile 与运行码；不泄露根目录/配置目录；外观互斥仍正常
- **实际**：open=true kind=profile code=mhy6d8qm（当前运行码=mhy6d8qm） pathLeak=false；text=实例信息 当前运行的 mirador 实例 类型 持久实例 Profile qa-c-profile 运行码 mhy6d8qm 在服务器执行 mirador settings-link mhy6d8qm 生成设置页链接。
- **结果**：✅ 通过
- **证据**：[40-instance-popover-profile.png](qa-c/shots/40-instance-popover-profile.png)


### 2. 设置页一次性链接 / 会话 / origin 隔离

#### LINK-01 — 浏览器打开 settings-link 输出的链接

- **预期**：303 落到干净 /settings?__mirador=settings；独立设置 origin；无站点顶栏/导航/搜索；仅挂 settings 岛
- **实际**：origin=http://127.0.0.1:53304（设置 origin=http://127.0.0.1:53304） pathname=/settings search=?__mirador=settings h1=设置 islands=settings topbar=false nav=false search=false title=设置 · mirador
- **结果**：✅ 通过
- **证据**：[03-settings-landed.png](qa-c/shots/03-settings-landed.png)

#### LINK-02 — 查看临时实例设置页的配置摘要横幅

- **预期**：横幅显示「临时实例」、运行码、内存来源、plugins.toml/trust.toml；根目录只在表单只读字段出现；无 profile 目录复制口
- **实际**：banner=配置位置 实例配置 临时实例 运行码 z88u9yzn 配置来源 内存 配置文件 无 全局共享配置 插件与格式化器 /private/var/folders/yy/sm1ft6td7r1_1vb4k9phljq80000gn/T/mirador-config-LuMzEI/plugins.toml Trust 与安全级别 /private/var/folders/yy/sm1ft6td7r1_1vb4k9phljq80000gn/T/mirador-config-LuMzEI/trust.toml；banner含root=false 只读root输入框含root=true configPath复制口=false copyBtns=#settings-plugins-path,#settings-trust-path
- **结果**：✅ 通过
- **证据**：[04-settings-banner.png](qa-c/shots/04-settings-banner.png)

#### LINK-03 — 同一链接在新标签页再次打开，并刷新原标签页

- **预期**：有效期内链接可重复打开；新标签页进入设置页；刷新后原会话仍有效（非一次性消费）
- **实际**：第二标签 h1=设置 originOK=true；原标签刷新后 h1=设置 form=true
- **结果**：✅ 通过
- **证据**：[05-settings-second-tab.png](qa-c/shots/05-settings-second-tab.png)

#### LINK-04 — 浏览器打开带篡改 access 的设置链接

- **预期**：展示带样式的失效提示页（设置链接无效或已过期 + settings-link 指引），不含设置表单
- **实际**：ended=true form=false h1=设置；text=设置 设置链接无效或已过期，请重新运行 mirador settings-link z88u9yzn 生成新链接。
- **结果**：✅ 通过
- **证据**：[06-invalid-link-page.png](qa-c/shots/06-invalid-link-page.png)

#### LINK-05 — HTTP 检查主 origin、设置 origin 与无会话访问的边界

- **预期**：主 origin /settings 404；设置 origin 不暴露 root 文件；无标记设置路径 404；无 cookie 直接访问显示会话失效页 404
- **实际**：mainOrigin=404; settingsOriginRootFile=404; settingsUnmarked=404; cleanNoCookie=404 hasExpired=true hasHint=true
- **结果**：✅ 通过
- **证据**：[misc-evidence.txt](qa-c/evidence/misc-evidence.txt)

#### LINK-06 — 重新运行 mirador settings-link 生成新链接，然后打开旧链接并刷新旧设置页

- **预期**：旧链接立即失效；旧设置页会话失效并显示失效提示；新链接可进入设置页
- **实际**：新链接≠旧链接=true；旧链接 HTTP=404 hasInvalidMsg=true；刷新旧页 ended=true form=false；新链接 h1=设置 form=true
- **结果**：✅ 通过
- **证据**：[22-old-session-ended.png](qa-c/shots/22-old-session-ended.png)、[23-regenerated-link.png](qa-c/shots/23-regenerated-link.png)

#### LINK-07 — 把临时实例链接文件改为已过期（expires_unix=1），刷新设置页并打开原链接

- **预期**：已过期的链接与会话均失效：设置页显示失效提示；再打开链接显示「设置链接无效或已过期」
- **实际**：刷新设置页 ended=true form=false text=「设置 设置会话已失效或服务已重启，请重新运行 mirador settings-link <新运行码> 生成新链接。」；打开过期链接 HTTP=404 hasInvalid=true
- **结果**：✅ 通过
- **证据**：[24-expired-session.png](qa-c/shots/24-expired-session.png)

#### LINK-08 — 用不存在的运行码运行 mirador settings-link

- **预期**：命令非 0 退出并给出中文「找不到运行码」提示，不打印可用链接
- **实际**：exit=1; output=「Error: 找不到运行码为 zzzz9999 的运行中实例；可用 mirador instances 查看当前实例」
- **结果**：✅ 通过
- **证据**：[misc-evidence.txt](qa-c/evidence/misc-evidence.txt)


### 3. 设置页 copy 反馈（当前行为）

#### C-01 — 真实点击横幅 plugins.toml 的复制图标，等待提示消失

- **预期**：剪贴板得到横幅显示的路径；出现「已复制路径」toast（role=status，约 2.4s 自动消失）；按钮外观/aria-label 无「已复制」状态变化
- **实际**：剪贴板=与路径一致 path=/private/var/folders/yy/sm1ft6td7r1_1vb4k9phljq80000gn/T/mirador-config-LuMzEI/plugins.toml；toast=「已复制路径」 role=status live=polite；按钮 aria/class/html 未变=true；2.7s 后 toast 消失=true
- **结果**：✅ 通过
- **备注**：当前 copy 反馈只有 toast，无按钮内联成功态；toast 2.4s 自动移除。
- **证据**：[07-copy-toast.png](qa-c/shots/07-copy-toast.png)

#### SAVE-10 — 注入剪贴板 writeText 拒绝 + execCommand 返回 false 后，真实点击横幅复制图标

- **预期**：回退也失败时显示「复制失败」toast（当前反馈只靠 toast），页面不抛未捕获错误
- **实际**：剪贴板与回退均被拒绝后 toast=「复制失败」 role=status overrideError=「」
- **结果**：✅ 通过
- **备注**：当前失败反馈也只有 toast「复制失败」，不改变按钮状态。
- **证据**：[41-copy-failed-toast.png](qa-c/shots/41-copy-failed-toast.png)


### 4. 插件卡片、依赖与开关

#### PLG-01 — 真实点击「插件与能力」摘要展开分组

- **预期**：分组默认折叠，点击后展开；含 核心能力 7 项 / 内容与预览 8 项 / 格式化器 11 项；核心卡片只读「始终启用」无开关
- **实际**：展开前 open=false; 分组=核心能力 7 项 | 内容与预览 8 项 | 格式化器 11 项; cards=26 core=7 coreLocked=true toggles=19
- **结果**：✅ 通过
- **证据**：[10-plugins-overview.png](qa-c/shots/10-plugins-overview.png)

#### PLG-02 — 真实点击「内容与预览」插件子分组，检查依赖芯片

- **预期**：8 张扩展卡片；ext-highlight 依赖「源码查看 (ext-source)」；ext-export 依赖 Markdown 渲染 + HTML 文件处理；依赖行带 info 帮助入口
- **实际**：open=true cards=8；ext-highlight deps=「依赖 源码查看 ext-source」；ext-export deps=「依赖 Markdown 渲染 ext-markdown HTML 文件处理 ext-html」；无依赖卡片 deps 为空=true
- **结果**：✅ 通过
- **证据**：[11-plugin-deps.png](qa-c/shots/11-plugin-deps.png)

#### PLG-03 — 真实点击「格式化器」子分组，检查未探测工具的卡片状态与说明

- **预期**：未探测到的 biome 卡片显示未生效/不可用原因且可展开「可执行文件路径」；Prettier 卡片显示已生效并有说明气泡
- **实际**：open=true cards=11；biome state=未生效 alert=「找不到可执行文件 系统无法找到 biome，请检查可执行文件路径配置。」 config=「可执行文件路径 尚未配置有效的执行路径」 pathInput=true；prettier state=已生效 infoTip=处理前端、样式与配置文件；处理 JSON/JSON5/JSONC、JavaScript/JS…
- **结果**：✅ 通过
- **证据**：[12-formatter-cards.png](qa-c/shots/12-formatter-cards.png)

#### PLG-06 — 真实点击 ext-highlight 的插件开关两次

- **预期**：点击后 checkbox 取消、插件组摘要出现「已修改 1 项」；再次点击恢复并清除脏标记（当前非格式化器开关标签固定为「启用」）
- **实际**：关闭后 checked=false label=「启用」（非格式化器开关标签固定「启用」） dirty=「已修改 1 项」；恢复后 checked=true label=「启用」 dirty=「」
- **结果**：✅ 通过
- **备注**：当前行为：非格式化器插件的开关标签固定为「启用」，由滑块/checkbox 表达开关状态。
- **证据**：[15-plugin-toggle-dirty.png](qa-c/shots/15-plugin-toggle-dirty.png)


### 5. info 帮助气泡（hover / 选择复制）

#### PLG-04 — 真实 hover 依赖 info → 指针移入气泡 → 鼠标拖选文本 → Cmd+C → 读剪贴板 → 移出

- **预期**：hover 打开可选择 DOM 气泡；指针移入保持打开；可拖选全文并 Cmd+C 复制；Esc 关闭；纯 hover 移出后自动关闭（拖选后宿主获焦点时保持打开）
- **实际**：hover open=true visibility=visible opacity=1 aria=true role=tooltip；移入后仍开=true；拖选长度=57 与气泡全文一致=true；Cmd+C 剪贴板与选区一致=true；拖选后宿主获焦点=true active=「settings-help has-help-tip is-open」；焦点未移时移开鼠标仍开=true；Esc 后关闭=true；纯 hover 移出后关闭=true；选中片段=「语法高亮 依赖：源码查看 (ext-source)。依赖插件被关闭或不可用时，本插件会标记“缺少依赖”且不会激活。…」
- **结果**：✅ 通过
- **备注**：当前行为：真实拖选文本会使气泡宿主获得焦点；焦点仍在宿主时移开鼠标不自动关闭（设计上 focusin 打开、focus 在宿主内不隐藏），Esc 或点击外部后关闭；纯 hover 移出会自动关闭。
- **证据**：[13-dep-tooltip.png](qa-c/shots/13-dep-tooltip.png)

#### PLG-05 — 真实 hover Prettier 卡片 info 气泡并按下 Esc

- **预期**：气泡显示格式化器说明；Esc 仅关闭气泡，不破坏页面
- **实际**：open=true vis=visible text=「处理前端、样式与配置文件；处理 JSON/JSON5/JSONC、JavaScript/JSX、TypeScript/TSX、CSS/SCSS/Less、HTM…」；Esc 后 open=false 卡片仍在=true 分组仍展开=true
- **结果**：✅ 通过
- **证据**：[14-fmt-tooltip.png](qa-c/shots/14-fmt-tooltip.png)


### 6. 设置表单前端校验

#### F-01 — 展开服务组；清空端口并失焦，再真实键入 99999 失焦，然后点击「保存」

- **预期**：空值报「监听端口不能为空」，越界报「监听端口必须是 0–65535 的整数」；无效提交不打开弹窗、聚焦并定位到首个错误字段
- **实际**：清空后=「监听端口不能为空」aria-invalid=true；99999 后=「监听端口必须是 0–65535 的整数」；点保存后 err=「监听端口必须是 0–65535 的整数」 active=port 弹窗=false 字段在视口=true；恢复后 err=「」 hidden=true
- **结果**：✅ 通过
- **证据**：[16-port-error.png](qa-c/shots/16-port-error.png)、[17-port-error-save-blocked.png](qa-c/shots/17-port-error-save-blocked.png)

#### F-02 — 展开内容与预览组；检查大小字段为数值+单位；真实键入 25Msdhjsad 失焦，再输入 1 并切换单位为 KB（headless 原生下拉用 DOM change）

- **预期**：大小字段拆为数值输入+B/K/M/G 单位；非法文本失焦显示「预览上限必须是 0 或正整数」；合法输入后 hidden max_preview 同步为 1K，摘要出现「已修改 1 项」
- **实际**：结构：type=text inputmode=numeric units=B,K,M,G hidden=true；非法=「预览上限必须是 0 或正整数」 invalid=true；输入 1 后 active=max_preview_unit unit=M；DOM change 回退 后 unit=K hidden=1K；dirty=「已修改 1 项」
- **结果**：✅ 通过
- **备注**：单位切换方式：DOM change 回退
- **证据**：[18-size-error.png](qa-c/shots/18-size-error.png)、[19-size-valid.png](qa-c/shots/19-size-valid.png)

#### F-03 — 把设置页端口填成当前监听端口并失焦，然后点击「保存」，再清空设置页端口

- **预期**：失焦时交叉冲突不报；提交时整体校验报「设置页端口不能与监听端口相同」并聚焦该字段、不打开弹窗；清空后错误清除
- **实际**：失焦时=「」；点保存后=「设置页端口不能与监听端口相同」 active=settings_port 弹窗=false 字段在视口=true；清空后=「」 hidden=true invalid=false
- **结果**：✅ 通过
- **证据**：[20-port-conflict.png](qa-c/shots/20-port-conflict.png)

#### F-04 — 展开 TLS 与诊断组；填入相对证书路径并失焦，再清空；检查未配置 TLS 时无移除勾选

- **预期**：相对路径报「TLS 路径必须是服务器上的绝对路径」；清空后错误消失；HTTP 状态无 tls_clear
- **实际**：初始 tls_clear=false 当前监听提示=「当前监听：HTTP。未配置 TLS。」；相对路径=「TLS 路径必须是服务器上的绝对路径」 invalid=true；清空后=「」 hidden=true
- **结果**：✅ 通过
- **证据**：[21-tls-path-error.png](qa-c/shots/21-tls-path-error.png)


### 7. 保存 / Profile 命名 / 二次确认 / 升格

#### SAVE-01 — 展开内容与预览，真实输入预览上限 1 并切换单位为 KB（headless 原生下拉用 DOM change），真实点击「保存」

- **预期**：摘要出现「已修改 1 项」；合法提交在临时实例上打开「保存为持久 Profile」对话框，焦点在 profile 输入框，尚未发保存请求
- **实际**：表单 value=1 unit=K hidden=1K dirty=「已修改 1 项」；弹窗 open=true title=「保存为持久 Profile」 确认按钮=「创建并保存」 focused=settings-profile-input :modal=true；尚未创建 instances=true
- **结果**：✅ 通过
- **备注**：数值输入为真实键盘；单位下拉因 headless CDP 无法操作，用 DOM change 提交（见报告「限制」）。
- **证据**：[30-profile-dialog.png](qa-c/shots/30-profile-dialog.png)

#### SAVE-02 — 在 Profile 弹窗内真实输入非法名称 bad/name 并点击「创建并保存」，再输入 qa-c-profile 并确认

- **预期**：非法名称错误显示在弹窗内部、弹窗不关闭、不落盘；合法名称后进入加宽二次确认弹窗，且只列有改动的 1 项最终值
- **实际**：非法名：open=true err=「profile 名称只能包含字母、数字、'-'、'_'、'.'」 弹窗内=true focused=settings-profile-input 页外错误=false 未落盘=true；合法名清错=true；确认弹窗 open=true title=「确认保存设置」 desc=「共 1 项配置将写入 Profile，确认后立即保存。」 groups=内容与预览:1 项 items=["预览上限（max-preview）1 KB"] 确认按钮=「确认保存」 profile弹窗仍开=false
- **结果**：✅ 通过
- **证据**：[31-profile-name-error.png](qa-c/shots/31-profile-name-error.png)、[32-confirm-save-dialog.png](qa-c/shots/32-confirm-save-dialog.png)

#### SAVE-03 — 在二次确认弹窗点击「取消」

- **预期**：弹窗关闭；配置不落盘、无已保存提示、页面仍保持修改后的脏状态和干净的 URL
- **实际**：confirmOpen=false saved=false dirty=「已修改 1 项」 值=1K search=?__mirador=settings；未创建 profile 目录=true
- **结果**：✅ 通过
- **证据**：[33-confirm-cancelled.png](qa-c/shots/33-confirm-cancelled.png)

#### SAVE-04 — 再次点击「保存」（Profile 名已确认）→ 确认弹窗 → 点击「确认保存」

- **预期**：服务器 303 回干净设置页并显示「设置已保存，尚未重启」；settings.toml 落盘在临时配置目录的 instances/qa-c-profile；横幅升格为共享 profile；会话保持；重启前运行行为不变
- **实际**：saved=「设置已保存，尚未重启；点击“保存并重启”后生效。」 search=?__mirador=settings banner.profile=true banner.savedConfig=true 值=1K profile弹窗仍在DOM=false；record.kind=profile configId=qa-c-profile；settings.toml存在=true 含max_preview 1K=true；重启前 small.txt 仍非轻量=true；instances CLI 含profile=true
- **结果**：✅ 通过
- **备注**：profile 名称已在同一页面确认过一次，因此再次保存时跳过 profile 命名弹窗，直接进入确认弹窗（当前行为）。
- **证据**：[34-saved-notice.png](qa-c/shots/34-saved-notice.png)

#### SAVE-05 — 保存后刷新设置页

- **预期**：「已保存，尚未重启」一次性提示消失；值 1 KB 保留；横幅保持共享 profile；不再出现临时实例 profile 弹窗元素
- **实际**：savedNotice=false 值=1K export_pages=200 bannerProfile=true 临时profile弹窗=false
- **结果**：✅ 通过
- **证据**：[35-reloaded-saved.png](qa-c/shots/35-reloaded-saved.png)


### 8. 保存并重启（确认弹窗 → 会话失效 → 重启生效）

#### SAVE-06 — 展开导出组，把导出最大页数 200 改 150；真实点击「保存并重启」→ 查看确认弹窗 → 点击「取消」

- **预期**：确认弹窗按钮为「确认保存并重启」，仅列「导出」组 1 项（导出最大页数 150）；取消不发重启请求、配置未落盘 150
- **实际**：dirty=「已修改 1 项」 弹窗标题=「确认保存设置」 desc=「共 1 项配置将写入 Profile，确认后立即保存。」 按钮=「确认保存并重启」 groups=导出:1 项 items=["导出最大页数150"]；取消后 confirmOpen=false form=true pages=150 dirty=「已修改 1 项」；未写入150=true 服务仍在线=true
- **结果**：✅ 通过
- **证据**：[36-restart-confirm.png](qa-c/shots/36-restart-confirm.png)

#### SAVE-07 — 再次点击「保存并重启」→ 点击「确认保存并重启」

- **预期**：页面落到「设置会话已失效或服务已重启」提示页；主服务在同一地址重启并恢复响应；运行码/进程更新
- **实际**：确认后 ended=true .settings-ended-message=true form=false href=http://127.0.0.1:54148/settings?__mirador=settings text=「设置 设置会话已失效或服务已重启，请重新运行 mirador settings-link <新运行码> 生成新链接。」；主服务恢复=true；运行码 mjc9dn29→mhy6d8qm（变化=true） kind=profile；旧 cleanURL 无会话状态=-1
- **结果**：✅ 通过
- **备注**：oldCookie length=102
- **证据**：[37-session-ended.png](qa-c/shots/37-session-ended.png)

#### SAVE-08 — 重启后用旧链接打开、用旧会话 Cookie 访问，再生成新链接打开设置页并验证 /small.txt 行为

- **预期**：旧链接 404 失效；旧 Cookie 访问 404 失效；新链接设置页显示 1 KB 与 150；重启后 /small.txt 进入轻量源码（data-source-lite=1），/doc.md 正常
- **实际**：旧链接=404 旧Cookie=404；新链接 h1=设置 值=1K pages=150 bannerProfile=true；small.txt 200=200 data-source-lite=true DOM wrapLite=1 bodyLite=1 islands=appearance nav search islandhead more totop scrollbar filetools；doc.md=200
- **结果**：✅ 通过
- **证据**：[38-after-restart-settings.png](qa-c/shots/38-after-restart-settings.png)、[39-restart-applied-lite.png](qa-c/shots/39-restart-applied-lite.png)


### 9. 导出菜单

#### EXP-01 — 在 /doc.md 真实点击导出 HTML 按钮，键盘 ArrowDown、Esc，再点外部关闭

- **预期**：菜单显示单文件 HTML 与离线包（含说明）；打开后焦点在首项，ArrowDown 到离线包，Esc 关闭并还焦点，外部点击关闭；页面外壳/导出操作正常
- **实际**：shell: title=「doc.md · mirador」 topbar=「doc.md」 crumb=true islandHead=true h1=「Export Doc」 buttons=true,true,true；menu items=export-single:单文件 HTML:当前文档与图片，导出为单个 HTML 文件 | export-offline:离线包:当前文档和可达资源，打包为 ZIP 文件；openFocus=export-single；ArrowDown→export-offline；Esc后 hidden=true focus=export-html；外部点击 hidden=true
- **结果**：✅ 通过
- **证据**：[50-export-menu.png](qa-c/shots/50-export-menu.png)


### 10. 单文件 HTML 导出

#### EXP-02 — 真实点击导出菜单 → 单文件 HTML，等待浏览器下载完成并检查文件

- **预期**：下载得到 doc.html；自包含：doctype、图片/font data URI、链接文档内嵌、运行时脚本；无 /_assets 外链与导出失败 toast
- **实际**：文件=doc.html (144120 bytes) 自包含检查={"name":true,"size":true,"doctype":true,"title":true,"png":true,"svg":true,"fonts":true,"guide":true,"runtime":true,"noAssets":true,"noJsCopy":true}；toast=「」 menuHidden=true
- **结果**：✅ 通过
- **证据**：[51-single-export-done.png](qa-c/shots/51-single-export-done.png)、[export-doc.html](qa-c/evidence/export-doc.html)

#### EXP-03 — 用浏览器 file:// 打开导出的 doc.html；真实点击 Guide 内嵌链接；真实点击代码块复制按钮

- **预期**：离线可读 Export Doc；点击 Guide 切到 Guide 页；代码复制按钮文字变「已复制」并恢复（当前 copy 反馈）
- **实际**：离线打开 origin=file:// h1=「Export Doc」 Guide href=「#p2」；复制按钮初始=「复制」 点击后=「已复制」 1.4s 后=「复制」；点击 Guide 后 hash=#p2 h1=「Guide」
- **结果**：✅ 通过
- **证据**：[52-exported-html-offline.png](qa-c/shots/52-exported-html-offline.png)、[53-exported-guide.png](qa-c/shots/53-exported-guide.png)、[54-exported-code-copy.png](qa-c/shots/54-exported-code-copy.png)


### 11. 离线包导出

#### EXP-04 — 回到 /doc.md，真实点击导出菜单 → 离线包，等待 ZIP 下载并检查包内容

- **预期**：下载得到 ZIP；包含 index.html、guide.md.html、_mirador 离线资产、图片；index.html 含当前主题、导出正文与改写后的链接
- **实际**：zip=doc.zip 439354 bytes magic=PK；条目含 index.html=true guide.md.html=true _mirador/=true；index 含 Export Doc=true 改写链接=true 主题色板=true；toast=「」
- **结果**：✅ 通过
- **证据**：[55-offline-export-done.png](qa-c/shots/55-offline-export-done.png)、[export-offline.zip](qa-c/evidence/export-offline.zip)

#### EXP-05 — 解压离线包后用 file:// 打开 index.html，真实点击 Guide 链接

- **预期**：离线包在无服务器环境下显示 Export Doc；点击链接进入 Guide 页
- **实际**：unzip=0；离线打开 origin=file:// h1=「Export Doc」 article=true；点击 Guide 后 url=guide.md.html h1=「Guide」
- **结果**：✅ 通过
- **证据**：[56-offline-package-index.png](qa-c/shots/56-offline-package-index.png)、[57-offline-package-guide.png](qa-c/shots/57-offline-package-guide.png)


### 12. 未内嵌确认弹窗（清单 / 反馈 / 取消 / 继续）

#### EXP-06 — 打开 /missing-links.md，真实点击导出菜单 → 单文件 HTML，等待「部分内容未内嵌」弹窗

- **预期**：先弹窗后下载；标题/说明/未内嵌清单完整（2 篇链接文档、缺失路径、HTTP 404）；焦点默认在取消；弹窗无障碍属性正确
- **实际**：title=「部分内容未内嵌」 message=「检测到有 2 篇链接文档未内嵌。继续导出会保留原地址，离线打开会缺失；建议改用导出离线包。仍要继续导出单文件 HTML 吗？」 groups=[{"title":"文档不存在或已移动（2）","hasInfo":true,"hint":""}] paths=["/missing-a.md","/missing-b.md"] 含HTTP404(textContent)=true innerText含HTTP404=false；focus=export-confirm-cancel role=dialog modal=true inViewport=true；弹窗前下载数=3 弹窗后=3
- **结果**：✅ 通过
- **证据**：[58-export-confirm-dialog.png](qa-c/shots/58-export-confirm-dialog.png)

#### EXP-07 — 在确认弹窗真实 hover 未内嵌清单 info → 指针移入气泡 → 拖选 → Cmd+C → Esc

- **预期**：气泡显示原因/建议/诊断信息；可拖选复制；Esc 只关气泡，弹窗保持打开
- **实际**：hover open=true vis=visible role=tooltip；text=「原因：导出时需要读取该链接指向的文档，但服务器上没有找到它。该情况与导出设置无关。 建议：请检查文档中的链接是否正确。如果这是站点内容问题，可反馈给文档维护者或站点管理员。 诊断信息：HTTP 404…」；移入仍开=true；拖选 len=100 与气泡一致=true；Cmd+C 剪贴板一致=true；Esc后 tipOpen=false 弹窗仍在=true
- **结果**：✅ 通过
- **证据**：[59-export-confirm-tooltip.png](qa-c/shots/59-export-confirm-tooltip.png)

#### EXP-08 — 真实点击「复制反馈信息」按钮

- **预期**：剪贴板得到完整反馈文本；出现「已复制反馈信息」toast 且层级高于弹窗遮罩
- **实际**：toast=「已复制反馈信息」 role=status z=130 overlayZ=120；剪贴板文本 270 chars 检查={"header":true,"source":true,"cause":true,"advice":true,"diag":true,"path":true,"summary":true,"settings":true}；片段=「单文件 HTML 导出未内嵌内容反馈 来源页面：http://127.0.0.1:55927/missing-links.md 【文档不存在或已移动】 原因：导出时需要读取该链接指向的文档，但服务器上没有找到它。该情况与导出设置无关。 建议…」
- **结果**：✅ 通过
- **备注**：完整反馈文本见 qa-c/evidence/export-feedback.txt
- **证据**：[60-export-confirm-copy-toast.png](qa-c/shots/60-export-confirm-copy-toast.png)、[export-feedback.txt](qa-c/evidence/export-feedback.txt)

#### EXP-09 — 在确认弹窗按 Esc

- **预期**：弹窗关闭且不产生下载；导出按钮恢复可用（取消不发导出请求）
- **实际**：Esc 后弹窗关闭=true dialog=false overlay=false；下载文件数 3→3；export-html disabled=false
- **结果**：✅ 通过
- **证据**：[61-export-confirm-cancelled.png](qa-c/shots/61-export-confirm-cancelled.png)

#### EXP-10 — 重新打开确认弹窗并真实点击「继续导出」，等待下载

- **预期**：弹窗关闭并下载 missing-links.html；导出 HTML 保留原链接地址（未内嵌），无失败 toast
- **实际**：弹窗焦点=export-confirm-cancel；下载=missing-links.html (144382 bytes)；dialog=false toast=「」 htmlDisabled=false；检查={"focus":true,"dialogClosed":true,"noToast":true,"buttonEnabled":true,"fileName":true,"doctype":true,"missingA":true,"missingB":true,"labelA":true}
- **结果**：✅ 通过
- **证据**：[62-export-confirm-continued.png](qa-c/shots/62-export-confirm-continued.png)

#### EXP-11 — 再次打开确认弹窗并点击「取消」按钮

- **预期**：弹窗关闭、不新增下载、导出按钮恢复可用
- **实际**：取消后下载文件数 4→4；overlay=false export-html disabled=false
- **结果**：✅ 通过
- **证据**：[misc-evidence.txt](qa-c/evidence/misc-evidence.txt)


### 13. 全站导航与页面外壳（page/nav 拆分回归）

#### NAV-01 — 在 /doc.md 真实点击全站导航按钮，展开 sub 目录，再点击关闭

- **预期**：导航浮层打开并加载树（doc.md、guide.md、sub）；点击 sub 展开加载 child.md；关闭按钮收起浮层
- **实际**：浮层 aria-hidden=false expanded=true rows=["assets","sub","anim.gif","doc.md","guide.md","image-only.md","media.md","missing-links.md","page.html","photo.jpg","pic.png","raw.md","vector.svg"]；sub 展开=true childLoaded=true rows=["assets","sub","child.md","inner.md","anim.gif","doc.md","guide.md","image-only.md","media.md","missing-links.md","page.html","photo.jpg","pic.png","raw.md","vector.svg"]；关闭后 aria-hidden=true expanded=false
- **结果**：✅ 通过
- **证据**：[63-nav-open.png](qa-c/shots/63-nav-open.png)、[64-nav-sub.png](qa-c/shots/64-nav-sub.png)

#### PAGE-01 — 访问不存在的路径，检查 404 页面外壳

- **预期**：404 页面渲染统一外壳（顶栏、实例信息按钮、内容卡、h1「页面不存在」、返回首页按钮）
- **实际**：h1=「页面不存在」 title=「页面不存在 · mirador」 topbar=true instanceBtn=true card=true homeLink=/；text=「页面不存在 这个文件不存在，或已被移动 返回首页 ↑」
- **结果**：✅ 通过
- **证据**：[65-404-page.png](qa-c/shots/65-404-page.png)

## Bug 记录：未发现已确认产品 bug（0 个）

44 个场景全部通过；未发现功能错误、崩溃或 JS 异常。下面只列出 3 项**行为观察/待确认疑点**（均不阻塞，且不属于 9f299fc 引入的回归）。

## 行为观察 / 待确认疑点（非阻塞，无已确认产品 bug）

### O-01（P3 · 疑点，需产品确认）保存（不重启）后重新生成设置链接，新设置页显示“启动时生效快照”旧值，而 settings.toml 已保存新值

- **复现**（`qa-c/observe-newlink.mjs`）：
  1. 启动临时实例设置页，把「预览上限」从 20 MB 改为 1 KB，真实点击「保存」；填写 profile `qa-c-obs` 并确认。当前设置页显示 `1 KB` 与「设置已保存，尚未重启」，`instances/qa-c-obs/settings.toml` 写入 `max_preview = "1K"`。
  2. 不重启，运行 `mirador settings-link <运行码>` 生成新链接，在浏览器打开。
  3. 新设置页表单显示 `20 MB`（启动时生效快照），而横幅仍显示「配置文件 settings.toml 已保存」；同会话重新加载仍是 `1 KB`。
- **期望/实际**：期望新设置页至少清楚区分“当前生效值（20 MB）”与“已保存值（1 KB）”；实际显示出旧生效值，横幅同时标「已保存」，易被误读为保存未生效。
- **现状依据**：F-126 写“设置页读取运行记录的当前生效配置快照”“保存只落盘并更新设置页展示快照”，横幅脚注也写“各实例使用启动时的配置快照，修改后重启生效”；因此**可能是按既有设计工作**，不把它计为已确认缺陷。
- **严重度**：P3（建议/文案澄清）；非 9f299fc 拆分引入。
- **证据**：[70-observation-newlink.png](qa-c/shots/70-observation-newlink.png)、[71-observation-newlink-expanded.png](qa-c/shots/71-observation-newlink-expanded.png)、[observation-newlink.json](qa-c/evidence/observation-newlink.json)；`qa-c/observe-newlink.mjs` 输出：同会话 `1 KB` + saved notice；新链接 `20 MB` + banner「settings.toml 已保存」；`settings.toml` 含 `max_preview = "1K"`。

### O-02（行为观察，不阻塞）拖选帮助气泡文本后，移开鼠标气泡不自动关闭（宿主仍持有焦点）

- **复现**（PLG-04 / EXP-07）：真实 hover 设置页依赖 info 气泡 → 指针移入气泡 → 按住鼠标拖选全文（此时宿主 `<span tabindex="0">` 获得焦点）→ 把鼠标移到远处。
- **实际**：气泡保持打开；按 `Esc` 后关闭，或点击外部后关闭。若仅 hover 而未拖选，鼠标移出后约 160ms 自动关闭。导出确认弹窗中的 info 气泡同样如此（Esc 只关气泡不关弹窗）。
- **判断**：`help-tip` 设计为 `focusin` 打开、焦点在宿主内不自动隐藏，属于可访问性行为；非回归、不判 bug。
- **证据**：PLG-04 行 actual / note；`qa-c/shots/13-dep-tooltip.png`。

### O-03（一致性观察，不阻塞）非格式化器插件开关标签固定为「启用」

- **复现**（PLG-06）：真实点击 `ext-highlight` 插件开关关闭，checkbox 变未选中，但开关文字仍为「启用」；格式化器卡片（如 Prettier）则显示「已启用/已停用」。
- **判断**：当前代码对非格式化器扩展固定显示「启用」，状态由滑块/checkbox 表达；不影响功能，仅文案一致性 Nit。

## 未覆盖 / 限制

- 未覆盖 TLS 证书/私钥完整流程、HTTPS 重启、`--safe` 下离线包禁用、跨实例插件版本冲突与多实例并发（这些属于设置/插件测试的其他范围，不在 task-13 指定交互清单内）。PDF 打印按钮只确认存在，未调用系统打印。
- 环境为 mac 本机 + Chrome 159 headless；未做移动端视口验收（本轮聚焦设置/导出/实例交互，布局另有覆盖）。
- **QA 工具限制（非产品问题）**：
  1. **原生 `<select>`**：headless CDP 下真实点击 select 会打开原生下拉并阻塞 CDP 调用（`probe4` 挂起，已清理），聚焦后 ArrowUp/Enter/字母键也无法改值。因此设置表单的单位切换（`max_preview_unit`）用“DOM 设置 value + 派发 change 事件”完成（`F-02`、`SAVE-01` 中已记录）；所有文本/数字输入、按钮点击、开关点击、鼠标 hover/拖选、复制快捷键均为真实 CDP 输入。该限制不影响“数值输入校验/保存/重启”的验收结论。
  2. **Chrome 辅助进程**：第一次 `settings-read` 运行完成后 Node 因 Chrome crashpad/GoogleUpdater 子进程继承 stderr 管道而无法退出（逻辑已跑完并写出 JSON）；之后在脚本 `finally` 清理完成后显式 `process.exit(...)`，不改验收语义。相关属于本次运行的孤儿进程已清理。
  3. 同机并行有其它 QA agent 的 Chrome/服务在运行；未误杀他人进程。时间敏感按钮使用 `waitFor` 轮询，未见计时抖动导致的误判。

## 复现脚本与证据文件

- 场景脚本：`qa-c/settings-read.mjs`（21 场景）、`qa-c/settings-save.mjs`（10 场景）、`qa-c/export-ui.mjs`（13 场景）、`qa-c/observe-newlink.mjs`（O-01 观察）。
- 共用 CDP 输入/截图/记录：`qa-c/lib.mjs`；报告生成：`qa-c/make-report.mjs`。
- 结构化结果：`qa-c/evidence/settings-read.json`、`qa-c/evidence/settings-save.json`、`qa-c/evidence/export-ui.json`、`qa-c/evidence/observation-newlink.json`。
- 运行日志：`qa-c/settings-read.log`、`qa-c/settings-save.log`、`qa-c/export-ui.log`。
- 导出产物证据：`qa-c/evidence/export-doc.html`、`qa-c/evidence/export-offline.zip`、`qa-c/evidence/export-feedback.txt`、`qa-c/evidence/export-ui-notes.txt`、`qa-c/evidence/settings-*-notes.txt`。
- 截图/观察图：`qa-c/shots/`（52 张，命名与场景对应）。

复跑方式：

```bash
cd /tmp/mirador-qa-refactor-c
export MIRADOR_BIN=/tmp/mirador-qa-9f299fc-bin
node qa-c/settings-read.mjs
node qa-c/settings-save.mjs
node qa-c/export-ui.mjs
node qa-c/observe-newlink.mjs
```

## 清理与状态

- 每个脚本的 `finally` 均调用 `await browser.close()`、`await server.stop()`，并删除临时 root、临时配置目录与下载目录；`observe-newlink.mjs` 同样清理。
- 复查：无 `mirador-qa-c-*` 临时目录、无 `qa-c` 根/配置/Chrome profile 残留；无 QA-C 的 `mirador` 服务或 headless Chrome 进程残留（同机仍在运行的 `qa-a`/`qa-b` Chrome、`/tmp/mirador-qa-a-root` 服务等属于其他 agent，未触碰）。
- `git status --short`：仅 `?? qa-c/`（新增本 QA 证据与脚本）与既有 `?? web/node_modules`；`git diff` 为空，未改 tracked 文件；未 push / 未建 PR。

---

_本报告由 QA-C（独立回归）生成；场景判定来自真实浏览器交互与实际落盘/HTTP 结果。_
