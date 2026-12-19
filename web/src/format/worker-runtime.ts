export type WorkerFormatter = (code: string, parser: string) => Promise<string>;

export function runFormatWorker(format: WorkerFormatter): void {
  self.onmessage = async (event: MessageEvent) => {
    const data = event.data || {};
    if (typeof data.code !== 'string' || typeof data.parser !== 'string') return;
    try {
      const formatted = await format(data.code, data.parser);
      self.postMessage({ id: data.id, formatted });
    } catch (error) {
      self.postMessage({
        id: data.id,
        error: String((error && (error as Error).message) || error),
      });
    }
  };
}
