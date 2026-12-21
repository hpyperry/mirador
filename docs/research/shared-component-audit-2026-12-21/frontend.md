# web/src 重复 UI 实现只读审计（task-14）

- Worktree：`/tmp/mirador-audit-front`，detached HEAD `9f299fc23bedf0d9cd106cb3d9c2cf5c01b618f1`
- 日期：2026-12-21
- 范围：`web/src/**`（32 个文件，13,564 行）；与前端共享契约直接耦合的 Rust 模板（`src/server/page.rs`、`src/server/settings_ui.rs`、`src/server/search.rs`、`src/server/browse.rs`、`src/offline.rs`）只做对照引用
- 约束：只读。**未改任何 tracked 文件、未改代码、未 push**；只新增本文件 `report.md`（untracked）
- 排除：正在进行中的 copy feedback（`copyText` / `showToast` / 复制按钮状态）不列为候选，只在「冲突热区」标注
- 方法：全量 grep 计数 → 逐文件阅读 → `app.css` 选择器重复粗算（脚本见附录）

---

## 0. 结论速览

| 优先级 | 候选 | 重复证据（计数） | 建议共享落点 | 预估 | 风险 |
|---|---|---|---|---|---|
| **P1** | 主题 / 色板 manifest 单源 | 6 个色板 id 在 **7 处**硬编码（TS ×2、Rust ×3、CSS token + swatch）；两份内联启动脚本的 whitelist 已不一致 | `src/theme.rs` + `web/src/theme.ts` + `<html data-palettes>` | S（0.5–1 人日） | 低 |
| **P1** | Escape / 外部点击 layer 栈 | **12** 个 Escape handler / 10 个文件；**7** 处 document click dismiss；**8** 处 `stopPropagation`；capture 级仅 2 个弹层；多层同时打开在代码上可复现 | 新 `web/src/ui/layers.ts` | M（1–1.5 人日） | 中 |
| **P1** | Dialog / 确认框 / focus trap | **3** 套 dialog lifecycle + `window.confirm` + zip overlay；`showModal` 12 处；`aria-modal` 仅 1 处；手动 Tab trap 仅 1 处（151 行函数） | 新 `web/src/ui/modal.ts` | M–L（1.5–2.5 人日） | 中高 |
| **P2** | Popover / menu 控制器 | **5** 套 open/close/ARIA；`aria-expanded` 15 处 / 8 文件；`islandhead`、`dirrows`、`more` 三个岛写同一批 `.more-menu` 状态 | 新 `web/src/ui/popover.ts` | M–L（1.5–2.5 人日） | 中高 |
| **P2** | Tooltip 收口 | 3 套机制：`[data-tip]` CSS 组重复 **3 轮**；2 个近乎相同的长提示 `::after`；DOM `.help-tip`；另有 4 处 `title` | `web/src/help-tip.ts` + `app.css` 单块 | S–M（0.5–1 人日） | 低中 |
| **P2** | content scroller / 滚动条 | `getComputedStyle(...).overflowY === 'auto'` **5 处**重复；`clamp` **3 份**；rail 拖拽/滚轮/淡出逻辑 ~70 行双份 | 新 `web/src/ui/scroller.ts`（rail 另议） | S–M（0.5–1 人日） | 中 |
| **P2** | fetch 超时统一用现有 `abortAfter` | 已有 helper，`nav`/`format`/`dirzip` 仍各写一套 `AbortController + setTimeout` | 直接用 `utils.ts::abortAfter`，无需新模块 | S（0.25 人日） | 低 |
| **P3** | localStorage / prefs | `readPref/savePref` 只服务 appearance；nav 自己 JSON 读写；return-position 自己 sessionStorage；另有 2 份 Rust 内联 localStorage 脚本 | `web/src/storage.ts`（或扩展 utils） | S | 低 |
| **P3** | 图标映射 / inline SVG | 服务端 40 个别名 vs 客户端 19 个，仅 6 个同名；同一 glyph 别名分叉（`close`/`x`）；CSS 子集表 + 生成脚本第三份清单；export 内联 SVG 为独立运行时 | 清单校验 / 生成；不合并运行时 | S | 低 |
| **P3** | 搜索表单 / 文本高亮 | 2 套 Rust 表单构造；客户端 1 个搜索岛；搜索高亮（`markNode`）与页内查找（`foldWithOffsets`）各一套 | 可选 Rust 表单 helper；高亮器暂不合并 | S | 低中 |
| **P3** | 计时器 / 瞬态反馈 | `setTimeout` **41** / `clearTimeout` **31**；同类「闪一下再复原」7 处；`prefersReducedMotion()` helper 已导出却没人用 | 仅做局部小 helper，不做全局 timer manager | S | 低 |
| **P3** | `app.css` 四层叠写（独立 CSS 债） | 30 个顶层 selector 定义 ≥3 次；`.more-panel` 31 行、`.appearance-opt` 21 行、`.export-choice` 19 行… | **单独 CSS 任务，不搭车** | L | 中高 |
| — | **toast** | 已统一：`utils.ts:61-71` 唯一实现，8 个调用点遍布 4 个岛 | 不需要再抽；不要动签名 | — | — |
| — | **tabs / segmented** | 本 commit **不存在**：`segmented` / `role="tab"` / `aria-selected` / `data-tab` grep 全仓 0 命中 | 不为不存在的组件预建抽象 | — | — |

**建议先做**：P1-1 主题 manifest（最小、最便宜的漂移修复）→ P1-2 layer 栈（收益面最广，是后续 popover/modal 的地基）→ P1-3 modal（a11y 缺口最大）。详细批次见 §5。

---

## 1. P1 候选

### P1-1 主题 / 色板：同一份 6 色板清单被硬编码 7 次

**现状与重复证据**

| 位置 | 内容 | 关键行 |
|---|---|---|
| `web/src/islands/appearance.ts` | `type Palette` 联合类型、`palettes` 数组、中文 `paletteLabels`、读取校验、`aria-checked` 同步 | `4-14`（清单/标签）、`23-31`（读+校验）、`68-79`、`106-130` |
| `web/src/islands/export.ts` | `resolvedPalette()` 再写一遍 6 个 id 的白名单；`resolvedTheme()` 另写主题解析 | `641-645`、`634-639`、`1579` |
| `src/server/page.rs` | 主页面内联启动脚本 whitelist：`fog`、`moss`、`clay`、`dusk`、`rose`（**缺 `tide`**，靠 else 兜底）；随后渲染 6 个 `data-palette-opt` 按钮和中文 label | `877-882`、`910-915` |
| `src/server/settings_ui.rs` | 设置页内联启动脚本 whitelist：**6 个 id（含 tide）** | `2257-2262` |
| `src/offline.rs` | 离线包 palette 归一化白名单 6 个 id | `1195-1198` |
| `web/src/styles/app.css` | `:root` = **fog** 浅色 + 默认深色；其余 5 个色板各有 1 个浅色块 + 2 个深色块（**fog 没有独立 `html[data-palette]` 块**，靠 `:root` 兜底）；6 个 swatch 规则 | `:root` `48-199`；`201/243/285/327/369`；默认深色 `412-563`；色板深色 `4351-4790`；swatch `4794-4799` |
| `src/server.rs` | 离线导出 query 默认 palette `"tide"`、theme `"light"` | `2003-2011` |

代表片段：

```ts
// web/src/islands/appearance.ts:4-6
type Palette = 'fog' | 'moss' | 'tide' | 'clay' | 'dusk' | 'rose';
const palettes: Palette[] = ['fog', 'moss', 'tide', 'clay', 'dusk', 'rose'];
```

```ts
// web/src/islands/export.ts:641-645
function resolvedPalette(): string {
  const value = document.documentElement.dataset.palette;
  return value === 'fog' || value === 'moss' || value === 'tide' ||
    value === 'clay' || value === 'dusk' || value === 'rose' ? value : 'tide';
}
```

```js
// src/server/page.rs:880-882 （settings_ui.rs:2260-2262 是另一份、且含 tide）
var p=localStorage.getItem('mirador-palette');
if(p==='fog'||p==='moss'||p==='clay'||p==='dusk'||p==='rose'){d.dataset.palette=p;}
else{d.dataset.palette='tide';}
```

**已经出现的漂移**

- 主页面与设置页的 whitelist 已经不同（一个 5 个 id、一个 6 个 id）；当前因为两者都以 `tide` 兜底所以无可见 bug，但新增第 7 个色板时很容易漏掉其中一处。
- `appearance.ts` 的校验顺序（`fog,moss,tide,...`）与页面 DOM 的展示顺序（`tide,fog,...`）分属两个数组；新增色板要同时改 4 处 TS + 3 处 Rust + CSS token/swatch。
- `export.ts` 的 `resolvedPalette` 白名单完全独立；如果它不更新，导出会把新色板回退成 `tide`。
- CSS 的 `:root` 默认 token 是 **fog**（`#4F5F73`），而 `<html data-palette="tide">` 的默认是 **tide**；`fog` 没有独立的 `html[data-palette="fog"]` 浅色/深色块，完全依赖 `:root` 与默认深色块。改色板 token 时 fog 走的是另一条路径，最容易漏。

