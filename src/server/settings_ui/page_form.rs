use super::*;

/// Which dialog a failed settings save belongs to when rendered as HTML.
#[derive(Clone, Copy)]
pub(super) enum SaveErrorDialog {
    Confirm,
    Profile,
}

impl SaveErrorDialog {
    fn name(self) -> &'static str {
        match self {
            SaveErrorDialog::Confirm => "confirm",
            SaveErrorDialog::Profile => "profile",
        }
    }
}

/// Settings saves from the confirmation flow submit asynchronously with
/// `Accept: application/json`; the same validation branches fall back to a
/// full settings page (with `data-open*` markers) for plain form posts.
pub(super) struct SaveFailure<'a> {
    pub(super) state: &'a AppState,
    pub(super) runtime: &'a RuntimeSettings,
    pub(super) session_ms: u64,
    pub(super) form: &'a HashMap<String, String>,
    pub(super) json: bool,
}

impl SaveFailure<'_> {
    pub(super) async fn respond(
        &self,
        message: &str,
        dialog: SaveErrorDialog,
        status: StatusCode,
    ) -> Response {
        if self.json {
            return save_json_error(message, dialog, status);
        }
        match dialog {
            SaveErrorDialog::Confirm => {
                render_settings_page(
                    self.state,
                    self.runtime,
                    self.session_ms,
                    None,
                    Some(self.form),
                    None,
                    None,
                    Some(message),
                    status,
                )
                .await
            }
            SaveErrorDialog::Profile => {
                render_settings_page(
                    self.state,
                    self.runtime,
                    self.session_ms,
                    None,
                    Some(self.form),
                    None,
                    Some(message),
                    None,
                    status,
                )
                .await
            }
        }
    }
}

/// True when the settings form is submitting in place and expects a JSON
/// outcome instead of a new HTML document.
pub(super) fn wants_json_response(headers: &HeaderMap) -> bool {
    headers
        .get(header::ACCEPT)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| {
            value.split(',').any(|part| {
                part.split(';')
                    .next()
                    .is_some_and(|media| media.trim().eq_ignore_ascii_case("application/json"))
            })
        })
}

pub(super) fn save_json_error(
    message: &str,
    dialog: SaveErrorDialog,
    status: StatusCode,
) -> Response {
    json_response(
        status,
        serde_json::json!({
            "ok": false,
            "error": message,
            "field": settings_error_field(message),
            "dialog": dialog.name(),
        }),
    )
}

/// Early save failures (session/CSRF/origin/multipart) keep the generic error
/// page for plain posts and answer the in-place flow with the same message.
pub(super) async fn settings_save_early_error(
    state: &AppState,
    wants_json: bool,
    status: StatusCode,
    message: &str,
) -> Response {
    if wants_json {
        return save_json_error(message, SaveErrorDialog::Confirm, status);
    }
    error_page(state, status, message, false).await
}

/// Map a server-side settings error back to the form field that caused it, so
/// the page can mark, reveal and focus that field from inside the open dialog.
/// The form owns validation for most values; these mappings cover the checks
/// that only the server can perform (ports, root, TLS, profile, plugin
/// revision) and the server-side echoes of client checks.
pub(super) fn settings_error_field(message: &str) -> Option<&'static str> {
    const FIELDS: &[(&str, &str)] = &[
        ("TLS 证书路径", "tls_cert_path"),
        ("TLS 私钥路径", "tls_key_path"),
        ("不要同时选择 TLS", "tls_cert_path"),
        ("启用 TLS", "tls_cert_path"),
        ("TLS 配置无效", "tls_cert_path"),
        ("无法创建 TLS", "tls_cert_path"),
        ("无法保存 TLS 证书", "tls_cert_path"),
        ("无法保存 TLS 私钥", "tls_key_path"),
        ("请填写 profile 名称", "profile_name"),
        ("profile 名称无效", "profile_name"),
        ("profile 已存在", "profile_name"),
        ("安全级别", "security_level"),
        ("监听地址", "host"),
        ("端口回退次数", "port_tries"),
        ("HTML 第二 origin 端口", "html_port"),
        ("设置页端口", "settings_port"),
        ("端口必须", "port"),
        ("无法监听", "port"),
        ("根目录", "root"),
        ("--max-preview", "max_preview_value"),
        ("--export-max-bytes", "export_max_bytes_value"),
        ("--archive-max-bytes", "archive_max_bytes_value"),
        (
            "--archive-max-extracted-bytes",
            "archive_max_extracted_bytes_value",
        ),
        ("--archive-max-entry-bytes", "archive_max_entry_bytes_value"),
        ("--archive-cache-bytes", "archive_cache_bytes_value"),
        ("--folder-zip-max-bytes", "folder_zip_max_bytes_value"),
        ("--format-max-upload-bytes", "format_max_upload_bytes_value"),
        ("--format-max-output-bytes", "format_max_output_bytes_value"),
        ("压缩包最多条目数", "archive_max_entries"),
        ("搜索单批最多扫描文件数", "search_scan_files"),
        ("搜索单批扫描时间上限", "search_scan_time_ms"),
        ("搜索结果最多组数", "search_max_groups"),
        ("搜索结果最多条数", "search_max_hits"),
        ("搜索单文件最多条数", "search_hits_per_file"),
        ("格式化并发数", "format_max_concurrency"),
        ("导出最大页数", "export_max_pages"),
        ("导出最大深度", "export_max_depth"),
        ("压缩包最大嵌套深度", "archive_max_depth"),
    ];
    FIELDS
        .iter()
        .find(|(needle, _)| message.contains(needle))
        .map(|(_, field)| *field)
}

