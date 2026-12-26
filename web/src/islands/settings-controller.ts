import {
  SaveErrorPayload,
  SaveSuccessOutcome,
  showSessionEnded,
  SaveOutcome,
} from "./settings-session";
import { copyWithFeedback } from "../copy-feedback";
import { showToast } from "../utils";
import { SettingsSession } from "./settings-session";

/** The command that recreates the settings link for this instance. */
function settingsLinkCommand(): string {
  const code = document.getElementById("settings-instance-code")?.textContent?.trim();
  return code ? `mirador settings-link ${code}` : "mirador settings-link <运行码>";
}

/** Wiring, submit and dialog flows for the standalone settings page. */
export class SettingsController extends SettingsSession {
  async submitSettings(origin: "confirm" | "profile"): Promise<void> {
    if (!this.form || this.saving) return;
    const action =
      this.pendingSubmitter?.value === "restart" ? "restart" : "save";
    const data = new FormData(this.form);
    data.set("action", action);
    this.saving = true;
    this.keepUnlocked = true;
    this.clearPageError();
    const dialog =
      origin === "confirm" ? this.confirmDialog : this.profileDialog;
    const button =
      origin === "confirm" ? this.confirmConfirm : this.profileConfirm;
    const cancelButton =
      origin === "confirm" ? this.confirmCancel : this.profileCancel;
    const gotoButton =
      origin === "confirm" ? this.confirmGoto : this.profileGoto;
    dialog?.setAttribute("aria-busy", "true");
    if (button) button.disabled = true;
    if (cancelButton instanceof HTMLButtonElement) cancelButton.disabled = true;
    if (gotoButton) gotoButton.disabled = true;
    let outcome: SaveOutcome | null = null;
    try {
      const response = await fetch("/settings?__mirador=settings", {
        method: "POST",
        body: data,
        headers: { accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
      });
      let payload: SaveErrorPayload | null = null;
      try {
        payload = (await response.json()) as SaveErrorPayload;
      } catch {
        payload = null;
      }
      if (response.ok && payload?.ok === true) {
        const redirect =
          typeof payload.redirect === "string" &&
          payload.redirect.startsWith("/")
            ? payload.redirect
            : "/settings?__mirador=settings";
        outcome = {
          ok: true,
          redirect,
          action: payload.action === "restart" ? "restart" : "save",
          settings_revision: payload.settings_revision,
          plugins_revision: payload.plugins_revision,
          trust_revision: payload.trust_revision,
        };
      } else if (
        payload &&
        typeof payload.error === "string" &&
        payload.error
      ) {
        outcome = { ok: false, payload };
      } else {
        const fallback =
          response.status === 404
            ? `设置链接已失效，请重新运行 ${settingsLinkCommand()} 生成新链接。`
            : `保存设置失败（HTTP ${response.status}），请重试。`;
        outcome = {
          ok: false,
          payload: { ok: false, error: fallback, dialog: "confirm" },
        };
      }
    } catch {
      outcome = {
        ok: false,
        payload: {
          ok: false,
          error: "无法连接设置服务，请检查服务是否仍在运行后重试。",
          dialog: "confirm",
        },
      };
    } finally {
      this.saving = false;
      dialog?.removeAttribute("aria-busy");
      if (button) button.disabled = false;
      if (cancelButton instanceof HTMLButtonElement)
        cancelButton.disabled = false;
      if (gotoButton) gotoButton.disabled = false;
    }
    if (!outcome) return;
    if (outcome.ok) {
      if (origin === "confirm" && action === "save") {
        this.afterSaveSuccess(outcome);
        return;
      }
      window.location.assign(outcome.redirect);
      return;
    }
    this.handleServerError(outcome.payload);
  }

  protected refreshBaseline(): void {
    this.baselineValues = {};
    this.initialFields.clear();
    for (const element of this.editableFields()) {
      this.initialFields.set(element.name, this.fieldState(element));
    }
    if (this.baselineInput) this.baselineInput.value = "{}";
  }

  private applyServerRevisions(outcome: SaveSuccessOutcome): void {
    for (const name of [
      "settings_revision",
      "plugins_revision",
      "trust_revision",
    ] as const) {
      const value = outcome[name];
      if (typeof value !== "string") continue;
      const input = this.form?.querySelector<HTMLInputElement>(
        `input[name="${name}"]`,
      );
      if (input) input.value = value;
    }
  }

  protected afterSaveSuccess(outcome: SaveSuccessOutcome): void {
    this.keepUnlocked = false;
    if (this.profileDialog?.open) this.profileDialog.close();
    if (this.confirmDialog?.open) this.confirmDialog.close();
    this.applyServerRevisions(outcome);
    this.refreshBaseline();
    this.updateSummaryFlags();
    showToast("保存成功", 1000);
  }

  async confirmProfileDialog(): Promise<void> {
    if (!this.profileInput || !this.form || this.saving) return;
    const name = this.profileInput.value.trim();
    const error = this.profileNameError(name);
    if (error) {
      this.showProfileError(error);
      this.profileInput.focus();
      return;
    }
    this.profileInput.value = name;
    this.showProfileError("");
    const validationMessage = this.validateAll();
    if (validationMessage) {
      this.showProfileError(validationMessage, this.firstInvalidField());
      this.profileConfirm?.focus();
      return;
    }
    if (this.profileConfirm) this.profileConfirm.disabled = true;
    let available = true;
    try {
      try {
        const response = await fetch(
          `/settings?__mirador=settings&check_profile=${encodeURIComponent(name)}`,
          {
            headers: { accept: "application/json" },
            credentials: "same-origin",
            cache: "no-store",
          },
        );
        if (response.ok) {
          const result = (await response.json()) as {
            available?: boolean;
            error?: string;
          };
          if (result.available === false) {
            this.showProfileError(
              result.error || "profile 已存在，请换一个名称",
            );
            this.profileInput.focus();
            this.profileInput.select();
            available = false;
          }
        }
      } catch {
        // Fall back to the POST validation response when the precheck fails.
      }
    } finally {
      if (this.profileConfirm) this.profileConfirm.disabled = false;
    }
    if (!available) return;
    let hidden = this.form.querySelector<HTMLInputElement>(
      'input[name="profile_name"]',
    );
    if (!hidden) {
      hidden = document.createElement("input");
      hidden.type = "hidden";
      hidden.name = "profile_name";
      this.form.appendChild(hidden);
    }
    hidden.value = name;
    this.profileConfirmed = true;
    this.clearPageError();
    const submitter = this.pendingSubmitter;
    const changes = this.collectFinalChanges();
    if (this.confirmDialog && this.confirmDialogForm && changes.length > 0) {
      if (this.profileDialog?.open) this.profileDialog.close();
      this.openConfirmDialog(submitter, changes);
      return;
    }
    this.pendingSubmitter = submitter;
    await this.submitSettings("profile");
  }

  mount(): void {
    this.navigation?.addEventListener?.("navigate", (event) => {
      if (event.navigationType === "reload") this.skipLockOnUnload = true;
    });
    try {
      const parsed = JSON.parse(this.baselineInput?.value || "{}") as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        this.baselineValues = parsed as Record<string, string>;
      }
    } catch {
      this.baselineValues = {};
    }
    for (const element of this.editableFields()) {
      this.initialFields.set(element.name, this.fieldState(element));
    }
    this.bindFormEvents();
    this.bindSubmit();
    this.bindConfirmDialog();
    this.bindProfileDialog();
    this.restoreDialogState();
    this.bindLifecycle();
  }

