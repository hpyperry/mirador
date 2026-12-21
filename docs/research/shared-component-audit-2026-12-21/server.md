# Rust/server 重复实现只读审计报告（task-15）

- 审计工作目录：`/tmp/mirador-audit-server`（detached `9f299fc`）
- 范围：`src/server.rs`、`src/server/*.rs`、`src/offline.rs`、`src/render.rs`、`src/plugin.rs`、`src/plugins/`、`src/settings.rs`、`src/settings_link.rs`、`src/instance.rs`、`src/trust.rs`、相关测试与 `web/src/islands/export.ts` 的 Rust 侧交界
- 方式：静态阅读 + 只读计数/相似度扫描；**没有构建、没有启动服务、没有运行测试、没有修改任何 tracked 文件**（本文件是唯一新增的未跟踪文件）
- 明确排除：本轮 `copy-feedback` 改造本身。凡与 copy 反馈 UI 直接相关的部分只在 §5 记录既有重叠，不作为本轮重构建议
- 文中测试名只是静态定位的验证锚点，未执行；执行前请以实际 `cargo test` 输出为准

## 0. 结论摘要

**最值得先做的是一条低风险、边界清楚的顺序：**

1. **S5**：先把逐字重复的小 helper 收口（`now_unix`、随机 token、`descriptor`、`escape_html`、`root_name` 等），成本最低。
2. **S2 + S3**：把 16 处手拼 `Response::builder()` 和 23 个 asset handler wrapper 收口；顺带修掉设置页 `ping`/`check_profile`/`lock` 三个响应漏 `X-Content-Type-Options: nosniff` 的“各自为政”。
3. **S1**：`page.rs::html_page` 与 `settings_ui.rs::settings_document` 共用 document head / theme boot / asset URL 生成器；`font_preloads` 现在放在 `settings_ui.rs` 却被 `page` 用，方向本身就反了。
4. **S4**：配置文件原子写、0600 私有写、文件锁至少有 7 处独立实现；这是最有价值但也是最需要小步验证的一项。
5. 之后再做 **S9/S8/S7/S11** 这类小范围去重，**S6** 的离线导出两套生成器先只做本地模板抽取/一致性测试，**S10** 的 3584 行集中测试最后动。

**不建议现在抽象的东西**（详见 §4）：通用 TTL store、把 `render.rs` 与 `offline.rs` 的 HTML 扫描器合并、把 `settings_ui` 的 disclosure 模板全面 builder 化、把服务端与 `web/src` 的 icon/theme/palette 表在 Rust 侧强行统一。它们要么语义差异真实存在，要么收益低于回归成本。

**量化概览：**

| 信号 | 数据 |
|---|---|
| `Response::builder()` 直接构造 | 16 处（server.rs 9、page.rs 1、settings_ui.rs 6） |
| asset route handler wrapper | main origin 15 个、settings origin 8 个（合计 23） |
| 原子写/私有写/文件锁独立实现 | 原子写约 10 处、私有写 3 处、文件锁 7 处 |
| 两份 HTML document shell 模板 | `page.rs:869-889` vs `settings_ui.rs:2249-2269` |
| 集中测试模块 | `server.rs:3159-6742`，3584 行，64 个 `#[tokio::test]` + 19 个 `#[test]` |
| 两份 copy UI 脚本 | `offline.rs:649-729`（约 3.1 KB） vs `export.ts:513-591`（约 3.1 KB） |

## 1. 候选总览

优先级：**P1** = 下一批值得做、边界清楚；**P2** = 可排期；**P3** = 暂缓/只记录。
工作量为人日感观估算（S≈2–4h，M≈0.5–1d，L≈1d+）。

| 编号 | 优先级 | 候选 | 核心证据 | 建议落点 | 工作量 | 风险 |
|---|---|---|---|---|---|---|
| S1 | P1 | HTML document shell / theme boot / asset URL 生成器 | `server/page.rs:869-889,972-986` vs `server/settings_ui.rs:2249-2269,2274-2294`；`font_preloads` 在 settings_ui 却在 page 使用 | 新 `src/server/document.rs` | M | 中 |
| S2 | P1 | HTTP 响应/错误响应构造器 | 16 处 `Response::builder()`；3 个设置页 ad hoc 响应漏安全头；15 处 `plain_error(NOT_FOUND, "页面不存在", …)` | 新 `src/server/http.rs` | S–M | 低–中 |
| S3 | P1 | 23 个 asset handler wrapper 与两份 asset 路由表 | `server.rs:475-516,610-891` vs `server/settings_ui.rs:251-272,284-351` | 新 `src/server/asset_routes.rs` | S | 中 |
| S4 | P1 | 配置文件原子写、私有写、文件锁 | `instance.rs`、`settings.rs`、`settings_link.rs`、`trust.rs`、`plugin.rs`、`settings_ui.rs` 共约 20 个重复站点 | 新 `src/fsutil.rs` | M–L | 中–高 |
| S5 | P1 | 逐字/近逐字重复 helper 批处理 | `now_unix`×2、token/hex×3、`descriptor`×2、`escape_html`×2、`root_name`×2 等 | 新 `src/util.rs` + 删除重复 | S | 低 |
| S6 | P2 | 离线包/单文件导出的两套页面模板、CSS、字体、脚本 | `offline.rs:1218-1220` vs `1243-1245`（逐字相同）；`OFFLINE_PAGE_SCRIPT` vs `EXPORT_COPY_SCRIPT`；CSS/字体漂移 | `offline.rs`（本地）；跨语言先做一致性测试 | 本地 S；统一 M–L | 中（copy 部分等本轮结束） |
| S7 | P2 | 文本嗅探、扩展名判定、offline 安全路径 | `server.rs:2874-2886` vs `search.rs:575-588`；md/html/skip 判定多处；`offline.rs:327-357` | `encoding.rs` + 小 `file_types` helper | S | 低 |
| S8 | P2 | source 语言标签表与 highlight 语言表两份维护 | `server/source.rs:358-414` vs `415-463` | `server/source.rs` 单表 | S | 低 |
| S9 | P2 | 端口尝试 + TLS `axum::serve` 样板 | `server.rs:1381-1404` vs `settings_ui.rs:218-242`；3 处 TLS serve 分支 | 新 `src/server/listen.rs` | S | 低 |
| S10 | P2 | 3584 行集中 tests + shared test support + offline zip helper | `server.rs:3159-6742`；`offline.rs` 9 处 `ZipArchive::new` | 新 `src/server/tests/`、`test_support` | M | 中（机械大 diff） |
| S11 | P2 | 搜索表单/搜索 URL 构造的小重复 | `page.rs:658-686` vs `search.rs:184-200,301-313` | `search.rs` 导出 helper | S | 低 |

---

## 2. P1 候选详情

### S1（P1）HTML document shell / theme boot / asset URL：两套页面外壳各自演化

**重复证据**

