/**
 * Per-field `?` explanations on the standalone settings page (#224).
 *
 * The trigger, panel content and ARIA wiring are rendered on the server, so
 * the page still exposes every explanation without JavaScript. This module
 * only adds the interaction layer:
 *
 * - desktop: hover or keyboard focus opens a floating panel anchored below the
 *   current field control; moving into the panel keeps it open, leaving it or
 *   the field closes after a 170 ms grace delay;
 * - click pins the panel; clicking the trigger again, the close button, an
 *   outside click, Escape, scrolling or resizing dismisses it;
 * - narrow screens (<= 720px): a click expands the panel inline directly below
 *   the field instead of floating over the next one;
 * - Escape / the close button return focus to the trigger; only one panel is
 *   open at a time. Dismissal is coordinated with other layers via
 *   `pushLayer` so Escape closes the help panel before an underlying dialog.
 */
import { pushLayer } from "../ui/layers";

type HelpTrigger = HTMLButtonElement;
type HelpPanel = HTMLElement;

interface ActiveHelp {
  trigger: HelpTrigger;
  panel: HelpPanel;
  item: HTMLElement | null;
  pinned: boolean;
  inline: boolean;
  source: "hover" | "focus" | "click";
}

const HIDE_DELAY_MS = 170;
const NARROW_QUERY = "(max-width: 720px)";
const FLOAT_PAD = 12;

function itemFor(trigger: HelpTrigger): HTMLElement | null {
  return trigger.closest<HTMLElement>(
    ".settings-field, .settings-check, .plugin-card",
  );
}

function controlFor(trigger: HelpTrigger): HTMLElement {
  const item = itemFor(trigger);
  if (item?.classList.contains("plugin-card")) {
    return (
      item.querySelector<HTMLElement>(".fmt-card-head") ??
      item.querySelector<HTMLElement>(".plugin-card-row") ??
      item
    );
  }
  const field = trigger.closest<HTMLElement>(".settings-field");
  if (field) {
    return (
      field.querySelector<HTMLElement>(".settings-size-field, .path-picker") ??
      field.querySelector<HTMLElement>(
        'input:not([type="hidden"]):not([type="file"]), select, textarea',
      ) ??
      field
    );
  }
  const check = trigger.closest<HTMLElement>(".settings-check");
  return check ?? item ?? trigger;
}

function hasSelectionInside(node: Node): boolean {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.toString().trim())
    return false;
  return (
    node.contains(selection.anchorNode) || node.contains(selection.focusNode)
  );
}

/**
 * Anchor the floating panel to the bottom edge of the current field control
 * (or above the trigger when there is not enough room below). The panel is
 * `position: fixed`, so it never changes the form layout on desktop.
 */
function positionFloating(trigger: HelpTrigger, panel: HelpPanel): void {
  const triggerRect = trigger.getBoundingClientRect();
  const panelRect = panel.getBoundingClientRect();
  const controlRect = controlFor(trigger).getBoundingClientRect();
  const left = Math.max(
    FLOAT_PAD,
    Math.min(window.innerWidth - panelRect.width - FLOAT_PAD, triggerRect.left),
  );
  let top: number;
  let placement: "below" | "above";
  if (
    controlRect.bottom + 10 + panelRect.height <=
    window.innerHeight - FLOAT_PAD
  ) {
    top = controlRect.bottom + 10;
    placement = "below";
  } else if (triggerRect.top - 10 - panelRect.height >= FLOAT_PAD) {
    top = triggerRect.top - 10 - panelRect.height;
    placement = "above";
  } else {
    top = Math.max(
      FLOAT_PAD,
      window.innerHeight - panelRect.height - FLOAT_PAD,
    );
    placement = "above";
  }
  panel.classList.toggle("is-below", placement === "below");
  panel.classList.toggle("is-above", placement === "above");
  panel.style.left = `${Math.round(left)}px`;
  panel.style.top = `${Math.round(top)}px`;
  const arrowX = Math.max(
    20,
    Math.min(
      panelRect.width - 20,
      triggerRect.left + triggerRect.width / 2 - left,
    ),
  );
  panel.style.setProperty("--arrow-x", `${Math.round(arrowX)}px`);
}