**建议共享 API / 边界**

1. 新建 crate 级 `src/theme.rs`（不要塞进已有 1026 行基线、且 `icon()` 已有 158 行基线的 `src/server/page.rs`）：
   ```rust
   pub const PALETTES: &[(&str, &str)] = &[
       ("tide", "潮蓝"), ("fog", "雾蓝灰"), ("moss", "苔绿"),
       ("clay", "暖陶"), ("dusk", "暮紫"), ("rose", "玫灰"),
   ];
   pub fn is_palette(value: &str) -> bool;
   pub fn palette_options_html() -> String;   // 6 个 palette-opt 按钮
   pub fn palette_bootstrap_js() -> &'static str; // 两套 shell 共用的启动校验
   ```
   两套 HTML shell 统一在 `<html>` 上输出 `data-palettes="tide,fog,moss,clay,dusk,rose"`，内联脚本用该属性校验，而不是写死 whitelist；`offline.rs` 用 `is_palette`。
2. 新建 `web/src/theme.ts`，只做「清单 + 读/写/应用 + 解析」，不渲染按钮：
   ```ts
   export type ThemeMode = 'system' | 'light' | 'dark';
   export function paletteChoices(): Array<{ id: string; label: string }>; // 从 html.dataset.palettes 或 manifest 读
   export function readThemeMode(): ThemeMode;
   export function readPalette(): string;
   export function setThemeMode(mode: ThemeMode): void;   // 写 data-* + localStorage
   export function setPalette(id: string): void;
   export function resolvedTheme(): 'light' | 'dark';     // export.ts 复用
   export function resolvedPalette(): string;             // export.ts 复用
   ```
   `appearance.ts` 只保留浮层交互与 `aria-checked` 同步；`export.ts` 只调用 `resolvedTheme()/resolvedPalette()`。
3. CSS 仍手写 token，但加一条小校验（Rust 单测或 `node tests/check-*`）：manifest 中除 `fog` 外每个 id 必须有 `html[data-palette="<id>"]` 浅色块与两份深色块，`fog` 的 `:root` 默认块要显式注释/校验；swatch 6 行与 id 一一对应。避免为 CSS 生成代码引发巨大 diff。
4. 内联脚本的 localStorage key（`mirador-theme`、`mirador-palette`）可以和 `theme.ts` 共享常量名（至少让 `theme.ts` 里只有一处字面量；服务端字符串保留，可用测试断言一致）。

**写范围**

- 新 `src/theme.rs`；`src/server/page.rs`（html 属性 + 内联脚本 + palette 选项改调用；注意基线行数）、`src/server/settings_ui.rs`（内联脚本）、`src/offline.rs`（`is_palette`）、`src/server.rs`（如需复用查询默认值）
- 新 `web/src/theme.ts`；`web/src/islands/appearance.ts`；`web/src/islands/export.ts`
- 测试：`tests/features/layout.test.mjs`（外观浮层）、`settings.test.mjs`、`export.test.mjs`、`source`/`offline` 相关；Rust 单测

**迁移风险 / 验证**

- 内联启动脚本必须留在 `<head>` 且带 CSP nonce，才能继续首帧前设置 `data-palette`；不要改成异步模块。
- 现有断言钉住 `<html ... data-palette="tide">`（`src/server.rs:4032`、`src/offline.rs:1561`）与 `data-theme-opt`/`data-palette-opt` 标记（`src/server.rs:4038-4039`），改 HTML 时保持这些 attribute 不变。
- `page.rs` 已有 1026 行基线；直接加行会触发 `[超出基线]`。应把 palette 生成移到 `theme.rs` 并用「删除内联字面量」抵消，同 PR 里按情况 `--update` 收紧/显式处理。
- 工作量：**S–M（0.5–1 人日）**；风险：**低**。

---

### P1-2 Escape / 外部点击：12 个各自为政的 dismiss handler，缺少统一 layer 栈

**现状清单**

| 位置 | Escape | 外部点击 | 焦点归还 | 备注 |
|---|---|---|---|---|
| `web/src/islands/appearance.ts` | `148-157` | `132-146` | Esc 时 `button.focus()` / `instanceButton.focus()`（`152`,`155`） | trigger 使用 `stopPropagation`（`94`,`99`）；pop/instance 两个浮层各自判断 |
| `web/src/islands/search.ts` | `54-66` | `68-70` | 无 | 同时处理 `/` 快捷键；trigger 不 `stopPropagation`（`48-52`） |
| `web/src/islands/more.ts` | `54-56`（遍历 closers） | `49-53`（`.more-menu` 之外） | 无 | trigger `stopPropagation`（`19`）；下载后延迟 650ms 关闭（`30-37`） |
| `web/src/islands/export.ts` 菜单 | `2406-2410` | `2400-2405` | Esc 还原到 `htmlButton`（`2167`） | 另有 resize/scroll 关闭（`2411-2412`） |
| `web/src/islands/toc.tsx` | `252-267` | `257-262`（`.toc-rail` 外） | `close(true)` → `triggerRef.focus()`（`147-151`） | 仅 pinned 时注册 |
| `web/src/islands/nav.tsx` | `368-370` | `371-377`（`#nav-panel`/`#nav-toggle` 外）+ scrim `378-379` | `applyOpen(false)` → `toggle.focus()`（`255`） | 打开时 focus 到关闭按钮（`254`） |
| `web/src/help-tip.ts` | `93-98`（capture） | `88-92`（capture） | 不需要（host 保持焦点） | `stopImmediatePropagation`（`96`）；点击 pin（`78-85`） |
| `web/src/islands/filetools.ts` | `231-242` 两处（input + panel） | 无 | 无 | 同一个 `close()` 被冒泡调用两次（幂等） |
| `web/src/islands/dirzip.ts` | `40-42`（仅 `!close.hidden`） | 无 | 无 | 全屏 overlay 可取消态 |
| `web/src/islands/media.tsx` | `313-319` + `onCancel`（`468-471`） | backdrop `452-454` | `finishClose(true)` 还原 `lastFocus`（`80-95`） | 原生 dialog + 自定义 keydown 双轨 |
| `web/src/islands/export.ts` 确认框 | `1864-1869`（capture） | overlay `1884-1886` | `previousFocus`（`1744`,`1861`） | 与 Tab trap 一起写在 151 行函数内 |
| `web/src/islands/settings.ts` | 仅原生 `cancel` 监听 `708-710`、`717-720` | 无 | 原生 dialog 默认 | 两个 `<dialog>`；无 backdrop 关闭 |

计数：`Escape` 字面量 **12 处 / 10 个文件**；`document.addEventListener('click', ...)` **12 处，其中 7 处是 dismiss**（appearance、nav、search、more、export、toc、help-tip）；`stopPropagation` **8 处**（含 `help-tip.ts:86` 一条注释）；只有 `help-tip.ts` 与 `export.ts` 确认框使用 capture 级监听。`aria-expanded` 由 **8 个文件、15 处**手写维护。

**重复/冲突证据**

1. **触发器的 `stopPropagation` 阻断别家的 document click dismiss**：
   - `more.ts:19`、`appearance.ts:94,99` 在 trigger click 里 `event.stopPropagation()`；
   - `search.ts:48-52`、`nav.tsx:362`、`export.ts:2387` 不阻断；
   - 因此：先打开搜索浮层（或 TOC 细轨面板）再点行内「更多」，搜索/TOC 的 document click 监听收不到事件，两个浮层会同时保持打开。反过来先打开行内「更多」再点外观按钮，`more.ts` 的 document click 监听同样收不到事件，行内菜单也不会关。
   - 这是按代码路径的静态推断（未用浏览器复现）；建议补一条「多浮层互斥」的浏览器回归。
2. **Escape 会一次关多层**：除 `help-tip`/`export` 确认框外都是 bubble 级 `document.addEventListener('keydown')`；同时打开两个浮层时一次 Esc 会触发两个 handler（例如 `appearance.ts:148` 与 `more.ts:54`，或 `toc.tsx:253` 与 `more.ts:54`）。当前只有 `help-tip` 用 capture + `stopImmediatePropagation`（`help-tip.ts:96`）挡住下层，export 确认框用 capture + `stopPropagation`（`export.ts:1867`）——这正是 export 测试 `tests/features/export.test.mjs:253-256, 375` 所依赖的嵌套语义；除此以外没有显式栈。
3. **包含判断各写一套**：`.more-menu`（`more.ts:50`）、`.search-wrap`（`search.ts:69`）、pop/button 两对（`appearance.ts:134-145`）、`.toc-rail`（`toc.tsx:259`）、`#nav-panel`/`#nav-toggle`（`nav.tsx:374`）、`exportMenu.root || htmlButton`（`export.ts:2403`）、`host.contains`（`help-tip.ts:90`）。
4. **焦点归还策略不统一**：appearance / toc / nav / export menu 归还；more / search / filetools / dirzip 不归还。
5. 多数常驻岛（appearance / search / more / filetools / help-tip 等）永久注册 document 级监听，不是按打开态增删；只有 `toc`、`nav`、`export` 确认框等按状态增删。

