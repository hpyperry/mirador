#!/usr/bin/env node
// 代码规模门禁：文件行数与生产函数长度，只许下降的基线 ratchet。
//
// 阈值：
//   - 生产文件 1000 行：src/**/*.rs、build.rs、web/src/**/*.{ts,tsx,css}、assets/*.css
//   - 测试文件 1500 行：tests/**（不含 tests/fixtures/ 与 tests/golden/）
//   - 生产函数 150 行：Rust 非测试 fn（去注释/字符串后花括号配平）、
//     TS 函数/方法/箭头函数（TypeScript AST）；测试文件不做函数长度检查
//
// 基线 tests/code-size-baseline.json 只记录当前超限项，键是相对仓库根、用 `/` 分隔的路径；
// 函数键是 `路径::函数名`（类方法为 `路径::类名.方法名`，同名且都超限时加 `#1`/`#2` 后缀）。
// 普通检查要求当前值与基线完全一致：
//   - 新超限、比基线大、比基线小（已缩小但未收紧基线）都失败
//   - 拆分/缩小后运行 `--update` 收紧基线；`--update` 默认拒绝新增或抬高峰值
//   - 首次建立基线或有评审可见的合法增长时，显式运行 `--update --allow-growth`
//
// Usage:
//   node tests/check-code-standards.mjs
//   node tests/check-code-standards.mjs --update
//   node tests/check-code-standards.mjs --update --allow-growth

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const ROOT = process.cwd();
const BASELINE_REL = 'tests/code-size-baseline.json';
const FILE_THRESHOLD = 1000;
const TEST_FILE_THRESHOLD = 1500;
const FUNCTION_THRESHOLD = 150;

const args = new Set(process.argv.slice(2));
const UPDATE = args.has('--update');
const ALLOW_GROWTH = args.has('--allow-growth');
const HELP = args.has('--help') || args.has('-h');
for (const arg of args) {
  if (!['--update', '--allow-growth', '--help', '-h'].includes(arg)) {
    console.error(`code standards: 未知参数 ${arg}`);
    console.error('用法：node tests/check-code-standards.mjs [--update [--allow-growth]]');
    process.exit(2);
  }
}
if (HELP) {
  console.log('用法：node tests/check-code-standards.mjs [--update [--allow-growth]]');
  console.log('  （无参数）检查当前工作树与 tests/code-size-baseline.json 是否一致');
  console.log('  --update              只收紧基线：接受变小/移除，拒绝新增或抬高峰值');
  console.log('  --update --allow-growth  首次建立基线，或显式接受新增债务/增长');
  process.exit(0);
}
if (ALLOW_GROWTH && !UPDATE) {
  console.error('code standards: --allow-growth 只能与 --update 一起使用');
  process.exit(2);
}

function fail(message) {
  console.error(`code standards: ${message}`);
  process.exit(2);
}

function toPosix(path) {
  return path.replaceAll('\\', '/');
}