#[allow(clippy::too_many_arguments)]
/// Config location banner: instance config panel plus the shared global panel.
pub(super) fn settings_config_banner(
    profile_location: Option<&instance::InstanceLocation>,
    instance_ctx: &RuntimeContext,
) -> String {
    let copy_icon = icon("copy");
    let current_panel = match profile_location {
        Some(location) => {
            let settings_path = location.settings_path();
            let saved = settings_path.exists();
            let settings_state = if saved {
                "已保存"
            } else {
                "尚未创建，使用默认值"
            };
            let state_class = if saved { "is-saved" } else { "is-pending" };
            let config_dir = escape_html(&location.config_dir.display().to_string());
            format!(
                "<section class=\"settings-config-section\">\
                 <div class=\"settings-config-section-head\"><h2 class=\"settings-config-label\">实例配置</h2>\
                 <div class=\"settings-config-meta\"><span class=\"settings-config-kind\">共享 profile</span>\
                 <span class=\"settings-config-code\">运行码 <code>{code}</code></span></div></div>\
                 <dl class=\"settings-config-rows\">\
                 <div class=\"settings-config-row\"><dt>Profile</dt><dd><code class=\"settings-config-inline\">{profile_name}</code></dd></div>\
                 <div class=\"settings-config-row\"><dt>配置文件</dt><dd><span class=\"settings-config-file\"><code>settings.toml</code>\
                 <span class=\"settings-config-state {state_class}\">{settings_state}</span></span></dd></div>\
                 <div class=\"settings-config-row\"><dt>配置目录</dt><dd class=\"settings-config-path-row\">\
                 <code class=\"settings-config-path\" id=\"settings-config-path\" title=\"{config_dir}\">{config_dir}</code>\
                 <button class=\"settings-copy-btn\" type=\"button\" data-copy-config=\"#settings-config-path\" aria-label=\"复制实例配置目录\" title=\"复制实例配置目录\">{copy_icon}</button></dd></div>\
                 </dl>\
                 <p class=\"settings-config-footnote\">共享 profile；各实例使用启动时的配置快照，修改后重启生效。</p>\
                 </section>",
                code = escape_html(&instance_ctx.code),
                profile_name = escape_html(&location.display_name()),
                config_dir = config_dir,
                settings_state = settings_state,
                state_class = state_class,
                copy_icon = copy_icon
            )
        }
        None => format!(
            "<section class=\"settings-config-section\">\
             <div class=\"settings-config-section-head\"><h2 class=\"settings-config-label\">实例配置</h2>\
             <div class=\"settings-config-meta\"><span class=\"settings-config-kind is-ephemeral\">临时实例</span>\
             <span class=\"settings-config-code\">运行码 <code>{code}</code></span></div></div>\
             <dl class=\"settings-config-rows\">\
             <div class=\"settings-config-row\"><dt>配置来源</dt><dd><span class=\"settings-config-state is-pending\">内存</span></dd></div>\
             <div class=\"settings-config-row\"><dt>配置文件</dt><dd><span class=\"settings-config-state is-pending\">无</span></dd></div>\
             </dl>\
             </section>",
            code = escape_html(&instance_ctx.code)
        ),
    };
    let shared_panel = format!(
        "<section class=\"settings-config-section settings-config-section-shared\">\
         <div class=\"settings-config-section-head\"><h2 class=\"settings-config-label\">全局共享配置</h2>\
         </div>\
         <dl class=\"settings-config-rows\">\
         <div class=\"settings-config-row\"><dt>插件与格式化器</dt><dd class=\"settings-config-path-row\">\
         <code class=\"settings-config-path\" id=\"settings-plugins-path\" title=\"{plugins}\">{plugins}</code>\
         <button class=\"settings-copy-btn\" type=\"button\" data-copy-config=\"#settings-plugins-path\" aria-label=\"复制插件与格式化器路径\" title=\"复制插件与格式化器路径\">{copy_icon}</button></dd></div>\
         <div class=\"settings-config-row\"><dt>Trust 与安全级别</dt><dd class=\"settings-config-path-row\">\
         <code class=\"settings-config-path\" id=\"settings-trust-path\" title=\"{trust_path}\">{trust_path}</code>\
         <button class=\"settings-copy-btn\" type=\"button\" data-copy-config=\"#settings-trust-path\" aria-label=\"复制 Trust 配置路径\" title=\"复制 Trust 配置路径\">{copy_icon}</button></dd></div>\
         </dl>\
         </section>",
        plugins = escape_html(&settings::plugins_path_display()),
        trust_path = escape_html(&trust::config_path_display()),
        copy_icon = copy_icon
    );
    format!(
        "<div class=\"settings-config-banner\" id=\"settings-config-banner\">\
         <div class=\"settings-config-head\">\
         <span class=\"settings-config-icon\">{icon}</span>\
         <div class=\"settings-config-heading\"><span class=\"settings-config-title\">配置位置</span></div></div>\
         <div class=\"settings-config-grid\">{current_panel}{shared_panel}</div></div>",
        icon = icon("description"),
        current_panel = current_panel,
        shared_panel = shared_panel
    )
}