**建议共享 API / 边界**

新建 `web/src/ui/layers.ts`（约 80–120 行），只负责「谁该被关闭」：

```ts
export type DismissReason = 'escape' | 'outside';
export interface DismissLayer {
  id: string;
  /** 返回 true 表示点击在层内；trigger 与 panel 都要算 inside */
  contains?: (target: Node) => boolean;
  /** 默认 close(); 由调用方更新 hidden/aria/focus */
  onDismiss: (reason: DismissReason) => void;
}
export function pushLayer(layer: DismissLayer): () => void; // 返回 pop/unregister
export function closeTopLayer(reason: DismissReason): boolean;
```

- 模块内维护一个 `layers: DismissLayer[]` 与**一套** `document` 监听：keydown（建议 capture）与 click。Escape 只作用于栈顶；被处理时 `preventDefault()` + `stopPropagation()`，避免一次关多层。外部点击按栈从顶向下找命中层，只关闭不包含点击的浮层；modal 层可由 `onDismiss` 自行决定是否穿透。
- 时序：首轮迁移先保持 `click` 阶段（不改触发时序）；后续可统一为 `pointerdown`，但必须把 trigger 放进 `contains`，否则「点 trigger 先 outside-dismiss 再 toggle 打开」会变成双击开。
- 打开时注册、关闭时注销；不再让每个岛永久挂 document 监听。
- **不负责**：`hidden`/`aria-expanded`/焦点移动（popover/modal 自己管）、定位、focus trap、原生 `<dialog>` 的 `cancel`。它只回答「Escape/外部点击该通知谁」。
- 迁移顺序：`more.ts` → `appearance.ts` → `search.ts` → `export.ts` 菜单 → `toc.tsx` / `nav.tsx` → `help-tip.ts` → modal（配合 P1-3）。移除 trigger 里的 `stopPropagation` 必须与迁移同一提交，否则会退回「点 trigger 立刻被自己关掉」。
- 对原生 `<dialog>`（settings/media）保留浏览器 `cancel` 语义；确认框等自定义 modal 用 layer 的 `onDismiss` 或统一 `modal.ts` 处理。

**写范围**：新 `web/src/ui/layers.ts`；上述 10 个调用文件；需要加 1 条多浮层互斥测试；不改服务端 HTML（除非补 `aria-controls`，那属于 P2-1）。

**迁移风险 / 验证**

- 事件阶段与顺序是最大风险：`help-tip` 的 capture+stopImmediate、export 确认框的 capture+stopPropagation 是现有嵌套工具提示测试（`export.test.mjs:207-305, 375`）依赖的行为，迁移后必须保留「Esc 先关 tooltip、再关 dialog」。
- `appearance.ts:132-146` 同时处理两个 popover，它的两个 trigger 相互 `stopPropagation`；改共享栈时需明确「同组互斥」语义，不能只保留一个。
- 测试：`layout.test.mjs`（触屏更多菜单/浮层）、`export.test.mjs:65-77`（菜单聚焦、Esc 还原、外点关闭）、`settings.test.mjs`（帮助提示/设置弹窗）、`navigation.test.mjs`、`media.test.mjs`。
- 工作量：**M（1–1.5 人日）**；风险：**中**。

---

### P1-3 Dialog / 确认框 / focus trap：3 套 lifecycle，手动陷阱只有 1 处

**现状清单**

| 场景 | 容器与标记 | 初始焦点 | 焦点陷阱 | Escape | 背景点击 | 焦点归还 | 服务端兜底 |
|---|---|---|---|---|---|---|---|
| 导出「部分内容未内嵌」确认 | 自建 `.export-confirm-overlay` + `div role="dialog" aria-modal="true"`（`export.ts:1745-1752`） | `cancel.focus()`（`1890`） | **手写 Tab 循环** `1871-1882` | capture keydown，preventDefault+stopPropagation（`1864-1869`） | overlay 点击（`1884-1886`） | `previousFocus` 保存/恢复（`1744`,`1861`） | 无 |
| 设置「确认保存」 | 原生 `<dialog id="settings-confirm-dialog">`（`src/server/settings_ui.rs:1956-1965`） | 未显式指定（依赖浏览器默认） | 原生 `showModal()` | 原生 `cancel` → 清 `pendingSubmitter`（`settings.ts:708-710`） | 不关闭 | 原生默认 | `data-open-confirm` 重开 + 错误留在弹窗内（`settings.ts:737-748`） |
| 设置「Profile 命名」 | 原生 `<dialog id="settings-profile-dialog">`（`settings_ui.rs:1993-2004`） | `setTimeout` 后 focus+select（`settings.ts:688-691`, `732-735`） | 原生 | 原生 `cancel` → 清 pending + 清错误（`717-720`） | 不关闭 | 原生默认 | `data-open` 重开（`722-736`） |
| 媒体预览 | 原生 `<dialog class="media-viewer">`（`media.tsx:464`） | 打开后 `dialog.focus()`（`288`） | 原生 | `onCancel` preventDefault + `close(true)`（`468-471`），另加 keydown（`313-319`） | `onBackdrop`（`452-454`） | `finishClose(true)` 还原 `lastFocus`（`80-95`）；开/关前主动 blur 防止焦点蓝圈（`50`,`92`,`106-108`） | 无 |
| 离线包 >1GB | 原生 `window.confirm`（`export.ts:2365`） | 浏览器 | 浏览器 | 浏览器 | — | — | 无 |
| 文件夹打包中 | `.zip-overlay`（`role="status"`，`dirzip.ts:6-107`） | 无 | 无 | 仅可取消态（`40-42`） | 无 | 无 | 无 |

计数：`showModal` **12 处 / 2 个文件**（`settings.ts` 8 处、`media.tsx` 4 处）；`aria-modal` **仅 1 处**（`export.ts:1750`）；手写 Tab 循环 **仅 1 处**（`export.ts:1871-1882`）。

**重复 / 已经各自为政的点**

- 同一类确认场景有 3 种关闭语义：export 遮罩点外关闭、settings 不关、media 点 backdrop 关闭；Escape 语义也分「capture 自管」「原生 cancel」「keydown + onCancel 双轨」。产品上未必是错，但没有任何地方把这些差异写明，新增弹窗只能靠模仿某一个。
- 唯一的自定义 `role=dialog` 没有用原生 `showModal()`：没有浏览器 top layer、没有背景 inert、没有原生焦点陷阱。手写 trap 的选择器是 `'button, [tabindex]'`（`1872`），会跳过 `<a href>` 等未带 tabindex 的可聚焦元素；一旦弹窗内容加入链接或输入框，Tab 会逃出去。
- settings 的原生 dialog 初始化、`data-open` 重开、`method="dialog"` 表单、`requestSubmit(submitter)` 语义与 `pendingSubmitter` 全部挤在 `mountSettings`（767 行基线函数）里；export 的确认框则是一个 151 行独立 Promise 函数。两套生命周期互不复用。
- `window.confirm` 是第 4 套确认交互，样式/可访问性都与前 3 套不一致。
- **仓库硬约束 26**：弹窗内校验/提交错误必须留在弹窗内并保持打开——settings 的两个 dialog 实现了服务端 `data-open`/`data-open-confirm` 兜底，export 确认框只有客户端；任何共享化都不能把这段逻辑抽走或移出弹窗。

**建议共享 API / 边界**

分两步，先行为后结构，避免一次性重写 DOM/class：

1. **`web/src/ui/modal.ts`**（约 120–180 行，超过 150 行的函数要拆）：
   ```ts
   export interface DialogBinding {
     open(): void;
     close(): void;
     isOpen(): boolean;
     destroy(): void;
   }
   export function bindDialog(dialog: HTMLDialogElement, options?: {
     dismissOnBackdrop?: boolean;   // 默认 false（settings 保持现状）
     dismissOnEscape?: boolean;     // 默认 true；内部 preventDefault(cancel) 后走 close
     initialFocus?: () => HTMLElement | null;
     restoreFocus?: 'native' | 'explicit' | 'none';
     onCancel?: () => void;         // 或 onClose
     onClose?: () => void;
   }): DialogBinding;

   export interface ConfirmOptions {
     title: string;
     message: string;
     body?: Node;
     confirmLabel?: string;
     cancelLabel?: string;
     className?: string;            // 迁移期保留 export-confirm 等既有 class/id
   }
   export function confirmDialog(options: ConfirmOptions): Promise<boolean>;
   ```
   - 统一基于原生 `<dialog>.showModal()`（Chromium 111 基线支持）；焦点陷阱/inert/top-layer 交给浏览器。
   - `confirmDialog` 只需生成「标题 + 说明 + 可选内容 + 取消/确认」；内容、校验、错误、加载态由调用方传 `body` 或自管。导出确认的 details/tooltip/复制反馈可作为 `body` 节点传入（当前 `confirmPartialExport` 的 151 行里大部分是内容生成，可留在 `export.ts` 或拆到 `export-confirm.ts`）。
   - 不提供全局 modal 栈/单例；不接管服务端 `data-open` 重开；不接管 settings 的表单提交与校验。