- 两个完整 HTML 文档外壳：`src/server/page.rs:869-889`（`html_page`）与 `src/server/settings_ui.rs:2249-2269`（`settings_document`）都包含 doctype、`<head>`、字体 preload、theme/palette 引导内联脚本、`markdown.css`/`app.css`/`app.js`、`<link rel="icon" href="data:,">`。
- 内联 theme boot 脚本几乎逐字相同：`page.rs:875-883` vs `settings_ui.rs:2255-2263`；唯一差异是 palette 白名单把 `tide` 放在显式列表里还是交给 `else`，以及顺序：
  - `page.rs:881`：`'fog'||'moss'||'clay'||'dusk'||'rose'`，否则 `tide`
  - `settings_ui.rs:2261`：`'fog'||'moss'||'tide'||'clay'||'dusk'||'rose'`
  - 同一 palette 列表在 `offline.rs:1194-1197`、`web/src/islands/export.ts:641-645` 再各有一份（后两者属 S6/前端审计）。
- `font_preloads` 定义在 `settings_ui.rs:2225-2238`，但 `server.rs:66` 把它 import 给 `page.rs:871` 使用；**共享外壳的 helper 放在 settings 子域里**，谁引用谁已经倒置。
- asset URL 字面量 `"/_assets/{name}?__mirador=asset&v={version}"` 在 `page.rs:857,864,884,886,888` 与 `settings_ui.rs:2235,2264-2267` 共 9 处手工拼接；改 query 约定要同时改两处外壳。
- 响应头/CSP 也重复：`page.rs:972-986` 与 `settings_ui.rs:2274-2294` 都从头设置 `CONTENT_TYPE/CONTENT_LENGTH/CACHE_CONTROL/nosniff` 和 `csp_header`；settings 额外加 `frame-ancestors 'none'`、`X-Frame-Options: DENY`、`Referrer-Policy: same-origin`（这部分与 S2 有交叉）。

**建议边界**

- 新增 `src/server/document.rs`（或 `shell.rs`），拥有：
  - `const PALETTES: &[&str]` / theme key 常量；
  - `font_preloads(version)`（从 settings_ui 搬出）、`asset_href(name, version)`；
  - `theme_boot_script(nonce) -> String`（从 `PALETTES` 生成，消灭四份手写白名单）；
  - `document_head(version, nonce, title, extra_head, ...)` 或进一步 `document_shell(...)`；
  - 把“公共 head 片段”和“settings 额外 head/body 属性”分开，settings 的 `robots noindex`、`frame-ancestors`、`X-Frame-Options` 作为参数/额外头保留。
- 可以采用两步：先抽 `theme_boot_script`+`font_preloads`+`asset_href`（不改模板）；再抽完整 `<head>`。不需要把 `html_page` 的 topbar/nav 等 body 模板整体泛化。

**写范围**

- 新增 `src/server/document.rs`
- 改 `src/server/page.rs`、`src/server/settings_ui.rs`、`src/server.rs`（import 调整）
- `tests/code-size-baseline.json` 收紧（若行数下降，必须 `--update`）
- 不需要改 `offline.rs` 的独立离线页模板（S6 单独处理）

**风险**

- 中。测试里大量 `html.contains("…")` 断言，属性顺序、空白、nonce/CSP 变化都可能影响；settings 的 CSP/Frame 头不能丢；theme script 必须行为等价（`system`/`light`/`dark`、palette 非法值回退 `tide`、`try/catch`）。
- 不要让 settings 页的 `data-page="settings"`、`data-islands="settings"`、standalone class 被通用化掉。

**验证锚点**

- `cargo test page_head_is_shared_across_page_types`（`server.rs:3965`）
- `cargo test assets_and_source_highlight_class`（`server.rs:6301`）、`font_assets_and_versioned_app_css`（6241）
- `cargo test settings_link_reopens_until_replaced_and_lock_clears_session`（3492）
- `node tests/run-feature.mjs layout settings export baseline`

---

### S2（P1）HTTP 响应/错误响应构造器分散，安全头不一致

**重复证据**

- `Response::builder()` 共 16 处：`server.rs:908,920,1917,1933,2194,2232,2376,2396,2766`；`page.rs:972`；`settings_ui.rs:395,2274,2364,2385,2407,2490`。
- 成对的近乎复制：
  - `asset_response`（`server.rs:907-916`）与 `asset_response_owned`（`918-928`），仅 `Bytes::from_static`/`Bytes::from` 与 length 计算不同；
  - `plain_error`（`1927-1941`）、`json_response`（`2192-2202`）、`text_response`（`2393-2404`）都重复 `CONTENT_TYPE/CONTENT_LENGTH/CACHE_CONTROL: no-store/X-Content-Type-Options`；
  - `temporary_redirect`（`1916-1925`）、`redirect`（`2375-2383`）、`redirect_see_other`（`settings_ui.rs:394-402`）重复 Location + Content-Length + Cache-Control 组合。
- **安全头各自为政的实际证据**：settings 页的三个 ad hoc 响应只设置了部分头：
  - `settings_ui.rs:2384-2391`（`ping=1`）只有 text/plain + no-store，没有 `X-Content-Type-Options`，也没有 `Content-Length`；
  - `settings_ui.rs:2407-2412`（`check_profile`）只有 JSON + no-store，没有 `nosniff`/length；
  - `settings_ui.rs:2490-2494`（`settings_lock` 的 204）只有 no-store + empty body，没有 `nosniff`。
  - 而共享 helper（`plain_error`/`text_response`/`json_response`）都会带 `nosniff`。这足够说明“手拼 builder”已经产生可观察的不一致。
- 错误响应字面量重复：`plain_error(StatusCode::NOT_FOUND, "页面不存在", ...)` 在 `settings_ui.rs` 出现 **15 次**（281,288,299,307,315,323,331,339,349,2314,2320,2376,2453,2517,2523）；`METHOD_NOT_ALLOWED` 相关 3 次（2317,2456,2520）。`settings_not_found` 也只是其中一个特例。
- `nav.rs:315-345` 的错误分支通过 `(status, &str).into_response()` / `Json` 直接返回，与其余响应头策略没有共享入口（这里是否补 no-store 需单独确认，不代表要改行为）。
- 错误页主体只有 `page.rs:989-1024` 的 `error_page` 一个入口；`interstitial_page`（`server.rs:2644-2676`）与 `settings_session_ended_page`（`settings_ui.rs:2297-2306`）是不同语义的专用卡片，**不需要**强行合并成通用错误页。

**建议边界**

- 新增 `src/server/http.rs`（或 `response.rs`），提供一组最小的响应构造器：
  - `html_response(status, html, is_head, nonce, security_level, extra_headers)` 或拆成 `html_headers(...)`；
  - `text_response(status, body)`（兼容现有签名，body 为 `impl Into<String>`）；
  - `json_response(status, impl Serialize)`（当前只接 `serde_json::Value`，可先保持）；
  - `empty_response(status)`（204/304 用，明确是否加 no-store）；
  - `redirect_response(status, location, cache_policy)`（301 与 302/303 的 Cache-Control 策略不同，用参数显式区分）；
  - `asset_response(bytes: impl Into<Bytes>, mime)`（合并 static/owned 两版）；
  - 可选：`not_found(is_head)` / `method_not_allowed(is_head)` 消掉 settings 的 15+3 处字面量。
- 先只做 `settings_ui` 的 3 个 ad hoc 响应与 `asset_response` 合并，再替换公共 helper，最后再动 `page`/`html` 的响应构造。

