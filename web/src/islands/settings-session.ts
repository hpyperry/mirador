/**
 * Standalone settings page opened from a one-time CLI link. Navigating away
 * or closing the page invalidates the server-side session. Reloading the page
 * keeps the session, and session expiry/restart replaces the form with a
 * clear locked message instead of silently dropping edits into a 404.
 */
import { copyWithFeedback } from "../copy-feedback";
import { showToast } from "../utils";
import { enableHelpTips } from "../help-tip";
import { mountSettingsHelp } from "./settings-help";

const SIZE_FIELD_LABELS: Record<string, string> = {
  max_preview: "预览上限",
  export_max_bytes: "导出资源上限",
  archive_max_bytes: "压缩包最大体积",
  archive_max_extracted_bytes: "压缩包解压后总量上限",
  archive_max_entry_bytes: "压缩包单条目大小上限",
  archive_cache_bytes: "压缩包解压缓存上限",
  folder_zip_max_bytes: "文件夹打包临时 zip 上限",
  format_max_upload_bytes: "格式化器上传上限",
  format_max_output_bytes: "格式化输出上限",
};
const SIZE_FIELD_NAMES = Object.keys(SIZE_FIELD_LABELS);
const ZERO_ALLOWED_SIZE_FIELDS = new Set(["max_preview", "export_max_bytes"]);
const POSITIVE_INTEGER_FIELDS: Record<string, { label: string; max?: number }> =
  {
    archive_max_entries: { label: "压缩包最多条目数" },
    search_scan_files: { label: "搜索单批最多扫描文件数" },
    search_scan_time_ms: { label: "搜索单批扫描时间上限" },
    search_max_groups: { label: "搜索结果最多组数" },
    search_max_hits: { label: "搜索结果最多条数" },
    search_hits_per_file: { label: "搜索单文件最多条数" },
    format_max_concurrency: { label: "格式化并发数", max: 16 },
  };

export type SettingsFieldElement =
  HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
export type SaveErrorPayload = {
  ok?: boolean;
  error?: string;
  field?: string | null;
  dialog?: string;
  action?: string;
  redirect?: string;
  settings_revision?: string;
  plugins_revision?: string;
  trust_revision?: string;
};

type NavigationLike = {
  addEventListener?: (
    type: string,
    listener: (event: { navigationType?: string }) => void,
  ) => void;
};

export function showSessionEnded(message: string): void {
  const main = document.querySelector(".settings-standalone-main");
  if (!main) return;
  const card = document.createElement("div");
  card.className = "content-card settings-standalone-card";
  const head = document.createElement("header");
  head.className = "settings-standalone-head";
  const title = document.createElement("h1");
  title.textContent = "设置";
  head.appendChild(title);
  const notice = document.createElement("p");
  notice.className = "settings-ended-message";
  notice.setAttribute("role", "alert");
  notice.textContent = message;
  card.append(head, notice);
  main.replaceChildren(card);
}

type FieldState = { value: string; checked?: boolean };

type FieldEdit = {
  element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  label: string;
  before: string;
  after: string;
};

export type FinalChange = { label: string; value: string; section: string };

export type SaveOutcome =
  | {
      ok: true;
      redirect: string;
      action?: string;
      settings_revision?: string;
      plugins_revision?: string;
      trust_revision?: string;
    }
  | { ok: false; payload: SaveErrorPayload };

export type SaveSuccessOutcome = Extract<SaveOutcome, { ok: true }>;

/** Interaction layer for the standalone settings page. */

/** Shared state and helpers for the standalone settings page controller. */
export abstract class SettingsSession {
  abstract submitSettings(origin: "confirm" | "profile"): Promise<void>;