// 只扫描 git 跟踪且当前存在的工作区文件：node_modules、target、未入库的临时产物
// 不会影响结果；已删除但尚未暂存的路径仍会出现在 ls-files 中。
function listTrackedFiles() {
  let out;
  try {
    out = execFileSync('git', ['ls-files', '-z'], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    fail(`无法执行 git ls-files（请在仓库根目录运行）：${error.message}`);
  }
  return out
    .split('\0')
    .filter(Boolean)
    .map(toPosix)
    .filter((rel) => existsSync(join(ROOT, rel)))
    .sort();
}

const PRODUCTION_FILE = /^(?:src\/.*\.rs|build\.rs|web\/src\/.*\.(?:ts|tsx|css)|assets\/[^/]+\.css)$/;
const TEST_FILE = /^tests\/(?!fixtures\/|golden\/)/;

function isProductionFile(rel) {
  return PRODUCTION_FILE.test(rel);
}

function isTestFile(rel) {
  return TEST_FILE.test(rel);
}

function countLines(text) {
  if (text.length === 0) return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

function lineOfIndex(text, index) {
  let line = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

// ---------------------------------------------------------------------------
// Rust：把注释/字符串/字符字面量抹成空格（保留换行），再做花括号配平。
// ---------------------------------------------------------------------------

function isIdentChar(ch) {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

function maskRust(text) {
  const out = text.split('');
  const length = text.length;
  const blank = (from, to) => {
    for (let k = from; k < to; k++) {
      if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
    }
  };
  let i = 0;
  while (i < length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '/' && next === '/') {
      let j = i + 2;
      while (j < length && text[j] !== '\n') j++;
      blank(i, j);
      i = j;
      continue;
    }
    if (ch === '/' && next === '*') {
      // Rust 的块注释可以嵌套。
      let j = i + 2;
      let depth = 1;
      while (j < length && depth > 0) {
        if (text[j] === '/' && text[j + 1] === '*') {
          depth++;
          j += 2;
        } else if (text[j] === '*' && text[j + 1] === '/') {
          depth--;
          j += 2;
        } else {
          j++;
        }
      }
      blank(i, j);
      i = j;
      continue;
    }
    if (!isIdentChar(text[i - 1])) {
      // 原始字符串：r"..."、r#"..."#、br#"..."#、cr#"..."#。
      let prefixEnd = i;
      if ((ch === 'b' || ch === 'c') && next === 'r') prefixEnd = i + 1;
      if (text[prefixEnd] === 'r') {
        let j = prefixEnd + 1;
        let hashes = 0;
        while (text[j] === '#') {
          hashes++;
          j++;
        }
        if (text[j] === '"') {
          const close = `"${'#'.repeat(hashes)}`;
          const end = text.indexOf(close, j + 1);
          const stop = end < 0 ? length : end + close.length;
          blank(i, stop);
          i = stop;
          continue;
        }
      }
      // 字节/C 字符串 b"..."、c"..."。
      if ((ch === 'b' || ch === 'c') && next === '"') {
        let j = i + 2;
        while (j < length) {
          if (text[j] === '\\') j += 2;
          else if (text[j] === '"') {
            j++;
            break;
          } else {
            j++;
          }
        }
        blank(i, j);
        i = j;
        continue;
      }
    }
    if (ch === '"') {
      let j = i + 1;
      while (j < length) {
        if (text[j] === '\\') j += 2;
        else if (text[j] === '"') {
          j++;
          break;
        } else {
          j++;
        }
      }
      blank(i, j);
      i = j;
      continue;
    }
    if (ch === "'") {
      // 区分字符字面量和生命周期；只有前者需要抹掉（'}' 之类会干扰配平）。
      let j = i + 1;
      if (text[j] === '\\') {
        j += 2;
        while (j < length && text[j] !== "'" && text[j] !== '\n') j++;
        if (text[j] === "'") {
          blank(i, j + 1);
          i = j + 1;
          continue;
        }
      } else {
        const cp = text.codePointAt(j);
        if (cp !== undefined) {
          const width = cp > 0xffff ? 2 : 1;
          if (text[j + width] === "'") {
            blank(i, j + width + 1);
            i = j + width + 1;
            continue;
          }
        }
      }
      i++;
      continue;
    }
    i++;
  }
  return out.join('');
}

function matchBrace(masked, open) {
  let depth = 0;
  for (let i = open; i < masked.length; i++) {
    if (masked[i] === '{') depth++;
    else if (masked[i] === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// 找到被 #[cfg(test)] 或 #[test]/#[tokio::test] 装饰的整个条目（mod 块或函数体）的区间。
function rustTestRanges(masked) {
  const ranges = [];
  const collect = (pattern) => {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(masked))) {
      let j = match.index + match[0].length;
      for (;;) {
        while (j < masked.length && /\s/.test(masked[j])) j++;
        if (masked[j] === '#' && masked[j + 1] === '[') {
          let depth = 0;
          let k = j + 1;
          for (; k < masked.length; k++) {
            if (masked[k] === '[') depth++;
            else if (masked[k] === ']') {
              depth--;
              if (depth === 0) break;
            }
          }
          j = k + 1;
          continue;
        }
        break;
      }
      let depth = 0;
      let end = -1;
      for (let k = j; k < masked.length; k++) {
        const ch = masked[k];
        if (ch === '(' || ch === '[') depth++;
        else if (ch === ')' || ch === ']') depth--;
        else if (depth <= 0 && ch === ';') {
          end = k;
          break;
        } else if (depth <= 0 && ch === '{') {
          end = matchBrace(masked, k);
          break;
        }
      }
      if (end >= 0) ranges.push([match.index, end]);
    }
  };
  collect(/#\[\s*cfg\s*\([^\]\n]*\btest\b[^\]\n]*\)\s*\]/g);
  collect(/#\[\s*(?:[A-Za-z_][A-Za-z0-9_]*::)*test\s*(?:\([^)]*\))?\s*\]/g);
  return ranges;
}

function mergeRanges(ranges) {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1] + 1) last[1] = Math.max(last[1], range[1]);
    else merged.push([...range]);
  }
  return merged;
}

function inRanges(ranges, position) {
  for (const [start, end] of ranges) {
    if (position < start) return false;
    if (position <= end) return true;
  }
  return false;
}

// 从 `impl ... {` 头里取出被实现的类型名，让同名方法（如多个 new）能区分开。
function implTypeName(header) {
  let text = header.replace(/\s+/g, ' ').trim();
  const whereAt = text.indexOf(' where ');
  if (whereAt >= 0) text = text.slice(0, whereAt);
  if (text.startsWith('<')) {
    let depth = 0;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '<') depth++;
      else if (text[i] === '>') {
        depth--;
        if (depth === 0) {
          text = text.slice(i + 1).trim();
          break;
        }
      }
    }
  }
  const forAt = text.lastIndexOf(' for ');
  let target = forAt >= 0 ? text.slice(forAt + 5) : text;
  target = target.trim();
  const angleAt = target.indexOf('<');
  if (angleAt >= 0) target = target.slice(0, angleAt).trim();
  const segments = target.match(/[A-Za-z_][A-Za-z0-9_]*/g) || [];
  return segments.join('::') || null;
}

function rustImplScopes(masked) {
  const scopes = [];
  const pattern = /^[ \t]*(?:pub(?:\([^)\n]*\))?\s+)?(?:unsafe\s+)?impl\b/gm;
  let match;
  while ((match = pattern.exec(masked))) {
    const implAt = masked.indexOf('impl', match.index);
    let open = -1;
    let parens = 0;
    let brackets = 0;
    for (let k = implAt + 4; k < masked.length; k++) {
      const ch = masked[k];
      if (ch === '(') parens++;
      else if (ch === ')') parens--;
      else if (ch === '[') brackets++;
      else if (ch === ']') brackets--;
      else if (parens === 0 && brackets === 0 && ch === '{') {
        open = k;
        break;
      } else if (parens === 0 && brackets === 0 && ch === ';') break;
    }
    if (open < 0) continue;
    const close = matchBrace(masked, open);
    if (close < 0) continue;
    scopes.push({
      start: match.index,
      end: close,
      typeName: implTypeName(masked.slice(implAt + 4, open)),
    });
  }
  return scopes;
}

