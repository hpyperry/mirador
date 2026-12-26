import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FIXTURES, freePort, waitHttp, sleep } from './harness.mjs';

async function stop(child) {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    child.once('exit', resolve);
    setTimeout(resolve, 1500);
  });
  await sleep(150);
}

/** `mirador run <name>` / `--from` / same-name option writeback. */
export async function runRunCliScenario(check, binary) {
  const dir = await mkdtemp(join(tmpdir(), 'mirador-run-cli-'));
  const configDir = join(dir, 'config');
  const env = { ...process.env, MIRADOR_CONFIG_DIR: configDir };
  const root = join(FIXTURES, 'settings/root');
  const port = await freePort();
  const base = spawn(binary, ['run', 'base', '--root', root, '--host', '127.0.0.1', '--port', String(port), '--trust', '--max-preview', '7K'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let baseErr = '';
  base.stderr.on('data', (chunk) => { baseErr += chunk.toString(); });
  const baseSettings = join(configDir, 'instances', 'base', 'settings.toml');
  try {
    check.eq('run creates and starts a named run unit', await waitHttp(`http://127.0.0.1:${port}/`, 10000), true);
    check.includes('new run unit stores its options', await readFile(baseSettings, 'utf8'), 'max_preview = "7K"');
    check.includes(
      'run --trust persists the unit root trust',
      await readFile(join(configDir, 'trust.toml'), 'utf8'),
      'trusted = true',
    );
    const same = spawnSync(binary, ['run', 'base', '--max-preview', '8K'], { env, encoding: 'utf8', timeout: 8000 });
    check.eq('running the same unit again exits cleanly', same.status, 0);
    check.includes('running unit reports its address', same.stdout, `运行单元 base 已在运行：主地址 `);
    check.includes('running unit keeps its persisted value', await readFile(baseSettings, 'utf8'), 'max_preview = "7K"');
    const duplicate = spawnSync(binary, ['run', 'base', '--from', 'base'], { env, encoding: 'utf8', timeout: 8000 });
    check.eq('--from to an existing unit fails', duplicate.status !== 0, true);
    check.includes('--from existing unit explains the conflict', `${duplicate.stderr}${duplicate.stdout}`, '运行单元已存在：base，不能从其他运行单元创建新的同名运行单元');
    const port2 = await freePort();
    const copy = spawn(binary, ['run', 'copy', '--from', 'base', '--host', '127.0.0.1', '--port', String(port2), '--trust', '--max-preview', '8K'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
    try {
      check.eq('--from starts a new unit', await waitHttp(`http://127.0.0.1:${port2}/`, 10000), true);
      const copySettings = await readFile(join(configDir, 'instances', 'copy', 'settings.toml'), 'utf8');
      check.includes('--from copies source config and overlays options', copySettings, 'max_preview = "8K"');
      check.includes('--from copy keeps the source root', copySettings, `root = ${JSON.stringify(root)}`);
    } finally {
      await stop(copy);
    }
    await stop(base);
    const port3 = await freePort();
    const again = spawn(binary, ['run', 'base', '--host', '127.0.0.1', '--port', String(port3), '--trust', '--max-preview', '9K'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
    try {
      check.eq('same-name run starts the existing unit', await waitHttp(`http://127.0.0.1:${port3}/`, 10000), true);
      check.includes('same-name run writes options back to its settings.toml', await readFile(baseSettings, 'utf8'), 'max_preview = "9K"');
    } finally {
      await stop(again);
    }
  } finally {
    await stop(base).catch(() => {});
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