/// Confirmation and (for ephemeral instances) profile-name dialogs.
pub(super) fn settings_dialogs_html(
    form: Option<&HashMap<String, String>>,
    confirm_error: Option<&str>,
    dialog_error: Option<&str>,
    profile_name_value: &str,
    ephemeral: bool,
) -> (String, String) {
    let confirm_action = match form.and_then(|form| form.get("action")).map(String::as_str) {
        Some("restart") => "restart",
        _ => "save",
    };
    let confirm_field_attr = confirm_error
        .and_then(settings_error_field)
        .map(|field| format!(" data-confirm-field=\"{field}\""))
        .unwrap_or_default();
    let confirm_open_attr = if confirm_error.is_some() {
        format!(
            " data-open-confirm=\"1\" data-confirm-action=\"{confirm_action}\"{confirm_field_attr}"
        )
    } else {
        String::new()
    };
    let confirm_error_hidden = if confirm_error.is_some() {
        ""
    } else {
        " hidden"
    };
    let confirm_error_text = escape_html(confirm_error.unwrap_or(""));
    let confirm_dialog = format!(
        "<dialog class=\"settings-profile-dialog settings-confirm-dialog\" id=\"settings-confirm-dialog\" aria-modal=\"true\" aria-labelledby=\"settings-confirm-title\"{confirm_open_attr}>\
         <form class=\"settings-profile-form\" id=\"settings-confirm-form\" method=\"dialog\">\
         <div class=\"settings-profile-head\"><span class=\"settings-profile-icon\">{icon}</span>\
         <div class=\"settings-profile-heading\"><h2 class=\"settings-profile-title\" id=\"settings-confirm-title\">确认保存设置</h2>\
         <p class=\"settings-profile-desc\" id=\"settings-confirm-desc\">确认后立即写入 Profile。</p></div></div>\
         <div class=\"settings-confirm-groups\" id=\"settings-confirm-changes-list\"></div>\
         <div class=\"settings-dialog-error-area\" id=\"settings-confirm-error-area\"{confirm_error_hidden}>\
         <p class=\"settings-profile-error\" id=\"settings-confirm-error\" role=\"alert\"{confirm_error_hidden}>{confirm_error_text}</p>\
         <button class=\"action settings-dialog-goto\" type=\"button\" id=\"settings-confirm-goto\" hidden>定位到问题字段</button></div>\
         <div class=\"settings-profile-actions\"><button class=\"action\" type=\"button\" id=\"settings-confirm-cancel\">取消</button>\
         <button class=\"action primary\" type=\"button\" id=\"settings-confirm-confirm\">确认保存</button></div>\
         </form></dialog>",
        confirm_open_attr = confirm_open_attr,
        icon = icon("description"),
        confirm_error_hidden = confirm_error_hidden,
        confirm_error_text = confirm_error_text,
    );
    let profile_dialog = if ephemeral {
        let dialog_error_text = dialog_error.unwrap_or("");
        let dialog_error_hidden = if dialog_error.is_some() {
            ""
        } else {
            " hidden"
        };
        let pending_action = match form.and_then(|form| form.get("action")).map(String::as_str) {
            Some("restart") => "restart",
            _ => "save",
        };
        let dialog_field_attr = dialog_error
            .and_then(settings_error_field)
            .map(|field| format!(" data-dialog-field=\"{field}\""))
            .unwrap_or_default();
        let dialog_open_attr = if dialog_error.is_some() {
            format!(" data-open=\"1\" data-pending-action=\"{pending_action}\"{dialog_field_attr}")
        } else {
            String::new()
        };
        let confirm_label = if pending_action == "restart" {
            "创建并重启"
        } else {
            "创建并保存"
        };
        format!(
            "<dialog class=\"settings-profile-dialog\" id=\"settings-profile-dialog\" aria-modal=\"true\" aria-labelledby=\"settings-profile-title\"{dialog_open_attr}>\
             <form class=\"settings-profile-form\" id=\"settings-profile-form\" method=\"dialog\">\
             <div class=\"settings-profile-head\"><span class=\"settings-profile-icon\">{icon}</span>\
             <div class=\"settings-profile-heading\"><h2 class=\"settings-profile-title\" id=\"settings-profile-title\">保存为持久 Profile</h2>\
             <p class=\"settings-profile-desc\">当前实例为临时模式，配置仅保存在内存中。设置名称后将创建共享 Profile，用于后续启动与保存。</p></div></div>\
             <label class=\"settings-field settings-profile-field\"><span>profile 名称</span>\
             <input id=\"settings-profile-input\" value=\"{value}\" maxlength=\"64\" placeholder=\"例如 team-a\" autocomplete=\"off\" spellcheck=\"false\"></label>\
             <div class=\"settings-dialog-error-area\" id=\"settings-profile-error-area\"{dialog_error_hidden}>\
             <p class=\"settings-profile-error\" id=\"settings-profile-error\" role=\"alert\"{dialog_error_hidden}>{dialog_error_text}</p>\
             <button class=\"action settings-dialog-goto\" type=\"button\" id=\"settings-profile-goto\" hidden>定位到问题字段</button></div>\
             <p class=\"settings-profile-hint\">名称仅支持字母、数字、-、_、.，长度不超过 64；不能以 . 结尾或使用系统保留名，且不得与已有 Profile 重名。</p>\
             <div class=\"settings-profile-actions\"><button class=\"action\" type=\"button\" id=\"settings-profile-cancel\">取消</button>\
             <button class=\"action primary\" type=\"button\" id=\"settings-profile-confirm\">{confirm_label}</button></div>\
             </form></dialog>",
            dialog_open_attr = dialog_open_attr,
            icon = icon("description"),
            value = escape_html(profile_name_value),
            dialog_error_hidden = dialog_error_hidden,
            dialog_error_text = escape_html(dialog_error_text),
            confirm_label = confirm_label,
        )
    } else {
        String::new()
    };
    (confirm_dialog, profile_dialog)
}

