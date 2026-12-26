# HTML 文件 Trust 门控、第二 origin 与子资源

- 对应功能：F-63 / F-75 / F-76 / F-77 / F-78 / F-79 / F-96 / F-58 / F-59 / F-60 / F-61 / F-62 / F-135
- 夹具根：`tests/fixtures/html/root/`

启动：

```bash
cargo build --release
MIRADOR_CONFIG_DIR=/tmp/mirador-html-config ./target/release/mirador run html --root tests/fixtures/html/root --trust --port 8003
```

- 自动测试：`node tests/run-feature.mjs html`

## 夹具说明

- `index.html`：第二 origin 的 module / sessionStorage / Service Worker / 同源 fetch / CSS MIME 探针。
- `page.xhtml` + `xhtml.js`：良构 XHTML 与经典外链脚本；storage / fetch / CSS MIME 探针，
  验证 `.xhtml` 在 trusted 主 origin 与 untrusted 第二 origin 都以 `application/xhtml+xml`
  运行脚本与相对子资源（Chromium 在 XML 文档中不执行 `type="module"`，所以用经典脚本）。
- `page.xht`：良构 XHTML + 内联脚本，验证 `.xht` 的 MIME、trusted 原文执行与第二 origin 执行。
- `manifest.mf`：`.mf` 仍只走文本源码页，没有「预览」入口。
- `legacy.html`、`docs.js`：旧客户端无 `Sec-Fetch-*` 的子资源 MIME 兜底。

## 人工复测

1. 可信根访问 `/index.html`、`/page.xhtml`、`/page.xht`，确认原字节顶层返回、无外壳/无 CSP：
   HTML 为 `text/html`，XHTML 为 `application/xhtml+xml`；脚本、localStorage、同源 fetch 正常。
2. 未信任根访问 `/index.html`、`/page.xhtml`、`/page.xht` 302 到 HTML 第二 origin，检查只读静态镜像、
   真实 MIME、module/sessionStorage/SW/fetch、目录 404；XHTML 在第二 origin 仍以
   `application/xhtml+xml` 执行脚本。
3. `?raw=1` 始终是主 origin 源码页；XHTML 源码页类型为 `XHTML`、「预览」指向 trusted 主 origin
   或 untrusted 第二 origin；`/manifest.mf` 仍是源码页；`/evil.svg` 直开带 sandbox CSP 脚本不执行。
4. 检查 `legacy.html`/`docs.js` 子资源 MIME，以及第二 origin 不暴露 mirador 导航/资产。
5. `--safe` 下 `/index.html`、`/page.xhtml`、`/page.xht` 只给源码（无「预览」、不启动第二 origin）；
   `.mf` 等文本文件仍在 safe 模式不可见。

## 清理

- 停止临时服务，释放测试端口；自动测试使用临时副本，不修改夹具文件。
