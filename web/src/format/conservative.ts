/**
 * 内容保持的保守排版：Prettier 候选全部过不了内容保持门时使用。
 *
 * 保守排版只重排空白/缩进/换行：token、注释原文、字符串/数字字面量原文、
 * 标点与尾逗号全部沿用原文，绝不补分号、改引号或折注释。结果返回前仍会过一遍
 * `preservesContent`；任何不确定的情况退回原文。
 */
import { contentFamily, preservesContent, rawSpans } from './content';

interface CodeToken {
  text: string;
  raw: boolean;
  comment: boolean;
  gap: string;
}

class CodeWriter {
  private out = '';
  private indent = 0;
  private fresh = true;

  hasContent(): boolean {
    return !this.fresh;
  }

  shift(delta: number): void {
    this.indent = Math.max(0, this.indent + delta);
  }

  newline(): void {
    if (this.fresh) return;
    this.out = this.out.replace(/[ \t]+$/, '');
    this.out += '\n';
    this.fresh = true;
  }

  space(): void {
    if (this.fresh || this.out.endsWith(' ') || this.out.endsWith('\n')) return;
    this.out += ' ';
  }

  write(text: string): void {
    if (!text) return;
    if (this.fresh) {
      this.out += '  '.repeat(this.indent);
      this.fresh = false;
    }
    this.out += text;
  }

  finish(): string {
    this.out = this.out.replace(/[ \t]+$/, '').replace(/\n+$/, '');
    return this.out.length > 0 ? `${this.out}\n` : '';
  }
}

function isLineCommentText(text: string): boolean {
  return text.startsWith('//') || text.startsWith('#') || text.startsWith(';') || text.startsWith('!');
}

function collectCodeTokens(code: string, parser: string): CodeToken[] {
  const spans = rawSpans(code, parser);
  const tokens: CodeToken[] = [];
  let cursor = 0;
  let spanIndex = 0;
  let gap = '';
  while (cursor < code.length) {
    if (spanIndex < spans.length && spans[spanIndex].start === cursor) {
      const span = spans[spanIndex];
      tokens.push({
        text: code.slice(span.start, span.end),
        raw: true,
        comment: span.kind === 'comment',
        gap,
      });
      gap = '';
      cursor = span.end;
      spanIndex += 1;
      continue;
    }
    const ch = code[cursor];
    if (/\s/.test(ch)) {
      gap += ch;
      cursor += 1;
      continue;
    }
    if (/[A-Za-z0-9_$]/.test(ch)) {
      let end = cursor + 1;
      while (
        end < code.length &&
        /[A-Za-z0-9_$]/.test(code[end]) &&
        !(spanIndex < spans.length && spans[spanIndex].start === end)
      ) {
        end += 1;
      }
      tokens.push({ text: code.slice(cursor, end), raw: false, comment: false, gap });
      gap = '';
      cursor = end;
      continue;
    }
    tokens.push({ text: ch, raw: false, comment: false, gap });
    gap = '';
    cursor += 1;
  }
  return tokens;
}

const INLINE_AFTER_CLOSE = new Set([';', ',', ')', ']', '.', ':', '(', '[', '+', '-', '/', '?', '=', '`']);
const EXPRESSION_KEYWORDS = new Set([
  'import',
  'export',
  'return',
  'const',
  'let',
  'var',
  'type',
  'new',
  'in',
  'of',
  'yield',
  'await',
  'case',
  'throw',
  'default',
  'extends',
  'implements',
]);
const BLOCK_KEYWORDS = new Set(['else', 'do', 'try', 'finally', 'catch', 'static']);

function genericHeaderBrace(tokens: CodeToken[], k: number): boolean {
  if (k >= 2 && tokens[k - 2].text === '=') return true; // `=> {`
  let depth = 1;
  let j = k - 2;
  while (j >= 0) {
    const token = tokens[j];
    if (token.raw) return false;
    if (token.text === '>') depth += 1;
    else if (token.text === '<') {
      depth -= 1;
      if (depth === 0) break;
    }
    j -= 1;
  }
  if (j < 2) return false;
  const name = tokens[j - 1];
  const owner = tokens[j - 2];
  if (name.raw || owner.raw) return false;
  return owner.text === ':' || owner.text === 'extends' || owner.text === 'implements' || owner.text === 'class';
}

