// 4.2.0 原型 · 全量截图 / GIF / 关键测量复现脚本。
//
// 用法（在仓库根目录）：
//   node docs/research/4.2.0-prototypes/tools/capture.mjs            # 全部
//   node docs/research/4.2.0-prototypes/tools/capture.mjs empty      # 只跑某一部分：empty|settings|loading|gifs|storyboard|index
//
// 依赖：Chrome for Testing（CHROME 环境变量或默认 wrapper）、ffmpeg。
// 只在 127.0.0.1 的随机端口起只读静态服务，不碰 8000/8002/8004 等已有预览。
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PROTO_ROOT, startStaticServer, openBrowser, gotoProto, freezeAnimations, centerOn, sleep,
} from './capture-lib.mjs';

const SHOTS = join(PROTO_ROOT, 'shots');
const GIFS = join(SHOTS, 'gifs');
const only = new Set(process.argv.slice(2));
const want = (key) => only.size === 0 || only.has(key);
const measurements = { generatedAt: new Date().toISOString(), shots: {}, measurements: {} };

async function shot(page, dir, name) {
  await mkdir(dir, { recursive: true });
  const path = join(dir, name);
  await page.screenshot(path);
  measurements.shots[name] = path.slice(PROTO_ROOT.length + 1);
  console.log(`  shot ${name}`);
}

const server = await startStaticServer();
const browser = await openBrowser();
const page = await browser.openPage();
await page.send('Page.bringToFront');