**写范围**

- 新增 `src/server/http.rs`
- 改 `src/server.rs`、`src/server/page.rs`、`src/server/settings_ui.rs`（`nav.rs`/`browse.rs` 视需要）
- `tests/code-size-baseline.json`

**风险**

- 低–中。行为变化：`ping`/`check_profile`/`lock` 会多出 `X-Content-Type-Options: nosniff`（建议加，但需要确认测试没有断言 header 缺失）；`Content-Length` 补上后 HEAD 行为仍要正确（`plain_error` 已有 is_head 分支）；301 `/dir` 重定向是否保留无 cache 头、302 HTML 跳转的 `no-store`、303 settings 跳转的 no-store 都是有意策略，不能一刀切。
- `settings_asset_*` 的 404 路径会改走 `not_found()`，要保证 `is_head=false` 与当前一致（当前就是 false）。

**验证锚点**

- `cargo test html_trusted_document ...`、`cargo test html_untrusted_redirects_to_second_origin`（`server.rs:4338`）
- `cargo test settings_link_reopens_until_replaced_and_lock_clears_session`（3492）
- `cargo test font_assets_and_versioned_app_css`（6241）、`assets_and_source_highlight_class`（6301）
- `node tests/run-feature.mjs settings export baseline`

---

### S3（P1）23 个 asset handler wrapper 与两份 asset 路由表

**重复证据**

- main origin：`server.rs:475-516` 注册 15 条 `/_assets/...` 路由，`610-891` 是 15 个结构完全相同的 handler；settings origin：`settings_ui.rs:251-272` 注册 8 条，`284-351` 是 8 个相同结构的 handler。
- 每个 handler 都重复同样的 5 个 extractor 参数（`State/Method/Uri/Headers/Query`，settings 只有 Query）和 `asset_or_file(...)` / `if internal_marker(&query)==Some("asset") { ... } else { plain_error(...) }`。
- 两套路径有 8 条重叠（`markdown.css`、`app.css`、`app.js`、4 个字体、2 个 material symbols 字体等）；`app.css` 是动态生成（`crate::assets::app_css()`），其余是 `&'static [u8]`，路由和响应表各自维护。
- `asset_response`/`asset_response_owned`（`server.rs:907-928`）已经只有类型差异，却要两套分支（见 S2）。
- `asset_or_file`（`server.rs:892-905`）的 main origin 未带 marker 时回退 `handle(...)`（真实文件优先），settings 未带 marker 则 `plain_error(404)`；这是需要保留的行为差异。

**建议边界**

- 新增 `src/server/asset_routes.rs`（避免与 `src/assets.rs` 混淆），集中定义 asset 清单：
  ```rust
  enum AssetSource { Static(&'static [u8]), AppCss }
  struct AssetSpec { label: &'static str, source: AssetSource, mime: &'static str }
  ```
  两个 origin 共用同一清单；为 main origin 保留“未带 marker => 回退 `handle`”，为 settings origin 保留“未带 marker => 404”。
- 最小实现可以先用宏生成 handler（保留每个 route 的静态路径与原有 handler 名称），再择机改表驱动；这样单次 diff 小。
- `S1` 的 `asset_href(name, version)` 与注册表共享文件名常量，避免 head 里拼的 URL 和路由表再漂移。

**写范围**

- 新增 `src/server/asset_routes.rs`
- 改 `src/server.rs`、`src/server/settings_ui.rs`
- 若同时改 asset URL 字面量，牵涉 `src/server/page.rs`（与 S1 同文件，顺序做）
- `tests/code-size-baseline.json`

**风险**

- 中。`/_assets/app.css` 不带 marker 时在 main origin 可能命中真实根文件，这是 `internal_routes_require_marker_and_real_files_win`（`server.rs:6168`）钉住的语义；改表驱动时若统一成 404 会破坏它。`app.css` 需 `asset_response_owned` 路径。响应必须继续带 `Cache-Control: public, max-age=31536000, immutable`、`nosniff`、正确 MIME/Length。

**验证锚点**

- `cargo test internal_routes_require_marker_and_real_files_win`（6168）
- `cargo test font_assets_and_versioned_app_css`（6241）
- `cargo test assets_and_source_highlight_class`（6301）
- settings asset 路由相关单测 + `node tests/run-feature.mjs settings baseline export`

---

### S4（P1）配置文件原子写、私有写、文件锁：6 个模块各自实现

**重复证据**

| 类型 | 位置 |
|---|---|
| 私有写（0600） | `instance.rs:908-926`；`settings_link.rs:278-295`；`server/settings_ui.rs:656-670` |
| 临时文件 + rename + 读回 fallback | `instance.rs:367-376, 421-427, 441-447, 611-617, 655-661`；`settings.rs:205-211`；`trust.rs:111-117`；`settings_link.rs:67-72, 157-162`；`plugin.rs:1136-1143`（commit）及 `1184-1185`（写 temp）；`settings_ui.rs:743-795`（TLS 双文件，语义略有不同） |
| 文件锁打开/获取（`try_lock` 重试 400×5ms） | `settings.rs:175-203`；`settings_link.rs:171-190`；`instance.rs:871-893` |
| 文件锁（阻塞 `file.lock()`） | `trust.rs:58-71`；`plugin.rs:1106-1120` |
| 文件锁（立即 `try_lock`，进程级） | `server/settings_ui.rs:15-31`；`instance.rs:471-496` |

- 三个 `write_private` 的差别只是返回值类型（`anyhow::Result` vs `Result<(), String>`）和参数是 `&str`/`&[u8]`；`settings.rs`/`trust.rs`/`plugin.rs` 的配置写盘则直接用 `std::fs::write`（默认权限），而 `instance.rs`/`settings_link.rs` 用 0600——是否刻意不同没有注释说明，属于需要明确的策略差异。
- 读回 fallback 有三套：`instance.rs`/`settings_link.rs` 用已有 `text` 重写；`settings.rs:208`、`trust.rs:114` 是 `std::fs::read_to_string(&temp).unwrap_or_default()`（如果 temp 读失败会写出**空文件**）；`plugin.rs:1138-1142` 则是 `read_to_string(&self.temp).map_err(...)?`（读失败直接报错）。同样是复制出来的行为分歧，抽公共函数时应统一并明确选哪种（建议直接保留内存中的 text，或至少读失败时报错而非写空）。
- `settings_link.rs:157-162` 的 move 流程、`instance.rs` 的 5 处 runtime 写盘、`trust.rs`/`plugin.rs` 的配置写盘都在重复同样的“写临时文件 -> rename -> 失败就回写目标”逻辑。
- 测试侧目前没有专门的原子写/锁 helper；`server.rs` 的 `settings_link_reopens...`（3492）与 `open_and_zip_token_quotas_are_bounded`（6482）是覆盖相关行为的主要锚点。

**建议边界**

