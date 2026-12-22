/**
 * Prettier 选项候选：先按原文风格生成候选（分号、引号、尾逗号、箭头括号），
 * 再交给内容保持门校验。选项只影响排版；任何仍会改写内容的候选都会被
 * `preservesContent` 拦下，由 Worker 继续尝试下一个候选或走保守排版。
 *
 * properties/ini 用超大 printWidth，避免社区插件把长注释 URL（含 `.aspx`）或
 * 长属性值按 100 列折断——折行会改变注释原文与属性值 token。
 */
import { contentFamily, detectJsStyle, rawSpans } from './content';

export type PrettierOptions = Record<string, unknown>;

const BASE: PrettierOptions = {
  printWidth: 100,
  tabWidth: 2,
  useTabs: false,
  endOfLine: 'lf',
  embeddedLanguageFormatting: 'off',
};

// properties/ini 的注释与值不允许折行，宽度放到足够大（相当于关闭自动换行）。
const WIDE_PRINT_WIDTH = 1_000_000;

export function singleQuotePreferred(source: string, parser: string): boolean {
  let single = 0;
  let double = 0;
  for (const span of rawSpans(source, parser)) {
    if (span.kind !== 'literal') continue;
    const raw = source.slice(span.start, span.end);
    if (raw.startsWith("'")) single += 1;
    else if (raw.startsWith('"')) double += 1;
  }
  return single > 0 && double === 0;
}

/** 按 parser 返回候选选项（从最贴近原文风格到兜底），由调用方逐个校验。 */
export function prettierOptionCandidates(source: string, parser: string): PrettierOptions[] {
  const family = contentFamily(parser);
  switch (family) {
    case 'clike': {
      const style = detectJsStyle(source);
      const base: PrettierOptions = {
        ...BASE,
        semi: style.semi,
        singleQuote: style.singleQuote,
        jsxSingleQuote: style.jsxSingleQuote,
        trailingComma: style.trailingComma,
        arrowParens: style.arrowParens,
        quoteProps: 'preserve',
      };
      return [
        base,
        { ...base, semi: !style.semi },
        { ...base, singleQuote: !style.singleQuote, jsxSingleQuote: !style.jsxSingleQuote },
        { ...base, trailingComma: style.trailingComma === 'none' ? 'es5' : 'none' },
      ];
    }
    case 'json':
    case 'json5':
    case 'jsonc':
    case 'java':
    case 'graphql':
    case 'generic':
    case 'shell':
      return [BASE];
    case 'css':
    case 'scss':
    case 'less': {
      const quote = singleQuotePreferred(source, parser);
      return [
        { ...BASE, singleQuote: quote },
        { ...BASE, singleQuote: !quote },
      ];
    }
    case 'html': {
      const quote = singleQuotePreferred(source, parser);
      const list: PrettierOptions[] = [
        { ...BASE, singleQuote: quote },
        { ...BASE, singleQuote: !quote },
      ];
      if (parser === 'svelte') {
        // Svelte 4 插件在 embeddedLanguageFormatting=off 时可能抛错；再给一个默认候选，
        // 它改写了脚本内容的话同样会被内容保持门拦下。
        list.push({ ...BASE, singleQuote: quote, embeddedLanguageFormatting: 'auto' });
      }
      return list;
    }
    case 'markdown':
      return [BASE];
    case 'yaml': {
      const quote = singleQuotePreferred(source, parser);
      return [
        { ...BASE, singleQuote: quote },
        { ...BASE, singleQuote: !quote },
      ];
    }
    case 'xml':
      return [
        { ...BASE, xmlWhitespaceSensitivity: 'ignore' },
        { ...BASE, xmlWhitespaceSensitivity: 'strict' },
      ];
    case 'properties':
    case 'ini':
      return [{ ...BASE, printWidth: WIDE_PRINT_WIDTH }];
  }
}