2. **保留现有 DOM 的两个阶段**：
   - 阶段 A：把 `confirmPartialExport` 的「初始焦点 / Tab 循环 / Esc / 遮罩点击 / previousFocus / 清理」抽成 `modal.ts` 的 `bindDialog` 或 `openDialog`，**DOM/class/id 完全不变**，先保住 export 测试。
   - 阶段 B：将 export 确认框改为原生 `<dialog class="export-confirm">`（保留 class/id 与 `.export-confirm-*` 子节点），CSS 增加 `dialog::backdrop` 等效背景；settings 两个 dialog 改走 `bindDialog`；media 只替换 open/close 生命周期辅助，键位/缩放/动画留在 `media.tsx`；最后视需要把 `window.confirm` 换成 `confirmDialog`。
3. **`focusTrap` 仍需要吗？** 如果目标基线确定为 Chromium 111，所有新弹窗用原生 `<dialog>` 即可；不必保留一个通用 `trapFocus(container)` 公共 API，除非还要支持非 dialog 的全屏层。`dirzip` overlay 是 status 层，不应被 `modal.ts` 强行变成 modal。

**写范围**

- 新 `web/src/ui/modal.ts`（+ 可选 `web/src/islands/export-confirm.ts` 拆内容构造）
- `web/src/islands/export.ts`（替换 `confirmPartialExport` 外层生命周期；删掉 151 行基线函数）
- `web/src/islands/settings.ts`（两个 dialog 接入 `bindDialog`；保留 `data-open` / `data-open-confirm` / `requestSubmit` / 校验与错误留在弹窗）
- 可选 `web/src/islands/media.tsx`（仅生命周期；不动缩放/键盘）
- `web/src/styles/app.css`：`.export-confirm-overlay` → `dialog.export-confirm` / `::backdrop` 的等效样式；保持现有类名减少测试改动
- 测试：`export.test.mjs:207-305, 375`、`settings.test.mjs:452-484`、`media.test.mjs`、`layout.test.mjs`

**迁移风险 / 验证**

- export 测试直接断言 `.export-confirm` / `.export-confirm-cancel` / `.export-confirm-continue` 等 class 与 id、初始焦点 cancel、Esc 先关 tooltip 再关 dialog、复制反馈 toast。阶段 A 保留 DOM 可让测试不动；阶段 B 需同步改 CSS 与断言。
- settings 依赖硬约束 26 与 `method="dialog"` 表单、服务端 `data-open` 重开、`requestSubmit(submitter)` 保留提交按钮 value（save/restart）。**不要**把这部分重开逻辑搬进共享 modal。
- media viewer 的 `onCancel` 必须 `preventDefault()`（现 `468-471`）并走 140ms 关闭动画 + 200ms fallback（`111-136`）；原生 Esc 默认关闭会绕过动画。`restoreFocus` 在 media 里是「blur 再 focus lastFocus」，与原生自动还原不同，阶段 B 前不要改。
- 移除 `confirmPartialExport` 会同时降低 `export.ts` 文件基线和函数基线，必须同 PR 运行 `node tests/check-code-standards.mjs --update` 收紧；不可用 `--allow-growth`。
- 工作量：**M–L（1.5–2.5 人日）**；风险：**中高**（测试与 settings 兜底语义）。

---

## 2. P2 候选

### P2-1 Popover / dropdown / menu：5 套 open 状态机 + 3 个岛共写 `.more-menu`

**现状（同一条「触发器 + 浮层」链路各自实现）**

| 实现 | 行数 | ARIA | 打开后焦点 | 关闭 | 互斥/特殊行为 |
|---|---|---|---|---|---|
| `web/src/islands/more.ts`（`.more-menu`，含 island head、行内、meta 菜单） | 57 | 只写 `aria-expanded`（`3`,`24`）；无 `aria-haspopup`/`aria-controls` | 不移动 | `hidden`（`2`）；外点 `49-53`；Esc `54-56` | `closers` 数组做同页互斥（`22`）；`.more-panel` 下载后延迟 650ms 关（`30-37`）；`#export-png` 例外保持打开（`30`）；trigger `stopPropagation`（`19`） |
| `web/src/islands/appearance.ts`（appearance-pop + instance-pop） | 158（含全部外观逻辑） | `aria-expanded`（`84`,`89`）；`aria-controls` 由服务端写（`page.rs:819`,`899`）；无 `aria-haspopup` | 不移动 | `hidden`（`83`,`88`）；外点 `132-146`；Esc `148-157` | 两个 popover 互相排斥（`90`,`102`）；`stopPropagation`（`94`,`99`,`109`,`121`） |
| `web/src/islands/search.ts`（search-pop） | 135 | `aria-expanded`（`40`）；无 `aria-controls` | `input.focus()`（`42-45`） | `hidden`（`39`）；外点 `68-70`；Esc `57`；submit 关闭 `72` | `/` 快捷键（`58-65`）；窄屏直接跳 `/search`（`49`） |
| `web/src/islands/export.ts::createExportMenu` | 约 80（`2120-2199`） | 唯一完整：`role=menu`、`role=menuitem`、`aria-haspopup=menu`、`aria-controls`、`aria-expanded`（`2124-2161`） | 第一项 `single.focus()`（`2185`）；ArrowUp/Down 循环（`2188-2196`） | `hidden`；外点 `2400-2405`；Esc 还原焦点（`2406-2410`）；resize/scroll 关闭（`2411-2412`） | 视口边界定位（`2174-2185`） |
| `web/src/islands/toc.tsx` pinned 面板 | 约 60（`252-267`, `330-405`） | `aria-expanded`（`332`） | 无 | 外点/Esc（`255`,`259`） | 仅细轨模式；焦点回 trigger |
| `web/src/islands/nav.tsx` 全站导航抽屉 | 约 110（`229-405`） | `aria-hidden`（`253`）；`toggle aria-expanded`（`252`）；无 `aria-modal` | 打开时 focus 关闭按钮（`254`） | Esc、外点、scrim（`368-386`） | 全屏抽屉，有 scrim；不是普通 popover |
| `web/src/islands/islandhead.ts` + `web/src/islands/dirrows.ts` | `28-60`,`70-92`；`221-241` | 直接写 `button.setAttribute('aria-expanded', ...)`（`islandhead:32,48,57`；`dirrows:230`）；直接改 `panel.hidden`（`islandhead:31,47,56`；`dirrows:229`） | — | — | **和 `more.ts` 共写同一批 `.more-menu` DOM**：`islandhead.collapse()` 把节点搬进 `panel`（`39`）但不改 hidden；`dirrows.apply()` 在 resize 时把 `state.panel.hidden = !hidden || !wasOpen`（`229`） |

计数：`aria-expanded` 由 **8 文件 15 处**手写；`aria-controls` 只有 3 处（`page.rs:819`、`page.rs:899`、`export.ts:2160`）；`aria-haspopup` 只有 `export.ts:2159` 一处。`.more-btn`（服务端 `page.rs:498`,`503`、`browse.rs:350`）没有 `aria-controls`。

**重复 / 已经各自为政的点**

1. 5 个控制器各写「点 trigger 切换 hidden、写 aria-expanded、document click 外部关闭、Escape、焦点」；没有一个统一负责「trigger–panel 关系」。
2. **同一批 `.more-menu` 被 3 个岛写状态**：`more.ts`（点击 open/close）、`islandhead.ts`（折叠/展开把节点在 actions 和 panel 间搬动，并写 panel.hidden/aria-expanded）、`dirrows.ts`（列布局重排时写 panel.hidden/aria-expanded）。resize 时 `islandhead.sync()` 先 `expand()` 把 panel.hidden 设 true（`31`），而 `more` 的 controller 状态不知道；`dirrows.apply()` 的 `!wasOpen` 逻辑也会覆盖打开态。这是潜在的状态错位，且只能靠 `hidden` 属性和 `aria-expanded` 互相猜。
3. 定位逻辑也有两份：export 菜单 `2174-2185` 与 export 确认框内 tooltip `1802-1814` 都在做 `rect` + 视口边界 clamp；其余 popover 靠 CSS absolute。可抽一个 `placeAnchored(trigger, panel, {margin: 8})`。
4. 触发器互斥/事件传播依赖各自 `stopPropagation`（见 P1-2），没有统一 group 语义。
5. 可访问性不一致：只有 export 菜单实现了菜单键盘模型；其他浮层打开后焦点留在 trigger（除 search 把焦点丢给 input）。

