# 源码页临时格式化

- Status: accepted（2026-12-19）

## 背景

源码页已经具备高亮、行号、查找与缩略图，但压缩/单行文件阅读困难。工具保持
只读，不应修改磁盘文件；格式化解析器体积与耗时也较大，不能进入页面主包或
服务端请求路径。

## 决定

1. 在源码页操作区增加「格式化/原文」切换，仅对非轻量源码页与受支持语言显示；
   超过 `--max-preview` 的轻量模式不显示入口。
2. 第一层内置 Web 提供者支持 JSON/JSON5/JSONC、JS/JSX/MJS/CJS、TS/TSX、
   CSS/SCSS/Less、HTML/HTM/XHTML/XHT、Vue、Svelte、Markdown/MDX、YAML/YML、
   GraphQL/GQL、XML、INI/CFG/CONF、Properties/ENV/.editorconfig 与 Java（固定
   `prettier-plugin-java` 2.12.0 + tree-sitter WASM）。每个提供者声明与 Web 入口
   独立拆分：core Prettier 与 Java 各自构建为 `formatworker-<id>.js` 模块 Worker，
   按需加载，不进入主 `app.js`，不发起外部请求；tree-sitter WASM 作为带内部标记的
   内嵌资产随二进制分发。JSON 使用官方 `json-stringify` 打印机逐层展开，不手写
   格式化逻辑。第二层是本机 PATH 探测工具，只保留实测较快的实现：Biome 覆盖
   JS/TS/JSX/TSX/JSON/JSONC/CSS/SCSS/Markdown/YAML/GraphQL（`biome-json` 强制展开
   JSON），`clang-format` 覆盖 Java/C/C++ 等，另有 rustfmt、gofmt、Ruff、shfmt、
   fish_indent、StyLua、Tombi。Black（2 MB Python 约 72 秒）、Google Java Format
   （2 MB Java 约 4 秒且 JVM 易超时）、Taplo（2 MB TOML 极慢）与 ktfmt（1 MB 约
   5.5 秒）已移出白名单，可由插件目录清单按需自行接入。源码页按候选顺序逐个尝试，
   外部工具失败或超时自动继续下一候选，再回落内置 Prettier 或插件目录清单；全部
   失败才保留原文并提示。不随包附带原生格式化器或插件目录，发布产物保持单文件。设置页“插件与能力”按核心能力/内容与
   预览/格式化器收成嵌套折叠分组；每个系统工具插件卡片内有可展开的“路径配置”，
   把该工具映射到服务器绝对路径并保存到 `plugins.toml` 的 `[formatter_paths]`；
   每个系统工具插件卡片显示“已生效/未生效”和实际生效路径（设置路径或 PATH 探测）；
   未找到的工具显示“未生效”并可配置路径。运行时按“配置路径（可执行才采用）→
   PATH 同名命令 → 内置 Prettier → 无提供者（不显示格式化入口）”逐层解析。
3. 格式化结果只在当前页面临时展示：隐藏原始源码节点，插入带行号与高亮的新
   视图；再次点击恢复原文与原始行号。点击格式化后按钮立即进入活动态，骨架加载浮层延迟 180ms 才出现，小文件快速完成不会闪一下；浮层只覆盖主岛代码区域（不盖住右侧 minimap 列），骨架色块按代码区起点对齐（避开行号栏），使用更大的圆角色块与更强对比；小结果使用逐行锚点与高亮；超过 256 KB 或
   5000 行的格式化结果使用 500 行分块视图（复用 `content-visibility`），不创建
   逐行锚点也不在主线程同步高亮，避免大文件格式化后卡顿；所有分块共享按总行数
   位数计算的 gutter 宽度，格式化前后代码列保持对齐。格式化失败或超时保留
   原文；超时按输入大小从 5/8 秒放宽到 30 秒上限。
4. 页内查找与复制仍作用于当前可见源码；Markdown 行高亮保持按行处理。

## 后果

- 二进制增加按提供者拆分的格式化 Worker 与 WASM 资产（core Worker、Java Worker、
  tree-sitter WASM）；只有用户点击格式化时才加载对应 Worker，不进入主 `app.js`。
- 行锚点在格式化视图下按格式化后的行号重建，退出后恢复原文行号。
- 复测夹具 `tests/fixtures/source/root/format.json`；自动测试
  `node tests/run-feature.mjs source`。