- 新增顶层 `src/fsutil.rs`（`pub(crate)` 或 `pub`，放在 `lib.rs` 方便全部模块使用），第一版只提供：
  ```rust
  pub fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()>;
  pub fn write_atomic(path: &Path, bytes: &[u8], private: bool) -> std::io::Result<()>;
  pub fn open_lock(path: &Path) -> std::io::Result<std::fs::File>;
  pub fn lock_with_retry(file: &std::fs::File) -> std::io::Result<()>; // 400×5ms，保留现状
  ```
  - `write_atomic` 自行推导 `path.with_extension("toml.tmp")`（对 `settings.toml`/`settings-link.toml`/`trust.toml`/`plugins.toml`/`{code}.toml` 都成立）；如需自定义 temp 名可加参数；调用点保留自己的 `.with_context(...)` 中文错误前缀。
  - 阻塞式锁（`trust.rs`/`plugin.rs`）与立即 `try_lock`（进程锁/实例锁）可以使用不同 wrapper；不要强行只留一个超时策略。
  - **不要把** TLS 双文件暂存 + 校验证书的两阶段流程、`settings.rs` 的专门写锁顺序一起塞进第一版 `write_atomic`；它们有额外事务语义。
- 建议实施顺序：`write_private` → 原子写（纯替换）→ 锁 helper；每一步单独跑测试。

**写范围**

- 新增 `src/fsutil.rs`，`src/lib.rs` 增加 `mod fsutil;`
- 改 `src/instance.rs`、`src/settings.rs`、`src/settings_link.rs`、`src/trust.rs`、`src/plugin.rs`、`src/server/settings_ui.rs`
- 与 S1/S2/S3 在 `settings_ui.rs` 有同文件交叉（`write_private_file` 与 import）；建议 S4 的 settings_ui 改动合并到 S1/S2/S3 之后，或让同一 owner 串行处理
- `tests/code-size-baseline.json`

**风险**

- 中–高（尽管是纯机械抽取）。持久化行为、文件权限（`OpenOptions::mode` 只影响新建文件，不会改已有文件权限）、Windows `rename` 覆盖失败后的回退、rename 跨卷、锁超时/阻塞语义、中文错误文案都影响用户可见设置流程；务必保持 `write_private` 的 0600 语义，并在抽离前补“读回 fallback 保留内存内容”的行为测试。
- 现有并发/锁测试较薄，建议至少补：
  - 新建私有文件权限 0600（unix）；
  - rename 失败 fallback 写出完整内容；
  - 锁重试/超时行为（可用小超时或可注入延迟）。

**验证锚点**

- `cargo test settings_link::tests instance::tests settings::tests trust::tests plugin::tests`
- `cargo test settings_link_reopens_until_replaced_and_lock_clears_session`（3492）
- `node tests/run-feature.mjs settings plugins baseline`

---

### S5（P1）逐字/近逐字重复 helper 批处理

这些是成本最低、几乎无行为风险的去重，可与 S4 一起做，也可单独一个小 PR：

| 重复项 | 位置 A | 位置 B | 证据 | 建议 |
|---|---|---|---|---|
| `now_unix()` | `src/settings_link.rs:38-43` | `src/instance.rs:583-589` | 逐字相同（相似度 1.000） | 顶层 `util::now_unix()`，两处调用可保留薄 wrapper |
| `random_session_token()` / `random_token()` | `src/server.rs:3098-3106` | `src/settings_link.rs:229-237` | 逐字相同（32 字节 hex）；`random_nonce()`（`server.rs:3108-3116`）是同一模式 16 字节 | `util::random_hex(bytes)`，保留 `random_nonce` 命名或替换调用 |
| `descriptor()` | `src/plugin.rs:561-578` | `src/plugins/mod.rs:71-87` | 逐字相同（相似度 1.000） | 删除后者，`plugins` 模块直接 `use crate::plugin::descriptor` |
| `escape_html()` | `src/server.rs:3056-3073` | `src/offline.rs:70-83`（`escape_html_attr`） | 五个字符映射完全相同，仅函数名不同 | 顶层 `html_escape::{escape_html, escape_html_into}`（或者 `text::escape_html`），两处共用；保留 `escape_html_into` 给 source 构建器 |
| `nav_root_name()` / `root_name()` | `src/server/nav.rs:74-80` | `src/server/page.rs:188-196` | 根目录名 + `"docs"` fallback 逐字相同（相似度 0.964） | 统一成 `root_display_name(&Path)`，`root_name(state)` 变为薄包装 |
| `sha256_hex()` / `short_hash()` | `src/settings_link.rs:239-246` | `src/instance.rs:318-326` | 同一个 SHA-256 + hex 循环，只是一个取全部、一个取前 6 字节 | `util::sha256_hex_prefix(text, bytes)`，包一层即可，**保持短 hash 长度 12** |
| `format_unix()` / `format_mtime()` | `src/settings_link.rs:259-276` | `src/server.rs:3118-3129` | 都做 `current_local_offset().unwrap_or(UTC)` + 同格式 `YYYY-MM-DD HH:MM[:SS]` | 可选：`timeutil::format_local(secs/system_time, with_seconds)`；非必须，可留到 S8/S9 一起 |

附：`plugin.rs` 的 `resolve_program`（`867-880`）与 `resolve_manifest_program`（`882-898`）已经复用 `executable_path`，无需再拆；`render.rs:16-29` 的 `URL_SEGMENT_SET` 与 `server.rs:180-192` 的 `PATH_SEGMENT_SET` 仅差是否编码 `:`，见 S7，不要为了“看起来统一”直接把 `:` 加进 server 编码集合（现有中文/空格测试会变，并且 URL 语义可能变化）。

**写范围**

- 新增 `src/util.rs`（或 `src/html_escape.rs` + `src/util.rs`）
- 改 `settings_link.rs`、`instance.rs`、`server.rs`、`offline.rs`、`nav.rs`、`page.rs`、`plugins/mod.rs`、`plugin.rs`
- `tests/code-size-baseline.json`（若 server.rs 行数下降需收紧）

**风险**

- 低。注意模块可见性（`offline.rs` 是公开模块，`escape_html` 需 `pub(crate)` 或 `pub`）；`random_session_token` 与 `random_nonce` 长度不同，不能直接合并成一个固定长度函数而不留参数；`descriptor` 删除后确认 `plugins/*.rs` 的 `use` 导入路径通过。

**验证锚点**

- `cargo test`（所有既有测试，纯去重）
- `cargo fmt --all --check`、`cargo clippy --all-targets -- -D warnings`、`node tests/check-code-standards.mjs`

---

## 3. P2 候选详情

### S6（P2）离线导出：两套 HTML 模板/样式/字体/脚本在各自演化

**重复证据**

- `offline.rs` 内两处 **逐字相同** 的离线页模板（仅 title 变量来源不同）：
  - Markdown 页：`offline.rs:1218-1220`（title 来自 `1213-1217`）
  - 目录页：`offline.rs:1243-1245`（title 来自 `1241-1242`）
  - 两个 `format!` 字面量长度均为 560，逐字节相等；都包含同一 `<html>`/`<head>`/`<body>`/`{OFFLINE_PAGE_SCRIPT}` 结构。