/** 判断 JS/TS 的一个 `{` 是语句块（可断行缩进）还是对象/JSX 表达式（保持原样）。 */
function jsBlockBrace(tokens: CodeToken[], k: number): boolean {
  const prev = tokens[k - 1];
  if (!prev || prev.raw) return true;
  const text = prev.text;
  if (text === ')' || text === '=>' || text === '}' || text === ';') return true;
  if (text === ']' || text === '>' || text === '=' || text === '(' || text === '[' || text === ',' || text === ':' || text === '?' || text === '{') {
    if (text === '>') return genericHeaderBrace(tokens, k);
    return false;
  }
  if (EXPRESSION_KEYWORDS.has(text)) return false;
  if (BLOCK_KEYWORDS.has(text)) return true;
  if (/^[A-Za-z_$][\w$]*$/.test(text)) return true;
  return false;
}

function braceIsBlock(parser: string, tokens: CodeToken[], k: number): boolean {
  const family = contentFamily(parser);
  if (family === 'clike') return jsBlockBrace(tokens, k);
  return true;
}

/** C 系 / JSON / Java / GraphQL 的保守排版：只在 `{}`、`;`、`,` 处断行缩进。 */
function reflowCode(code: string, parser: string): string {
  const tokens = collectCodeTokens(code, parser);
  if (tokens.length === 0) return code;
  const writer = new CodeWriter();
  const braceStack: boolean[] = [];
  let paren = 0;
  for (let k = 0; k < tokens.length; k += 1) {
    const token = tokens[k];
    const next = k + 1 < tokens.length ? tokens[k + 1] : null;
    const newlineGap = token.gap.includes('\n');
    const spaceGap = token.gap.length > 0;
    if (token.raw) {
      if (token.comment && isLineCommentText(token.text)) {
        if (writer.hasContent() && newlineGap) writer.newline();
        else if (writer.hasContent() && spaceGap) writer.space();
        writer.write(token.text);
        writer.newline();
      } else {
        if (newlineGap) writer.newline();
        else if (spaceGap) writer.space();
        writer.write(token.text);
      }
      continue;
    }
    const ch = token.text;
    if (ch === '{') {
      const block = braceIsBlock(parser, tokens, k);
      if (block && next != null && next.text === '}') {
        writer.space();
        writer.write('{}');
        k += 1;
        continue;
      }
      braceStack.push(block);
      if (!block) {
        if (newlineGap) writer.newline();
        else if (spaceGap) writer.space();
        writer.write('{');
        continue;
      }
      writer.space();
      writer.write('{');
      writer.shift(1);
      writer.newline();
      continue;
    }
    if (ch === '}') {
      const block = braceStack.pop() !== false;
      if (!block) {
        if (newlineGap) writer.newline();
        else if (spaceGap) writer.space();
        writer.write('}');
        continue;
      }
      if (writer.hasContent()) writer.newline();
      writer.shift(-1);
      writer.write('}');
      if (next == null || !INLINE_AFTER_CLOSE.has(next.text)) writer.newline();
      continue;
    }
    if (ch === '[') {
      if (next != null && next.text === ']') {
        if (newlineGap) writer.newline();
        else if (spaceGap) writer.space();
        writer.write('[]');
        k += 1;
        continue;
      }
      if (newlineGap) writer.newline();
      else if (spaceGap) writer.space();
      writer.write('[');
      writer.shift(1);
      writer.newline();
      continue;
    }
    if (ch === ']') {
      if (writer.hasContent()) writer.newline();
      writer.shift(-1);
      writer.write(']');
      continue;
    }
    if (ch === ';') {
      writer.write(';');
      if (paren === 0) writer.newline();
      else writer.space();
      continue;
    }
    if (ch === ',') {
      writer.write(',');
      if (paren === 0) writer.newline();
      else writer.space();
      continue;
    }
    if (ch === '(') {
      if (newlineGap) writer.newline();
      else if (spaceGap) writer.space();
      writer.write('(');
      paren += 1;
      continue;
    }
    if (ch === ')') {
      if (newlineGap) writer.newline();
      else if (spaceGap) writer.space();
      writer.write(')');
      paren = Math.max(0, paren - 1);
      continue;
    }
    if (newlineGap) writer.newline();
    else if (spaceGap) writer.space();
    writer.write(ch);
  }
  return writer.finish();
}

