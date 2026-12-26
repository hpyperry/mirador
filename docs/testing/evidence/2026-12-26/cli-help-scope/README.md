# CLI 帮助与子命令范围验收证据（2026-12-26）

- `top-help.png`：`mirador 4.2.0` 的 `--version`、顶层 `--help`。顶层只列子命令，不再列出服务器选项。
- `instances-help.png`：`mirador instances --help` 与默认配置目录下的 `mirador instances`；仅 `--json`
  和帮助参数，实际输出「没有正在运行的 mirador 实例」。
- `settings-link-help.png`：`mirador settings-link --help`；仅 `--global`、单元名和帮助参数。
- `run-help.png`：`mirador run --help`；`--host`、`--port`、`--root`、限额等服务器选项全部归属 `run`。

截图由当前构建真实执行的 stdout 渲染成终端样式；`instances` / `settings-link` 传入 `--port`
等服务器选项会被 clap 拒绝，由 `src/cli.rs` 的 `subcommands_only_accept_their_own_options` 单测覆盖。