  bindFormEvents(): void {
    this.form
      ?.querySelector<HTMLInputElement>('input[name="tls_clear"]')
      ?.addEventListener("change", () => this.syncTlsClearState());
    this.syncTlsClearState();
    this.updateSummaryFlags();
    this.form?.addEventListener("input", (event) => {
      this.syncSizeInputs();
      this.updateSummaryFlags();
      const target = event.target;
      if (!(
        target instanceof HTMLInputElement ||
        target instanceof HTMLSelectElement ||
        target instanceof HTMLTextAreaElement
      ))
        return;
      if (target.type === "hidden" || target.type === "file") return;
      if (target.getAttribute("aria-invalid") === "true") {
        const sizeInput = this.sizeInputFor(target);
        const element = sizeInput ?? target;
        const sizeBase = this.sizeBaseName(target);
        this.setFieldError(
          element,
          sizeBase
            ? this.validateSizeField(sizeBase)
            : this.validateFieldElement(target),
        );
      }
    });
    this.form?.addEventListener("change", (event) => {
      this.syncSizeInputs();
      this.updateSummaryFlags();
      const target = event.target;
      if (!(
        target instanceof HTMLInputElement ||
        target instanceof HTMLSelectElement ||
        target instanceof HTMLTextAreaElement
      ))
        return;
      if (
        target.type === "hidden" ||
        target.type === "file" ||
        target.type === "checkbox"
      )
        return;
      const sizeInput = this.sizeInputFor(target);
      const element = sizeInput ?? target;
      const sizeBase = this.sizeBaseName(target);
      this.setFieldError(
        element,
        sizeBase
          ? this.validateSizeField(sizeBase)
          : this.validateFieldElement(target),
      );
    });
    this.form?.addEventListener("focusout", (event) => {
      const target = event.target;
      if (!(
        target instanceof HTMLInputElement ||
        target instanceof HTMLSelectElement ||
        target instanceof HTMLTextAreaElement
      ))
        return;
      if (
        target.type === "hidden" ||
        target.type === "file" ||
        target.type === "checkbox"
      )
        return;
      const sizeInput = this.sizeInputFor(target);
      const element = sizeInput ?? target;
      const sizeBase = this.sizeBaseName(target);
      this.setFieldError(
        element,
        sizeBase
          ? this.validateSizeField(sizeBase)
          : this.validateFieldElement(target),
      );
    });
  }