/// TLS editor values for the settings form.
pub(super) struct TlsEditor {
    pub(super) cert_path: String,
    pub(super) key_path: String,
    pub(super) current: String,
    pub(super) clear_label: String,
}

pub(super) fn tls_editor_state(
    form: Option<&HashMap<String, String>>,
    effective: &crate::settings::EffectiveSettings,
    listening_tls: bool,
) -> TlsEditor {
    let value = |name: &str, fallback: String| settings_field_value(form, name, fallback);
    let tls_clear = settings_checked(form, "tls_clear", false);
    let tls_cert_path = value(
        "tls_cert_path",
        effective
            .tls_cert
            .as_ref()
            .map(|path| path.to_string_lossy().to_string())
            .unwrap_or_default(),
    );
    let tls_key_path = value(
        "tls_key_path",
        effective
            .tls_key
            .as_ref()
            .map(|path| path.to_string_lossy().to_string())
            .unwrap_or_default(),
    );
    let tls_configured = effective.tls_cert.is_some() && effective.tls_key.is_some();
    let current_tls = match (&effective.tls_cert, &effective.tls_key, listening_tls) {
        (Some(cert), Some(key), true) => format!(
            "当前监听：HTTPS。已配置证书 {}，私钥 {}。",
            cert.display(),
            key.display()
        ),
        (Some(_), Some(_), false) => {
            "当前监听：HTTP。TLS 配置已保存，重启后切换为 HTTPS。".to_string()
        }
        (_, _, true) => "当前监听：HTTPS。TLS 配置已保存为移除，重启后切换为 HTTP。".to_string(),
        (_, _, false) => "当前监听：HTTP。未配置 TLS。".to_string(),
    };
    let tls_clear_label = if tls_configured {
        let trigger = settings_help::field_trigger("tls_clear");
        let panel = settings_help::field_panel("tls_clear");
        format!(
            "<label class=\"settings-check\"><input type=\"checkbox\" name=\"tls_clear\"{}><span>移除 TLS 配置（改回 HTTP）{trigger}</span></label>{panel}",
            if tls_clear { " checked" } else { "" }
        )
    } else {
        String::new()
    };
    TlsEditor {
        cert_path: tls_cert_path,
        key_path: tls_key_path,
        current: current_tls,
        clear_label: tls_clear_label,
    }
}