  private page = document.getElementById("settings-page") as HTMLElement;
  private lockUrl = "/settings/lock?__mirador=settings";
  protected keepUnlocked = false;
  protected skipLockOnUnload = false;
  protected lock = (): void => {
    if (this.keepUnlocked || this.skipLockOnUnload) return;
    this.keepUnlocked = true;
    try {
      if (!navigator.sendBeacon || !navigator.sendBeacon(this.lockUrl)) {
        void fetch(this.lockUrl, {
          method: "POST",
          credentials: "same-origin",
          keepalive: true,
        });
      }
    } catch {
      void fetch(this.lockUrl, {
        method: "POST",
        credentials: "same-origin",
        keepalive: true,
      });
    }
  };
  protected navigation = (window as Window & { navigation?: NavigationLike })
    .navigation;
  protected form =
    this.page.querySelector<HTMLFormElement>("form.settings-form");
  protected profileDialog = document.getElementById(
    "settings-profile-dialog",
  ) as HTMLDialogElement | null;
  protected profileDialogForm = document.getElementById(
    "settings-profile-form",
  );
  protected profileInput = document.getElementById(
    "settings-profile-input",
  ) as HTMLInputElement | null;
  protected profileError = document.getElementById("settings-profile-error");
  protected profileConfirm = document.getElementById(
    "settings-profile-confirm",
  ) as HTMLButtonElement | null;
  protected profileCancel = document.getElementById("settings-profile-cancel");
  protected confirmDialog = document.getElementById(
    "settings-confirm-dialog",
  ) as HTMLDialogElement | null;
  protected confirmDialogForm = document.getElementById(
    "settings-confirm-form",
  );
  private confirmChangesList = document.getElementById(
    "settings-confirm-changes-list",
  );
  private confirmDesc = document.getElementById("settings-confirm-desc");
  protected baselineInput = document.getElementById(
    "settings-profile-baseline",
  ) as HTMLInputElement | null;
  protected baselineValues: Record<string, string> = {};
  protected confirmCancel = document.getElementById("settings-confirm-cancel");
  protected confirmConfirm = document.getElementById(
    "settings-confirm-confirm",
  ) as HTMLButtonElement | null;
  protected confirmError = document.getElementById("settings-confirm-error");
  private confirmErrorArea = document.getElementById(
    "settings-confirm-error-area",
  );
  protected confirmGoto = document.getElementById(
    "settings-confirm-goto",
  ) as HTMLButtonElement | null;
  private profileErrorArea = document.getElementById(
    "settings-profile-error-area",
  );
  protected profileGoto = document.getElementById(
    "settings-profile-goto",
  ) as HTMLButtonElement | null;
  protected pendingSubmitter: HTMLButtonElement | null = null;
  protected profileConfirmed = false;
  protected saving = false;
  protected confirmFieldTarget: SettingsFieldElement | null = null;
  protected profileFieldTarget: SettingsFieldElement | null = null;
  private ignoredFieldNames = new Set([
    "csrf",
    "action",
    "profile_name",
    "plugins_revision",
    "plugins_form",
    "format_paths_form",
    ...SIZE_FIELD_NAMES.map((name) => `${name}_value`),
    ...SIZE_FIELD_NAMES.map((name) => `${name}_unit`),
  ]);
  protected initialFields = new Map<string, FieldState>();
  private summarySections = Array.from(
    document.querySelectorAll<HTMLDetailsElement>("details.settings-group"),
  );
  protected sessionMs = Number(this.page.dataset.sessionMs || "0");

  editableFields(): Array<
    HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
  > {
    if (!this.form) return [];
    const elements = Array.from(this.form.elements);
    const fields: Array<
      HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
    > = [];
    for (const element of elements) {
      if (!(
        element instanceof HTMLInputElement ||
        element instanceof HTMLSelectElement ||
        element instanceof HTMLTextAreaElement
      )) {
        continue;
      }
      if (!element.name || this.ignoredFieldNames.has(element.name)) continue;
      if (element instanceof HTMLInputElement && element.type === "file")
        continue;
      fields.push(element);
    }
    return fields;
  }

  fieldState(
    element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  ): FieldState {
    if (element instanceof HTMLInputElement && element.type === "checkbox") {
      return { value: "", checked: element.checked };
    }
    return { value: element.value };
  }