**建议共享 API / 边界**

新建 `web/src/ui/popover.ts`（约 120–180 行），基于 P1-2 的 `layers.ts`：

```ts
export type PopoverPlacement = 'bottom-start' | 'bottom-end' | 'auto';
export interface PopoverOptions {
  trigger: HTMLElement;
  panel: HTMLElement;
  role?: 'menu' | 'dialog' | 'none';
  placement?: PopoverPlacement;
  initialFocus?: 'first' | 'panel' | (() => HTMLElement | null);
  restoreFocus?: boolean;            // 默认 true 用于 Esc/关闭按钮；外点是否还原可配
  closeOnOutside?: boolean;          // 默认 true
  closeOnEscape?: boolean;           // 默认 true
  closeOnResize?: boolean;           // export 菜单用
  closeOnScroll?: boolean;           // export 菜单用
  exclusiveGroup?: string;           // 同组同时只开一个；默认 topbar/more 分组
  onOpen?: () => void;
  onClose?: () => void;
}
export interface PopoverHandle {
  open(): void;
  close(opts?: { restoreFocus?: boolean }): void;
  toggle(): void;
  isOpen(): boolean;
  destroy(): void;
}
export function createPopover(options: PopoverOptions): PopoverHandle;
export function getPopover(panel: HTMLElement): PopoverHandle | undefined;
```

- controller 独占：`panel.hidden`、`aria-expanded`、`aria-controls`（缺 id 时生成）、`aria-haspopup`（menu）、初始焦点、Escape 焦点还原、外点/Esc 注册（走 `layers`）、resize/scroll、定位。
- `exclusiveGroup` 由服务端/调用点声明：topbar 的 appearance/instance/search 为 `topbar`，所有 `.more-menu` 为 `more`；打开时关闭同组其他 popover，解决跨岛互斥。
- `islandhead.ts` / `dirrows.ts` 只保留**布局**（把节点搬进/搬出 `.page-actions`、`.more` 显隐），不再写 `panel.hidden` / `aria-expanded`；需要折叠时通过 `getPopover(panel)?.close()`（或 return 的 handles map）让 controller 统一处理隐藏。`more.ts` 的 `mountMenu` 改为对每个 `.more-menu` 调用 `createPopover`，并保留下载延迟关闭、`#export-png` 特例等业务回调。
- `nav.tsx` / `toc.tsx` 第一轮不强行并入：nav 有 scrim/全屏抽屉语义，toc 是 pinned 区域；等 controller 稳定后再评估。`search.ts` 可接入，但必须保留 `/` 快捷键与窄屏跳转。
- 定位 helper `positionPopover(trigger, panel, {placement, margin})` 可独立导出，export 确认框的 tooltip `onOpen` 也可复用。
- 不建全局 popover 单例/事件总线；不把 `.more-panel` 的 CSS 改成新框架。

**写范围**

- 新 `web/src/ui/popover.ts`（及可选 `web/src/ui/position.ts`）
- `web/src/islands/more.ts`、`appearance.ts`、`search.ts`、`islandhead.ts`、`dirrows.ts`、`export.ts`（`createExportMenu`）
- 可选 `toc.tsx`、`nav.tsx`（二期）
- 测试：`layout.test.mjs`（触屏菜单、窄屏折叠）、`export.test.mjs:65-77`（菜单键盘/初始焦点/外点/Esc）、`navigation.test.mjs`、`toc` 相关；加一条「appearance/search/more 互斥」回归。

**迁移风险 / 验证**

- 行为特例多：more 下载 650ms 延迟、`#export-png` 不关、搜索 `/`、export 菜单初始 focus 与 Arrow 循环、窄屏折叠触发 resize、`dirrows` 在 resize 重排节点。必须逐项保留，建议按「export 菜单 → more → appearance → search → islandhead/dirrows」小步走。
- 触屏约束：`tests/features/layout.test.mjs:132` 断言点击 `.island-more .more-btn` 后 `::after` tooltip 的 opacity 为 0；不要在此次改动中把 `[data-tip]` 改成点击即显。
- `islandhead`/`dirrows` 不再直接写 `aria-expanded` 后，所有初始服务端 `aria-expanded="false"` 仍要保持一致。
- 工作量：**M–L（1.5–2.5 人日）**；风险：**中高**。建议在 P1-2 完成后再做。

---

### P2-2 Tooltip：CSS 伪元素 × 2 套长提示 × DOM bubble × `title`，四种机制共存

**现状**

1. **短标签 CSS tooltip（`[data-tip]::after`）**：同一组选择器/声明在 `web/src/styles/app.css` 重复 **3 轮**：
   - `2049-2069`（基础定义 + hover/focus 显示）
   - `2490-2499`（M3 token 覆写）
   - `3148-3158`（又一轮 border/radius/token 覆写）
   选择器涵盖 `.topbar .icon-btn[data-tip]`、`.island-actions .action`、`.island-more .more-btn`、`.row-more .more-btn[data-tip]`、`.dir-row .dl[data-tip]`；服务端另有 17 处 `data-tip=`（`page.rs:407,430,479-483,498,503,672,819,895,900`，`browse.rs:285,347,350`，`settings_ui.rs:955,1066`）。
2. **长提示 CSS fallback**：`.settings-help::after`（`app.css:4330`）与 `.fmt-card-info::after`（`app.css:4889`）是两条几乎逐属性相同的规则（约 17 个声明），各自还有 hover/focus 两条状态规则；`help-tip.ts` 的 `enableHelpTips()` 把 host 加上 `.has-help-tip` 后由 `app.css:4928-4929` 关闭这些伪元素。
3. **DOM bubble 实现**：`web/src/help-tip.ts`（145 行）——`bindHelpTip` 负责 hover/focus 打开、160ms 延迟关闭、点击 pin、capture 外点/Esc、`aria-describedby`、dispose；`help-tip.ts:14-21` 的 `createInfoGlyph` 手动造 `data-icon="info"`；被 `settings.ts:38`（整页 `enableHelpTips`）与 `export.ts:1781-1815`（确认框逐条 `bindHelpTip` + 定位）使用。`app.css:4930-4958` 的 `.help-tip` 是 active 样式，另有 4 个上下文变体位置（`.settings-help > .help-tip`、`.plugin-deps ...`、`.fmt-card-info ...`、`.export-confirm-info ...`）。
4. **原生 `title`**：`minimap.ts:127`、`totop.ts:6`、`settings.ts:779-780`、`media.tsx` 的 `.media-name title=`（`478`）——又是单独一套悬浮提示，样式不可控。

**重复/分叉证据**

- `grep -c 'data-tip' web/src/styles/app.css` → 18 行；三个完整重复块（`2054-2069`, `2490-2499`, `3148-3158`）可以合并成一块。
- `.settings-help::after` 与 `.fmt-card-info::after` 两个块本质相同，位置/宽度略有差别；维护时必须同步改两处。
- `help-tip.ts` 已经是共享 API，但它的入口 `enableHelpTips` 只认 `.settings-help[data-tip], .fmt-card-info[data-tip]`，其他 `[data-tip]` 仍走 CSS。
- 测试绑定：`layout.test.mjs:132` 断言触屏点按后伪元素 tooltip 不显示；`settings.test.mjs:351-379`、`plugins.test.mjs:128-152`、`export.test.mjs:214-256,375` 断言 `.help-tip` 文本可选中/可复制、Esc 先关 tooltip、不关闭确认框。

**建议共享 API / 边界**

- **保留 `bindHelpTip` 作为唯一富提示实现**，不把 tooltip 做成 Preact 组件（大部分宿主是纯 DOM/模板节点）。
- 第一步（纯 CSS 收敛）：把三组 `[data-tip]::after` 合并成一份「单行紧凑 tooltip」定义 + 必要的 M3 覆写；把 `.settings-help::after`、`.fmt-card-info::after` 合并成一份带 modifier（position/anchor）的长提示 fallback；若保留 fallback，只为非 JS 或 JS 尚未升级的瞬间兜底，并保持 `@media (hover: hover)` 门控。
- 第二步（可选）：让 `enableHelpTips(root)` 能处理任意 `[data-tip]` 宿主，但**仅对需要可选中/可复制/长文本的宿主**启用 JS bubble；短标签仍走 CSS。不要给全站每个 `[data-tip]` 都挂监听，以免触屏/性能回退。
- 若做"统一"选项，可把 `help-tip.ts` 移到 `web/src/ui/tooltip.ts` 并导出 `bindHelpTip` / `enableHelpTips`；`export.ts` 的 `onOpen` 逻辑中的边界定位可考虑抽到共用 `position.ts`（与 P2-1 共用），但 `onOpen` 本身保留在 export（它需要把 fixed 位置贴到宿主）。