/// Everything the settings form template interpolates.
pub(super) struct SettingsFormInput<'a> {
    pub(super) state: &'a AppState,
    pub(super) form: Option<&'a HashMap<String, String>>,
    pub(super) csrf: &'a str,
    pub(super) open_attr: &'a str,
    pub(super) chevron: &'a str,
    pub(super) override_displays: &'a [OverrideDisplay],
    pub(super) resource_limits_fields: &'a str,
    pub(super) values: EditorValues,
    pub(super) tls: &'a TlsEditor,
}

pub(super) fn checked(flag: bool) -> &'static str {
    if flag { " checked" } else { "" }
}

pub(super) fn selected(flag: bool) -> &'static str {
    if flag { " selected" } else { "" }
}

/// `mark` + `panel` pair for one field: the `?` trigger with its CLI-override
/// mark, and the explanation panel rendered right after the control.
pub(super) fn help_html(key: &str, displays: &[OverrideDisplay]) -> (String, String) {
    let mark = displays
        .iter()
        .find(|entry| entry.field == key)
        .map(|entry| {
            format!(
                "<span class=\"settings-override-mark\" data-override-field=\"{}\">命令行覆盖 · {}</span>",
                entry.field,
                escape_html(&entry.baseline)
            )
        })
        .unwrap_or_default();
    (
        format!("{}{}", settings_help::field_trigger(key), mark),
        settings_help::field_panel(key),
    )
}

pub(super) fn settings_service_section(input: &SettingsFormInput<'_>) -> String {
    let (mark_host, panel_host) = help_html("host", input.override_displays);
    let (mark_port, panel_port) = help_html("port", input.override_displays);
    let (mark_port_tries, panel_port_tries) = help_html("port_tries", input.override_displays);
    let (mark_html_port, panel_html_port) = help_html("html_port", input.override_displays);
    let (mark_settings_port, panel_settings_port) =
        help_html("settings_port", input.override_displays);
    let (mark_root, panel_root) = help_html("root", input.override_displays);
    let host_local = selected(input.values.host == "127.0.0.1");
    let host_all = selected(input.values.host == "0.0.0.0");
    let host_custom_option = if input.values.host != "127.0.0.1" && input.values.host != "0.0.0.0" {
        format!(
            "<option value=\"{}\" selected>当前命令行值（{}）</option>",
            escape_html(&input.values.host),
            escape_html(&input.values.host)
        )
    } else {
        String::new()
    };
    format!(
        "<details class=\"settings-group settings-disclosure\"{open_attr}>\
         <summary class=\"settings-summary\"><span class=\"settings-summary-text\"><span class=\"settings-summary-title\">服务</span>\
         <span class=\"settings-summary-desc\">监听地址、端口、HTML 第二 origin 与根目录</span></span>\
         <span class=\"settings-summary-actions\"><span class=\"settings-summary-flags\" data-summary-flags></span><span class=\"settings-disclosure-chevron\">{chevron}</span></span></summary>\
         <div class=\"settings-disclosure-body\">\
         <label class=\"settings-field\"><span>监听范围{mark_host}</span>\
         <select name=\"host\" required>\
         <option value=\"127.0.0.1\"{host_local}>仅本机（127.0.0.1）</option>\
         <option value=\"0.0.0.0\"{host_all}>对外开放（0.0.0.0，局域网可访问）</option>\
         {host_custom_option}</select></label>{panel_host}<p class=\"settings-path\">对外开放（0.0.0.0）无登录认证，局域网设备可直接读取整个根目录（含隐藏文件与 .git 路径）。</p>\
         <label class=\"settings-field\"><span>监听端口{mark_port}</span><input name=\"port\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" autocomplete=\"off\" value=\"{port}\" required></label>{panel_port}\
         <label class=\"settings-field\"><span>端口回退次数{mark_port_tries}</span><input name=\"port_tries\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" autocomplete=\"off\" value=\"{port_tries}\" required></label>{panel_port_tries}\
         <label class=\"settings-field\"><span>HTML 第二 origin 端口{mark_html_port}</span><input name=\"html_port\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" autocomplete=\"off\" value=\"{html_port}\" placeholder=\"留空自动\"></label>{panel_html_port}\
         <label class=\"settings-field\"><span>设置页端口{mark_settings_port}</span><input name=\"settings_port\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" autocomplete=\"off\" value=\"{settings_port}\" placeholder=\"留空自动\"></label>{panel_settings_port}\
         <p class=\"settings-path\">端口显示当前实例启动时的实际绑定值（含自动回退/自动分配）；只保存不会改变当前运行，重启后按保存值生效。留空自动的端口保存后仍保持自动。</p>\
         <label class=\"settings-field\"><span>根目录{mark_root}</span><input name=\"root\" type=\"text\" autocomplete=\"off\" spellcheck=\"false\" value=\"{root}\" required></label>{panel_root}\
         <p class=\"settings-path\">根目录保存到 Profile，只保存不会切换当前运行根目录，重启后生效。更改根目录后，Trust 与安全级别按新根目录在 trust.toml 中的既有配置解析。</p>\
         </div></details>",
        open_attr = input.open_attr,
        chevron = input.chevron,
        host_local = host_local,
        host_all = host_all,
        host_custom_option = host_custom_option,
        port = escape_html(&input.values.port),
        port_tries = escape_html(&input.values.port_tries),
        html_port = escape_html(&input.values.html_port),
        settings_port = escape_html(&input.values.settings_port),
        root = escape_html(&input.values.root),
    )
}

