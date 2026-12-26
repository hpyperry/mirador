# 浏览器兼容基线自检页

- 对应功能：F-93
- 夹具根：`tests/fixtures/baseline/root/`

启动：

```bash
cargo build --release
MIRADOR_CONFIG_DIR=/tmp/mirador-baseline-config ./target/release/mirador run baseline --root tests/fixtures/baseline/root --trust --port 8003
```

- 自动测试：`node tests/run-feature.mjs baseline`

## 人工复测

1. 用当前基线 Chrome 打开 `/root/probe.html`（或运行 `node tests/baseline-probe.mjs --profile=111`），确认特性矩阵与回退 token 通过。
2. 109/105 仅用于低版本回退诊断，通过 `CHROME=... node tests/baseline-probe.mjs --profile=109|105` 验证。

## 清理

- 停止临时服务，释放测试端口；自动测试使用临时副本，不修改夹具文件。