- 离线包（Rust）与单文件导出（TS）是两套独立生成器：
  - copy UI 脚本：`src/offline.rs:649-729`（`OFFLINE_PAGE_SCRIPT`，含 `addCopyUi` + `legacy` + `copyText`）vs `web/src/islands/export.ts:513-591`（`EXPORT_COPY_SCRIPT`，含 `legacyCopy`/`setIcon`/`setState`/点击委托）。两者各约 3.1KB，交互细节已经不一致（export 有图标状态与 `data-mirador-markdown` 守卫；offline 用 256KB 阈值决定是否 `highlightElement`）。
  - 离线附加 CSS：`offline.rs:647`（`OFFLINE_EXTRA_CSS`）vs `export.ts:1562-1577`（`extra`）：export 多了 `-webkit-print-color-adjust`、`@page`、print 强制浅色；offline 没有。这是已经在发生的漂移。
  - 字体内嵌：`offline.rs:630-645`（`offline_fonts_css`）vs `export.ts:440-458`（`embeddedExportFontFaces`）：同样三个 face、同一 `data:font/woff2;base64` 策略，两套格式化/启用条件判断。
  - palette/theme 白名单：`offline.rs:1194-1197`、`page.rs:881`、`settings_ui.rs:2261`、`export.ts:641-645`。
- **注意**：copy UI 正是本轮 `copy-feedback` 改造对象；本轮**不在** S6 里提出 copy 交互方案。

**建议边界**

- 立即安全的一步：在 `offline.rs` 内把两处 560 字节模板抽出 `fn offline_doc_page(prefix: &str, title: &str, body: &str, theme: &str, palette: &str) -> String`，这是纯局部抽取，无跨语言影响。
- 跨 Rust/TS 的两套生成器，不建议本轮做“唯一生成器”：若共享 JS 模板需要构建期代码生成或让服务端执行 TS，侵入大且会与 copy-feedback 冲突。更现实的下一步是：
  1. 定义一组 **一致性测试**（同一篇带代码块/链接的 Markdown + 同 theme/palette，分别跑 `offline::build_zip` 与 export.ts 的离线/单文件输出），断言共有不变量（`data-theme`/`data-palette`、`.copy-btn`/`.code-bar` 结构、字体 `@font-face` 数量与 family、CSS 关键选择器、未内嵌清单等）；
  2. 等 copy-feedback 合并后，再决定把 `OFFLINE_PAGE_SCRIPT` 与 `EXPORT_COPY_SCRIPT` 的公共部分抽成一个生成源码（例如由 TS 源码生成字符串并同步到 Rust 测试夹具），或明确声明两套并存并测试差异。
- `offline.rs` 里的 `safe_file`/`safe_dir`（327-357）与 `build_zip` 是本地可读性/去重问题，见 S7。

**写范围**

- 第一步只改 `src/offline.rs` 及 `offline.rs` 测试
- 一致性测试若落地：`tests/features/export.test.mjs` 或 Rust 侧小 fixture；跨语言改动需与 task-14 协调
- 不要在本轮改 `web/src/islands/export.ts` 的 copy 逻辑

**风险**

- 本地模板抽取：低。
- 跨语言统一：中–高；两套功能的输入/限制/提示不同（离线包 vs 单文件），强行单源可能把行为差异误抹平；copy-feedback 尚未合并，先等它稳定。

**验证锚点**

- `cargo test offline::tests`（9 个测试；`build_zip_handles_chinese_markdown_links` 等）
- `node tests/run-feature.mjs export`
- 若加测试：`build_zip_encodes_hash_and_ampersand_names`（`offline.rs:1484`）、`build_zip_directory_listing_encodes_special_names`（`1527`）

---

### S7（P2）文本嗅探、扩展名判定与 offline 安全路径的分散实现

**重复证据**

- **文本嗅探两份**：
  - `server.rs:2874-2886` `sniff_text`（异步，512 字节，`allow_bom` 控制 UTF-32/UTF-16 检查）
  - `search.rs:575-588` `sniff_text_sync`（同步，512 字节，**无条件** 做 UTF-32/UTF-16 检查）
  - 核心逻辑相同；差异只在 BOM 检查是否受 `allow_bom` 控制，应在抽公共函数时明确记录，而不是继续各写一份。
- **扩展名/目录跳过规则四处**：
  - markdown 判定：`server.rs:2794-2795, 2810, 2894-2895`、`search.rs:439, 572`、`nav.rs:61`、`source.rs:368, 452`
  - HTML 判定：`server.rs:2815-2821`、`plugins/html.rs:30-38`、`offline.rs:137-146`
  - 隐藏目录/`SKIP_DIRS`：`browse.rs:254`、`nav.rs:107, 166`、`search.rs:590-595`、`offline.rs:1013`
  - 这些规则目前多数只有 1–2 行，且各函数上下文不同（列出目录时是否支持 safe、nav 的 `allow_hidden` 例外等），不建议做“大而全文件类型框架”；只抽纯判断函数（如 `file_types::is_markdown_ext(ext)`、`is_html_ext(ext)`、`is_skipped_dir(name)`）。
- **offline 安全路径**：`safe_file`（`offline.rs:327-341`）与 `safe_dir`（`343-357`）除“要求是文件/目录”外逐字相同（相似度 0.962）；合并为 `safe_path(root, root_canon, rel, want_dir)` 即可。
- 另：`escape_html_attr` 与 server `escape_html` 的关系见 S5；`render.rs:16-29` 的 `URL_SEGMENT_SET` 与 `server.rs:180-192` 的 `PATH_SEGMENT_SET` 差 `:` 一项，`offline.rs:386-419` 又有第三套手写 `encode_url_segment`（非 ASCII 不编码）。**不要**直接合并三套 URL 编码：它们有真实的输出差异和测试（`offline.rs:1333-1347` 断言中文 href 原样，`offline.rs:1484-1497` 断言 `%23`/`%26`），如需收口应先写清每套的编码政策并加对照测试。倾向只在未来抽“编码字符集常量 + 命名”，不统一行为。

**建议边界**

- `src/encoding.rs` 增加 `pub(crate) fn sniff_text_prefix(prefix: &[u8], allow_bom: bool) -> bool`（纯函数）；`server.rs::sniff_text` 与 `search.rs::sniff_text_sync` 各自保留文件 IO（async/sync）但共用判定。
- 可选 `src/server/file_types.rs`：`is_markdown_ext`、`is_html_ext`、`is_skipped_dir_name`、`file_ext_lower`；仅替换明确相同的判断，不把 `safe`、`allow_hidden`、media/archive 规则塞进去。
- `offline.rs` 合并 `safe_file`/`safe_dir`。
- URL 编码暂不合并，只在报告/注释标注三套政策；如果未来要抽，单独任务 + 对照测试。

**写范围**

- `src/encoding.rs`、`src/server.rs`、`src/server/search.rs`、`src/server/nav.rs`、`src/server/browse.rs`、`src/server/source.rs`、`src/offline.rs`（若加 `file_types.rs` 另计）
- `tests/code-size-baseline.json`

**风险**

- 低。`sniff_text` 的 `allow_bom` 差异是行为相关点；`search_text_candidate` 目前对已知扩展名直接放行，改判定顺序可能影响搜索行为，尽量只抽纯函数不改调用条件。offline `safe_file`/`safe_dir` 的目录/文件校验不能混淆。

**验证锚点**

