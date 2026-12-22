//! Running-state values shown by the settings page (actual ports, editable
//! root, per-root trust resolution). Split out of `settings_ui.rs` to keep the
//! page handler readable and the file-size baseline in check.

use super::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum PortField {
    Main,
    Html,
    Settings,
}

fn startup_port(snapshot: &RuntimeSnapshot, field: PortField) -> Option<u16> {
    match field {
        PortField::Main => Some(snapshot.startup.port),
        PortField::Html => snapshot.startup.html_port,
        PortField::Settings => snapshot.startup.settings_port,
    }
}

fn effective_port(snapshot: &RuntimeSnapshot, field: PortField) -> Option<u16> {
    match field {
        PortField::Main => Some(snapshot.effective.port),
        PortField::Html => snapshot.effective.html_port,
        PortField::Settings => snapshot.effective.settings_port,
    }
}

fn actual_port(snapshot: &RuntimeSnapshot, field: PortField) -> Option<u16> {
    match field {
        PortField::Main => Some(snapshot.running.main_port),
        PortField::Html => snapshot.running.html_port,
        PortField::Settings => snapshot.running.settings_port,
    }
}

fn baseline_port(baseline: &StoredSettings, field: PortField) -> Option<u16> {
    match field {
        PortField::Main => baseline.port,
        PortField::Html => baseline.html_port,
        PortField::Settings => baseline.settings_port,
    }
}

fn port_flag(field: PortField) -> &'static str {
    match field {
        PortField::Main => "port",
        PortField::Html => "html_port",
        PortField::Settings => "settings_port",
    }
}

/// Requested value that the form edits: the saved profile value (when a
/// profile exists and no CLI flag overrides this field this run), otherwise
/// the launch configuration. Keeping the profile value as the source means a
/// pending save-only value stays visible and editable even if the on-demand
/// settings process is restarted before the main process.
fn editor_port(
    snapshot: &RuntimeSnapshot,
    field: PortField,
    baseline: &StoredSettings,
    explicit_overrides: &HashSet<String>,
    has_profile: bool,
) -> Option<u16> {
    let startup = startup_port(snapshot, field);
    let stored = baseline_port(baseline, field);
    let overridden = explicit_overrides.contains(port_flag(field)) && stored != startup;
    if has_profile && !overridden {
        stored
    } else {
        effective_port(snapshot, field)
    }
}

/// Value rendered in a port input. The page starts from what the running
/// process actually bound (main-port fallback, auto-assigned HTML / settings
/// ports); a save-only edit that changes the requested configuration is
/// rendered instead until a restart applies it.
pub(super) fn displayed_port(
    snapshot: &RuntimeSnapshot,
    field: PortField,
    baseline: &StoredSettings,
    explicit_overrides: &HashSet<String>,
    has_profile: bool,
) -> Option<u16> {
    let editor = editor_port(snapshot, field, baseline, explicit_overrides, has_profile);
    if editor == startup_port(snapshot, field) {
        actual_port(snapshot, field).or(editor)
    } else {
        editor
    }
}

pub(super) fn displayed_port_string(
    snapshot: &RuntimeSnapshot,
    field: PortField,
    baseline: &StoredSettings,
    explicit_overrides: &HashSet<String>,
    has_profile: bool,
) -> String {
    displayed_port(snapshot, field, baseline, explicit_overrides, has_profile)
        .map(|port| port.to_string())
        .unwrap_or_default()
}

/// Keep untouched auto ports (`html_port` / `settings_port` left empty) as
/// "auto" instead of persisting the actual port that happened to be bound.
/// The rendered fields show the actual number, so compare against that
/// baseline: only a different number is a real edit.
pub(super) fn preserve_auto_ports(
    stored: &mut StoredSettings,
    snapshot: &RuntimeSnapshot,
    baseline: &StoredSettings,
    explicit_overrides: &HashSet<String>,
    has_profile: bool,
) {
    for field in [PortField::Html, PortField::Settings] {
        let auto =
            editor_port(snapshot, field, baseline, explicit_overrides, has_profile).is_none();
        let shown = displayed_port(snapshot, field, baseline, explicit_overrides, has_profile);
        if auto && baseline_port(stored, field) == shown {
            match field {
                PortField::Html => stored.html_port = None,
                PortField::Settings => stored.settings_port = None,
                PortField::Main => {}
            }
        }
    }
}

