import { SettingsController } from "./settings-controller";
import type {
  FinalChange,
  SaveSuccessOutcome,
  SettingsFieldElement,
} from "./settings-session";

const TRUST_SECTION = "Trust 与安全级别";

/** Adds Trust directory editing on top of the shared settings controller. */
export class GlobalSettingsController extends SettingsController {
  private readonly trustList = document.getElementById("settings-trust-list");
  private readonly trustEmpty = document.getElementById(
    "settings-trust-empty",
  );
  private readonly trustAdd = document.getElementById("settings-trust-add");
  private readonly persistedTrustIndices = new Set<number>();
  private deletedTrust: string[] = [];
  private nextTrustIndex = 0;

  mount(): void {
    super.mount();
    if (!this.trustList) return;
    let maxIndex = -1;
    for (const row of this.trustRows()) {
      const index = this.trustRowIndex(row);
      if (index < 0) continue;
      this.persistedTrustIndices.add(index);
      maxIndex = Math.max(maxIndex, index);
    }
    for (const name of this.initialFields.keys()) {
      const match = /^trust_root_(\d+)$/.exec(name);
      if (match) maxIndex = Math.max(maxIndex, Number(match[1]));
    }
    this.nextTrustIndex = maxIndex + 1;
    this.trustList.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const button = target?.closest("[data-trust-delete]");
      if (!button) return;
      const row = button.closest<HTMLElement>("[data-trust-row]");
      if (row) this.removeTrustRow(row);
    });
    this.trustAdd?.addEventListener("click", () => this.addTrustRow());
    this.syncTrustEmptyState();
  }

  private trustRows(): HTMLElement[] {
    if (!this.trustList) return [];
    return Array.from(
      this.trustList.querySelectorAll<HTMLElement>("[data-trust-row]"),
    );
  }

  private trustRowIndex(row: HTMLElement): number {
    const input = row.querySelector<HTMLInputElement>(
      'input[name^="trust_root_"]',
    );
    const match = /^trust_root_(\d+)$/.exec(input?.name || "");
    return match ? Number(match[1]) : -1;
  }

  private trustRowFields(row: HTMLElement): SettingsFieldElement[] {
    return Array.from(
      row.querySelectorAll<SettingsFieldElement>(
        'input[name^="trust_root_"], input[name^="trust_trusted_"], select[name^="trust_security_"]',
      ),
    );
  }

  private trustRowChanged(row: HTMLElement): boolean {
    for (const field of this.trustRowFields(row)) {
      const initial = this.initialFields.get(field.name);
      if (!initial) return true;
      const now = this.fieldState(field);
      if (
        initial.value !== now.value ||
        (initial.checked ?? false) !== (now.checked ?? false)
      ) {
        return true;
      }
    }
    return false;
  }

  private trustRowSummary(row: HTMLElement): string {
    const pathInput =
      row.querySelector<HTMLInputElement>(".settings-trust-path");
    const trustedInput = row.querySelector<HTMLInputElement>(
      'input[name^="trust_trusted_"]',
    );
    const levelSelect = row.querySelector<HTMLSelectElement>(
      ".settings-trust-level",
    );
    if (!pathInput || !trustedInput || !levelSelect) return "";
    const path = pathInput.value.trim() || "（空）";
    const trusted = this.fieldDisplay(
      trustedInput,
      this.fieldState(trustedInput),
    );
    const level = this.fieldDisplay(levelSelect, this.fieldState(levelSelect));
    return `${path} · 信任：${trusted} · 安全级别：${level}`;
  }

  private addTrustRow(): void {
    const template = document.getElementById(
      "settings-trust-row-template",
    ) as HTMLTemplateElement | null;
    const source = template?.content.querySelector<HTMLElement>(
      "[data-trust-row]",
    );
    if (!source || !this.trustList) return;
    const index = this.nextTrustIndex;
    this.nextTrustIndex += 1;
    const row = source.cloneNode(true) as HTMLElement;
    for (const field of row.querySelectorAll<HTMLElement>("[name], [id]")) {
      for (const attribute of ["name", "id"] as const) {
        const value = field.getAttribute(attribute);
        if (value?.includes("__INDEX__")) {
          field.setAttribute(
            attribute,
            value.replace("__INDEX__", String(index)),
          );
        }
      }
    }
    for (const field of this.trustRowFields(row)) {
      this.initialFields.set(field.name, { value: "", checked: false });
    }
    this.trustList.hidden = false;
    this.trustList.appendChild(row);
    if (this.trustEmpty) this.trustEmpty.hidden = true;
    this.updateSummaryFlags();
    const path = row.querySelector<HTMLInputElement>(".settings-trust-path");
    path?.focus({ preventScroll: true });
    this.scrollTrustRowIntoView(row);
  }

  private scrollTrustRowIntoView(row: HTMLElement): void {
    if (!this.trustList) return;
    const rowRect = row.getBoundingClientRect();
    const listRect = this.trustList.getBoundingClientRect();
    if (rowRect.bottom > listRect.bottom) {
      this.trustList.scrollTop += rowRect.bottom - listRect.bottom + 8;
    } else if (rowRect.top < listRect.top) {
      this.trustList.scrollTop -= listRect.top - rowRect.top + 8;
    }
  }

  private removeTrustRow(row: HTMLElement): void {
    const index = this.trustRowIndex(row);
    if (this.persistedTrustIndices.has(index)) {
      const root =
        this.initialFields.get(`trust_root_${index}`)?.value ||
        row.querySelector<HTMLInputElement>(".settings-trust-path")?.value ||
        "";
      if (root) this.deletedTrust.push(root);
    }
    for (const field of this.trustRowFields(row)) {
      this.initialFields.delete(field.name);
    }
    row.remove();
    this.syncTrustEmptyState();
    this.updateSummaryFlags();
    this.trustAdd?.focus({ preventScroll: true });
  }

  private syncTrustEmptyState(): void {
    const empty = this.trustRows().length === 0;
    if (this.trustList) this.trustList.hidden = empty;
    if (this.trustEmpty) this.trustEmpty.hidden = !empty;
  }

  collectFieldEdits(): ReturnType<SettingsController["collectFieldEdits"]> {
    const edits = super
      .collectFieldEdits()
      .filter((edit) => edit.element.closest("[data-trust-row]") === null);
    for (const row of this.trustRows()) {
      if (!this.trustRowChanged(row)) continue;
      const element = row.querySelector<HTMLInputElement>(
        ".settings-trust-path",
      );
      if (!element) continue;
      edits.push({
        element,
        label: "Trust 目录",
        before: "",
        after: this.trustRowSummary(row),
      });
    }
    return edits;
  }

  protected extraSummaryEdits(section: HTMLElement): number {
    return this.deletedTrust.length > 0 && section.contains(this.trustList)
      ? this.deletedTrust.length
      : 0;
  }

  collectFinalChanges(): FinalChange[] {
    const changes = super
      .collectFinalChanges()
      .filter((change) => change.section !== TRUST_SECTION);
    for (const row of this.trustRows()) {
      if (!this.trustRowChanged(row)) continue;
      const index = this.trustRowIndex(row);
      changes.push({
        label: this.persistedTrustIndices.has(index)
          ? "Trust 目录"
          : "Trust 目录（新增）",
        value: this.trustRowSummary(row),
        section: TRUST_SECTION,
      });
    }
    for (const root of this.deletedTrust) {
      changes.push({
        label: "删除 Trust 目录",
        value: root,
        section: TRUST_SECTION,
      });
    }
    return changes;
  }

  protected confirmDescription(changes: FinalChange[]): string {
    return changes.length > 0
      ? `共 ${changes.length} 项修改，确认后保存到全局配置。`
      : "确认后保存到全局配置。";
  }

  validateFieldElement(element: SettingsFieldElement): string {
    if (/^trust_root_\d+$/.test(element.name)) {
      const value = element.value.trim();
      if (!value) return "Trust 目录不能为空";
      if (value.length > 4096) return "Trust 目录路径过长";
      if (/[\u0000\r\n]/.test(value)) return "Trust 目录路径格式不正确";
      if (!/^(\/|[A-Za-z]:[\\/])/.test(value)) {
        return "Trust 目录必须是绝对路径";
      }
      return "";
    }
    if (
      /^trust_security_\d+$/.test(element.name) &&
      !/^[0-3]$/.test(element.value)
    ) {
      return "安全级别必须是 0–3 的整数";
    }
    return super.validateFieldElement(element);
  }

  validateAll(showErrors = true): string {
    const message = super.validateAll(showErrors);
    if (message) return message;
    const seen = new Set<string>();
    for (const row of this.trustRows()) {
      const input = row.querySelector<HTMLInputElement>(".settings-trust-path");
      if (!input) continue;
      const value = input.value.trim();
      if (!value) continue;
      if (seen.has(value)) {
        if (showErrors) {
          this.setFieldError(input, "Trust 目录不能重复");
          input.focus();
        }
        return "Trust 目录不能重复";
      }
      seen.add(value);
    }
    return "";
  }

  protected afterSaveSuccess(outcome: SaveSuccessOutcome): void {
    super.afterSaveSuccess(outcome);
    this.deletedTrust = [];
    this.persistedTrustIndices.clear();
    for (const row of this.trustRows()) {
      const index = this.trustRowIndex(row);
      if (index >= 0) this.persistedTrustIndices.add(index);
    }
    this.syncTrustEmptyState();
    this.updateSummaryFlags();
  }
}
