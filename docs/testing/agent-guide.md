# 测试与验收指南

这份指南给在 mirador 仓库里开发和测试的 agent 使用。目标是用**功能矩阵 `F-xx` + 模块夹具 + 模块级自动测试**证明当前实现符合预期；人工浏览器验收只补充视觉、交互手感和无法自动化的边界。

## 1. 先读什么

1. [`../reference/features.md`](../reference/features.md)：功能编号、验收要点与对应模块。
2. [`../../tests/fixtures/README.md`](../../tests/fixtures/README.md)：模块夹具总索引，按功能/模块定位 `tests/fixtures/<module>/README.md`。
3. [`../../tests/README.md`](../../tests/README.md)：测试脚本、共享 harness 与运行方式。
4. [`selftest.md`](selftest.md)：最近一次全量自动验收结果。
5. [`../../AGENTS.md`](../../AGENTS.md)：代码边界与硬约束。

## 2. 测试分层

- **单元/渲染**：`cargo test`，包括 `src/` 单元测试、`tests/render_compat.rs` 和 `tests/golden.rs`（32 条 golden）。适合解析器、URL/协议、缓存、Trust 配置等纯逻辑。
- **模块 feature 测试**：`tests/features/<module>.test.mjs`，使用真实二进制 + 模块夹具 + headless Chrome。每个模块一个文件，可单独运行，也可通过 `node tests/run-feature.mjs <module>` 运行；覆盖 HTTP 路由、页面渲染、真实点击/滚动/主题/导航等。
- **静态与发布检查**：`check-css-baseline.mjs`、`check-js-baseline.mjs`、`check-code-standards.mjs`、`baseline-probe.mjs`、`format-probe.mjs`、`format-stress.mjs`、`perf-source.mjs`、`smoke-artifact.sh`、`trust-tty.sh`；`run-all.sh` 汇总核心阶段，`format-probe.mjs`、`baseline-probe.mjs` 与 `visual-walkthrough.mjs` 按需单独运行。
- **代码规模门禁**：`node tests/check-code-standards.mjs` 检查文件行数（生产文件 1000 行、测试文件 1500 行）与生产函数长度（150 行；Rust 非测试 `fn` 去注释/字符串后按花括号配平，TS 用 TypeScript AST；测试文件不检查函数长度）。超限项登记在 [`tests/code-size-baseline.json`](../../tests/code-size-baseline.json)，只许下降：新超限、超出基线、低于基线（未收紧）都会失败，输出 `文件:行` 与当前值/阈值/基线值。拆分或缩小后运行 `--update` 收紧基线；确需新增/增长或首次建基线时显式用 `--update --allow-growth`，并在 PR 里说明。`run-all.sh` 与 CI 只跑检查，不调用 `--update`。
- **全量后自动视觉验收（必须）**：每次功能/fix 全量测试通过后，必须用真实浏览器/自动化脚本对本次改动做截图对比；截图无法体现交互过程或动画时录制动图（GIF）。证据放 `docs/testing/evidence/<YYYY-MM-DD>/`，报告放 `docs/testing/reports/` 并登记到 `docs/testing/reports/README.md`。只有纯文档改动可跳过报告。

## 3. 夹具规则

- 夹具按**功能/模块**拆分，目录名固定为 `markdown`、`directory`、`search`、`source`、`encoding`、`layout`、`navigation`、`html`、`archives`、`media`、`export`、`security`、`baseline`、`settings`、`limits`、`plugins`（共 16 个模块）。不要按日期、版本号、Issue 或某个旧版页面命名夹具。
- 每个模块固定 `README.md` + `root/`。`root/` 可直接作为 `--root` 启动；README 写清对应 `F-xx`、启动命令、自动测试命令与人工复测步骤。
- 大文件、批量搜索语料、临时证书等不放进仓库，由 feature 测试在临时副本里生成；二进制样例只保留必要的压缩包/媒体/图片/PDF。
- 新增或修改功能时更新对应模块的 `root/`、`README.md` 和 `tests/features/<module>.test.mjs`；如果确实出现新模块，同时更新 `tests/fixtures/README.md`、`tests/run-feature.mjs` 自动发现即可（它按 `tests/features/*.test.mjs` 发现模块）。