  formatSizeDisplay(raw: string): string {
    const text = raw.trim();
    if (text === "0") return "0（不限制）";
    const match = /^(\d+)([KkMmGg])?$/.exec(text);
    if (!match) return text;
    const number = match[1];
    const unit = match[2]?.toUpperCase();
    if (!unit) return `${number} 字节`;
    const labels: Record<string, string> = { K: "KB", M: "MB", G: "GB" };
    return `${number} ${labels[unit] ?? unit}`;
  }

  fieldDisplay(
    element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
    state: FieldState,
  ): string {
    if (element instanceof HTMLInputElement && element.type === "checkbox") {
      return state.checked ? "开启" : "关闭";
    }
    if (element instanceof HTMLSelectElement) {
      const option = Array.from(element.options).find(
        (candidate) => candidate.value === state.value,
      );
      const text = option?.textContent?.trim();
      if (text) return text;
    }
    if (SIZE_FIELD_NAMES.includes(element.name)) {
      return this.formatSizeDisplay(state.value);
    }
    return state.value === "" ? "（空）" : state.value;
  }

  fieldLabel(
    element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  ): string {
    const explicit = element.dataset.label?.trim();
    if (explicit) return explicit;
    const card = element.closest<HTMLElement>(".plugin-card");
    if (card) {
      const name = card
        .querySelector<HTMLElement>(".plugin-name")
        ?.textContent?.trim();
      if (name) {
        return element.name.startsWith("formatter_path_")
          ? `${name} 路径`
          : name;
      }
    }
    const label = element.closest<HTMLElement>("label, .settings-field");
    const span = label?.querySelector<HTMLElement>("span");
    if (span) {
      const clone = span.cloneNode(true) as HTMLElement;
      clone
        .querySelectorAll(".settings-override-mark, .field-help-trigger")
        .forEach((node) => node.remove());
      const text = clone.textContent?.trim();
      if (text) return text;
    }
    return element.name;
  }

  collectFieldEdits(): FieldEdit[] {
    const edits: FieldEdit[] = [];
    for (const element of this.editableFields()) {
      const initial = this.initialFields.get(element.name);
      if (!initial) continue;
      const now = this.fieldState(element);
      if (initial.value === now.value && initial.checked === now.checked)
        continue;
      edits.push({
        element,
        label: this.fieldLabel(element),
        before: this.fieldDisplay(element, initial),
        after: this.fieldDisplay(element, now),
      });
    }
    return edits;
  }

  fieldSection(
    element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  ): string {
    const group = element.closest<HTMLDetailsElement>("details.settings-group");
    const title = group
      ?.querySelector<HTMLElement>(".settings-summary-title")
      ?.textContent?.trim();
    return title || "其他";
  }

  collectFinalChanges(): FinalChange[] {
    const changes: FinalChange[] = [];
    for (const element of this.editableFields()) {
      const initial = this.initialFields.get(element.name);
      if (!initial) continue;
      let baseline = initial;
      if (
        Object.prototype.hasOwnProperty.call(this.baselineValues, element.name)
      ) {
        const raw = String(this.baselineValues[element.name] ?? "");
        baseline =
          element instanceof HTMLInputElement && element.type === "checkbox"
            ? { value: "", checked: raw === "true" }
            : { value: raw };
      }
      const now = this.fieldState(element);
      if (baseline.value === now.value && baseline.checked === now.checked)
        continue;
      changes.push({
        label: this.fieldLabel(element),
        value: this.fieldDisplay(element, now),
        section: this.fieldSection(element),
      });
    }
    return changes;
  }

  updateSummaryFlags(): void {
    const edits = this.collectFieldEdits();
    for (const section of this.summarySections) {
      const slot = section.querySelector<HTMLElement>("[data-summary-flags]");
      if (!slot) continue;
      slot.replaceChildren();
      const editCount = edits.filter(
        (edit) =>
          edit.element.closest<HTMLElement>("details.settings-group") ===
          section,
      ).length;
      const overrideCount = section.querySelectorAll(
        "[data-override-field]",
      ).length;
      if (editCount > 0) {
        const flag = document.createElement("span");
        flag.className = "settings-summary-flag is-dirty";
        flag.textContent = `已修改 ${editCount} 项`;
        slot.appendChild(flag);
      }
      if (overrideCount > 0) {
        const flag = document.createElement("span");
        flag.className = "settings-summary-flag is-override";
        flag.textContent = `命令行覆盖 ${overrideCount} 项`;
        slot.appendChild(flag);
      }
    }
  }

