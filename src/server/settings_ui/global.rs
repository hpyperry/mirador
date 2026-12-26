//! Global settings page: `mirador settings-link --global`.
//!
//! This is a link-addressed process independent from run units. It edits the
//! shared formatter paths/tools and trust entries; run-unit settings are not
//! shown here. It follows the same link/session rules as the run-unit page.

use super::*;

pub const GLOBAL_SETTINGS_CODE: &str = "global-settings";
const GLOBAL_DIR: &str = "global-settings";

fn global_runtime(base: &Path) -> Arc<RuntimeSettings> {
    use clap::Parser as _;
    let dir = base.join(GLOBAL_DIR);
    let lock_path = instance::settings_process_lock_path(base, GLOBAL_SETTINGS_CODE);
    let location = instance::InstanceLocation {
        config_id: "global".to_string(),
        config_dir: dir,
        name: "--global".to_string(),
    };
    let instance = Arc::new(RuntimeContext::new(
        base.to_path_buf(),
        base.to_path_buf(),
        GLOBAL_SETTINGS_CODE.to_string(),
        lock_path,
        location,
    ));
    let cli = crate::cli::Cli::try_parse_from(["mirador"]).expect("内置默认参数必须可解析");
    let mut effective = EffectiveSettings::from_cli(&cli, base);
    effective.root = base.to_path_buf();
    let running = RunningState {
        root: base.to_path_buf(),
        main_port: 0,
        html_port: None,
    };
    let snapshot = RuntimeSnapshot {
        startup: effective.clone(),
        effective,
        running,
        trusted: false,
        security_level: 0,
        listening_tls: false,
        default_root: None,
    };
    Arc::new(RuntimeSettings {
        snapshot: Arc::new(Mutex::new(snapshot)),
        csrf: random_nonce(),
        settings_sessions: Arc::new(Mutex::new(HashMap::new())),
        restart: Arc::new(tokio::sync::Notify::new()),
        instance,
        save_lock: Arc::new(tokio::sync::Mutex::new(())),
    })
}

fn global_state(base: &Path, runtime: Arc<RuntimeSettings>) -> AppState {
    let plugins = Arc::new(PluginHost::load(&BTreeMap::new()));
    AppState::new(
        base.to_path_buf(),
        false,
        true,
        0,
        TrustState::new(false, 0),
    )
    .with_runtime(runtime)
    .with_plugins(plugins)
}

pub async fn run_global_settings_process(base: PathBuf, ready_file: PathBuf) -> anyhow::Result<()> {
    let lock_path = instance::settings_process_lock_path(&base, GLOBAL_SETTINGS_CODE);
    let _process_lock = SettingsProcessLock::acquire(&lock_path)?;
    let runtime = global_runtime(&base);
    let link_path = runtime.instance.link_path();
    let generated = settings_link::generate_at_path(&link_path)?;
    let generated_hash = settings_link::load_active(&link_path).map(|record| record.hash);
    let (listener, port) = bind_settings()
        .await
        .ok_or_else(|| anyhow::anyhow!("无法绑定设置页端口"))?;
    let origin = format!("http://127.0.0.1:{port}");
    write_ready_file(&ready_file, &origin, &generated)?;
    let state = global_state(&base, runtime);
    let stop_path = instance::settings_stop_path(&base, GLOBAL_SETTINGS_CODE);
    let shutdown = global_shutdown(stop_path.clone(), generated.expires_unix);
    let result = axum::serve(listener, global_settings_app(state))
        .with_graceful_shutdown(shutdown)
        .await;
    let _ = std::fs::remove_file(&ready_file);
    let _ = std::fs::remove_file(&stop_path);
    if let Some(expected_hash) = generated_hash.as_deref() {
        let _ = settings_link::revoke_if_hash(&link_path, expected_hash);
    }
    result.map_err(|error| anyhow::anyhow!("全局设置页服务失败：{error}"))
}

async fn global_shutdown(stop_path: PathBuf, expires_unix: u64) {
    let mut tick = tokio::time::interval(Duration::from_millis(150));
    loop {
        tokio::select! {
            _ = shutdown_signal() => break,
            _ = tick.tick() => {
                if stop_path.exists() || settings_link::now_unix() >= expires_unix {
                    break;
                }
            }
        }
    }
}

