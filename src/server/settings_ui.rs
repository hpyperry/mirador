//! Settings origin: pages, session/save handlers, templates and the
//! standalone settings-process runner.
//!
//! Moved out of `server.rs` as part of #161 (settings / instance configuration
//! subdomain). Behaviour, routes and copy are unchanged.

use super::asset_routes::with_settings_assets;
use super::document::{DocumentHead, document_head};
use super::settings_help;
use super::settings_runtime::{
    PortField, displayed_port, displayed_port_string, editor_trust_values, preserve_auto_ports,
    runtime_status_html, saved_trust_values,
};
use super::*;
use crate::fsutil::{self, LockMode};
use crate::limits::{
    TEXT_ARCHIVE_CACHE_BYTES, TEXT_ARCHIVE_MAX_BYTES, TEXT_ARCHIVE_MAX_ENTRY_BYTES,
    TEXT_ARCHIVE_MAX_EXTRACTED_BYTES, TEXT_FOLDER_ZIP_MAX_BYTES, TEXT_FORMAT_MAX_OUTPUT_BYTES,
    TEXT_FORMAT_MAX_UPLOAD_BYTES,
};

struct SettingsProcessLock {
    path: PathBuf,
    file: Option<std::fs::File>,
}

impl SettingsProcessLock {
    fn acquire(path: &Path) -> anyhow::Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let file = fsutil::open_lock(path)?;
        fsutil::acquire_lock(&file, LockMode::Immediate)
            .map_err(|_| anyhow::anyhow!("已有设置页进程在运行"))?;
        Ok(Self {
            path: path.to_path_buf(),
            file: Some(file),
        })
    }
}

impl Drop for SettingsProcessLock {
    fn drop(&mut self) {
        self.file.take();
        let _ = std::fs::remove_file(&self.path);
    }
}

pub async fn run_settings_process(
    base_dir: PathBuf,
    record: instance::RuntimeRecord,
    ready_file: PathBuf,
) -> anyhow::Result<()> {
    let lock_path = instance::settings_process_lock_path(&base_dir, &record.code);
    let _process_lock = SettingsProcessLock::acquire(&lock_path)?;
    let effective = record
        .effective
        .clone()
        .ok_or_else(|| anyhow::anyhow!("运行记录缺少当前生效配置"))?;
    let trusted = record.trusted.unwrap_or(false);
    let security_level = record.security_level.unwrap_or(0);
    let root = PathBuf::from(&record.root);
    let profile_location = match record.kind {
        instance::InstanceKind::Profile => {
            let config_dir = record
                .config_dir
                .as_ref()
                .map(PathBuf::from)
                .ok_or_else(|| anyhow::anyhow!("运行记录缺少 profile 配置目录"))?;
            Some(instance::InstanceLocation {
                config_id: record
                    .config_id
                    .clone()
                    .or_else(|| record.profile.clone())
                    .unwrap_or_else(|| "profile".to_string()),
                config_dir,
                profile: record.profile.clone(),
            })
        }
        instance::InstanceKind::Ephemeral => None,
    };
    let runtime_ctx = Arc::new(RuntimeContext::new(
        base_dir.clone(),
        root.clone(),
        record.code.clone(),
        PathBuf::from(&record.lock_path),
        profile_location.clone(),
    ));
    runtime_ctx.set_cli_overrides(record.cli_overrides.clone());
    let host = effective.host.clone();
    let (listener, settings_port) = bind_settings(
        &host,
        effective.settings_port,
        record.main_port,
        record.html_port,
    )
    .await
    .ok_or_else(|| anyhow::anyhow!("无法绑定设置页端口"))?;
    let tls_acceptor = match (&effective.tls_cert, &effective.tls_key) {
        (Some(cert), Some(key)) => Some(load_tls(cert, key)?),
        _ => None,
    };
    let scheme = if tls_acceptor.is_some() {
        "https"
    } else {
        "http"
    };
    let link_host = match host.as_str() {
        "0.0.0.0" => "127.0.0.1",
        "::" => "::1",
        other => other,
    };
    let settings_origin = format!("{scheme}://{}", format_addr(link_host, settings_port));
    let max_preview_bytes =
        crate::cli::parse_size_for(&effective.max_preview, "--max-preview").unwrap_or(0);
    let export_max_bytes =
        crate::cli::parse_size_for(&effective.export_max_bytes, "--export-max-bytes").unwrap_or(0);
    let limits = effective
        .limits()
        .map_err(|message| anyhow::anyhow!("资源限制配置无效：{message}"))?;
    let plugins = Arc::new(PluginHost::load().with_format_limits(limits.format));
    let runtime = Arc::new(RuntimeSettings {
        snapshot: Arc::new(Mutex::new(RuntimeSnapshot {
            startup: effective.clone(),
            effective: effective.clone(),
            running: RunningState {
                root: root.clone(),
                main_port: record.main_port,
                html_port: record.html_port,
                settings_port: Some(settings_port),
            },
            trusted,
            security_level,
            listening_tls: tls_acceptor.is_some(),
            default_root: record.default_root.clone(),
        })),
        csrf: random_nonce(),
        settings_sessions: Arc::new(Mutex::new(HashMap::new())),
        restart: Arc::new(tokio::sync::Notify::new()),
        instance: runtime_ctx.clone(),
        save_lock: Arc::new(tokio::sync::Mutex::new(())),
    });
    let state = AppState::new(
        root,
        effective.safe,
        effective.no_search,
        max_preview_bytes,
        TrustState::new(trusted, security_level),
    )
    .with_verbose(effective.verbose)
    .with_tls(tls_acceptor.is_some())
    .with_export_limits(
        export_max_bytes,
        effective.export_max_pages,
        effective.export_max_depth,
    )
    .with_limits(limits)
    .with_archive_max_depth(effective.archive_max_depth)
    .with_listen_ports(record.main_port, Some(settings_port))
    .with_html_port(record.html_port)
    .with_runtime(runtime.clone())
    .with_plugins(plugins);

    let link_path = runtime_ctx.link_path();
    let cleanup_ctx = runtime_ctx.clone();
    let generated = settings_link::generate_at_path(&link_path)?;
    let generated_hash = settings_link::load_active(&link_path).map(|record| record.hash);
    let _ = instance::update_runtime_settings_origin(
        &base_dir,
        &record.code,
        &settings_origin,
        Some(settings_port),
    );
    let ready_text = format!(
        "设置页链接：{}\n有效期至：{}（{} 分钟内有效，可重复打开；保存并重启后失效）\n",
        settings_link::link_url(&settings_origin, &generated.token),
        generated.expires_label,
        settings_link::LINK_TTL.as_secs() / 60
    );
    if let Some(parent) = ready_file.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(&ready_file, ready_text)?;

    let app = settings_app(state);
    let restart = runtime.restart.clone();
    let stop_path = instance::settings_stop_path(&base_dir, &record.code);
    let main_lock = PathBuf::from(&record.lock_path);
    let expires_unix = generated.expires_unix;
    let shutdown = async move {
        let mut tick = tokio::time::interval(Duration::from_millis(150));
        let mut main_lock_misses = 0;
        loop {
            tokio::select! {
                _ = shutdown_signal() => break,
                _ = restart.notified() => break,
                _ = tick.tick() => {
                    if stop_path.exists() || settings_link::now_unix() >= expires_unix {
                        break;
                    }
                    if instance::runtime_lock_held(&main_lock) {
                        main_lock_misses = 0;
                    } else {
                        main_lock_misses += 1;
                        if main_lock_misses >= 3 {
                            break;
                        }
                    }
                }
            }
        }
    };
    let result = if let Some(acceptor) = tls_acceptor {
        axum::serve(TlsListener::new(listener, acceptor), app)
            .with_graceful_shutdown(shutdown)
            .await
    } else {
        axum::serve(listener, app)
            .with_graceful_shutdown(shutdown)
            .await
    };
    let _ = std::fs::remove_file(&ready_file);
    let _ = std::fs::remove_file(instance::settings_stop_path(&base_dir, &record.code));
    if let Some(expected_hash) = generated_hash.as_deref() {
        let _ = settings_link::revoke_if_hash(&link_path, expected_hash);
        let current_link = cleanup_ctx.link_path();
        if current_link != link_path {
            let _ = settings_link::revoke_if_hash(&current_link, expected_hash);
        }
    }
    let _ = instance::update_runtime_settings_origin(&base_dir, &record.code, "", None);
    result?;
    Ok(())
}

const SETTINGS_PORT_TRIES: u16 = 10;

async fn bind_settings(
    host: &str,
    requested: Option<u16>,
    main_port: u16,
    html_port: Option<u16>,
) -> Option<(tokio::net::TcpListener, u16)> {
    let start = requested.unwrap_or_else(|| main_port.saturating_add(2));
    for offset in 0..SETTINGS_PORT_TRIES {
        let Some(port) = start.checked_add(offset) else {
            break;
        };
        if port == main_port || Some(port) == html_port {
            continue;
        }
        let addr = format_addr(host, port);
        if let Ok(listener) = tokio::net::TcpListener::bind(&addr).await {
            let actual = listener
                .local_addr()
                .map(|addr| addr.port())
                .unwrap_or(port);
            return Some((listener, actual));
        }
    }
    None
}

/// Standalone settings origin. Only the settings page, its actions and the
/// embedded assets it needs are exposed here; the main origin has no settings
/// routes and cannot share DOM/script access with this origin.
pub fn settings_app(state: AppState) -> Router {
    let router = Router::new()
        .route("/settings", get(settings_page).post(settings_save))
        .route("/settings/lock", any(settings_lock));
    with_settings_assets(router)
        .fallback(settings_not_found)
        .with_state(state.clone())
        .layer(middleware::from_fn_with_state(state, log_request))
        .layer(CompressionLayer::new())
}

/// Shared 404 body for the settings origin (page routes and asset routes).
pub(super) fn settings_not_found_response(is_head: bool) -> Response {
    plain_error(StatusCode::NOT_FOUND, "页面不存在", is_head)
}

async fn settings_not_found(method: Method) -> Response {
    settings_not_found_response(method == Method::HEAD)
}

fn settings_method_not_allowed() -> Response {
    plain_error(StatusCode::METHOD_NOT_ALLOWED, "Method Not Allowed", false)
}

fn settings_cookie_name(runtime: &RuntimeSettings) -> String {
    let key = instance::short_hash(&format!("instance:{}", runtime.instance.code));
    format!("mirador_settings_session_{key}")
}

fn session_cookie<'a>(runtime: &RuntimeSettings, headers: &'a HeaderMap) -> Option<&'a str> {
    let wanted = settings_cookie_name(runtime);
    let cookie = headers.get(header::COOKIE)?.to_str().ok()?;
    for part in cookie.split(';') {
        let Some((name, value)) = part.trim().split_once('=') else {
            continue;
        };
        if name == wanted {
            return Some(value);
        }
    }
    None
}

fn settings_session_state(runtime: &RuntimeSettings, headers: &HeaderMap) -> Option<(String, u64)> {
    let token = session_cookie(runtime, headers)?.to_string();
    let sessions = runtime.settings_sessions.lock().unwrap();
    let session = sessions.get(&token)?;
    let now = Instant::now();
    if session.expires <= now {
        return None;
    }
    let link_path = runtime.instance.link_path();
    let record = settings_link::load_active(&link_path)?;
    if record.hash != session.link_hash {
        return None;
    }
    let remaining = session.expires.saturating_duration_since(now);
    Some((
        token,
        u64::try_from(remaining.as_millis())
            .unwrap_or(u64::MAX)
            .max(1),
    ))
}

fn origin_matches_host(origin: &str, host: &str) -> bool {
    let Some((_, rest)) = origin.split_once("://") else {
        return false;
    };
    let origin_host = rest.split('/').next().unwrap_or(rest);
    !host.is_empty() && origin_host.eq_ignore_ascii_case(host)
}

fn form_checkbox(form: &HashMap<String, String>, name: &str) -> bool {
    form.get(name)
        .is_some_and(|value| matches!(value.as_str(), "on" | "1" | "true"))
}

pub(super) fn split_size_display(raw: &str) -> (String, String) {
    let text = raw.trim();
    if text == "0" {
        return ("0".to_string(), "B".to_string());
    }
    let upper = text.to_ascii_uppercase();
    for unit in ["K", "M", "G"] {
        if let Some(number) = upper.strip_suffix(unit) {
            let original_number = &text[..number.len()];
            if !original_number.is_empty() && original_number.chars().all(|ch| ch.is_ascii_digit())
            {
                return (original_number.to_string(), unit.to_string());
            }
        }
    }
    (text.to_string(), "B".to_string())
}

fn form_size_value(
    form: &HashMap<String, String>,
    field: &str,
    flag: &str,
    missing_default: Option<&str>,
) -> Result<String, String> {
    if let Some(raw_value) = form.get(&format!("{field}_value")) {
        let number = raw_value.trim();
        if number.is_empty() {
            return Err(format!("{flag} 不能为空"));
        }
        if !number.chars().all(|ch| ch.is_ascii_digit()) {
            return Err(format!("{flag} 必须是 0 或正整数"));
        }
        let unit = form
            .get(&format!("{field}_unit"))
            .map(|value| value.trim().to_ascii_uppercase())
            .unwrap_or_else(|| "B".to_string());
        if !matches!(unit.as_str(), "B" | "K" | "M" | "G") {
            return Err(format!("{flag} 单位必须是 B/K/M/G"));
        }
        let combined = if number == "0" {
            "0".to_string()
        } else if unit == "B" {
            number.to_string()
        } else {
            format!("{number}{unit}")
        };
        crate::cli::parse_size_for(&combined, flag).map_err(|err| err.to_string())?;
        Ok(combined)
    } else if form.contains_key(field) {
        let raw = form.get(field).map(|value| value.trim()).unwrap_or("");
        crate::cli::parse_size_for(raw, flag).map_err(|err| err.to_string())?;
        Ok(raw.to_string())
    } else if let Some(default) = missing_default {
        // Older/partial forms predate the resource-limit fields. Keep them
        // loadable by falling back to the built-in default; an explicitly
        // empty or malformed value is still rejected.
        Ok(default.to_string())
    } else {
        Err(format!("{flag} 不能为空"))
    }
}

struct LimitFields {
    archive_max_bytes: String,
    archive_max_extracted_bytes: String,
    archive_max_entries: usize,
    archive_max_entry_bytes: String,
    archive_cache_bytes: String,
    search_scan_files: usize,
    search_scan_time_ms: u64,
    search_max_groups: usize,
    search_max_hits: usize,
    search_hits_per_file: usize,
    folder_zip_max_bytes: String,
    format_max_upload_bytes: String,
    format_max_output_bytes: String,
    format_max_concurrency: usize,
}