**写范围**

- `web/src/styles/app.css`（合并 `[data-tip]` 三轮 + 两个长提示块；注意 4959 行基线，需 `--update` 收紧）
- `web/src/help-tip.ts`（可能小改 `enableHelpTips`；不改 `bindHelpTip` 签名）
- 可选：`settings.ts`、`export.ts` 的调用点无需变；不改服务端 `data-tip` 属性
- 测试：`settings.test.mjs`、`plugins.test.mjs`、`export.test.mjs`、`layout.test.mjs`

**迁移风险 / 验证**

- 低中风险。CSS 伪元素 tooltip 的 `max-width`、`white-space`、`z-index`、`overflow` 与宿主定位关系容易在合并时改丢；三条位置变体必须保留（settings 右对齐、fmt 左对齐、export confirm 用 fixed）。
- 不要删除 CSS fallback 直到 `enableHelpTips` 在所有页面（settings、plugins、export confirm）都保证执行；`settings.ts` 在 `mountSettings` 开头调用、`export` 在弹窗打开时绑定。
- 工作量：**S–M（0.5–1 人日）**；风险：**低中**。

---

### P2-3 content scroller / 滚动条：5 处「哪个容器在滚」判断 + 2 份 rail 逻辑

**重复证据**

- `getComputedStyle(...).overflowY === 'auto'` / `.content-card` 判断出现 **5 处**：
  - `web/src/islands/toc.tsx:50-54`（`contentScroller()`）
  - `web/src/islands/code.tsx:50-53`（`currentRoot()`）
  - `web/src/islands/source.ts:138-143`、`627-630`（内联）
  - `web/src/islands/totop.ts:10-11`
  - 另有 `linetarget.ts:110-118` 手动算 `card.scrollTop` 与 sticky head 偏移；`dirrows.ts:36-48` 直接 `card.scrollTop`
- `clamp()` 同函数 **3 份**：`minimap.ts:24`、`cardscroll.ts:9`、`media.tsx:18`
- 滚动条 rail 的 pointerdown/pointermove/wheel/fade/scroll 逻辑双份：
  - `cardscroll.ts:51-83`（rail 拖拽）、`85-109`（比例/渲染）、`161-182`（滚轮 + 滚动淡出）
  - `minimap.ts:421-437`（scrollToRail）、`439-505`（rail 拖拽 + 滚轮 + minimap 区域拖动）、`507-524`（scroll 淡出）
- 头部/粘性偏移计算重复：`toc.tsx:67-80`、`linetarget.ts:110-118`、`source.ts:372-390` 各自查 `.island-head`/`.topbar` 尺寸。

**建议共享 API / 边界**

- 新建 `web/src/ui/scroller.ts`（小，约 50–80 行）：
  ```ts
  export function contentScroller(root?: ParentNode): HTMLElement | null; // 唯一判断 overflowY === 'auto'
  export function scrollToY(y: number): void;            // 有 card 用 card.scrollTo，否则 window.scrollTo
  export function scrollToElement(el: HTMLElement, opts?: { stickyHead?: boolean }): number | null;
  ```
  `toc.tsx` 的 `scrollWindowTo/scrollToHeading`、`code.tsx currentRoot`、`source.ts` 两处、`totop.ts`、`linetarget.ts` 可改用它；`dirrows` 的返回滚动可保留（它需要语义不同）。
- 把 `clamp` 移到 `web/src/utils.ts`（trivial；但 utils 是 copy feedback 热区，见 §5，可先放 `web/src/ui/math.ts` 或等 copy 分支合并后）。
- rail 逻辑可做第二阶段：`web/src/ui/scroll-rail.ts` 提供 `bindScrollRail({ rail, thumb, card, getThumbHeight? })`，只抽 pointer/wheel/比例递推/淡出 class；minimap 的 minimap 本体拖动和 canvas 渲染不动。~70 行重复可降到一份；收益中、视觉回归风险中，建议不要在第一批做。

**写范围**：新 `web/src/ui/scroller.ts`；`toc.tsx`、`code.tsx`、`source.ts`、`totop.ts`、`linetarget.ts`；`utils.ts`（clamp，视冲突）；rail 另开。

**迁移风险 / 验证**

- 中风险。滚动行为是布局/源码性能预算的核心：`tests/features/layout.test.mjs`、`source.test.mjs`、`markdown.test.mjs` 都覆盖滚动位置、TOC 定位、`#L` 行目标；`cardscroll`/`minimap` 还涉及 `has-card-scrollbar`、`find-panel`/`totop` 的 right 偏移。
- `contentScroller()` 的语义是「card 在滚动才返回 card，否则 null（window 滚）」，不同页面不同；统一 helper 必须保留这个 vh 语义，不要简单返回 `.content-card`。`totop.ts` 的当前行为（有 card 用 card，否则 window）与 toc 不完全相同，迁移时逐个确认。
- 工作量：**S–M（0.5–1 人日，不含 rail）**；风险：**中**。rail 另计 M。

---

### P2-4 fetch 超时：`abortAfter()` 已存在，3 个新实现没复用它

**证据**

- `web/src/utils.ts:52-59` 已提供 `abortAfter(ms): { signal, cancel }`，且支持 `AbortSignal.timeout` + 旧内核 fallback。
- 已在用：`search.ts:98`、`export.ts:151`、`export.ts:975`。
- 自行重写：
  - `nav.tsx:29-42`（`fetchNav`：`new AbortController` + `window.setTimeout` + `finally clearTimeout`）
  - `format.ts:59-81`（`formatOnServer`：同上）
  - `dirzip.ts:50-58`（`runTimer = window.setTimeout(() => active.abort(), ZIP_TIMEOUT)` + 成功/失败后 `clearTimeout(runTimer)`）
- Worker 超时（`format.ts:41-48`、`worker-highlight.ts:78-85`、`source.ts:540-548`、`export.ts:1916`）需要 `terminate`/动画路径，**不应**硬套 `abortAfter`，也不建议造通用 timer manager。

**建议**

- 直接用现有 `abortAfter`，不新建模块：`nav.tsx` 的 `fetchNav` 与 `format.ts` 的 `formatOnServer` 用 `const t = abortAfter(ms); try { fetch(..., { signal: t.signal }) } finally { t.cancel(); }`；`dirzip.ts` 同样改为 `const t = abortAfter(ZIP_TIMEOUT)` 并在 `finally` 里 `t.cancel()`（保留 `timedOut` 判定和 `currentRun` 逻辑）。
- 可选：在 utils 加一个薄 `fetchWithTimeout(url, init, ms)`，但只在确实减少重复时再加；当前用 `abortAfter` 就够。

**写范围**：`nav.tsx`、`format.ts`、`dirzip.ts`；测试 `navigation.test.mjs`、`source.test.mjs`、`directory.test.mjs`。**工作量 S（0.25 人日）**；风险：**低**（注意 abort 后错误信息/超时文案要与现在相同）。

---

## 3. P3 候选

### P3-1 localStorage / sessionStorage / prefs

- 已有 `readPref` / `savePref`（`utils.ts:1-15`，try/catch 包裹）但只有 `appearance.ts` 使用（`24,29,113,126`）。
- `nav.tsx:69-93` 直接 `JSON.parse(localStorage.getItem('mirador-nav-expanded'))` / `JSON.stringify` + try/catch，重复手写。
- `return-position.ts:13-54` 直接 `sessionStorage` + JSON + TTL 校验，再一套 try/catch。
- 两个 Rust 内联启动脚本直接 `localStorage.getItem('mirador-theme'/'mirador-palette')`（`page.rs:877-880`、`settings_ui.rs:2257-2260`）——与 TS 端的 key 是跨语言字面量复制。
- 建议：`web/src/storage.ts` 提供 `readJsonPref<T>(key, validate, fallback)`、`writeJsonPref(key, value)`、`readSessionJson/writeSessionJson` 与 key 常量表（`PREF_KEYS.theme/palette/navExpanded/dirReturn`）；`appearance.ts`、`nav.tsx`、`return-position.ts` 改用。Rust 启动脚本的 key 要么保留（用测试断言与 TS 常量一致），要么由 `data-*` 注入；不要为 4 个 key 引入复杂机制。
- 风险低；`return-position` 的 TTL/校验语义别改；`nav` 的损坏 JSON 容错保留。工作量 S。优先级 P3。

### P3-2 图标映射 / inline SVG：两套别名表 + 40 个文件类型 SVG + export 自带 SVG