  sizeFieldElements(name: string) {
    const valueInput =
      this.form?.querySelector<HTMLInputElement>(
        `input[name="${name}_value"]`,
      ) ?? null;
    const unitSelect =
      this.form?.querySelector<HTMLSelectElement>(
        `select[name="${name}_unit"]`,
      ) ?? null;
    const hiddenInput =
      this.form?.querySelector<HTMLInputElement>(`input[name="${name}"]`) ??
      null;
    return { valueInput, unitSelect, hiddenInput };
  }

  combineSizeValue(name: string): string {
    const { valueInput, unitSelect } = this.sizeFieldElements(name);
    const number = valueInput?.value.trim() ?? "";
    const unit = unitSelect?.value || "B";
    if (number === "0") return "0";
    return unit === "B" ? number : `${number}${unit}`;
  }

  syncSizeInputs(): void {
    for (const name of SIZE_FIELD_NAMES) {
      const { hiddenInput } = this.sizeFieldElements(name);
      if (hiddenInput) hiddenInput.value = this.combineSizeValue(name);
    }
  }

  setFieldError(
    element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
    message: string,
  ): void {
    element.setAttribute("aria-invalid", message ? "true" : "false");
    const errorId = `settings-error-${element.name}`;
    let errorEl = document.getElementById(errorId) as HTMLElement | null;
    if (!message) {
      if (errorEl) {
        errorEl.textContent = "";
        errorEl.hidden = true;
      }
      return;
    }
    if (!errorEl) {
      errorEl = document.createElement("span");
      errorEl.id = errorId;
      errorEl.className = "settings-field-error";
      errorEl.setAttribute("role", "alert");
      const field = element.closest<HTMLElement>(".settings-field");
      const check = element.closest<HTMLElement>(".settings-check");
      if (field) field.appendChild(errorEl);
      else if (check) check.insertAdjacentElement("afterend", errorEl);
      else element.insertAdjacentElement("afterend", errorEl);
    }
    errorEl.textContent = message;
    errorEl.hidden = false;
  }

  validateSizeField(name: string): string {
    const { valueInput, unitSelect } = this.sizeFieldElements(name);
    if (!valueInput) return "";
    const label = SIZE_FIELD_LABELS[name] || name;
    const number = valueInput.value.trim();
    if (!number) return `${label}不能为空`;
    if (!/^[0-9]+$/.test(number)) {
      return `${label}${ZERO_ALLOWED_SIZE_FIELDS.has(name) ? "必须是 0 或正整数" : "必须是正整数"}`;
    }
    const unit = unitSelect?.value || "B";
    if (!["B", "K", "M", "G"].includes(unit)) return `${label}单位无效`;
    if (number === "0") {
      return ZERO_ALLOWED_SIZE_FIELDS.has(name)
        ? ""
        : `${label}必须大于 0`;
    }
    const multiplier =
      unit === "B"
        ? 1n
        : unit === "K"
          ? 1024n
          : unit === "M"
            ? 1048576n
            : 1073741824n;
    try {
      if (BigInt(number) * multiplier > 18446744073709551615n)
        return `${label}数值过大`;
    } catch {
      return `${label}必须是 0 或正整数`;
    }
    return "";
  }

