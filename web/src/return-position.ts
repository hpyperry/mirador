/**
 * Cross-page return target for directory navigation, kept in sessionStorage so
 * the breadcrumb URL stays clean.
 *
 * One record is kept per source directory pathname (real directory or archive
 * virtual directory). A directory page consumes only the record for its own
 * pathname, so a pending record for the real directory survives while the
 * archive virtual directory it navigated into is shown — returning through
 * browser history or the breadcrumb still restores the scroll position and
 * highlights the archive row. `file` names the clicked row (file, folder or
 * archive); `y` is the scroll offset to restore.
 */
export interface ReturnTarget {
  dir: string;
  at: number;
  y?: number;
  file?: string;
}

const STORAGE_KEY = 'mirador:dir-return';
// 进入压缩包或包内文件后可能读上一阵再返回，来源记录保留 10 分钟；每次进入
// 目标目录都会消费对应记录，未返回的旧记录在读取/写入时按 TTL 清理。
const TTL = 10 * 60_000;
const MAX_RECORDS = 24;

function isReturnTarget(value: unknown): value is ReturnTarget {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.dir === 'string' &&
    typeof record.at === 'number' &&
    (record.y === undefined || typeof record.y === 'number') &&
    (record.file === undefined || typeof record.file === 'string')
  );
}

function readTargets(): ReturnTarget[] {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(STORAGE_KEY);
  } catch {
    return [];
  }
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    // 旧版本在同一 key 下只存单个对象；兼容读取，下一次写入即转为数组。
    if (isReturnTarget(parsed)) return [parsed];
    return Array.isArray(parsed) ? parsed.filter(isReturnTarget) : [];
  } catch {
    return [];
  }
}

function writeTargets(targets: ReturnTarget[]): void {
  try {
    if (targets.length === 0) sessionStorage.removeItem(STORAGE_KEY);
    else sessionStorage.setItem(STORAGE_KEY, JSON.stringify(targets));
  } catch {
    /* storage may be unavailable */
  }
}

function freshTargets(now: number): ReturnTarget[] {
  return readTargets().filter((target) => now - target.at <= TTL);
}

export function saveReturnTarget(target: Omit<ReturnTarget, 'at'>): void {
  const now = Date.now();
  const targets = freshTargets(now).filter((entry) => entry.dir !== target.dir);
  targets.push({ ...target, at: now });
  writeTargets(targets.slice(-MAX_RECORDS));
}

/**
 * Consume only the record saved for `dir`, leaving records for other
 * directories untouched so returning to a real directory is not lost while an
 * archive virtual directory is visited in between. Real and virtual
 * directories are separate pathnames and never consume each other's record.
 */
export function takeReturnTarget(dir: string): ReturnTarget | null {
  const now = Date.now();
  const targets = freshTargets(now);
  const index = targets.findIndex((entry) => entry.dir === dir);
  if (index < 0) {
    writeTargets(targets);
    return null;
  }
  const [target] = targets.splice(index, 1);
  writeTargets(targets);
  return target ?? null;
}

export function isFreshTarget(target: ReturnTarget): boolean {
  return Date.now() - target.at <= TTL;
}