/** CSS/SCSS/Less 保守排版：保留选择器与值内部的原始间距，只在块结构处断行。 */
function reflowCss(code: string, parser: string): string {
  const tokens = collectCodeTokens(code, parser);
  if (tokens.length === 0) return code;
  const writer = new CodeWriter();
  let paren = 0;
  for (let k = 0; k < tokens.length; k += 1) {
    const token = tokens[k];
    const prev = k > 0 ? tokens[k - 1] : null;
    const next = k + 1 < tokens.length ? tokens[k + 1] : null;
    const newlineGap = token.gap.includes('\n');
    const spaceGap = token.gap.length > 0;
    if (token.raw) {
      if (token.comment && isLineCommentText(token.text)) {
        if (writer.hasContent() && newlineGap) writer.newline();
        else if (writer.hasContent() && spaceGap) writer.space();
        writer.write(token.text);
        writer.newline();
      } else {
        if (newlineGap) writer.newline();
        else if (spaceGap) writer.space();
        writer.write(token.text);
      }
      continue;
    }
    const ch = token.text;
    if (ch === '{') {
      // SCSS 插值 `#{$x}` 的 `#` 与 `{` 之间不能加空白。
      if (!(prev && prev.text === '#' && !spaceGap)) writer.space();
      writer.write('{');
      writer.shift(1);
      writer.newline();
      continue;
    }
    if (ch === '}') {
      if (writer.hasContent()) writer.newline();
      writer.shift(-1);
      writer.write('}');
      const nextText = next ? next.text : '';
      if (nextText !== ';' && nextText !== ',' && nextText !== ')' && nextText !== '}') writer.newline();
      continue;
    }
    if (ch === ';') {
      writer.write(';');
      if (paren === 0) writer.newline();
      else writer.space();
      continue;
    }
    if (ch === '(') {
      if (newlineGap) writer.newline();
      else if (spaceGap) writer.space();
      writer.write('(');
      paren += 1;
      continue;
    }
    if (ch === ')') {
      if (newlineGap) writer.newline();
      else if (spaceGap) writer.space();
      writer.write(')');
      paren = Math.max(0, paren - 1);
      continue;
    }
    if (newlineGap) writer.newline();
    else if (spaceGap) writer.space();
    writer.write(ch);
  }
  return writer.finish();
}

interface MarkupToken {
  type: 'open' | 'close' | 'raw' | 'text';
  text: string;
  name?: string;
  selfClosing?: boolean;
}

const RAW_TEXT_ELEMENTS = new Set(['script', 'style', 'pre', 'textarea']);
const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);
const BLOCK_ELEMENTS = new Set([
  'html',
  'head',
  'body',
  'meta',
  'link',
  'base',
  'title',
  'main',
  'header',
  'footer',
  'nav',
  'section',
  'article',
  'aside',
  'div',
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'dl',
  'dt',
  'dd',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'caption',
  'colgroup',
  'col',
  'form',
  'fieldset',
  'legend',
  'blockquote',
  'figure',
  'figcaption',
  'details',
  'summary',
  'dialog',
  'address',
  'template',
  'slot',
  'hr',
]);

function markupTagEnd(code: string, start: number): number {
  let quote = '';
  for (let i = start + 1; i < code.length; i += 1) {
    const ch = code[i];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i + 1;
    }
  }
  return -1;
}

function isHtmlLikeFamily(parser: string): boolean {
  return contentFamily(parser) === 'html';
}