  validateFieldElement(
    element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  ): string {
    const name = element.name;
    const value = element.value.trim();
    const isAbsPath = (raw: string): boolean =>
      /^(\/|[A-Za-z]:[\\/])/.test(raw);
    if (name === "host") {
      if (!value) return "监听地址不能为空";
      if (/\s/.test(value)) return "监听地址不能包含空白字符";
      return "";
    }
    if (
      name === "port" ||
      name === "port_tries" ||
      name === "html_port" ||
      name === "settings_port"
    ) {
      const labels: Record<string, string> = {
        port: "监听端口",
        port_tries: "端口回退次数",
        html_port: "HTML 第二 origin 端口",
        settings_port: "设置页端口",
      };
      const label = labels[name];
      const required = name === "port" || name === "port_tries";
      if (!value) return required ? `${label}不能为空` : "";
      if (!/^[0-9]+$/.test(value)) return `${label}必须是 0–65535 的整数`;
      const number = Number(value);
      if (!Number.isSafeInteger(number) || number < 0 || number > 65535) {
        return `${label}必须是 0–65535 的整数`;
      }
      return "";
    }
    const sizeBase = name.endsWith("_value")
      ? name.slice(0, -"_value".length)
      : "";
    if (sizeBase && SIZE_FIELD_NAMES.includes(sizeBase))
      return this.validateSizeField(sizeBase);
    const integerSpec = POSITIVE_INTEGER_FIELDS[name];
    if (integerSpec) {
      if (!value) return `${integerSpec.label}不能为空`;
      if (!/^[0-9]+$/.test(value)) return `${integerSpec.label}必须是正整数`;
      const number = Number(value);
      if (!Number.isSafeInteger(number)) return `${integerSpec.label}数值过大`;
      if (
        number < 1 ||
        (integerSpec.max !== undefined && number > integerSpec.max)
      ) {
        return integerSpec.max !== undefined
          ? `${integerSpec.label}必须在 1–${integerSpec.max} 之间`
          : `${integerSpec.label}必须大于 0`;
      }
      return "";
    }
    if (name === "export_max_pages" || name === "export_max_depth") {
      const label =
        name === "export_max_pages" ? "导出最大页数" : "导出最大深度";
      if (!value) return `${label}不能为空`;
      if (!/^[0-9]+$/.test(value) || Number(value) > 4294967295) {
        return `${label}必须是非负整数`;
      }
      return "";
    }
    if (name === "archive_max_depth") {
      if (!value) return "压缩包最大嵌套深度不能为空";
      if (!/^[0-9]+$/.test(value) || Number(value) < 1 || Number(value) > 5) {
        return "压缩包最大嵌套深度必须是 1–5 的整数";
      }
      return "";
    }
    if (name === "tls_cert_path" || name === "tls_key_path") {
      if (value && !isAbsPath(value)) return "TLS 路径必须是服务器上的绝对路径";
      return "";
    }
    if (name.startsWith("formatter_path_") && value && !isAbsPath(value)) {
      return "格式化器路径必须是服务器上的绝对路径";
    }
    return "";
  }

  sizeBaseName(element: Element): string {
    const name = (element as HTMLInputElement | HTMLSelectElement).name || "";
    for (const suffix of ["_value", "_unit"]) {
      if (name.endsWith(suffix)) {
        const base = name.slice(0, -suffix.length);
        if (SIZE_FIELD_NAMES.includes(base)) return base;
      }
    }
    return "";
  }

  sizeInputFor(element: Element): HTMLInputElement | null {
    const base = this.sizeBaseName(element);
    return base ? this.sizeFieldElements(base).valueInput : null;
  }

  validationElements(): Array<
    HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
  > {
    const fields = this.editableFields().filter(
      (element) =>
        !(element instanceof HTMLInputElement && element.type === "hidden"),
    );
    for (const name of SIZE_FIELD_NAMES) {
      const { valueInput } = this.sizeFieldElements(name);
      if (valueInput) fields.push(valueInput);
    }
    return fields;
  }

  revealField(element: HTMLElement): void {
    let details = element.closest<HTMLDetailsElement>("details");
    while (details) {
      details.open = true;
      details =
        details.parentElement?.closest<HTMLDetailsElement>("details") ?? null;
    }
    element.scrollIntoView({ block: "center" });
  }