- `src/server/page.rs:29-186` 的 `icon(name)`：40 个逻辑别名（来自 `sed` 统计），返回 `<span class="icon material-symbols-rounded" data-icon="...">`；客户端 `web/src/icons.tsx:3-44`：19 个 `IconName`。
- 两边同名的只有 6 个：`check code copy file folder image`，映射当前一致（`file→draft`、`copy→content_copy` 等）。
- 同一 glyph 已出现别名分叉：服务端 `close→close`，客户端用 `x→close`；服务端 `chevron→chevron_right`，客户端 `chevron-right→chevron_right`；服务端 `more/more-horiz` 客户端没有。
- 另有 `help-tip.ts:18` 直接写 `glyph.dataset.icon = 'info'`、`export.ts:1967` 直接写 `'check'`（绕开 `Icon` 映射）。
- CSS 的图标子集选择器列表 `app.css:2281-2300` 是第三份清单（`tools/build-assets/subset-material-symbols.py` 会从 Rust/TS/CSS 收集并报告缺失；新增图标仍需手工把 symbol 名加入 `:is(...)`）。
- `src/file_icons.rs:8+` 内嵌 40 个 `assets/file-icons/*.svg`（目录列表文件类型图标，服务端渲染）——与 Material Symbols 界面图标是两套，按 AGENTS 25（字体与图标）属有意设计，不要合并。
- `web/src` 的 inline SVG 只有 `export.ts:509-511`（`CODE_LANG_ICON`、`COPY_ICON`）以及导出 HTML 的独立复制脚本用 `createElementNS` 动态拼 `path/rect`（`export.ts:542-568`）；`export.ts:2081` 的 `<svg>` 是 PNG 渲染的 `foreignObject` 外壳，不是图标。AGENTS 要求导出/离线包不嵌 Material Symbols，因此导出内联 SVG 是**有意的独立实现**，不要硬接到 `icons.tsx` 运行时；若要减少语义漂移，可只共享那 2 个 path 字符串常量（且复制反馈在改这块，先不动）。
- 建议：不改运行时，加一个轻量一致性检查（测试/脚本断言服务端与客户端共有别名的目标一致、CSS 子集列表覆盖两表 symbol）；若要做图标工作，先把逻辑名规范成一套（服务端或客户端为源）并加生成/检查步骤。优先级 P3，工作量 S，风险低。

### P3-3 搜索表单 / 文本高亮

- 客户端只有 `web/src/islands/search.ts` 一个岛，同时管顶栏 search-pop、`pageshow` 恢复、`a.search-more` 增量加载并给 `.hit-snippet` 调用 `markNode()`（`3-27`, `74-134`）。没有第二套「搜索表单」控制器。
- 服务端有 **2** 个表单构造器，字段逻辑重复：
  - `src/server/page.rs:658-685` `topbar_search`（隐藏 `__mirador=search`、`search_scope_input`、`q`、placeholder 条件）
  - `src/server/search.rs:184-200` `search_page_form`（同样的隐藏标记 / scope / q / placeholder / `role=search`）
  改搜索字段或 scope 时容易漏一处。建议可选抽 Rust helper `search_form_fields(q, dir)` / `search_placeholder(content_search)`（或者一个 `search_form(...)` 生成两种视觉壳）；收益小、风险低。
- 文本高亮也是 **2 套**：`search.ts:3-27` 的 `markNode`（每个文本节点用 `toLowerCase().indexOf` 找所有匹配）与 `filetools.ts:85-114,149-196` 的 `foldWithOffsets` + TreeWalker/Range（码点级折叠、2000 上限、`.find-hit`）。它们语义/限制不同（搜索结果 snippet vs 页内查找全文档），**不建议硬合并**；如果以后合并，必须保留 code-point 折叠、上限、跳过 `.gutter/.code-bar/...` 的规则。
- 优先级 P3。

### P3-4 计时器 / 瞬态反馈

- 计数：`setTimeout` **41** 处、`clearTimeout` **31** 处（含 worker、动画、fetch 超时、复制反馈等，不能按数抽库）。
- 同类「加 class / 改文本，N ms 后复原」的瞬态状态有 7 处（copy feedback 相关 3 处已排除）：
  - `appearance.ts:58-66`（`announce` 状态 1200ms）
  - `dirrows.ts:18-24`（`flashRow` `.is-return` 2200ms）
  - `linetarget.ts:107-108`（`.line-target` 2400ms）
  - `export.ts:1960-1986`（`flashDone` 500ms，同时换 icon + disable + WeakMap timer）
  - `help-tip.ts:53-77`（hide 延迟 160ms）
  - `more.ts:30-37`（下载后延迟 650ms close）
  - `source.ts:540-548`（格式化骨架延迟）
- 建议：不要造全局 timer manager；最多在 `web/src/ui/flash.ts` 放 `flashClass(el, className, ms)` 或 `createTransientFlag` 供 `dirrows` / `linetarget` 之类使用；`flashDone`、`more` 的下载延迟、`help-tip` 的 hover 延迟都有独立语义，保持原样。更实际的顺手清理：`utils.ts:86-88` 的 `prefersReducedMotion()` 已导出却无人使用，而 `app.ts:70`、`media.tsx:111,267` 各自 `matchMedia('(prefers-reduced-motion: reduce)')`；统一用 helper 即可（在 copy feedback 合并后动 utils）。
- 优先级 P3；工作量 S；风险低。

### P3-5 `app.css` 四层叠写（独立 CSS 债，不要把组件抽离和它捆在一起）

- `web/src/styles/app.css` 4959 行；从注释分段能看出多轮叠加：`1-1279` 基础 → `1280-2241` 追加 → `2242-3087` M3 → `3088-4959` 再追加（见 1280、1707、1814、1856、2242、3088 的 `/* ---- */` 分节）。
- 粗算（按行首 selector 解析）：**30 个顶层 selector 以规则形式出现 ≥3 次**。文本出现计数：
  - `.more-panel` 31、`.appearance-opt` 21、`.export-choice` 19、`.search-pop` 7、`.appearance-pop` 5、`.export-menu` 4、`.toast` 4。
  - 例：`.toast` 在 `1314`、`3034`、`3822`；`.search-pop` 在 `1333`、`2414`、`3178`；`.export-menu` 在 `882`、`3007`、`3818`；`.export-choice:focus-visible` 在 `910`、`914`、`3016`、`3020`；`.appearance-opt` 在 `654`、`2398`、`3266`。
  - 部分是响应式/主题覆写，不能机械去重；但同一组件的颜色/radius/focus 在 3–4 处各自更新，是「各自为政」的最大来源之一，也是上面 tooltip/对话框统一时的主要阻力。
- 建议：**单独立项**的 CSS 收敛（按 section 或按组件合并；每步跑 `check-css-baseline.mjs` + 截图对比）；不要在抽取 modal/popover 的同一 PR 里做大范围 CSS 重写。`app.css` 基线 4959，任何收缩都要 `--update` 收紧；`html[data-palette]` 色板 token 也要保持浅/深逐项一致。

---

## 4. 已统一 / 明确不需要抽

### 4.1 toast 已统一，不要再造共享层

- 唯一实现：`utils.ts:61-71`（移除旧节点 → 建 `#mirador-toast` → `role="status"` / `aria-live="polite"` → 追加 body → 定时移除）。
- 8 个调用点、4 个文件：`source.ts:566`、`settings.ts:766-767`、`filetools.ts:73`、`export.ts:1837-1838, 2332, 2380, 2423`。
- 其他「瞬时反馈」通道（`appearance.ts` 的 `#appearance-status`、`zip-overlay`、`find-count`、export progressbar、settings 服务端 `role=status`）语义各自不同（持久状态/进度/计数/可取消），**不建议**硬收进 toast。仅 `.toast` CSS 在 app.css 里被写了 3 次（见 P3-5）。
- 与 copy feedback 冲突：`utils.ts` 的 `showToast`/`copyText` 很可能正被改；本次候选不依赖改它们的签名。

### 4.2 tabs / segmented 本 commit 不存在

- `grep -rn -E 'segmented|role="tab|aria-selected|data-tab' src web/src` → **0 命中**（AGENTS.md 提到的 `.segmented` HTML 页在 `9f299fc` 无对应实现；只有 `segment` 用于 URL path 编码）。
- 最接近的「选项组」两处，语义不同，不建议预建 `Tabs`：
  - 外观的 `role="radiogroup"` + `role="radio"` + `aria-checked`（`page.rs:909-924`；交互 `appearance.ts:106-130`）；
  - 导出菜单的 `role="menu"` / `role="menuitem"`（`export.ts:2124-2148`）。
- 如果未来新增真正的 tab/segmented，再按现有 `aria-checked` 模式建 `choice-group`/`Tabs`；当前没有可抽的重复实现。

### 4.3 复制反馈（明确排除）

- 相关位置（供冲突避让，不列为候选）：`utils.ts:17-48`（`copyText/legacyCopy`）、`code.tsx:8-19`（复制状态 + 1200ms 复原）、`filetools.ts:53-83`（复制整个文件 + 1500ms 复原）、`export.ts:513-591`（导出 HTML 内嵌复制脚本，独立 runtime）、`export.ts:1835-1840` / `1960-1986`（反馈复制 / flashDone）、`settings.ts:760-769`（复制配置路径）。这些不要和本次抽离绑在一起。

