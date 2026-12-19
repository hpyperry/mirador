/**
 * Java Prettier worker: pinned prettier-plugin-java + tree-sitter WASM.
 * Kept in its own worker bundle so Java plugin upgrades cannot affect the core
 * Prettier worker or other language adapters.
 */
import * as prettier from 'prettier/standalone';
import { runFormatWorker } from './worker-runtime';

function pluginOf(module: unknown): object {
  const value = module as { default?: object; parsers?: object };
  return value && typeof value === 'object' && value.parsers ? value : value?.default ?? value ?? {};
}

// Relative WASM URLs resolved from the bundled module worker drop the
// internal asset marker; re-add it so only marked asset requests are served.
const originalFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const [path, query] = raw.split('?');
  const marked = path.includes('/_assets/') && path.endsWith('.wasm')
    ? `${path}?${query ? `${query}&` : ''}__mirador=asset`
    : raw;
  return originalFetch(marked, init);
}) as typeof fetch;

let loadedPlugin: object | null = null;
async function javaPlugin(): Promise<object> {
  if (!loadedPlugin) {
    const module = await import('prettier-plugin-java');
    loadedPlugin = pluginOf(module);
  }
  return loadedPlugin;
}

runFormatWorker(async (code, parser) => {
  const plugins: any[] = [await javaPlugin()];
  return prettier.format(code, {
    parser,
    plugins,
    printWidth: 100,
    tabWidth: 2,
    useTabs: false,
    endOfLine: 'lf',
  } as never);
});
