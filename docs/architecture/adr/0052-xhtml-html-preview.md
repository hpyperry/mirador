# `.xhtml`/`.xht` 纳入 HTML 预览

- Status: accepted；补充 [ADR 0025](0025-html-second-origin.md)，取代早期“`.xhtml`/`.xht`/`.mf` 只走源码页”的口径；HTML/XHTML 的 Trust/CSP 仍由 [ADR 0006](0006-html-trust-and-csp.md) 约束。
- Date: 2026-12-23

## 背景

早期实现把 `.xhtml`/`.xht` 加进 `TEXT_EXT` 当作文本源码页，只做 XML 高亮，不参与
HTML 的 Trust/MIME/第二 origin 路径。用户反馈“只有 html 支持点击预览，其他类似 html”，
并确认 `.xhtml`/`.xht` 与 `.html`/`.htm` 应同规则预览。`.xhtml`/`.xht` 是 XHTML 媒体
类型（`application/xhtml+xml`）文件，浏览器以 XML 解析，脚本、样式、模块与相对子资源
应按 HTML 文档工作；`.mf` 是 JAR 清单，没有可渲染语义，继续只给源码。

## 决定

1. `.xhtml`/`.xht` 与 `.html`/`.htm` 同属 HTML 家族，扩展名大小写不敏感，统一由
   `src/plugins/html.rs` 的 `is_html_path` / `html_mime` 判定。`.xhtml`/`.xht` 的
   `Kind::Html` MIME 为 `application/xhtml+xml`，`.html`/`.htm` 仍为 `text/html`。
2. Trust 门控与第二 origin 完全共用：
   - trusted 根：主 origin 原字节顶层返回 `application/xhtml+xml`，无 mirador 外壳、
     无 sandbox、无 CSP；
   - untrusted 根：主 origin 302 到 HTML 第二 origin；第二 origin 静态镜像按
     `application/xhtml+xml` 返回原文，不套 mirador CSP；
   - `--safe`：只给源码页，不启动第二 origin；
   - `?raw=1`：主 origin 源码页；`?view=1` 按普通 HTML 请求交接；`?download=1` 原字节附件。
3. 源码页出现「预览」入口：trusted 指向主 origin 原路径，untrusted 指向第二 origin 对应
   路径；源码页类型标签保持 `XHTML`，XML 高亮与临时格式化沿用。
4. 目录行沿用 HTML 的源码入口（`?raw=1`）；搜索命中链到 `?raw=1#L<n>`；文件图标仍为
   HTML 图标。
5. 压缩包（含 EPUB 章节）内 `.xhtml`/`.xht` 走同一 `handle_file` 管线：trusted 原字节
   预览 / untrusted 302 第二 origin / `--safe` 下整条压缩包链路不可见；`.mf` 仍是源码页。
6. MIME/编码：`application/xhtml+xml` 与 `text/html` 一样不强制 charset（由文档自己的
   BOM/XML 声明/meta 决定）；`raw_mime` 与第二 origin 都返回正确 MIME。不放宽 CSP：
   不新增 `script-src` 来源，不为 XHTML 增加沙箱 iframe 或 `'unsafe-inline'`。
7. `.mf` 保持 `TEXT_EXT` 源码页，不进入 `is_html_path`；`.epub` 仍不做阅读器，
   `.jar`/`.apk` 仍不执行。

## 考虑过的替代方案

- **继续只给源码页**：不改变旧实现与旧硬约束，但用户明确要求 XHTML 可预览，且与 HTML
  的静态服务器语义不一致；否决。
- **trusted 原文、untrusted 也在主 origin 直出**：未信任 XHTML 与未信任 HTML 一样能接触
  主 origin 数据；否决。
- **untrusted XHTML 用沙箱 iframe**：会回到 ADR 0025 已否决的 storage/SW/module 问题，
  且与 HTML 第二 origin 分叉；否决。
- **把 `.xhtml`/`.xht` 都当 `text/html`**：浏览器会按 HTML 解析非良构 XML，MIME 语义不对；
  否决。
- **`.mf` 一并预览**：JAR 清单没有可渲染语义，仍按文本源码页；否决。

## 后果

- `.xhtml`/`.xht` 在 trusted 根可执行脚本、加载相对子资源，在 untrusted 根必须经第二
  origin；与 HTML 相同的安全边界，不引入新的脚本放宽。
- 原先依赖 `.xhtml` 走源码页的断言、文档与夹具需要同步更新（source/plugins/archives/html）；
  `--safe` 下 `.xhtml`/`.xht` 不再是 404，而是可读的源码页。
- `.xhtml`/`.xht` 进入 HTML 家族后，需要 `?raw=1`（或目录行「源码」入口）才进入源码页与
  临时格式化；与 `.html`/`.htm` 一致。
- Chromium 对以 `application/xhtml+xml` 提供的 XML 文档不执行外部
  `<script type="module">`，这是浏览器既有行为；XHTML 的脚本能力沿用文档自己的 XML
  解析规则，不为此改用 `text/html` 或放宽 CSP。

## 验证

- Rust 单测：trusted/untrusted/safe 的 MIME、无 CSP、302、源码页预览链接、目录源码入口、
  搜索行链接、下载 MIME、`.mf` 源码页、压缩包内 `.xhtml`/`.xht`/`.mf`。
- `node tests/run-feature.mjs html archives source plugins`：真实 HTTP 与 headless Chrome
  验证 trusted 原文、untrusted 302 与第二 origin 运行 module/storage/fetch、XHTML 内联脚本、
  `?raw=1`、safe 只给源码、压缩包内 `.xhtml`/`.xht`、`.mf` 源码页。