pub(super) fn settings_content_section(input: &SettingsFormInput<'_>) -> String {
    let (mark_safe, panel_safe) = help_html("safe", input.override_displays);
    let (mark_max_preview, panel_max_preview) = help_html("max_preview", input.override_displays);
    let (mark_archive_max_depth, panel_archive_max_depth) =
        help_html("archive_max_depth", input.override_displays);
    let (mark_no_search, panel_no_search) = help_html("no_search", input.override_displays);
    let (mark_trusted, panel_trusted) = help_html("trusted", input.override_displays);
    let (mark_security_level, panel_security_level) =
        help_html("security_level", input.override_displays);
    let unit = input.values.max_preview_unit.as_str();
    let level = input.values.security_level;
    format!(
        "<details class=\"settings-group settings-disclosure\"{open_attr}>\
         <summary class=\"settings-summary\"><span class=\"settings-summary-text\"><span class=\"settings-summary-title\">内容与预览</span>\
         <span class=\"settings-summary-desc\">安全模式、预览上限、搜索、Trust 与安全级别</span></span>\
         <span class=\"settings-summary-actions\"><span class=\"settings-summary-flags\" data-summary-flags></span><span class=\"settings-disclosure-chevron\">{chevron}</span></span></summary>\
         <div class=\"settings-disclosure-body\">\
         <label class=\"settings-check\"><input type=\"checkbox\" name=\"safe\"{safe}><span>安全模式（只预览 Markdown、图片与 HTML 源码）{mark_safe}</span></label>{panel_safe}\
         <label class=\"settings-field\"><span>预览上限（max-preview）{mark_max_preview}</span>\
         <input type=\"hidden\" name=\"max_preview\" value=\"{max_preview}\" data-label=\"预览上限（max-preview）\">\
         <div class=\"settings-size-field\"><input name=\"max_preview_value\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" autocomplete=\"off\" value=\"{max_preview_value}\" aria-label=\"预览上限数值\" required>\
         <select name=\"max_preview_unit\" aria-label=\"预览上限单位\"><option value=\"B\"{max_unit_b}>字节</option><option value=\"K\"{max_unit_k}>KB</option><option value=\"M\"{max_unit_m}>MB</option><option value=\"G\"{max_unit_g}>GB</option></select></div></label>{panel_max_preview}\
         <label class=\"settings-field\"><span>压缩包最大嵌套深度（1–5）{mark_archive_max_depth}</span><input name=\"archive_max_depth\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" autocomplete=\"off\" value=\"{archive_max_depth}\" required></label>{panel_archive_max_depth}\
         <p class=\"settings-path\">最外层压缩包算第 1 层；默认 2 支持一层嵌套，可按需进入更深层（最多 5 层）。超过上限的压缩包按普通文件提供下载；内层压缩包只在打开时才解压。</p>\
         <label class=\"settings-check\"><input type=\"checkbox\" name=\"no_search\"{no_search}><span>关闭搜索{mark_no_search}</span></label>{panel_no_search}\
         <label class=\"settings-check\"><input type=\"checkbox\" name=\"trusted\"{trusted}><span>信任当前根目录{mark_trusted}</span></label>{panel_trusted}<p class=\"settings-path\">信任将允许该目录下的 HTML 在主站点无 CSP、以同源脚本运行（可读全站数据）；Trust 不是访问控制，未信任时 ?raw=1 与 ?download=1 仍可读取原文。</p>\
         <label class=\"settings-field\"><span>安全级别（0–3）{mark_security_level}</span><select name=\"security_level\">\
         <option value=\"0\"{sel0}>0 · Strict</option><option value=\"1\"{sel1}>1 · HTTP</option>\
         <option value=\"2\"{sel2}>2 · Disable</option><option value=\"3\"{sel3}>3 · localhost HTTP</option></select></label>{panel_security_level}\
         </div></details>",
        open_attr = input.open_attr,
        chevron = input.chevron,
        safe = checked(input.values.safe),
        no_search = checked(input.values.no_search),
        trusted = checked(input.values.trusted),
        max_preview = escape_html(&input.values.max_preview),
        max_preview_value = escape_html(&input.values.max_preview_value),
        max_unit_b = selected(unit == "B"),
        max_unit_k = selected(unit == "K"),
        max_unit_m = selected(unit == "M"),
        max_unit_g = selected(unit == "G"),
        archive_max_depth = escape_html(&input.values.archive_max_depth),
        sel0 = selected(level == 0),
        sel1 = selected(level == 1),
        sel2 = selected(level == 2),
        sel3 = selected(level == 3),
    )
}