pub fn global_settings_app(state: AppState) -> Router {
    let router = Router::new()
        .route(
            "/settings",
            get(global_settings_page).post(global_settings_save),
        )
        .route("/settings/lock", any(settings_lock));
    with_settings_assets(router)
        .fallback(settings_not_found)
        .with_state(state)
        .layer(CompressionLayer::new())
}

async fn global_settings_document(
    state: &AppState,
    status: StatusCode,
    body: String,
    is_head: bool,
) -> Response {
    let nonce = random_nonce();
    let head = document_head(
        crate::assets::asset_version(),
        &nonce,
        &DocumentHead {
            html_class: "no-js settings-standalone-html",
            title: "全局设置",
            description: None,
            noindex: true,
            style_links: "",
            scripts: "",
        },
    );
    let html = format!(
        "{head}<body class=\"settings-standalone-body\" data-page=\"settings\" data-islands=\"settings\">\
         <main class=\"settings-standalone-main\">{body}</main></body></html>"
    );
    let extra_headers = vec![
        (
            "Content-Security-Policy",
            settings_csp_header(state.trust.security_level, &nonce),
        ),
        ("X-Frame-Options", "DENY".to_string()),
        ("Referrer-Policy", "same-origin".to_string()),
    ];
    html_response(status, html, is_head, &extra_headers)
}

async fn global_session_ended_page(state: &AppState, message: &str) -> Response {
    let body = format!(
        "<div class=\"content-card settings-standalone-card settings-session-ended\">\
         <header class=\"settings-standalone-head\"><h1>全局设置</h1></header>\
         <p class=\"settings-ended-message\" role=\"alert\">{}</p></div>",
        escape_html(message)
    );
    global_settings_document(state, StatusCode::NOT_FOUND, body, false).await
}

fn session_cookie_header(runtime: &RuntimeSettings, session: &str, tls: bool) -> String {
    let mut cookie = format!(
        "{}={session}; Path=/settings; HttpOnly; SameSite=Strict",
        settings_cookie_name(runtime)
    );
    if tls {
        cookie.push_str("; Secure");
    }
    cookie
}

fn issue_global_session(
    runtime: &Arc<RuntimeSettings>,
    record: &settings_link::LinkRecord,
) -> String {
    let session = random_hex(32);
    let now = Instant::now();
    let remaining = record
        .expires_unix
        .saturating_sub(settings_link::now_unix())
        .max(1);
    let mut sessions = runtime.settings_sessions.lock().unwrap();
    sessions.retain(|_, existing| existing.expires > now && existing.link_hash == record.hash);
    sessions.insert(
        session.clone(),
        SettingsSession {
            expires: now + Duration::from_secs(remaining),
            link_hash: record.hash.clone(),
            flash: None,
            last_seen: now,
            pending_lock: None,
        },
    );
    session
}

fn global_expired_message() -> String {
    "设置链接已失效，请重新运行 mirador settings-link --global 生成新链接。".to_string()
}

async fn global_settings_page(
    State(state): State<AppState>,
    method: Method,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if internal_marker(&query) != Some("settings") {
        return settings_not_found_response(method == Method::HEAD);
    }
    if method != Method::GET && method != Method::HEAD {
        return settings_method_not_allowed();
    }
    let Some(runtime) = state.runtime.clone() else {
        return settings_not_found_response(method == Method::HEAD);
    };
    if method == Method::GET
        && let Some(access) = query.get("access")
    {
        let link_path = runtime.instance.link_path();
        let Some(record) = settings_link::validate_active(&link_path, access) else {
            return global_session_ended_page(&state, &global_expired_message()).await;
        };
        let session = issue_global_session(&runtime, &record);
        let cookie = session_cookie_header(&runtime, &session, state.tls);
        return see_other_with_headers(
            "/settings?__mirador=settings",
            &[
                ("set-cookie", cookie.as_str()),
                ("referrer-policy", "no-referrer"),
            ],
        );
    }
    let Some((session_token, session_ms)) = settings_session_state(&runtime, &headers) else {
        if query.get("ping").is_some_and(|value| value == "1") {
            return settings_not_found_response(method == Method::HEAD);
        }
        return global_session_ended_page(&state, &global_expired_message()).await;
    };
    if query.get("ping").is_some_and(|value| value == "1") {
        return text_response(StatusCode::OK, "ok");
    }
    let flash = {
        let mut sessions = runtime.settings_sessions.lock().unwrap();
        match sessions.get_mut(&session_token) {
            Some(session) => {
                session.last_seen = Instant::now();
                if session.flash == Some(SettingsFlash::Saved) {
                    session.flash.take();
                    true
                } else {
                    false
                }
            }
            None => false,
        }
    };
    let body = render_global_settings_page(&runtime, session_ms, None, flash, None);
    let mut response =
        global_settings_document(&state, StatusCode::OK, body, method == Method::HEAD).await;
    if method == Method::HEAD {
        *response.body_mut() = Body::empty();
    }
    response
}