/// Trust/security values to persist for the root being saved. With a root
/// change the checkbox values on screen belong to the root currently running:
/// untouched fields keep the new root's existing trust.toml entry (or the
/// built-in defaults), while fields the user changed are persisted as entered.
pub(super) fn saved_trust_values(
    trusted: bool,
    security_level: u8,
    snapshot: &RuntimeSnapshot,
    new_root: &Path,
) -> (bool, u8) {
    if new_root == snapshot.running.root {
        return (trusted, security_level);
    }
    let (stored_trusted, stored_level) = trust::stored_for_root(new_root);
    let trusted = if trusted != snapshot.trusted {
        trusted
    } else {
        stored_trusted.unwrap_or(false)
    };
    let security_level = if security_level != snapshot.security_level {
        security_level
    } else {
        stored_level.unwrap_or(0)
    };
    (trusted, security_level)
}

/// Initial trust/security values for the root shown in the form. They follow
/// the running instance while the form still points at the running root (an
/// explicit trust flag wins), and the target root's own trust.toml entry once
/// the root is being changed or was already saved for the next start.
pub(super) fn editor_trust_values(
    snapshot: &RuntimeSnapshot,
    editor_root: &Path,
    explicit_overrides: &std::collections::HashSet<String>,
    trust_baseline: (Option<bool>, Option<u8>),
) -> (bool, u8) {
    if editor_root != snapshot.running.root {
        return (
            trust_baseline.0.unwrap_or(false),
            trust_baseline.1.unwrap_or(0),
        );
    }
    let trust_flag =
        explicit_overrides.contains("trust") || explicit_overrides.contains("untrusted");
    let trusted = if trust_flag && trust_baseline.0 != Some(snapshot.trusted) {
        snapshot.trusted
    } else {
        trust_baseline.0.unwrap_or(snapshot.trusted)
    };
    let security_level = if explicit_overrides.contains("security_level") {
        snapshot.security_level
    } else {
        trust_baseline.1.unwrap_or(snapshot.security_level)
    };
    (trusted, security_level)
}

fn status_row(id: &str, label: &str, value: &str, hint: &str) -> String {
    let hint = if hint.is_empty() {
        String::new()
    } else {
        format!(
            "<span class=\"settings-config-state\">{}</span>",
            escape_html(hint)
        )
    };
    format!(
        "<div class=\"settings-config-row\"><dt>{label}</dt><dd><code class=\"settings-config-inline\" id=\"{id}\">{}</code>{hint}</dd></div>",
        escape_html(value)
    )
}

fn status_path_row(id: &str, label: &str, path: &str) -> String {
    format!(
        "<div class=\"settings-config-row\"><dt>{label}</dt><dd><code class=\"settings-config-path\" id=\"{id}\" title=\"{path}\">{path}</code></dd></div>",
        path = escape_html(path)
    )
}

/// Left half of the runtime card: what this process actually serves.
fn running_status_rows(state: &AppState, snapshot: &RuntimeSnapshot) -> String {
    let running = &snapshot.running;
    let running_root = running.root.to_string_lossy().to_string();
    let main_hint = if snapshot.startup.port != running.main_port {
        format!("由 {} 自动回退", snapshot.startup.port)
    } else {
        String::new()
    };
    let html_value = match running.html_port {
        Some(port) => {
            let hint = match snapshot.startup.html_port {
                None => "自动分配".to_string(),
                Some(requested) if requested != port => format!("由 {requested} 自动回退"),
                Some(_) => String::new(),
            };
            status_row(
                "settings-running-html-port",
                "HTML 第二 origin 端口",
                &port.to_string(),
                &hint,
            )
        }
        None => {
            let reason = if state.safe {
                "安全模式未启用"
            } else if state.trust.trusted {
                "信任根未启用"
            } else {
                "未能绑定，未信任 HTML 回退源码页"
            };
            status_row(
                "settings-running-html-port",
                "HTML 第二 origin 端口",
                "—",
                reason,
            )
        }
    };
    let settings_value = running
        .settings_port
        .map(|port| port.to_string())
        .unwrap_or_else(|| "—".to_string());
    let settings_hint = match (snapshot.startup.settings_port, running.settings_port) {
        (None, Some(_)) => "自动分配".to_string(),
        (Some(requested), Some(port)) if requested != port => format!("由 {requested} 自动回退"),
        _ => String::new(),
    };
    format!(
        "{}{}{}{}",
        status_path_row("settings-running-root", "根目录", &running_root),
        status_row(
            "settings-running-main-port",
            "监听端口",
            &running.main_port.to_string(),
            &main_hint
        ),
        html_value,
        status_row(
            "settings-running-settings-port",
            "设置页端口",
            &settings_value,
            &settings_hint
        ),
    )
}