/// Parse the `资源限制` form group. Missing fields fall back to defaults so a
/// partial form remains compatible; explicit zero/out-of-range values fail.
fn resource_limits_from_form(form: &HashMap<String, String>) -> Result<LimitFields, String> {
    let default_limits = crate::limits::Limits::default();
    let size = |field: &str, flag: &str, default: &str| -> Result<String, String> {
        form_size_value(form, field, flag, Some(default))
    };
    let count = |name: &str, label: &str, default: usize| -> Result<usize, String> {
        match form.get(name).map(|value| value.trim()) {
            None => Ok(default),
            Some("") => Err(format!("{label}不能为空")),
            Some(raw) => raw
                .parse::<usize>()
                .map_err(|_| format!("{label}必须是正整数")),
        }
    };
    let search_scan_time_ms: u64 = match form.get("search_scan_time_ms").map(|value| value.trim()) {
        None => default_limits.search.scan_time_ms,
        Some("") => return Err("搜索单批扫描时间上限不能为空".to_string()),
        Some(raw) => raw
            .parse::<u64>()
            .map_err(|_| "搜索单批扫描时间上限必须是正整数".to_string())?,
    };
    Ok(LimitFields {
        archive_max_bytes: size(
            "archive_max_bytes",
            "--archive-max-bytes",
            TEXT_ARCHIVE_MAX_BYTES,
        )?,
        archive_max_extracted_bytes: size(
            "archive_max_extracted_bytes",
            "--archive-max-extracted-bytes",
            TEXT_ARCHIVE_MAX_EXTRACTED_BYTES,
        )?,
        archive_max_entries: count(
            "archive_max_entries",
            "压缩包最多条目数",
            default_limits.archive.max_entries,
        )?,
        archive_max_entry_bytes: size(
            "archive_max_entry_bytes",
            "--archive-max-entry-bytes",
            TEXT_ARCHIVE_MAX_ENTRY_BYTES,
        )?,
        archive_cache_bytes: size(
            "archive_cache_bytes",
            "--archive-cache-bytes",
            TEXT_ARCHIVE_CACHE_BYTES,
        )?,
        search_scan_files: count(
            "search_scan_files",
            "搜索单批最多扫描文件数",
            default_limits.search.scan_files,
        )?,
        search_scan_time_ms,
        search_max_groups: count(
            "search_max_groups",
            "搜索结果最多组数",
            default_limits.search.max_groups,
        )?,
        search_max_hits: count(
            "search_max_hits",
            "搜索结果最多条数",
            default_limits.search.max_hits,
        )?,
        search_hits_per_file: count(
            "search_hits_per_file",
            "搜索单文件最多条数",
            default_limits.search.hits_per_file,
        )?,
        folder_zip_max_bytes: size(
            "folder_zip_max_bytes",
            "--folder-zip-max-bytes",
            TEXT_FOLDER_ZIP_MAX_BYTES,
        )?,
        format_max_upload_bytes: size(
            "format_max_upload_bytes",
            "--format-max-upload-bytes",
            TEXT_FORMAT_MAX_UPLOAD_BYTES,
        )?,
        format_max_output_bytes: size(
            "format_max_output_bytes",
            "--format-max-output-bytes",
            TEXT_FORMAT_MAX_OUTPUT_BYTES,
        )?,
        format_max_concurrency: count(
            "format_max_concurrency",
            "格式化并发数",
            default_limits.format.max_concurrency,
        )?,
    })
}

pub(super) fn settings_from_form(form: &HashMap<String, String>) -> Result<StoredSettings, String> {
    let text = |name: &str| {
        form.get(name)
            .map(|value| value.trim().to_string())
            .unwrap_or_default()
    };
    let host = text("host");
    if host.is_empty() || host.chars().any(char::is_whitespace) {
        return Err("监听地址不能为空，也不能包含空白字符".to_string());
    }
    let port: u16 = text("port")
        .parse()
        .map_err(|_| "端口必须是 0–65535 的整数".to_string())?;
    let port_tries: u16 = text("port_tries")
        .parse()
        .map_err(|_| "端口回退次数必须是 0–65535 的整数".to_string())?;
    let html_port_raw = text("html_port");
    let html_port = if html_port_raw.is_empty() {
        None
    } else {
        Some(
            html_port_raw
                .parse::<u16>()
                .map_err(|_| "HTML 第二 origin 端口必须是 0–65535 的整数，或留空".to_string())?,
        )
    };
    let settings_port_raw = text("settings_port");
    let settings_port = if settings_port_raw.is_empty() {
        None
    } else {
        Some(
            settings_port_raw
                .parse::<u16>()
                .map_err(|_| "设置页端口必须是 0–65535 的整数，或留空".to_string())?,
        )
    };
    let root_raw = text("root");
    if root_raw.is_empty() {
        return Err("根目录不能为空".to_string());
    }
    let root = std::fs::canonicalize(&root_raw)
        .map_err(|_| format!("根目录不存在或无法访问：{root_raw}"))?;
    if !root.is_dir() {
        return Err(format!("根目录不是目录：{root_raw}"));
    }
    std::fs::read_dir(&root).map_err(|_| format!("根目录无法读取（权限不足）：{root_raw}"))?;
    let max_preview = form_size_value(form, "max_preview", "--max-preview", None)?;
    let export_max_bytes = form_size_value(form, "export_max_bytes", "--export-max-bytes", None)?;
    let export_max_pages: u32 = text("export_max_pages")
        .parse()
        .map_err(|_| "导出最大页数必须是整数".to_string())?;
    let export_max_depth: u32 = text("export_max_depth")
        .parse()
        .map_err(|_| "导出最大深度必须是整数".to_string())?;
    let limits = resource_limits_from_form(form)?;
    let archive_max_depth = match form.get("archive_max_depth") {
        Some(raw) => {
            let value: u32 = raw
                .trim()
                .parse()
                .map_err(|_| "压缩包最大嵌套深度必须是 1–5 的整数".to_string())?;
            if !(1..=5).contains(&value) {
                return Err("压缩包最大嵌套深度必须是 1–5 的整数".to_string());
            }
            value
        }
        // Older form payloads that predate the field keep the built-in default.
        None => crate::cli::DEFAULT_ARCHIVE_MAX_DEPTH,
    };
    let stored = StoredSettings {
        host: Some(host),
        port: Some(port),
        port_tries: Some(port_tries),
        html_port,
        settings_port,
        root: Some(root.to_string_lossy().to_string()),
        safe: Some(form_checkbox(form, "safe")),
        max_preview: Some(max_preview),
        export_max_bytes: Some(export_max_bytes),
        export_max_pages: Some(export_max_pages),
        export_max_depth: Some(export_max_depth),
        archive_max_bytes: Some(limits.archive_max_bytes),
        archive_max_extracted_bytes: Some(limits.archive_max_extracted_bytes),
        archive_max_entries: Some(limits.archive_max_entries),
        archive_max_entry_bytes: Some(limits.archive_max_entry_bytes),
        archive_cache_bytes: Some(limits.archive_cache_bytes),
        search_scan_files: Some(limits.search_scan_files),
        search_scan_time_ms: Some(limits.search_scan_time_ms),
        search_max_groups: Some(limits.search_max_groups),
        search_max_hits: Some(limits.search_max_hits),
        search_hits_per_file: Some(limits.search_hits_per_file),
        folder_zip_max_bytes: Some(limits.folder_zip_max_bytes),
        format_max_upload_bytes: Some(limits.format_max_upload_bytes),
        format_max_output_bytes: Some(limits.format_max_output_bytes),
        format_max_concurrency: Some(limits.format_max_concurrency),
        archive_max_depth: Some(archive_max_depth),
        no_search: Some(form_checkbox(form, "no_search")),
        tls_cert: None,
        tls_key: None,
        verbose: Some(form_checkbox(form, "verbose")),
    };
    stored.limits()?;
    Ok(stored)
}

async fn validate_listen_preflight(
    state: &AppState,
    stored: &StoredSettings,
) -> Result<(), String> {
    let host = stored.host.as_deref().unwrap_or("127.0.0.1");
    let port = stored.port.unwrap_or(state.main_port.unwrap_or(8000));
    if let Some(settings_port) = stored.settings_port {
        if settings_port == port {
            return Err("设置页端口不能与监听端口相同".to_string());
        }
        if stored.html_port == Some(settings_port) {
            return Err("设置页端口不能与 HTML 第二 origin 端口相同".to_string());
        }
    }
    if let Some(html_port) = stored.html_port
        && html_port != 0
        && html_port == port
    {
        return Err("HTML 第二 origin 端口不能与监听端口相同".to_string());
    }
    if tokio::net::lookup_host((host, port)).await.is_err() {
        return Err(format!("监听地址无法解析：{host}"));
    }
    let held_by_process = |candidate: u16| {
        state.main_port == Some(candidate)
            || state.settings_port == Some(candidate)
            || state.html_port == Some(candidate)
    };
    if port != 0 && state.main_port != Some(port) && !held_by_process(port) {
        match tokio::net::TcpListener::bind(format_addr(host, port)).await {
            Ok(listener) => drop(listener),
            Err(_) => return Err(format!("无法监听 {host}:{port}，端口可能被占用")),
        }
    }
    if let Some(settings_port) = stored.settings_port
        && settings_port != 0
        && !held_by_process(settings_port)
    {
        match tokio::net::TcpListener::bind(format_addr(host, settings_port)).await {
            Ok(listener) => drop(listener),
            Err(_) => {
                return Err(format!(
                    "无法监听设置页端口 {host}:{settings_port}，端口可能被占用"
                ));
            }
        }
    }
    if let Some(html_port) = stored.html_port
        && html_port != 0
        && !held_by_process(html_port)
    {
        match tokio::net::TcpListener::bind(format_addr(host, html_port)).await {
            Ok(listener) => drop(listener),
            Err(_) => {
                return Err(format!(
                    "无法监听 HTML 第二 origin 端口 {host}:{html_port}，端口可能被占用"
                ));
            }
        }
    }
    Ok(())
}

fn save_uploaded_tool(base_dir: &Path, command: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    use std::io::Write;
    let tools_dir = base_dir.join("tools");
    std::fs::create_dir_all(&tools_dir)
        .map_err(|error| format!("无法创建工具目录 {}：{error}", tools_dir.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tools_dir, std::fs::Permissions::from_mode(0o755));
    }
    let digest = {
        use sha2::{Digest, Sha256};
        let hash = Sha256::digest(bytes);
        let mut out = String::with_capacity(24);
        for byte in hash.iter().take(6) {
            out.push_str(&format!("{byte:02x}"));
        }
        out
    };
    let file_name = if cfg!(windows) {
        format!("{command}-{digest}.exe")
    } else {
        format!("{command}-{digest}")
    };
    let target = tools_dir.join(file_name);
    let temp = tools_dir.join(format!(".{command}.tmp"));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o755);
    }
    let mut file = options
        .open(&temp)
        .map_err(|error| format!("无法写入上传工具 {}：{error}", temp.display()))?;
    file.write_all(bytes)
        .map_err(|error| format!("无法写入上传工具 {}：{error}", temp.display()))?;
    drop(file);
    if std::fs::rename(&temp, &target).is_err() {
        let _ = std::fs::remove_file(&target);
        if std::fs::rename(&temp, &target).is_err() {
            std::fs::write(&target, bytes)
                .map_err(|error| format!("无法保存上传工具 {}：{error}", target.display()))?;
            let _ = std::fs::remove_file(&temp);
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o755));
    }
    Ok(target)
}

fn parse_tls_path_field(
    form: &HashMap<String, String>,
    name: &str,
    label: &str,
) -> Result<Option<Option<PathBuf>>, String> {
    let Some(raw) = form.get(name) else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(Some(None));
    }
    if !Path::new(trimmed).is_absolute() {
        return Err(format!("{label}必须是服务器上的绝对路径"));
    }
    Ok(Some(Some(PathBuf::from(trimmed))))
}

pub(super) fn remove_managed_tls_files(dir: &Path) {
    for name in ["cert.pem", "key.pem", "cert.pem.tmp", "key.pem.tmp"] {
        let _ = std::fs::remove_file(dir.join(name));
    }
    let _ = std::fs::remove_dir(dir);
}

