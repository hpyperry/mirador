/**
 * Core Prettier worker: Prettier standalone plus the bundled official/community
 * plugins for web, docs and config formats. Built independently from language
 * plugins such as Java so one adapter can be upgraded without touching others.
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

runFormatWorker(async (code, parser) => {
  // Prettier's official `json-stringify` printer expands every nested
  // object/array to its own line while preserving raw number literals and
  // key order; the default `json` parser keeps fitting containers inline.
  const effectiveParser = parser === 'json' ? 'json-stringify' : parser;
  const options: Record<string, unknown> = {
    parser: effectiveParser,
    plugins,
    printWidth: 100,
    tabWidth: 2,
    useTabs: false,
    endOfLine: 'lf',
  };
  if (effectiveParser === 'xml') {
    // Default "strict" keeps element-only XML on one line; ignore lets
    // Prettier expand nested tags like normal XML pretty-printing.
    options.xmlWhitespaceSensitivity = 'ignore';
  }
  return prettier.format(code, options as never);
});