/// Right half of the runtime card: the profile values the next start will use,
/// plus a summary of what still needs a restart.
fn saved_status_section(
    state: &AppState,
    snapshot: &RuntimeSnapshot,
    has_saved: bool,
    baseline: &crate::settings::StoredSettings,
) -> String {
    if !has_saved {
        return "<dl class=\"settings-config-rows\"><div class=\"settings-config-row\"><dt>状态</dt><dd><span class=\"settings-config-state is-pending\" id=\"settings-saved-state\">尚未保存</span></dd></div></dl><p class=\"settings-config-footnote\" id=\"settings-pending-summary\">保存后写入 Profile，重启后生效；只保存不会改变当前运行。</p>".to_string();
    }
    let running = &snapshot.running;
    let saved_root = baseline.root.clone().unwrap_or_default();
    let saved_main = baseline
        .port
        .map(|port| port.to_string())
        .unwrap_or_default();
    let saved_html = baseline
        .html_port
        .map(|port| port.to_string())
        .unwrap_or_else(|| "自动".to_string());
    let saved_settings = baseline
        .settings_port
        .map(|port| port.to_string())
        .unwrap_or_else(|| "自动".to_string());
    let mut pending: Vec<&str> = Vec::new();
    if saved_root != running.root.to_string_lossy() {
        pending.push("根目录");
    }
    if baseline.port != Some(running.main_port) {
        pending.push("监听端口");
    }
    if baseline.html_port.is_some()
        && baseline.html_port != running.html_port
        && !state.safe
        && !state.trust.trusted
    {
        pending.push("HTML 第二 origin 端口");
    }
    if baseline.settings_port.is_some() && baseline.settings_port != running.settings_port {
        pending.push("设置页端口");
    }
    let summary = if pending.is_empty() {
        "已保存配置与当前运行一致；自动端口按每次启动的实际绑定值分配。".to_string()
    } else {
        format!(
            "已保存待重启：{}。重启前当前实例仍按“当前运行”提供服务。",
            pending.join("、")
        )
    };
    format!(
        "<dl class=\"settings-config-rows\">{}{}{}{}</dl><p class=\"settings-config-footnote\" id=\"settings-pending-summary\">{}</p>",
        status_path_row("settings-saved-root", "根目录", &saved_root),
        status_row("settings-saved-main-port", "监听端口", &saved_main, ""),
        status_row(
            "settings-saved-html-port",
            "HTML 第二 origin 端口",
            &saved_html,
            ""
        ),
        status_row(
            "settings-saved-settings-port",
            "设置页端口",
            &saved_settings,
            ""
        ),
        escape_html(&summary)
    )
}