fn resolve_tls_settings(
    form: &HashMap<String, String>,
    cert_upload: Option<&[u8]>,
    key_upload: Option<&[u8]>,
    current: &(Option<PathBuf>, Option<PathBuf>),
    tls_dir: &Path,
) -> Result<(Option<String>, Option<String>), String> {
    let clear = form_checkbox(form, "tls_clear");
    if clear {
        if cert_upload.is_some() || key_upload.is_some() {
            return Err("不要同时选择 TLS 文件和移除配置".to_string());
        }
        return Ok((None, None));
    }
    let manual_cert = parse_tls_path_field(form, "tls_cert_path", "TLS 证书路径")?;
    let manual_key = parse_tls_path_field(form, "tls_key_path", "TLS 私钥路径")?;
    let manual_cert = match manual_cert {
        None => current.0.clone(),
        Some(value) => value,
    };
    let manual_key = match manual_key {
        None => current.1.clone(),
        Some(value) => value,
    };
    if cert_upload.is_none() && key_upload.is_none() {
        if manual_cert.is_none() && manual_key.is_none() {
            return Ok((None, None));
        }
        let (Some(cert), Some(key)) = (&manual_cert, &manual_key) else {
            return Err("启用 TLS 需要同时提供证书和私钥".to_string());
        };
        if let Err(error) = load_tls(cert, key) {
            return Err(format!("TLS 配置无效：{error}"));
        }
        return Ok((
            Some(cert.to_string_lossy().to_string()),
            Some(key.to_string_lossy().to_string()),
        ));
    }
    std::fs::create_dir_all(tls_dir)
        .map_err(|error| format!("无法创建 TLS 配置目录 {}：{error}", tls_dir.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(tls_dir, std::fs::Permissions::from_mode(0o700));
    }
    let cert_tmp = tls_dir.join("cert.pem.tmp");
    let key_tmp = tls_dir.join("key.pem.tmp");
    let cert_final = tls_dir.join("cert.pem");
    let key_final = tls_dir.join("key.pem");
    let cleanup = || {
        let _ = std::fs::remove_file(&cert_tmp);
        let _ = std::fs::remove_file(&key_tmp);
    };
    if let Some(bytes) = cert_upload
        && let Err(error) = fsutil::write_private(&cert_tmp, bytes)
            .map_err(|error| format!("无法写入 {}：{error}", cert_tmp.display()))
    {
        cleanup();
        return Err(error);
    }
    if let Some(bytes) = key_upload
        && let Err(error) = fsutil::write_private(&key_tmp, bytes)
            .map_err(|error| format!("无法写入 {}：{error}", key_tmp.display()))
    {
        cleanup();
        return Err(error);
    }
    let cert_check = if cert_upload.is_some() {
        cert_tmp.clone()
    } else if let Some(existing) = &manual_cert {
        existing.clone()
    } else {
        cleanup();
        return Err("启用 TLS 需要同时提供证书和私钥".to_string());
    };
    let key_check = if key_upload.is_some() {
        key_tmp.clone()
    } else if let Some(existing) = &manual_key {
        existing.clone()
    } else {
        cleanup();
        return Err("启用 TLS 需要同时提供证书和私钥".to_string());
    };
    if let Err(error) = load_tls(&cert_check, &key_check) {
        cleanup();
        return Err(format!("TLS 配置无效：{error}"));
    }
    let final_cert = if cert_upload.is_some() {
        let _ = std::fs::remove_file(&cert_final);
        std::fs::rename(&cert_tmp, &cert_final)
            .map_err(|error| format!("无法保存 TLS 证书：{error}"))?;
        cert_final.clone()
    } else {
        manual_cert.unwrap_or_else(|| cert_final.clone())
    };
    let final_key = if key_upload.is_some() {
        let _ = std::fs::remove_file(&key_final);
        std::fs::rename(&key_tmp, &key_final)
            .map_err(|error| format!("无法保存 TLS 私钥：{error}"))?;
        key_final.clone()
    } else {
        manual_key.unwrap_or_else(|| key_final.clone())
    };
    cleanup();
    Ok((
        Some(final_cert.to_string_lossy().to_string()),
        Some(final_key.to_string_lossy().to_string()),
    ))
}

fn settings_field_value(
    form: Option<&HashMap<String, String>>,
    name: &str,
    fallback: String,
) -> String {
    match form {
        Some(form) => form.get(name).cloned().unwrap_or_default(),
        None => fallback,
    }
}

fn settings_checked(form: Option<&HashMap<String, String>>, name: &str, fallback: bool) -> bool {
    match form {
        Some(form) => form_checkbox(form, name),
        None => fallback,
    }
}

fn plugin_card_html(
    record: &crate::plugin::PluginRecord,
    form: Option<&HashMap<String, String>>,
    overrides: &std::collections::BTreeMap<String, bool>,
    providers: &std::collections::BTreeMap<String, Vec<&crate::plugin::PluginRecord>>,
    formatter_paths: &BTreeMap<String, String>,
    formatter_style: bool,
) -> String {
    let descriptor = &record.descriptor;
    let core = descriptor.kind == crate::plugin::PluginKind::Core;
    let system_command = descriptor
        .id
        .strip_prefix("format-system-")
        .filter(|command| crate::plugin::is_supported_system_tool(command));
    let checked = if core {
        false
    } else if let Some(form) = form {
        form_checkbox(form, &format!("plugin:{}", descriptor.id))
    } else {
        record.status != crate::plugin::PluginStatus::Disabled
            && overrides.get(&descriptor.id) != Some(&false)
    };
    let status_class = match record.status {
        crate::plugin::PluginStatus::Active => "is-active",
        crate::plugin::PluginStatus::Disabled => "is-muted",
        crate::plugin::PluginStatus::Blocked | crate::plugin::PluginStatus::Unavailable => {
            "is-warn"
        }
        crate::plugin::PluginStatus::Failed => "is-error",
    };
    let status_chip = if system_command.is_some() {
        match record.status {
            crate::plugin::PluginStatus::Active => {
                "<span class=\"plugin-chip plugin-status is-active\">已生效</span>".to_string()
            }
            crate::plugin::PluginStatus::Disabled => format!(
                "<span class=\"plugin-chip plugin-status is-muted\">{}</span>",
                record.status.label()
            ),
            crate::plugin::PluginStatus::Unavailable => {
                "<span class=\"plugin-chip plugin-status is-warn\">未生效</span>".to_string()
            }
            _ => format!(
                "<span class=\"plugin-chip plugin-status {}\">{}</span>",
                status_class,
                escape_html(record.status.label())
            ),
        }
    } else if record.status == crate::plugin::PluginStatus::Active {
        String::new()
    } else {
        format!(
            "<span class=\"plugin-chip plugin-status {}\">{}</span>",
            status_class,
            escape_html(record.status.label())
        )
    };
    let reason = record
        .reason
        .as_ref()
        .map(|reason| {
            format!(
                "<p class=\"plugin-reason\">原因：{}</p>",
                escape_html(reason)
            )
        })
        .unwrap_or_default();
    let mut dep_targets: Vec<(Option<&crate::plugin::PluginRecord>, String)> = Vec::new();
    let mut seen_dep_ids = std::collections::BTreeSet::new();
    for capability in &descriptor.requires {
        let matched = providers.get(capability);
        let non_core: Vec<&crate::plugin::PluginRecord> = matched
            .map(|list| {
                list.iter()
                    .copied()
                    .filter(|provider| provider.descriptor.kind != crate::plugin::PluginKind::Core)
                    .collect()
            })
            .unwrap_or_default();
        if non_core.is_empty() {
            if matched.is_none_or(|list| list.is_empty()) {
                dep_targets.push((None, capability.clone()));
            }
            continue;
        }
        for provider in non_core {
            if seen_dep_ids.insert(provider.descriptor.id.clone()) {
                dep_targets.push((Some(provider), capability.clone()));
            }
        }
    }
    let deps = if dep_targets.is_empty() {
        String::new()
    } else {
        let mut chips = String::new();
        let mut names = Vec::new();
        for (provider, capability) in &dep_targets {
            match provider {
                Some(provider) => {
                    names.push(format!(
                        "{} ({})",
                        provider.descriptor.name, provider.descriptor.id
                    ));
                    chips.push_str(&format!(
                        "<span class=\"plugin-dep{off}\">{name} <code>{id}</code>{state}</span>",
                        off = if provider.active { "" } else { " is-off" },
                        name = escape_html(&provider.descriptor.name),
                        id = escape_html(&provider.descriptor.id),
                        state = if provider.active {
                            String::new()
                        } else {
                            format!(" <em>{}</em>", escape_html(provider.status.label()))
                        }
                    ));
                }
                None => {
                    names.push(format!("未声明的能力 {capability}"));
                    chips.push_str(&format!(
                        "<span class=\"plugin-dep is-missing\">未声明的能力 <code>{}</code></span>",
                        escape_html(capability)
                    ));
                }
            }
        }
        let tip = format!(
            "{} 依赖：{}。依赖插件被关闭或不可用时，本插件会标记“缺少依赖”且不会激活。",
            descriptor.name,
            names.join("、")
        );
        format!(
            "<div class=\"plugin-deps\"><span class=\"plugin-deps-label\">依赖</span>{chips}\
             <span class=\"settings-help\" tabindex=\"0\" role=\"note\" aria-label=\"{tip}\" data-tip=\"{tip}\">?</span></div>",
            tip = escape_html(&tip)
        )
    };
    let control_label = if formatter_style {
        if checked { "已启用" } else { "已停用" }
    } else {
        "启用"
    };
    let control = if core {
        format!(
            "<span class=\"plugin-locked\">{}始终启用</span>",
            icon("lock")
        )
    } else {
        format!(
            "<label class=\"plugin-toggle\"><input type=\"checkbox\" name=\"plugin:{id}\"{checked} \
             aria-label=\"启用插件 {name}\"><span class=\"plugin-switch\" aria-hidden=\"true\"></span>\
             <span class=\"plugin-toggle-label\">{control_label}</span></label>",
            id = escape_html(&descriptor.id),
            checked = if checked { " checked" } else { "" },
            name = escape_html(&descriptor.name),
            control_label = control_label
        )
    };
    let path_config = system_command
        .map(|command| plugin_path_config_html(command, record, form, formatter_paths))
        .unwrap_or_default();
    let (help_trigger, help_panel) = settings_help::plugin_help(record);
    let expandable_class = if path_config.is_empty() {
        ""
    } else {
        " plugin-card-expandable"
    };
    if formatter_style {
        let title = system_command.unwrap_or(descriptor.name.as_str());
        let subtitle = if system_command.is_some() {
            format!("系统工具 · {}", descriptor.kind.label())
        } else if descriptor.kind == crate::plugin::PluginKind::Builtin {
            "内置 · 格式化器".to_string()
        } else {
            format!("外部插件 · {}", descriptor.kind.label())
        };
        let icon_name = if system_command.is_some() {
            "terminal"
        } else {
            "code"
        };
        let raw_reason = record
            .reason
            .clone()
            .unwrap_or_else(|| record.status.label().to_string());
        let alert = if !record.active && record.status != crate::plugin::PluginStatus::Disabled {
            let (alert_title, alert_detail) = if let Some(command) = system_command {
                if raw_reason.contains("找不到可执行文件") {
                    (
                        "找不到可执行文件".to_string(),
                        format!("系统无法找到 {command}，请检查可执行文件路径配置。"),
                    )
                } else if raw_reason.contains("可执行文件") {
                    ("可执行文件不可用".to_string(), raw_reason.clone())
                } else {
                    (record.status.label().to_string(), raw_reason.clone())
                }
            } else {
                (record.status.label().to_string(), raw_reason.clone())
            };
            format!(
                "<div class=\"fmt-card-alert\"><span class=\"fmt-card-alert-icon\">{icon}</span>\
                 <div class=\"fmt-card-alert-copy\"><div class=\"fmt-card-alert-title\">{alert_title}</div>\
                 <p class=\"fmt-card-alert-detail plugin-reason\">{alert_detail}</p></div></div>",
                icon = icon("error"),
                alert_title = escape_html(&alert_title),
                alert_detail = escape_html(&alert_detail)
            )
        } else {
            String::new()
        };
        let (state_class, state_label) = if record.status == crate::plugin::PluginStatus::Disabled {
            ("is-muted", "已禁用")
        } else if record.active {
            ("is-active", "已生效")
        } else {
            ("is-inactive", "未生效")
        };
        let alert_body = if alert.is_empty() {
            String::new()
        } else {
            format!("<div class=\"fmt-card-body\">{alert}</div>")
        };
        return format!(
            "<div class=\"plugin-card fmt-card{core_class}{expandable_class}\" data-plugin-id=\"{id}\"><div class=\"fmt-card-head\">\
             <div class=\"fmt-card-head-main\"><span class=\"fmt-card-icon\">{icon}</span>\
             <div class=\"fmt-card-heading\"><div class=\"fmt-card-title\"><span class=\"plugin-name\">{title}</span>\
             {help_trigger}\
             <span class=\"plugin-config-state {state_class}\">{state_label}</span>\
             </div>\
             <span class=\"plugin-chip plugin-kind\">{subtitle}</span></div></div>\
             <div class=\"fmt-card-side\">{control}</div></div>\
             <div class=\"fmt-card-divider\"></div>{alert_body}{path_config}\
             <code class=\"plugin-id\">{id}</code>{help_panel}</div>",
            core_class = if core { " is-core" } else { "" },
            expandable_class = expandable_class,
            id = escape_html(&descriptor.id),
            icon = icon(icon_name),
            title = escape_html(title),
            subtitle = escape_html(&subtitle),
            state_class = state_class,
            state_label = state_label,
            control = control,
            alert_body = alert_body,
            path_config = path_config,
            help_trigger = help_trigger,
            help_panel = help_panel
        );
    }
    format!(
        "<div class=\"plugin-card{core_class}{expandable_class}\"><div class=\"plugin-card-row\">\
         <div class=\"plugin-card-main\">\
         <div class=\"plugin-card-title\"><span class=\"plugin-name\">{name}</span>\
         {help_trigger}\
         <span class=\"plugin-chip plugin-kind\">{kind}</span>{status_chip}</div>\
         <p class=\"plugin-desc\">{description}</p>{reason}{deps}\
         <code class=\"plugin-id\">{id}</code></div>{control}</div>{path_config}{help_panel}</div>",
        core_class = if core { " is-core" } else { "" },
        expandable_class = expandable_class,
        deps = deps,
        name = escape_html(&descriptor.name),
        kind = escape_html(descriptor.kind.label()),
        description = escape_html(&descriptor.description),
        id = escape_html(&descriptor.id),
        path_config = path_config,
        help_trigger = help_trigger,
        help_panel = help_panel
    )
}

fn plugin_path_config_html(
    command: &str,
    record: &crate::plugin::PluginRecord,
    form: Option<&HashMap<String, String>>,
    saved: &BTreeMap<String, String>,
) -> String {
    let saved_path = saved.get(command).map(String::as_str).unwrap_or("");
    let value = match form {
        Some(form) => form
            .get(&format!("formatter_path_{command}"))
            .map(|value| value.trim())
            .unwrap_or(saved_path),
        None => saved_path,
    };
    let effective = record
        .effective_path
        .as_ref()
        .map(|path| path.to_string_lossy().to_string());
    let source = effective.as_deref().map(|path| {
        if saved_path.trim() == path.trim() {
            "设置路径"
        } else {
            "PATH 探测"
        }
    });
    let placeholder = format!("/usr/local/bin/{command}");
    let open_attr = "";
    let (help_trigger, help_panel) = settings_help::plugin_path_help(command);
    let summary_text = if record.active {
        if let Some(path) = effective.as_deref() {
            let source = source.unwrap_or("PATH 探测");
            format!("{path}（{source}）")
        } else {
            "尚未配置有效的执行路径".to_string()
        }
    } else if record.status == crate::plugin::PluginStatus::Disabled {
        if value.is_empty() {
            "尚未配置有效的执行路径".to_string()
        } else {
            value.to_string()
        }
    } else if let Some(path) = effective.as_deref() {
        format!("{path}（不可用）")
    } else if value.is_empty() {
        "尚未配置有效的执行路径".to_string()
    } else {
        format!("{value}（不可用）")
    };
    format!(
        "<details class=\"plugin-config\"{open_attr}><summary class=\"plugin-config-summary\">\
         <span class=\"fmt-path-icon\">{folder_icon}</span>\
         <span class=\"fmt-path-copy\"><span class=\"plugin-config-label\">可执行文件路径</span>\
         <span class=\"plugin-config-value\" title=\"{summary}\">{summary}</span></span>\
         <span class=\"plugin-config-chevron\">{chevron}</span></summary>\
         <div class=\"plugin-config-body\">\
         <div class=\"settings-field\"><span>服务器上的工具路径{help_trigger}</span>\
         <div class=\"path-picker\">\
         <input class=\"path-picker-input\" name=\"formatter_path_{command}\" value=\"{value}\" placeholder=\"{placeholder}\" autocomplete=\"off\" spellcheck=\"false\">\
         <label class=\"path-picker-button\" title=\"选择本机可执行文件上传\"><span class=\"path-picker-label\">选择文件</span>\
         <input class=\"path-picker-file\" type=\"file\" name=\"formatter_file_{command}\" aria-label=\"上传 {command} 可执行文件\"></label>\
         </div></div>{help_panel}\
         <p class=\"settings-path\">填写服务器上的工具路径，或点击“选择文件”上传；上传的文件会保存到全局 <code>tools/</code> 目录并自动填入路径，优先于手动填写。留空时会从系统 PATH 自动查找同名工具；找不到或无法使用时改用内置 Prettier。</p>\
         </div></details>",
        open_attr = open_attr,
        summary = escape_html(&summary_text),
        folder_icon = icon("folder"),
        chevron = icon("chevron"),
        command = escape_html(command),
        value = escape_html(value),
        placeholder = escape_html(&placeholder),
        help_trigger = help_trigger,
        help_panel = help_panel
    )
}

#[allow(clippy::too_many_arguments)]
fn plugin_group_html(
    title: &str,
    description: &str,
    records: &[&crate::plugin::PluginRecord],
    form: Option<&HashMap<String, String>>,
    overrides: &std::collections::BTreeMap<String, bool>,
    providers: &std::collections::BTreeMap<String, Vec<&crate::plugin::PluginRecord>>,
    formatter_paths: &BTreeMap<String, String>,
    extra: &str,
    formatter_style: bool,
) -> String {
    if records.is_empty() && extra.is_empty() {
        return String::new();
    }
    let cards = records
        .iter()
        .map(|record| {
            plugin_card_html(
                record,
                form,
                overrides,
                providers,
                formatter_paths,
                formatter_style,
            )
        })
        .collect::<String>();
    let open_attr = "";
    format!(
        "<details class=\"plugin-group\"{open_attr}><summary class=\"plugin-group-head\">\
         <span class=\"plugin-group-title\">{title}</span>\
         <span class=\"plugin-group-meta\"><span class=\"plugin-group-count\">{count} 项</span>\
         <span class=\"plugin-group-chevron\">{chevron}</span></span></summary>\
         <div class=\"plugin-group-body\"><p class=\"plugin-group-desc\">{description}</p>\
         <div class=\"plugin-cards\">{cards}</div>{extra}</div></details>",
        count = records.len(),
        description = escape_html(description),
        chevron = icon("chevron"),
        open_attr = open_attr
    )
}

fn is_format_plugin(record: &crate::plugin::PluginRecord) -> bool {
    !record.provider_ids.is_empty()
        || record.descriptor.id.starts_with("format-")
        || record.descriptor.id.starts_with("plugin.")
}

fn formatter_paths_from_form(
    form: &HashMap<String, String>,
) -> Result<BTreeMap<String, String>, String> {
    let mut paths = BTreeMap::new();
    for (name, raw) in form {
        let Some(command) = name.strip_prefix("formatter_path_") else {
            continue;
        };
        if command.is_empty() {
            continue;
        }
        if !crate::plugin::is_supported_system_tool(command) {
            return Err(format!("不支持的格式化工具：{command}"));
        }
        let path = raw.trim();
        if path.is_empty() {
            continue;
        }
        if path.len() > 4096
            || path
                .chars()
                .any(|ch| ch == '\0' || ch == '\n' || ch == '\r')
        {
            return Err(format!("{command} 的路径格式不正确"));
        }
        if !Path::new(path).is_absolute() {
            return Err(format!("{command} 的路径必须是服务器上的绝对路径"));
        }
        paths.insert(command.to_string(), path.to_string());
    }
    Ok(paths)
}

fn plugin_summary_html(state: &AppState, form: Option<&HashMap<String, String>>) -> String {
    let host = &state.plugins;
    let (plugin_config, _) = crate::plugin::load_plugin_config();
    let overrides = plugin_config.overrides;
    let formatter_paths = plugin_config.formatter_paths;
    let core: Vec<_> = host
        .records
        .iter()
        .filter(|record| record.descriptor.kind == crate::plugin::PluginKind::Core)
        .collect();
    let content: Vec<_> = host
        .records
        .iter()
        .filter(|record| {
            record.descriptor.kind != crate::plugin::PluginKind::Core && !is_format_plugin(record)
        })
        .collect();
    let formatters: Vec<_> = host
        .records
        .iter()
        .filter(|record| {
            record.descriptor.kind != crate::plugin::PluginKind::Core && is_format_plugin(record)
        })
        .collect();
    let dirs_lines = if host.plugin_dirs.is_empty() {
        "（仅内置插件）".to_string()
    } else {
        host.plugin_dirs
            .iter()
            .map(|dir| escape_html(&dir.display().to_string()))
            .collect::<Vec<_>>()
            .join("<br>")
    };
    let diagnostics = if host.diagnostics.is_empty() {
        String::new()
    } else {
        format!(
            "<div class=\"plugin-diagnostics-wrap\"><p class=\"plugin-missing-title\">清单与配置诊断</p>\
             <ul class=\"plugin-diagnostics\">{}</ul></div>",
            host.diagnostics
                .iter()
                .map(|message| format!("<li>{}</li>", escape_html(message)))
                .collect::<String>()
        )
    };
    let mut providers: std::collections::BTreeMap<String, Vec<&crate::plugin::PluginRecord>> =
        std::collections::BTreeMap::new();
    for record in &host.records {
        for capability in &record.descriptor.provides {
            providers
                .entry(capability.clone())
                .or_default()
                .push(record);
        }
    }
    let core_html = plugin_group_html(
        "核心能力",
        "文件树、原始文件打开/下载、导航、文件名搜索、主题设置与安全外壳。核心服务始终内嵌，不可关闭。",
        &core,
        form,
        &overrides,
        &providers,
        &formatter_paths,
        "",
        false,
    );
    let content_html = plugin_group_html(
        "内容与预览",
        "对文件内容做理解、渲染和操作的内置扩展。关闭后回落到基础行为：浏览器直接打开原文件，或搜索只匹配文件名。",
        &content,
        form,
        &overrides,
        &providers,
        &formatter_paths,
        "",
        false,
    );
    let format_extra = format!(
        "<input type=\"hidden\" name=\"format_paths_form\" value=\"1\">\
         <input type=\"hidden\" name=\"plugins_revision\" value=\"{}\">",
        escape_html(
            &form
                .and_then(|values| values.get("plugins_revision").cloned())
                .unwrap_or_else(crate::plugin::plugin_config_revision)
        )
    );
    let format_html = plugin_group_html(
        "格式化器",
        "为源码页提供临时格式化的能力。Prettier 随程序内置；外部工具优先读取每个插件的路径配置，留空则按 PATH 探测，不可用时回落内置 Prettier。",
        &formatters,
        form,
        &overrides,
        &providers,
        &formatter_paths,
        &format_extra,
        true,
    );
    let open_attr = "";
    format!(
        "<details class=\"settings-group settings-disclosure settings-plugins\" id=\"settings-plugins\"{open_attr}>\
         <summary class=\"settings-summary\"><span class=\"settings-summary-text\"><span class=\"settings-summary-title\">插件与能力</span>\
         <span class=\"settings-summary-desc\">核心能力、内容与预览、格式化器的启用状态与开关</span></span>\
         <span class=\"settings-summary-actions\"><span class=\"settings-summary-flags\" data-summary-flags></span><span class=\"settings-disclosure-chevron\">{chevron}</span></span></summary>\
         <div class=\"settings-disclosure-body\">\
         <p class=\"settings-path\">插件开关随设置一起写入，点击“保存”或“保存并重启”后生效；核心能力不可关闭。</p>\
         {core_html}{content_html}{format_html}\
         <div class=\"plugin-footnote\"><p class=\"settings-path\">插件目录：<br>{dirs_lines}</p>{diagnostics}</div>\
         <input type=\"hidden\" name=\"plugins_form\" value=\"1\"></div></details>",
        chevron = icon("chevron"),
        dirs_lines = dirs_lines,
        open_attr = open_attr
    )
}

fn host_mode_label(host: &str) -> String {
    match host {
        "127.0.0.1" => "仅本机".to_string(),
        "0.0.0.0" => "对外开放".to_string(),
        other => other.to_string(),
    }
}

#[derive(Debug)]
pub(super) struct OverrideDisplay {
    pub(super) field: &'static str,
    /// Complete baseline text, e.g. `原配置值：777K` or `默认值：8000`.
    pub(super) baseline: String,
}

fn bool_display(value: bool, on: &str, off: &str) -> String {
    if value { on } else { off }.to_string()
}

fn size_values_equal(left: &str, right: &str) -> bool {
    match (
        crate::cli::parse_size_for(left, "size"),
        crate::cli::parse_size_for(right, "size"),
    ) {
        (Ok(left), Ok(right)) => left == right,
        _ => left == right,
    }
}

/// The value each setting would have without this run's explicit CLI flags:
/// the profile's saved value, otherwise the built-in default. A stored
/// `html_port` / `settings_port` of `None` means "auto", which is also the
/// default.
fn settings_baseline(
    stored: &crate::settings::StoredSettings,
    default_root: Option<&str>,
    effective_root: &str,
) -> crate::settings::StoredSettings {
    let defaults = Cli::try_parse_from(["mirador"]).expect("built-in CLI defaults must parse");
    crate::settings::StoredSettings {
        host: stored.host.clone().or(Some(defaults.host)),
        port: stored.port.or(Some(defaults.port)),
        port_tries: stored.port_tries.or(Some(defaults.port_tries)),
        html_port: stored.html_port,
        settings_port: stored.settings_port,
        // Older runtime records predate `default_root`; fall back to the
        // effective root so we never invent an override.
        root: stored
            .root
            .clone()
            .or_else(|| default_root.map(str::to_string))
            .or_else(|| Some(effective_root.to_string())),
        safe: stored.safe.or(Some(defaults.safe)),
        max_preview: stored.max_preview.clone().or(Some(defaults.max_preview)),
        export_max_bytes: stored
            .export_max_bytes
            .clone()
            .or(Some(defaults.export_max_bytes)),
        export_max_pages: stored.export_max_pages.or(Some(defaults.export_max_pages)),
        export_max_depth: stored.export_max_depth.or(Some(defaults.export_max_depth)),
        archive_max_bytes: stored
            .archive_max_bytes
            .clone()
            .or(Some(defaults.archive_max_bytes)),
        archive_max_extracted_bytes: stored
            .archive_max_extracted_bytes
            .clone()
            .or(Some(defaults.archive_max_extracted_bytes)),
        archive_max_entries: stored
            .archive_max_entries
            .or(Some(defaults.archive_max_entries)),
        archive_max_entry_bytes: stored
            .archive_max_entry_bytes
            .clone()
            .or(Some(defaults.archive_max_entry_bytes)),
        archive_cache_bytes: stored
            .archive_cache_bytes
            .clone()
            .or(Some(defaults.archive_cache_bytes)),
        search_scan_files: stored
            .search_scan_files
            .or(Some(defaults.search_scan_files)),
        search_scan_time_ms: stored
            .search_scan_time_ms
            .or(Some(defaults.search_scan_time_ms)),
        search_max_groups: stored
            .search_max_groups
            .or(Some(defaults.search_max_groups)),
        search_max_hits: stored.search_max_hits.or(Some(defaults.search_max_hits)),
        search_hits_per_file: stored
            .search_hits_per_file
            .or(Some(defaults.search_hits_per_file)),
        folder_zip_max_bytes: stored
            .folder_zip_max_bytes
            .clone()
            .or(Some(defaults.folder_zip_max_bytes)),
        format_max_upload_bytes: stored
            .format_max_upload_bytes
            .clone()
            .or(Some(defaults.format_max_upload_bytes)),
        format_max_output_bytes: stored
            .format_max_output_bytes
            .clone()
            .or(Some(defaults.format_max_output_bytes)),
        format_max_concurrency: stored
            .format_max_concurrency
            .or(Some(defaults.format_max_concurrency)),
        archive_max_depth: stored
            .archive_max_depth
            .or(Some(defaults.archive_max_depth)),
        no_search: stored.no_search.or(Some(defaults.no_search)),
        tls_cert: stored.tls_cert.clone(),
        tls_key: stored.tls_key.clone(),
        verbose: stored.verbose.or(Some(defaults.verbose)),
    }
}

/// CLI override marks for the `资源限制` group. Split out of
/// `build_override_displays` so the long existing override list stays within
/// its size baseline and the new fields share one display rule.
fn push_limit_overrides(
    out: &mut Vec<OverrideDisplay>,
    explicit: &HashSet<String>,
    stored: &StoredSettings,
    effective: &EffectiveSettings,
    baseline: &StoredSettings,
) {
    let has = |name: &str| explicit.contains(name);
    let mut push = |field: &'static str,
                    active: bool,
                    differs: bool,
                    stored_display: Option<String>,
                    default_display: Option<String>| {
        if !active || !differs {
            return;
        }
        let text = match (stored_display, default_display) {
            (Some(value), _) => format!("原配置值：{value}"),
            (None, Some(value)) => format!("默认值：{value}"),
            (None, None) => "默认值".to_string(),
        };
        out.push(OverrideDisplay {
            field,
            baseline: text,
        });
    };
    {
        let mut size = |field: &'static str,
                        stored_value: Option<&str>,
                        baseline_value: Option<&str>,
                        effective_value: &str| {
            push(
                field,
                has(field),
                !baseline_value.is_some_and(|value| size_values_equal(value, effective_value)),
                stored_value.map(str::to_string),
                baseline_value.map(str::to_string),
            );
        };
        size(
            "archive_max_bytes",
            stored.archive_max_bytes.as_deref(),
            baseline.archive_max_bytes.as_deref(),
            &effective.archive_max_bytes,
        );
        size(
            "archive_max_extracted_bytes",
            stored.archive_max_extracted_bytes.as_deref(),
            baseline.archive_max_extracted_bytes.as_deref(),
            &effective.archive_max_extracted_bytes,
        );
        size(
            "archive_max_entry_bytes",
            stored.archive_max_entry_bytes.as_deref(),
            baseline.archive_max_entry_bytes.as_deref(),
            &effective.archive_max_entry_bytes,
        );
        size(
            "archive_cache_bytes",
            stored.archive_cache_bytes.as_deref(),
            baseline.archive_cache_bytes.as_deref(),
            &effective.archive_cache_bytes,
        );
        size(
            "folder_zip_max_bytes",
            stored.folder_zip_max_bytes.as_deref(),
            baseline.folder_zip_max_bytes.as_deref(),
            &effective.folder_zip_max_bytes,
        );
        size(
            "format_max_upload_bytes",
            stored.format_max_upload_bytes.as_deref(),
            baseline.format_max_upload_bytes.as_deref(),
            &effective.format_max_upload_bytes,
        );
        size(
            "format_max_output_bytes",
            stored.format_max_output_bytes.as_deref(),
            baseline.format_max_output_bytes.as_deref(),
            &effective.format_max_output_bytes,
        );
    }
    {
        let mut number = |field: &'static str,
                          stored_value: Option<usize>,
                          baseline_value: Option<usize>,
                          effective_value: usize| {
            push(
                field,
                has(field),
                baseline_value != Some(effective_value),
                stored_value.map(|value| value.to_string()),
                baseline_value.map(|value| value.to_string()),
            );
        };
        number(
            "archive_max_entries",
            stored.archive_max_entries,
            baseline.archive_max_entries,
            effective.archive_max_entries,
        );
        number(
            "search_scan_files",
            stored.search_scan_files,
            baseline.search_scan_files,
            effective.search_scan_files,
        );
        number(
            "search_max_groups",
            stored.search_max_groups,
            baseline.search_max_groups,
            effective.search_max_groups,
        );
        number(
            "search_max_hits",
            stored.search_max_hits,
            baseline.search_max_hits,
            effective.search_max_hits,
        );
        number(
            "search_hits_per_file",
            stored.search_hits_per_file,
            baseline.search_hits_per_file,
            effective.search_hits_per_file,
        );
        number(
            "format_max_concurrency",
            stored.format_max_concurrency,
            baseline.format_max_concurrency,
            effective.format_max_concurrency,
        );
    }
    push(
        "search_scan_time_ms",
        has("search_scan_time_ms"),
        baseline.search_scan_time_ms != Some(effective.search_scan_time_ms),
        stored.search_scan_time_ms.map(|value| value.to_string()),
        baseline.search_scan_time_ms.map(|value| value.to_string()),
    );
}

pub(super) fn build_override_displays(
    explicit: &std::collections::HashSet<String>,
    stored: &crate::settings::StoredSettings,
    effective: &crate::settings::EffectiveSettings,
    trusted_now: bool,
    level_now: u8,
    trust_original: (Option<bool>, Option<u8>),
    default_root: Option<&str>,
) -> Vec<OverrideDisplay> {
    let baseline = settings_baseline(stored, default_root, &effective.root.to_string_lossy());
    let has = |name: &str| explicit.contains(name);
    let mut out = Vec::new();
    // `active` means the flag was on the command line; `differs` means the
    // effective value is not what the profile (or built-in default) would
    // have produced. Only both together are a real CLI override.
    let mut push = |field: &'static str,
                    active: bool,
                    differs: bool,
                    stored_display: Option<String>,
                    default_display: Option<String>| {
        if !active || !differs {
            return;
        }
        let text = match (stored_display, default_display) {
            (Some(value), _) => format!("原配置值：{value}"),
            (None, Some(value)) => format!("默认值：{value}"),
            (None, None) => "默认值".to_string(),
        };
        out.push(OverrideDisplay {
            field,
            baseline: text,
        });
    };
    push(
        "host",
        has("host"),
        baseline.host.as_deref() != Some(effective.host.as_str()),
        stored.host.as_deref().map(host_mode_label),
        baseline.host.as_deref().map(host_mode_label),
    );
    push(
        "port",
        has("port"),
        baseline.port != Some(effective.port),
        stored.port.map(|value| value.to_string()),
        baseline.port.map(|value| value.to_string()),
    );
    push(
        "port_tries",
        has("port_tries"),
        baseline.port_tries != Some(effective.port_tries),
        stored.port_tries.map(|value| value.to_string()),
        baseline.port_tries.map(|value| value.to_string()),
    );
    push(
        "html_port",
        has("html_port"),
        baseline.html_port != effective.html_port,
        stored.html_port.map(|value| value.to_string()),
        Some(
            baseline
                .html_port
                .map(|value| value.to_string())
                .unwrap_or_else(|| "自动".to_string()),
        ),
    );
    push(
        "settings_port",
        has("settings_port"),
        baseline.settings_port != effective.settings_port,
        stored.settings_port.map(|value| value.to_string()),
        Some(
            baseline
                .settings_port
                .map(|value| value.to_string())
                .unwrap_or_else(|| "自动".to_string()),
        ),
    );
    let effective_root = effective.root.to_string_lossy();
    push(
        "root",
        has("root"),
        baseline.root.as_deref() != Some(effective_root.as_ref()),
        stored.root.clone(),
        baseline.root.clone(),
    );
    let baseline_safe = baseline.safe.unwrap_or(false);
    push(
        "safe",
        has("safe"),
        effective.safe != baseline_safe,
        stored.safe.map(|value| bool_display(value, "开启", "关闭")),
        Some(bool_display(baseline_safe, "开启", "关闭")),
    );
    let baseline_max_preview = baseline.max_preview.as_deref().unwrap_or("");
    push(
        "max_preview",
        has("max_preview"),
        !size_values_equal(baseline_max_preview, &effective.max_preview),
        stored.max_preview.clone(),
        Some(baseline_max_preview.to_string()),
    );
    let baseline_no_search = baseline.no_search.unwrap_or(false);
    push(
        "no_search",
        has("no_search"),
        effective.no_search != baseline_no_search,
        stored
            .no_search
            .map(|value| bool_display(value, "开启", "关闭")),
        Some(bool_display(baseline_no_search, "开启", "关闭")),
    );
    let baseline_export_bytes = baseline.export_max_bytes.as_deref().unwrap_or("");
    push(
        "export_max_bytes",
        has("export_max_bytes"),
        !size_values_equal(baseline_export_bytes, &effective.export_max_bytes),
        stored.export_max_bytes.clone(),
        Some(baseline_export_bytes.to_string()),
    );
    push(
        "export_max_pages",
        has("export_max_pages"),
        baseline.export_max_pages != Some(effective.export_max_pages),
        stored.export_max_pages.map(|value| value.to_string()),
        baseline.export_max_pages.map(|value| value.to_string()),
    );
    push(
        "export_max_depth",
        has("export_max_depth"),
        baseline.export_max_depth != Some(effective.export_max_depth),
        stored.export_max_depth.map(|value| value.to_string()),
        baseline.export_max_depth.map(|value| value.to_string()),
    );
    push(
        "archive_max_depth",
        has("archive_max_depth"),
        baseline.archive_max_depth != Some(effective.archive_max_depth),
        stored.archive_max_depth.map(|value| value.to_string()),
        baseline.archive_max_depth.map(|value| value.to_string()),
    );
    let effective_cert = effective
        .tls_cert
        .as_ref()
        .map(|path| path.to_string_lossy().to_string());
    push(
        "tls_cert",
        has("tls_cert"),
        baseline.tls_cert.as_deref() != effective_cert.as_deref(),
        stored.tls_cert.clone(),
        Some(
            baseline
                .tls_cert
                .clone()
                .unwrap_or_else(|| "未配置".to_string()),
        ),
    );
    let effective_key = effective
        .tls_key
        .as_ref()
        .map(|path| path.to_string_lossy().to_string());
    push(
        "tls_key",
        has("tls_key"),
        baseline.tls_key.as_deref() != effective_key.as_deref(),
        stored.tls_key.clone(),
        Some(
            baseline
                .tls_key
                .clone()
                .unwrap_or_else(|| "未配置".to_string()),
        ),
    );
    let baseline_verbose = baseline.verbose.unwrap_or(false);
    push(
        "verbose",
        has("verbose"),
        effective.verbose != baseline_verbose,
        stored
            .verbose
            .map(|value| bool_display(value, "开启", "关闭")),
        Some(bool_display(baseline_verbose, "开启", "关闭")),
    );
    let baseline_trusted = trust_original.0.unwrap_or(false);
    push(
        "trusted",
        has("trust") || has("untrusted"),
        trusted_now != baseline_trusted,
        trust_original
            .0
            .map(|value| bool_display(value, "信任", "不信任")),
        Some(bool_display(baseline_trusted, "信任", "不信任")),
    );
    let baseline_level = trust_original.1.unwrap_or(0);
    push(
        "security_level",
        has("security_level"),
        level_now != baseline_level,
        trust_original.1.map(|value| value.to_string()),
        Some(baseline_level.to_string()),
    );
    push_limit_overrides(&mut out, explicit, stored, effective, &baseline);
    out
}

/// Override mark for one resource-limit field (same markup as `mark_for`).
fn limit_field_mark(displays: &[OverrideDisplay], field: &str) -> String {
    displays
        .iter()
        .find(|entry| entry.field == field)
        .map(|entry| {
            format!(
                "<span class=\"settings-override-mark\" data-override-field=\"{}\">命令行覆盖 · {}</span>",
                entry.field,
                escape_html(&entry.baseline)
            )
        })
        .unwrap_or_default()
}

#[allow(clippy::too_many_arguments)]
fn limit_size_field_html(
    form: Option<&HashMap<String, String>>,
    displays: &[OverrideDisplay],
    field: &'static str,
    label: &str,
    fallback: &str,
) -> String {
    let raw = settings_field_value(form, field, fallback.to_string());
    let (default_value, default_unit) = split_size_display(&raw);
    let value = settings_field_value(form, &format!("{field}_value"), default_value);
    let unit = settings_field_value(form, &format!("{field}_unit"), default_unit);
    let selected = |flag: bool| if flag { " selected" } else { "" };
    let mark = limit_field_mark(displays, field);
    let help_trigger = settings_help::field_trigger(field);
    let help_panel = settings_help::field_panel(field);
    format!(
        "<label class=\"settings-field\"><span>{label}{help_trigger}{mark}</span>\
         <input type=\"hidden\" name=\"{field}\" value=\"{raw}\" data-label=\"{label}\">\
         <div class=\"settings-size-field\"><input name=\"{field}_value\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" autocomplete=\"off\" value=\"{value}\" aria-label=\"{label}数值\" required>\
         <select name=\"{field}_unit\" aria-label=\"{label}单位\"><option value=\"B\"{b}>字节</option><option value=\"K\"{k}>KB</option><option value=\"M\"{m}>MB</option><option value=\"G\"{g}>GB</option></select></div></label>{help_panel}",
        raw = escape_html(&raw),
        value = escape_html(&value),
        b = selected(unit == "B"),
        k = selected(unit == "K"),
        m = selected(unit == "M"),
        g = selected(unit == "G"),
        help_trigger = help_trigger,
        help_panel = help_panel,
    )
}

fn limit_count_field_html(
    form: Option<&HashMap<String, String>>,
    displays: &[OverrideDisplay],
    field: &'static str,
    label: &str,
    fallback: &str,
) -> String {
    let value = settings_field_value(form, field, fallback.to_string());
    let mark = limit_field_mark(displays, field);
    let help_trigger = settings_help::field_trigger(field);
    let help_panel = settings_help::field_panel(field);
    format!(
        "<label class=\"settings-field\"><span>{label}{help_trigger}{mark}</span><input name=\"{field}\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" autocomplete=\"off\" value=\"{value}\" required></label>{help_panel}",
        value = escape_html(&value),
        help_trigger = help_trigger,
        help_panel = help_panel,
    )
}

/// The `资源限制` form group (#207). All limits must be positive: zero is not
/// "unlimited" here, and the UI states that next to the fields.
fn resource_limits_fields_html(
    form: Option<&HashMap<String, String>>,
    effective: &EffectiveSettings,
    displays: &[OverrideDisplay],
) -> String {
    let size = |field: &'static str, label: &str, fallback: &str| {
        limit_size_field_html(form, displays, field, label, fallback)
    };
    let count = |field: &'static str, label: &str, fallback: String| {
        limit_count_field_html(form, displays, field, label, &fallback)
    };
    format!(
        "<p class=\"settings-path\">以下资源上限都必须是大于 0 的整数（0 不表示不限制）；大小类字段用数值 + B/K/M/G 单位填写。保存后需重启才生效。</p>\
         <h3 class=\"settings-subgroup\">压缩包</h3>\
         {}{}{}{}{}\
         <h3 class=\"settings-subgroup\">搜索</h3>\
         {}{}{}{}{}\
         <h3 class=\"settings-subgroup\">文件夹打包与格式化</h3>\
         {}{}{}{}",
        size(
            "archive_max_bytes",
            "压缩包最大体积",
            &effective.archive_max_bytes
        ),
        size(
            "archive_max_extracted_bytes",
            "压缩包解压后总量上限",
            &effective.archive_max_extracted_bytes
        ),
        count(
            "archive_max_entries",
            "压缩包最多条目数",
            effective.archive_max_entries.to_string()
        ),
        size(
            "archive_max_entry_bytes",
            "压缩包单条目大小上限",
            &effective.archive_max_entry_bytes
        ),
        size(
            "archive_cache_bytes",
            "压缩包解压缓存上限",
            &effective.archive_cache_bytes
        ),
        count(
            "search_scan_files",
            "搜索单批最多扫描文件数",
            effective.search_scan_files.to_string()
        ),
        count(
            "search_scan_time_ms",
            "搜索单批扫描时间上限（毫秒）",
            effective.search_scan_time_ms.to_string()
        ),
        count(
            "search_max_groups",
            "搜索结果最多组数",
            effective.search_max_groups.to_string()
        ),
        count(
            "search_max_hits",
            "搜索结果最多条数",
            effective.search_max_hits.to_string()
        ),
        count(
            "search_hits_per_file",
            "搜索单文件最多条数",
            effective.search_hits_per_file.to_string()
        ),
        size(
            "folder_zip_max_bytes",
            "文件夹打包临时 zip 上限",
            &effective.folder_zip_max_bytes
        ),
        size(
            "format_max_upload_bytes",
            "格式化器上传上限",
            &effective.format_max_upload_bytes
        ),
        size(
            "format_max_output_bytes",
            "格式化输出上限",
            &effective.format_max_output_bytes
        ),
        count(
            "format_max_concurrency",
            "格式化并发数（1–16）",
            effective.format_max_concurrency.to_string()
        ),
    )
}

