// 4.2.0 原型截图/校验脚本共用的小工具：本机静态服务 + headless Chrome（真实产品同款 harness）。
// 只在 127.0.0.1 的随机端口起一个只读静态服务，不触碰 8000/8002/8004 预览。
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, sleep } from '../../../../tests/features/harness.mjs';

export const PROTO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export const CHROME = process.env.CHROME || '/Users/hpy/dev/PROJECTS/vibes/md-preview/.chrome-for-testing/bin/chrome';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.md': 'text/markdown; charset=utf-8',
};

export async function startStaticServer() {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      let rel = decodeURIComponent(url.pathname);
      if (rel === '/' || rel === '') rel = '/index.html';
      const target = normalize(join(PROTO_ROOT, rel));
      if (!target.startsWith(PROTO_ROOT + sep) && target !== PROTO_ROOT) {
        res.writeHead(403);
        res.end('forbidden');
        return;
      }
      const data = await readFile(target);
      res.writeHead(200, {
        'content-type': MIME[extname(target).toLowerCase()] || 'application/octet-stream',
        'cache-control': 'no-store',
      });
      res.end(data);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

export async function openBrowser() {
  process.env.CHROME = CHROME;
  return launchBrowser();
}

/** 打开原型页并等字体/渲染稳定（页面在 whenReady 后给 <html> 加 .ready）。 */
export async function gotoProto(page, url, { width, height, waitReady = true } = {}) {
  if (width) await page.setViewport(width, height || 900);
  await page.goto(url);
  // harness 的 page.goto 只等 readyState=complete；同标签页连续 goto 时，旧文档可能仍是
  // complete，导致后面的断言落在旧页面上。先等新 URL 真正提交，再等原型自己的 .ready。
  const target = new URL(url);
  await page.waitFor(
    `location.pathname + location.search === ${JSON.stringify(target.pathname + target.search)}`,
    10000,
  );
  if (waitReady) {
    await page.waitFor(`document.documentElement.classList.contains('ready')`, 8000);
    await page.evaluate(`document.fonts.ready.then(() => true)`).catch(() => {});
    await sleep(320);
  }
}

/** 把所有 Web Animations 暂停在指定毫秒；用于给动画截图/逐帧录 GIF。 */
export async function freezeAnimations(page, ms) {
  return page.evaluate(`(() => {
    const animations = document.getAnimations();
    for (const animation of animations) {
      try { animation.pause(); animation.currentTime = ${Number(ms)}; } catch (error) {}
    }
    return animations.length;
  })()`);
}

export async function scrollTo(page, y) {
  await page.evaluate(`window.scrollTo(0, ${Number(y)})`);
  await sleep(120);
}

export async function centerOn(page, selector, offset) {
  const top = await page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return rect.top + window.scrollY - (${Number(offset) || 160});
  })()`);
  if (top == null) throw new Error(`selector not found: ${selector}`);
  await scrollTo(page, Math.max(0, Math.round(top)));
  return Math.round(top);
}

export { sleep };
