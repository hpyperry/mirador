// #207: user-tunable resource limits across CLI, profile settings and the
// settings page. Zero never means "unlimited" for these limits.
import {
  FIXTURES,
  findBinary,
  startServer,
  launchBrowser,
  fetchText,
  waitHttp,
  sleep,
  newSettingsLink,
  openSettingsLink,
} from './harness.mjs';
import { join } from 'node:path';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { settingsField, settingsSelected, settingsFormValues, postSettings, readSettingsPage } from './settings-helpers.mjs';

const ROOT = join(FIXTURES, 'limits/root');

async function writeExecutable(path, script) {
  await writeFile(path, `#!/bin/sh\n${script}\n`);
  await chmod(path, 0o755);
}

const DEFAULT_LIMITS = {
  archive_max_bytes: '200M',
  archive_max_extracted_bytes: '1G',
  archive_max_entries: '20000',
  archive_max_entry_bytes: '100M',
  archive_cache_bytes: '4G',
  search_scan_files: '2000',
  search_scan_time_ms: '1200',
  search_max_groups: '40',
  search_max_hits: '200',
  search_hits_per_file: '5',
  folder_zip_max_bytes: '256M',
  format_max_upload_bytes: '256M',
  format_max_output_bytes: '32M',
  format_max_concurrency: '2',
};

const SAVED_LIMITS = {
  archive_max_bytes: '200M',
  archive_max_extracted_bytes: '1G',
  archive_max_entries: '2',
  archive_max_entry_bytes: '50M',
  archive_cache_bytes: '4G',
  search_scan_files: '100',
  search_scan_time_ms: '1200',
  search_max_groups: '1',
  search_max_hits: '5',
  search_hits_per_file: '2',
  folder_zip_max_bytes: '1',
  format_max_upload_bytes: '16',
  format_max_output_bytes: '8',
  format_max_concurrency: '1',
};