/// Baseline entries for the resource-limit fields used by the confirmation
/// dialog's change collection. Mirrors `build_override_displays`: stored
/// values win, otherwise defaults, with equal sizes compared numerically.
fn insert_limit_baselines(
    map: &mut std::collections::BTreeMap<String, String>,
    baseline: &StoredSettings,
    effective: &EffectiveSettings,
) {
    let aligned = |field: (&str, Option<&str>), effective_value: &str| -> String {
        let raw = field.1.unwrap_or("");
        if size_values_equal(raw, effective_value) {
            effective_value.to_string()
        } else {
            raw.to_string()
        }
    };
    map.insert(
        "archive_max_bytes".to_string(),
        aligned(
            ("archive_max_bytes", baseline.archive_max_bytes.as_deref()),
            &effective.archive_max_bytes,
        ),
    );
    map.insert(
        "archive_max_extracted_bytes".to_string(),
        aligned(
            (
                "archive_max_extracted_bytes",
                baseline.archive_max_extracted_bytes.as_deref(),
            ),
            &effective.archive_max_extracted_bytes,
        ),
    );
    map.insert(
        "archive_max_entry_bytes".to_string(),
        aligned(
            (
                "archive_max_entry_bytes",
                baseline.archive_max_entry_bytes.as_deref(),
            ),
            &effective.archive_max_entry_bytes,
        ),
    );
    map.insert(
        "archive_cache_bytes".to_string(),
        aligned(
            (
                "archive_cache_bytes",
                baseline.archive_cache_bytes.as_deref(),
            ),
            &effective.archive_cache_bytes,
        ),
    );
    map.insert(
        "folder_zip_max_bytes".to_string(),
        aligned(
            (
                "folder_zip_max_bytes",
                baseline.folder_zip_max_bytes.as_deref(),
            ),
            &effective.folder_zip_max_bytes,
        ),
    );
    map.insert(
        "format_max_upload_bytes".to_string(),
        aligned(
            (
                "format_max_upload_bytes",
                baseline.format_max_upload_bytes.as_deref(),
            ),
            &effective.format_max_upload_bytes,
        ),
    );
    map.insert(
        "format_max_output_bytes".to_string(),
        aligned(
            (
                "format_max_output_bytes",
                baseline.format_max_output_bytes.as_deref(),
            ),
            &effective.format_max_output_bytes,
        ),
    );
    for (name, value) in [
        ("archive_max_entries", baseline.archive_max_entries),
        ("search_scan_files", baseline.search_scan_files),
        ("search_max_groups", baseline.search_max_groups),
        ("search_max_hits", baseline.search_max_hits),
        ("search_hits_per_file", baseline.search_hits_per_file),
        ("format_max_concurrency", baseline.format_max_concurrency),
    ] {
        map.insert(
            name.to_string(),
            value.map(|v| v.to_string()).unwrap_or_default(),
        );
    }
    map.insert(
        "search_scan_time_ms".to_string(),
        baseline
            .search_scan_time_ms
            .map(|value| value.to_string())
            .unwrap_or_default(),
    );
}

