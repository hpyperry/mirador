# 插件宿主与格式化能力

- 对应功能：F-128、F-129、F-141
- 夹具根：`tests/fixtures/plugins/root/`

自动测试会在临时目录生成假 `rustfmt` 与 `fakefmt` 可执行脚本，并通过
`MIRADOR_CONFIG_DIR/plugins/*.toml` 注入外部格式化插件；不依赖本机真实工具链。

夹具还包括 `demo.rel` 用于验证 manifest 相对命令（清单目录下的 `bin/relfmt`），
以及 `data.json`、`pixel.png`、`note.html`、`note.xhtml` 与 `demo.md`，用于验证禁用插件后
基础搜索、目录媒体标记、HTML/XHTML 源码入口与附件回退以及 Markdown/源码回退原文件
（关闭 `ext-html` 时 `.xhtml` 与 `.html` 一样回退为 `application/xhtml+xml` 附件；
关闭 `ext-source` 时 `?raw=1` 回退为惰性 `text/plain`）。
目录排序、文件类型图标与文件夹 zip 属于核心目录能力，不受插件开关影响。自动测试
会用临时 `plugins.toml` 关闭 `format-prettier`、`format-system-rustfmt`、
`ext-search-content`、`ext-source`、`ext-markdown`、`ext-media`、`ext-html` 并验证
核心插件关闭诊断。

启动示例：

```bash
cargo build --release
MIRADOR_CONFIG_DIR=/tmp/mirador-plugins-config \
  ./target/release/mirador run plugins --root tests/fixtures/plugins/root --trust --port 8003
```

- 自动测试：`node tests/run-feature.mjs plugins`

## 人工复测

1. 在装有 `rustfmt` 的机器打开 `/demo.rs`，源码页显示格式化按钮并能临时格式化；没有安装时不显示按钮。
2. 把含 `id/extensions/command/args` 的 TOML 清单放进配置目录 `plugins/`，重启后 `/demo.fake` 出现对应格式化按钮，设置页显示插件与能力列表、未检测到的系统工具和清单诊断。
3. 在全局设置页的“格式化器与工具”里手动填写可执行文件绝对路径，或选择本机可执行文件上传到全局配置目录 `tools/`（同时提供时上传优先）。保存后配置写入全局 `plugins.toml` 的 `[formatter_paths]`，重启后生效；未探测到的工具也会列出。配置路径优先于 PATH，路径不可执行时自动回退 PATH，再回落内置 Prettier。
4. 运行单元设置页“插件与能力”按核心能力、内容与预览、格式化器分组，核心项显示始终启用，其他项有开关；保存后该运行单元的 `settings.toml` 写入开关，重启生效。两个实例共用同一基础配置目录时仍各自读取本单元的开关；全局设置页的路径配置写入全局共享的 `plugins.toml`，若另一实例先保存，旧设置页再保存会提示版本冲突并返回 409，不会覆盖对方修改。
5. 不带 `__mirador=format` 的 `/_format` 是普通文件路径；系统格式化工具缺失、超时或报错时保留原文并提示，不影响核心浏览。

## 清理

- 停止临时服务并删除临时配置目录；自动测试使用临时副本与假工具，不修改系统环境。
