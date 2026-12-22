# `mirador instances` TTY / `--json` 文本输出（#197）

- 采集日期：2026-12-22
- 被测二进制：`/tmp/mirador-410-integration/target/release/mirador`（`mirador 4.0.0`，含 #197）
- 采集方式：`MIRADOR_CONFIG_DIR=<隔离临时目录> mirador instances [--json]`；TTY 输出经 `expect tests/instances-tty.exp` 在真实 pty 下以固定 `COLUMNS` 运行（脚本去除 expect 回显的首行 `spawn env …` 与 ANSI 颜色码）
- 报告：[`docs/testing/reports/2026-12-22-4.1.0-feedback.md`](../../../reports/2026-12-22-4.1.0-feedback.md)
- 截图脚本与断言：`../qa-feedback/capture.mjs`、`../qa-feedback/checks.txt`（7 项 instances 断言全部通过）

## 场景与文件

| 文件 | 场景 | 关键结果 |
|---|---|---|
| `instances-plain.tsv.txt` | 非 TTY，设置页未启动 | 7 列 TSV 表头 + 1 行全值；根目录为完整长路径；设置页列 `未启动（mirador settings-link ua5an37p）`；配置标识 `无（内存配置）`、配置目录 `—` |
| `instances.json.txt` | `--json`，设置页未启动 | 数组含 `root` 完整路径、`settings_started: false`、`settings_origin: ""`、`settings_link_command: "mirador settings-link ua5an37p"`、`kind: "ephemeral"` / `kind_label: "临时"` |
| `instances-tty-60.txt` | TTY，COLUMNS=60（窄） | 多行摘要：`运行码 ua5an37p · 临时`、根目录/设置页地址/配置目录；根目录与提示中部截断为 `…`；显示「下一步 启动设置页：mirador settings-link ua5an37p」与 `--json` 提示；每行宽度 ≤60 |
| `instances-tty-120.txt` | TTY，COLUMNS=120（中） | 列对齐表格 + 截断的根目录/设置页地址；表下给出 `设置页未启动：运行 mirador settings-link ua5an37p 生成设置链接。` 与 `--json` 提示；每行宽度 ≤120 |
| `instances-tty-300.txt` | TTY，COLUMNS=300（宽） | 列对齐表格显示完整长根目录、`未启动（mirador settings-link ua5an37p）` 与下一步 |
| `instances-settings-started.json.txt` | `--json`，设置页已启动（持久 profile `qa-feedback`） | `settings_started: true`、`settings_origin: "http://127.0.0.1:65441"`（实际设置页端口）、`settings_link_command`、`kind: "profile"` / `kind_label: "持久"` |
| `instances-settings-started-tty-300.txt` | TTY 300，设置页已启动 | 表格出现实际设置页地址 `http://127.0.0.1:65441` |

## 观察（非阻断）

- `COLUMNS=60` 时末尾提示自动折行，第二行以 `，` 开头（`，或重定向输出（非 TTY 为完整 TSV）。`）。
  每行宽度仍 ≤60、信息未丢失，仅中文标点落在行首的排版观感问题；记录供后续打磨，不作为本批阻断项。