  validateAll(showErrors = true): string {
    let firstInvalid:
      HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null = null;
    let firstMessage = "";
    for (const element of this.validationElements()) {
      const message = this.validateFieldElement(element);
      if (showErrors) this.setFieldError(element, message);
      if (message && !firstInvalid) {
        firstInvalid = element;
        firstMessage = message;
      }
    }
    const portInput =
      this.form?.querySelector<HTMLInputElement>('input[name="port"]') ?? null;
    const htmlPortInput =
      this.form?.querySelector<HTMLInputElement>('input[name="html_port"]') ??
      null;
    const settingsPortInput =
      this.form?.querySelector<HTMLInputElement>(
        'input[name="settings_port"]',
      ) ?? null;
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
    if (
      port !== null &&
      htmlPort !== null &&
      htmlPort === port &&
      htmlPortInput
    ) {
      const message = "HTML 第二 origin 端口不能与监听端口相同";
      if (showErrors) this.setFieldError(htmlPortInput, message);
      if (!firstInvalid) {
        firstInvalid = htmlPortInput;
        firstMessage = message;
      }
    }
    if (
      port !== null &&
      settingsPort !== null &&
      settingsPort === port &&
      settingsPortInput
    ) {
      const message = "设置页端口不能与监听端口相同";
      if (showErrors) this.setFieldError(settingsPortInput, message);
      if (!firstInvalid) {
        firstInvalid = settingsPortInput;
        firstMessage = message;
      }
    }
    if (
      htmlPort !== null &&
      settingsPort !== null &&
      htmlPort === settingsPort &&
      settingsPortInput
    ) {
      const message = "设置页端口不能与 HTML 第二 origin 端口相同";
      if (showErrors) this.setFieldError(settingsPortInput, message);
      if (!firstInvalid) {
        firstInvalid = settingsPortInput;
        firstMessage = message;
      }
    }
    if (firstInvalid) {
      if (showErrors) {
        this.revealField(firstInvalid);
        firstInvalid.focus();
      }
      return firstMessage || "请检查表单填写";
    }
    return "";
  }

  syncTlsClearState(): void {
    const clear =
      this.form?.querySelector<HTMLInputElement>('input[name="tls_clear"]') ??
      null;
    if (!clear) return;
    for (const name of [
      "tls_cert_path",
      "tls_key_path",
      "tls_cert_file",
      "tls_key_file",
    ]) {
      const input = this.form?.querySelector<HTMLInputElement>(
        `input[name="${name}"]`,
      );
      if (!input) continue;
      input.disabled = clear.checked;
      input
        .closest<HTMLElement>(".path-picker")
        ?.classList.toggle("is-disabled", clear.checked);
    }
  }

  fieldElementForName(name: string): SettingsFieldElement | null {
    if (!name) return null;
    if (name === "profile_name") return this.profileInput;
    if (!this.form) return null;
    const base = name.endsWith("_value") ? name.slice(0, -"_value".length) : "";
    let fallback: SettingsFieldElement | null = null;
    for (const element of Array.from(this.form.elements)) {
      if (!(
        element instanceof HTMLInputElement ||
        element instanceof HTMLSelectElement ||
        element instanceof HTMLTextAreaElement
      )) {
        continue;
      }
      if (element.name === name) return element;
      if (base && element.name === base) fallback = element;
    }
    return fallback;
  }

  revealFieldGroup(field: SettingsFieldElement): void {
    let details = field.closest<HTMLDetailsElement>("details");
    while (details) {
      details.open = true;
      details =
        details.parentElement?.closest<HTMLDetailsElement>("details") ?? null;
    }
  }

  applyServerFieldError(
    fieldName: string,
    message: string,
  ): SettingsFieldElement | null {
    const field = this.fieldElementForName(fieldName);
    if (!field || field === this.profileInput) return field;
    this.setFieldError(field, message);
    this.revealFieldGroup(field);
    return field;
  }

  setGotoButton(
    button: HTMLButtonElement | null,
    target: SettingsFieldElement | null,
    message: string,
  ): void {
    if (!button) return;
    const usable = Boolean(message && target && target !== this.profileInput);
    button.hidden = !usable;
    if (!usable || !target) {
      button.textContent = "";
      return;
    }
    button.textContent = `定位到「${this.fieldLabel(target)}」`;
  }