/// Which dialog a failed settings save belongs to when rendered as HTML.
#[derive(Clone, Copy)]
enum SaveErrorDialog {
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
struct SaveFailure<'a> {
    state: &'a AppState,
    runtime: &'a RuntimeSettings,
    session_ms: u64,
    form: &'a HashMap<String, String>,
    json: bool,
}

impl SaveFailure<'_> {
    async fn respond(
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
fn wants_json_response(headers: &HeaderMap) -> bool {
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

fn save_json_error(message: &str, dialog: SaveErrorDialog, status: StatusCode) -> Response {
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
async fn settings_save_early_error(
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
fn settings_error_field(message: &str) -> Option<&'static str> {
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
async fn render_settings_page(
    state: &AppState,
    runtime: &RuntimeSettings,
    session_ms: u64,
    flash: Option<SettingsFlash>,
    form: Option<&HashMap<String, String>>,
    error: Option<&str>,
    dialog_error: Option<&str>,
    confirm_error: Option<&str>,
    status: StatusCode,
) -> Response {
    let snapshot = runtime.snapshot.lock().unwrap().clone();
    let effective = &snapshot.effective;
    let value = |name: &str, fallback: String| settings_field_value(form, name, fallback);
    let instance_ctx = &runtime.instance;
    let profile_location = instance_ctx.profile_location();
    let ephemeral = profile_location.is_none();
    let stored_profile = profile_location
        .as_ref()
        .map(|location| settings::load_stored_from(&location.settings_path()))
        .unwrap_or_default();
    let explicit_overrides: std::collections::HashSet<String> =
        instance_ctx.cli_overrides().into_iter().collect();
    // The form is profile-based: start from the saved root (or the launch
    // default) unless an explicit `--root` flag is overriding this run.
    let baseline = settings_baseline(
        &stored_profile,
        snapshot.default_root.as_deref(),
        &snapshot.running.root.to_string_lossy(),
    );
    // Ephemeral instances have no profile baseline, so they always start from
    // the launch root; a profile starts from its saved root unless an explicit
    // --root override is active (the runtime record tracks those names).
    let root_from_launch = ephemeral
        || (explicit_overrides.contains("root")
            && baseline.root.as_deref() != Some(effective.root.to_string_lossy().as_ref()));
    let root_default = if root_from_launch {
        effective.root.to_string_lossy().to_string()
    } else {
        baseline
            .root
            .clone()
            .unwrap_or_else(|| effective.root.to_string_lossy().to_string())
    };
    // Trust follows the root being edited: when the form points at a new root
    // its existing trust.toml entry is the baseline (and the value saved).
    let trust_root = form
        .and_then(|form| form.get("root"))
        .map(|raw| std::fs::canonicalize(raw).unwrap_or_else(|_| PathBuf::from(raw)))
        .unwrap_or_else(|| {
            std::fs::canonicalize(&root_default).unwrap_or_else(|_| PathBuf::from(&root_default))
        });
    let trust_baseline = trust::stored_for_root(&trust_root);
    let (editor_trusted, editor_level) =
        editor_trust_values(&snapshot, &trust_root, &explicit_overrides, trust_baseline);
    let host = value("host", effective.host.clone());
    let port = value(
        "port",
        displayed_port_string(
            &snapshot,
            PortField::Main,
            &baseline,
            &explicit_overrides,
            !ephemeral,
        ),
    );
    let port_tries = value("port_tries", effective.port_tries.to_string());
    let html_port = value(
        "html_port",
        displayed_port_string(
            &snapshot,
            PortField::Html,
            &baseline,
            &explicit_overrides,
            !ephemeral,
        ),
    );
    let settings_port = value(
        "settings_port",
        displayed_port_string(
            &snapshot,
            PortField::Settings,
            &baseline,
            &explicit_overrides,
            !ephemeral,
        ),
    );
    let root = value("root", root_default);
    let profile_name_value = value("profile_name", String::new());
    let max_preview = value("max_preview", effective.max_preview.clone());
    let (max_preview_default_value, max_preview_default_unit) = split_size_display(&max_preview);
    let max_preview_value = value("max_preview_value", max_preview_default_value);
    let max_preview_unit = value("max_preview_unit", max_preview_default_unit);
    let export_max_bytes = value("export_max_bytes", effective.export_max_bytes.clone());
    let (export_default_value, export_default_unit) = split_size_display(&export_max_bytes);
    let export_max_bytes_value = value("export_max_bytes_value", export_default_value);
    let export_max_bytes_unit = value("export_max_bytes_unit", export_default_unit);
    let export_max_pages = value("export_max_pages", effective.export_max_pages.to_string());
    let export_max_depth = value("export_max_depth", effective.export_max_depth.to_string());
    let archive_max_depth = value("archive_max_depth", effective.archive_max_depth.to_string());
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
    let current_tls = match (
        &effective.tls_cert,
        &effective.tls_key,
        snapshot.listening_tls,
    ) {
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
    let safe = settings_checked(form, "safe", effective.safe);
    let no_search = settings_checked(form, "no_search", effective.no_search);
    let verbose = settings_checked(form, "verbose", effective.verbose);
    let trusted = match form {
        Some(form) => form_checkbox(form, "trusted"),
        None => editor_trusted,
    };
    let security_level = match form {
        Some(form) => form
            .get("security_level")
            .and_then(|value| value.parse::<u8>().ok())
            .filter(|level| *level <= 3)
            .unwrap_or(editor_level),
        None => editor_level,
    };
    let checked = |flag: bool| if flag { " checked" } else { "" };
    let selected = |flag: bool| if flag { " selected" } else { "" };
    let csrf = format!(
        "<input type=\"hidden\" name=\"csrf\" value=\"{}\">",
        escape_html(&runtime.csrf)
    );
    let notice = if let Some(error) = error {
        format!(
            "<p class=\"source-note source-notice settings-error\" role=\"alert\">{}</p>",
            escape_html(error)
        )
    } else if flash == Some(SettingsFlash::Saved) {
        "<p class=\"source-note source-notice settings-saved\" id=\"settings-saved-status\" role=\"status\">设置已保存，尚未重启；点击“保存并重启”后生效。</p>".to_string()
    } else {
        String::new()
    };
    let open_attr = "";
    let chevron = icon("chevron");
    let host_local = selected(host == "127.0.0.1");
    let host_all = selected(host == "0.0.0.0");
    let host_custom_option = if host != "127.0.0.1" && host != "0.0.0.0" {
        format!(
            "<option value=\"{}\" selected>当前命令行值（{}）</option>",
            escape_html(&host),
            escape_html(&host)
        )
    } else {
        String::new()
    };
    let override_displays = if ephemeral {
        Vec::new()
    } else {
        build_override_displays(
            &explicit_overrides,
            &stored_profile,
            effective,
            snapshot.trusted,
            snapshot.security_level,
            trust_baseline,
            snapshot.default_root.as_deref(),
        )
    };
    let mark_for = |field: &str| -> String {
        override_displays
            .iter()
            .find(|entry| entry.field == field)
            .map(|entry| {
                format!(
                    "<span class=\"settings-override-mark\" data-override-field=\"{}\">命令行覆盖 · {}</span>",
                    entry.field,
                    escape_html(&entry.baseline)
                )
            })
            .unwrap_or_default()
    };
    // Each field title carries its `?` trigger right after the text; the
    // explanation panel follows the control so no-JS inline fallback and the
    // mobile inline expansion both land directly under the field.
    let with_help = |key: &str, mark: String| -> String {
        format!("{}{}", settings_help::field_trigger(key), mark)
    };
    let mark_host = with_help("host", mark_for("host"));
    let mark_port = with_help("port", mark_for("port"));
    let mark_port_tries = with_help("port_tries", mark_for("port_tries"));
    let mark_html_port = with_help("html_port", mark_for("html_port"));
    let mark_settings_port = with_help("settings_port", mark_for("settings_port"));
    let mark_root = with_help("root", mark_for("root"));
    let mark_safe = with_help("safe", mark_for("safe"));
    let mark_max_preview = with_help("max_preview", mark_for("max_preview"));
    let mark_no_search = with_help("no_search", mark_for("no_search"));
    let mark_trusted = with_help("trusted", mark_for("trusted"));
    let mark_security_level = with_help("security_level", mark_for("security_level"));
    let mark_export_max_bytes = with_help("export_max_bytes", mark_for("export_max_bytes"));
    let mark_export_max_pages = with_help("export_max_pages", mark_for("export_max_pages"));
    let mark_export_max_depth = with_help("export_max_depth", mark_for("export_max_depth"));
    let mark_archive_max_depth = with_help("archive_max_depth", mark_for("archive_max_depth"));
    let mark_tls_cert = with_help("tls_cert_path", mark_for("tls_cert"));
    let mark_tls_key = with_help("tls_key_path", mark_for("tls_key"));
    let mark_verbose = with_help("verbose", mark_for("verbose"));
    let panel_host = settings_help::field_panel("host");
    let panel_port = settings_help::field_panel("port");
    let panel_port_tries = settings_help::field_panel("port_tries");
    let panel_html_port = settings_help::field_panel("html_port");
    let panel_settings_port = settings_help::field_panel("settings_port");
    let panel_root = settings_help::field_panel("root");
    let panel_safe = settings_help::field_panel("safe");
    let panel_max_preview = settings_help::field_panel("max_preview");
    let panel_archive_max_depth = settings_help::field_panel("archive_max_depth");
    let panel_no_search = settings_help::field_panel("no_search");
    let panel_trusted = settings_help::field_panel("trusted");
    let panel_security_level = settings_help::field_panel("security_level");
    let panel_export_max_bytes = settings_help::field_panel("export_max_bytes");
    let panel_export_max_pages = settings_help::field_panel("export_max_pages");
    let panel_export_max_depth = settings_help::field_panel("export_max_depth");
    let panel_tls_cert = settings_help::field_panel("tls_cert_path");
    let panel_tls_key = settings_help::field_panel("tls_key_path");
    let panel_verbose = settings_help::field_panel("verbose");
    let resource_limits_fields = resource_limits_fields_html(form, effective, &override_displays);
    let override_notice = if override_displays.is_empty() {
        String::new()
    } else {
        format!(
            "<p class=\"source-note source-notice settings-override-notice\" id=\"settings-override-notice\" role=\"status\">当前有 {} 项设置被命令行参数覆盖；保存后将把当前生效值写入 Profile 配置。</p>",
            override_displays.len()
        )
    };
    let has_saved = profile_location
        .as_ref()
        .is_some_and(|location| location.settings_path().exists());
    let mut baseline_map: std::collections::BTreeMap<String, String> =
        std::collections::BTreeMap::new();
    if profile_location.is_some() {
        let override_fields: std::collections::HashSet<&str> =
            override_displays.iter().map(|entry| entry.field).collect();
        // Ports use the actual bound value as the save baseline so an automatic
        // fallback / auto assignment is not reported as an edit. A real CLI
        // override keeps the configured baseline so the confirmation lists it,
        // just like every other overridden field.
        let port_baseline = |field: &str, configured: Option<u16>, shown: Option<u16>| -> String {
            if override_fields.contains(field) {
                configured
                    .map(|value| value.to_string())
                    .unwrap_or_default()
            } else {
                shown.map(|value| value.to_string()).unwrap_or_default()
            }
        };
        let bool_text = |value: bool| if value { "true" } else { "false" }.to_string();
        // If a size means the same as the effective value (20M vs 20480K),
        // keep the effective spelling so the form is not reported as edited.
        let aligned_size = |baseline_value: &str, effective_value: &str| -> String {
            if size_values_equal(baseline_value, effective_value) {
                effective_value.to_string()
            } else {
                baseline_value.to_string()
            }
        };
        baseline_map.insert(
            "host".to_string(),
            baseline.host.clone().unwrap_or_default(),
        );
        baseline_map.insert(
            "port".to_string(),
            port_baseline(
                "port",
                baseline.port,
                displayed_port(
                    &snapshot,
                    PortField::Main,
                    &baseline,
                    &explicit_overrides,
                    !ephemeral,
                ),
            ),
        );
        baseline_map.insert(
            "port_tries".to_string(),
            baseline
                .port_tries
                .map(|value| value.to_string())
                .unwrap_or_default(),
        );
        baseline_map.insert(
            "html_port".to_string(),
            port_baseline(
                "html_port",
                baseline.html_port,
                displayed_port(
                    &snapshot,
                    PortField::Html,
                    &baseline,
                    &explicit_overrides,
                    !ephemeral,
                ),
            ),
        );
        baseline_map.insert(
            "settings_port".to_string(),
            port_baseline(
                "settings_port",
                baseline.settings_port,
                displayed_port(
                    &snapshot,
                    PortField::Settings,
                    &baseline,
                    &explicit_overrides,
                    !ephemeral,
                ),
            ),
        );
        baseline_map.insert(
            "root".to_string(),
            baseline.root.clone().unwrap_or_default(),
        );
        baseline_map.insert(
            "safe".to_string(),
            bool_text(baseline.safe.unwrap_or(false)),
        );
        baseline_map.insert(
            "max_preview".to_string(),
            aligned_size(
                baseline.max_preview.as_deref().unwrap_or(""),
                &effective.max_preview,
            ),
        );
        baseline_map.insert(
            "export_max_bytes".to_string(),
            aligned_size(
                baseline.export_max_bytes.as_deref().unwrap_or(""),
                &effective.export_max_bytes,
            ),
        );
        baseline_map.insert(
            "export_max_pages".to_string(),
            baseline
                .export_max_pages
                .map(|value| value.to_string())
                .unwrap_or_default(),
        );
        baseline_map.insert(
            "export_max_depth".to_string(),
            baseline
                .export_max_depth
                .map(|value| value.to_string())
                .unwrap_or_default(),
        );
        baseline_map.insert(
            "no_search".to_string(),
            bool_text(baseline.no_search.unwrap_or(false)),
        );
        baseline_map.insert(
            "tls_cert_path".to_string(),
            baseline.tls_cert.clone().unwrap_or_default(),
        );
        baseline_map.insert(
            "tls_key_path".to_string(),
            baseline.tls_key.clone().unwrap_or_default(),
        );
        baseline_map.insert(
            "verbose".to_string(),
            bool_text(baseline.verbose.unwrap_or(false)),
        );
        baseline_map.insert(
            "trusted".to_string(),
            bool_text(trust_baseline.0.unwrap_or(false)),
        );
        baseline_map.insert(
            "security_level".to_string(),
            trust_baseline.1.unwrap_or(0).to_string(),
        );
        insert_limit_baselines(&mut baseline_map, &baseline, effective);
    }
    let runtime_banner = runtime_status_html(state, &snapshot, has_saved, &baseline);
    let baseline_json =
        escape_html(&serde_json::to_string(&baseline_map).unwrap_or_else(|_| "{}".to_string()));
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
            value = escape_html(&profile_name_value),
            dialog_error_hidden = dialog_error_hidden,
            dialog_error_text = escape_html(dialog_error_text),
            confirm_label = confirm_label,
        )
    } else {
        String::new()
    };
    let form_html = format!(
        "<form class=\"settings-form\" method=\"post\" enctype=\"multipart/form-data\" action=\"/settings?__mirador=settings\">{csrf}\
         <details class=\"settings-group settings-disclosure\"{open_attr}>\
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
         </div></details>\
         <details class=\"settings-group settings-disclosure\"{open_attr}>\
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
         </div></details>\
         <details class=\"settings-group settings-disclosure\"{open_attr}>\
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
         </div></details>\
         <details class=\"settings-group settings-disclosure\"{open_attr}>\
         <summary class=\"settings-summary\"><span class=\"settings-summary-text\"><span class=\"settings-summary-title\">资源限制</span>\
         <span class=\"settings-summary-desc\">压缩包、搜索、文件夹打包与格式化的资源上限</span></span>\
         <span class=\"settings-summary-actions\"><span class=\"settings-summary-flags\" data-summary-flags></span><span class=\"settings-disclosure-chevron\">{chevron}</span></span></summary>\
         <div class=\"settings-disclosure-body\">{resource_limits_fields}</div></details>\
         <details class=\"settings-group settings-disclosure\"{open_attr}>\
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
         </div></details>\
         {plugin_section}\
         <div class=\"settings-actions\">\
         <button class=\"action\" type=\"submit\" name=\"action\" value=\"save\">保存</button>\
         <button class=\"action primary\" type=\"submit\" name=\"action\" value=\"restart\">保存并重启</button></div></form>",
        csrf = csrf,
        host_local = host_local,
        host_all = host_all,
        host_custom_option = host_custom_option,
        port = escape_html(&port),
        port_tries = escape_html(&port_tries),
        html_port = escape_html(&html_port),
        settings_port = escape_html(&settings_port),
        root = escape_html(&root),
        max_preview = escape_html(&max_preview),
        max_preview_value = escape_html(&max_preview_value),
        max_unit_b = selected(max_preview_unit == "B"),
        max_unit_k = selected(max_preview_unit == "K"),
        max_unit_m = selected(max_preview_unit == "M"),
        max_unit_g = selected(max_preview_unit == "G"),
        export_max_bytes_value = escape_html(&export_max_bytes_value),
        export_unit_b = selected(export_max_bytes_unit == "B"),
        export_unit_k = selected(export_max_bytes_unit == "K"),
        export_unit_m = selected(export_max_bytes_unit == "M"),
        export_unit_g = selected(export_max_bytes_unit == "G"),
        safe = checked(safe),
        no_search = checked(no_search),
        trusted = checked(trusted),
        sel0 = selected(security_level == 0),
        sel1 = selected(security_level == 1),
        sel2 = selected(security_level == 2),
        sel3 = selected(security_level == 3),
        export_max_bytes = escape_html(&export_max_bytes),
        export_max_pages = escape_html(&export_max_pages),
        export_max_depth = escape_html(&export_max_depth),
        archive_max_depth = escape_html(&archive_max_depth),
        current_tls = escape_html(&current_tls),
        tls_cert_path = escape_html(&tls_cert_path),
        tls_key_path = escape_html(&tls_key_path),
        chevron = chevron,
        tls_clear_label = tls_clear_label,
        verbose = checked(verbose),
        plugin_section = plugin_summary_html(state, form),
        mark_host = mark_host,
        mark_port = mark_port,
        mark_port_tries = mark_port_tries,
        mark_html_port = mark_html_port,
        mark_settings_port = mark_settings_port,
        mark_root = mark_root,
        mark_safe = mark_safe,
        mark_max_preview = mark_max_preview,
        mark_no_search = mark_no_search,
        mark_trusted = mark_trusted,
        mark_security_level = mark_security_level,
        mark_export_max_bytes = mark_export_max_bytes,
        mark_export_max_pages = mark_export_max_pages,
        mark_export_max_depth = mark_export_max_depth,
        mark_archive_max_depth = mark_archive_max_depth,
        mark_tls_cert = mark_tls_cert,
        mark_tls_key = mark_tls_key,
        mark_verbose = mark_verbose,
        panel_host = panel_host,
        panel_port = panel_port,
        panel_port_tries = panel_port_tries,
        panel_html_port = panel_html_port,
        panel_settings_port = panel_settings_port,
        panel_root = panel_root,
        panel_safe = panel_safe,
        panel_max_preview = panel_max_preview,
        panel_archive_max_depth = panel_archive_max_depth,
        panel_no_search = panel_no_search,
        panel_trusted = panel_trusted,
        panel_security_level = panel_security_level,
        panel_export_max_bytes = panel_export_max_bytes,
        panel_export_max_pages = panel_export_max_pages,
        panel_export_max_depth = panel_export_max_depth,
        panel_tls_cert = panel_tls_cert,
        panel_tls_key = panel_tls_key,
        panel_verbose = panel_verbose,
        resource_limits_fields = resource_limits_fields
    );
    let copy_icon = icon("copy");
    let current_panel = match &profile_location {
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
    let config_banner = format!(
        "<div class=\"settings-config-banner\" id=\"settings-config-banner\">\
         <div class=\"settings-config-head\">\
         <span class=\"settings-config-icon\">{icon}</span>\
         <div class=\"settings-config-heading\"><span class=\"settings-config-title\">配置位置</span></div></div>\
         <div class=\"settings-config-grid\">{current_panel}{shared_panel}</div></div>",
        icon = icon("description"),
        current_panel = current_panel,
        shared_panel = shared_panel
    );
    let instance_kind_attr = if ephemeral { "ephemeral" } else { "profile" };
    let body = format!(
        "<div class=\"content-card settings-standalone-card\" id=\"settings-page\" data-session-ms=\"{session_ms}\" data-instance-kind=\"{instance_kind_attr}\">\
         <header class=\"settings-standalone-head\"><h1>设置</h1></header>\
         {notice}{override_notice}{config_banner}{runtime_banner}{form_html}{profile_dialog}\
         <input type=\"hidden\" id=\"settings-profile-baseline\" value=\"{baseline_json}\">{confirm_dialog}</div>",
        runtime_banner = runtime_banner,
    );
    settings_document(state, status, body, false).await
}

async fn settings_document(
    state: &AppState,
    status: StatusCode,
    body: String,
    is_head: bool,
) -> Response {
    let nonce = random_nonce();
    let version = crate::assets::asset_version();
    let head = document_head(
        version,
        &nonce,
        &DocumentHead {
            html_class: "no-js settings-standalone-html",
            title: "设置",
            description: None,
            noindex: true,
            style_links: "",
            scripts: "",
        },
    );
    let html = format!(
        "{head}<body class=\"settings-standalone-body\" data-page=\"settings\" data-islands=\"settings\">\
         <main class=\"settings-standalone-main\">{body}</main></body></html>",
        body = body
    );
    let mut extra_headers = Vec::new();
    if let Some(csp) = csp_header(state.trust.security_level, &nonce) {
        extra_headers.push((
            "Content-Security-Policy",
            format!("{csp}; frame-ancestors 'none'"),
        ));
    }
    extra_headers.push(("X-Frame-Options", "DENY".to_string()));
    extra_headers.push(("Referrer-Policy", "same-origin".to_string()));
    html_response(status, html, is_head, &extra_headers)
}

async fn settings_session_ended_page(state: &AppState, message: &str) -> Response {
    let body = format!(
        "<div class=\"content-card settings-standalone-card settings-session-ended\">\
         <header class=\"settings-standalone-head\"><h1>设置</h1></header>\
         <p class=\"settings-ended-message\" role=\"alert\">{}</p></div>",
        escape_html(message)
    );
    settings_document(state, StatusCode::NOT_FOUND, body, false).await
}

async fn settings_page(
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
            return settings_session_ended_page(
                &state,
                &format!(
                    "设置链接无效或已过期，请重新运行 mirador settings-link {} 生成新链接。",
                    runtime.instance.code
                ),
            )
            .await;
        };
        let session = random_hex(32);
        let now = Instant::now();
        let remaining = record
            .expires_unix
            .saturating_sub(settings_link::now_unix())
            .max(1);
        {
            let mut sessions = runtime.settings_sessions.lock().unwrap();
            sessions
                .retain(|_, existing| existing.expires > now && existing.link_hash == record.hash);
            sessions.insert(
                session.clone(),
                SettingsSession {
                    expires: now + Duration::from_secs(remaining),
                    link_hash: record.hash,
                    flash: None,
                    last_seen: now,
                    pending_lock: None,
                },
            );
        }
        let mut cookie = format!(
            "{}={session}; Path=/settings; HttpOnly; SameSite=Strict",
            settings_cookie_name(&runtime)
        );
        if state.tls {
            cookie.push_str("; Secure");
        }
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
        return settings_session_ended_page(
            &state,
            "设置会话已失效或服务已重启，请重新运行 mirador settings-link <新运行码> 生成新链接。",
        )
        .await;
    };
    if query.get("ping").is_some_and(|value| value == "1") {
        return text_response(StatusCode::OK, "ok");
    }
    if let Some(name) = query.get("check_profile") {
        let payload = match instance::location_for_new_profile(&runtime.instance.base_dir, name) {
            Ok(location) if location.config_dir.exists() => serde_json::json!({
                "available": false,
                "error": format!(
                    "profile 已存在：{}，请换一个名称",
                    location.display_name()
                ),
            }),
            Ok(_) => serde_json::json!({ "available": true }),
            Err(error) => serde_json::json!({
                "available": false,
                "error": format!("profile 名称无效：{error}"),
            }),
        };
        return json_response(StatusCode::OK, payload);
    }
    let flash = {
        let mut sessions = runtime.settings_sessions.lock().unwrap();
        match sessions.get_mut(&session_token) {
            Some(session) => {
                session.last_seen = Instant::now();
                if session.flash == Some(SettingsFlash::Saved) {
                    session.flash.take()
                } else {
                    session.flash
                }
            }
            None => None,
        }
    };
    let mut response = render_settings_page(
        &state,
        &runtime,
        session_ms,
        flash,
        None,
        None,
        None,
        None,
        StatusCode::OK,
    )
    .await;
    if method == Method::HEAD {
        *response.body_mut() = Body::empty();
    }
    response
}

async fn settings_lock(
    State(state): State<AppState>,
    method: Method,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if internal_marker(&query) != Some("settings") {
        return settings_not_found_response(false);
    }
    if method != Method::POST {
        return settings_method_not_allowed();
    }
    let runtime = state.runtime.clone();
    if let Some(runtime) = runtime.as_ref()
        && let Some(token) = session_cookie(runtime, &headers)
    {
        let token = token.to_string();
        let now = Instant::now();
        let mut schedule = false;
        {
            let mut sessions = runtime.settings_sessions.lock().unwrap();
            if let Some(session) = sessions.get_mut(&token) {
                // A reload sends pagehide after the new document may already have
                // touched the session; ignore locks for a freshly seen session.
                if now.saturating_duration_since(session.last_seen) >= Duration::from_millis(150) {
                    session.pending_lock = Some(now);
                    schedule = true;
                }
            }
        }
        if schedule {
            let runtime = runtime.clone();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(300)).await;
                let mut sessions = runtime.settings_sessions.lock().unwrap();
                if let Some(session) = sessions.get(&token)
                    && session.pending_lock == Some(now)
                    && session.last_seen <= now
                {
                    sessions.remove(&token);
                }
            });
        }
    }
    empty_response(StatusCode::NO_CONTENT)
}