/** Open/close state for all `?` panels on the page. */
class HelpController {
  private readonly narrowQuery = window.matchMedia(NARROW_QUERY);
  private active: ActiveHelp | null = null;
  private hideTimer = 0;
  private offLayer: (() => void) | null = null;
  // Restoring focus to the trigger must not fire the focus-open handler again.
  private suppressFocusOpen = false;
  // A focused trigger may scroll itself into view; that scroll must not close
  // the panel the focus just opened.
  private ignoreScrollUntil = 0;

  isNarrow(): boolean {
    return this.narrowQuery.matches;
  }

  cancelHide(): void {
    if (this.hideTimer) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = 0;
    }
  }

  closeHelp(options: { restoreFocus?: boolean } = {}): void {
    this.cancelHide();
    const previous = this.active;
    if (!previous) return;
    this.active = null;
    this.offLayer?.();
    this.offLayer = null;
    previous.panel.classList.remove(
      "is-open",
      "is-floating",
      "is-below",
      "is-above",
      "is-inline",
    );
    previous.panel.hidden = true;
    previous.panel.style.removeProperty("left");
    previous.panel.style.removeProperty("top");
    previous.panel.style.removeProperty("--arrow-x");
    previous.trigger.setAttribute("aria-expanded", "false");
    if (options.restoreFocus && previous.trigger.isConnected) {
      this.suppressFocusOpen = true;
      previous.trigger.focus({ preventScroll: true });
      this.suppressFocusOpen = false;
    }
  }

  hideIfIdle(): void {
    this.hideTimer = 0;
    const active = this.active;
    if (!active || active.pinned) return;
    const { trigger, panel, item, source } = active;
    if (trigger.matches(":hover") || panel.matches(":hover")) return;
    if (
      panel.contains(document.activeElement) ||
      document.activeElement === trigger
    )
      return;
    // Keyboard users may Tab from `?` into the field's own control; keep the
    // explanation available while focus stays anywhere in the same field.
    if (source === "focus" && item?.contains(document.activeElement)) return;
    if (hasSelectionInside(panel) || hasSelectionInside(trigger)) return;
    this.closeHelp();
  }

  scheduleHide(): void {
    this.cancelHide();
    this.hideTimer = window.setTimeout(() => this.hideIfIdle(), HIDE_DELAY_MS);
  }

  openHelp(trigger: HelpTrigger, source: ActiveHelp["source"]): void {
    const panel = document.getElementById(
      trigger.getAttribute("aria-controls") || "",
    );
    if (!(panel instanceof HTMLElement)) return;
    this.cancelHide();
    if (this.active && this.active.trigger === trigger) {
      if (source === "click") this.active.pinned = true;
      return;
    }
    this.closeHelp();
    panel.hidden = false;
    panel.classList.add("is-open");
    const inline = this.isNarrow();
    if (inline) {
      panel.classList.add("is-inline");
    } else {
      panel.classList.add("is-floating");
      positionFloating(trigger, panel);
    }
    trigger.setAttribute("aria-expanded", "true");
    // Only a keyboard focus can auto-scroll the trigger into view; hover and
    // click opens must not swallow the user's very next wheel/touch scroll.
    this.ignoreScrollUntil =
      source === "focus" ? performance.now() + 200 : 0;
    this.active = {
      trigger,
      panel,
      item: itemFor(trigger),
      pinned: source === "click",
      inline,
      source,
    };
    const layerTrigger = trigger;
    const layerPanel = panel;
    this.offLayer = pushLayer({
      id: `field-help:${panel.id}`,
      contains: (target) =>
        layerTrigger.contains(target) ||
        layerPanel.contains(target) ||
        hasSelectionInside(layerPanel),
      onDismiss: (reason) => {
        if (!this.active || this.active.trigger !== layerTrigger) return;
        const focusWasInside =
          layerTrigger.contains(document.activeElement) ||
          layerPanel.contains(document.activeElement);
        this.closeHelp({
          restoreFocus: reason === "escape" && focusWasInside,
        });
      },
    });
  }

  bindTriggerEvents(trigger: HelpTrigger, panel: HelpPanel): void {
    trigger.addEventListener("mouseenter", () => {
      if (this.isNarrow()) return;
      if (this.active?.pinned && this.active.trigger !== trigger) return;
      if (!this.active || this.active.trigger !== trigger)
        this.openHelp(trigger, "hover");
    });
    trigger.addEventListener("mouseleave", () => {
      if (this.active?.trigger === trigger && !this.active.pinned)
        this.scheduleHide();
    });
    trigger.addEventListener("focus", () => {
      if (this.suppressFocusOpen || this.isNarrow()) return;
      if (this.active?.pinned && this.active.trigger !== trigger) return;
      if (this.active?.trigger === trigger) return;
      this.closeHelp();
      this.openHelp(trigger, "focus");
    });
    trigger.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (this.active?.trigger === trigger) {
        if (this.active.pinned) this.closeHelp({ restoreFocus: true });
        else {
          this.active.pinned = true;
          this.active.source = "click";
          this.ignoreScrollUntil = 0;
        }
      } else {
        this.openHelp(trigger, "click");
      }
    });

    panel.addEventListener("mouseenter", () => this.cancelHide());
    panel.addEventListener("mouseleave", () => {
      if (this.active?.panel === panel && !this.active.pinned)
        this.scheduleHide();
    });
    panel.addEventListener("focusin", () => this.cancelHide());
    panel.addEventListener("focusout", (event) => {
      const active = this.active;
      if (!active || active.panel !== panel || active.pinned) return;
      const next = event.relatedTarget;
      if (
        next instanceof Node &&
        (panel.contains(next) ||
          active.trigger.contains(next) ||
          active.item?.contains(next))
      ) {
        return;
      }
      this.scheduleHide();
    });
    panel.addEventListener("click", (event) => {
      const target = event.target;
      if (target instanceof Element && target.closest(".field-help__close")) {
        event.preventDefault();
        this.closeHelp({ restoreFocus: true });
      }
    });
  }

  /**
   * Leaving the field's own control (for keyboard-opened panels) or the panel
   * itself schedules the same 170 ms grace delay.
   */
  onDocumentFocusOut(event: FocusEvent): void {
    const active = this.active;
    if (!active || active.pinned || active.source !== "focus") return;
    const next = event.relatedTarget;
    if (
      next instanceof Node &&
      (active.trigger.contains(next) ||
        active.panel.contains(next) ||
        active.item?.contains(next))
    ) {
      return;
    }
    this.scheduleHide();
  }

  dismissFloating(): void {
    if (this.active && !this.active.inline) this.closeHelp();
  }

  bindWindowDismiss(): void {
    window.addEventListener(
      "scroll",
      () => {
        if (performance.now() < this.ignoreScrollUntil) return;
        this.dismissFloating();
      },
      { passive: true },
    );
    window.addEventListener("resize", () => this.dismissFloating());
    this.narrowQuery.addEventListener?.("change", () => this.closeHelp());
  }

  bindDetails(root: ParentNode): void {
    root.querySelectorAll("details").forEach((details) => {
      details.addEventListener("toggle", () => {
        if (
          this.active &&
          !details.open &&
          details.contains(this.active.trigger)
        )
          this.closeHelp();
      });
    });
  }
}

export function mountSettingsHelp(root: ParentNode = document): void {
  const triggers = Array.from(
    root.querySelectorAll<HelpTrigger>(".field-help-trigger"),
  );
  if (triggers.length === 0) return;
  const controller = new HelpController();
  for (const trigger of triggers) {
    const panelId = trigger.getAttribute("aria-controls") || "";
    const panel = panelId ? document.getElementById(panelId) : null;
    if (!panel) continue;
    controller.bindTriggerEvents(trigger, panel);
  }
  document.addEventListener(
    "focusout",
    (event) => controller.onDocumentFocusOut(event),
    true,
  );
  controller.bindWindowDismiss();
  controller.bindDetails(root);
}