/// The "当前运行 / 已保存待重启" card. Ports and the root are the settings the
/// running process cannot change without a restart, so the page must show both
/// the actual values and the profile values that the next start will use.
pub(super) fn runtime_status_html(
    state: &AppState,
    snapshot: &RuntimeSnapshot,
    has_saved: bool,
    baseline: &crate::settings::StoredSettings,
) -> String {
    format!(
        "<section class=\"settings-config-banner\" id=\"settings-runtime-banner\">\
         <div class=\"settings-config-head\"><span class=\"settings-config-icon\">{icon}</span>\
         <div class=\"settings-config-heading\"><span class=\"settings-config-title\">运行状态</span>\
         <span class=\"settings-config-footnote\">端口显示当前实例启动时的实际绑定值（含自动回退/自动分配）；只保存不会改变当前运行。</span></div></div>\
         <div class=\"settings-config-grid\">\
         <section class=\"settings-config-section\"><div class=\"settings-config-section-head\"><h2 class=\"settings-config-label\">当前运行</h2><span class=\"settings-config-note\">重启前保持不变</span></div>\
         <dl class=\"settings-config-rows\">{running_rows}</dl></section>\
         <section class=\"settings-config-section\"><div class=\"settings-config-section-head\"><h2 class=\"settings-config-label\">已保存待重启</h2><span class=\"settings-config-state is-saved\">Profile</span></div>\
         {saved_section}</section>\
         </div></section>",
        icon = icon("info"),
        running_rows = running_status_rows(state, snapshot),
        saved_section = saved_status_section(state, snapshot, has_saved, baseline),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::Parser;

    fn snapshot(
        cli: &Cli,
        main_port: u16,
        html_port: Option<u16>,
        settings_port: Option<u16>,
    ) -> RuntimeSnapshot {
        let root = PathBuf::from("/srv/site");
        let effective = EffectiveSettings::from_cli(cli, &root);
        RuntimeSnapshot {
            startup: effective.clone(),
            effective,
            running: RunningState {
                root,
                main_port,
                html_port,
                settings_port,
            },
            trusted: false,
            security_level: 0,
            listening_tls: false,
            default_root: None,
        }
    }

    #[test]
    fn displayed_port_prefers_actual_values_then_pending_saves() {
        let cli =
            Cli::try_parse_from(["mirador", "--port", "8000", "--html-port", "8002"]).unwrap();
        let snapshot = snapshot(&cli, 8001, Some(8003), Some(8004));
        let baseline = StoredSettings {
            port: Some(8000),
            html_port: Some(8002),
            ..StoredSettings::default()
        };
        let explicit = HashSet::new();
        assert_eq!(
            displayed_port(&snapshot, PortField::Main, &baseline, &explicit, true),
            Some(8001)
        );
        assert_eq!(
            displayed_port(&snapshot, PortField::Html, &baseline, &explicit, true),
            Some(8003)
        );
        assert_eq!(
            displayed_port(&snapshot, PortField::Settings, &baseline, &explicit, true),
            Some(8004)
        );
        // A save-only edit remains the editable value after a settings-process
        // restart (startup snapshot is still 8000, saved profile is 9000).
        let mut saved = baseline.clone();
        saved.port = Some(9000);
        assert_eq!(
            displayed_port(&snapshot, PortField::Main, &saved, &explicit, true),
            Some(9000)
        );
        // An explicit CLI flag overrides the saved profile for this run.
        let mut explicit = HashSet::new();
        explicit.insert("port".to_string());
        assert_eq!(
            displayed_port(&snapshot, PortField::Main, &saved, &explicit, true),
            Some(8001)
        );
        // Ephemeral instances have no saved profile baseline.
        assert_eq!(
            displayed_port(&snapshot, PortField::Main, &saved, &HashSet::new(), false),
            Some(8001)
        );
    }

    #[test]
    fn auto_ports_stay_auto_until_the_actual_value_is_edited() {
        let cli = Cli::try_parse_from(["mirador", "--port", "8000"]).unwrap();
        let snapshot = snapshot(&cli, 8001, Some(8002), Some(8003));
        let baseline = StoredSettings {
            port: Some(8000),
            ..StoredSettings::default()
        };
        let explicit = HashSet::new();
        let mut stored = StoredSettings {
            port: Some(8001),
            html_port: Some(8002),
            settings_port: Some(8003),
            ..StoredSettings::default()
        };
        preserve_auto_ports(&mut stored, &snapshot, &baseline, &explicit, true);
        assert_eq!(stored.port, Some(8001));
        assert_eq!(stored.html_port, None);
        assert_eq!(stored.settings_port, None);
        let mut edited = StoredSettings {
            port: Some(8001),
            html_port: Some(9002),
            ..StoredSettings::default()
        };
        preserve_auto_ports(&mut edited, &snapshot, &baseline, &explicit, true);
        assert_eq!(edited.html_port, Some(9002));
        assert_eq!(edited.settings_port, None);
    }
}