struct ProfileStagingGuard {
    path: Option<PathBuf>,
}

impl Drop for ProfileStagingGuard {
    fn drop(&mut self) {
        if let Some(path) = &self.path {
            let _ = std::fs::remove_dir_all(path);
        }
    }
}

async fn settings_save(
    State(state): State<AppState>,
    method: Method,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
    mut multipart: Multipart,
) -> Response {
    if internal_marker(&query) != Some("settings") {
        return settings_not_found_response(false);
    }
    if method != Method::POST {
        return settings_method_not_allowed();
    }
    let wants_json = wants_json_response(&headers);
    let Some(runtime) = state.runtime.clone() else {
        return settings_not_found_response(false);
    };
    let Some((session_token, session_ms)) = settings_session_state(&runtime, &headers) else {
        let message = format!(
            "设置会话已过期，本次保存未执行；请重新运行 mirador settings-link {} 生成新链接。",
            runtime.instance.code
        );
        if wants_json {
            return save_json_error(&message, SaveErrorDialog::Confirm, StatusCode::NOT_FOUND);
        }
        return settings_session_ended_page(&state, &message).await;
    };
    let original_link_path = runtime.instance.link_path();
    let _save_guard = runtime.save_lock.lock().await;
    let mut form: HashMap<String, String> = HashMap::new();
    let mut cert_upload: Option<Vec<u8>> = None;
    let mut key_upload: Option<Vec<u8>> = None;
    let mut formatter_uploads: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    loop {
        let field = match multipart.next_field().await {
            Ok(Some(field)) => field,
            Ok(None) => break,
            Err(_) => {
                return settings_save_early_error(
                    &state,
                    wants_json,
                    StatusCode::BAD_REQUEST,
                    "表单格式不正确",
                )
                .await;
            }
        };
        let Some(name) = field.name().map(str::to_string) else {
            continue;
        };
        if name == "tls_cert_file" || name == "tls_key_file" {
            let filename = field.file_name().map(str::to_string);
            let bytes = match field.bytes().await {
                Ok(bytes) => bytes,
                Err(_) => {
                    return settings_save_early_error(
                        &state,
                        wants_json,
                        StatusCode::BAD_REQUEST,
                        "无法读取上传文件",
                    )
                    .await;
                }
            };
            if filename.as_deref().is_some_and(|value| !value.is_empty()) && !bytes.is_empty() {
                if bytes.len() > 1024 * 1024 {
                    return settings_save_early_error(
                        &state,
                        wants_json,
                        StatusCode::PAYLOAD_TOO_LARGE,
                        "TLS 文件不能超过 1 MB",
                    )
                    .await;
                }
                if name == "tls_cert_file" {
                    cert_upload = Some(bytes.to_vec());
                } else {
                    key_upload = Some(bytes.to_vec());
                }
            }
        } else if let Some(command) = name.strip_prefix("formatter_file_") {
            if command.is_empty() || !crate::plugin::is_supported_system_tool(command) {
                return settings_save_early_error(
                    &state,
                    wants_json,
                    StatusCode::BAD_REQUEST,
                    "不支持的格式化工具上传",
                )
                .await;
            }
            let filename = field.file_name().map(str::to_string);
            let bytes = match field.bytes().await {
                Ok(bytes) => bytes,
                Err(_) => {
                    return settings_save_early_error(
                        &state,
                        wants_json,
                        StatusCode::BAD_REQUEST,
                        "无法读取上传文件",
                    )
                    .await;
                }
            };
            if filename.as_deref().is_some_and(|value| !value.is_empty()) && !bytes.is_empty() {
                let upload_limit = state.limits.format.max_upload_bytes;
                if bytes.len() as u64 > upload_limit {
                    let message = format!(
                        "可执行文件超过上传上限（{}）",
                        crate::limits::size_label(upload_limit)
                    );
                    return settings_save_early_error(
                        &state,
                        wants_json,
                        StatusCode::PAYLOAD_TOO_LARGE,
                        &message,
                    )
                    .await;
                }
                formatter_uploads.insert(command.to_string(), bytes.to_vec());
            }
        } else {
            match field.text().await {
                Ok(text) => {
                    form.insert(name, text);
                }
                Err(_) => {
                    return settings_save_early_error(
                        &state,
                        wants_json,
                        StatusCode::BAD_REQUEST,
                        "表单格式不正确",
                    )
                    .await;
                }
            }
        }
    }
    let token = form.get("csrf").map(String::as_str).unwrap_or("");
    if token != runtime.csrf {
        return settings_save_early_error(
            &state,
            wants_json,
            StatusCode::FORBIDDEN,
            "设置请求已失效，请刷新设置页后重试",
        )
        .await;
    }
    if let Some(origin) = headers
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok())
    {
        let host = headers
            .get(header::HOST)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("");
        if !origin_matches_host(origin, host) {
            return settings_save_early_error(
                &state,
                wants_json,
                StatusCode::FORBIDDEN,
                "不允许的跨站提交",
            )
            .await;
        }
    }
    let failure = SaveFailure {
        state: &state,
        runtime: &runtime,
        session_ms,
        form: &form,
        json: wants_json,
    };
    let profile_before = runtime.instance.profile_location();
    let has_profile = profile_before.is_some();
    let stored_before = profile_before
        .as_ref()
        .map(|location| settings::load_stored_from(&location.settings_path()))
        .unwrap_or_default();
    let explicit_before: std::collections::HashSet<String> =
        runtime.instance.cli_overrides().into_iter().collect();
    let snapshot_before = runtime.snapshot.lock().unwrap().clone();
    let baseline_before = settings_baseline(
        &stored_before,
        snapshot_before.default_root.as_deref(),
        &snapshot_before.running.root.to_string_lossy(),
    );
    let mut stored = match settings_from_form(&form) {
        Ok(stored) => stored,
        Err(message) => {
            return failure
                .respond(&message, SaveErrorDialog::Confirm, StatusCode::BAD_REQUEST)
                .await;
        }
    };
    // An untouched auto port keeps its "auto" meaning even though the form
    // showed the actual bound port; only a different number is an edit.
    preserve_auto_ports(
        &mut stored,
        &snapshot_before,
        &baseline_before,
        &explicit_before,
        has_profile,
    );
    if let Err(message) = validate_listen_preflight(&state, &stored).await {
        return failure
            .respond(&message, SaveErrorDialog::Confirm, StatusCode::BAD_REQUEST)
            .await;
    }
    let mut staging_guard = ProfileStagingGuard { path: None };
    let mut new_profile: Option<(instance::InstanceLocation, PathBuf)> = None;
    let save_location = match runtime.instance.profile_location() {
        Some(location) => location,
        None => {
            let raw_name = form
                .get("profile_name")
                .map(|value| value.trim())
                .unwrap_or("");
            if raw_name.is_empty() {
                return failure
                    .respond(
                        "请填写 profile 名称",
                        SaveErrorDialog::Profile,
                        StatusCode::BAD_REQUEST,
                    )
                    .await;
            }
            let final_location =
                match instance::location_for_new_profile(&runtime.instance.base_dir, raw_name) {
                    Ok(location) => location,
                    Err(error) => {
                        let message = format!("profile 名称无效：{error}");
                        return failure
                            .respond(&message, SaveErrorDialog::Profile, StatusCode::BAD_REQUEST)
                            .await;
                    }
                };
            if final_location.config_dir.exists() {
                let message = format!(
                    "profile 已存在：{}，请换一个名称",
                    final_location.display_name()
                );
                return failure
                    .respond(&message, SaveErrorDialog::Profile, StatusCode::CONFLICT)
                    .await;
            }
            let staging = match instance::create_profile_staging(
                &runtime.instance.base_dir,
                &final_location.config_id,
            ) {
                Ok(path) => path,
                Err(error) => {
                    let message = format!("创建 profile 暂存目录失败：{error}");
                    return failure
                        .respond(
                            &message,
                            SaveErrorDialog::Confirm,
                            StatusCode::INTERNAL_SERVER_ERROR,
                        )
                        .await;
                }
            };
            staging_guard.path = Some(staging.clone());
            let staging_location = instance::InstanceLocation {
                config_dir: staging.clone(),
                ..final_location.clone()
            };
            new_profile = Some((final_location, staging));
            staging_location
        }
    };
    let security_level = match form.get("security_level") {
        Some(value) => match value.parse::<u8>() {
            Ok(level) if level <= 3 => level,
            _ => {
                return failure
                    .respond(
                        "安全级别必须是 0–3 的整数",
                        SaveErrorDialog::Confirm,
                        StatusCode::BAD_REQUEST,
                    )
                    .await;
            }
        },
        None => runtime.snapshot.lock().unwrap().security_level,
    };
    let trusted = form_checkbox(&form, "trusted");
    let new_root = PathBuf::from(stored.root.as_deref().unwrap_or_default());
    let (trusted, security_level) =
        saved_trust_values(trusted, security_level, &snapshot_before, &new_root);
    let formatter_paths_update = if form_checkbox(&form, "format_paths_form") {
        match formatter_paths_from_form(&form) {
            Ok(paths) => Some(paths),
            Err(message) => {
                return failure
                    .respond(&message, SaveErrorDialog::Confirm, StatusCode::BAD_REQUEST)
                    .await;
            }
        }
    } else {
        None
    };
    let plugins_form = form_checkbox(&form, "plugins_form");
    // Validate and stage the shared plugins.toml before any durable write.
    // The prepared update holds the file lock until commit, so another
    // instance cannot save between the revision check and this save.
    let mut prepared_plugins =
        if plugins_form || formatter_paths_update.is_some() || !formatter_uploads.is_empty() {
            let base_dir = runtime.instance.base_dir.clone();
            let prepared = crate::plugin::prepare_plugin_config_update(
                form.get("plugins_revision").map(String::as_str),
                |plugin_config| {
                    if plugins_form {
                        for record in &state.plugins.records {
                            if record.descriptor.kind == crate::plugin::PluginKind::Core {
                                continue;
                            }
                            let field = format!("plugin:{}", record.descriptor.id);
                            if form_checkbox(&form, &field) {
                                plugin_config.overrides.remove(&record.descriptor.id);
                            } else {
                                plugin_config
                                    .overrides
                                    .insert(record.descriptor.id.clone(), false);
                            }
                        }
                    }
                    if let Some(paths) = formatter_paths_update.clone() {
                        plugin_config.formatter_paths = paths;
                    }
                    for (command, bytes) in &formatter_uploads {
                        let path = save_uploaded_tool(&base_dir, command, bytes)?;
                        plugin_config
                            .formatter_paths
                            .insert(command.clone(), path.to_string_lossy().to_string());
                    }
                    Ok(())
                },
            );
            match prepared {
                Ok(prepared) => Some(prepared),
                Err(error) => {
                    let status = if error.contains("已被其他实例修改") {
                        StatusCode::CONFLICT
                    } else {
                        StatusCode::INTERNAL_SERVER_ERROR
                    };
                    let message = format!("保存插件配置失败：{error}");
                    return failure
                        .respond(&message, SaveErrorDialog::Confirm, status)
                        .await;
                }
            }
        } else {
            None
        };
    let current_tls = {
        let snapshot = runtime.snapshot.lock().unwrap();
        (
            snapshot.effective.tls_cert.clone(),
            snapshot.effective.tls_key.clone(),
        )
    };
    match resolve_tls_settings(
        &form,
        cert_upload.as_deref(),
        key_upload.as_deref(),
        &current_tls,
        &save_location.tls_dir(),
    ) {
        Ok((cert, key)) => {
            if cert.is_none() && key.is_none() {
                remove_managed_tls_files(&save_location.tls_dir());
            }
            stored.tls_cert = cert;
            stored.tls_key = key;
        }
        Err(message) => {
            drop(prepared_plugins.take());
            return failure
                .respond(&message, SaveErrorDialog::Confirm, StatusCode::BAD_REQUEST)
                .await;
        }
    }
    if let Some((final_location, staging)) = &new_profile {
        for path in [&mut stored.tls_cert, &mut stored.tls_key] {
            if let Some(raw) = path.as_deref()
                && let Ok(relative) = Path::new(raw).strip_prefix(staging)
            {
                *path = Some(
                    final_location
                        .config_dir
                        .join(relative)
                        .to_string_lossy()
                        .to_string(),
                );
            }
        }
    }
    if let Err(error) = settings::save_stored_to(&save_location.settings_path(), &stored) {
        drop(prepared_plugins.take());
        let message = format!("保存设置失败：{error}");
        return failure
            .respond(
                &message,
                SaveErrorDialog::Confirm,
                StatusCode::INTERNAL_SERVER_ERROR,
            )
            .await;
    }
    if let Err(error) = crate::trust::persist_values(&new_root, trusted, security_level) {
        eprintln!("warning: could not persist trust values: {error}");
    }
    if let Some(prepared) = prepared_plugins.take()
        && let Err(error) = prepared.commit()
    {
        let status = if error.contains("已被其他实例修改") {
            StatusCode::CONFLICT
        } else {
            StatusCode::INTERNAL_SERVER_ERROR
        };
        let message = format!("保存插件配置失败：{error}");
        return failure
            .respond(&message, SaveErrorDialog::Confirm, status)
            .await;
    }
    if let Some((final_location, staging)) = new_profile.take() {
        if let Err(error) =
            instance::commit_new_profile(&runtime.instance.base_dir, &final_location, &staging)
        {
            let message = error.to_string();
            if message.contains("profile 已存在") {
                return failure
                    .respond(&message, SaveErrorDialog::Profile, StatusCode::CONFLICT)
                    .await;
            }
            let message = format!("保存 profile 失败：{message}");
            return failure
                .respond(
                    &message,
                    SaveErrorDialog::Confirm,
                    StatusCode::INTERNAL_SERVER_ERROR,
                )
                .await;
        }
        staging_guard.path = None;
        runtime.instance.set_profile_location(final_location);
        if let Err(error) =
            settings_link::move_link(&original_link_path, &runtime.instance.link_path())
        {
            eprintln!("warning: could not move settings link after profile promotion: {error}");
        }
        if let Err(error) = instance::update_runtime_profile(
            &runtime.instance.base_dir,
            &runtime.instance.code,
            runtime.instance.profile_location().as_ref(),
        ) {
            eprintln!("warning: could not update runtime profile record: {error}");
        }
    }
    runtime.instance.clear_cli_overrides();
    let _ =
        instance::clear_runtime_cli_overrides(&runtime.instance.base_dir, &runtime.instance.code);
    if form.get("action").map(String::as_str) == Some("save") {
        let current = {
            let snapshot = runtime.snapshot.lock().unwrap();
            snapshot.effective.clone()
        };
        let new_effective = EffectiveSettings {
            host: stored.host.clone().unwrap_or_else(|| current.host.clone()),
            port: stored.port.unwrap_or(current.port),
            port_tries: stored.port_tries.unwrap_or(current.port_tries),
            html_port: stored.html_port,
            settings_port: stored.settings_port,
            root: new_root,
            safe: stored.safe.unwrap_or(current.safe),
            max_preview: stored
                .max_preview
                .clone()
                .unwrap_or_else(|| current.max_preview.clone()),
            export_max_bytes: stored
                .export_max_bytes
                .clone()
                .unwrap_or_else(|| current.export_max_bytes.clone()),
            export_max_pages: stored.export_max_pages.unwrap_or(current.export_max_pages),
            export_max_depth: stored.export_max_depth.unwrap_or(current.export_max_depth),
            archive_max_bytes: stored
                .archive_max_bytes
                .clone()
                .unwrap_or_else(|| current.archive_max_bytes.clone()),
            archive_max_extracted_bytes: stored
                .archive_max_extracted_bytes
                .clone()
                .unwrap_or_else(|| current.archive_max_extracted_bytes.clone()),
            archive_max_entries: stored
                .archive_max_entries
                .unwrap_or(current.archive_max_entries),
            archive_max_entry_bytes: stored
                .archive_max_entry_bytes
                .clone()
                .unwrap_or_else(|| current.archive_max_entry_bytes.clone()),
            archive_cache_bytes: stored
                .archive_cache_bytes
                .clone()
                .unwrap_or_else(|| current.archive_cache_bytes.clone()),
            search_scan_files: stored
                .search_scan_files
                .unwrap_or(current.search_scan_files),
            search_scan_time_ms: stored
                .search_scan_time_ms
                .unwrap_or(current.search_scan_time_ms),
            search_max_groups: stored
                .search_max_groups
                .unwrap_or(current.search_max_groups),
            search_max_hits: stored.search_max_hits.unwrap_or(current.search_max_hits),
            search_hits_per_file: stored
                .search_hits_per_file
                .unwrap_or(current.search_hits_per_file),
            folder_zip_max_bytes: stored
                .folder_zip_max_bytes
                .clone()
                .unwrap_or_else(|| current.folder_zip_max_bytes.clone()),
            format_max_upload_bytes: stored
                .format_max_upload_bytes
                .clone()
                .unwrap_or_else(|| current.format_max_upload_bytes.clone()),
            format_max_output_bytes: stored
                .format_max_output_bytes
                .clone()
                .unwrap_or_else(|| current.format_max_output_bytes.clone()),
            format_max_concurrency: stored
                .format_max_concurrency
                .unwrap_or(current.format_max_concurrency),
            archive_max_depth: stored
                .archive_max_depth
                .unwrap_or(current.archive_max_depth),
            no_search: stored.no_search.unwrap_or(current.no_search),
            tls_cert: stored.tls_cert.as_ref().map(PathBuf::from),
            tls_key: stored.tls_key.as_ref().map(PathBuf::from),
            verbose: stored.verbose.unwrap_or(current.verbose),
        };
        {
            let mut snapshot = runtime.snapshot.lock().unwrap();
            snapshot.effective = new_effective;
            snapshot.trusted = trusted;
            snapshot.security_level = security_level;
        }
        if let Some(session) = runtime
            .settings_sessions
            .lock()
            .unwrap()
            .get_mut(&session_token)
        {
            session.flash = Some(SettingsFlash::Saved);
        }
        if wants_json {
            return json_response(
                StatusCode::OK,
                serde_json::json!({
                    "ok": true,
                    "action": "save",
                    "redirect": "/settings?__mirador=settings",
                }),
            );
        }
        return see_other("/settings?__mirador=settings");
    }
    if let Err(error) = instance::request_restart(
        &runtime.instance.base_dir,
        &runtime.instance.code,
        runtime.instance.profile_name().as_deref(),
    ) {
        let message = format!("请求重启服务失败：{error}");
        return failure
            .respond(
                &message,
                SaveErrorDialog::Confirm,
                StatusCode::INTERNAL_SERVER_ERROR,
            )
            .await;
    }
    let current_link_path = runtime.instance.link_path();
    if let Err(error) = settings_link::revoke(&original_link_path) {
        eprintln!("warning: could not revoke settings link: {error}");
    }
    if current_link_path != original_link_path
        && let Err(error) = settings_link::revoke(&current_link_path)
    {
        eprintln!("warning: could not revoke settings link: {error}");
    }
    runtime.settings_sessions.lock().unwrap().clear();
    let restart = runtime.restart.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(250));
        restart.notify_one();
    });
    if wants_json {
        return json_response(
            StatusCode::OK,
            serde_json::json!({
                "ok": true,
                "action": "restart",
                "redirect": "/settings?__mirador=settings",
            }),
        );
    }
    see_other("/settings?__mirador=settings")
}
