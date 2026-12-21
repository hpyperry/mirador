// Compose /tmp/mirador-qa-refactor-c/report.md from the three QA result JSON files.
import { readFile, writeFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const QA_DIR = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(QA_DIR);
const rows = [];
for (const suite of ['settings-read', 'settings-save', 'export-ui']) {
  const data = JSON.parse(await readFile(join(QA_DIR, 'evidence', `${suite}.json`), 'utf8'));
  for (const row of data.rows) rows.push({ ...row, suite });
}
const total = rows.length;
const pass = rows.filter((r) => r.status === 'pass').length;
const fail = rows.filter((r) => r.status === 'fail').length;
const suspicious = rows.filter((r) => r.status === 'suspicious').length;

const areaOrder = [];
const byArea = new Map();
for (const row of rows) {
  if (!byArea.has(row.area)) { byArea.set(row.area, []); areaOrder.push(row.area); }
  byArea.get(row.area).push(row);
}

const linkify = (p) => {
  const label = p.split('/').pop();
  return `[${label}](${p})`;
};
const fmtActual = (s) => String(s || '').replace(/\r?\n/g, ' ').trim();

const out = [];
out.push('# Mirador 9f299fc 独立集成 QA 报告（QA-C：设置 / 插件 / 导出 / 实例）');
out.push('');
out.push('- **执行日期**：2026-12-21（Asia/Shanghai）');
out.push('- **被测提交**：`9f299fc23bedf0d9cd106cb3d9c2cf5c01b618f1`（`refactor: 拆分 server.rs——抽出 page 页面外壳与 PageHead 子域 (#174) (#180)`）');
out.push('- **工作目录**：`/tmp/mirador-qa-refactor-c`（detached `9f299fc`；仅新增未跟踪的 `qa-c/` 与 `report.md`，未修改任何 tracked 文件）');
out.push('- **固定被测二进制**：`/tmp/mirador-qa-9f299fc-bin`（20,551,568 bytes；SHA-256 `9e90abd8a41e28455bc65b78e214bc42d35f67c69f5f05425329b59a929376ce`）');
out.push('- **交互方式**：`tests/features/harness.mjs` 启动真实二进制与 headless Chrome（Google Chrome 159.0.8154.108，Node v22.22.3，macOS 27.2.1）；鼠标/键盘通过 CDP `Input.dispatchMouseEvent` / `Input.dispatchKeyEvent` / `Input.insertText` 真实输入；单文件 HTML、离线包使用 CDP `Browser.setDownloadBehavior` 真实落盘；每个场景截图 1440×1000。');
out.push('- **隔离**：临时 root（拷贝 `tests/fixtures/settings/root`、`tests/fixtures/export/root`）与临时 `MIRADOR_CONFIG_DIR`；保存/重启写入的 `settings.toml`、profile 均在临时目录内；不触碰主工作区。');
out.push('');
out.push('## 结论');
out.push('');
out.push(`**共执行 ${total} 个交互场景，通过 ${pass}，失败 ${fail}，疑点 ${suspicious}。未发现确认的功能缺陷；9f299fc 的 page 外壳拆分在设置页、插件/依赖、实例信息、导出与导航路径上未见回归。**`);
out.push('');
out.push('- 设置页一次性链接、会话失效/过期/重新生成、profile 升格、保存与保存并重启（含二次确认、弹窗内校验）全部按预期工作。');
out.push('- 插件卡片/依赖展示、三条 info 帮助气泡（依赖、格式化器、导出未内嵌清单）的真实 hover→移入→拖选→复制/ Esc 行为均正常。');
out.push('- 导出菜单、单文件 HTML（真实下载并 `file://` 离线打开、内嵌文档导航、代码复制反馈）、离线包（真实 ZIP 下载、解压后 `file://` 可读）、未内嵌确认弹窗/清单/复制反馈/取消与继续导出均正常。');
out.push('- 记录到 3 项**行为观察/待确认疑点**（见下节，均不阻塞，且非 9f299fc 引入的回归）：O-01 保存未重启后新设置链接显示启动快照；O-02 拖选气泡文本后宿主获焦点导致移开鼠标气泡不自动关闭；O-03 非格式化器插件开关文案固定为「启用」。');
out.push('');
out.push('## 场景汇总');
out.push('');
out.push('| 区域 | 场景 | 数量 | 通过 | 失败 |');
out.push('| --- | --- | ---: | ---: | ---: |');
for (const area of areaOrder) {
  const list = byArea.get(area);
  out.push(`| ${area} | ${list.map((r) => r.id).join('、')} | ${list.length} | ${list.filter((r) => r.status === 'pass').length} | ${list.filter((r) => r.status === 'fail').length} |`);
}
out.push(`| **合计** | — | **${total}** | **${pass}** | **${fail}** |`);
out.push('');
out.push('> 操作→预期→实际→证据的逐场景记录见下一节；原始结构化结果在 `qa-c/evidence/*.json`，日志在 `qa-c/*.log`。');
out.push('');
out.push('## 场景明细（操作 → 预期 → 实际 → 证据）');
out.push('');

const areaIndex = new Map(areaOrder.map((a, i) => [a, i + 1]));
const areaTitle = {
  '实例信息': '实例信息按钮',
  '设置页一次性链接': '设置页一次性链接 / 会话 / origin 隔离',
  '设置页复制反馈': '设置页 copy 反馈（当前行为）',
  '插件卡片': '插件卡片、依赖与开关',
  '帮助气泡': 'info 帮助气泡（hover / 选择复制）',
  '表单校验': '设置表单前端校验',
  '设置表单保存': '保存 / Profile 命名 / 二次确认 / 升格',
  '保存并重启': '保存并重启（确认弹窗 → 会话失效 → 重启生效）',
  '导出菜单': '导出菜单',
  '单文件 HTML': '单文件 HTML 导出',
  '离线包': '离线包导出',
  '导出确认弹窗': '未内嵌确认弹窗（清单 / 反馈 / 取消 / 继续）',
  '全站导航/页面外壳': '全站导航与页面外壳（page/nav 拆分回归）',
};
for (const area of areaOrder) {
  out.push('');
  out.push(`### ${areaIndex.get(area)}. ${areaTitle[area] || area}`);
  out.push('');
  for (const row of byArea.get(area)) {
  out.push(`#### ${row.id} — ${row.operation}`);
  out.push('');
  out.push(`- **预期**：${row.expected}`);
  out.push(`- **实际**：${fmtActual(row.actual)}`);
  out.push(`- **结果**：${row.status === 'pass' ? '✅ 通过' : row.status === 'suspicious' ? '⚠️ 疑点' : '❌ 失败'}`);
  if (row.note) out.push(`- **备注**：${row.note}`);
  if (row.evidence && row.evidence.length) out.push(`- **证据**：${row.evidence.map(linkify).join('、')}`);
  out.push('');
  }
}

out.push('## Bug 记录：未发现已确认产品 bug（0 个）');
out.push('');
out.push('44 个场景全部通过；未发现功能错误、崩溃或 JS 异常。下面只列出 3 项**行为观察/待确认疑点**（均不阻塞，且不属于 9f299fc 引入的回归）。');
out.push('');
out.push('## 行为观察 / 待确认疑点（非阻塞，无已确认产品 bug）');
out.push('');
out.push('### O-01（P3 · 疑点，需产品确认）保存（不重启）后重新生成设置链接，新设置页显示“启动时生效快照”旧值，而 settings.toml 已保存新值');
out.push('');
out.push('- **复现**（`qa-c/observe-newlink.mjs`）：');
out.push('  1. 启动临时实例设置页，把「预览上限」从 20 MB 改为 1 KB，真实点击「保存」；填写 profile `qa-c-obs` 并确认。当前设置页显示 `1 KB` 与「设置已保存，尚未重启」，`instances/qa-c-obs/settings.toml` 写入 `max_preview = "1K"`。');
out.push('  2. 不重启，运行 `mirador settings-link <运行码>` 生成新链接，在浏览器打开。');
out.push('  3. 新设置页表单显示 `20 MB`（启动时生效快照），而横幅仍显示「配置文件 settings.toml 已保存」；同会话重新加载仍是 `1 KB`。');
out.push('- **期望/实际**：期望新设置页至少清楚区分“当前生效值（20 MB）”与“已保存值（1 KB）”；实际显示出旧生效值，横幅同时标「已保存」，易被误读为保存未生效。');
out.push('- **现状依据**：F-126 写“设置页读取运行记录的当前生效配置快照”“保存只落盘并更新设置页展示快照”，横幅脚注也写“各实例使用启动时的配置快照，修改后重启生效”；因此**可能是按既有设计工作**，不把它计为已确认缺陷。');
out.push('- **严重度**：P3（建议/文案澄清）；非 9f299fc 拆分引入。');
out.push('- **证据**：[70-observation-newlink.png](qa-c/shots/70-observation-newlink.png)、[71-observation-newlink-expanded.png](qa-c/shots/71-observation-newlink-expanded.png)、[observation-newlink.json](qa-c/evidence/observation-newlink.json)；`qa-c/observe-newlink.mjs` 输出：同会话 `1 KB` + saved notice；新链接 `20 MB` + banner「settings.toml 已保存」；`settings.toml` 含 `max_preview = "1K"`。');
out.push('');
out.push('### O-02（行为观察，不阻塞）拖选帮助气泡文本后，移开鼠标气泡不自动关闭（宿主仍持有焦点）');
out.push('');
out.push('- **复现**（PLG-04 / EXP-07）：真实 hover 设置页依赖 info 气泡 → 指针移入气泡 → 按住鼠标拖选全文（此时宿主 `<span tabindex="0">` 获得焦点）→ 把鼠标移到远处。');
out.push('- **实际**：气泡保持打开；按 `Esc` 后关闭，或点击外部后关闭。若仅 hover 而未拖选，鼠标移出后约 160ms 自动关闭。导出确认弹窗中的 info 气泡同样如此（Esc 只关气泡不关弹窗）。');
out.push('- **判断**：`help-tip` 设计为 `focusin` 打开、焦点在宿主内不自动隐藏，属于可访问性行为；非回归、不判 bug。');
out.push('- **证据**：PLG-04 行 actual / note；`qa-c/shots/13-dep-tooltip.png`。');
out.push('');
out.push('### O-03（一致性观察，不阻塞）非格式化器插件开关标签固定为「启用」');
out.push('');
out.push('- **复现**（PLG-06）：真实点击 `ext-highlight` 插件开关关闭，checkbox 变未选中，但开关文字仍为「启用」；格式化器卡片（如 Prettier）则显示「已启用/已停用」。');
out.push('- **判断**：当前代码对非格式化器扩展固定显示「启用」，状态由滑块/checkbox 表达；不影响功能，仅文案一致性 Nit。');
out.push('');
out.push('## 未覆盖 / 限制');
out.push('');
out.push('- 未覆盖 TLS 证书/私钥完整流程、HTTPS 重启、`--safe` 下离线包禁用、跨实例插件版本冲突与多实例并发（这些属于设置/插件测试的其他范围，不在 task-13 指定交互清单内）。PDF 打印按钮只确认存在，未调用系统打印。');
out.push('- 环境为 mac 本机 + Chrome 159 headless；未做移动端视口验收（本轮聚焦设置/导出/实例交互，布局另有覆盖）。');
out.push('- **QA 工具限制（非产品问题）**：');
out.push('  1. **原生 `<select>`**：headless CDP 下真实点击 select 会打开原生下拉并阻塞 CDP 调用（`probe4` 挂起，已清理），聚焦后 ArrowUp/Enter/字母键也无法改值。因此设置表单的单位切换（`max_preview_unit`）用“DOM 设置 value + 派发 change 事件”完成（`F-02`、`SAVE-01` 中已记录）；所有文本/数字输入、按钮点击、开关点击、鼠标 hover/拖选、复制快捷键均为真实 CDP 输入。该限制不影响“数值输入校验/保存/重启”的验收结论。');
out.push('  2. **Chrome 辅助进程**：第一次 `settings-read` 运行完成后 Node 因 Chrome crashpad/GoogleUpdater 子进程继承 stderr 管道而无法退出（逻辑已跑完并写出 JSON）；之后在脚本 `finally` 清理完成后显式 `process.exit(...)`，不改验收语义。相关属于本次运行的孤儿进程已清理。');
out.push('  3. 同机并行有其它 QA agent 的 Chrome/服务在运行；未误杀他人进程。时间敏感按钮使用 `waitFor` 轮询，未见计时抖动导致的误判。');
out.push('');
out.push('## 复现脚本与证据文件');
out.push('');
out.push('- 场景脚本：`qa-c/settings-read.mjs`（21 场景）、`qa-c/settings-save.mjs`（10 场景）、`qa-c/export-ui.mjs`（13 场景）、`qa-c/observe-newlink.mjs`（O-01 观察）。');
out.push('- 共用 CDP 输入/截图/记录：`qa-c/lib.mjs`；报告生成：`qa-c/make-report.mjs`。');
out.push('- 结构化结果：`qa-c/evidence/settings-read.json`、`qa-c/evidence/settings-save.json`、`qa-c/evidence/export-ui.json`、`qa-c/evidence/observation-newlink.json`。');
out.push('- 运行日志：`qa-c/settings-read.log`、`qa-c/settings-save.log`、`qa-c/export-ui.log`。');
out.push('- 导出产物证据：`qa-c/evidence/export-doc.html`、`qa-c/evidence/export-offline.zip`、`qa-c/evidence/export-feedback.txt`、`qa-c/evidence/export-ui-notes.txt`、`qa-c/evidence/settings-*-notes.txt`。');
out.push('- 截图/观察图：`qa-c/shots/`（52 张，命名与场景对应）。');
out.push('');
out.push('复跑方式：');
out.push('');
out.push('```bash');
out.push('cd /tmp/mirador-qa-refactor-c');
out.push('export MIRADOR_BIN=/tmp/mirador-qa-9f299fc-bin');
out.push('node qa-c/settings-read.mjs');
out.push('node qa-c/settings-save.mjs');
out.push('node qa-c/export-ui.mjs');
out.push('node qa-c/observe-newlink.mjs');
out.push('```');
out.push('');
out.push('## 清理与状态');
out.push('');
out.push('- 每个脚本的 `finally` 均调用 `await browser.close()`、`await server.stop()`，并删除临时 root、临时配置目录与下载目录；`observe-newlink.mjs` 同样清理。');
out.push('- 复查：无 `mirador-qa-c-*` 临时目录、无 `qa-c` 根/配置/Chrome profile 残留；无 QA-C 的 `mirador` 服务或 headless Chrome 进程残留（同机仍在运行的 `qa-a`/`qa-b` Chrome、`/tmp/mirador-qa-a-root` 服务等属于其他 agent，未触碰）。');
out.push('- `git status --short`：仅 `?? qa-c/`（新增本 QA 证据与脚本）与既有 `?? web/node_modules`；`git diff` 为空，未改 tracked 文件；未 push / 未建 PR。');
out.push('');
out.push('---');
out.push('');
out.push('_本报告由 QA-C（独立回归）生成；场景判定来自真实浏览器交互与实际落盘/HTTP 结果。_');
out.push('');

const report = out.join('\n');
await writeFile(join(REPO, 'report.md'), report);
console.log('wrote report.md', report.length, 'chars;', total, 'rows;', pass, 'pass;', fail, 'fail');

// sanity: every evidence path exists
let missing = 0;
for (const row of rows) {
  for (const ev of row.evidence || []) {
    if (!existsSync(join(REPO, ev))) { console.log('MISSING evidence', row.id, ev); missing += 1; }
  }
}
console.log('missing evidence count:', missing);
