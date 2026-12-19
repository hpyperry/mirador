/**
 * One-shot Prettier formatting in a dedicated worker. Returns `null` on
 * timeout, missing worker support or bundle failure; callers keep showing the
 * original source in that case.
 */
const FORMAT_TIMEOUT = 5000;
const SERVER_FORMAT_TIMEOUT = 8000;

const FORMAT_WORKERS: Record<string, string> = {
  core: 'formatworker-core.js',
  java: 'formatworker-java.js',
};

function formatWorkerUrl(workerName: string): string | null {
  const file = FORMAT_WORKERS[workerName] || FORMAT_WORKERS.core;
  const script = document.querySelector<HTMLScriptElement>('script[src*="/_assets/app.js"]');
  if (!script || !file) return null;
  return script.src.replace('/_assets/app.js', `/_assets/${file}`);
}

export function formatInWorker(
  code: string,
  parser: string,
  worker = 'core',
  timeout = FORMAT_TIMEOUT,
): Promise<string | null> {
  return new Promise((resolve) => {
    const url = formatWorkerUrl(worker);
    if (!url || typeof Worker === 'undefined') {
      resolve(null);
      return;
    }
    let workerInstance: Worker;
    try {
      workerInstance = new Worker(url, { type: 'module' });
    } catch {
      resolve(null);
      return;
    }
    let settled = false;
    const finish = (value: string | null): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      workerInstance.terminate();
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(null), timeout);
    workerInstance.onmessage = (event: MessageEvent) => {
      const data = event.data || {};
      if (typeof data.formatted === 'string') finish(data.formatted);
      else finish(null);
    };
    workerInstance.onerror = () => finish(null);
    workerInstance.postMessage({ id: 1, code, parser });
  });
}

export async function formatOnServer(
  code: string,
  provider: string,
  filename: string,
  timeout = SERVER_FORMAT_TIMEOUT,
): Promise<string | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch('/_format?__mirador=format', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ provider, filename, content: code }),
      signal: controller.signal,
    });
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}