  bindSubmit(): void {
    this.form?.addEventListener("submit", (event) => {
      event.preventDefault();
      this.keepUnlocked = true;
      if (!this.form || this.saving) return;
      this.syncSizeInputs();
      if (this.validateAll()) return;
      const submitter = (event as SubmitEvent).submitter;
      const buttonSubmitter =
        submitter instanceof HTMLButtonElement ? submitter : null;
      if (this.profileDialog && this.profileInput && !this.profileConfirmed) {
        this.pendingSubmitter = buttonSubmitter;
        this.clearPageError();
        const restarting = this.pendingSubmitter?.value === "restart";
        if (this.profileConfirm)
          this.profileConfirm.textContent = restarting
            ? "创建并重启"
            : "创建并保存";
        this.showProfileError("");
        if (typeof this.profileDialog.showModal === "function") {
          if (!this.profileDialog.open) this.profileDialog.showModal();
        } else {
          this.profileDialog.setAttribute("open", "");
        }
        window.setTimeout(() => {
          this.profileInput?.focus();
          this.profileInput?.select();
        }, 0);
        return;
      }
      if (this.confirmDialog && this.confirmDialogForm) {
        const changes = this.collectFinalChanges();
        if (changes.length > 0) {
          this.openConfirmDialog(buttonSubmitter, changes);
          return;
        }
      }
      this.pendingSubmitter = buttonSubmitter;
      void this.submitSettings("confirm");
    });
  }

  bindConfirmDialog(): void {
    this.confirmDialogForm?.addEventListener("submit", (event) => {
      event.preventDefault();
      this.confirmChanges();
    });
    this.confirmCancel?.addEventListener("click", () =>
      this.closeConfirmDialog(),
    );
    this.confirmConfirm?.addEventListener("click", () => this.confirmChanges());
    this.confirmDialog?.addEventListener("cancel", (event) => {
      if (this.saving) {
        event.preventDefault();
        return;
      }
      this.pendingSubmitter = null;
      this.showConfirmError("");
    });
    this.confirmGoto?.addEventListener("click", () => {
      const target = this.confirmFieldTarget;
      if (!target) return;
      this.showConfirmError("");
      if (this.confirmDialog?.open) this.confirmDialog.close();
      this.revealField(target);
      target.focus();
    });
  }

  bindProfileDialog(): void {
    this.profileDialogForm?.addEventListener("submit", (event) => {
      event.preventDefault();
      this.confirmProfileDialog();
    });
    this.profileCancel?.addEventListener("click", () =>
      this.closeProfileDialog(),
    );
    this.profileConfirm?.addEventListener("click", () =>
      this.confirmProfileDialog(),
    );
    this.profileDialog?.addEventListener("cancel", (event) => {
      if (this.saving) {
        event.preventDefault();
        return;
      }
      this.pendingSubmitter = null;
      this.profileConfirmed = false;
      this.showProfileError("");
    });
    this.profileGoto?.addEventListener("click", () => {
      const target = this.profileFieldTarget;
      if (!target) return;
      this.showProfileError("");
      this.profileConfirmed = false;
      if (this.profileDialog?.open) this.profileDialog.close();
      this.revealField(target);
      target.focus();
    });
    this.profileInput?.addEventListener("input", () =>
      this.showProfileError(""),
    );
  }

