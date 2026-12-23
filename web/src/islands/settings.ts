/**
 * Standalone settings page opened from a one-time CLI link. Navigating away
 * or closing the page invalidates the server-side session. Reloading the page
 * keeps the session, and session expiry/restart replaces the form with a
 * clear locked message instead of silently dropping edits into a 404.
 */
import { copyWithFeedback } from '../copy-feedback';
import { showToast } from '../utils';
import { enableHelpTips } from '../help-tip';
import { mountSettingsHelp } from './settings-help';

const SIZE_FIELD_LABELS: Record<string, string> = {
  max_preview: '预览上限',
  export_max_bytes: '导出资源上限',
  archive_max_bytes: '压缩包最大体积',
  archive_max_extracted_bytes: '压缩包解压后总量上限',
  archive_max_entry_bytes: '压缩包单条目大小上限',
  archive_cache_bytes: '压缩包解压缓存上限',
  folder_zip_max_bytes: '文件夹打包临时 zip 上限',
  format_max_upload_bytes: '格式化器上传上限',
  format_max_output_bytes: '格式化输出上限',
};
const SIZE_FIELD_NAMES = Object.keys(SIZE_FIELD_LABELS);
const ZERO_ALLOWED_SIZE_FIELDS = new Set(['max_preview', 'export_max_bytes']);
const POSITIVE_INTEGER_FIELDS: Record<string, { label: string; max?: number }> = {
  archive_max_entries: { label: '压缩包最多条目数' },
  search_scan_files: { label: '搜索单批最多扫描文件数' },
  search_scan_time_ms: { label: '搜索单批扫描时间上限' },
  search_max_groups: { label: '搜索结果最多组数' },
  search_max_hits: { label: '搜索结果最多条数' },
  search_hits_per_file: { label: '搜索单文件最多条数' },
  format_max_concurrency: { label: '格式化并发数', max: 16 },
};

type SettingsFieldElement = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
type SaveErrorPayload = {
  ok?: boolean;
  error?: string;
  field?: string | null;
  dialog?: string;
  action?: string;
  redirect?: string;
};

type NavigationLike = {
  addEventListener?: (
    type: string,
    listener: (event: { navigationType?: string }) => void,
  ) => void;
};

function showSessionEnded(message: string): void {
  const main = document.querySelector('.settings-standalone-main');
  if (!main) return;
  const card = document.createElement('div');
  card.className = 'content-card settings-standalone-card';
  const head = document.createElement('header');
  head.className = 'settings-standalone-head';
  const title = document.createElement('h1');
  title.textContent = '设置';
  head.appendChild(title);
  const notice = document.createElement('p');
  notice.className = 'settings-ended-message';
  notice.setAttribute('role', 'alert');
  notice.textContent = message;
  card.append(head, notice);
  main.replaceChildren(card);
}