try {
  // ============================================================ 空目录空态
  if (want('empty')) {
    console.log('\n## empty states');
    const states = ['deep', 'shallow', 'root', 'filtered', 'safe'];
    for (const dir of ['A', 'B']) {
      for (const state of states) {
        for (const [w, h] of [[1440, 900], [390, 844]]) {
          await gotoProto(page, `${server.url}/empty-state.html?capture=1&dir=${dir}&state=${state}`, { width: w, height: h });
          await shot(page, SHOTS, `empty-${w}-${dir}-${state}.png`);
          if (state === 'deep' && dir === 'A') {
            const geo = JSON.parse(await page.evaluate(`(() => {
              const c=document.querySelector('.empty-icon').getBoundingClientRect();
              const g=document.querySelector('.empty-icon .icon').getBoundingClientRect();
              return JSON.stringify({circle:{x:c.x,y:c.y,w:c.width,h:c.height,cx:c.x+c.width/2,cy:c.y+c.height/2}, icon:{x:g.x,y:g.y,w:g.width,h:g.height,cx:g.x+g.width/2,cy:g.y+g.height/2}, overflow: document.documentElement.scrollWidth > innerWidth});
            })()`));
            measurements.measurements[`emptyA-${w}-deep`] = geo;
          }
        }
      }
    }
    // 320px 窄屏走查（issue 要求 390/360/320）
    for (const dir of ['A', 'B']) {
      await gotoProto(page, `${server.url}/empty-state.html?capture=1&dir=${dir}&state=deep`, { width: 320, height: 720 });
      await shot(page, SHOTS, `empty-320-${dir}-deep.png`);
      measurements.measurements[`empty${dir}-320-overflow`] = await page.evaluate(`document.documentElement.scrollWidth > innerWidth`);
    }
    // 深色关键屏
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      await gotoProto(page, `${server.url}/empty-state.html?capture=1&dir=A&state=deep&theme=dark`, { width: w, height: h });
      await shot(page, SHOTS, `empty-${w}-A-deep-dark.png`);
    }
    await gotoProto(page, `${server.url}/empty-state.html?capture=1&dir=B&state=filtered&theme=dark`, { width: 1440, height: 900 });
    await shot(page, SHOTS, `empty-1440-B-filtered-dark.png`);
  }

  // ============================================================ 设置页 `?`
  if (want('settings')) {
    console.log('\n## settings help');
    async function openHelpAt(id, selector, width, height, { theme, offset, name, focus } = {}) {
      const dark = theme === 'dark' ? '&theme=dark' : '';
      await gotoProto(page, `${server.url}/settings-help.html?capture=1&open=limits${dark}`, { width, height });
      await centerOn(page, selector, offset || (width <= 720 ? 130 : 240));
      await sleep(220);
      if (focus) {
        // 真实键盘：把焦点放到本字段前一个可见控件，再 Tab 到 `?`（触发 :focus-visible）。
        await page.evaluate(`(() => {
          const t = document.querySelector('[data-help-trigger="${id}"]');
          const sec = t.closest('details.settings-disclosure');
          if (sec && sec.querySelector(':scope > summary')) sec.querySelector(':scope > summary').focus({ preventScroll: true });
          else t.focus();
        })()`);
        await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
        await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
        await sleep(260);
        const ok = await page.evaluate(`document.activeElement === document.querySelector('[data-help-trigger="${id}"]') && __settingsProto.activeId() === '${id}'`);
        if (!ok) {
          await page.evaluate(`(() => { const t = document.querySelector('[data-help-trigger="${id}"]'); t.focus(); t.classList.add('force-focus'); })()`);
          await page.evaluate(`__settingsProto.revealHelp('${id}', { focus: true, forceFocus: true })`);
          await sleep(300);
        }
        measurements.measurements['focusViaTab'] = ok;
      } else {
        await page.evaluate(`__settingsProto.revealHelp('${id}')`);
        await sleep(480);
      }
      const info = JSON.parse(await page.evaluate(`(() => {
        const t = document.querySelector('[data-help-trigger="${id}"]');
        const p = document.querySelector('.field-help.is-open');
        if (!p) return JSON.stringify({ open: false });
        const pr = p.getBoundingClientRect();
        const item = t.closest('.settings-item') || t.closest('.plugin-sample');
        const ctrl = item.querySelector('.settings-size-field, .settings-path-field, .settings-check-row, input, select');
        const cr = ctrl.getBoundingClientRect();
        const overlap = !(pr.right <= cr.left || pr.left >= cr.right || pr.bottom <= cr.top || pr.top >= cr.bottom);
        return JSON.stringify({ open: true, id: __settingsProto.activeId(), pinned: __settingsProto.isPinned(),
          inline: p.classList.contains('is-inline'), side: p.classList.contains('is-below') ? 'below' : 'above',
          overlap, panel: [pr.left, pr.top, pr.width, pr.height].map(Math.round), control: [cr.left, cr.top, cr.width, cr.height].map(Math.round),
          viewport: [innerWidth, innerHeight], overflow: document.documentElement.scrollWidth > innerWidth,
          title: p.querySelector('.field-help__title').textContent });
      })()`));
      await shot(page, SHOTS, name);
      return info;
    }

    // 1440：顶部总览 + 资源限制 + 4 类说明 + 键盘 focus
    await gotoProto(page, `${server.url}/settings-help.html?capture=1&open=service,content`, { width: 1440, height: 900 });
    await shot(page, SHOTS, 'settings-1440-overview.png');
    await gotoProto(page, `${server.url}/settings-help.html?capture=1&open=limits`, { width: 1440, height: 900 });
    await centerOn(page, '[data-field="archive_max_bytes"]', 250);
    await sleep(220);
    await shot(page, SHOTS, 'settings-1440-limits.png');

    measurements.measurements['settings-1440-help-archive'] = await openHelpAt('archive_max_bytes', '[data-field="archive_max_bytes"]', 1440, 900, { name: 'settings-1440-help-archive.png' });
    measurements.measurements['settings-1440-help-search'] = await openHelpAt('search_scan_time_ms', '[data-field="search_scan_time_ms"]', 1440, 900, { name: 'settings-1440-help-search.png', offset: 200 });
    measurements.measurements['settings-1440-help-format'] = await openHelpAt('format_max_concurrency', '[data-field="format_max_concurrency"]', 1440, 900, { name: 'settings-1440-help-format.png', offset: 200 });
    // 服务端口在「服务」分组：先展开 service 再中央定位。
    await gotoProto(page, `${server.url}/settings-help.html?capture=1&open=service`, { width: 1440, height: 900 });
    await centerOn(page, '[data-field="port"]', 260);
    await sleep(200);
    await page.evaluate(`__settingsProto.revealHelp('port')`);
    await sleep(480);
    await shot(page, SHOTS, 'settings-1440-help-service.png');
    measurements.measurements['settings-1440-focus'] = await openHelpAt('archive_max_bytes', '[data-field="archive_max_bytes"]', 1440, 900, { name: 'settings-1440-focus.png', focus: true });

    // 深色确认（压缩包说明）
    await gotoProto(page, `${server.url}/settings-help.html?capture=1&open=limits&theme=dark`, { width: 1440, height: 900 });
    await centerOn(page, '[data-field="archive_max_bytes"]', 240);
    await sleep(220);
    await page.evaluate(`__settingsProto.revealHelp('archive_max_bytes')`);
    await sleep(480);
    await shot(page, SHOTS, 'settings-1440-help-archive-dark.png');

    // 390：总览 / 内联展开（压缩包、搜索）/ 深色
    await gotoProto(page, `${server.url}/settings-help.html?capture=1&open=service`, { width: 390, height: 844 });
    await shot(page, SHOTS, 'settings-390-overview.png');
    measurements.measurements['settings-390-inline-archive'] = await openHelpAt('archive_max_bytes', '[data-field="archive_max_bytes"]', 390, 844, { name: 'settings-390-inline-archive.png', offset: 96 });
    measurements.measurements['settings-390-inline-search'] = await openHelpAt('search_scan_time_ms', '[data-field="search_scan_time_ms"]', 390, 844, { name: 'settings-390-inline-search.png', offset: 110 });
    await gotoProto(page, `${server.url}/settings-help.html?capture=1&open=limits&theme=dark`, { width: 390, height: 844 });
    await centerOn(page, '[data-field="archive_max_bytes"]', 96);
    await sleep(200);
    await page.evaluate(`__settingsProto.revealHelp('archive_max_bytes')`);
    await sleep(480);
    await shot(page, SHOTS, 'settings-390-inline-archive-dark.png');

    // 首屏未展开的 390（看问号可发现性）
    await gotoProto(page, `${server.url}/settings-help.html?capture=1&open=content,limits`, { width: 390, height: 844 });
    await centerOn(page, '[data-field="safe"]', 150);
    await sleep(220);
    await shot(page, SHOTS, 'settings-390-triggers.png');
  }

  // ============================================================ loading 关键屏
  if (want('loading')) {
    console.log('\n## loading key screens');
    const freezes = { extract: 980, format: 1250, search: 790, preview: 900, zip: 1000, export: 800, save: 760, nav: 700 };
    const scenes = ['extract', 'format', 'search', 'preview', 'zip', 'export', 'save', 'nav'];
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      for (const id of scenes) {
        await gotoProto(page, `${server.url}/loading.html?capture=1&scene=${id}&freeze=${freezes[id]}`, { width: w, height: h });
        await shot(page, SHOTS, `loading-${w}-${id}.png`);
        if (id === 'extract') {
          const g = JSON.parse(await page.evaluate(`(() => { const c=document.querySelector('.loading-card').getBoundingClientRect(); return JSON.stringify({x:c.x,y:c.y,w:c.width,h:c.height,cx:c.x+c.width/2,cy:c.y+c.height/2}); })()`));
          measurements.measurements[`loading-${w}-extract`] = g;
        }
      }
      await gotoProto(page, `${server.url}/loading.html?capture=1&scene=error`, { width: w, height: h });
      await shot(page, SHOTS, `loading-${w}-error.png`);
      // 减弱动效：真实 media emulation（不是原型 class）
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await gotoProto(page, `${server.url}/loading.html?capture=1&scene=extract`, { width: w, height: h });
      await shot(page, SHOTS, `loading-${w}-reduced-motion.png`);
      const rm = JSON.parse(await page.evaluate(`(() => { const o=document.querySelector('.loading-overlay'); const it=o.querySelector('.ex-item'); return JSON.stringify({anim:getComputedStyle(it).animationName, overlayOpacity:getComputedStyle(o).opacity, hasSvg:Boolean(o.querySelector('.loading-stage svg')), text:o.querySelector('.loading-message').textContent}); })()`));
      measurements.measurements[`loading-${w}-reduced-motion`] = rm;
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    }
  }

  // ============================================================ 动效分镜（长图）
  if (want('storyboard')) {
    console.log('\n## storyboard');
    await gotoProto(page, `${server.url}/loading-storyboard.html?capture=1`, { width: 1440, height: 900 });
    const height = await page.evaluate(`Math.ceil(document.documentElement.scrollHeight)`);
    await page.setViewport(1440, height);
    await sleep(500);
    await shot(page, SHOTS, 'loading-storyboard-1440.png');
    measurements.measurements['storyboardHeight'] = height;
  }

  // ============================================================ GIF：6 个核心场景
  if (want('gifs')) {
    console.log('\n## loading GIFs');
    const names = ['extract', 'format', 'search', 'preview', 'zip', 'export'];
    const loops = { extract: 1900, format: 1700, search: 1700, preview: 1900, zip: 1900, export: 1600 };
    const tmp = await mkdtemp(join(tmpdir(), 'mirador-420-gif-'));
    try {
      for (const id of names) {
        const dir = join(tmp, id);
        await mkdir(dir, { recursive: true });
        await gotoProto(page, `${server.url}/loading.html?capture=1&scene=${id}`, { width: 900, height: 560 });
        const N = 20;
        const loop = loops[id];
        const step = loop / N;
        const t0 = 200;
        for (let i = 0; i < N; i += 1) {
          const t = t0 + i * step;
          await page.evaluate(`(function(t){
            document.getAnimations().forEach(function(a){
              try {
                a.pause();
                var el = a.effect && a.effect.target;
                var inScene = el && el.closest && el.closest('.loading-stage, .loading-progress');
                a.currentTime = inScene ? t : 1000;
              } catch (e) {}
            });
          })(${t})`);
          await sleep(35);
          const file = join(dir, `f-${String(i).padStart(3, '0')}.png`);
          await page.screenshot(file);
        }
        await mkdir(GIFS, { recursive: true });
        const out = join(GIFS, `loading-${id}.gif`);
        const fps = (N * 1000 / loop).toFixed(3);
        const args = ['-y', '-loglevel', 'error', '-framerate', fps, '-i', join(dir, 'f-%03d.png'),
          '-vf', 'scale=720:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=96:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle',
          '-loop', '0', out];
        const res = spawnSync('ffmpeg', args, { encoding: 'utf8' });
        if (res.status !== 0) throw new Error(`ffmpeg failed for ${id}: ${res.stderr}`);
        const size = (await readFile(out)).length;
        measurements.measurements[`gif-${id}`] = { bytes: size, loopMs: loop, frames: N, fps: Number(fps) };
        console.log(`  gif loading-${id}.gif  ${(size / 1024).toFixed(0)} KB · ${N} frames · ${fps} fps`);
      }
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }

  // ============================================================ 首页（等截图就绪后）
  if (want('index')) {
    console.log('\n## index');
    await gotoProto(page, `${server.url}/index.html`, { width: 1440, height: 900 });
    await shot(page, SHOTS, 'index-1440.png');
    const height = await page.evaluate(`Math.ceil(document.documentElement.scrollHeight)`);
    await page.setViewport(1440, height);
    await sleep(400);
    await shot(page, SHOTS, 'index-1440-full.png');
  }
} finally {
  await browser.close();
  await server.close();
}

if (want('empty') || want('settings') || want('loading')) {
  await mkdir(SHOTS, { recursive: true });
  const outFile = join(SHOTS, 'measurements.json');
  let merged = measurements;
  if (only.size > 0) {
    // 部分重跑时与已有 measurements 合并，不要把其它部分的记录冲掉。
    try {
      const prev = JSON.parse(await readFile(outFile, 'utf8'));
      merged = {
        generatedAt: measurements.generatedAt,
        shots: { ...(prev.shots || {}), ...measurements.shots },
        measurements: { ...(prev.measurements || {}), ...measurements.measurements },
      };
    } catch { /* 首次运行 */ }
  }
  await writeFile(outFile, JSON.stringify(merged, null, 2) + '\n');
  console.log(`\nmeasurements -> shots/measurements.json (${Object.keys(merged.shots).length} shots)`);
}
console.log('\ncapture done.');