  restoreDialogState(): void {
    if (this.profileDialog?.dataset.open === "1") {
      const action =
        this.profileDialog.dataset.pendingAction === "restart"
          ? "restart"
          : "save";
      this.pendingSubmitter =
        this.form?.querySelector<HTMLButtonElement>(
          `button[type="submit"][value="${action}"]`,
        ) ?? null;
      if (this.profileConfirm)
        this.profileConfirm.textContent =
          action === "restart" ? "创建并重启" : "创建并保存";
      const initialField = this.profileDialog.dataset.dialogField || "";
      const initialMessage =
        this.profileError && !this.profileError.hidden
          ? this.profileError.textContent || ""
          : "";
      if (initialMessage) {
        const field = this.applyServerFieldError(initialField, initialMessage);
        this.showProfileError(
          initialMessage,
          field === this.profileInput ? null : field,
        );
      }
      if (typeof this.profileDialog.showModal === "function") {
        if (!this.profileDialog.open) this.profileDialog.showModal();
      } else {
        this.profileDialog.setAttribute("open", "");
      }
      window.setTimeout(() => {
        this.profileInput?.focus();
        this.profileInput?.select();
      }, 0);
    }
    if (this.confirmDialog?.dataset.openConfirm === "1") {
      const action =
        this.confirmDialog.dataset.confirmAction === "restart"
          ? "restart"
          : "save";
      this.pendingSubmitter =
        this.form?.querySelector<HTMLButtonElement>(
          `button[type="submit"][value="${action}"]`,
        ) ?? null;
      if (this.confirmConfirm)
        this.confirmConfirm.textContent =
          action === "restart" ? "确认保存并重启" : "确认保存";
      const initialField = this.confirmDialog.dataset.confirmField || "";
      const initialMessage =
        this.confirmError && !this.confirmError.hidden
          ? this.confirmError.textContent || ""
          : "";
      if (initialMessage) {
        const field = this.applyServerFieldError(initialField, initialMessage);
        this.showConfirmError(
          initialMessage,
          field === this.profileInput ? null : field,
        );
      }
      this.renderConfirmChanges(this.collectFinalChanges());
      if (typeof this.confirmDialog.showModal === "function") {
        if (!this.confirmDialog.open) this.confirmDialog.showModal();
      } else {
        this.confirmDialog.setAttribute("open", "");
      }
    }
  }

  bindLifecycle(): void {
    window.addEventListener("pagehide", () => this.lock());
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) window.location.reload();
    });
    if (Number.isFinite(this.sessionMs) && this.sessionMs > 0) {
      window.setTimeout(() => {
        this.keepUnlocked = true;
        showSessionEnded(
          `设置链接已失效，请重新运行 ${settingsLinkCommand()} 生成新链接。`,
        );
      }, this.sessionMs);
    }
    document
      .querySelectorAll<HTMLButtonElement>("[data-copy-config]")
      .forEach((button) => {
        button.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          const target = document.querySelector<HTMLElement>(
            button.dataset.copyConfig || "",
          );
          const text = target?.textContent?.trim() || "";
          if (!text) return;
          void copyWithFeedback(button, text, {
            onError: () => showToast("复制失败"),
          });
        });
      });
    document
      .querySelectorAll<HTMLInputElement>(".path-picker-file")
      .forEach((input) => {
        const button = input.closest<HTMLElement>(".path-picker-button");
        const label = button?.querySelector<HTMLElement>(".path-picker-label");
        input.addEventListener("change", () => {
          const file = input.files?.[0];
          const name = file?.name || "";
          if (label) label.textContent = name || "选择文件";
          button?.classList.toggle("has-file", Boolean(name));
          if (button) {
            if (name) button.title = `将上传：${name}`;
            else
              button.title = input.name.includes("tls_")
                ? "选择文件上传"
                : "选择本机可执行文件上传";
          }
        });
      });
    document
      .querySelectorAll<HTMLInputElement>(
        'form.settings-form input[inputmode="numeric"]',
      )
      .forEach((input) => {
        input.addEventListener("focus", () => {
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
}
