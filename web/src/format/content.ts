/**
 * 内容保持校验（格式化硬门禁）。
 *
 * 格式化只允许改变空白/缩进/换行：注释原文、字符串/字符/数字等字面量原文
 * （含引号、转义、内部空白与大小写）以及所有非空白 token 必须逐字一致。
 * 任何补分号、改引号、加尾逗号、加括号、折行注释、重排 token 的结果都过不了
 * 这道门，调用方必须丢弃候选，走保守排版或保留原文，不能静默交付。
 *
 * 实现：把源文本规格化为「非空白字符 + 不透明 raw 片段」的令牌串。普通代码
 * 只保留非空白字符（因此空白位置可变）；注释与字面量作为 raw 片段整体比较。
 * 所有 formatter（内置 Worker 与系统工具候选）共用这一份实现。
 */

export type FormatFamily =
  | 'clike'
  | 'java'
  | 'json'
  | 'json5'
  | 'jsonc'
  | 'generic'
  | 'css'
  | 'scss'
  | 'less'
  | 'html'
  | 'xml'
  | 'yaml'
  | 'properties'
  | 'ini'
  | 'markdown'
  | 'graphql'
  | 'shell';

export interface RawSpan {
  start: number;
  end: number;
  kind: 'comment' | 'literal';
}

interface ScanState {
  lastChar: string;
  word: string;
}

/** 把文件扩展名或 Prettier parser id 归到词法家族。 */
export function contentFamily(parser: string): FormatFamily {
  const key = parser.toLowerCase();
  switch (key) {
    case 'babel':
    case 'js':
    case 'mjs':
    case 'cjs':
    case 'jsx':
    case 'typescript':
    case 'ts':
    case 'tsx':
      return 'clike';
    case 'java':
      return 'java';
    case 'json':
      return 'json';
    case 'json5':
      return 'json5';
    case 'jsonc':
      return 'jsonc';
    case 'css':
      return 'css';
    case 'scss':
      return 'scss';
    case 'less':
      return 'less';
    case 'html':
    case 'htm':
    case 'xhtml':
    case 'xht':
    case 'vue':
    case 'svelte':
      return 'html';
    case 'xml':
    case 'xsd':
    case 'xsl':
    case 'xslt':
    case 'dtd':
      return 'xml';
    case 'yaml':
    case 'yml':
      return 'yaml';
    case 'dot-properties':
    case 'properties':
    case 'env':
    case 'toml':
      return 'properties';
    case 'ini':
    case 'cfg':
    case 'conf':
    case 'editorconfig':
      return 'ini';
    case 'markdown':
    case 'md':
    case 'mdx':
      return 'markdown';
    case 'graphql':
    case 'gql':
      return 'graphql';
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'fish':
    case 'ksh':
    case 'shell':
      return 'shell';
    default:
      return 'generic';
  }
}

function isWhitespaceCode(code: number): boolean {
  return (
    code === 32 ||
    code === 9 ||
    code === 10 ||
    code === 13 ||
    code === 11 ||
    code === 12 ||
    code === 160 ||
    code === 65279
  );
}

function isWordChar(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch);
}

function atLineStart(text: string, index: number): boolean {
  let i = index - 1;
  while (i >= 0 && text[i] !== '\n' && text[i] !== '\r') {
    if (!isWhitespaceCode(text.charCodeAt(i))) return false;
    i -= 1;
  }
  return true;
}

function lineEnd(text: string, index: number): number {
  let i = index;
  while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i += 1;
  return i;
}

function blockEnd(text: string, index: number, open: string, close: string): number {
  const end = text.indexOf(close, index + open.length);
  return end < 0 ? text.length : end + close.length;
}

interface QuoteOptions {
  backslash: boolean;
  doubleEscape: boolean;
  allowNewline: boolean;
}