function collectMarkupTokens(code: string, parser: string): MarkupToken[] {
  const htmlMode = isHtmlLikeFamily(parser);
  const tokens: MarkupToken[] = [];
  let i = 0;
  let textStart = 0;
  const pushText = (end: number): void => {
    if (end > textStart) tokens.push({ type: 'text', text: code.slice(textStart, end) });
  };
  while (i < code.length) {
    if (code[i] !== '<') {
      i += 1;
      continue;
    }
    if (code.startsWith('<!--', i)) {
      pushText(i);
      const end = blockEndOf(code, i, '<!--', '-->');
      tokens.push({ type: 'raw', text: code.slice(i, end) });
      i = end;
      textStart = i;
      continue;
    }
    if (code.startsWith('<![CDATA[', i)) {
      pushText(i);
      const end = blockEndOf(code, i, '<![CDATA[', ']]>');
      tokens.push({ type: 'raw', text: code.slice(i, end) });
      i = end;
      textStart = i;
      continue;
    }
    if (code.startsWith('<?', i)) {
      pushText(i);
      const end = blockEndOf(code, i, '<?', '?>');
      tokens.push({ type: 'raw', text: code.slice(i, end) });
      i = end;
      textStart = i;
      continue;
    }
    if (code.startsWith('<!', i)) {
      pushText(i);
      const close = code.indexOf('>', i + 2);
      const end = close < 0 ? code.length : close + 1;
      tokens.push({ type: 'raw', text: code.slice(i, end) });
      i = end;
      textStart = i;
      continue;
    }
    if (code[i + 1] === '/') {
      const close = code.indexOf('>', i + 2);
      if (close < 0) {
        i += 1;
        continue;
      }
      const text = code.slice(i, close + 1);
      const match = /^<\/\s*([A-Za-z][\w:.-]*)/.exec(text);
      pushText(i);
      tokens.push({ type: 'close', text, name: match ? match[1].toLowerCase() : '' });
      i = close + 1;
      textStart = i;
      continue;
    }
    const open = /^<([A-Za-z][\w:.-]*)/.exec(code.slice(i));
    if (!open) {
      i += 1;
      continue;
    }
    const end = markupTagEnd(code, i);
    if (end < 0) {
      i += 1;
      continue;
    }
    const name = open[1].toLowerCase();
    const text = code.slice(i, end);
    const selfClosing = /\/\s*>$/.test(text);
    pushText(i);
    if (htmlMode && RAW_TEXT_ELEMENTS.has(name) && !selfClosing) {
      const lower = code.toLowerCase();
      const closeStart = lower.indexOf(`</${name}`, i + 1);
      if (closeStart < 0) {
        tokens.push({ type: 'raw', text: code.slice(i) });
        i = code.length;
        textStart = i;
        break;
      }
      const closeEnd = code.indexOf('>', closeStart);
      const stop = closeEnd < 0 ? code.length : closeEnd + 1;
      tokens.push({ type: 'raw', text: code.slice(i, stop) });
      i = stop;
      textStart = i;
      continue;
    }
    tokens.push({ type: 'open', text, name, selfClosing });
    i = end;
    textStart = i;
  }
  pushText(code.length);
  return tokens;
}

function blockEndOf(code: string, index: number, open: string, close: string): number {
  const end = code.indexOf(close, index + open.length);
  return end < 0 ? code.length : end + close.length;
}

function xmlHasMixedContent(tokens: MarkupToken[]): boolean {
  for (let k = 0; k < tokens.length; k += 1) {
    const token = tokens[k];
    if (token.type !== 'text' || token.text.trim() === '') continue;
    const prev = tokens[k - 1];
    const next = tokens[k + 1];
    const textOnlyChild =
      prev != null &&
      prev.type === 'open' &&
      next != null &&
      next.type === 'close' &&
      next.name === prev.name;
    if (!textOnlyChild) return true;
  }
  return false;
}

function isBlockTag(name: string, component: boolean, depth: number): boolean {
  return BLOCK_ELEMENTS.has(name) || (component && depth === 0);
}