async fn global_error_response(
    state: &AppState,
    runtime: &Arc<RuntimeSettings>,
    session_ms: u64,
    form: &HashMap<String, String>,
    message: &str,
    status: StatusCode,
    wants_json: bool,
) -> Response {
    if wants_json {
        return save_json_error(message, SaveErrorDialog::Confirm, status);
    }
    let body = render_global_settings_page(runtime, session_ms, Some(form), false, Some(message));
    global_settings_document(state, status, body, false).await
}

fn global_paths_section() -> String {
    let config_dir = crate::settings::config_dir();
    let tools = config_dir
        .as_ref()
        .map(|dir| dir.join("tools").display().to_string())
        .unwrap_or_default();
    let copy_icon = icon("copy");
    let row = |label: &str, id: &str, value: &str, copy_label: &str| {
        format!(
            "<div class=\"settings-config-row\"><dt>{label}</dt>\
             <dd class=\"settings-config-path-row\">\
             <code class=\"settings-config-path\" id=\"{id}\" title=\"{value}\">{value}</code>\
             <button class=\"settings-copy-btn\" type=\"button\" data-copy-config=\"#{id}\" aria-label=\"{copy_label}\" title=\"{copy_label}\">{copy_icon}</button>\
             </dd></div>",
            label = escape_html(label),
            id = id,
            value = escape_html(value),
            copy_icon = copy_icon,
            copy_label = escape_html(copy_label),
        )
    };
    format!(
        "<section class=\"settings-config-banner\" id=\"settings-config-banner\">\
         <div class=\"settings-config-head\"><span class=\"settings-config-icon\">{head_icon}</span>\
         <div class=\"settings-config-heading\"><span class=\"settings-config-title\">配置文件位置</span></div></div>\
         <div class=\"settings-config-grid is-single\"><section class=\"settings-config-section\">\
         <dl class=\"settings-config-rows\">{plugins}{trust}{tools}</dl>\
         </section></div></section>",
        head_icon = icon("folder"),
        plugins = row(
            "插件与格式化器",
            "settings-plugins-path",
            &crate::settings::plugins_path_display(),
            "复制插件与格式化器路径"
        ),
        trust = row(
            "Trust 与安全级别",
            "settings-trust-path",
            &crate::trust::config_path_display(),
            "复制 Trust 配置路径"
        ),
        tools = row(
            "工具目录",
            "settings-tools-path",
            &tools,
            "复制工具目录路径"
        ),
    )
}

