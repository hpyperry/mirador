// QA-C shared helpers: real CDP mouse/keyboard interaction, evidence + reporting.
import { sleep } from '../tests/features/harness.mjs';
import { mkdir, writeFile, readFile, appendFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const QA_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO = dirname(QA_DIR);
export const SHOTS_DIR = join(QA_DIR, 'shots');
export const EVIDENCE_DIR = join(QA_DIR, 'evidence');

export async function ensureDirs() {
  await mkdir(SHOTS_DIR, { recursive: true });
  await mkdir(EVIDENCE_DIR, { recursive: true });
}

/* ------------------------------------------------------------------ */
/* QA result recorder                                                  */
/* ------------------------------------------------------------------ */

export function createQa(suite) {
  const rows = [];
  const startedAt = new Date().toISOString();
  const qa = {
    suite,
    rows,
    async step(id, area, operation, expected, fn) {
      let row;
      const t0 = Date.now();
      try {
        const r = (await fn()) || {};
        const ok = r.ok === undefined ? true : Boolean(r.ok);
        row = {
          id, area, operation, expected,
          actual: r.actual ?? '',
          ok,
          status: r.status || (ok ? 'pass' : 'fail'),
          evidence: r.evidence || [],
          note: r.note || '',
          ms: Date.now() - t0,
        };
      } catch (error) {
        row = {
          id, area, operation, expected,
          actual: `脚本异常：${error.message}`,
          ok: false,
          status: 'fail',
          evidence: [],
          note: String(error.stack || error).split('\n').slice(0, 4).join('\n'),
          ms: Date.now() - t0,
        };
      }
      rows.push(row);
      const mark = row.status === 'pass' ? 'PASS' : row.status === 'suspicious' ? 'SUSP ' : 'FAIL';
      console.log(`[${mark}] ${id} ${operation}`);
      if (row.status !== 'pass') console.log(`       actual: ${String(row.actual).slice(0, 500)}`);
      return row;
    },
    save: async () => {
      await ensureDirs();
      const out = join(EVIDENCE_DIR, `${suite}.json`);
      await writeFile(out, JSON.stringify({
        suite,
        startedAt,
        finishedAt: new Date().toISOString(),
        rows,
      }, null, 2));
      return out;
    },
  };
  return qa;
}

/* ------------------------------------------------------------------ */
/* CDP page interaction helpers                                        */
/* ------------------------------------------------------------------ */

export function withUi(page) {
  const send = (method, params = {}) => page.send(method, params);

  async function viewport(width = 1440, height = 1000) {
    await page.setViewport(width, height);
    await sleep(150);
  }

  async function js(expression) {
    return page.evaluate(expression);
  }

  async function rectOf(selector, { scroll = true, block = 'center' } = {}) {
    if (scroll) {
      await page.evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return;
        el.scrollIntoView({ block: ${JSON.stringify(block)}, inline: 'center' });
      })()`);
      await sleep(180);
    }
    const rect = await page.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!rect) throw new Error(`未找到元素 ${selector}`);
    return rect;
  }

  async function mouseMoved(x, y, extra = {}) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', ...extra });
    await sleep(25);
  }

  async function clickAt(x, y, { button = 'left', clickCount = 1, modifiers = 0, settle = 180 } = {}) {
    await mouseMoved(x, y);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount, modifiers });
    await sleep(45);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount, modifiers });
    await sleep(settle);
  }

  async function click(selector, opts = {}) {
    const r = await rectOf(selector, { scroll: opts.scroll !== false });
    await clickAt(r.x, r.y, opts);
    return r;
  }

  async function clickText(selector, text, opts = {}) {
    const found = await page.evaluate(`(() => {
      const nodes = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
      const el = nodes.find((node) => (node.textContent || '').trim().includes(${JSON.stringify(text)}));
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!found) throw new Error(`未找到包含文本 ${text} 的 ${selector}`);
    await sleep(180);
    const r = await page.evaluate(`(() => {
      const nodes = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
      const el = nodes.find((node) => (node.textContent || '').trim().includes(${JSON.stringify(text)}));
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!found) throw new Error(`未找到包含文本 ${text} 的 ${selector}`);
    await clickAt(r.x, r.y, opts);
    return r;
  }

  async function hover(selector, { scroll = true } = {}) {
    const r = await rectOf(selector, { scroll });
    // Two small steps emulate a human pointer approaching the target.
    await mouseMoved(r.x - 6, r.y - 4);
    await mouseMoved(r.x, r.y);
    await sleep(180);
    return r;
  }

  async function mouseTo(x, y) {
    await mouseMoved(x, y);
    await sleep(160);
  }

  async function rawKey(key, { code, vk, modifiers = 0, commands } = {}) {
    const params = {
      key,
      code: code || key,
      windowsVirtualKeyCode: vk ?? 0,
      nativeVirtualKeyCode: vk ?? 0,
      modifiers,
    };
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...params, ...(commands ? { commands } : {}) });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...params });
    await sleep(70);
  }

  async function key(key, opts = {}) {
    await rawKey(key, opts);
  }

  async function pressKey(keyName, { modifiers = 0 } = {}) {
    const map = {
      Tab: { code: 'Tab', vk: 9 },
      Enter: { code: 'Enter', vk: 13 },
      Escape: { code: 'Escape', vk: 27 },
      Backspace: { code: 'Backspace', vk: 8 },
      ArrowUp: { code: 'ArrowUp', vk: 38 },
      ArrowDown: { code: 'ArrowDown', vk: 40 },
      ArrowLeft: { code: 'ArrowLeft', vk: 37 },
      ArrowRight: { code: 'ArrowRight', vk: 39 },
      c: { code: 'KeyC', vk: 67 },
      a: { code: 'KeyA', vk: 65 },
    };
    const entry = map[keyName] || { code: keyName, vk: 0 };
    await rawKey(keyName, { ...entry, modifiers });
    await sleep(60);
  }

  async function insertText(text) {
    await send('Input.insertText', { text });
    await sleep(90);
  }

  /** Click a text input, select all with a real Cmd+A key command, type, optionally blur via Tab. */
  async function fill(selector, text, { blur = true, settle = 140 } = {}) {
    await click(selector);
    await rawKey('a', { code: 'KeyA', vk: 65, modifiers: 4, commands: ['selectAll'] });
    await insertText(text);
    await sleep(60);
    if (blur) {
      await pressKey('Tab');
      await sleep(settle);
    } else {
      await sleep(settle);
    }
  }

  /** Click a field, select all with Cmd+A, delete with Backspace, optionally blur with Tab. */
  async function clearField(selector, { blur = true } = {}) {
    await click(selector);
    await rawKey('a', { code: 'KeyA', vk: 65, modifiers: 4, commands: ['selectAll'] });
    await pressKey('Backspace');
    await sleep(60);
    if (blur) {
      await pressKey('Tab');
      await sleep(140);
    }
  }

  async function focusAndKeys(selector, keys) {
    await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    await sleep(80);
    for (const k of keys) await pressKey(k);
    await sleep(120);
  }

  async function screenshot(name, { fullPage = false } = {}) {
    await ensureDirs();
    const path = join(SHOTS_DIR, name);
    if (fullPage) {
      await page.send('Page.enable');
      const metrics = await page.send('Page.getLayoutMetrics');
      const width = Math.min(1440, Math.ceil(metrics.cssContentSize.width || 1440));
      const height = Math.min(4000, Math.ceil(metrics.cssContentSize.height || 1000));
      await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await sleep(250);
      await page.screenshot(path);
      await page.setViewport(1440, 1000);
    } else {
      await page.screenshot(path);
    }
    await sleep(60);
    return `qa-c/shots/${name}`;
  }

  async function grantClipboard(origin) {
    try {
      await page.cdp.send('Browser.grantPermissions', {
        permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
        origin,
      });
      return true;
    } catch {
      return false;
    }
  }

  async function readClipboard() {
    try {
      return await page.evaluate(`navigator.clipboard.readText()`);
    } catch (error) {
      return `__CLIPBOARD_READ_FAILED__:${error.message}`;
    }
  }

  /** Drag the mouse across an element, returning the resulting text selection. */
  async function dragSelect(selector, { start = [0.02, 0.12], end = [0.98, 0.92], scroll = false } = {}) {
    if (scroll) { await rectOf(selector, { scroll: true }); await sleep(150); }
    const r2 = await rectOf(selector, { scroll: false });
    await sleep(60);
    const x1 = r2.left + r2.width * start[0];
    const y1 = r2.top + r2.height * start[1];
    const x2 = r2.left + r2.width * end[0];
    const y2 = r2.top + r2.height * end[1];
    await mouseMoved(x1, y1);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', clickCount: 1 });
    await sleep(60);
    for (let i = 1; i <= 6; i += 1) {
      const x = x1 + ((x2 - x1) * i) / 6;
      const y = y1 + ((y2 - y1) * i) / 6;
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
      await sleep(35);
    }
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', clickCount: 1 });
    await sleep(160);
    return page.evaluate(`window.getSelection().toString()`);
  }

  async function selectAllDocument() {
    await page.evaluate(`(() => { const selection = getSelection(); selection.removeAllRanges(); const range = document.createRange(); range.selectNodeContents(document.body); selection.addRange(range); })()`);
    await sleep(80);
  }

  return {
    page, viewport, js, rectOf, mouseMoved, mouseTo, clickAt, click, clickText, hover,
    key, pressKey, insertText, fill, clearField, focusAndKeys, screenshot, grantClipboard, readClipboard,
    dragSelect, selectAllDocument,
  };
}

/* ------------------------------------------------------------------ */
/* Misc helpers                                                        */
/* ------------------------------------------------------------------ */

export async function readJsonIfExists(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch { return null; }
}

export async function logLine(name, text) {
  await ensureDirs();
  await appendFile(join(EVIDENCE_DIR, name), text.endsWith('\n') ? text : `${text}\n`);
}

export function summarize(rows) {
  const pass = rows.filter((r) => r.status === 'pass').length;
  const fail = rows.filter((r) => r.status === 'fail').length;
  const suspicious = rows.filter((r) => r.status === 'suspicious').length;
  return { total: rows.length, pass, fail, suspicious };
}

export { sleep };
