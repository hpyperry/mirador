# 文件编码检测与 charset 标签

- 对应功能：F-89 / F-90
- 夹具根：`tests/fixtures/encoding/root/`

启动：

```bash
cargo build --release
MIRADOR_CONFIG_DIR=/tmp/mirador-encoding-config ./target/release/mirador run encoding --root tests/fixtures/encoding/root --trust --port 8003
```

- 自动测试：`node tests/run-feature.mjs encoding`

## 人工复测

1. 打开 `/gbk.md`、`/gbk.txt`、`/utf16.md`、`/utf16le.txt`，确认编码标签与正文解码正常。
2. 确认 `/gbk.css` 等 raw 响应 charset 使用检测值且保留原始字节；`/utf32le.txt` 按二进制下载不预览。
3. 搜索 `gbk` 文本内容，确认正文搜索按检测编码解码。

## 清理

- 停止临时服务，释放测试端口；自动测试使用临时副本，不修改夹具文件。