export default async function run(check) {
  const binary = findBinary();
  const binDir = await mkdtemp(join(tmpdir(), 'mirador-limits-bin-'));
  const invalidConfig = await mkdtemp(join(tmpdir(), 'mirador-limits-invalid-'));
  await writeExecutable(
    join(binDir, 'biome'),
    `/bin/cat >/dev/null\nprintf '{"name": "mirador", "items": [1, 2, 3], "ok": true}'`,
  );
  const env = { PATH: `${binDir}:${process.env.PATH || ''}` };
  try {
    // 1) CLI validation: zero and out-of-range values fail before the server starts.
    for (const [args, expected] of [
      [['--archive-max-bytes', '0'], '压缩包最大体积上限必须大于 0'],
      [['--archive-max-extracted-bytes', '0'], '压缩包解压后总量上限必须大于 0'],
      [['--archive-max-entries', '0'], '压缩包最多条目数必须大于 0'],
      [['--archive-max-entry-bytes', '0'], '压缩包单条目大小上限必须大于 0'],
      [['--archive-cache-bytes', '0'], '压缩包解压缓存上限必须大于 0'],
      [['--search-scan-files', '0'], '搜索单批最多扫描文件数必须大于 0'],
      [['--search-scan-time-ms', '0'], '搜索单批扫描时间上限必须大于 0'],
      [['--search-max-groups', '0'], '搜索结果最多组数必须大于 0'],
      [['--search-max-hits', '0'], '搜索结果最多条数必须大于 0'],
      [['--search-hits-per-file', '0'], '搜索单文件最多条数必须大于 0'],
      [['--folder-zip-max-bytes', '0'], '文件夹打包临时 zip 上限必须大于 0'],
      [['--format-max-upload-bytes', '0'], '格式化器上传上限必须大于 0'],
      [['--format-max-output-bytes', '0'], '格式化输出上限必须大于 0'],
      [['--format-max-concurrency', '0'], '格式化并发数必须大于 0'],
      [['--format-max-concurrency', '17'], '格式化并发数不能超过 16'],
      [['--search-scan-files', '10000001'], '搜索单批最多扫描文件数不能超过'],
      [['--archive-max-entries', 'abc'], '--archive-max-entries'],
    ]) {
      const result = spawnSync(
        binary,
        ['--root', ROOT, '--port', '0', '--port-tries', '0', ...args],
        { encoding: 'utf8', timeout: 10000, env: { ...process.env, MIRADOR_CONFIG_DIR: invalidConfig } },
      );
      check(
        `CLI rejects ${args.join(' ')}`,
        result.status !== 0 && `${result.stderr || ''}${result.stdout || ''}`.includes(expected),
      );
    }

    // 2) Profile server: defaults, validation, save, persistence and restart.
    const settingsServer = await startServer({
      root: ROOT,
      mode: 'trusted',
      extraArgs: ['--profile', 'limits-settings'],
      env,
    });
    const browser = await launchBrowser();
    try {
      const settingsLink = newSettingsLink(settingsServer);
      const page = await browser.openPage();
      await page.goto(settingsLink);
      check.eq(
        'settings page opens the resource limits group',
        await page.waitFor(`document.getElementById('settings-page') !== null`, 3000),
        true,
      );
      check.eq(
        'resource limits group is a collapsible settings group',
        await page.evaluate(`(() => {
          const group = Array.from(document.querySelectorAll('details.settings-group')).find((item) => item.querySelector('.settings-summary-title')?.textContent === '资源限制');
          const summary = group?.querySelector('.settings-summary-desc')?.textContent || '';
          return Boolean(group) && group.open === false && summary.includes('压缩包、搜索、文件夹打包与格式化') && summary.includes('数值必须大于 0，0 不表示不限制');
        })()`),
        true,
      );
      // Open the group, then exercise the inline zero-value validation.
      await page.evaluate(`(() => {
        const group = Array.from(document.querySelectorAll('details.settings-group')).find((item) => item.querySelector('.settings-summary-title')?.textContent === '资源限制');
        group.open = true;
        const input = document.querySelector('input[name="archive_max_bytes_value"]');
        input.value = '0';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      })()`);
      check.eq(
        'resource limit fields expose `?` help with default, advice and boundary',
        await page.evaluate(`(() => {
          const group = Array.from(document.querySelectorAll('details.settings-group')).find((item) => item.querySelector('.settings-summary-title')?.textContent === '资源限制');
          const triggers = Array.from(group.querySelectorAll('.field-help-trigger'));
          const keys = triggers.map((trigger) => trigger.getAttribute('data-help-trigger')).sort();
          const expected = ${JSON.stringify(Object.keys(DEFAULT_LIMITS).sort())};
          const panels = triggers.map((trigger) => document.getElementById(trigger.getAttribute('aria-controls') || ''));
          const bad = panels.filter((panel) => !panel || panel.getAttribute('role') !== 'dialog' || panel.hidden !== true ||
            !panel.querySelector('.field-help__meaning')?.textContent?.trim() ||
            !Array.from(panel.querySelectorAll('.field-help__facts dt')).some((dt) => dt.textContent === '默认') ||
            !Array.from(panel.querySelectorAll('.field-help__facts dt')).some((dt) => dt.textContent === '建议'));
          const emptyNote = panels.filter((panel) => panel.querySelector('.field-help__note') && !panel.querySelector('.field-help__note').textContent.trim()).length;
          const text = panels.map((panel) => panel?.textContent || '').join('\\n');
          const archive = document.getElementById('settings-help-archive_max_bytes')?.textContent || '';
          const time = document.getElementById('settings-help-search_scan_time_ms')?.textContent || '';
          return {
            count: triggers.length,
            keysMatch: JSON.stringify(keys) === JSON.stringify(expected),
            bad: bad.length,
            emptyNote,
            leaks: ['LRU', 'TTL', 'token', '例如', '素材包'].filter((word) => text.includes(word)),
            archive: archive.includes('可提高到 2 GB'),
            time: time.includes('800–2000 毫秒') && time.includes('1200 毫秒'),
          };
        })()`),
        { count: 14, keysMatch: true, bad: 0, emptyNote: 0, leaks: [], archive: true, time: true },
      );
      check.eq(
        'client validates zero resource limit inline',
        await page.evaluate(`(() => {
          const error = document.getElementById('settings-error-archive_max_bytes_value');
          return error && error.hidden === false && error.textContent.includes('必须大于 0') && document.querySelector('input[name="archive_max_bytes_value"]').getAttribute('aria-invalid') === 'true';
        })()`),
        true,
      );
      await page.evaluate(`(() => {
        const input = document.querySelector('input[name="archive_max_bytes_value"]');
        input.value = '200';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
        const hits = document.querySelector('input[name="search_max_hits"]');
        hits.value = '3';
        hits.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      check.eq(
        'resource limit error clears and group edit flag appears',
        await page.evaluate(`(() => {
          const error = document.getElementById('settings-error-archive_max_bytes_value');
          const group = Array.from(document.querySelectorAll('details.settings-group')).find((item) => item.querySelector('.settings-summary-title')?.textContent === '资源限制');
          return error?.hidden === true && group.querySelector('[data-summary-flags] .settings-summary-flag.is-dirty')?.textContent.includes('已修改 1 项');
        })()`),
        true,
      );
      await page.evaluate(`document.querySelector('button[value="save"]').click()`);
      check.eq(
        'save confirmation groups resource limit edits under 资源限制',
        await page.waitFor(`document.getElementById('settings-confirm-dialog')?.open === true`, 2000),
        true,
      );
      check.eq(
        'confirmation lists the resource limit group and final value',
        await page.evaluate(`(() => {
          const groups = Array.from(document.querySelectorAll('.settings-confirm-group'));
          const group = groups.find((item) => item.querySelector('.settings-confirm-group-title')?.textContent === '资源限制');
          return Boolean(group) && group.querySelector('.settings-confirm-group-count')?.textContent === '1 项' && group.textContent.includes('搜索结果最多条数') && group.textContent.includes('3');
        })()`),
        true,
      );
      await page.evaluate(`document.getElementById('settings-confirm-cancel').click()`);
      await page.close();

      const link = newSettingsLink(settingsServer);
      const opened = await openSettingsLink(link);
      let cookie = opened.cookie;
      let html = await readSettingsPage(settingsServer, cookie);
      check.eq(
        'settings page renders the resource limits defaults',
        Object.entries(DEFAULT_LIMITS).every(([name, value]) => settingsField(html, name) === value),
        true,
      );
      check.eq(
        'resource limit size fields use number + unit controls',
        settingsField(html, 'archive_max_bytes_value') === '200'
          && settingsSelected(html, 'archive_max_bytes_unit') === 'M'
          && settingsField(html, 'archive_max_entries') === '20000'
          && settingsField(html, 'archive_max_entries_value') === ''
          && settingsSelected(html, 'folder_zip_max_bytes_unit') === 'M'
          && settingsField(html, 'format_max_output_bytes_value') === '32'
          && settingsSelected(html, 'format_max_output_bytes_unit') === 'M'
          && html.includes('name="format_max_concurrency"')
          && html.includes('0 不表示不限制'),
        true,
      );
      check.eq(
        'default live archive still previews before any save',
        (await fetchText(`${settingsServer.url}/sample.zip/`)).status,
        200,
      );

      const invalidPosts = [
        [{ archive_max_bytes: '0' }, '压缩包最大体积上限必须大于 0'],
        [{ search_max_hits: '0' }, '搜索结果最多条数必须大于 0'],
        [{ folder_zip_max_bytes: '0' }, '文件夹打包临时 zip 上限必须大于 0'],
        [{ archive_max_entries: 'abc' }, '压缩包最多条目数必须是正整数'],
        [{ search_scan_files: '' }, '搜索单批最多扫描文件数不能为空'],
        [{ format_max_concurrency: '17' }, '格式化并发数不能超过 16'],
      ];
      const settingsFile = join(settingsServer.instanceDir || join(settingsServer.configDir, 'instances', 'limits-settings'), 'settings.toml');
      let rejections = 0;
      for (const [override, expected] of invalidPosts) {
        const response = await postSettings(
          settingsServer,
          cookie,
          settingsFormValues(html, { profile_name: 'limits-settings', action: 'save', ...override }),
        );
        const body = await response.text();
        if (response.status === 400 && body.includes(expected) && body.includes('data-open-confirm="1"')) rejections += 1;
        else check(`invalid settings value ${JSON.stringify(override)} rejected with inline error`, false, `${response.status} ${body.slice(0, 400)}`);
      }
      check.eq('all invalid resource limit posts are rejected inside the confirm dialog', rejections, invalidPosts.length);
      check.eq('invalid resource limit posts do not create settings.toml', existsSync(settingsFile), false);

      html = await readSettingsPage(settingsServer, cookie);
      const saved = await postSettings(
        settingsServer,
        cookie,
        settingsFormValues(html, { profile_name: 'limits-settings', action: 'save', ...SAVED_LIMITS }),
      );
      check.eq('valid resource limits save redirects', saved.status, 303);
      const savedToml = await readFile(settingsFile, 'utf8');
      check.eq(
        'resource limits persist to settings.toml',
        [
          'archive_max_bytes = "200M"',
          'archive_max_entries = 2',
          'archive_max_entry_bytes = "50M"',
          'archive_max_extracted_bytes = "1G"',
          'archive_cache_bytes = "4G"',
          'search_scan_files = 100',
          'search_scan_time_ms = 1200',
          'search_max_groups = 1',
          'search_max_hits = 5',
          'search_hits_per_file = 2',
          'folder_zip_max_bytes = "1"',
          'format_max_upload_bytes = "16"',
          'format_max_output_bytes = "8"',
          'format_max_concurrency = 1',
        ].every((line) => savedToml.includes(line)),
        true,
      );
      html = await readSettingsPage(settingsServer, cookie);
      check.eq(
        'settings page shows saved resource limits',
        settingsField(html, 'archive_max_entries') === '2'
          && settingsField(html, 'search_max_groups') === '1'
          && settingsField(html, 'search_hits_per_file') === '2'
          && settingsField(html, 'folder_zip_max_bytes') === '1'
          && settingsField(html, 'format_max_output_bytes') === '8'
          && settingsField(html, 'format_max_concurrency') === '1',
        true,
      );
      check.eq(
        'saved resource limits are not applied before restart',
        (await fetchText(`${settingsServer.url}/sample.zip/`)).status,
        200,
      );

      const restarted = await postSettings(
        settingsServer,
        cookie,
        settingsFormValues(html, { profile_name: 'limits-settings', action: 'restart', ...SAVED_LIMITS }),
      );
      check.eq('save-and-restart with resource limits redirects', restarted.status, 303);
      await sleep(700);
      check.eq('server answers after resource limit restart', await waitHttp(`${settingsServer.url}/`, 8000), true);

      const searchAfter = await fetchText(`${settingsServer.url}/search?__mirador=search&q=needle`);
      check.eq(
        'restart applies saved search limits',
        searchAfter.status === 200
          && searchAfter.text.includes('继续搜索')
          && searchAfter.text.includes('已显示 1 个文件')
          && searchAfter.text.includes('已显示 2 条结果')
          && searchAfter.text.includes('data-search-truncated="1"')
          && searchAfter.text.includes('这一轮搜索了 1 个文件'),
        true,
      );
      const archiveAfter = await fetchText(`${settingsServer.url}/sample.zip/`);
      check.eq(
        'restart applies saved archive entry limit',
        archiveAfter.status === 413 && archiveAfter.text.includes('压缩包条目超过 2 个'),
        true,
      );
      const zipAfter = await fetchText(`${settingsServer.url}/sub/?download=zip&prepare=1`, { redirect: 'manual' });
      check.eq(
        'restart applies saved folder zip limit',
        zipAfter.status === 413 && zipAfter.text.includes('文件夹过大，无法打包下载'),
        true,
      );
      const formatAfter = await fetch(`${settingsServer.url}/_format?__mirador=format`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'system-biome-json', filename: 'data.json', content: '{}' }),
      });
      check.eq(
        'restart applies saved formatter output limit',
        formatAfter.status === 422 && (await formatAfter.text()).includes('格式化输出超过上限'),
        true,
      );
    } finally {
      await browser.close();
      await settingsServer.stop();
    }

    // 3) CLI overrides on a profile: override marks, runtime behavior, upload cap.
    const overrideServer = await startServer({
      root: ROOT,
      mode: 'trusted',
      extraArgs: [
        '--profile', 'limits-cli',
        '--search-max-groups', '2',
        '--search-scan-files', '1',
        '--search-hits-per-file', '2',
        '--archive-max-bytes', '100',
        '--folder-zip-max-bytes', '1',
        '--format-max-output-bytes', '8',
        '--format-max-upload-bytes', '16',
        '--format-max-concurrency', '1',
      ],
      env,
    });
    try {
      const link = newSettingsLink(overrideServer);
      const opened = await openSettingsLink(link);
      const html = await readSettingsPage(overrideServer, opened.cookie);
      const expectedMarks = [
        ['search_max_groups', '默认值：40'],
        ['search_scan_files', '默认值：2000'],
        ['search_hits_per_file', '默认值：5'],
        ['archive_max_bytes', '默认值：200M'],
        ['folder_zip_max_bytes', '默认值：256M'],
        ['format_max_output_bytes', '默认值：32M'],
        ['format_max_upload_bytes', '默认值：256M'],
        ['format_max_concurrency', '默认值：2'],
      ];
      check.eq(
        'CLI overrides mark each resource limit with its default baseline',
        expectedMarks.every(([field, baseline]) => html.includes(`data-override-field="${field}">命令行覆盖 · ${baseline}`)),
        true,
      );
      check.eq(
        'fields not passed on the CLI are not marked as overridden',
        html.includes('data-override-field="search_max_hits"') === false
          && html.includes('data-override-field="archive_max_entries"') === false,
        true,
      );
      check.eq(
        'settings page shows CLI effective values for resource limits',
        settingsField(html, 'search_max_groups') === '2'
          && settingsField(html, 'search_scan_files') === '1'
          && settingsField(html, 'archive_max_bytes') === '100'
          && settingsField(html, 'format_max_concurrency') === '1',
        true,
      );
      const search = await fetchText(`${overrideServer.url}/search?__mirador=search&q=needle`);
      check.eq(
        'CLI search limits drive runtime batch size',
        search.status === 200
          && search.text.includes('这一轮搜索了 1 个文件')
          && search.text.includes('data-search-truncated="1"')
          && search.text.includes('继续搜索'),
        true,
      );
      const archive = await fetchText(`${overrideServer.url}/sample.zip/`);
      check.eq(
        'CLI archive limit rejects the fixture archive with a dynamic message',
        archive.status === 413 && archive.text.includes('压缩包超过 100 字节 上限'),
        true,
      );
      const zip = await fetchText(`${overrideServer.url}/sub/?download=zip&prepare=1`, { redirect: 'manual' });
      check.eq(
        'CLI folder zip limit applies to prepare requests',
        zip.status === 413 && zip.text.includes('文件夹过大，无法打包下载'),
        true,
      );
      const format = await fetch(`${overrideServer.url}/_format?__mirador=format`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'system-biome-json', filename: 'data.json', content: '{}' }),
      });
      check.eq(
        'CLI formatter output limit rejects oversized stdout',
        format.status === 422 && (await format.text()).includes('格式化输出超过上限'),
        true,
      );

      const revision = (/name="plugins_revision" value="([^"]*)"/.exec(html) || [])[1] || '';
      const uploadValues = settingsFormValues(html, {
        profile_name: 'limits-cli',
        action: 'save',
        format_paths_form: '1',
        plugins_revision: revision,
      });
      const uploadForm = new FormData();
      for (const [key, value] of Object.entries(uploadValues)) {
        if (value !== undefined) uploadForm.append(key, value);
      }
      uploadForm.append(
        'formatter_file_biome',
        new Blob([`#!/bin/sh\n${'#'.repeat(64)}\n`], { type: 'application/octet-stream' }),
        'biome',
      );
      const upload = await fetch(`${overrideServer.settingsUrl}/settings?__mirador=settings`, {
        method: 'POST',
        headers: { cookie: opened.cookie },
        body: uploadForm,
        redirect: 'manual',
      });
      const uploadBody = await upload.text();
      check.eq(
        'CLI formatter upload limit rejects oversized executable uploads',
        upload.status === 413 && uploadBody.includes('可执行文件超过上传上限（16 字节）'),
        true,
      );
      check.eq(
        'rejected formatter upload writes no tool file',
        existsSync(join(overrideServer.configDir, 'tools')),
        false,
      );
    } finally {
      await overrideServer.stop();
    }

    // 4) Remaining archive caps via CLI (entries / single entry / extracted total).
    for (const [args, expected] of [
      [['--archive-max-entries', '2'], '压缩包条目超过 2 个'],
      [['--archive-max-entry-bytes', '30'], '压缩包单个条目超过 30 字节 上限'],
      [['--archive-max-extracted-bytes', '300'], '压缩包解压后超过 300 字节 上限'],
    ]) {
      const server = await startServer({ root: ROOT, mode: 'trusted', extraArgs: args, noSettings: true });
      try {
        const response = await fetchText(`${server.url}/sample.zip/`);
        check(
          `archive cap ${args.join(' ')} is enforced`,
          response.status === 413 && response.text.includes(expected),
          `${response.status} ${response.text.slice(0, 300)}`,
        );
      } finally {
        await server.stop();
      }
    }

    // 5) Search hit cap: stops mid-file and reports only shown counts.
    const hitsServer = await startServer({
      root: ROOT,
      mode: 'trusted',
      extraArgs: ['--search-max-hits', '2'],
      noSettings: true,
    });
    try {
      const response = await fetchText(`${hitsServer.url}/search?__mirador=search&q=needle`);
      check.eq(
        'CLI search hit cap stops scanning and shows partial counts',
        response.status === 200
          && response.text.includes('继续搜索')
          && response.text.includes('已显示 1 个文件')
          && response.text.includes('已显示 2 条结果')
          && response.text.includes('data-search-exact="0"'),
        true,
      );
    } finally {
      await hitsServer.stop();
    }
  } finally {
    await rm(binDir, { recursive: true, force: true });
    await rm(invalidConfig, { recursive: true, force: true });
  }
}
