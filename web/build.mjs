import { build, transform } from 'esbuild';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const outdir = process.env.MIRADOR_WEB_OUTDIR || 'dist';

await build({
  entryPoints: ['src/app.ts'],
  bundle: true,
  minify: true,
  sourcemap: false,
  format: 'iife',
  // 浏览器基线 Chromium 111（ADR 0046）。JS 与 CSS 都走这个 target：
  // 低于该版本的语法会被降级，不会把基线外语法带进产物。
  target: ['chrome111'],
  outdir,
  entryNames: 'app',
  assetNames: 'app',
  jsx: 'automatic',
  jsxImportSource: 'preact',
  loader: { '.css': 'css' },
  legalComments: 'none',
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'info',
});

// Source page formatter workers: each provider owns a separate entry and
// output file so a language plugin upgrade or failure cannot affect other
// formatters. Module workers keep import.meta.url available for WASM assets.
for (const [name, entry] of [
  ['core', 'src/format/worker-core.ts'],
  ['java', 'src/format/worker-java.ts'],
]) {
  await build({
    entryPoints: [entry],
    bundle: true,
    minify: true,
    sourcemap: false,
    format: 'esm',
    target: ['chrome111'],
    outdir,
    entryNames: `formatworker-${name}`,
    legalComments: 'none',
    plugins: [{
      name: 'prettier-node-to-standalone',
      setup(build) {
        build.onResolve({ filter: /^prettier$/ }, () => ({
          path: fileURLToPath(new URL('./node_modules/prettier/standalone.mjs', import.meta.url)),
        }));
        build.onResolve({ filter: /^prettier\/doc$/ }, () => ({
          path: fileURLToPath(new URL('./node_modules/prettier/doc.mjs', import.meta.url)),
        }));
      },
    }],
    logLevel: 'info',
  });
}
for (const [source, name] of [
  ['node_modules/web-tree-sitter/web-tree-sitter.wasm', 'web-tree-sitter.wasm'],
  ['node_modules/prettier-plugin-java/dist/tree-sitter-java_orchard.wasm', 'tree-sitter-java_orchard.wasm'],
]) {
  await copyFile(new URL(source, import.meta.url), `${outdir}/${name}`);
}

// The highlighter worker reuses the already-built highlight.js bundle so large
// source files can be highlighted off the main thread. `window` is aliased to
// `self` because the bundle was written for a page context.
const highlight = await readFile(new URL('../assets/highlight.min.js', import.meta.url), 'utf8');
const workerBootstrap = `
self.window = self;
${highlight}
self.onmessage = function (event) {
  var data = event.data || {};
  if (typeof data.code !== 'string') return;
  try {
    var language = data.language || 'plaintext';
    var html;
    if (language === 'markdown') {
      // Markdown 强调按行匹配，避免跨行的 hljs-emphasis 吞掉后面的加粗。
      html = data.code.split('\\n').map(function (line) {
        return self.hljs.highlight(line, { language: 'markdown', ignoreIllegals: true }).value;
      }).join('\\n');
    } else {
      html = self.hljs.highlight(data.code, { language: language, ignoreIllegals: true }).value;
    }
    self.postMessage({ id: data.id, html: html });
  } catch (error) {
    self.postMessage({ id: data.id, error: String((error && error.message) || error) });
  }
};
`;
await writeFile(`${outdir}/hlworker.js`, workerBootstrap);

// VS Code's vendor CSS stays in source form under assets/; minify it into the
// same OUT_DIR so the server ships the same bytes it has always shipped, just
// smaller. Keep the files separate: ADR 0012 keeps markdown.css/highlight.css
// independent from the app shell stylesheet.
for (const name of ['markdown', 'highlight']) {
  const source = await readFile(new URL(`../assets/${name}.css`, import.meta.url), 'utf8');
  const result = await transform(source, { loader: 'css', minify: true, target: ['chrome111'] });
  await writeFile(`${outdir}/${name}.css`, result.code);
}