pub(super) fn settings_export_section(input: &SettingsFormInput<'_>) -> String {
    let (mark_export_max_bytes, panel_export_max_bytes) =
        help_html("export_max_bytes", input.override_displays);
    let (mark_export_max_pages, panel_export_max_pages) =
        help_html("export_max_pages", input.override_displays);
    let (mark_export_max_depth, panel_export_max_depth) =
        help_html("export_max_depth", input.override_displays);
    let unit = input.values.export_max_bytes_unit.as_str();
    format!(
        "<details class=\"settings-group settings-disclosure\"{open_attr}>\
         <summary class=\"settings-summary\"><span class=\"settings-summary-text\"><span class=\"settings-summary-title\">导出</span>\
         <span class=\"settings-summary-desc\">单文件 HTML 与离线包资源上限、页数与深度</span></span>\
         <span class=\"settings-summary-actions\"><span class=\"settings-summary-flags\" data-summary-flags></span><span class=\"settings-disclosure-chevron\">{chevron}</span></span></summary>\
         <div class=\"settings-disclosure-body\">\
         <label class=\"settings-field\"><span>导出资源上限{mark_export_max_bytes}</span>\
         <input type=\"hidden\" name=\"export_max_bytes\" value=\"{export_max_bytes}\" data-label=\"导出资源上限\">\
         <div class=\"settings-size-field\"><input name=\"export_max_bytes_value\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" autocomplete=\"off\" value=\"{export_max_bytes_value}\" aria-label=\"导出资源上限数值\" required>\
         <select name=\"export_max_bytes_unit\" aria-label=\"导出资源上限单位\"><option value=\"B\"{export_unit_b}>字节</option><option value=\"K\"{export_unit_k}>KB</option><option value=\"M\"{export_unit_m}>MB</option><option value=\"G\"{export_unit_g}>GB</option></select></div></label>{panel_export_max_bytes}\
         <label class=\"settings-field\"><span>导出最大页数{mark_export_max_pages}</span><input name=\"export_max_pages\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" autocomplete=\"off\" value=\"{export_max_pages}\" required></label>{panel_export_max_pages}\
         <label class=\"settings-field\"><span>导出最大深度{mark_export_max_depth}</span><input name=\"export_max_depth\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" autocomplete=\"off\" value=\"{export_max_depth}\" required></label>{panel_export_max_depth}\
         </div></details>",
        open_attr = input.open_attr,
        chevron = input.chevron,
        export_max_bytes = escape_html(&input.values.export_max_bytes),
        export_max_bytes_value = escape_html(&input.values.export_max_bytes_value),
        export_unit_b = selected(unit == "B"),
        export_unit_k = selected(unit == "K"),
        export_unit_m = selected(unit == "M"),
        export_unit_g = selected(unit == "G"),
        export_max_pages = escape_html(&input.values.export_max_pages),
        export_max_depth = escape_html(&input.values.export_max_depth),
    )
}