- `cargo test search_resumes_in_batches_from_cursor`（5949）、`search_groups_docs_text_and_files`（5977）、`safe_search_skips_blocked_files`（6041）
- `cargo test legacy_encodings_preview_label_search_and_charset`（4170）
- `cargo test offline::tests`
- `node tests/run-feature.mjs search encoding`

---

### S8（P2）source 语言标签与 highlight 语言映射两份表

**重复证据**

- `src/server/source.rs:358-414` `source_language_label` 与 `415-463` `highlight_language` 各自维护一套扩展名分组（相似度约 0.938）：
  - 同样的分组同时出现在两处：`rs`→Rust/rust、`py`→Python/python、`js|mjs|cjs|jsx`、`ts|tsx`、`go`、`java`、`kt|kts`、`c|h`、`cc|cpp|cxx|hpp|hh`、`cs`、`rb`、`php`、`pl|pm`、`lua`、`sql`、`sh|bash|zsh|fish`、`yaml|yml`、`toml|ini|cfg|conf|properties`、`json`、`xml|html|htm|xhtml|xht`、`css`、`scss`、`sass`、`less`、`md|markdown`、`diff|patch` 等。
  - `Dockerfile|Containerfile`、`Makefile` 也各写一遍。
  - 差异：label 对 `info.kind == Markdown` 提前返回、对 `.mdx` 给 “MDX”，highlight 对 `.mdx` 给 markdown，`env` 只在 highlight 表里映射到 ini 等。

**建议边界**

- 在 `source.rs` 内改为一张 `const LANG_SPECS: &[LangSpec]`（`exts: &[&str]`, `label: &str`, `highlight: Option<&str>`, 可带 `names`），两个公开函数都从同一表派生；`md/store` 这两种特例仍在各自函数开头处理（`info.kind == Markdown`、`.mdx` 差异、未知回退 `"文本"`/`None`）。
- 不改 `file_icons.rs` 的 40 个图标映射（不同职责）；不引入前端 icon 映射合并。

**写范围**

- `src/server/source.rs`（必要时 `tests` 不变）
- `tests/code-size-baseline.json`

**风险**

- 低；用户可见标签与测试断言需逐项保持：`"C#"`、`"C++"`、`"LaTeX"`、`"Shell"`、`"文本"` 等，以及 `source_language_labels_are_friendly`（6096）的断言。未知扩展名行为必须保持：label 返回 `"文本"`，highlight 返回 `None`。

**验证锚点**

- `cargo test source_language_labels_are_friendly`（6096）
- `node tests/run-feature.mjs source`

---

### S9（P2）端口尝试与 TLS `axum::serve` 样板

**重复证据**

- `server.rs:1381-1404` `bind_html` 与 `settings_ui.rs:218-242` `bind_settings`：相同循环骨架（`0..N`、`checked_add`、跳过被占端口、`format_addr`、`TcpListener::bind`、`local_addr` 回填、`Option<(listener, port)>`），只有起始默认值（+1 vs +2）、跳过集合（main vs main+html）、失败是否打印 warning 不同（相似度 0.932）。
- TLS serve 三分支几乎逐字相同：
  - `server.rs:1288-1301` 主监听；
  - `server.rs:1307-1320` HTML 第二 origin；
  - `settings_ui.rs:193-201` settings origin。
  都是 `if let Some(acceptor) { axum::serve(TlsListener::new(listener, acceptor), app).with_graceful_shutdown(...) } else { axum::serve(listener, app).with_graceful_shutdown(...) }`。

**建议边界**

- 新 `src/server/listen.rs`（或放进 `src/server.rs` 的 `listen` 小模块）：
  - `async fn bind_first_available(host: &str, start: u16, tries: u16, excluded: &[u16]) -> Option<(TcpListener, u16)>`；`bind_html`/`bind_settings` 保留各自默认起始端口与 warning；
  - `async fn serve_optional_tls(listener, acceptor: Option<TlsAcceptor>, app, shutdown: impl Future<Output=()> + Send + 'static) -> io::Result<()>`；主/HTML/settings 三处复用。
- 不把 `validate_listen_preflight`（`settings_ui.rs:538-601`）的三段 bind 探测强行塞进同一函数：它只探测不保留 listener，且错误文案按端口种类区分。

**写范围**

- 新增 `src/server/listen.rs`；改 `src/server.rs`、`src/server/settings_ui.rs`
- 与 S1/S2/S3 在 `server.rs`/`settings_ui.rs` 有同文件交叉，建议放同一波次后段
- `tests/code-size-baseline.json`

**风险**

- 低。注意 settings 的 `shutdown` 是 `async move` future（`settings_ui.rs:170-192`），主服务器的 shutdown 来自 `broadcast::Receiver`，generic future 约束要能覆盖两者；`TlsListener` 的 `Drop`/连接超时测试仍在。端口冲突/默认端口行为保持：HTML 10 次、settings 10 次、`main_port`/`html_port` 排除。

**验证锚点**

- `cargo test tls_listener_idle_connection_does_not_block_plain_redirect`（6533）
- `cargo test html_origin_helpers_strip_ports_and_keep_ipv6`（4523）
- `cargo test html_untrusted_redirects_to_second_origin`（4338）
- `cargo test settings_link_reopens_until_replaced_and_lock_clears_session`（3492）

---

### S10（P2）3584 行集中测试模块 + 共享 test support + offline zip 读取 helper

**重复/各自为政证据**

- `server.rs:3159-6742` 一个 `#[cfg(test)] mod tests` 承载了全部 server 子域测试：**3584 行，64 个 `#[tokio::test]` + 19 个 `#[test]`**（合计 83）；`src/server/{browse,nav,page,search,source,settings_ui}.rs` 自身都没有测试模块。
- 共享 helper 都堆在 `server.rs` 的测试模块头部（`3173-3520` 约 353 行）：`fixture`、`write_zip`、`write_tar_gz`、`write_7z`、`archive_fixture`、`state`、`state_untrusted`、`state_with_trust`、`call`、`call_with_headers`、`nav_find`、`nav_child` 等；需要它们的测试都依赖这个巨模块。
- 测试里的重复样板：`String::from_utf8(body).unwrap()` 106 次，`call(app, Method::GET` 43 次、`call_with_headers` 14 次，`fixture()` 68 次，`app(state(` 67 次。不是全部都要包 helper，但至少 `call` 的返回体再转字符串、`fixture` 的构造适合共享。
- `offline.rs` 测试重复读 zip：9 处 `zip::ZipArchive::new`（1339、1385、1433、1475、1491、1509、1534、1550、1557）、4 次 `names: Vec<String>` 循环（1340、1386、1434、1510）以及多次 `by_name(...)+read_to_string`。
- `plugin.rs` 等测试也各自建小 fixture；没必要强行统一（它们的输入结构不同）。

**建议边界**