  showConfirmError(
    message: string,
    field: SettingsFieldElement | null = null,
  ): void {
    if (!this.confirmError) return;
    this.confirmError.textContent = message;
    this.confirmError.hidden = !message;
    this.confirmFieldTarget = message ? field : null;
    if (this.confirmErrorArea) this.confirmErrorArea.hidden = !message;
    this.setGotoButton(this.confirmGoto, this.confirmFieldTarget, message);
  }

  showPageError(message: string): void {
    if (!this.form || !message) return;
    let banner = document.getElementById("settings-inline-error");
    if (!banner) {
      banner = document.createElement("p");
      banner.id = "settings-inline-error";
      banner.className = "source-note source-notice settings-error";
      banner.setAttribute("role", "alert");
      this.form.prepend(banner);
    }
    banner.textContent = message;
    banner.hidden = false;
    banner.scrollIntoView({ block: "center" });
  }

  clearPageError(): void {
    const banner = document.getElementById("settings-inline-error");
    if (!banner) return;
    banner.textContent = "";
    banner.hidden = true;
  }

  handleServerError(payload: SaveErrorPayload): void {
    const message =
      (payload.error || "").trim() || "保存设置失败，请检查设置后重试";
    const field = this.applyServerFieldError(payload.field || "", message);
    const fieldForDialog = field === this.profileInput ? null : field;
    if (payload.dialog === "profile" && this.profileDialog) {
      if (this.confirmDialog?.open) this.confirmDialog.close();
      this.showConfirmError("");
      this.profileConfirmed = false;
      if (this.profileConfirm) {
        this.profileConfirm.textContent =
          this.pendingSubmitter?.value === "restart"
            ? "创建并重启"
            : "创建并保存";
      }
      this.showProfileError(message, fieldForDialog);
      if (typeof this.profileDialog.showModal === "function") {
        if (!this.profileDialog.open) this.profileDialog.showModal();
      } else {
        this.profileDialog.setAttribute("open", "");
      }
      window.setTimeout(() => {
        this.profileInput?.focus();
        if (field === this.profileInput) this.profileInput?.select();
      }, 0);
      return;
    }
    if (this.profileDialog?.open) {
      this.showProfileError(message, fieldForDialog);
      if (!field || field === this.profileInput) {
        this.profileInput?.focus();
        if (field === this.profileInput) this.profileInput?.select();
      } else {
        this.profileConfirm?.focus();
      }
      return;
    }
    if (this.confirmDialog?.open) {
      this.showConfirmError(message, fieldForDialog);
      this.confirmConfirm?.focus();
      return;
    }
    this.showPageError(message);
  }

  appendDisplayValue(container: HTMLElement, value: string): void {
    if (!/[\\/]/.test(value) || value.length < 24) {
      container.textContent = value;
      return;
    }
    let start = 0;
    for (let index = 0; index < value.length; index += 1) {
      const char = value[index];
      if (char !== "/" && char !== "\\") continue;
      container.appendChild(
        document.createTextNode(value.slice(start, index + 1)),
      );
      container.appendChild(document.createElement("wbr"));
      start = index + 1;
    }
    if (start < value.length)
      container.appendChild(document.createTextNode(value.slice(start)));
  }