pub(super) fn settings_tls_section(input: &SettingsFormInput<'_>) -> String {
    let (mark_tls_cert, panel_tls_cert) = help_html("tls_cert_path", input.override_displays);
    let (mark_tls_key, panel_tls_key) = help_html("tls_key_path", input.override_displays);
    let (mark_verbose, panel_verbose) = help_html("verbose", input.override_displays);
    format!(
        "<details class=\"settings-group settings-disclosure\"{open_attr}>\
         <summary class=\"settings-summary\"><span class=\"settings-summary-text\"><span class=\"settings-summary-title\">TLS 与诊断</span>\
         <span class=\"settings-summary-desc\">HTTPS 证书与私钥、移除 TLS、请求日志</span></span>\
         <span class=\"settings-summary-actions\"><span class=\"settings-summary-flags\" data-summary-flags></span><span class=\"settings-disclosure-chevron\">{chevron}</span></span></summary>\
         <div class=\"settings-disclosure-body\">\
         <p class=\"settings-path\">{current_tls}</p>\
         <div class=\"settings-field\"><span>TLS 证书服务器路径{mark_tls_cert}</span><div class=\"path-picker\">\
         <input class=\"path-picker-input\" name=\"tls_cert_path\" value=\"{tls_cert_path}\" placeholder=\"/path/to/cert.crt\" autocomplete=\"off\" spellcheck=\"false\">\
         <label class=\"path-picker-button\" title=\"选择本机证书文件上传\"><span class=\"path-picker-label\">选择文件</span>\
         <input class=\"path-picker-file\" type=\"file\" name=\"tls_cert_file\" accept=\".crt,.pem,.cer,application/x-pem-file\" aria-label=\"上传 TLS 证书\"></label>\
         </div></div>{panel_tls_cert}\
         <div class=\"settings-field\"><span>TLS 私钥服务器路径{mark_tls_key}</span><div class=\"path-picker\">\
         <input class=\"path-picker-input\" name=\"tls_key_path\" value=\"{tls_key_path}\" placeholder=\"/path/to/key.key\" autocomplete=\"off\" spellcheck=\"false\">\
         <label class=\"path-picker-button\" title=\"选择本机私钥文件上传\"><span class=\"path-picker-label\">选择文件</span>\
         <input class=\"path-picker-file\" type=\"file\" name=\"tls_key_file\" accept=\".key,.pem,application/x-pem-file\" aria-label=\"上传 TLS 私钥\"></label>\
         </div></div>{panel_tls_key}\
         <p class=\"settings-path\">可手动填写服务器绝对路径，或点击“选择文件”上传到当前实例配置目录的 <code>tls/</code>；同时提供时上传文件优先。</p>\
         {tls_clear_label}\
         <label class=\"settings-check\"><input type=\"checkbox\" name=\"verbose\"{verbose}><span>输出请求日志{mark_verbose}</span></label>{panel_verbose}\
         </div></details>",
        open_attr = input.open_attr,
        chevron = input.chevron,
        current_tls = escape_html(&input.tls.current),
        tls_cert_path = escape_html(&input.tls.cert_path),
        tls_key_path = escape_html(&input.tls.key_path),
        tls_clear_label = input.tls.clear_label,
        verbose = checked(input.values.verbose),
    )
}

pub(super) fn settings_form_html(input: &SettingsFormInput<'_>) -> String {
    format!(
        "<form class=\"settings-form\" method=\"post\" enctype=\"multipart/form-data\" action=\"/settings?__mirador=settings\">{csrf}\
         {service}\
         {content}\
         {export}\
         <details class=\"settings-group settings-disclosure\"{open_attr}>\
         <summary class=\"settings-summary\"><span class=\"settings-summary-text\"><span class=\"settings-summary-title\">资源限制</span>\
         <span class=\"settings-summary-desc\">压缩包、搜索、文件夹打包与格式化的资源上限</span></span>\
         <span class=\"settings-summary-actions\"><span class=\"settings-summary-flags\" data-summary-flags></span><span class=\"settings-disclosure-chevron\">{chevron}</span></span></summary>\
         <div class=\"settings-disclosure-body\">{resource_limits_fields}</div></details>\
         {tls}\
         {plugin_section}\
         <div class=\"settings-actions\">\
         <button class=\"action\" type=\"submit\" name=\"action\" value=\"save\">保存</button>\
         <button class=\"action primary\" type=\"submit\" name=\"action\" value=\"restart\">保存并重启</button></div></form>",
        csrf = input.csrf,
        service = settings_service_section(input),
        content = settings_content_section(input),
        export = settings_export_section(input),
        open_attr = input.open_attr,
        chevron = input.chevron,
        resource_limits_fields = input.resource_limits_fields,
        tls = settings_tls_section(input),
        plugin_section = plugin_summary_html(input.state, input.form),
    )
}