- 先把测试拆成按域的小模块，而不是继续塞 `server.rs`：
  - 在 `src/server/` 下新增 `tests.rs` 或其子目录（例如 `src/server/tests/{browse,nav,page,search,source,settings_ui,serve,html,archive}.rs`），每个 ≤1000 行；`server.rs` 只保留 `#[cfg(test)] mod tests;`。
  - 共享 helper 放 `src/server/test_support.rs`（`#[cfg(test)]`），统一 `fixture`、`state*`、`call*`、`write_zip`、`write_tar_gz`、`write_7z`、`archive_fixture`、`nav_find` 等；`pub(super)` 或 `pub(crate)` 按需。
  - 子模块私有函数测试可放到各自文件的 `#[cfg(test)] mod tests`；若要在集中 test 文件里测 `pub(super)` 的项，需要提升少量可见性或把对应测试移回该子模块。
- `offline.rs` 的 `mod tests` 内新增：
  - `fn zip_names(package: &BuiltPackage) -> Vec<String>`；
  - `fn read_zip_entry(package: &BuiltPackage, name: &str) -> String`。
  可去掉多段重复代码并让失败信息更清楚。
- 不要为了减少 `server.rs` 行数而把测试改成行为更弱的断言；纯移动 + 等价调用。

**写范围与门禁注意**

- 新增 `src/server/tests*.rs`、`src/server/test_support.rs`；改 `src/server.rs`（仅 `mod tests` 声明/helper 移除）；`src/offline.rs` 测试段
- **代码规模 ratchet**：`server.rs` 从 6742 降到 ~3200 后必须运行 `node tests/check-code-standards.mjs --update` 收紧基线；新建 `src/server/tests/*.rs` 尽量 ≤1000 行、无 >150 行函数；如果把测试塞进现有基线文件（`settings_ui.rs` 3083、`page.rs` 1026 等）会触发“超出基线值”，不要这样做。
- 风险：纯机械大 diff，合并冲突面最大（`server.rs` 尾部）；建议放在 S1–S9 全部合并之后。测试名/数量应保持一致，防止漏移。

**验证锚点**

- `cargo test`（测试数量/名称前后一致）
- `node tests/check-code-standards.mjs`（先只读校验，再 `--update` 收紧）
- `cargo fmt --all --check`

---

### S11（P2）搜索表单、占位文案与搜索 URL 的小范围重复

**重复证据**

- 占位文案和隐藏字段重复：`page.rs:658-686`（`topbar_search`）与 `search.rs:184-200`（`search_page_form`）都写：
  - `content_search` 决定 `"搜索文件名和内容"` vs `"搜索文件名"`；
  - `<input type="hidden" name="__mirador" value="search">` + `search_scope_input(dir)`；`search_scope_input` 已共享，但 form 结构、action/method/role 仍各写一份。
- 搜索 URL 构造重复：`search.rs:301-313` 的 `more_href` 在 `Some(dir)` / `None` 分支重复 `"/search?__mirador=search&q={}&cursor={}"` 且各自 `utf8_percent_encode(q, NON_ALPHANUMERIC)`；`page.rs:664-668` 又拼一次 `&dir=`。
- `page.rs` 的 `topbar_search` 还承担“图标按钮 + pop 面板”的额外结构，不能整个 form 原样复用；适合抽的是文案/隐藏字段/查询串这些小件。

**建议边界**

- 在 `search.rs`（已有 `search_scope_input` 和 `search_page_form`）导出：
  - `search_placeholder(content_search: bool) -> &'static str`；
  - `search_url(q: &str, dir: Option<&str>, cursor: Option<usize>) -> String` 或 `search_scope_query(dir)`；
  - `search_hidden_fields(dir)`（`__mirador` + 可选 `dir`）。
- `page.rs` 只复用这些片段，保留 topbar 的 pop 结构；`search.rs::render_search` 用 `search_url` 替换两段重复分支。这是小收益清理，优先级低于 S1–S5。

**写范围**

- `src/server/search.rs`、`src/server/page.rs`
- `tests/code-size-baseline.json`

**风险**

- 低；搜索表单/结果链接的 HTML 与 `href` 被大量测试/浏览器测试依赖，精确空白和转义不能变（`escape_html(q)`、`NON_ALPHANUMERIC` 编码顺序）。已有 `search_scope_input` 的调用方式保持。

**验证锚点**

- `cargo test search_groups_docs_text_and_files`（5977）、`search_resumes_in_batches_from_cursor`（5949）
- `node tests/run-feature.mjs search navigation`

---

## 4. P3：暂缓/不推荐（以及未发现问题的区域）

| 候选 | 证据 | 暂缓理由 |
|---|---|---|
| 通用 TTL token/session store | `server.rs:380-450` 的 `tokens`/`zip_tokens`；`settings_sessions`（`server.rs:228-243`）；`settings_link` | 四种 store 的淘汰语义不同：open token 按条数 1024 + 60s、zip token 按条数 8 + 总字节 256MB + `created` 顺序 + temp 文件 Drop 清理、settings session 绑定 link hash + 300ms lock + flash、link 文件是 unix 秒。抽象会隐藏关键策略；先只抽 S5 的 hex/rand 与时间 helper |
| 合并重启轮询循环 | `server.rs:1325-1355`（100ms 轮询 restart request）与 `settings_ui.rs:171-191`（150ms 轮询 stop/link expiry/main lock） | 信号源、失败计数、退出原因都不同；抽象收益低 |
| 合并 `render.rs`/`offline.rs` 的 HTML 扫描器 | `render.rs:102-155`（`<pre ...>` 锚点注入）vs `offline.rs:732-970`（属性解析、charset 插入） | 一个处理 comrak 已生成 HTML 的局部结构，一个是离线包完整 HTML 改写；共用会迫使做通用 parser，收益不抵风险 |
| settings_ui 的 disclosure/summary、size field 模板 builder | `settings_ui.rs:2034-2068` 等（5 个同结构 disclosure、2 个 size 字段） | `settings_ui.rs` 已是 3083 行基线；此类抽取适合下一次“拆 settings_ui”专项时做，不应作为本轮公共化起点 |
| 默认值来源统一 | `server.rs:199-201` `DEFAULT_EXPORT_MAX_*` vs `cli.rs:53-62` clap 默认值；`settings_ui.rs:543` 硬编码 `8000` vs `cli.rs:21` | 确实有两处来源，但影响仅在库调用/预检；可顺手在 S9 或 settings 清理时处理，单独开任务不值 |
| `plugin.rs::compose` 的 5 个 `PluginRecord` 字面量 | `plugin.rs:1215-1305` | 局部 helper 可读性提升有限；该文件不是当前主要瓶颈（1876 行基线） |
| `source_lines`/`source_lines_plain` 合并 | `server/source.rs:9-47` | 一个带 `#L` 锚点、一个无锚点，且都短；`source_chunked` 另有自己的行循环，强行合并会让轻量源码语义纠缠 |
| 前端/服务端 icon、palette、theme 表统一 | `page.rs:29-186` icon map vs `web/src/icons.tsx`；palette 4 处 | 跨语言需代码生成；AGENTS 已明确 `icon()` 只做旧名→Symbols 名映射；由 task-14 的前端审计覆盖，Rust 侧最多做 S1 的 palette 常量 |

**已检查但未发现实质重复的区域：**

