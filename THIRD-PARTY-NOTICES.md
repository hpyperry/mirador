# Third-party notices

mirador 的源码是自有代码；交付二进制嵌入了以下第三方资产/库。

发布包（`mirador-<版本>-<target>.tar.gz` / `.zip`）附带的许可全文位于包内的
`licenses/` 目录，保持仓库中的相对路径（例如 `licenses/assets/fonts/LICENSE-roboto.txt`）。

## 前端资产

- **highlight.js 11.12.0** — BSD-3-Clause
  - 文件：`assets/highlight.min.js`（完整语言集，经 esbuild 打包压缩）
  - 上游：https://github.com/highlightjs/highlight.js
- **Prettier 3.10.3（standalone + babel/estree/typescript/postcss/html/markdown/yaml/graphql 插件）** — MIT
  - 文件：`web/src/format/worker-core.ts` 经 esbuild 打包为 `formatworker-core.js`，嵌入二进制，仅在源码页点击格式化时按需加载
  - 上游：https://github.com/prettier/prettier
- **prettier-plugin-svelte 4.2.0**（MIT）与 **svelte**（MIT）— 打包进 `formatworker-core.js`，用于 `.svelte` 格式化
- **@prettier/plugin-xml 3.4.2**（MIT）— 打包进 `formatworker-core.js`，用于 `.xml` 格式化
- **prettier-plugin-ini 1.3.0**（MIT）— 打包进 `formatworker-core.js`，用于 `.ini`/`.cfg`/`.conf` 格式化
- **prettier-plugin-properties 0.4.0**（MIT）与 **dot-properties**（MIT）— 打包进 `formatworker-core.js`，用于 `.properties`/`.env` 格式化
- **prettier-plugin-java 2.12.0** — Apache-2.0， Copyright © 2017-present JHipster
  - 文件：`web/src/format/worker-java.ts` 经 esbuild 打包为 `formatworker-java.js`；tree-sitter Java 语法编译为 `tree-sitter-java_orchard.wasm`，与 `web-tree-sitter.wasm` 一并嵌入二进制，用于 `.java` 格式化
  - 上游：https://github.com/jhipster/prettier-java
- **web-tree-sitter 0.27.2** — MIT — 打包进 `formatworker-java.js` 与 `web-tree-sitter.wasm`
  - 上游：https://github.com/tree-sitter/tree-sitter
- **tree-sitter-java-orchard 0.5.25** — MIT — 编译为 `tree-sitter-java_orchard.wasm` 并嵌入二进制
  - 上游：https://github.com/tree-sitter/tree-sitter-java
- **Preact 10.29.8** — MIT
  - 文件：`web/src/islands/*` 经 esbuild 打包进 `app.js`
  - 上游：https://github.com/preactjs/preact
- 构建期依赖：esbuild 0.25 — MIT；TypeScript 5.9 — Apache-2.0（均不嵌入产物）
- **VS Code 1.142.0 `markdown-language-features/media/highlight.css`** — MIT
  - 文件：`assets/highlight.css`
  - 其中 vs / vs2015 配色来自 highlight.js（BSD-3-Clause）
- **VS Code 1.142.0 `markdown-language-features/media/markdown.css`** — MIT
  - 文件：`assets/markdown.css`
  - 上游：https://github.com/microsoft/vscode
- **Material Design Icons 7.4.47（常用子集）** — Apache-2.0，Copyright © 2014-2025 Pictogrammers
  - 文件：`assets/file-icons/*.svg`（40 个单色 `currentColor` 内联 SVG，经 `src/file_icons.rs`
    嵌入二进制；仅添加类名/属性、改为 `currentColor` 并保留单路径）
  - 来源：npm `@mdi/js@7.4.47`（许可全文 `assets/file-icons/LICENSE-material-design-icons.txt`）
  - 上游：https://github.com/Templarian/MaterialDesign
- **Material Symbols Rounded（全量 3,949 个图标）** — Apache-2.0
  - 文件：`assets/fonts/material-symbols-rounded.woff2`（可变字体，经 `src/assets.rs`
    嵌入二进制与离线导出包；许可全文 `assets/fonts/LICENSE-material-symbols.txt`）
  - 来源：npm `material-symbols@0.51.0`
  - 上游：https://github.com/marella/material-symbols
