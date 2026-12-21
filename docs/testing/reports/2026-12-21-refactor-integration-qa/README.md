# server.rs 五刀拆分后独立集成 QA 报告（2026-12-21）

- 被测提交：`9f299fc`（#161、#168、#170–#174 全部合并后的 main）
- 固定二进制：`/tmp/mirador-qa-9f299fc-bin`（20,551,568 B，sha256 `9e90abd8…9376ce`）
- 方法：3 个独立 QA 子代理分别在 detached worktree 中，以真实 headless Chrome（Chrome 159）+ CDP `Input.*` 鼠标/键盘/输入/滚轮、真实下载与 `file://` 打开导出来做“人操作”集成回归；不只看既有 feature 断言。
- 结论：**102 个交互场景，找到 1 个可复现的既有 UI 缺陷（TOC 鼠标点击失效，已开 #183），没有发现 #161/#170–#174 拆分引入的功能回归**；未发现 P0/P1 级问题。

## 分组结果

| QA | 范围 | 场景 | 断言/结果 | 失败与疑点 | 报告 |
|---|---|---|---:|---|---|
| QA-A | home、目录/面包屑/排序/返回高亮、全站导航懒加载/深链/持久化、搜索浮层+dir 范围+光标分页、Markdown/TOC/行定位、源码 find/高亮/分块、复制 | 25 | 101 条：100 过 / 1 失败 | **BUG-01 TOC 点击**（既有，见 #183）；OBS-01 dir 范围（非 bug） | [qa-a.md](qa-a.md) |
| QA-B | HTML trusted/untrusted 第二 origin、raw/source、压缩包虚拟路径/解压、媒体、编码、响应式、TOC/主题、--safe/CSP、Trust | 33 | 203 条：202 过 / 1 失败 | **BUG-01 TOC 点击**（独立复现，同一根因）；OBS-01 压缩包页搜索 dir 被忽略；非缺陷观察若干 | [qa-b.md](qa-b.md) |
| QA-C | 设置页一次性链接/会话、插件卡片、帮助气泡、表单校验/保存/重启、实例信息、copy 反馈、导出菜单/单文件/离线包/确认弹窗 | 44 | 44/44 场景通过 | 3 项行为观察/待确认（无阻断 bug） | [qa-c.md](qa-c.md) |
| **合计** | — | **102** | QA-A/B 304 条里 302 过；QA-C 44/44 场景 | **1 个既有 UI 缺陷 + 若干观察** | — |

## 唯一确认缺陷：TOC 岛鼠标点击失效（已开 #183）

- **现象**：≥1280px 常驻 TOC 岛在长文档列表溢出时，鼠标左键点 TOC 链接不跳转（`scrollTop` 不变、active 不变）；键盘 Enter、1200 细轨浮层、1000 内联目录、回到顶部均正常。
- **根因**：`.toc-island-list` 是 flex column + overflow:auto；`pointerdown` 时既有 ripple 给链接加 `.is-rippling { overflow:hidden }`，flex 子项最小高度失效，链接高度 36→16px，后续项上移，mouseup 落到下一项，click 目标是 `<nav>` 而非链接。
- **因果验证**：`prefers-reduced-motion: reduce` 时 ripple 不挂载 → 点击正常；临时注入 `.toc-island-list .toc-link { flex: 0 0 auto; }` → 点击恢复；同链接 focus+Enter 正常。
- **既有性**：ripple 与 TOC 岛布局来自 #133 / 3.3.0；本轮 9f299fc 的五个拆分只改 `src/server*.rs` 与 code-size baseline，未改 `web/src`。
- **证据**：[S15-toc-bug.gif](qa-a-evidence/S15-toc-bug.gif)、[S15-toc-click-fail.png](qa-a-evidence/S15-toc-click-fail.png)、[qa-b-34b-toc-ripple-pressed.png](qa-b-34b-toc-ripple-pressed.png)；修复建议见 #183。

## 次要观察（不阻塞，非拆分回归）

- **OBS-01（低 UX，QA-B）**：压缩包虚拟目录页顶栏搜索会带 `dir=archives/...`，搜索页判定虚拟目录无效后回退全局结果，但地址栏仍保留该 dir；建议压缩包页不传 dir 或提示范围不适用。
- **O-01（QA-C，待产品确认）**：保存但不重启后重新生成设置链接，新设置页显示启动时生效快照旧值，banner 却显示已保存；文件已是新值。F-126 文案支持“当前生效快照”解释，记为观察。
- **O-02（QA-C，行为观察）**：拖选帮助气泡文本后宿主获焦点，鼠标移开不自动关闭；Esc/点外部关闭；纯 hover 移出正常关闭。符合 focus 可访问性设计。
- **O-03（QA-C，一致性 nit）**：非格式化器插件开关标签固定为“启用”，仅格式化器卡片显示已启用/已停用。
- 非缺陷：隐藏文件/隐藏目录行为、--safe+untrusted、第二 origin 静态镜像语义、UTF-16LE copy charset 均符合现有 ADR/测试口径。

## 方法与工具链说明

- 三轮 QA 都用独立 worktree/临时 root/临时配置，未修改 tracked 文件；场景明细含“操作→预期→实际→证据”。
- QA-A 早期 probe 曾在 CDP 合成 Escape 后卡死：headless Chrome 页面变 `visibilityState='hidden'`，IntersectionObserver 不回调、`Input.dispatchMouseEvent` 悬住；`Page.bringToFront` 可恢复。最终脚本已自动 `Page.bringToFront`，并给 goto/evaluate/waitFor/point/screenshot/CDP send 加硬超时；这不是产品 bug。
- 证据：QA-A 39 张截图 + TOC BUG GIF（`qa-a-evidence/`）；QA-B 45 张（`qa-b-*.png`）+ `qa-b-results.json`；QA-C 52 张（`qa-c/shots/`）+ 导出产物（`qa-c/evidence/`）。