## 4. 运行测试

```bash
# 单个模块（推荐开发时先跑）
node tests/run-feature.mjs markdown
node tests/run-feature.mjs layout html

# 全部模块（默认最多 4 个隔离子进程并行）
node tests/run-feature.mjs

# 指定并发度（1 = 串行）
node tests/run-feature.mjs --jobs 1

# 全量验收（含 cargo 测试、静态检查、全部模块、性能与产物冒烟）
bash tests/run-all.sh
```

`tests/features/harness.mjs` 负责启动真实二进制、复制夹具到临时副本、启动 headless Chrome、提供 `fetchText` / CDP `evaluate` / `waitFor`。默认读取 `MIRADOR_BIN`，否则使用 `target/release/mirador` 或 `target/debug/mirador`；`CHROME=` 可指定浏览器路径。

Chromium 111 基线自检（需要对应浏览器二进制；111 为门禁，109/105 为诊断）：

```bash
node tests/baseline-probe.mjs --profile=111
CHROME=/path/to/chromium-109 node tests/baseline-probe.mjs --profile=109
CHROME=/path/to/chromium-105 node tests/baseline-probe.mjs --profile=105
```

代码规模门禁（已接入 `run-all.sh` 与 CI；需要 `web/node_modules` 里的 TypeScript，先 `npm --prefix web ci`）：

```bash
node tests/check-code-standards.mjs          # 与基线完全一致才通过
node tests/check-code-standards.mjs --update # 只收紧基线（接受变小/移除），拒绝新增或抬高峰值
node tests/check-code-standards.mjs --update --allow-growth  # 首次建基线或评审可见的合法增长
```

阈值与范围：生产文件 1000 行（`src/**/*.rs`、`build.rs`、`web/src/**/*.{ts,tsx,css}`、`assets/*.css`），测试文件 1500 行（`tests/**`，不含 `fixtures/` 与 `golden/`），生产函数 150 行。`--update` 只应在本地收紧基线时使用；CI 与 `run-all.sh` 只跑普通检查。当前值与基线不一致（缩小未收紧、或新增/增大）都会失败，需在同一个 PR 里收紧基线或拆分代码。

## 5. 开发与回归流程

1. **改代码前**：阅读相关 `F-xx`、`tests/fixtures/<module>/README.md` 和 `tests/features/<module>.test.mjs`。
2. **改代码时**：同步更新受影响模块的夹具说明、测试断言与 `features.md` 的映射；新功能追加 `F-xx` 编号。改到生产文件/函数后跑 `node tests/check-code-standards.mjs`；拆分或缩小后记得用 `--update` 收紧基线并一起提交。
3. **局部验证**：只跑受影响模块，例如 `node tests/run-feature.mjs search`；需要新场景时直接加进该模块测试文件，不要再写跨全部功能的单体探针。
4. **全量验收**：用户确认效果后运行 `bash tests/run-all.sh`，并把结果写入 `docs/testing/selftest.md`；失败项记录可复现步骤与夹具模块。
5. **自动截图对比与报告（必须）**：全量通过后自己启动真实浏览器/自动化脚本，对本次改动执行截图对比验证；静态截图看不出交互/动画时录 GIF。证据放 `docs/testing/evidence/<YYYY-MM-DD>/`，按 `docs/testing/reports/TEMPLATE.md` 写日期报告，并在 `docs/testing/reports/README.md` 登记；测试用的临时配置与进程清理掉，证据和报告保留。

## 6. 手工/视觉验收注意点

- 验收从夹具 `README.md` 的人工复测步骤出发，只通过可见 UI 操作；不要用 JS 注入改 DOM 或 localStorage。
- 至少覆盖：页面存在、关键文案、关键交互后的状态、布局无横向溢出/遮挡、控制台无错误。
- 瞬时状态（toast、抽屉、预览岛、导出菜单）在同一次操作序列里完成“打开 → 等待 → 截图”。
- 发现失败记录：功能编号、模块、步骤、预期、实际、截图路径与控制台错误；修好后补对应模块自动测试。
- 报告模板见 [`reports/TEMPLATE.md`](reports/TEMPLATE.md)；功能/fix 全量后必须写报告并登记，证据使用 PNG 截图或 GIF（交互/动画）。