function scanRustFunctions(rel, text) {
  const masked = maskRust(text);
  const excluded = mergeRanges(rustTestRanges(masked));
  const impls = rustImplScopes(masked);
  const functions = [];
  const pattern = /\bfn\s+([A-Za-z_][A-Za-z0-9_]*)/g;
  let match;
  while ((match = pattern.exec(masked))) {
    if (inRanges(excluded, match.index)) continue;
    // 找函数体的 `{`；trait 里没有函数体的声明在顶层 `;` 处结束，跳过。
    let parens = 0;
    let brackets = 0;
    let angles = 0;
    let open = -1;
    for (let k = match.index + match[0].length; k < masked.length; k++) {
      const ch = masked[k];
      if (ch === '(') parens++;
      else if (ch === ')') parens--;
      else if (ch === '[') brackets++;
      else if (ch === ']') brackets--;
      else if (ch === '<') angles++;
      else if (ch === '>' && masked[k - 1] !== '-') angles = Math.max(0, angles - 1);
      else if (parens === 0 && brackets === 0 && angles === 0) {
        if (ch === '{') open = k;
        if (ch === '{' || ch === ';') break;
      }
    }
    if (open < 0) continue;
    const close = matchBrace(masked, open);
    if (close < 0) continue;
    const startLine = lineOfIndex(text, match.index);
    const endLine = lineOfIndex(text, close);
    const impl = impls
      .filter((scope) => scope.start < match.index && match.index <= scope.end)
      .sort((a, b) => a.end - a.start - (b.end - b.start))[0];
    const name = match[1];
    functions.push({
      rel,
      baseName: impl && impl.typeName ? `${impl.typeName}::${name}` : name,
      startLine,
      endLine,
      lines: endLine - startLine + 1,
    });
  }
  return functions;
}