---

## 5. 仓库门禁、落地顺序与冲突热区

### 5.1 代码规模门禁（做抽取前必须知道）

`tests/check-code-standards.mjs` 的基线规则：文件 ≤1000 行、函数 ≤150 行；超过阈值的登记在 `tests/code-size-baseline.json`，**基线只允许下降**；缩小后必须 `--update` 收紧，否则 `[低于基线]` 会失败；新增/增长需要 `--update --allow-growth`，refactor 不应该用。

与本审计直接相关的基线（`9f299fc`）：

- `web/src/islands/export.ts`: 文件 **2430**；`confirmPartialExport` **151**、`mountExport` **230**、`buildStandaloneHtml` **176**
- `web/src/styles/app.css`: **4959**
- `web/src/islands/media.tsx::MediaViewer` **579**；`nav.tsx::NavApp` **244**；`settings.ts::mountSettings` **767**；`toc.tsx::Toc` **242**；`source.ts::mountSource` **191**；`cardscroll.ts::mountCardScrollbar` **203**
- `src/server/page.rs`: 文件 **1026**；`html_page` **299**、`icon` **158**；`src/server/settings_ui.rs`: **3083**；`src/server.rs`: **6742**；`src/offline.rs`: **1563**
- `web/src/islands/export.ts` 只要抽走 modal 或 export menu，文件/函数基线必然下降 → 同 PR 运行 `node tests/check-code-standards.mjs --update`（不加 `--allow-growth`）。`app.css` 去重同理。
- `src/server/page.rs` 已经超阈值 26 行；主题 manifest 不要直接往里加代码（应把 palette 逻辑放新 `src/theme.rs`，并保持 `page.rs` 行数 ≤ 基线，或按流程显式说明）。
- 新模块建议拆成小文件/小函数（每个 ≤150 行），不要造一个 800 行的 `ui/overlays.ts` 大杂烩；P1/P2 候选分别放 `layers.ts`、`modal.ts`、`popover.ts`、`scroller.ts`。

### 5.2 建议落地批次

1. **Batch A（低风险快赢，建议先合）**：P1-1 主题 manifest；P2-4 `abortAfter` 三处；`prefersReducedMotion()` 复用（等 utils 冲突解除）；可选 P2-3 `contentScroller` helper（不含 rail）。
2. **Batch B（overlay 基础）**：P1-2 `ui/layers.ts`，先迁 `more.ts`、`appearance.ts`、`search.ts`、`export.ts` 菜单；再 `toc`、`nav`、`help-tip`；移除 trigger `stopPropagation` 并补「多浮层互斥」浏览器回归。保留 help-tip/export 确认框的 capture 嵌套语义。
3. **Batch C（modal）**：P1-3 `ui/modal.ts`；先只替换 `confirmPartialExport` 的视觉外层（DOM 不动 → 测试不动），再迁 settings 两个 dialog（保留 `data-open`/错误在弹窗）与 media 生命周期（保留 onCancel/动画/焦点）。
4. **Batch D（popover controller）**：P2-1 `ui/popover.ts` 接 export 菜单 → more → appearance → search；改 `islandhead.ts`/`dirrows.ts` 不再写面板状态；加 `aria-controls`/`aria-haspopup`。
5. **Batch E（收口）**：P2-2 tooltip 合并；P2-3 rail；P3-1 storage；P3-4 顺手清理；P3-2/P3-3 的测试/脚本。
6. **单独 CSS 任务**：P3-5，等模块边界稳定后做，避免与 Batch B/C 同 PR。

### 5.3 冲突热区（尤其 copy feedback）

- `web/src/utils.ts`：`copyText`、`showToast`、`readPref/savePref`、`abortAfter`、`prefersReducedMotion` 都在这里。copy feedback 很可能改 `copyText/showToast`；建议新 helper 放 `web/src/ui/*.ts`，`utils.ts` 只加不改，等 copy 分支合并后再合。
- `web/src/islands/code.tsx`、`filetools.ts`、`export.ts`、`settings.ts`：复制状态/内嵌复制脚本相关行（`code.tsx:8-19`、`filetools.ts:53-83`、`export.ts:513-591,1835-1840,1960-1986`、`settings.ts:760-769`）。抽取 popover/modal 会改 `export.ts`/`settings.ts` 的其它区段，注意不要把 copy 逻辑卷进 diff。
- `web/src/islands/export.ts`：同时是 copy、modal、export menu、palette 的落点，最容易冲突；建议拆成多个小 PR 或同一 owner 顺序处理。
- `web/src/islands/appearance.ts`：theme + popover 两个候选都改它；先合 theme。
- `web/src/help-tip.ts`：layers + tooltip 两个候选都改它。
- `src/server/page.rs`：theme manifest 与 icon map，都别在同一 PR 里大动；注意行数基线。
- `web/src/styles/app.css`：任何新 class/DOM 改动都会碰它；重写范围尽量小，保留既有 class/id 保证测试和视觉对比。

### 5.4 通用验证

- `npm --prefix web run typecheck`
- 目标模块：`node tests/run-feature.mjs layout`、`settings`、`export`、`media`、`navigation`、`source`、`plugins`、`search`
- 门禁：`node tests/check-code-standards.mjs`（缩小后 `--update`）、`node tests/check-css-baseline.mjs`、`node tests/check-js-baseline.mjs`、`node tests/check-doc-links.mjs`（若动文档）
- 最终按 AGENTS：`bash tests/run-all.sh`，并按流程交付浏览器截图/GIF 证据与日期报告（若改动被归为功能/可见行为变更；纯内部抽取也建议至少跑目标套件 + 视觉对比）。
- 本次审计未运行测试、未改代码（只加了 untracked 的 `report.md`）。

---

## 附录：复核命令与计数

```bash
cd /tmp/mirador-audit-front
git rev-parse HEAD                    # 9f299fc23bedf0d9cd106cb3d9c2cf5c01b618f1
git status --short                    # 仅 ?? report.md

find web/src -type f | wc -l          # 32
xargs wc -l < <(find web/src -type f) # 13564 total

# 数量
grep -rn --include='*.ts' --include='*.tsx' 'Escape' web/src | wc -l              # 12
grep -rln --include='*.ts' --include='*.tsx' 'Escape' web/src | wc -l             # 10
grep -rn --include='*.ts' --include='*.tsx' "document.addEventListener('click'" web/src | wc -l  # 12 (7 dismiss)
grep -rn --include='*.ts' --include='*.tsx' 'aria-expanded' web/src | wc -l       # 15 (8 files)
grep -rn --include='*.ts' --include='*.tsx' 'showModal' web/src | wc -l           # 12 (settings 8, media 4)
grep -rn --include='*.ts' --include='*.tsx' 'stopPropagation' web/src | wc -l     # 8
grep -rn --include='*.ts' --include='*.tsx' 'setTimeout' web/src | wc -l          # 41
grep -rn --include='*.ts' --include='*.tsx' 'clearTimeout' web/src | wc -l        # 31
grep -rn --include='*.ts' --include='*.tsx' 'aria-haspopup' src web/src            # 仅 export.ts:2159
grep -rn 'aria-controls' src web/src                                               # 3 处
grep -rn -E 'segmented|role="tab|aria-selected|data-tab' src web/src              # 0
grep -rn --include='*.ts' --include='*.tsx' "getComputedStyle(card).overflowY === 'auto'\|getComputedStyle(current).overflowY === 'auto'" web/src | wc -l  # 5
grep -rn --include='*.ts' --include='*.tsx' -E 'function clamp|const clamp' web/src  # 3

# app.css 重复（文本出现，含注释/内联；不是独立 rule 数）
for c in more-panel appearance-opt export-choice search-pop appearance-pop export-menu toast; do
  printf '%-16s %s\n' "$c" "$(grep -c -- "$c" web/src/styles/app.css)"
done
# => more-panel 31, appearance-opt 21, export-choice 19, search-pop 7, appearance-pop 5, export-menu 4, toast 4

# 色板 id 清单出现处
grep -rn -E "'fog'|'moss'|'tide'|'clay'|'dusk'|'rose'" src web/src --include='*.ts' --include='*.tsx' --include='*.rs' | grep -i palette
```

说明：以上「出现次数」用 `grep` 统计，可能包含注释或字符串常量（例如 `export.ts` 内嵌的导出 runtime 脚本字符串）；§0 表中已尽量按人工复核分类。色板 CSS 的 `html[data-palette=...]` 有 5 个浅色块 + 10 个深色块（`fog` 用 `:root`/默认深色块，无独立块），swatch 6 行另计。`app.css` 的 30 个 ≥3 次 selector 是粗脚本结果，只用于说明「多轮叠写」现象，不是精确的 CSS rule 统计。