function scanQuoted(text: string, index: number, quote: string, options: QuoteOptions): number | null {
  let i = index + 1;
  while (i < text.length) {
    const ch = text[i];
    if (options.backslash && ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === quote) {
      if (options.doubleEscape && text[i + 1] === quote) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    if (!options.allowNewline && (ch === '\n' || ch === '\r')) return null;
    i += 1;
  }
  return null;
}

function isRegexStart(state: ScanState): boolean {
  if (!state.lastChar) return true;
  // `<` 后紧跟 `/` 在 JSX 里是闭合标签（`</div>`），不是正则字面量。
  if (state.lastChar === '<') return false;
  if (state.word) {
    return /^(?:return|case|throw|typeof|instanceof|in|of|delete|void|new|yield|await|else|do)$/.test(
      state.word,
    );
  }
  return '=(:,[!&|?{;+-*%^~<>'.includes(state.lastChar);
}

function scanRegex(text: string, index: number): number | null {
  let i = index + 1;
  let inClass = false;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\n' || ch === '\r') return null;
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) {
      let end = i + 1;
      while (end < text.length && /[A-Za-z]/.test(text[end])) end += 1;
      return end;
    }
    i += 1;
  }
  return null;
}

function readCStyleRaw(
  text: string,
  index: number,
  family: FormatFamily,
  state: ScanState,
): { end: number; kind: 'comment' | 'literal' } | null {
  const ch = text[index];
  const next = text[index + 1];
  const json = family === 'json' || family === 'json5' || family === 'jsonc';
  const comments = family !== 'json';
  if (comments && ch === '/' && next === '/') {
    return { end: lineEnd(text, index), kind: 'comment' };
  }
  if (comments && ch === '/' && next === '*') {
    return { end: blockEnd(text, index, '/*', '*/'), kind: 'comment' };
  }
  if (family === 'clike' && ch === '#' && next === '!' && atLineStart(text, index)) {
    return { end: lineEnd(text, index), kind: 'comment' };
  }
  if (family === 'java' && text.startsWith('"""', index)) {
    return { end: blockEnd(text, index, '"""', '"""'), kind: 'literal' };
  }
  if (ch === '"' || ch === "'") {
    const end = scanQuoted(text, index, ch, {
      backslash: true,
      doubleEscape: false,
      allowNewline: false,
    });
    return end == null ? null : { end, kind: 'literal' };
  }
  if (ch === '`' && maybeTemplate(family)) {
    const end = scanQuoted(text, index, '`', {
      backslash: true,
      doubleEscape: false,
      allowNewline: true,
    });
    return end == null ? null : { end, kind: 'literal' };
  }
  if (family === 'clike' && ch === '/' && next !== '/' && next !== '*' && isRegexStart(state)) {
    const end = scanRegex(text, index);
    if (end != null) return { end, kind: 'literal' };
  }
  return null;
}

function maybeTemplate(family: FormatFamily): boolean {
  return family === 'clike' || family === 'generic';
}

function readGenericRaw(text: string, index: number): { end: number; kind: 'comment' | 'literal' } | null {
  const ch = text[index];
  const next = text[index + 1];
  if (ch === '/' && next === '/') return { end: lineEnd(text, index), kind: 'comment' };
  if (ch === '/' && next === '*') return { end: blockEnd(text, index, '/*', '*/'), kind: 'comment' };
  if (ch === '"' || ch === "'") {
    const end = scanQuoted(text, index, ch, { backslash: true, doubleEscape: false, allowNewline: false });
    return end == null ? null : { end, kind: 'literal' };
  }
  if (ch === '`') {
    const end = scanQuoted(text, index, '`', { backslash: false, doubleEscape: false, allowNewline: true });
    return end == null ? null : { end, kind: 'literal' };
  }
  return null;
}