fn global_formatters_section(form: Option<&HashMap<String, String>>) -> String {
    let (plugin_config, _) = crate::plugin::load_plugin_config();
    let upload_limit_field = limit_size_field_html(
        form,
        "format_max_upload_bytes",
        "格式化器上传上限",
        &plugin_config.format_max_upload_bytes,
    );
    let mut rows = String::new();
    for (command, label) in PluginHost::formatter_tool_commands() {
        let name = format!("formatter_path_{command}");
        let value = form
            .and_then(|values| values.get(&name))
            .cloned()
            .or_else(|| plugin_config.formatter_paths.get(command).cloned())
            .unwrap_or_default();
        rows.push_str(&format!(
            "<label class=\"settings-field\"><span>{label} 路径</span>\
             <div class=\"path-picker\">\
             <input class=\"path-picker-input\" name=\"formatter_path_{command}\" type=\"text\" autocomplete=\"off\" spellcheck=\"false\" value=\"{value}\">\
             <label class=\"path-picker-button\" title=\"选择本机可执行文件上传\"><span class=\"path-picker-label\">选择文件</span>\
             <input class=\"path-picker-file\" type=\"file\" name=\"formatter_file_{command}\" aria-label=\"上传 {command} 可执行文件\"></label></div></label>",
            label = escape_html(label),
            value = escape_html(&value),
        ));
    }
    format!(
        "<details class=\"settings-group settings-disclosure\" open>\
         <summary class=\"settings-summary\"><span class=\"settings-summary-text\">\
         <span class=\"settings-summary-title\">格式化器与工具</span>\
         <span class=\"settings-summary-desc\">路径留空时沿用 PATH 探测与内置回退</span></span>\
         <span class=\"settings-summary-actions\"><span class=\"settings-summary-flags\" data-summary-flags></span>\
         <span class=\"settings-disclosure-chevron\">{chevron}</span></span></summary>\
         <div class=\"settings-disclosure-body\">{rows}{upload_limit_field}</div></details>",
        chevron = icon("chevron"),
        rows = rows,
        upload_limit_field = upload_limit_field,
    )
}

fn trust_level_options(selected_level: u8) -> String {
    let labels = [
        (0, "0 · 严格"),
        (1, "1 · 允许 HTTP"),
        (2, "2 · 关闭 CSP"),
        (3, "3 · 允许 localhost HTTP"),
    ];
    labels
        .iter()
        .map(|(level, label)| {
            format!(
                "<option value=\"{level}\"{selected}>{label}</option>",
                selected = selected(*level == selected_level)
            )
        })
        .collect::<String>()
}

#[derive(Clone)]
struct TrustFormRow {
    index: usize,
    root: String,
    trusted: bool,
    security_level: u8,
}

fn trust_indices_from_form(form: &HashMap<String, String>) -> Vec<usize> {
    let mut indices: Vec<usize> = form
        .keys()
        .filter_map(|name| name.strip_prefix("trust_root_"))
        .filter_map(|suffix| suffix.parse::<usize>().ok())
        .collect();
    indices.sort_unstable();
    indices.dedup();
    indices
}

fn trust_rows_from_form(form: &HashMap<String, String>) -> Vec<TrustFormRow> {
    trust_indices_from_form(form)
        .into_iter()
        .map(|index| {
            let security_level = form
                .get(&format!("trust_security_{index}"))
                .and_then(|value| value.parse::<u8>().ok())
                .filter(|level| *level <= 3)
                .unwrap_or(0);
            TrustFormRow {
                index,
                root: form
                    .get(&format!("trust_root_{index}"))
                    .cloned()
                    .unwrap_or_default(),
                trusted: form_checkbox(form, &format!("trust_trusted_{index}")),
                security_level,
            }
        })
        .collect()
}

fn trust_seed_rows() -> Vec<TrustFormRow> {
    crate::trust::list_entries()
        .into_iter()
        .enumerate()
        .map(|(index, entry)| TrustFormRow {
            index,
            root: entry.root,
            trusted: entry.trusted,
            security_level: entry.security_level,
        })
        .collect()
}

fn trust_row_html(index: &str, root: &str, trusted: bool, security_level: u8) -> String {
    format!(
        "<div class=\"settings-trust-row\" data-trust-row>\
         <div class=\"settings-trust-main\">\
         <div class=\"settings-field settings-trust-path-field\">\
         <input class=\"settings-trust-path\" name=\"trust_root_{index}\" type=\"text\" value=\"{root}\" placeholder=\"输入目录路径\" autocomplete=\"off\" spellcheck=\"false\" data-label=\"Trust 目录\" aria-label=\"Trust 目录\"></div>\
         <label class=\"settings-check settings-trust-trusted\">\
         <input type=\"checkbox\" name=\"trust_trusted_{index}\" data-label=\"信任\"{checked}><span>信任</span></label>\
         <div class=\"settings-field settings-trust-level-field\">\
         <select class=\"settings-trust-level\" name=\"trust_security_{index}\" data-label=\"安全级别\" aria-label=\"安全级别\">{options}</select></div>\
         <button class=\"action settings-trust-delete\" type=\"button\" data-trust-delete aria-label=\"删除此 Trust 目录\" title=\"删除此 Trust 目录\">删除</button>\
         </div>\
         <div class=\"settings-trust-error-slot\">\
         <p class=\"settings-field-error settings-trust-error\" id=\"settings-error-trust_root_{index}\" role=\"alert\" hidden></p>\
         <p class=\"settings-field-error settings-trust-error\" id=\"settings-error-trust_security_{index}\" role=\"alert\" hidden></p>\
         </div>\
         </div>",
        root = escape_html(root),
        checked = checked(trusted),
        options = trust_level_options(security_level),
    )
}

