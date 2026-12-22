# tests/ —— 测试与夹具

测试按功能模块组织，入口是 `tests/run-feature.mjs`。每个模块一个 `tests/features/<module>.test.mjs`，对应夹具 `tests/fixtures/<module>/README.md` 与 `root/`。

| 文件/目录 | 作用 | 命令 |
|---|---|---|
| `run-feature.mjs` | 模块 feature 测试运行器；按模块或全部并行运行，`--jobs N` 控制并发 | `node tests/run-feature.mjs markdown` / `node tests/run-feature.mjs --jobs 4` |
| `features/harness.mjs` | 启动真实二进制、临时复制夹具、`fetchText` 与 headless Chrome CDP 封装 | — |
| `features/*.test.mjs` | 16 个模块的真实浏览器/HTTP 测试：`markdown` `directory` `search` `source` `encoding` `layout` `navigation` `html` `archives` `media` `export` `security` `settings` `plugins` `limits` `baseline` | `node tests/run-feature.mjs <module>` |
| `fixtures/` | 模块夹具：每个目录 `README.md` + `root/`，索引见 [`fixtures/README.md`](fixtures/README.md) | 直接 `--root tests/fixtures/<module>/root` |
| `render_compat.rs` / `golden.rs` / `golden/` | 渲染契约与 32 条 golden 逐字节快照 | `cargo test` |
| `archive_special_entries.rs` / `archive_folder_zip.rs` / `directory_empty.rs` | 压缩包链接/设备/FIFO 跳过、虚拟目录文件夹打包下载、空目录空态的服务端路由断言 | `cargo test` |
| `baseline-probe.mjs` | 在真实浏览器里跑 Chromium 111/109/105 基线自检页 | `node tests/baseline-probe.mjs --profile=111` |
| `format-probe.mjs` | 逐个打开 `/format/` 全部 33 个格式化夹具（含 Java）、触发格式化、检查多行/溢出并生成 PNG 截图 | `node tests/format-probe.mjs <out-dir>` |
| `format-stress.mjs` | 可选大文件格式化压力探针：1–5 MB JSON/JS/Markdown/Java 与本机 PATH 工具，检查耗时、分块渲染与超时；夹具固定写到 `tests/tmp-format-stress/`（git 忽略，可 `--dir` 覆盖），可直接对该目录启动服务 | `MIRADOR_BIN=<mirador> node tests/format-stress.mjs` |
| `perf-source.mjs` | 源码页性能预算（100KB/1MB/10MB/1MB Rust） | `node tests/perf-source.mjs` |
| `trust-tty.sh` + `trust-tty.exp` | 真实 pty 下的 Trust 询问/持久化/非 TTY 默认 | `bash tests/trust-tty.sh` |
| `smoke-artifact.sh` | 对已构建 release 二进制做目录/渲染/资产/下载/CSP 冒烟 | `bash tests/smoke-artifact.sh target/release/mirador` |
| `visual-walkthrough.mjs` | 可选视觉巡检：生成临时夹具、截取 34 个状态并检查溢出/字体/Console/网络 | `node tests/visual-walkthrough.mjs` |
| `check-doc-links.mjs` | 检查 Markdown 内部链接 | `node tests/check-doc-links.mjs` |
| `check-css-baseline.mjs` | 检查 Chromium 111 CSS 基线与两份深色色板 | `node tests/check-css-baseline.mjs` |
| `check-js-baseline.mjs` | 检查构建 target `chrome111` 与 >111 JS/Web API | `node tests/check-js-baseline.mjs` |
| `check-code-standards.mjs` + `code-size-baseline.json` | 检查生产/测试文件行数与生产函数长度；超限项基线只许下降，`--update` 只收紧，`--update --allow-growth` 显式接受新增/增长 | `node tests/check-code-standards.mjs` |
| `run-all.sh` | 依次执行类型检查、fmt/clippy、cargo 测试、文档链接、CSS/JS 基线、代码规模门禁、全部模块 feature 测试（默认并行）、TTY Trust、性能与产物冒烟，并输出各阶段耗时 | `bash tests/run-all.sh` |

## 开发流程中的测试

改某个功能时先看 `docs/reference/features.md` 的 `F-xx` 与该模块夹具 `README.md`，然后修改/新增 `tests/features/<module>.test.mjs`。模块测试必须只需要自己的夹具目录（必要时在临时副本生成大文件/证书/批量语料），不要依赖其他模块的夹具或固定日期/版本目录。新模块只需新增 `tests/features/<name>.test.mjs` 与 `tests/fixtures/<name>/{README.md,root/}`，运行器自动发现。

全量验收：`bash tests/run-all.sh`。最近结果见 [`../docs/testing/selftest.md`](../docs/testing/selftest.md)；测试方法和手工验收见 [`../docs/testing/agent-guide.md`](../docs/testing/agent-guide.md)。
