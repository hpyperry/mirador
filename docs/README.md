# mirador 文档地图

这里是当前文档的入口。mirador 是单文件、离线、零外部请求的只读目录/工作区浏览
服务器，Markdown 是一等渲染能力；产品入口见根目录的
[`README.md`](../README.md)，改动指南见 [`AGENTS.md`](../AGENTS.md)，术语表见
[`GLOSSARY.md`](../GLOSSARY.md)，版本变化见 [`CHANGELOG.md`](../CHANGELOG.md)。

## 按用途查找

| 目录 | 内容 | 入口 |
|---|---|---|
| `architecture/` | 当前架构总览、ADR 决策记录与基础/插件划分图 | [overview.md](architecture/overview.md) · [ADRs](architecture/adr/README.md) · [feature-map.html](architecture/feature-map.html) |
| `guides/` | 安装/运行/Trust、渲染边界、代码块专项、本地构建卫生 | [install.md](guides/install.md) · [advanced.md](guides/advanced.md) · [code-blocks.md](guides/code-blocks.md) · [build-hygiene.md](guides/build-hygiene.md) |
| `manual/` | 面向使用者的功能手册（操作步骤） | [README.md](manual/README.md) |
| `reference/` | 功能矩阵与追踪编号 | [features.md](reference/features.md) |
| `../tests/` | 模块级自动测试与按功能拆分的夹具 | [tests/README.md](../tests/README.md) · [fixtures/README.md](../tests/fixtures/README.md) |
| `testing/` | 当前自测记录、测试方法、自动视觉验收报告与记录 | [selftest.md](testing/selftest.md) · [agent-guide.md](testing/agent-guide.md) · [reports/README.md](testing/reports/README.md) |
| `research/` | 历史研究笔记：comrak 差分、旧浏览器兼容审计、共享组件重复实现审计、界面文案审计 | [comrak-vs-markdown-it.md](research/comrak-vs-markdown-it.md) · [legacy-engine-compatibility.md](research/legacy-engine-compatibility.md) · [共享组件审计（2026-12-21）](research/shared-component-audit-2026-12-21/README.md) · [全站界面文案审计（2026-12-24）](research/copy-audit-2026-12-24.md) · [运行单元模型设计草案（2026-12-25）](research/run-unit-model-design.md) |
| `archive/` | 历史 Python 台账、旧浏览器验收、已完成的重写计划与旧名时期记录 | [README.md](archive/README.md) |
| `releases/` | 版本发布说明（旧版本保留更名前的 `mdview` 名称） | [4.2.0.md](releases/4.2.0.md) · [4.1.0.md](releases/4.1.0.md) · [4.0.0.md](releases/4.0.0.md) · [3.7.0.md](releases/3.7.0.md) · [3.6.1.md](releases/3.6.1.md) · [3.6.0.md](releases/3.6.0.md) · [3.5.0.md](releases/3.5.0.md) · [3.4.1.md](releases/3.4.1.md) · [3.4.0.md](releases/3.4.0.md) · [3.3.0.md](releases/3.3.0.md) · [3.2.0.md](releases/3.2.0.md) · [3.1.1.md](releases/3.1.1.md) · [3.1.0.md](releases/3.1.0.md) · [3.0.4.md](releases/3.0.4.md) · [3.0.3.md](releases/3.0.3.md) · [3.0.2.md](releases/3.0.2.md) · [3.0.1.md](releases/3.0.1.md) · [3.0.0.md](releases/3.0.0.md) · [2.6.0.md](releases/2.6.0.md) · [2.5.2.md](releases/2.5.2.md) · [2.5.1.md](releases/2.5.1.md) · [2.5.0.md](releases/2.5.0.md) · [2.4.0.md](releases/2.4.0.md) · [2.3.0.md](releases/2.3.0.md) · [2.2.3.md](releases/2.2.3.md) · [2.2.2.md](releases/2.2.2.md) · [2.2.1.md](releases/2.2.1.md) · [2.2.0.md](releases/2.2.0.md) · [2.1.0.md](releases/2.1.0.md) · [2.0.1.md](releases/2.0.1.md) |
| `agents/` | Agent skills 配置：Issue tracker、triage 标签、domain docs | [issue-tracker.md](agents/issue-tracker.md) · [triage-labels.md](agents/triage-labels.md) · [domain.md](agents/domain.md) |
| `index.md` + `preview/` | 作为服务根时使用的示例文档与夹具，不是产品文档 | [index.md](index.md) · [preview/](preview/) |

## 文档状态

- **current**：描述当前实现，改代码时优先依据它。`README.md`、`AGENTS.md`、
  `GLOSSARY.md`、`architecture/overview.md`、`architecture/adr/`、`guides/`、
  `manual/`、`reference/features.md`、`testing/`（`reports/` 为功能/fix 全量后必须写的验收报告）。
- **historical**：归档内容与旧发布说明，保留当时的命令、计数、旧名 `mdview` 与行为，
  不代表当前实现。`archive/`、`releases/`、`CHANGELOG.md`、`research/` 里的旧审计。
- **fixture**：`docs/index.md`、`guides/` 与 `preview/` 同时作为 `--root docs` 的演示
  内容；自动测试夹具统一在 `tests/fixtures/<module>/`。

项目于 2026-12-19 由 `mdview` 更名为 `mirador`，不保留旧名兼容；历史文档中的旧名、
旧配置目录与旧查询标记只用于追溯。

## 维护规则

1. 改变用户可见行为时，更新 [`reference/features.md`](reference/features.md) 对应行的
   验收口径与测试映射；新功能追加新编号，不重排旧编号。
2. 每个功能模块固定一份夹具 `tests/fixtures/<module>/README.md` + `root/` 与一份
   自动测试 `tests/features/<module>.test.mjs`；不按日期/版本新增夹具。功能改动时
   同时更新三处：`F-xx`、夹具 README/root、模块测试。索引见
   [`tests/fixtures/README.md`](../tests/fixtures/README.md)。
3. 做出难以回退、且未来读者会问“为什么”的选择时，新增 ADR；ADR 放在
   [`architecture/adr/`](architecture/adr/)，并更新相关指南；与当前实现偏离的旧 ADR
   直接删除/改写并同步索引，编号不复用。
4. 自动验收结果写入 [`testing/selftest.md`](testing/selftest.md)，测试方法见
   [`testing/agent-guide.md`](testing/agent-guide.md)。每次功能/fix 全量测试通过后
   都必须用真实浏览器/自动化脚本做截图对比，写 `testing/reports/` 与
   `testing/evidence/<YYYY-MM-DD>/`；只有纯文档改动可以跳过报告。
5. 文档内部链接由 `node tests/check-doc-links.mjs` 检查；移动文档后必须同时更新
   所有相对链接。
6. 历史文档不重写行为；如需修正，只加“历史说明”并指向当前文档。