fn global_trust_section(form: Option<&HashMap<String, String>>) -> String {
    let (trust_help, trust_panel) = super::page_form::help_html("trusted");
    let (level_help, level_panel) = super::page_form::help_html("security_level");
    let rows = match form {
        Some(values) => trust_rows_from_form(values),
        None => trust_seed_rows(),
    };
    let list_hidden = if rows.is_empty() { " hidden" } else { "" };
    let empty_hidden = if rows.is_empty() { "" } else { " hidden" };
    let rows_html = rows
        .iter()
        .map(|row| {
            trust_row_html(
                &row.index.to_string(),
                &row.root,
                row.trusted,
                row.security_level,
            )
        })
        .collect::<String>();
    let template = trust_row_html("__INDEX__", "", true, 0);
    format!(
        "<details class=\"settings-group settings-disclosure\" open>\
         <summary class=\"settings-summary\"><span class=\"settings-summary-text\">\
         <span class=\"settings-summary-title\">Trust 与安全级别</span>\
         <span class=\"settings-summary-desc\">按根目录保存；信任与安全级别对所有运行单元生效</span></span>\
         <span class=\"settings-summary-actions\"><span class=\"settings-summary-flags\" data-summary-flags></span>\
         <span class=\"settings-disclosure-chevron\">{chevron}</span></span></summary>\
         <div class=\"settings-disclosure-body\"><div class=\"settings-field\">\
         <span>信任与安全级别说明{trust_help}{level_help}</span>{trust_panel}{level_panel}</div>\
         <div class=\"settings-trust-wrap\">\
         <div class=\"settings-trust-viewport\">\
         <div class=\"settings-trust-list\" id=\"settings-trust-list\" role=\"group\" aria-label=\"Trust 目录\" tabindex=\"0\"{list_hidden}>{rows_html}</div>\
         <p class=\"settings-trust-empty\" id=\"settings-trust-empty\"{empty_hidden}>尚无 Trust 记录。</p>\
         </div>\
         <div class=\"settings-trust-add-wrap\"><button class=\"action settings-trust-add\" type=\"button\" id=\"settings-trust-add\" aria-label=\"添加 Trust 目录\" title=\"添加 Trust 目录\">{add_icon}<span>添加</span></button></div>\
         <template id=\"settings-trust-row-template\">{template}</template>\
         </div></div></details>",
        chevron = icon("chevron"),
        add_icon = icon("add"),
        list_hidden = list_hidden,
        empty_hidden = empty_hidden,
        rows_html = rows_html,
        template = template,
        trust_help = trust_help,
        trust_panel = trust_panel,
        level_help = level_help,
        level_panel = level_panel,
    )
}

