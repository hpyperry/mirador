#!/usr/bin/env node
// Run one or more module-level feature suites against their fixtures.
// Usage:
//   node tests/run-feature.mjs markdown
//   node tests/run-feature.mjs markdown search layout
//   node tests/run-feature.mjs --jobs 4
//   node tests/run-feature.mjs            # run all modules
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { createChecker } from './features/harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SUITES_DIR = join(HERE, 'features');

function discoverModules() {
  return readdirSync(SUITES_DIR)
    .filter((name) => name.endsWith('.test.mjs'))
    .map((name) => name.replace(/\.test\.mjs$/, ''))
    .sort();
}

async function runModule(mod) {
  console.log(`\n== feature: ${mod} ==`);
  const check = createChecker(mod);
  let crashed = false;
  try {
    const loaded = await import(pathToFileURL(join(SUITES_DIR, `${mod}.test.mjs`)).href);
    await loaded.default(check);
  } catch (error) {
    crashed = true;
    check(`suite crashed: ${error?.message || error}`, false, error?.stack || '');
  }
  const { pass, fail } = check.finish();
  process.exitCode = crashed || fail > 0 ? 1 : 0;
}

const rawArgs = process.argv.slice(2);
let jobs = 0;
const args = [];
for (let i = 0; i < rawArgs.length; i += 1) {
  const arg = rawArgs[i];
  if (arg === '--jobs' || arg === '-j') {
    jobs = Number.parseInt(rawArgs[i + 1] || '', 10) || 0;
    i += 1;
  } else if (arg.startsWith('--jobs=')) {
    jobs = Number.parseInt(arg.slice('--jobs='.length), 10) || 0;
  } else if (!arg.startsWith('-')) {
    args.push(arg);
  }
}

const available = discoverModules();
const modules = args.length ? args : available;
for (const mod of modules) {
  if (!available.includes(mod)) {
    console.error(`unknown feature module: ${mod}\navailable: ${available.join(' ')}`);
    process.exit(2);
  }
}

// Child mode: run exactly one module and let the parent aggregate.
if (process.env.MIRADOR_FEATURE_CHILD === '1') {
  await runModule(modules[0]);
} else {
  const requested = jobs > 0 ? jobs : Number.parseInt(process.env.MIRADOR_FEATURE_JOBS || '', 10) || 0;
  const defaultJobs = Math.max(2, Math.min(4, Math.floor(availableParallelism() / 2) || 2));
  const concurrency = Math.min(modules.length, requested > 0 ? requested : defaultJobs);
  const results = new Array(modules.length);
  let next = 0;
  let printed = 0;
  const started = Date.now();

  const runChild = (mod, index) => new Promise((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), mod], {
      env: { ...process.env, MIRADOR_FEATURE_CHILD: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    const begin = Date.now();
    child.on('close', (code) => {
      results[index] = {
        mod,
        code: code ?? 1,
        stdout,
        stderr,
        seconds: (Date.now() - begin) / 1000,
      };
      resolve(index);
    });
  });

  const printReady = () => {
    while (printed < modules.length && results[printed]) {
      const result = results[printed];
      if (result.stdout) process.stdout.write(result.stdout.endsWith('\n') ? result.stdout : `${result.stdout}\n`);
      if (result.stderr) process.stderr.write(result.stderr.endsWith('\n') ? result.stderr : `${result.stderr}\n`);
      console.log(`  [${result.mod}] ${result.seconds.toFixed(1)}s${result.code === 0 ? '' : ' FAILED'}`);
      printed += 1;
    }
  };

  const worker = async () => {
    while (next < modules.length) {
      const index = next;
      next += 1;
      await runChild(modules[index], index);
      printReady();
    }
  };

  console.log(`Running ${modules.length} feature module(s) with ${concurrency} job(s)`);
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  printReady();

  let totalPass = 0;
  let totalFail = 0;
  let failedModules = 0;
  for (const result of results) {
    const match = /PASS=(\d+) FAIL=(\d+)/.exec(result.stdout);
    if (match) {
      const pass = Number(match[1]);
      const fail = Number(match[2]);
      totalPass += pass;
      totalFail += fail;
      if (result.code !== 0 || fail > 0 || pass === 0) {
        failedModules += 1;
        if (pass === 0 && fail === 0) {
          console.error(`  [${result.mod}] produced zero assertions`);
        }
      }
    } else {
      failedModules += 1;
      console.error(`  [${result.mod}] missing PASS=/FAIL= summary`);
    }
  }
  console.log(
    `\nFEATURE SUITES: ${modules.length} modules, PASS=${totalPass}, FAIL=${totalFail} (${((Date.now() - started) / 1000).toFixed(1)}s)`,
  );
  if (failedModules > 0 || totalFail > 0) process.exit(1);
}