export function mountSettings(): void {
  const page = document.getElementById('settings-page');
  if (!page) return;
  enableHelpTips(page);
  mountSettingsHelp(page);
  const lockUrl = '/settings/lock?__mirador=settings';
  let keepUnlocked = false;
  let skipLockOnUnload = false;
  const lock = (): void => {
    if (keepUnlocked || skipLockOnUnload) return;
    keepUnlocked = true;
    try {
      if (!navigator.sendBeacon || !navigator.sendBeacon(lockUrl)) {
        void fetch(lockUrl, { method: 'POST', credentials: 'same-origin', keepalive: true });
      }
    } catch {
      void fetch(lockUrl, { method: 'POST', credentials: 'same-origin', keepalive: true });
    }
  };
  const navigation = (window as Window & { navigation?: NavigationLike }).navigation;
  navigation?.addEventListener?.('navigate', (event) => {
    if (event.navigationType === 'reload') skipLockOnUnload = true;
  });
  const form = page.querySelector<HTMLFormElement>('form.settings-form');
  const profileDialog = document.getElementById('settings-profile-dialog') as HTMLDialogElement | null;
  const profileDialogForm = document.getElementById('settings-profile-form');
  const profileInput = document.getElementById('settings-profile-input') as HTMLInputElement | null;
  const profileError = document.getElementById('settings-profile-error');
  const profileConfirm = document.getElementById('settings-profile-confirm') as HTMLButtonElement | null;
  const profileCancel = document.getElementById('settings-profile-cancel');
  const confirmDialog = document.getElementById('settings-confirm-dialog') as HTMLDialogElement | null;
  const confirmDialogForm = document.getElementById('settings-confirm-form');
  const confirmChangesList = document.getElementById('settings-confirm-changes-list');
  const confirmDesc = document.getElementById('settings-confirm-desc');
  const baselineInput = document.getElementById('settings-profile-baseline') as HTMLInputElement | null;
  let baselineValues: Record<string, string> = {};
  try {
    const parsed = JSON.parse(baselineInput?.value || '{}') as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      baselineValues = parsed as Record<string, string>;
    }
  } catch {
    baselineValues = {};
  }
  const confirmCancel = document.getElementById('settings-confirm-cancel');
  const confirmConfirm = document.getElementById('settings-confirm-confirm') as HTMLButtonElement | null;
  const confirmError = document.getElementById('settings-confirm-error');
  const confirmErrorArea = document.getElementById('settings-confirm-error-area');
  const confirmGoto = document.getElementById('settings-confirm-goto') as HTMLButtonElement | null;
  const profileErrorArea = document.getElementById('settings-profile-error-area');
  const profileGoto = document.getElementById('settings-profile-goto') as HTMLButtonElement | null;
  let pendingSubmitter: HTMLButtonElement | null = null;
  let profileConfirmed = false;
  let saving = false;
  let confirmFieldTarget: SettingsFieldElement | null = null;
  let profileFieldTarget: SettingsFieldElement | null = null;

  type FieldState = { value: string; checked?: boolean };
  const ignoredFieldNames = new Set([
    'csrf',
    'action',
    'profile_name',
    'plugins_revision',
    'plugins_form',
    'format_paths_form',
    ...SIZE_FIELD_NAMES.map((name) => `${name}_value`),
    ...SIZE_FIELD_NAMES.map((name) => `${name}_unit`),
  ]);
  function editableFields(): Array<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement> {
    if (!form) return [];
    const elements = Array.from(form.elements);
    const fields: Array<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement> = [];
    for (const element of elements) {
      if (
        !(
          element instanceof HTMLInputElement ||
          element instanceof HTMLSelectElement ||
          element instanceof HTMLTextAreaElement
        )
      ) {
        continue;
      }
      if (!element.name || ignoredFieldNames.has(element.name)) continue;
      if (element instanceof HTMLInputElement && element.type === 'file') continue;
      fields.push(element);
    }
    return fields;
  }
  function fieldState(element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): FieldState {
    if (element instanceof HTMLInputElement && element.type === 'checkbox') {
      return { value: '', checked: element.checked };
    }
    return { value: element.value };
  }
  function formatSizeDisplay(raw: string): string {
    const text = raw.trim();
    if (text === '0') return '0（不限制）';
    const match = /^(\d+)([KkMmGg])?$/.exec(text);
    if (!match) return text;
    const number = match[1];
    const unit = match[2]?.toUpperCase();
    if (!unit) return `${number} 字节`;
    const labels: Record<string, string> = { K: 'KB', M: 'MB', G: 'GB' };
    return `${number} ${labels[unit] ?? unit}`;
  }
  function fieldDisplay(
    element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
    state: FieldState,
  ): string {
    if (element instanceof HTMLInputElement && element.type === 'checkbox') {
      return state.checked ? '开启' : '关闭';
    }
    if (element instanceof HTMLSelectElement) {
      const option = Array.from(element.options).find((candidate) => candidate.value === state.value);
      const text = option?.textContent?.trim();
      if (text) return text;
    }
    if (SIZE_FIELD_NAMES.includes(element.name)) {
      return formatSizeDisplay(state.value);
    }
    return state.value === '' ? '（空）' : state.value;
  }
  function fieldLabel(element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): string {
    const explicit = element.dataset.label?.trim();
    if (explicit) return explicit;
    const card = element.closest<HTMLElement>('.plugin-card');
    if (card) {
      const name = card.querySelector<HTMLElement>('.plugin-name')?.textContent?.trim();
      if (name) {
        return element.name.startsWith('formatter_path_') ? `${name} 路径` : name;
      }
    }
    const label = element.closest<HTMLElement>('label, .settings-field');
    const span = label?.querySelector<HTMLElement>('span');
    if (span) {
      const clone = span.cloneNode(true) as HTMLElement;
      clone
        .querySelectorAll('.settings-override-mark, .field-help-trigger')
        .forEach((node) => node.remove());
      const text = clone.textContent?.trim();
      if (text) return text;
    }
    return element.name;
  }
  const initialFields = new Map<string, FieldState>();
  for (const element of editableFields()) {
    initialFields.set(element.name, fieldState(element));
  }
  type FieldEdit = {
    element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    label: string;
    before: string;
    after: string;
  };
  function collectFieldEdits(): FieldEdit[] {
    const edits: FieldEdit[] = [];
    for (const element of editableFields()) {
      const initial = initialFields.get(element.name);
      if (!initial) continue;
      const now = fieldState(element);
      if (initial.value === now.value && initial.checked === now.checked) continue;
      edits.push({
        element,
        label: fieldLabel(element),
        before: fieldDisplay(element, initial),
        after: fieldDisplay(element, now),
      });
    }
    return edits;
  }
  type FinalChange = { label: string; value: string; section: string };
  function fieldSection(element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): string {
    const group = element.closest<HTMLDetailsElement>('details.settings-group');
    const title = group?.querySelector<HTMLElement>('.settings-summary-title')?.textContent?.trim();
    return title || '其他';
  }
  function collectFinalChanges(): FinalChange[] {
    const changes: FinalChange[] = [];
    for (const element of editableFields()) {
      const initial = initialFields.get(element.name);
      if (!initial) continue;
      let baseline = initial;
      if (Object.prototype.hasOwnProperty.call(baselineValues, element.name)) {
        const raw = String(baselineValues[element.name] ?? '');
        baseline =
          element instanceof HTMLInputElement && element.type === 'checkbox'
            ? { value: '', checked: raw === 'true' }
            : { value: raw };
      }
      const now = fieldState(element);
      if (baseline.value === now.value && baseline.checked === now.checked) continue;
      changes.push({
        label: fieldLabel(element),
        value: fieldDisplay(element, now),
        section: fieldSection(element),
      });
    }
    return changes;
  }
  const summarySections = Array.from(
    document.querySelectorAll<HTMLDetailsElement>('details.settings-group'),
  );
  function updateSummaryFlags(): void {
    const edits = collectFieldEdits();
    for (const section of summarySections) {
      const slot = section.querySelector<HTMLElement>('[data-summary-flags]');
      if (!slot) continue;
      slot.replaceChildren();
      const editCount = edits.filter(
        (edit) => edit.element.closest<HTMLElement>('details.settings-group') === section,
      ).length;
      const overrideCount = section.querySelectorAll('[data-override-field]').length;
      if (editCount > 0) {
        const flag = document.createElement('span');
        flag.className = 'settings-summary-flag is-dirty';
        flag.textContent = `已修改 ${editCount} 项`;
        slot.appendChild(flag);
      }
      if (overrideCount > 0) {
        const flag = document.createElement('span');
        flag.className = 'settings-summary-flag is-override';
        flag.textContent = `命令行覆盖 ${overrideCount} 项`;
        slot.appendChild(flag);
      }
    }
  }
  function sizeFieldElements(name: string) {
    const valueInput = form?.querySelector<HTMLInputElement>(`input[name="${name}_value"]`) ?? null;
    const unitSelect = form?.querySelector<HTMLSelectElement>(`select[name="${name}_unit"]`) ?? null;
    const hiddenInput = form?.querySelector<HTMLInputElement>(`input[name="${name}"]`) ?? null;
    return { valueInput, unitSelect, hiddenInput };
  }
  function combineSizeValue(name: string): string {
    const { valueInput, unitSelect } = sizeFieldElements(name);
    const number = valueInput?.value.trim() ?? '';
    const unit = unitSelect?.value || 'B';
    if (number === '0') return '0';
    return unit === 'B' ? number : `${number}${unit}`;
  }
  function syncSizeInputs(): void {
    for (const name of SIZE_FIELD_NAMES) {
      const { hiddenInput } = sizeFieldElements(name);
      if (hiddenInput) hiddenInput.value = combineSizeValue(name);
    }
  }
  function setFieldError(
    element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
    message: string,
  ): void {
    element.setAttribute('aria-invalid', message ? 'true' : 'false');
    const errorId = `settings-error-${element.name}`;
    let errorEl = document.getElementById(errorId) as HTMLElement | null;
    if (!message) {
      if (errorEl) {
        errorEl.textContent = '';
        errorEl.hidden = true;
      }
      return;
    }
    if (!errorEl) {
      errorEl = document.createElement('span');
      errorEl.id = errorId;
      errorEl.className = 'settings-field-error';
      errorEl.setAttribute('role', 'alert');
      const field = element.closest<HTMLElement>('.settings-field');
      const check = element.closest<HTMLElement>('.settings-check');
      if (field) field.appendChild(errorEl);
      else if (check) check.insertAdjacentElement('afterend', errorEl);
      else element.insertAdjacentElement('afterend', errorEl);
    }
    errorEl.textContent = message;
    errorEl.hidden = false;
  }
  function validateSizeField(name: string): string {
    const { valueInput, unitSelect } = sizeFieldElements(name);
    if (!valueInput) return '';
    const label = SIZE_FIELD_LABELS[name] || name;
    const number = valueInput.value.trim();
    if (!number) return `${label}不能为空`;
    if (!/^[0-9]+$/.test(number)) {
      return `${label}${ZERO_ALLOWED_SIZE_FIELDS.has(name) ? '必须是 0 或正整数' : '必须是正整数'}`;
    }
    const unit = unitSelect?.value || 'B';
    if (!['B', 'K', 'M', 'G'].includes(unit)) return `${label}单位无效`;
    if (number === '0') {
      return ZERO_ALLOWED_SIZE_FIELDS.has(name) ? '' : `${label}必须大于 0（0 不表示不限制）`;
    }
    const multiplier = unit === 'B' ? 1n : unit === 'K' ? 1024n : unit === 'M' ? 1048576n : 1073741824n;
    try {
      if (BigInt(number) * multiplier > 18446744073709551615n) return `${label}数值过大`;
    } catch {
      return `${label}必须是 0 或正整数`;
    }
    return '';
  }
  function validateFieldElement(
    element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  ): string {
    const name = element.name;
    const value = element.value.trim();
    const isAbsPath = (raw: string): boolean => /^(\/|[A-Za-z]:[\\/])/.test(raw);
    if (name === 'host') {
      if (!value) return '监听地址不能为空';
      if (/\s/.test(value)) return '监听地址不能包含空白字符';
      return '';
    }
    if (name === 'port' || name === 'port_tries' || name === 'html_port' || name === 'settings_port') {
      const labels: Record<string, string> = {
        port: '监听端口',
        port_tries: '端口回退次数',
        html_port: 'HTML 第二 origin 端口',
        settings_port: '设置页端口',
      };
      const label = labels[name];
      const required = name === 'port' || name === 'port_tries';
      if (!value) return required ? `${label}不能为空` : '';
      if (!/^[0-9]+$/.test(value)) return `${label}必须是 0–65535 的整数`;
      const number = Number(value);
      if (!Number.isSafeInteger(number) || number < 0 || number > 65535) {
        return `${label}必须是 0–65535 的整数`;
      }
      return '';
    }
    const sizeBase = name.endsWith('_value') ? name.slice(0, -'_value'.length) : '';
    if (sizeBase && SIZE_FIELD_NAMES.includes(sizeBase)) return validateSizeField(sizeBase);
    const integerSpec = POSITIVE_INTEGER_FIELDS[name];
    if (integerSpec) {
      if (!value) return `${integerSpec.label}不能为空`;
      if (!/^[0-9]+$/.test(value)) return `${integerSpec.label}必须是正整数`;
      const number = Number(value);
      if (!Number.isSafeInteger(number)) return `${integerSpec.label}数值过大`;
      if (number < 1 || (integerSpec.max !== undefined && number > integerSpec.max)) {
        return integerSpec.max !== undefined
          ? `${integerSpec.label}必须在 1–${integerSpec.max} 之间`
          : `${integerSpec.label}必须大于 0`;
      }
      return '';
    }
    if (name === 'export_max_pages' || name === 'export_max_depth') {
      const label = name === 'export_max_pages' ? '导出最大页数' : '导出最大深度';
      if (!value) return `${label}不能为空`;
      if (!/^[0-9]+$/.test(value) || Number(value) > 4294967295) {
        return `${label}必须是非负整数`;
      }
      return '';
    }
    if (name === 'archive_max_depth') {
      if (!value) return '压缩包最大嵌套深度不能为空';
      if (!/^[0-9]+$/.test(value) || Number(value) < 1 || Number(value) > 5) {
        return '压缩包最大嵌套深度必须是 1–5 的整数';
      }
      return '';
    }
    if (name === 'tls_cert_path' || name === 'tls_key_path') {
      if (value && !isAbsPath(value)) return 'TLS 路径必须是服务器上的绝对路径';
      return '';
    }
    if (name.startsWith('formatter_path_') && value && !isAbsPath(value)) {
      return '格式化器路径必须是服务器上的绝对路径';
    }
    return '';
  }
  function sizeBaseName(element: Element): string {
    const name = (element as HTMLInputElement | HTMLSelectElement).name || '';
    for (const suffix of ['_value', '_unit']) {
      if (name.endsWith(suffix)) {
        const base = name.slice(0, -suffix.length);
        if (SIZE_FIELD_NAMES.includes(base)) return base;
      }
    }
    return '';
  }
  function sizeInputFor(element: Element): HTMLInputElement | null {
    const base = sizeBaseName(element);
    return base ? sizeFieldElements(base).valueInput : null;
  }
  function validationElements(): Array<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement> {
    const fields = editableFields().filter(
      (element) => !(element instanceof HTMLInputElement && element.type === 'hidden'),
    );
    for (const name of SIZE_FIELD_NAMES) {
      const { valueInput } = sizeFieldElements(name);
      if (valueInput) fields.push(valueInput);
    }
    return fields;
  }
  function revealField(element: HTMLElement): void {
    let details = element.closest<HTMLDetailsElement>('details');
    while (details) {
      details.open = true;
      details = details.parentElement?.closest<HTMLDetailsElement>('details') ?? null;
    }
    element.scrollIntoView({ block: 'center' });
  }
  function validateAll(showErrors = true): string {
    let firstInvalid: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null = null;
    let firstMessage = '';
    for (const element of validationElements()) {
      const message = validateFieldElement(element);
      if (showErrors) setFieldError(element, message);
      if (message && !firstInvalid) {
        firstInvalid = element;
        firstMessage = message;
      }
    }
    const portInput = form?.querySelector<HTMLInputElement>('input[name="port"]') ?? null;
    const htmlPortInput = form?.querySelector<HTMLInputElement>('input[name="html_port"]') ?? null;
    const settingsPortInput = form?.querySelector<HTMLInputElement>('input[name="settings_port"]') ?? null;
    const numeric = (input: HTMLInputElement | null): number | null => {
      if (!input) return null;
      const raw = input.value.trim();
      if (!/^[0-9]+$/.test(raw)) return null;
      const parsed = Number(raw);
      return parsed >= 0 && parsed <= 65535 ? parsed : null;
    };
    const port = numeric(portInput);
    const htmlPort = numeric(htmlPortInput);
    const settingsPort = numeric(settingsPortInput);
    if (port !== null && htmlPort !== null && htmlPort === port && htmlPortInput) {
      const message = 'HTML 第二 origin 端口不能与监听端口相同';
      if (showErrors) setFieldError(htmlPortInput, message);
      if (!firstInvalid) { firstInvalid = htmlPortInput; firstMessage = message; }
    }
    if (port !== null && settingsPort !== null && settingsPort === port && settingsPortInput) {
      const message = '设置页端口不能与监听端口相同';
      if (showErrors) setFieldError(settingsPortInput, message);
      if (!firstInvalid) { firstInvalid = settingsPortInput; firstMessage = message; }
    }
    if (htmlPort !== null && settingsPort !== null && htmlPort === settingsPort && settingsPortInput) {
      const message = '设置页端口不能与 HTML 第二 origin 端口相同';
      if (showErrors) setFieldError(settingsPortInput, message);
      if (!firstInvalid) { firstInvalid = settingsPortInput; firstMessage = message; }
    }
    if (firstInvalid) {
      if (showErrors) {
        revealField(firstInvalid);
        firstInvalid.focus();
      }
      return firstMessage || '请检查表单填写';
    }
    return '';
  }
  function syncTlsClearState(): void {
    const clear = form?.querySelector<HTMLInputElement>('input[name="tls_clear"]') ?? null;
    if (!clear) return;
    for (const name of ['tls_cert_path', 'tls_key_path', 'tls_cert_file', 'tls_key_file']) {
      const input = form?.querySelector<HTMLInputElement>(`input[name="${name}"]`);
      if (!input) continue;
      input.disabled = clear.checked;
      input.closest<HTMLElement>('.path-picker')?.classList.toggle('is-disabled', clear.checked);
    }
  }
  form?.querySelector<HTMLInputElement>('input[name="tls_clear"]')?.addEventListener('change', syncTlsClearState);
  syncTlsClearState();
  updateSummaryFlags();
  form?.addEventListener('input', (event) => {
    syncSizeInputs();
    updateSummaryFlags();
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement)) return;
    if (target.type === 'hidden' || target.type === 'file') return;
    if (target.getAttribute('aria-invalid') === 'true') {
      const sizeInput = sizeInputFor(target);
      const element = sizeInput ?? target;
      const sizeBase = sizeBaseName(target);
      setFieldError(element, sizeBase ? validateSizeField(sizeBase) : validateFieldElement(target));
    }
  });
  form?.addEventListener('change', (event) => {
    syncSizeInputs();
    updateSummaryFlags();
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement)) return;
    if (target.type === 'hidden' || target.type === 'file' || target.type === 'checkbox') return;
    const sizeInput = sizeInputFor(target);
    const element = sizeInput ?? target;
    const sizeBase = sizeBaseName(target);
    setFieldError(element, sizeBase ? validateSizeField(sizeBase) : validateFieldElement(target));
  });
  form?.addEventListener('focusout', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement)) return;
    if (target.type === 'hidden' || target.type === 'file' || target.type === 'checkbox') return;
    const sizeInput = sizeInputFor(target);
    const element = sizeInput ?? target;
    const sizeBase = sizeBaseName(target);
    setFieldError(element, sizeBase ? validateSizeField(sizeBase) : validateFieldElement(target));
  });

  function fieldElementForName(name: string): SettingsFieldElement | null {
    if (!name) return null;
    if (name === 'profile_name') return profileInput;
    if (!form) return null;
    const base = name.endsWith('_value') ? name.slice(0, -'_value'.length) : '';
    let fallback: SettingsFieldElement | null = null;
    for (const element of Array.from(form.elements)) {
      if (
        !(
          element instanceof HTMLInputElement ||
          element instanceof HTMLSelectElement ||
          element instanceof HTMLTextAreaElement
        )
      ) {
        continue;
      }
      if (element.name === name) return element;
      if (base && element.name === base) fallback = element;
    }
    return fallback;
  }
  function revealFieldGroup(field: SettingsFieldElement): void {
    let details = field.closest<HTMLDetailsElement>('details');
    while (details) {
      details.open = true;
      details = details.parentElement?.closest<HTMLDetailsElement>('details') ?? null;
    }
  }
  function applyServerFieldError(fieldName: string, message: string): SettingsFieldElement | null {
    const field = fieldElementForName(fieldName);
    if (!field || field === profileInput) return field;
    setFieldError(field, message);
    revealFieldGroup(field);
    return field;
  }
  function setGotoButton(
    button: HTMLButtonElement | null,
    target: SettingsFieldElement | null,
    message: string,
  ): void {
    if (!button) return;
    const usable = Boolean(message && target && target !== profileInput);
    button.hidden = !usable;
    if (!usable || !target) {
      button.textContent = '';
      return;
    }
    button.textContent = `定位到「${fieldLabel(target)}」`;
  }
  function showConfirmError(message: string, field: SettingsFieldElement | null = null): void {
    if (!confirmError) return;
    confirmError.textContent = message;
    confirmError.hidden = !message;
    confirmFieldTarget = message ? field : null;
    if (confirmErrorArea) confirmErrorArea.hidden = !message;
    setGotoButton(confirmGoto, confirmFieldTarget, message);
  }
  function showPageError(message: string): void {
    if (!form || !message) return;
    let banner = document.getElementById('settings-inline-error');
    if (!banner) {
      banner = document.createElement('p');
      banner.id = 'settings-inline-error';
      banner.className = 'source-note source-notice settings-error';
      banner.setAttribute('role', 'alert');
      form.prepend(banner);
    }
    banner.textContent = message;
    banner.hidden = false;
    banner.scrollIntoView({ block: 'center' });
  }
  function clearPageError(): void {
    const banner = document.getElementById('settings-inline-error');
    if (!banner) return;
    banner.textContent = '';
    banner.hidden = true;
  }
  function handleServerError(payload: SaveErrorPayload): void {
    const message = (payload.error || '').trim() || '保存设置失败，请检查设置后重试';
    const field = applyServerFieldError(payload.field || '', message);
    const fieldForDialog = field === profileInput ? null : field;
    if (payload.dialog === 'profile' && profileDialog) {
      if (confirmDialog?.open) confirmDialog.close();
      showConfirmError('');
      profileConfirmed = false;
      if (profileConfirm) {
        profileConfirm.textContent =
          pendingSubmitter?.value === 'restart' ? '创建并重启' : '创建并保存';
      }
      showProfileError(message, fieldForDialog);
      if (typeof profileDialog.showModal === 'function') {
        if (!profileDialog.open) profileDialog.showModal();
      } else {
        profileDialog.setAttribute('open', '');
      }
      window.setTimeout(() => {
        profileInput?.focus();
        if (field === profileInput) profileInput?.select();
      }, 0);
      return;
    }
    if (profileDialog?.open) {
      showProfileError(message, fieldForDialog);
      if (!field || field === profileInput) {
        profileInput?.focus();
        if (field === profileInput) profileInput?.select();
      } else {
        profileConfirm?.focus();
      }
      return;
    }
    if (confirmDialog?.open) {
      showConfirmError(message, fieldForDialog);
      confirmConfirm?.focus();
      return;
    }
    showPageError(message);
  }
  function appendDisplayValue(container: HTMLElement, value: string): void {
    if (!/[\\/]/.test(value) || value.length < 24) {
      container.textContent = value;
      return;
    }
    let start = 0;
    for (let index = 0; index < value.length; index += 1) {
      const char = value[index];
      if (char !== '/' && char !== '\\') continue;
      container.appendChild(document.createTextNode(value.slice(start, index + 1)));
      container.appendChild(document.createElement('wbr'));
      start = index + 1;
    }
    if (start < value.length) container.appendChild(document.createTextNode(value.slice(start)));
  }
  function renderConfirmChanges(changes: FinalChange[]): void {
    if (!confirmChangesList) return;
    confirmChangesList.replaceChildren();
    if (confirmDesc) {
      confirmDesc.textContent =
        changes.length > 0
          ? `共 ${changes.length} 项配置将写入 Profile，确认后立即保存。`
          : '确认后立即写入 Profile。';
    }
    const groups = new Map<string, FinalChange[]>();
    for (const change of changes) {
      const group = groups.get(change.section);
      if (group) group.push(change);
      else groups.set(change.section, [change]);
    }
    for (const [section, groupChanges] of groups) {
      const group = document.createElement('section');
      group.className = 'settings-confirm-group';
      const head = document.createElement('div');
      head.className = 'settings-confirm-group-head';
      const title = document.createElement('h3');
      title.className = 'settings-confirm-group-title';
      title.textContent = section;
      const count = document.createElement('span');
      count.className = 'settings-confirm-group-count';
      count.textContent = `${groupChanges.length} 项`;
      head.append(title, count);
      const list = document.createElement('ul');
      list.className = 'settings-confirm-items';
      for (const change of groupChanges) {
        const item = document.createElement('li');
        item.className = 'settings-confirm-item';
        const label = document.createElement('span');
        label.className = 'settings-confirm-field';
        label.textContent = change.label;
        const value = document.createElement('span');
        value.className = 'settings-confirm-value';
        if (/[\\/]/.test(change.value) && change.value.length >= 24) value.classList.add('is-path');
        appendDisplayValue(value, change.value);
        item.append(label, value);
        list.appendChild(item);
      }
      group.append(head, list);
      confirmChangesList.appendChild(group);
    }
  }
  function openConfirmDialog(submitter: HTMLButtonElement | null, changes: FinalChange[]): void {
    if (!confirmDialog) return;
    pendingSubmitter = submitter;
    clearPageError();
    showConfirmError('');
    if (confirmConfirm) {
      confirmConfirm.textContent = submitter?.value === 'restart' ? '确认保存并重启' : '确认保存';
    }
    renderConfirmChanges(changes);
    if (typeof confirmDialog.showModal === 'function') {
      if (!confirmDialog.open) confirmDialog.showModal();
    } else {
      confirmDialog.setAttribute('open', '');
    }
  }
  function closeConfirmDialog(): void {
    if (saving) return;
    pendingSubmitter = null;
    showConfirmError('');
    if (confirmDialog?.open) confirmDialog.close();
  }
  function firstInvalidField(): SettingsFieldElement | null {
    return (
      validationElements().find((element) => element.getAttribute('aria-invalid') === 'true') ??
      null
    );
  }
  function confirmChanges(): void {
    if (!form || saving) return;
    const validationMessage = validateAll();
    if (validationMessage) {
      const invalid = firstInvalidField();
      if (confirmDialog?.open) {
        showConfirmError(validationMessage, invalid);
        confirmConfirm?.focus();
      }
      return;
    }
    void submitSettings('confirm');
  }

  type SaveOutcome =
    | { ok: true; redirect: string }
    | { ok: false; payload: SaveErrorPayload };
  async function submitSettings(origin: 'confirm' | 'profile'): Promise<void> {
    if (!form || saving) return;
    const action = pendingSubmitter?.value === 'restart' ? 'restart' : 'save';
    const data = new FormData(form);
    data.set('action', action);
    saving = true;
    keepUnlocked = true;
    clearPageError();
    const dialog = origin === 'confirm' ? confirmDialog : profileDialog;
    const button = origin === 'confirm' ? confirmConfirm : profileConfirm;
    const cancelButton = origin === 'confirm' ? confirmCancel : profileCancel;
    const gotoButton = origin === 'confirm' ? confirmGoto : profileGoto;
    dialog?.setAttribute('aria-busy', 'true');
    if (button) button.disabled = true;
    if (cancelButton instanceof HTMLButtonElement) cancelButton.disabled = true;
    if (gotoButton) gotoButton.disabled = true;
    let outcome: SaveOutcome | null = null;
    try {
      const response = await fetch('/settings?__mirador=settings', {
        method: 'POST',
        body: data,
        headers: { accept: 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
      });
      let payload: SaveErrorPayload | null = null;
      try {
        payload = (await response.json()) as SaveErrorPayload;
      } catch {
        payload = null;
      }
      if (response.ok && payload?.ok === true) {
        const redirect =
          typeof payload.redirect === 'string' && payload.redirect.startsWith('/')
            ? payload.redirect
            : '/settings?__mirador=settings';
        outcome = { ok: true, redirect };
      } else if (payload && typeof payload.error === 'string' && payload.error) {
        outcome = { ok: false, payload };
      } else {
        const fallback =
          response.status === 404
            ? '设置会话已失效或服务已重启，请重新运行 mirador settings-link 生成新链接后重试。'
            : `保存设置失败（HTTP ${response.status}），请重试。`;
        outcome = { ok: false, payload: { ok: false, error: fallback, dialog: 'confirm' } };
      }
    } catch {
      outcome = {
        ok: false,
        payload: {
          ok: false,
          error: '无法连接设置服务，请检查服务是否仍在运行后重试。',
          dialog: 'confirm',
        },
      };
    } finally {
      saving = false;
      dialog?.removeAttribute('aria-busy');
      if (button) button.disabled = false;
      if (cancelButton instanceof HTMLButtonElement) cancelButton.disabled = false;
      if (gotoButton) gotoButton.disabled = false;
    }
    if (!outcome) return;
    if (outcome.ok) {
      window.location.assign(outcome.redirect);
      return;
    }
    handleServerError(outcome.payload);
  }

  function profileNameError(raw: string): string {
    const name = raw.trim();
    if (!name) return '请填写 profile 名称';
    if (name.length > 64) return 'profile 名称不能超过 64 个字符';
    if (name === '.' || name === '..' || name.endsWith('.')) {
      return "profile 名称不能是 '.' 或 '..'，也不能以 '.' 结尾";
    }
    if (!/^[A-Za-z0-9._-]+$/.test(name)) {
      return "profile 名称只能包含字母、数字、'-'、'_'、'.'";
    }
    const upper = name.toUpperCase();
    if (['CON', 'PRN', 'AUX', 'NUL'].includes(upper) || /^(COM|LPT)[1-9]$/.test(upper)) {
      return `profile 名称不能使用系统保留名：${name}`;
    }
    return '';
  }

  function showProfileError(message: string, field: SettingsFieldElement | null = null): void {
    if (!profileError) return;
    profileError.textContent = message;
    profileError.hidden = !message;
    profileFieldTarget = message ? field : null;
    if (profileErrorArea) profileErrorArea.hidden = !message;
    setGotoButton(profileGoto, profileFieldTarget, message);
  }

  function closeProfileDialog(): void {
    if (saving) return;
    pendingSubmitter = null;
    profileConfirmed = false;
    showProfileError('');
    if (profileDialog?.open) profileDialog.close();
  }

  async function confirmProfileDialog(): Promise<void> {
    if (!profileInput || !form || saving) return;
    const name = profileInput.value.trim();
    const error = profileNameError(name);
    if (error) {
      showProfileError(error);
      profileInput.focus();
      return;
    }
    profileInput.value = name;
    showProfileError('');
    const validationMessage = validateAll();
    if (validationMessage) {
      showProfileError(validationMessage, firstInvalidField());
      profileConfirm?.focus();
      return;
    }
    if (profileConfirm) profileConfirm.disabled = true;
    let available = true;
    try {
      try {
        const response = await fetch(
          `/settings?__mirador=settings&check_profile=${encodeURIComponent(name)}`,
          {
            headers: { accept: 'application/json' },
            credentials: 'same-origin',
            cache: 'no-store',
          },
        );
        if (response.ok) {
          const result = (await response.json()) as { available?: boolean; error?: string };
          if (result.available === false) {
            showProfileError(result.error || 'profile 已存在，请换一个名称');
            profileInput.focus();
            profileInput.select();
            available = false;
          }
        }
      } catch {
        // Fall back to the POST validation response when the precheck fails.
      }
    } finally {
      if (profileConfirm) profileConfirm.disabled = false;
    }
    if (!available) return;
    let hidden = form.querySelector<HTMLInputElement>('input[name="profile_name"]');
    if (!hidden) {
      hidden = document.createElement('input');
      hidden.type = 'hidden';
      hidden.name = 'profile_name';
      form.appendChild(hidden);
    }
    hidden.value = name;
    profileConfirmed = true;
    clearPageError();
    const submitter = pendingSubmitter;
    const changes = collectFinalChanges();
    if (confirmDialog && confirmDialogForm && changes.length > 0) {
      if (profileDialog?.open) profileDialog.close();
      openConfirmDialog(submitter, changes);
      return;
    }
    pendingSubmitter = submitter;
    await submitSettings('profile');
  }

  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    keepUnlocked = true;
    if (!form || saving) return;
    syncSizeInputs();
    if (validateAll()) return;
    const submitter = (event as SubmitEvent).submitter;
    const buttonSubmitter = submitter instanceof HTMLButtonElement ? submitter : null;
    if (profileDialog && profileInput && !profileConfirmed) {
      pendingSubmitter = buttonSubmitter;
      clearPageError();
      const restarting = pendingSubmitter?.value === 'restart';
      if (profileConfirm) profileConfirm.textContent = restarting ? '创建并重启' : '创建并保存';
      showProfileError('');
      if (typeof profileDialog.showModal === 'function') {
        if (!profileDialog.open) profileDialog.showModal();
      } else {
        profileDialog.setAttribute('open', '');
      }
      window.setTimeout(() => {
        profileInput?.focus();
        profileInput?.select();
      }, 0);
      return;
    }
    if (confirmDialog && confirmDialogForm) {
      const changes = collectFinalChanges();
      if (changes.length > 0) {
        openConfirmDialog(buttonSubmitter, changes);
        return;
      }
    }
    pendingSubmitter = buttonSubmitter;
    void submitSettings('confirm');
  });
  confirmDialogForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    confirmChanges();
  });
  confirmCancel?.addEventListener('click', closeConfirmDialog);
  confirmConfirm?.addEventListener('click', confirmChanges);
  confirmDialog?.addEventListener('cancel', (event) => {
    if (saving) {
      event.preventDefault();
      return;
    }
    pendingSubmitter = null;
    showConfirmError('');
  });
  confirmGoto?.addEventListener('click', () => {
    const target = confirmFieldTarget;
    if (!target) return;
    showConfirmError('');
    if (confirmDialog?.open) confirmDialog.close();
    revealField(target);
    target.focus();
  });
  profileDialogForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    confirmProfileDialog();
  });
  profileCancel?.addEventListener('click', closeProfileDialog);
  profileConfirm?.addEventListener('click', confirmProfileDialog);
  profileDialog?.addEventListener('cancel', (event) => {
    if (saving) {
      event.preventDefault();
      return;
    }
    pendingSubmitter = null;
    profileConfirmed = false;
    showProfileError('');
  });
  profileGoto?.addEventListener('click', () => {
    const target = profileFieldTarget;
    if (!target) return;
    showProfileError('');
    profileConfirmed = false;
    if (profileDialog?.open) profileDialog.close();
    revealField(target);
    target.focus();
  });
  profileInput?.addEventListener('input', () => showProfileError(''));
  if (profileDialog?.dataset.open === '1') {
    const action = profileDialog.dataset.pendingAction === 'restart' ? 'restart' : 'save';
    pendingSubmitter =
      form?.querySelector<HTMLButtonElement>(`button[type="submit"][value="${action}"]`) ?? null;
    if (profileConfirm) profileConfirm.textContent = action === 'restart' ? '创建并重启' : '创建并保存';
    const initialField = profileDialog.dataset.dialogField || '';
    const initialMessage = profileError && !profileError.hidden ? profileError.textContent || '' : '';
    if (initialMessage) {
      const field = applyServerFieldError(initialField, initialMessage);
      showProfileError(initialMessage, field === profileInput ? null : field);
    }
    if (typeof profileDialog.showModal === 'function') {
      if (!profileDialog.open) profileDialog.showModal();
    } else {
      profileDialog.setAttribute('open', '');
    }
    window.setTimeout(() => {
      profileInput?.focus();
      profileInput?.select();
    }, 0);
  }
  if (confirmDialog?.dataset.openConfirm === '1') {
    const action = confirmDialog.dataset.confirmAction === 'restart' ? 'restart' : 'save';
    pendingSubmitter =
      form?.querySelector<HTMLButtonElement>(`button[type="submit"][value="${action}"]`) ?? null;
    if (confirmConfirm) confirmConfirm.textContent = action === 'restart' ? '确认保存并重启' : '确认保存';
    const initialField = confirmDialog.dataset.confirmField || '';
    const initialMessage = confirmError && !confirmError.hidden ? confirmError.textContent || '' : '';
    if (initialMessage) {
      const field = applyServerFieldError(initialField, initialMessage);
      showConfirmError(initialMessage, field === profileInput ? null : field);
    }
    renderConfirmChanges(collectFinalChanges());
    if (typeof confirmDialog.showModal === 'function') {
      if (!confirmDialog.open) confirmDialog.showModal();
    } else {
      confirmDialog.setAttribute('open', '');
    }
  }
  window.addEventListener('pagehide', lock);
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) window.location.reload();
  });
  const sessionMs = Number(page.dataset.sessionMs || '0');
  if (Number.isFinite(sessionMs) && sessionMs > 0) {
    window.setTimeout(() => {
      keepUnlocked = true;
      showSessionEnded('设置会话已过期，请重新运行 mirador settings-link 生成新链接。');
    }, sessionMs);
  }
  document.querySelectorAll<HTMLButtonElement>('[data-copy-config]').forEach((button) => {
    button.addEventListener('click', () => {
      const target = document.querySelector<HTMLElement>(button.dataset.copyConfig || '');
      const text = target?.textContent?.trim() || '';
      if (!text) return;
      void copyWithFeedback(button, text, { onError: () => showToast('复制失败') });
    });
  });
  document.querySelectorAll<HTMLInputElement>('.path-picker-file').forEach((input) => {
    const button = input.closest<HTMLElement>('.path-picker-button');
    const label = button?.querySelector<HTMLElement>('.path-picker-label');
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      const name = file?.name || '';
      if (label) label.textContent = name || '选择文件';
      button?.classList.toggle('has-file', Boolean(name));
      if (button) {
        if (name) button.title = `将上传：${name}`;
        else button.title = input.name.includes('tls_') ? '选择文件上传' : '选择本机可执行文件上传';
      }
    });
  });
  document.querySelectorAll<HTMLInputElement>('form.settings-form input[inputmode="numeric"]').forEach((input) => {
    input.addEventListener('focus', () => {
      window.requestAnimationFrame(() => {
        if (document.activeElement !== input) return;
        if (input.selectionStart === 0) {
          const end = input.value.length;
          input.setSelectionRange(end, end);
        }
      });
    });
  });
}