/** HTML/XML/Vue/Svelte 保守排版：只在块级标签边界断行缩进，标签、文本与内联内容原样保留。 */
function reflowMarkup(code: string, parser: string): string {
  const tokens = collectMarkupTokens(code, parser);
  if (tokens.length === 0) return code;
  const family = contentFamily(parser);
  if (family === 'xml' && xmlHasMixedContent(tokens)) return code;
  const component = parser === 'vue' || parser === 'svelte';
  const writer = new CodeWriter();
  const stack: string[] = [];
  for (let k = 0; k < tokens.length; k += 1) {
    const token = tokens[k];
    if (token.type === 'raw') {
      if (writer.hasContent()) writer.newline();
      writer.write(token.text);
      writer.newline();
      continue;
    }
    if (token.type === 'text') {
      if (token.text.trim() === '') {
        const prev = tokens[k - 1];
        const next = tokens[k + 1];
        const betweenInline =
          prev != null &&
          next != null &&
          (prev.type === 'open' || prev.type === 'close') &&
          (next.type === 'open' || next.type === 'close') &&
          !isBlockTag(prev.name || '', component, stack.length) &&
          !isBlockTag(next.name || '', component, stack.length);
        if (betweenInline) writer.space();
        continue;
      }
      writer.write(token.text);
      continue;
    }
    if (token.type === 'open') {
      const name = token.name || '';
      const block = family === 'xml' || isBlockTag(name, component, stack.length);
      if (!block) {
        writer.write(token.text);
        continue;
      }
      if (writer.hasContent()) writer.newline();
      const selfClosing = Boolean(token.selfClosing) || VOID_ELEMENTS.has(name);
      const child = tokens[k + 1];
      const afterChild = tokens[k + 2];
      const textOnly =
        !selfClosing &&
        child != null &&
        child.type === 'text' &&
        child.text.trim() !== '' &&
        afterChild != null &&
        afterChild.type === 'close' &&
        afterChild.name === name;
      if (textOnly) {
        writer.write(token.text);
        writer.write(child.text);
        writer.write(afterChild.text);
        writer.newline();
        k += 2;
        continue;
      }
      writer.write(token.text);
      if (selfClosing) {
        writer.newline();
        continue;
      }
      stack.push(name);
      writer.shift(1);
      writer.newline();
      continue;
    }
    const top = stack[stack.length - 1];
    if (top != null && top === token.name) {
      if (writer.hasContent()) writer.newline();
      stack.pop();
      writer.shift(-1);
      writer.write(token.text);
      writer.newline();
    } else {
      writer.write(token.text);
    }
  }
  return writer.finish();
}