- **Roboto（可变字体，拉丁子集正体/斜体）** — SIL Open Font License 1.1
  - 文件：`assets/fonts/roboto-latin-wght-normal.woff2`、
    `assets/fonts/roboto-latin-wght-italic.woff2`（经 `src/assets.rs` 嵌入二进制；
    单文件 HTML 与离线包导出内嵌 data URI；许可全文 `assets/fonts/LICENSE-roboto.txt`）
  - 来源：npm `@fontsource-variable/roboto@5.3.1`
  - 上游：https://github.com/googlefonts/roboto-classic
- **Roboto Mono（可变字体，拉丁子集）** — SIL Open Font License 1.1
  - 文件：`assets/fonts/roboto-mono-latin-wght-normal.woff2`（经 `src/assets.rs` 嵌入
    二进制；单文件 HTML 与离线包导出内嵌 data URI；许可全文
    `assets/fonts/LICENSE-roboto-mono.txt`）
  - 来源：npm `@fontsource-variable/roboto-mono@5.3.1`
  - 上游：https://github.com/googlefonts/robotomono

## Rust crates

运行时直接依赖（完整传递依赖与版本见 `Cargo.lock`）：

| crate | 许可证 |
|-------|--------|
| `anyhow` | MIT OR Apache-2.0 |
| `axum` | MIT |
| `bzip2` | MIT OR Apache-2.0（内嵌 `libbz2-rs-sys` / bzip2-1.0.6） |
| `chardetng` | Apache-2.0 OR MIT |
| `clap` | MIT OR Apache-2.0 |
| `comrak` | BSD-2-Clause |
| `directories` | MIT OR Apache-2.0 |
| `encoding_rs` | MIT OR Apache-2.0 |
| `filetime` | MIT OR Apache-2.0 |
| `flate2` | MIT OR Apache-2.0 |
| `lzma-rust2` | Apache-2.0 |
| `mime_guess` | MIT |
| `percent-encoding` | MIT OR Apache-2.0 |
| `rand` | MIT OR Apache-2.0 |
| `rustls` | MIT OR Apache-2.0 |
| `serde` | MIT OR Apache-2.0 |
| `sevenz-rust2` | Apache-2.0 |
| `tar` | MIT OR Apache-2.0 |
| `tempfile` | MIT OR Apache-2.0 |
| `time` | MIT OR Apache-2.0 |
| `tokio` | MIT |
| `tokio-rustls` | MIT OR Apache-2.0 |
| `tokio-util` | MIT |
| `toml` | MIT OR Apache-2.0 |
| `walkdir` | MIT OR Unlicense |
| `zeroize` | MIT OR Apache-2.0 |
| `zip` | MIT |

压缩包加密使用成熟库实现，不手写算法：ZIP AES-256 / ZipCrypto 与 7z AES-256 的读取、PBKDF2/HMAC 校验均由 `zip`（`aes-crypto` 特性）与 `sevenz-rust2`（`aes256` 特性）提供；`zeroize` 用于在解锁会话撤销时清零进程内存中的密码副本。

开发依赖：`tower`（MIT，仅测试）。TLS 传递依赖包含 `ring`（Apache-2.0 AND ISC）、
`rustls-webpki`（ISC）与 `untrusted`（ISC）。压缩包传递依赖包含
`libbz2-rs-sys`（bzip2-1.0.6 License）与 `ppmd-rust`（CC0-1.0 OR MIT-0）等宽松
许可证；`.tar.zst`/RAR 不在当前格式范围内。

## 许可证状态

本仓库自身采用 **MITNC-1.0**（MIT + NO CLAUDE License，见 `LICENSE`，Copyright © 2026 hpy；
协议来源：<https://github.com/the-shop/mitnc>）。该限制仅适用于本仓库原创部分，
不改变下列第三方组件各自的 MIT / Apache-2.0 / OFL 等许可与声明。
发布前用 `cargo deny` / `cargo license` 复核传递依赖的许可证；
`tools/spike/` 里的 markdown-it / parse5 等 Node 依赖只用于开发探针，
不进入交付二进制。