// ---------------------------------------------------------------------------
// TypeScript：用 web/ 里安装的 typescript 解析 AST，覆盖函数、方法、箭头函数与访问器。
// ---------------------------------------------------------------------------

function loadTypeScript() {
  try {
    const require = createRequire(join(ROOT, 'web/package.json'));
    return require('typescript');
  } catch (error) {
    fail(`找不到 web/node_modules/typescript；请先运行 npm --prefix web ci（${error.message}）`);
  }
}

function enclosingClassName(ts, node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isClassDeclaration(parent) || ts.isClassExpression(parent)) {
      return parent.name ? parent.name.text : null;
    }
  }
  return null;
}

function enclosingObjectName(ts, node, sourceFile) {
  let parent = node.parent;
  if (!parent || !ts.isObjectLiteralExpression(parent)) return null;
  for (let up = parent.parent; up; up = up.parent) {
    if (ts.isVariableDeclaration(up) || ts.isPropertyAssignment(up)) {
      return up.name.getText(sourceFile);
    }
    if (ts.isFunctionLike(up) || ts.isSourceFile(up) || ts.isClassLike(up)) return null;
  }
  return null;
}

function tsBaseName(ts, node, sourceFile) {
  const ownText = (name) => name.getText(sourceFile);
  if (ts.isConstructorDeclaration(node)) {
    const className = enclosingClassName(ts, node);
    return className ? `${className}.constructor` : 'constructor';
  }
  if (node.name) {
    if (
      ts.isMethodDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)
    ) {
      const className = enclosingClassName(ts, node);
      if (className) return `${className}.${ownText(node.name)}`;
      const objectName = enclosingObjectName(ts, node, sourceFile);
      if (objectName) return `${objectName}.${ownText(node.name)}`;
    }
    return ownText(node.name);
  }
  const parent = node.parent;
  if (
    parent &&
    (ts.isVariableDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isParameter(parent))
  ) {
    const owner = parent.name.getText(sourceFile);
    if (ts.isPropertyDeclaration(parent)) {
      const className = enclosingClassName(ts, node);
      if (className) return `${className}.${owner}`;
    }
    return owner;
  }
  if (
    parent &&
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  ) {
    return parent.left.getText(sourceFile);
  }
  return null;
}

