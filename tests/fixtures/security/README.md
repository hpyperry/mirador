# Trust 拦截面、CSP、HTTPS、内部 URL 与路径边界

- 对应功能：F-04 / F-06 / F-07 / F-08 / F-58 / F-59 / F-60 / F-61 / F-62 / F-87 / F-88 / F-116 / F-117
- 夹具根：`tests/fixtures/security/root/`

启动：

```bash
cargo build --release
MIRADOR_CONFIG_DIR=/tmp/mirador-security-config ./target/release/mirador run security --root tests/fixtures/security/root --trust --port 8003
```

- 自动测试：`node tests/run-feature.mjs security`

## 人工复测

1. 用 `--untrusted` 启动，打开 `/doc.md` 出现拦截面，使用一次性令牌后刷新再次拦截；`?raw=1` 与 `?download=1` 绕过；TTY 首次询问、CLI `--help` 与设置页均明确提示“信任允许 HTML 同源脚本运行”与“`0.0.0.0` 无认证暴露整个根目录”。
2. 检查 Strict CSP（nonce-only script、form-action self、connect-src self、frame/base/object none）与 `nosniff`。
3. 访问 `/search?__mirador=search&q=trusted` 与无标记 `/search`，确认内部 URL 必须带 `__mirador` 且真实同名文件优先。
4. 自动测试验证路径穿越、symlink 逃逸、FIFO、safe/no-search、TLS 证书启动与 308 明文跳转。

## 清理

- 停止临时服务，释放测试端口；自动测试使用临时副本，不修改夹具文件。