fn global_confirm_dialog(confirm_error: Option<&str>) -> String {
    let confirm_open_attr = if confirm_error.is_some() {
        let field_attr = settings_error_field(confirm_error.unwrap_or(""))
            .map(|field| format!(" data-confirm-field=\"{field}\""))
            .unwrap_or_default();
        format!(" data-open-confirm=\"1\" data-confirm-action=\"save\"{field_attr}")
    } else {
        String::new()
    };
    let confirm_error_hidden = if confirm_error.is_some() {
        ""
    } else {
        " hidden"
    };
    let confirm_error_text = escape_html(confirm_error.unwrap_or(""));
    format!(
        "<dialog class=\"settings-profile-dialog settings-confirm-dialog\" id=\"settings-confirm-dialog\" aria-modal=\"true\" aria-labelledby=\"settings-confirm-title\" aria-describedby=\"settings-confirm-desc settings-confirm-restart\"{confirm_open_attr}>\
         <form class=\"settings-profile-form\" id=\"settings-confirm-form\" method=\"dialog\">\
         <div class=\"settings-profile-head\"><span class=\"settings-profile-icon\">{icon}</span>\
         <div class=\"settings-profile-heading\"><h2 class=\"settings-profile-title\" id=\"settings-confirm-title\">确认保存设置</h2>\
         <p class=\"settings-profile-desc\" id=\"settings-confirm-desc\">确认后保存到全局配置。</p></div></div>\
         <div class=\"settings-confirm-groups\" id=\"settings-confirm-changes-list\"></div>\
         <div class=\"settings-confirm-note\" id=\"settings-confirm-restart\" role=\"note\">{info_icon}\
         <p>保存不影响正在运行的实例，重启后生效。</p></div>\
         <div class=\"settings-dialog-error-area\" id=\"settings-confirm-error-area\"{confirm_error_hidden}>\
         <p class=\"settings-profile-error\" id=\"settings-confirm-error\" role=\"alert\"{confirm_error_hidden}>{confirm_error_text}</p>\
         <button class=\"action settings-dialog-goto\" type=\"button\" id=\"settings-confirm-goto\" hidden>定位到问题字段</button></div>\
         <div class=\"settings-profile-actions\"><button class=\"action\" type=\"button\" id=\"settings-confirm-cancel\">取消</button>\
         <button class=\"action primary\" type=\"button\" id=\"settings-confirm-confirm\">确认保存</button></div>\
         </form></dialog>",
        confirm_open_attr = confirm_open_attr,
        confirm_error_hidden = confirm_error_hidden,
        confirm_error_text = confirm_error_text,
        icon = icon("description"),
        info_icon = icon("info"),
    )
}

fn render_global_settings_page(
    runtime: &RuntimeSettings,
    session_ms: u64,
    form: Option<&HashMap<String, String>>,
    flash: bool,
    error: Option<&str>,
) -> String {
    let notice = if flash {
        "<p class=\"source-note source-notice settings-saved\" id=\"settings-saved-status\" role=\"status\">全局设置已保存。</p>".to_string()
    } else {
        String::new()
    };
    format!(
        "<div class=\"content-card settings-standalone-card settings-global-page\" id=\"settings-page\" data-session-ms=\"{session_ms}\">\
         <header class=\"settings-standalone-head\"><h1>全局设置</h1></header>\
         {notice}{paths}{form_start}\
         <input type=\"hidden\" name=\"csrf\" value=\"{csrf}\">\
         <input type=\"hidden\" name=\"plugins_revision\" value=\"{plugins_revision}\">\
         <input type=\"hidden\" name=\"trust_revision\" value=\"{trust_revision}\">\
         {formatters}{trust}\
         <div class=\"settings-actions\"><button class=\"action primary\" type=\"submit\" name=\"action\" value=\"save\">保存</button></div>\
         </form>{confirm_dialog}</div>",
        session_ms = session_ms,
        notice = notice,
        paths = global_paths_section(),
        form_start = "<form class=\"settings-form\" id=\"global-settings-form\" method=\"post\" enctype=\"multipart/form-data\" action=\"/settings?__mirador=settings\">",
        csrf = escape_html(&runtime.csrf),
        plugins_revision = escape_html(&crate::plugin::plugin_config_revision()),
        trust_revision = escape_html(&crate::trust::trust_revision()),
        formatters = global_formatters_section(form),
        trust = global_trust_section(form),
        confirm_dialog = global_confirm_dialog(error),
    )
}

struct GlobalSaveFailure<'a> {
    state: &'a AppState,
    runtime: &'a Arc<RuntimeSettings>,
    session_ms: u64,
    form: &'a HashMap<String, String>,
    wants_json: bool,
}

impl GlobalSaveFailure<'_> {
    async fn response(&self, message: &str, status: StatusCode) -> Response {
        global_error_response(
            self.state,
            self.runtime,
            self.session_ms,
            self.form,
            message,
            status,
            self.wants_json,
        )
        .await
    }
}

