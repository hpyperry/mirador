/**
 * Java Prettier worker: pinned prettier-plugin-java + tree-sitter WASM.
 * Kept in its own worker bundle so Java plugin upgrades cannot affect the core
 * Prettier worker or other language adapters. Like the core worker, every
 * candidate must pass the shared content-preservation gate; otherwise we keep
 * the original content and only apply conservative whitespace layout.
 */
import * as prettier from 'prettier/standalone';
import { preservesContent } from './content';
import { conservativeFormat } from './conservative';
import { prettierOptionCandidates } from './prettier-options';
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
  let formatted = false;
  for (const options of prettierOptionCandidates(code, parser)) {
    let candidate: string;
    try {
      candidate = await prettier.format(code, {
        ...options,
        parser,
        plugins,
      } as never);
    } catch {
      continue;
    }
    formatted = true;
    if (preservesContent(code, candidate, parser)) return candidate;
  }
  if (!formatted) throw new Error('prettier could not format this source');
  return conservativeFormat(code, parser);
});