const YAML_BLOCK_HEADER =
  /^(?:\s*-\s+)?(?:[^'"#]*:\s+)?[|>][+-]?\d*\s*(?:#.*)?$/;

function leadingSpaces(line: string): number {
  let n = 0;
  while (n < line.length && line[n] === ' ') n += 1;
  return n;
}

function spaceYamlFlow(line: string): string {
  let out = '';
  let quote = '';
  let depth = 0;
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (quote === "'") {
      out += ch;
      if (ch === "'" && line[i + 1] === "'") {
        out += "'";
        i += 2;
        continue;
      }
      if (ch === "'") quote = '';
      i += 1;
      continue;
    }
    if (quote === '"') {
      out += ch;
      if (ch === '\\' && i + 1 < line.length) {
        out += line[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') quote = '';
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      out += line.slice(i);
      break;
    }
    if (ch === '{' || ch === '[') {
      depth += 1;
      out += ch;
      const next = line[i + 1];
      if (next !== undefined && next !== '}' && next !== ']' && next !== ' ' && next !== '\t') {
        out += ' ';
      }
      i += 1;
      continue;
    }
    if (ch === '}' || ch === ']') {
      depth = Math.max(0, depth - 1);
      const last = out[out.length - 1];
      if (out.length > 0 && last !== ' ' && last !== '{' && last !== '[') out += ' ';
      out += ch;
      i += 1;
      continue;
    }
    if (ch === ',') {
      out += ch;
      const next = line[i + 1];
      if (depth > 0 && next !== undefined && next !== ' ' && next !== '\t') out += ' ';
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  if (depth !== 0 || quote !== '') return line;
  return out;
}

/** YAML 保守排版：只整理流式集合的空白与行尾空白，块标量、引号与缩进原样保留。 */
function reflowYaml(code: string): string {
  const normalized = code.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const out: string[] = [];
  let blockIndent = -1;
  for (const line of lines) {
    if (blockIndent >= 0) {
      if (line.trim() === '' || leadingSpaces(line) > blockIndent) {
        out.push(line);
        continue;
      }
      blockIndent = -1;
    }
    const trimmed = line.replace(/[ \t]+$/, '');
    if (YAML_BLOCK_HEADER.test(trimmed)) {
      out.push(trimmed);
      blockIndent = leadingSpaces(line);
      continue;
    }
    out.push(spaceYamlFlow(trimmed));
  }
  return `${out.join('\n').replace(/\n+$/, '')}\n`;
}

function findKeyValueSeparator(line: string, family: 'properties' | 'ini'): number {
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '=' || (family === 'properties' && ch === ':')) return i;
  }
  return -1;
}

/** properties/INI 保守排版：只整理键值分隔符两侧空白、行尾空白与末尾换行。 */
function reflowKeyValue(code: string, family: 'properties' | 'ini'): string {
  const normalized = code.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const out: string[] = [];
  for (const line of lines) {
    const trimmed = line.replace(/[ \t]+$/, '');
    if (trimmed.trim() === '') {
      out.push('');
      continue;
    }
    if (family === 'properties' && /^\s*[#!]/.test(trimmed)) {
      out.push(trimmed);
      continue;
    }
    if (family === 'ini' && /^\s*[;#]/.test(trimmed)) {
      out.push(trimmed);
      continue;
    }
    if (family === 'ini' && /^\s*\[.*\]\s*$/.test(trimmed)) {
      out.push(trimmed.trim());
      continue;
    }
    if (family === 'properties' && (/^\s/.test(line) || trimmed.endsWith('\\'))) {
      out.push(trimmed);
      continue;
    }
    const index = findKeyValueSeparator(trimmed, family);
    if (index < 0) {
      out.push(trimmed);
      continue;
    }
    const key = trimmed.slice(0, index).trim();
    const separator = trimmed[index];
    const value = trimmed.slice(index + 1).trim();
    const joiner = separator === '=' ? ' = ' : ': ';
    out.push(value ? `${key}${joiner}${value}` : `${key}${joiner.trimEnd()}`);
  }
  return `${out.join('\n').replace(/\n+$/, '')}\n`;
}

/** Markdown 保守排版：只整理行尾空白、空白行与末尾换行；围栏代码块原样保留。 */
function reflowMarkdown(code: string): string {
  const normalized = code.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const out: string[] = [];
  let fence: string | null = null;
  let blanks = 0;
  for (const line of lines) {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence != null) {
      out.push(line);
      if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length) {
        fence = null;
      }
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1];
      out.push(line.replace(/[ \t]+$/, ''));
      blanks = 0;
      continue;
    }
    if (line.trim() === '') {
      blanks += 1;
      if (blanks <= 1) out.push('');
      continue;
    }
    blanks = 0;
    const hardBreak = / {2,}$/.test(line);
    out.push(hardBreak ? line : line.replace(/[ \t]+$/, ''));
  }
  while (out.length > 0 && out[0] === '') out.shift();
  while (out.length > 0 && out[out.length - 1] === '') out.pop();
  return `${out.join('\n').replace(/\n+$/, '')}\n`;
}

/**
 * 保守排版入口。永远只返回通过内容保持门的结果；无法安全重排时返回原文
 * （即"保留原文"，不把改写过的内容当成格式化结果）。
 */
export function conservativeFormat(code: string, parser: string): string {
  const family = contentFamily(parser);
  let result = code;
  switch (family) {
    case 'clike':
    case 'java':
    case 'json':
    case 'json5':
    case 'jsonc':
    case 'generic':
    case 'graphql':
      result = reflowCode(code, parser);
      break;
    case 'css':
    case 'scss':
    case 'less':
      result = reflowCss(code, parser);
      break;
    case 'html':
    case 'xml':
      result = reflowMarkup(code, parser);
      break;
    case 'yaml':
      result = reflowYaml(code);
      break;
    case 'properties':
    case 'ini':
      result = reflowKeyValue(code, family);
      break;
    case 'markdown':
      result = reflowMarkdown(code);
      break;
    case 'shell':
    default:
      result = code;
      break;
  }
  if (result === code) return code;
  return preservesContent(code, result, parser) ? result : code;
}