function readCssRaw(
  text: string,
  index: number,
  family: FormatFamily,
): { end: number; kind: 'comment' | 'literal' } | null {
  const ch = text[index];
  const next = text[index + 1];
  if (ch === '/' && next === '*') return { end: blockEnd(text, index, '/*', '*/'), kind: 'comment' };
  if ((family === 'scss' || family === 'less') && ch === '/' && next === '/') {
    return { end: lineEnd(text, index), kind: 'comment' };
  }
  if (ch === '"' || ch === "'") {
    const end = scanQuoted(text, index, ch, { backslash: true, doubleEscape: false, allowNewline: false });
    return end == null ? null : { end, kind: 'literal' };
  }
  if (ch === '\\') {
    // CSS 转义（如 `\31 `）整体算 raw，避免把转义后用于终止的空格当成可改空白。
    const match = /^\\(?:[0-9a-fA-F]{1,6}\s?|.)/.exec(text.slice(index));
    if (match) return { end: index + match[0].length, kind: 'literal' };
  }
  const lower = text.slice(index, index + 4).toLowerCase();
  if (lower === 'url(' && (index === 0 || !isWordChar(text[index - 1]))) {
    let i = index + 4;
    let depth = 1;
    while (i < text.length && depth > 0) {
      const c = text[i];
      if (c === '"' || c === "'") {
        const end = scanQuoted(text, i, c, { backslash: true, doubleEscape: false, allowNewline: false });
        i = end == null ? i + 1 : end;
        continue;
      }
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === '(') depth += 1;
      else if (c === ')') depth -= 1;
      i += 1;
    }
    return { end: i, kind: 'literal' };
  }
  return null;
}

const RAW_TEXT_ELEMENTS = new Set(['script', 'style', 'pre', 'textarea']);

function readMarkupRaw(
  text: string,
  index: number,
  family: FormatFamily,
): { end: number; kind: 'comment' | 'literal' } | null {
  if (text.startsWith('<!--', index)) {
    return { end: blockEnd(text, index, '<!--', '-->'), kind: 'comment' };
  }
  if (text.startsWith('<![CDATA[', index)) {
    return { end: blockEnd(text, index, '<![CDATA[', ']]>'), kind: 'literal' };
  }
  if (family === 'html' && /^<(script|style|pre|textarea)(?=[\s>])/i.test(text.slice(index, index + 12))) {
    const name = /^<([A-Za-z]+)/.exec(text.slice(index))![1].toLowerCase();
    if (RAW_TEXT_ELEMENTS.has(name)) {
      const lower = text.toLowerCase();
      const closeStart = lower.indexOf(`</${name}`, index + 1);
      if (closeStart < 0) return { end: text.length, kind: 'literal' };
      const closeEnd = text.indexOf('>', closeStart);
      return { end: closeEnd < 0 ? text.length : closeEnd + 1, kind: 'literal' };
    }
  }
  const ch = text[index];
  if (ch === '"' || ch === "'") {
    const end = scanQuoted(text, index, ch, { backslash: false, doubleEscape: false, allowNewline: false });
    return end == null ? null : { end, kind: 'literal' };
  }
  return null;
}