async fn global_settings_save(
    State(state): State<AppState>,
    method: Method,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
    multipart: Multipart,
) -> Response {
    if let Some(response) = save_route_guard(&query, &method) {
        return response;
    }
    let Some(runtime) = state.runtime.clone() else {
        return settings_not_found_response(false);
    };
    let wants_json = wants_json_response(&headers);
    let (session_token, session_ms) =
        match require_settings_session(&state, &runtime, &headers, wants_json).await {
            Ok(session) => session,
            Err(response) => return response,
        };
    let _guard = runtime.save_lock.lock().await;
    let SaveFormData {
        form,
        formatter_uploads,
        ..
    } = match read_save_form(&state, wants_json, multipart).await {
        Ok(data) => data,
        Err(response) => return response,
    };
    if let Err(response) =
        validate_save_request(&state, &runtime, &headers, &form, wants_json).await
    {
        return response;
    }
    let failure = GlobalSaveFailure {
        state: &state,
        runtime: &runtime,
        session_ms,
        form: &form,
        wants_json,
    };
    let Some(expected_plugins) = form
        .get("plugins_revision")
        .map(String::as_str)
        .filter(|revision| !revision.is_empty())
    else {
        return failure
            .response(
                "全局设置页缺少配置版本，请刷新设置页后重试",
                StatusCode::BAD_REQUEST,
            )
            .await;
    };
    let Some(expected_trust) = form
        .get("trust_revision")
        .map(String::as_str)
        .filter(|revision| !revision.is_empty())
    else {
        return failure
            .response(
                "全局设置页缺少配置版本，请刷新设置页后重试",
                StatusCode::BAD_REQUEST,
            )
            .await;
    };
    let (upload_limit, upload_limit_bytes) = match global_upload_limit_from_form(&form) {
        Ok(limit) => limit,
        Err(message) => {
            return failure.response(&message, StatusCode::BAD_REQUEST).await;
        }
    };
    let mut formatter_paths = match formatter_paths_from_form(&form) {
        Ok(paths) => paths,
        Err(message) => {
            return failure.response(&message, StatusCode::BAD_REQUEST).await;
        }
    };
    if let Err(message) = validate_formatter_upload_sizes(&formatter_uploads, upload_limit_bytes) {
        return failure
            .response(&message, StatusCode::PAYLOAD_TOO_LARGE)
            .await;
    }
    let base_dir = runtime.instance.base_dir.clone();
    for (command, bytes) in &formatter_uploads {
        let path = uploaded_tool_path(&base_dir, command, bytes);
        formatter_paths.insert(command.clone(), path.to_string_lossy().to_string());
    }
    let updates = match trust_updates_from_form(&form) {
        Ok(entries) => entries,
        Err(message) => {
            return failure.response(&message, StatusCode::BAD_REQUEST).await;
        }
    };
    let prepared = match prepare_global_plugins(expected_plugins, formatter_paths, upload_limit) {
        Ok(prepared) => prepared,
        Err((message, status)) => {
            return failure.response(&message, status).await;
        }
    };
    let prepared_trust = match crate::trust::prepare_entries_checked(&updates, expected_trust) {
        Ok(prepared_trust) => prepared_trust,
        Err(message) => {
            drop(prepared);
            let status = if message.contains("已被其他实例修改") {
                StatusCode::CONFLICT
            } else {
                StatusCode::INTERNAL_SERVER_ERROR
            };
            return failure.response(&message, status).await;
        }
    };
    if let Err(message) = write_formatter_uploads(&base_dir, &formatter_uploads) {
        drop(prepared_trust);
        drop(prepared);
        return failure
            .response(
                &format!("保存全局设置失败：{message}"),
                StatusCode::INTERNAL_SERVER_ERROR,
            )
            .await;
    }
    if let Err(message) = prepared_trust.commit() {
        drop(prepared);
        return failure
            .response(&message, StatusCode::INTERNAL_SERVER_ERROR)
            .await;
    }
    if let Err(error) = prepared.commit() {
        let status = if error.contains("已被其他实例修改") {
            StatusCode::CONFLICT
        } else {
            StatusCode::INTERNAL_SERVER_ERROR
        };
        return failure
            .response(&format!("保存全局设置失败：{error}"), status)
            .await;
    }
    global_save_success(&runtime, &session_token, wants_json)
}