- **cookie/session 解析与签发**：`settings_cookie_name`、`session_cookie`、`settings_session_state`（`settings_ui.rs:353-392`）与 cookie 构造（`2357-2372`）都只有一处，没有第二份 cookie 解析或 Set-Cookie 实现；`settings_link` 的 token/hash 校验也是独立的单点。无需为此新建 session 框架。
- **CSP / SVG sandbox**：`csp_header`（`server.rs:3075-3096`）与 `SVG_SANDBOX_CSP`（`server.rs:208`）各一处；settings 只是追加 `frame-ancestors 'none'`（`settings_ui.rs:2280-2285`）。
- **错误页主体**：`error_page`（`page.rs:989-1024`）是唯一 HTML 错误页入口；`plain_error` 用于静态 origin/settings API 错误；`interstitial_page` 仅用于 trust token 提示。语义不同，不建议合并。
- **`render.rs`**：除 URL 编码字符集与 server 有重叠外，没有模板字符串/HTML 外壳重复；`render_markdown` 与 `render_markdown_with_sourcepos` 共用 `render_markdown_inner`，已合理。
- **`plugin.rs`**：provider/contribution 类型化端口集中；`resolve_program`/`resolve_manifest_program` 已复用 `executable_path`；未发现第二套插件注册机制。仅 `descriptor` 与配置写锁/原子写重复（S4/S5）。
- **`browse.rs`/`nav.rs` 的目录遍历**：两者在“是否 safe、是否隐藏目录”等规则上确有重复判断（见 S7），但列表响应/目录树 payload 的结构差异大，不建议共享整个遍历。

---

## 5. 与本轮 `copy-feedback` / task-14 的重叠边界

- 任务明确排除“本轮 copy-feedback 改造本身”。当前基线里两套 copy UI 的既有重复已经记录在 S6：
  - `src/offline.rs:649-729`（`OFFLINE_PAGE_SCRIPT`）与 `web/src/islands/export.ts:513-591`（`EXPORT_COPY_SCRIPT`）；
  - 相关结构生成：`offline.rs:651-681`（`addCopyUi`）vs `export.ts:599-640`（`prepareCodeBlocks`）；
  - 相关 CSS：`offline.rs:647` vs `export.ts:1562-1577`。
- 这里只作为“后续可统一/需要一致性测试”的既有证据，**不建议在本轮 copy-feedback 提交中顺带重构**；等该改造合并稳定后，再由单独任务决定是否合一或加 parity 测试。
- 前端主题/palette、icon 映射、export.ts 内部重复由 task-14（audit-front）覆盖；本报告只标 Rust 侧共享点和跨语言漂移证据，不与其抢写范围。

---

## 6. 建议实施顺序、写范围与并行性

### 推荐顺序

1. **Wave 1（小、低风险、可立即验证）**：S5 纯去重批处理 → S2（HTTP helper + 15 个 404 字面量）→ S3（asset handler）。
   - S2/S3 可以同一个 PR（同读 `server.rs` + `settings_ui.rs`），避免兄弟 PR 改同文件。
2. **Wave 2（页面外壳与持久化）**：S1（document shell）与 S4（fsutil）尽量分两条线做；S1 只碰 `page.rs`/`settings_ui.rs` 的 head 与响应，S4 只碰写盘/锁与 import。若并行，请在合并时做一次 `settings_ui.rs` 的 rebase 复核。
3. **Wave 3（小范围语义去重）**：S9（listener）、S8（语言表）、S7（嗅探/扩展名）、S11（搜索表单）。
4. **Wave 4**：S6 的本地 `offline_doc_page` 抽取可随时做；跨语言 parity 测试等 copy-feedback 合并后；S10 测试拆分最后做（避免长生命周期分支与 `server.rs` 冲突）。

### 文件所有权建议（减少冲突）

- **A 线（main server / page / settings_ui / HTTP / assets）**：`src/server.rs`、`src/server/page.rs`、`src/server/settings_ui.rs`、新 `src/server/{http,document,asset_routes,listen,tests}.rs`。承接 S1、S2、S3、S9、S11、S10。
- **B 线（持久化与内核 helper）**：`src/fsutil.rs`、`src/util.rs`、`src/instance.rs`、`src/settings.rs`、`src/settings_link.rs`、`src/trust.rs`、`src/plugin.rs`、`src/plugins/mod.rs`、`src/offline.rs`、`src/encoding.rs`。承接 S4、S5、S6 本地、S7、S8。
- `src/server/settings_ui.rs` 是 A/B 交叉点（`write_private_file`、asset handler、document shell）。建议 A 线完成 S1–S3 后，B 线再统一替换其 `write_private_file`；或者让一个 owner 串行做 S1–S4。
- 任何抽离导致现有文件行数下降时，**必须同步更新 `tests/code-size-baseline.json`**（`node tests/check-code-standards.mjs --update`），否则会因“低于基线值（未收紧）”失败；新文件需 ≤1000 行、生产函数 ≤150 行。

### 每波统一验证

```bash
cargo fmt --all --check
cargo clippy --all-targets -- -D warnings
cargo test
node tests/check-code-standards.mjs
# 按涉及模块（可用 node tests/run-feature.mjs <module>，不要求每波全量）：
node tests/run-feature.mjs layout settings export search source baseline
```

（全量 `bash tests/run-all.sh` 可由 lead 在合并前跑；本轮审计未执行。）

---

## 7. 复现计数与关键证据命令

以下命令均为只读，可在该 worktree 复跑：

```bash
# 响应构造器
grep -n 'Response::builder()' src/server.rs src/server/page.rs src/server/settings_ui.rs

# asset handlers / routes
grep -n '^async fn asset_' src/server.rs src/server/settings_ui.rs
sed -n '475,516p' src/server.rs
sed -n '251,272p' src/server/settings_ui.rs

# document shell 两套
sed -n '869,889p;972,986p' src/server/page.rs
sed -n '2225,2295p' src/server/settings_ui.rs

# 原子写 / 锁 / 私有写
grep -n 'toml.tmp\|try_lock\|\.lock()\|fn write_private' src/instance.rs src/settings.rs src/settings_link.rs src/trust.rs src/plugin.rs src/server/settings_ui.rs

# 精确重复 helper
grep -n 'fn now_unix\|fn random_token\|fn random_session_token\|fn random_nonce\|fn descriptor\|fn escape_html\|fn nav_root_name\|fn root_name\|fn sha256_hex\|fn short_hash' src/settings_link.rs src/instance.rs src/server.rs src/offline.rs src/plugin.rs src/plugins/mod.rs src/server/nav.rs src/server/page.rs

# 集中测试规模
awk 'NR>=3159{n++} END{print n" lines in server.rs tests"}' src/server.rs
grep -c '^    #\[tokio::test\]\|^    #\[test\]' src/server.rs

# offline zip 测试样板
grep -n 'ZipArchive::new\|let names: Vec<String>' src/offline.rs

# 离线页模板逐字相同
python3 - <<'PY'
from pathlib import Path
lines = Path('src/offline.rs').read_text().splitlines()
print('templates identical:', lines[1218] == lines[1243], 'len=', len(lines[1218]))
PY
```

---

## 8. 交付约束声明

- 未修改任何 tracked 文件；`git status` 应只显示本报告为 untracked。
- 未创建提交、未 push、未切分支。
- 未运行会写 `target/` 或启动端口的构建/测试/浏览器命令；所有判断来自源码静态阅读与只读计数。