function yamlBlockScalarSpans(text: string): RawSpan[] {
  const spans: RawSpan[] = [];
  const offsets: number[] = [];
  let pos = 0;
  while (pos <= text.length) {
    offsets.push(pos);
    const nl = text.indexOf('\n', pos);
    if (nl < 0) break;
    pos = nl + 1;
  }
  const lineAt = (index: number): string => {
    const start = offsets[index];
    const end = index + 1 < offsets.length ? offsets[index + 1] : text.length;
    return text.slice(start, end).replace(/\r?\n$/, '');
  };
  const indentOf = (line: string): number => {
    let n = 0;
    while (n < line.length && line[n] === ' ') n += 1;
    return n;
  };
  for (let line = 0; line < offsets.length; line += 1) {
    const current = lineAt(line);
    const trimmed = current.replace(/[ \t]+$/, '');
    if (!/^(?:\s*-\s+)?(?:[^'"#]*:\s+)?[|>][+-]?\d*\s*(?:#.*)?$/.test(trimmed)) continue;
    const base = indentOf(current);
    let endLine = line;
    for (let next = line + 1; next < offsets.length; next += 1) {
      const candidate = lineAt(next);
      if (candidate.trim() === '' || indentOf(candidate) > base) endLine = next;
      else break;
    }
    if (endLine > line) {
      const start = offsets[line + 1];
      const lastEnd =
        endLine + 1 < offsets.length ? offsets[endLine + 1] : text.length;
      spans.push({ start, end: lastEnd, kind: 'literal' });
    }
    line = endLine;
  }
  return spans;
}

function readYamlRaw(
  text: string,
  index: number,
): { end: number; kind: 'comment' | 'literal' } | null {
  const ch = text[index];
  if (ch === '#') return { end: lineEnd(text, index), kind: 'comment' };
  if (ch === "'") {
    const end = scanQuoted(text, index, "'", { backslash: false, doubleEscape: true, allowNewline: true });
    return end == null ? { end: text.length, kind: 'literal' } : { end, kind: 'literal' };
  }
  if (ch === '"') {
    const end = scanQuoted(text, index, '"', { backslash: true, doubleEscape: false, allowNewline: true });
    return end == null ? { end: text.length, kind: 'literal' } : { end, kind: 'literal' };
  }
  return null;
}

function readPropertyRaw(
  text: string,
  index: number,
  family: FormatFamily,
): { end: number; kind: 'comment' | 'literal' } | null {
  const ch = text[index];
  if (family === 'properties') {
    if ((ch === '#' || ch === '!') && atLineStart(text, index)) {
      return { end: lineEnd(text, index), kind: 'comment' };
    }
    if (ch === '\\' && index + 1 < text.length && text[index + 1] !== '\n' && text[index + 1] !== '\r') {
      return { end: index + 2, kind: 'literal' };
    }
    return null;
  }
  if (ch === ';') return { end: lineEnd(text, index), kind: 'comment' };
  if ((ch === '#' || ch === ';') && atLineStart(text, index)) {
    return { end: lineEnd(text, index), kind: 'comment' };
  }
  return null;
}

function readMarkdownRaw(
  text: string,
  index: number,
): { end: number; kind: 'comment' | 'literal' } | null {
  const ch = text[index];
  if (text.startsWith('<!--', index)) {
    return { end: blockEnd(text, index, '<!--', '-->'), kind: 'comment' };
  }
  if (ch === '`') {
    let run = 1;
    while (text[index + run] === '`') run += 1;
    if (run >= 3 && atLineStart(text, index)) {
      return { end: fencedBlockEnd(text, index, run, ch), kind: 'literal' };
    }
    let cursor = index + run;
    while (cursor < text.length) {
      if (text[cursor] !== '`') {
        cursor += 1;
        continue;
      }
      let closeRun = 1;
      while (text[cursor + closeRun] === '`') closeRun += 1;
      if (closeRun === run) return { end: cursor + closeRun, kind: 'literal' };
      cursor += closeRun;
    }
    return null;
  }
  if (ch === '~' && atLineStart(text, index)) {
    let run = 1;
    while (text[index + run] === '~') run += 1;
    if (run >= 3) {
      return { end: fencedBlockEnd(text, index, run, ch), kind: 'literal' };
    }
  }
  return null;
}

function fencedBlockEnd(text: string, index: number, run: number, ch: string): number {
  let line = lineEnd(text, index);
  while (line < text.length) {
    if (text[line] === '\n') line += 1;
    else if (text[line] === '\r') line += text[line + 1] === '\n' ? 2 : 1;
    else break;
    const end = lineEnd(text, line);
    const rawLine = text.slice(line, end);
    const match = /^ {0,3}(`{3,}|~{3,})/.exec(rawLine);
    if (match && match[1][0] === ch && match[1].length >= run) {
      return end;
    }
    line = end;
  }
  return text.length;
}

function readGraphqlRaw(
  text: string,
  index: number,
): { end: number; kind: 'comment' | 'literal' } | null {
  const ch = text[index];
  if (ch === '#') return { end: lineEnd(text, index), kind: 'comment' };
  if (text.startsWith('"""', index)) {
    return { end: blockEnd(text, index, '"""', '"""'), kind: 'literal' };
  }
  if (ch === '"') {
    const end = scanQuoted(text, index, '"', { backslash: true, doubleEscape: false, allowNewline: false });
    return end == null ? null : { end, kind: 'literal' };
  }
  return null;
}

function readShellRaw(
  text: string,
  index: number,
): { end: number; kind: 'comment' | 'literal' } | null {
  const ch = text[index];
  if (ch === '#') return { end: lineEnd(text, index), kind: 'comment' };
  if (ch === "'") {
    const end = scanQuoted(text, index, "'", { backslash: false, doubleEscape: false, allowNewline: true });
    return end == null ? null : { end, kind: 'literal' };
  }
  if (ch === '"' || ch === '`') {
    const end = scanQuoted(text, index, ch, { backslash: ch === '"', doubleEscape: false, allowNewline: true });
    return end == null ? null : { end, kind: 'literal' };
  }
  return null;
}

function readRaw(
  text: string,
  index: number,
  family: FormatFamily,
  state: ScanState,
): { end: number; kind: 'comment' | 'literal' } | null {
  switch (family) {
    case 'clike':
    case 'java':
    case 'json':
    case 'json5':
    case 'jsonc':
      return readCStyleRaw(text, index, family, state);
    case 'generic':
      return readGenericRaw(text, index);
    case 'css':
    case 'scss':
    case 'less':
      return readCssRaw(text, index, family);
    case 'html':
    case 'xml':
      return readMarkupRaw(text, index, family);
    case 'yaml':
      return readYamlRaw(text, index);
    case 'properties':
    case 'ini':
      return readPropertyRaw(text, index, family);
    case 'markdown':
      return readMarkdownRaw(text, index);
    case 'graphql':
      return readGraphqlRaw(text, index);
    case 'shell':
      return readShellRaw(text, index);
  }
}

/** 按词法家族找出全部 raw（注释/字面量）片段，供校验与保守排版共用。 */
export function rawSpans(text: string, parser: string): RawSpan[] {
  const family = contentFamily(parser);
  const spans: RawSpan[] = [];
  const blockAt = new Map<number, number>();
  if (family === 'yaml') {
    for (const span of yamlBlockScalarSpans(text)) blockAt.set(span.start, span.end);
  }
  const state: ScanState = { lastChar: '', word: '' };
  let i = 0;
  while (i < text.length) {
    const blockEndAt = blockAt.get(i);
    if (blockEndAt != null) {
      spans.push({ start: i, end: blockEndAt, kind: 'literal' });
      i = blockEndAt;
      state.lastChar = '';
      state.word = '';
      continue;
    }
    const code = text.charCodeAt(i);
    if (isWhitespaceCode(code)) {
      i += 1;
      continue;
    }
    const raw = readRaw(text, i, family, state);
    if (raw != null) {
      spans.push({ start: i, end: raw.end, kind: raw.kind });
      state.lastChar = text[raw.end - 1] || '';
      state.word = '';
      i = raw.end;
      continue;
    }
    const ch = text[i];
    if (isWordChar(ch)) state.word += ch;
    else state.word = '';
    state.lastChar = ch;
    i += 1;
  }
  spans.sort((a, b) => a.start - b.start);
  return spans;
}

/**
 * 规格化文本：普通代码只保留非空白字符，raw 片段以长度前缀整体保留。
 * 两份文本的规格化结果相等 ⇔ 非空白 token 序列一致且注释/字面量原文一致。
 */
export function canonicalContent(text: string, parser: string): string {
  const family = contentFamily(parser);
  const blockSpans = family === 'yaml' ? yamlBlockScalarSpans(text) : [];
  const blockAt = new Map<number, number>();
  for (const span of blockSpans) blockAt.set(span.start, span.end);
  const state: ScanState = { lastChar: '', word: '' };
  const out: string[] = [];
  const pushRaw = (raw: string): void => {
    out.push('\u0000R' + raw.length + ':' + raw);
  };
  let i = 0;
  while (i < text.length) {
    const blockEndAt = blockAt.get(i);
    if (blockEndAt != null) {
      pushRaw(text.slice(i, blockEndAt));
      state.lastChar = '';
      state.word = '';
      i = blockEndAt;
      continue;
    }
    const code = text.charCodeAt(i);
    if (isWhitespaceCode(code)) {
      i += 1;
      continue;
    }
    const raw = readRaw(text, i, family, state);
    if (raw != null) {
      pushRaw(text.slice(i, raw.end));
      state.lastChar = text[raw.end - 1] || '';
      state.word = '';
      i = raw.end;
      continue;
    }
    const ch = text[i];
    out.push(ch === '\u0000' ? '\u0000\u0000' : ch);
    if (isWordChar(ch)) state.word += ch;
    else state.word = '';
    state.lastChar = ch;
    i += 1;
  }
  return out.join('');
}

/** 强制内容保持门：仅为空白变化时返回 true。 */
export function preservesContent(source: string, candidate: string, parser: string): boolean {
  if (source === candidate) return true;
  // 文件末尾换行属于排版：源文件以单个换行收尾，而显示/校验时格式化结果可能已
  // 去掉这个换行（含 YAML 块标量尾部的换行）。比较前两侧各去掉一个结尾换行。
  const left = source.replace(/\r?\n$/, '');
  const right = candidate.replace(/\r?\n$/, '');
  return canonicalContent(left, parser) === canonicalContent(right, parser);
}

export interface JsStyle {
  semi: boolean;
  singleQuote: boolean;
  trailingComma: 'none' | 'es5' | 'all';
  arrowParens: 'always' | 'avoid';
  jsxSingleQuote: boolean;
}

function maskRaw(text: string, parser: string): string {
  const spans = rawSpans(text, parser);
  const chars = text.split('');
  for (const span of spans) {
    for (let i = span.start; i < span.end; i += 1) {
      if (chars[i] !== '\n' && chars[i] !== '\r') chars[i] = ' ';
    }
  }
  return chars.join('');
}

/** 从原文推断 Prettier 风格选项，尽量减少“按默认风格改写原文”的候选。 */
export function detectJsStyle(source: string): JsStyle {
  const masked = maskRaw(source, 'babel');
  const spans = rawSpans(source, 'babel');
  let single = 0;
  let double = 0;
  for (const span of spans) {
    if (span.kind !== 'literal') continue;
    const raw = source.slice(span.start, span.end);
    if (raw.startsWith("'")) single += 1;
    else if (raw.startsWith('"')) double += 1;
  }
  let semi = false;
  let paren = 0;
  for (let i = 0; i < masked.length; i += 1) {
    const ch = masked[i];
    if (ch === '(') paren += 1;
    else if (ch === ')') paren = Math.max(0, paren - 1);
    else if (ch === ';' && paren === 0) {
      semi = true;
      break;
    }
  }
  const trailing = /,\s*[}\]]/.test(masked);
  const avoidArrow = /(?:^|[=(,:;!&|?{}\s])([A-Za-z_$][\w$]*)\s*=>/.test(masked);
  const quote = single > 0 && double === 0;
  return {
    semi,
    singleQuote: quote,
    trailingComma: trailing ? 'all' : 'none',
    arrowParens: avoidArrow ? 'avoid' : 'always',
    jsxSingleQuote: quote,
  };
}
