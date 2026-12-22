/**
 * Core Prettier worker: Prettier standalone plus the bundled official/community
 * plugins for web, docs and config formats. Built independently from language
 * plugins such as Java so one adapter can be upgraded without touching others.
 *
 * Every candidate produced here must pass the shared content-preservation gate
 * (`preservesContent`): formatting may only change whitespace. Candidates that
 * add semicolons, change quotes, add trailing commas or reflow comments are
 * rejected; if no Prettier candidate passes we fall back to the conservative
 * whitespace-only layout, or keep the original bytes.
 */
import * as prettier from 'prettier/standalone';
import * as pluginBabel from 'prettier/plugins/babel';
import * as pluginEstree from 'prettier/plugins/estree';
import * as pluginTypescript from 'prettier/plugins/typescript';
import * as pluginPostcss from 'prettier/plugins/postcss';
import * as pluginHtml from 'prettier/plugins/html';
import * as pluginMarkdown from 'prettier/plugins/markdown';
import * as pluginYaml from 'prettier/plugins/yaml';
import * as pluginGraphql from 'prettier/plugins/graphql';
import * as pluginSvelte from 'prettier-plugin-svelte/browser';
import * as pluginXml from '@prettier/plugin-xml';
import * as pluginIni from 'prettier-plugin-ini';
import * as pluginProperties from 'prettier-plugin-properties';
import { preservesContent } from './content';
import { conservativeFormat } from './conservative';
import { prettierOptionCandidates } from './prettier-options';
import { runFormatWorker } from './worker-runtime';

function pluginOf(module: unknown): object {
  const value = module as { default?: object; parsers?: object };
  return value && typeof value === 'object' && value.parsers ? value : value?.default ?? value ?? {};
}

const plugins: any[] = [
  pluginBabel,
  pluginEstree,
  pluginTypescript,
  pluginPostcss,
  pluginHtml,
  pluginMarkdown,
  pluginYaml,
  pluginGraphql,
  pluginOf(pluginSvelte),
  pluginOf(pluginXml),
  pluginOf(pluginIni),
  pluginProperties,
];

async function prettierCandidate(
  code: string,
  parser: string,
  options: Record<string, unknown>,
): Promise<string | null> {
  // Prettier's official `json-stringify` printer expands every nested
  // object/array to its own line while preserving raw number literals and
  // key order; the default `json` parser keeps fitting containers inline.
  const effectiveParser = parser === 'json' ? 'json-stringify' : parser;
  try {
    return await prettier.format(code, {
      ...options,
      parser: effectiveParser,
      plugins,
    } as never);
  } catch {
    return null;
  }
}

runFormatWorker(async (code, parser) => {
  let formatted = false;
  for (const options of prettierOptionCandidates(code, parser)) {
    const candidate = await prettierCandidate(code, parser, options);
    if (candidate == null) continue;
    formatted = true;
    if (preservesContent(code, candidate, parser)) return candidate;
  }
  // Prettier 解析失败（语法错误等）时保留原有“格式化失败”提示，不把原文冒充成
  // 格式化结果；只有确实产出过候选（但都改写了内容）才走保守排版。
  if (!formatted) throw new Error('prettier could not format this source');
  return conservativeFormat(code, parser);
});