fn global_save_success(
    runtime: &Arc<RuntimeSettings>,
    session_token: &str,
    wants_json: bool,
) -> Response {
    if wants_json {
        return json_response(
            StatusCode::OK,
            serde_json::json!({
                "ok": true,
                "action": "save",
                "redirect": "/settings?__mirador=settings",
                "plugins_revision": crate::plugin::plugin_config_revision(),
                "trust_revision": crate::trust::trust_revision(),
            }),
        );
    }
    if let Some(session) = runtime
        .settings_sessions
        .lock()
        .unwrap()
        .get_mut(session_token)
    {
        session.flash = Some(SettingsFlash::Saved);
    }
    see_other("/settings?__mirador=settings")
}

fn prepare_global_plugins(
    expected_revision: &str,
    formatter_paths: BTreeMap<String, String>,
    upload_limit: Option<String>,
) -> Result<crate::plugin::PreparedPluginConfigUpdate, (String, StatusCode)> {
    crate::plugin::prepare_plugin_config_update(expected_revision, |config| {
        config.formatter_paths = formatter_paths;
        if let Some(limit) = upload_limit {
            config.format_max_upload_bytes = limit;
        }
        Ok(())
    })
    .map_err(|message| {
        let status = if message.contains("已被其他实例修改") {
            StatusCode::CONFLICT
        } else {
            StatusCode::INTERNAL_SERVER_ERROR
        };
        (format!("保存全局设置失败：{message}"), status)
    })
}

fn global_upload_limit_from_form(
    form: &HashMap<String, String>,
) -> Result<(Option<String>, u64), String> {
    if !form.contains_key("format_max_upload_bytes")
        && !form.contains_key("format_max_upload_bytes_value")
    {
        return Ok((None, crate::plugin::format_max_upload_limit()));
    }
    let raw = form_size_value(form, "format_max_upload_bytes", "格式化器上传上限", None)?;
    let bytes =
        crate::cli::parse_size_for(&raw, "格式化器上传上限").map_err(|error| error.to_string())?;
    if bytes == 0 {
        return Err("格式化器上传上限必须大于 0".to_string());
    }
    Ok((Some(raw), bytes))
}

fn validate_formatter_upload_sizes(
    uploads: &BTreeMap<String, Vec<u8>>,
    limit: u64,
) -> Result<(), String> {
    for bytes in uploads.values() {
        if bytes.len() as u64 > limit {
            return Err(format!(
                "可执行文件超过上传上限（{}）",
                crate::limits::size_label(limit)
            ));
        }
    }
    Ok(())
}

fn write_formatter_uploads(
    base_dir: &Path,
    uploads: &BTreeMap<String, Vec<u8>>,
) -> Result<(), String> {
    for (command, bytes) in uploads {
        save_uploaded_tool(base_dir, command, bytes)?;
    }
    Ok(())
}

fn trust_updates_from_form(
    form: &HashMap<String, String>,
) -> Result<Vec<crate::trust::TrustEntry>, String> {
    let mut entries = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for row in trust_rows_from_form(form) {
        let root = row.root.trim();
        if root.is_empty() {
            return Err(format!("第 {} 条 Trust 目录不能为空", row.index + 1));
        }
        if root.len() > 4096 || root.chars().any(|ch| matches!(ch, '\0' | '\n' | '\r')) {
            return Err(format!("第 {} 条 Trust 目录路径格式不正确", row.index + 1));
        }
        if !Path::new(root).is_absolute() {
            return Err(format!("第 {} 条 Trust 目录必须是绝对路径", row.index + 1));
        }
        if !seen.insert(root.to_string()) {
            return Err(format!("Trust 目录不能重复：{root}"));
        }
        let level = form
            .get(&format!("trust_security_{}", row.index))
            .map(String::as_str)
            .unwrap_or("")
            .parse::<u8>()
            .ok()
            .filter(|value| *value <= 3)
            .ok_or_else(|| format!("第 {} 条 Trust 安全级别必须是 0–3 的整数", row.index + 1))?;
        entries.push(crate::trust::TrustEntry {
            root: root.to_string(),
            trusted: row.trusted,
            security_level: level,
        });
    }
    Ok(entries)
}
