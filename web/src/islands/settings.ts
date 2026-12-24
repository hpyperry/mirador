import { enableHelpTips } from "../help-tip";
import { mountSettingsHelp } from "./settings-help";
import { SettingsController } from "./settings-controller";

export function mountSettings(): void {
  const page = document.getElementById("settings-page");
  if (!page) return;
  enableHelpTips(page);
  mountSettingsHelp(page);
  new SettingsController().mount();
}
