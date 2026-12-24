/**
 * Client-side entry points for the one-shot formatter.
 *
 * Both the worker and the server return a structured result so the source
 * island can show a product-language failure dialog instead of a bare null.
 */
export interface FormatFailureInfo {
  kind: string;
  message: string;
  hint: string;
}

export type FormatAttempt =
  | { ok: true; text: string }
  | { ok: false; failure: FormatFailureInfo };

const WORKER_TIMEOUT: FormatFailureInfo = {
  kind: 'timeout',
  message: '格式化超时，浏览器内的格式化器没有在限定时间内完成。',
  hint: '文件可能过大，或语法较复杂。可以保留原文，或改用保守排版。',
};

const WORKER_UNAVAILABLE: FormatFailureInfo = {
  kind: 'unavailable',
  message: '浏览器内的格式化器无法加载。',
  hint: '可以保留原文，或改用保守排版。',
};

const WORKER_PARSE: FormatFailureInfo = {
  kind: 'parse',
  message: '当前格式化器无法解析这个文件。',
  hint: '文件可能包含语法错误，或使用了当前格式化器不支持的语法。可以改用保守排版，或修正语法后重试。',
};

const SERVER_FAILURE: FormatFailureInfo = {
  kind: 'unknown',
  message: '格式化器没有成功完成。',
  hint: '可以保留原文，或改用保守排版；也可在设置页检查工具配置。',
};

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
): Promise<FormatAttempt> {
  return new Promise((resolve) => {
    const url = formatWorkerUrl(worker);
    if (!url || typeof Worker === 'undefined') {
      resolve({ ok: false, failure: WORKER_UNAVAILABLE });
      return;
    }
    let workerInstance: Worker;
    try {
      workerInstance = new Worker(url, { type: 'module' });
    } catch {
      resolve({ ok: false, failure: WORKER_UNAVAILABLE });
      return;
    }
    let settled = false;
    const finish = (result: FormatAttempt): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      workerInstance.terminate();
      resolve(result);
    };
    const timer = window.setTimeout(
      () => finish({ ok: false, failure: WORKER_TIMEOUT }),
      timeout,
    );
    workerInstance.onmessage = (event: MessageEvent) => {
      const data = event.data || {};
      if (typeof data.formatted === 'string') {
        finish({ ok: true, text: data.formatted });
      } else {
        finish({ ok: false, failure: WORKER_PARSE });
      }
    };
    workerInstance.onerror = () => finish({ ok: false, failure: WORKER_PARSE });
    workerInstance.postMessage({ id: 1, code, parser });
  });
}

function parseFailurePayload(raw: string): FormatFailureInfo {
  try {
    const payload = JSON.parse(raw) as Partial<FormatFailureInfo>;
    if (
      typeof payload.kind === 'string' &&
      typeof payload.message === 'string' &&
      typeof payload.hint === 'string'
    ) {
      return { kind: payload.kind, message: payload.message, hint: payload.hint };
    }
  } catch {
    // Older servers return plain text; never surface it as product copy.
  }
  return SERVER_FAILURE;
}

export async function formatOnServer(
  code: string,
  provider: string,
  filename: string,
  timeout = SERVER_FORMAT_TIMEOUT,
): Promise<FormatAttempt> {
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
    if (response.ok) return { ok: true, text: await response.text() };
    return { ok: false, failure: parseFailurePayload(await response.text()) };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return { ok: false, failure: WORKER_TIMEOUT };
    }
    return {
      ok: false,
      failure: {
        kind: 'unavailable',
        message: '无法连接本机的格式化服务。',
        hint: '可以保留原文，或改用保守排版；也可稍后重试。',
      },
    };
  } finally {
    window.clearTimeout(timer);
  }
}