  renderConfirmChanges(changes: FinalChange[]): void {
    if (!this.confirmChangesList) return;
    this.confirmChangesList.replaceChildren();
    if (this.confirmDesc) {
      this.confirmDesc.textContent = this.confirmDescription(changes);
    }
    const groups = new Map<string, FinalChange[]>();
    for (const change of changes) {
      const group = groups.get(change.section);
      if (group) group.push(change);
      else groups.set(change.section, [change]);
    }
    for (const [section, groupChanges] of groups) {
      const group = document.createElement("section");
      group.className = "settings-confirm-group";
      const head = document.createElement("div");
      head.className = "settings-confirm-group-head";
      const title = document.createElement("h3");
      title.className = "settings-confirm-group-title";
      title.textContent = section;
      const count = document.createElement("span");
      count.className = "settings-confirm-group-count";
      count.textContent = `${groupChanges.length} 项`;
      head.append(title, count);
      const list = document.createElement("ul");
      list.className = "settings-confirm-items";
      for (const change of groupChanges) {
        const item = document.createElement("li");
        item.className = "settings-confirm-item";
        const label = document.createElement("span");
        label.className = "settings-confirm-field";
        label.textContent = change.label;
        const value = document.createElement("span");
        value.className = "settings-confirm-value";
        if (/[\\/]/.test(change.value) && change.value.length >= 24)
          value.classList.add("is-path");
        this.appendDisplayValue(value, change.value);
        item.append(label, value);
        list.appendChild(item);
      }
      group.append(head, list);
      this.confirmChangesList.appendChild(group);
    }
  }

  protected confirmDescription(changes: FinalChange[]): string {
    return changes.length > 0
      ? `共 ${changes.length} 项配置将写入 Profile，确认后立即保存。`
      : "确认后立即写入 Profile。";
  }

  openConfirmDialog(
    submitter: HTMLButtonElement | null,
    changes: FinalChange[],
  ): void {
    if (!this.confirmDialog) return;
    this.pendingSubmitter = submitter;
    this.clearPageError();
    this.showConfirmError("");
    if (this.confirmConfirm) {
      this.confirmConfirm.textContent =
        submitter?.value === "restart" ? "确认保存并重启" : "确认保存";
    }
    this.renderConfirmChanges(changes);
    if (typeof this.confirmDialog.showModal === "function") {
      if (!this.confirmDialog.open) this.confirmDialog.showModal();
    } else {
      this.confirmDialog.setAttribute("open", "");
    }
  }

  closeConfirmDialog(): void {
    if (this.saving) return;
    this.pendingSubmitter = null;
    this.showConfirmError("");
    if (this.confirmDialog?.open) this.confirmDialog.close();
  }

  firstInvalidField(): SettingsFieldElement | null {
    return (
      this.validationElements().find(
        (element) => element.getAttribute("aria-invalid") === "true",
      ) ?? null
    );
  }

  confirmChanges(): void {
    if (!this.form || this.saving) return;
    const validationMessage = this.validateAll();
    if (validationMessage) {
      const invalid = this.firstInvalidField();
      if (this.confirmDialog?.open) {
        this.showConfirmError(validationMessage, invalid);
        this.confirmConfirm?.focus();
      }
      return;
    }
    void this.submitSettings("confirm");
  }

  profileNameError(raw: string): string {
    const name = raw.trim();
    if (!name) return "请填写 profile 名称";
    if (name.length > 64) return "profile 名称不能超过 64 个字符";
    if (name === "." || name === ".." || name.endsWith(".")) {
      return "profile 名称不能是 '.' 或 '..'，也不能以 '.' 结尾";
    }
    if (!/^[A-Za-z0-9._-]+$/.test(name)) {
      return "profile 名称只能包含字母、数字、'-'、'_'、'.'";
    }
    const upper = name.toUpperCase();
    if (
      ["CON", "PRN", "AUX", "NUL"].includes(upper) ||
      /^(COM|LPT)[1-9]$/.test(upper)
    ) {
      return `profile 名称不能使用系统保留名：${name}`;
    }
    return "";
  }

  showProfileError(
    message: string,
    field: SettingsFieldElement | null = null,
  ): void {
    if (!this.profileError) return;
    this.profileError.textContent = message;
    this.profileError.hidden = !message;
    this.profileFieldTarget = message ? field : null;
    if (this.profileErrorArea) this.profileErrorArea.hidden = !message;
    this.setGotoButton(this.profileGoto, this.profileFieldTarget, message);
  }

  closeProfileDialog(): void {
    if (this.saving) return;
    this.pendingSubmitter = null;
    this.profileConfirmed = false;
    this.showProfileError("");
    if (this.profileDialog?.open) this.profileDialog.close();
  }
}
