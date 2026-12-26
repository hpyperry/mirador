# 资源限制（CLI + 运行单元设置 + 全局设置页）

- 对应功能：F-132、F-141（并关联 F-83、F-126）
- 夹具根：`tests/fixtures/limits/root/`

夹具内容：

- `alpha.md`：6 行 `needle`，用于验证单文件命中上限与分批截断；
- `beta.md`、`gamma.md`、`sub/delta.md`：各 1 行 `needle`，用于搜索结果组数/条数与分批；
- `folder-needle/inside.txt`：目录名含 `needle`；
- `match-needle.txt`：仅文件名含 `needle`；
- `notes.txt`：无命中的普通文本；
- `sample.zip`：5 个条目的压缩包（`docs/page.html` 263B、`docs/style.css` 254B、`docs/pic.png` 209B、`docs/a.md` 29B、`inner.zip` 122B），用于压缩包体积/条目数/单条目/解压总量上限；`sub/` 用于文件夹 zip 上限。

启动默认值（与历史常量一致）：

```bash
cargo build --release
MIRADOR_CONFIG_DIR=/tmp/mirador-limits-config ./target/release/mirador \
  --root tests/fixtures/limits/root --trust --port 8120
```

## 自动测试

`node tests/run-feature.mjs limits --jobs 1`（Chrome 用项目 wrapper，见 `docs/testing/agent-guide.md`）。覆盖：

- 16 个 0 / 越界 / 非数字 CLI 值均拒绝启动并输出中文原因；
- 设置页「资源限制」默认值、数值 + B/K/M/G 单位控件、折叠分组、输入/失焦行内校验（0 不表示不限制）、保存前整体校验、提交确认按「资源限制」分组汇总；
- 设置页「资源限制」13 个字段均有 `?` 说明面板（默认值、建议值、必要边界），文案不含示例式长文或实现术语；
- 0、空值、非数字、并发 17 保存时返回 400 并在确认弹窗内报错，不写 `settings.toml`；
- 合法值保存写入 `settings.toml`，保存不改变当前运行，保存并重启后搜索分批、压缩包条目、文件夹 zip 与格式化输出上限实际生效；
- `run` 传入的资源限制（`--search-max-groups` / `--search-scan-files` / `--search-hits-per-file` / `--archive-max-bytes` / `--folder-zip-max-bytes` / `--format-max-output-bytes` / `--format-max-concurrency`）写入运行单元配置，设置页显示这些值且没有“命令行覆盖”标记，运行时生效；
- 全局设置页「格式化器上传上限」默认 256M，保存写入全局 `plugins.toml` 的 `format_max_upload_bytes`；保存为 16 字节后超限上传返回 413 且不写 `tools/`；同一次保存中调高上限并上传可通过并写入工具文件；运行单元设置页不再出现该字段；
- `--archive-max-entries` / `--archive-max-entry-bytes` / `--archive-max-extracted-bytes` 分别拒绝样例压缩包并显示实际上限；
- `--search-max-hits` 在批次中途停止并只显示 `已显示 …`，不冒充精确总数。

Rust 单测另覆盖：`cli::tests::resource_limit_flags_parse_and_validate` / `resource_limits_reject_zero_and_out_of_range_values`、`limits::tests::*`、`settings::tests::stored_limits_*`、`archive::tests::configured_archive_limits_are_enforced`、`plugin::tests::configured_format_limits_govern_output_and_concurrency`、`server::tests::resource_limit_form_fields_parse_default_and_validate` / `override_display_marks_cli_resource_limits_against_defaults` / `configured_folder_zip_limit_is_enforced_by_tokens` / `configured_search_limits_bound_groups_hits_and_per_file`。

## 人工复测

1. 不传新参数启动：设置页「资源限制」应显示 200M / 1G / 20000 / 100M / 4G、2000 / 1200 / 40 / 200 / 5、256M / 32M / 2，且默认行为与升级前一致。
2. 展开「资源限制」并逐项查看字段标题后的 `?`：13 个字段都有说明；例如「压缩包最大体积」显示默认 200 MB、建议 200 MB – 2 GB、必须大于 0 的边界；「压缩包解压缓存上限」不出现 LRU 等实现术语。
3. 在设置页把「压缩包最大体积」数值改为 `0` 并失焦：字段下方出现“必须大于 0”，资源限制分组说明集中写“0 不表示不限制”，保存被拦截；改为 100 并尝试保存，确认弹窗的「资源限制」分组只列出这一项；取消不落盘。
4. 用 `mirador run <名字>` 启动并传入若干 `--search-*` / `--archive-*` / `--format-*` 参数：这些值写入该运行单元的 `settings.toml`，设置页显示相同值且没有“命令行覆盖”标记。
5. 设置页把搜索组数改为 1、单文件条数改为 2、压缩包最多条目数改为 2、文件夹 zip 上限改为 1 字节、格式化输出上限改为 8 字节，保存后先确认当前运行未变，再“保存并重启”：搜索只返回 1 组/每文件 2 条并显示继续搜索；`sample.zip` 报“压缩包条目超过 2 个”；文件夹下载报“文件夹过大，无法打包下载”；系统格式化器输出超限报 422。
6. 在全局设置页把「格式化器上传上限」保存为 16 字节，再上传一个更大的格式化器可执行文件：应返回 413“可执行文件超过上传上限（…）”，全局 `tools/` 不出现新文件；在同一次保存里把上限调高并上传可通过，运行单元设置页没有这个字段。
7. 直接启动 `--archive-max-bytes 0`、`--search-scan-files 0`、`--folder-zip-max-bytes 0`、`--format-max-concurrency 17`：均非零退出并打印对应中文原因；不要用 0 期待“不限制”（只有 `--max-preview` / `--export-max-*` 保留 0 语义）。内部安全值（缓存陈旧 24h、zip token 600s/8 个、打开令牌 60s/1024 个、TLS 握手超时/并发、xz/7z 128MiB）不提供配置，见 `docs/manual/README.md` 第 1 节。

## 清理

- 停止临时服务、释放端口；自动测试使用临时配置目录（`MIRADOR_CONFIG_DIR`）与临时 PATH 假工具，不修改夹具文件。
