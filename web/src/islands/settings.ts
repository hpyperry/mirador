import { enableHelpTips } from "../help-tip";
import { mountSettingsHelp } from "./settings-help";
import { SettingsController } from "./settings-controller";
import { GlobalSettingsController } from "./global-settings-controller";

export function mountSettings(): void {
  const page = document.getElementById("settings-page");
  if (!page) return;
  enableHelpTips(page);
  mountSettingsHelp(page);
  if (document.getElementById("global-settings-form")) {
    new GlobalSettingsController().mount();
  } else {
    new SettingsController().mount();
  }
}