function scanTsFunctions(ts, rel, text) {
  const sourceFile = ts.createSourceFile(
    rel,
    text,
    ts.ScriptTarget.Latest,
    true,
    rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const functions = [];

  function visit(node) {
    const isFunction =
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node);
    if (isFunction && node.body) {
      const start = node.getStart(sourceFile);
      const end = node.getEnd();
      const startLine = sourceFile.getLineAndCharacterOfPosition(start).line + 1;
      const endLine = sourceFile.getLineAndCharacterOfPosition(end - 1).line + 1;
      const baseName = tsBaseName(ts, node, sourceFile) || `<anonymous@${startLine}>`;
      functions.push({
        rel,
        baseName,
        startLine,
        endLine,
        lines: endLine - startLine + 1,
      });
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return functions;
}

// ---------------------------------------------------------------------------
// 扫描与基线比较
// ---------------------------------------------------------------------------

function buildCurrentState(ts) {
  const tracked = listTrackedFiles();
  const files = [];
  const productionFunctions = [];

  for (const rel of tracked) {
    const production = isProductionFile(rel);
    const test = isTestFile(rel);
    if (!production && !test) continue;
    let text;
    try {
      text = readFileSync(join(ROOT, rel), 'utf8');
    } catch (error) {
      fail(`读取 ${rel} 失败：${error.message}`);
    }
    files.push({
      rel,
      lines: countLines(text),
      threshold: test ? TEST_FILE_THRESHOLD : FILE_THRESHOLD,
      kind: test ? 'test' : 'production',
    });
    if (production && rel.endsWith('.rs')) {
      productionFunctions.push(...scanRustFunctions(rel, text));
    } else if (production && (rel.endsWith('.ts') || rel.endsWith('.tsx'))) {
      productionFunctions.push(...scanTsFunctions(ts, rel, text));
    }
  }

  const overFiles = {};
  for (const file of files) {
    if (file.lines > file.threshold) overFiles[file.rel] = file.lines;
  }

  // 只对超限函数建立键；同名且都超限时才加 #1/#2，普通同名函数不受影响。
  const overFunctions = productionFunctions.filter((fn) => fn.lines > FUNCTION_THRESHOLD);
  const groups = new Map();
  for (const fn of overFunctions) {
    const groupKey = `${fn.rel}::${fn.baseName}`;
    if (!groups.has(groupKey)) groups.set(groupKey, []);
    groups.get(groupKey).push(fn);
  }
  const functionEntries = [];
  for (const [groupKey, group] of groups) {
    group.sort((a, b) => a.startLine - b.startLine);
    group.forEach((fn, index) => {
      functionEntries.push({
        ...fn,
        key: group.length === 1 ? groupKey : `${groupKey}#${index + 1}`,
      });
    });
  }
  const overFunctionsByKey = {};
  for (const fn of functionEntries) overFunctionsByKey[fn.key] = fn.lines;

  functionEntries.sort((a, b) => compareKeys(a.key, b.key));
  return {
    files,
    productionFunctions,
    current: {
      files: sortObject(overFiles),
      functions: sortObject(overFunctionsByKey),
    },
    functionEntries,
  };
}

function compareKeys(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortObject(object) {
  return Object.fromEntries(Object.entries(object).sort(([a], [b]) => compareKeys(a, b)));
}

function loadBaseline() {
  const path = join(ROOT, BASELINE_REL);
  if (!existsSync(path)) return null;
  let data;
  try {
    data = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    fail(`${BASELINE_REL} 不是合法 JSON：${error.message}`);
  }
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    !data.files ||
    typeof data.files !== 'object' ||
    Array.isArray(data.files) ||
    !data.functions ||
    typeof data.functions !== 'object' ||
    Array.isArray(data.functions)
  ) {
    fail(`${BASELINE_REL} 格式无效：需要 { "files": {...}, "functions": {...} }`);
  }
  for (const [section, entries] of [
    ['files', data.files],
    ['functions', data.functions],
  ]) {
    for (const [key, value] of Object.entries(entries)) {
      if (key.includes('\\')) {
        fail(`${BASELINE_REL} 的 ${section} 键必须使用 / 分隔：${key}`);
      }
      if (!Number.isInteger(value) || value < 0) {
        fail(`${BASELINE_REL} 的 ${section}.${key} 必须是非负整数，实际为 ${JSON.stringify(value)}`);
      }
    }
  }
  return { files: { ...data.files }, functions: { ...data.functions } };
}

function baselineText(baseline) {
  return `${JSON.stringify(
    {
      files: sortObject(baseline.files),
      functions: sortObject(baseline.functions),
    },
    null,
    2,
  )}\n`;
}

function functionLabel(fn) {
  return fn.key.slice(fn.rel.length + 2);
}

function findFunctionForBaselineKey(key, allFunctions) {
  const separator = key.indexOf('::');
  if (separator < 0) return { rel: key, baseName: key, candidate: null };
  const rel = key.slice(0, separator);
  let baseName = key.slice(separator + 2);
  let ordinal = 0;
  const numbered = /^(.*)#(\d+)$/.exec(baseName);
  if (numbered) {
    baseName = numbered[1];
    ordinal = Number(numbered[2]);
  }
  const candidates = allFunctions
    .filter((fn) => fn.rel === rel && fn.baseName === baseName)
    .sort((a, b) => a.startLine - b.startLine);
  if (candidates.length === 0) return { rel, baseName, candidate: null };
  const overCandidates = candidates.filter((fn) => fn.lines > FUNCTION_THRESHOLD);
  let candidate;
  if (ordinal > 0) {
    candidate = (overCandidates.length >= ordinal ? overCandidates : candidates)[ordinal - 1] || null;
  } else {
    candidate = overCandidates[0] || candidates[0];
  }
  return { rel, baseName, candidate };
}

function checkAgainstBaseline(baseline, state) {
  const problems = [];
  const currentFileByRel = new Map(state.files.map((file) => [file.rel, file]));
  const overFileByRel = new Map(
    state.files.filter((file) => file.lines > file.threshold).map((file) => [file.rel, file]),
  );
  const overFunctionByKey = new Map(state.functionEntries.map((fn) => [fn.key, fn]));

  for (const file of overFileByRel.values()) {
    const base = baseline.files[file.rel];
    if (base === undefined) {
      problems.push(
        `[新超限] ${file.rel}:1 文件 ${file.lines} 行 > 阈值 ${file.threshold} 行（未登记基线）`,
      );
    } else if (file.lines > base) {
      problems.push(
        `[超出基线] ${file.rel}:1 文件 ${file.lines} 行 > 阈值 ${file.threshold} 行，基线 ${base} 行`,
      );
    } else if (file.lines < base) {
      problems.push(
        `[低于基线] ${file.rel}:1 文件 ${file.lines} 行 > 阈值 ${file.threshold} 行，基线 ${base} 行（已缩小但未收紧基线）`,
      );
    }
  }
  for (const [rel, base] of Object.entries(baseline.files)) {
    if (overFileByRel.has(rel)) continue;
    const file = currentFileByRel.get(rel);
    if (!file) {
      problems.push(`[基线失效] ${rel}：基线 ${base} 行，文件已删除或改名（需清理基线）`);
    } else {
      problems.push(
        `[低于基线] ${rel}:1 当前 ${file.lines} 行 ≤ 阈值 ${file.threshold} 行，基线 ${base} 行（已回到阈值内但未收紧基线）`,
      );
    }
  }

  for (const fn of state.functionEntries) {
    const base = baseline.functions[fn.key];
    const label = `${fn.rel}:${fn.startLine}-${fn.endLine} ${functionLabel(fn)}`;
    if (base === undefined) {
      problems.push(
        `[新超限] ${label} 当前 ${fn.lines} 行 > 阈值 ${FUNCTION_THRESHOLD} 行（未登记基线）`,
      );
    } else if (fn.lines > base) {
      problems.push(
        `[超出基线] ${label} 当前 ${fn.lines} 行 > 阈值 ${FUNCTION_THRESHOLD} 行，基线 ${base} 行`,
      );
    } else if (fn.lines < base) {
      problems.push(
        `[低于基线] ${label} 当前 ${fn.lines} 行 > 阈值 ${FUNCTION_THRESHOLD} 行，基线 ${base} 行（已缩小但未收紧基线）`,
      );
    }
  }
  for (const [key, base] of Object.entries(baseline.functions)) {
    if (overFunctionByKey.has(key)) continue;
    const { rel, candidate } = findFunctionForBaselineKey(key, state.productionFunctions);
    if (!candidate) {
      problems.push(`[基线失效] ${key}：基线 ${base} 行，当前未找到该函数（需清理基线）`);
    } else {
      const where = `${rel}:${candidate.startLine}-${candidate.endLine} ${key.slice(rel.length + 2)}`;
      const detail =
        candidate.lines > FUNCTION_THRESHOLD
          ? `当前 ${candidate.lines} 行 > 阈值 ${FUNCTION_THRESHOLD} 行，基线 ${base} 行（键已变化但未收紧）`
          : `当前 ${candidate.lines} 行 ≤ 阈值 ${FUNCTION_THRESHOLD} 行，基线 ${base} 行（已回到阈值内但未收紧基线）`;
      problems.push(`[低于基线] ${where} ${detail}`);
    }
  }

  return problems;
}

function updateBaseline(previous, state) {
  const current = state.current;
  if (previous === null && !ALLOW_GROWTH) {
    console.error(`code standards: 缺少 ${BASELINE_REL}；首次建立基线请显式运行：`);
    console.error('  node tests/check-code-standards.mjs --update --allow-growth');
    process.exit(1);
  }

  const added = [];
  const raised = [];
  const lowered = [];
  const removed = [];
  if (previous) {
    for (const section of ['files', 'functions']) {
      for (const [key, value] of Object.entries(current[section])) {
        const old = previous[section][key];
        if (old === undefined) added.push({ section, key, from: null, to: value });
        else if (value > old) raised.push({ section, key, from: old, to: value });
        else if (value < old) lowered.push({ section, key, from: old, to: value });
      }
      for (const [key, old] of Object.entries(previous[section])) {
        if (!(key in current[section])) removed.push({ section, key, from: old, to: null });
      }
    }
  }
  const growth = [...added, ...raised];
  if (growth.length > 0 && !ALLOW_GROWTH) {
    console.error('code standards: 基线只允许收紧，拒绝写入（新增或抬高峰值需要显式确认）：');
    for (const item of growth) {
      const scope = item.section === 'files' ? '文件' : '函数';
      const change = item.from === null ? `新增 ${item.to} 行` : `${item.from} → ${item.to} 行`;
      console.error(`  ${scope} ${item.key}：${change}`);
    }
    console.error('  如确需接受新增债务/增长，显式运行：');
    console.error('  node tests/check-code-standards.mjs --update --allow-growth');
    process.exit(1);
  }

  writeFileSync(join(ROOT, BASELINE_REL), baselineText(current));
  const summary =
    `文件 ${Object.keys(current.files).length} 项、函数 ${Object.keys(current.functions).length} 项`;
  if (!previous) {
    console.log(`code standards: 已建立基线 ${BASELINE_REL}（${summary}）`);
  } else {
    console.log(`code standards: 已更新基线 ${BASELINE_REL}（${summary}）`);
    console.log(
      `  降低 ${lowered.length} 项、移除 ${removed.length} 项、新增 ${added.length} 项、抬高 ${raised.length} 项`,
    );
  }
  for (const item of growth) {
    const scope = item.section === 'files' ? '文件' : '函数';
    const change = item.from === null ? `新增 ${item.to} 行` : `${item.from} → ${item.to} 行`;
    console.log(`  [允许增长] ${scope} ${item.key}：${change}`);
  }
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

const ts = loadTypeScript();
const state = buildCurrentState(ts);

if (UPDATE) {
  const previous = loadBaseline();
  updateBaseline(previous, state);
  process.exit(0);
}

const baseline = loadBaseline();
if (baseline === null) {
  console.error(`code standards: 缺少 ${BASELINE_REL}；首次建立基线请显式运行：`);
  console.error('  node tests/check-code-standards.mjs --update --allow-growth');
  process.exit(1);
}

const problems = checkAgainstBaseline(baseline, state);
if (problems.length > 0) {
  console.error(
    `code standards: ${problems.length} 个问题（阈值：生产文件 ${FILE_THRESHOLD} 行、测试文件 ${TEST_FILE_THRESHOLD} 行、生产函数 ${FUNCTION_THRESHOLD} 行）`,
  );
  for (const problem of problems) console.error(`  ${problem}`);
  console.error('');
  console.error('  新超限/增长需要拆分代码；仅“低于基线”可通过收紧基线解决：');
  console.error('  node tests/check-code-standards.mjs --update');
  console.error('  如确需接受新增债务/增长，显式运行：');
  console.error('  node tests/check-code-standards.mjs --update --allow-growth');
  process.exit(1);
}

const fileOver = Object.keys(state.current.files).length;
const functionOver = Object.keys(state.current.functions).length;
console.log(
  `code standards: ok（生产文件${state.files.filter((f) => f.kind === 'production').length}个、` +
    `测试文件${state.files.filter((f) => f.kind === 'test').length}个、` +
    `生产函数${state.productionFunctions.length}个；` +
    `超限文件${fileOver}项、超限函数${functionOver}项，与基线一致）`,
);
