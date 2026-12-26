# 全站导航分层预载与按需展开

- 对应功能：F-46 / F-47 / F-48 / F-49 / F-86 / F-91
- 夹具根：`tests/fixtures/navigation/root/`

启动：

```bash
cargo build --release
MIRADOR_CONFIG_DIR=/tmp/mirador-navigation-config ./target/release/mirador run navigation --root tests/fixtures/navigation/root --trust --port 8003
```

- 自动测试：`node tests/run-feature.mjs navigation`

## 人工复测

1. 打开 `/`，点击左侧导航按钮，检查默认收起、初始只预载三层目录、第 3 层目录占位。
2. 展开第 3 层触发 `/_nav?__mirador=nav&dir=...` 懒加载，只取一层；展开状态存 localStorage。
3. 打开深层 `/level1/level2/level3/level4/deep.md`，确认当前路径祖先链自动展开并高亮当前文件。
4. 窄屏 390px 检查抽屉与遮罩关闭。

## 清理

- 停止临时服务，释放测试端口；自动测试使用临时副本，不修改夹具文件。
