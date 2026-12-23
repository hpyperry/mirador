use super::*;

pub(super) struct SettingsProcessLock {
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

/// Everything the settings process needs after binding its port.
pub(super) struct SettingsRun {
    state: AppState,
    runtime: Arc<RuntimeSettings>,
    runtime_ctx: Arc<RuntimeContext>,
    listener: tokio::net::TcpListener,
    tls_acceptor: Option<tokio_rustls::TlsAcceptor>,
    settings_origin: String,
    settings_port: u16,
}

/// Resolve the runtime record into a bound listener, TLS acceptor and app
/// state for the settings origin.
pub(super) async fn prepare_settings_run(
    base_dir: &Path,
    record: &instance::RuntimeRecord,
) -> anyhow::Result<SettingsRun> {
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
        base_dir.to_path_buf(),
        root.clone(),
        record.code.clone(),
        PathBuf::from(&record.lock_path),
        profile_location,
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
    Ok(SettingsRun {
        state,
        runtime,
        runtime_ctx,
        listener,
        tls_acceptor,
        settings_origin,
        settings_port,
    })
}

/// Write the settings link + expiry into the ready file the launcher waits on.
pub(super) fn write_ready_file(
    ready_file: &Path,
    settings_origin: &str,
    generated: &settings_link::GeneratedLink,
) -> anyhow::Result<()> {
    let ready_text = format!(
        "设置页链接：{}\n有效期至：{}（{} 分钟内有效，可重复打开；保存并重启后失效）\n",
        settings_link::link_url(settings_origin, &generated.token),
        generated.expires_label,
        settings_link::LINK_TTL.as_secs() / 60
    );
    if let Some(parent) = ready_file.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(ready_file, ready_text)?;
    Ok(())
}

/// Stop serving when the link expires, a restart is requested, the stop file
/// appears, or the main instance has been gone for three ticks.
pub(super) async fn settings_shutdown(
    restart: Arc<tokio::sync::Notify>,
    stop_path: PathBuf,
    main_lock: PathBuf,
    expires_unix: u64,
) {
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
}

pub async fn run_settings_process(
    base_dir: PathBuf,
    record: instance::RuntimeRecord,
    ready_file: PathBuf,
) -> anyhow::Result<()> {
    let lock_path = instance::settings_process_lock_path(&base_dir, &record.code);
    let _process_lock = SettingsProcessLock::acquire(&lock_path)?;
    let prepared = prepare_settings_run(&base_dir, &record).await?;
    let link_path = prepared.runtime_ctx.link_path();
    let cleanup_ctx = prepared.runtime_ctx.clone();
    let generated = settings_link::generate_at_path(&link_path)?;
    let generated_hash = settings_link::load_active(&link_path).map(|record| record.hash);
    let _ = instance::update_runtime_settings_origin(
        &base_dir,
        &record.code,
        &prepared.settings_origin,
        Some(prepared.settings_port),
    );
    write_ready_file(&ready_file, &prepared.settings_origin, &generated)?;

    let app = settings_app(prepared.state);
    let shutdown = settings_shutdown(
        prepared.runtime.restart.clone(),
        instance::settings_stop_path(&base_dir, &record.code),
        PathBuf::from(&record.lock_path),
        generated.expires_unix,
    );
    let result = if let Some(acceptor) = prepared.tls_acceptor {
        axum::serve(TlsListener::new(prepared.listener, acceptor), app)
            .with_graceful_shutdown(shutdown)
            .await
    } else {
        axum::serve(prepared.listener, app)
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

pub(super) const SETTINGS_PORT_TRIES: u16 = 10;

pub(super) async fn bind_settings(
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
pub(crate) fn settings_not_found_response(is_head: bool) -> Response {
    plain_error(StatusCode::NOT_FOUND, "页面不存在", is_head)
}

pub(super) async fn settings_not_found(method: Method) -> Response {
    settings_not_found_response(method == Method::HEAD)
}

pub(super) fn settings_method_not_allowed() -> Response {
    plain_error(StatusCode::METHOD_NOT_ALLOWED, "Method Not Allowed", false)
}

pub(super) fn settings_cookie_name(runtime: &RuntimeSettings) -> String {
    let key = instance::short_hash(&format!("instance:{}", runtime.instance.code));
    format!("mirador_settings_session_{key}")
}

pub(super) fn session_cookie<'a>(
    runtime: &RuntimeSettings,
    headers: &'a HeaderMap,
) -> Option<&'a str> {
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

pub(super) fn settings_session_state(
    runtime: &RuntimeSettings,
    headers: &HeaderMap,
) -> Option<(String, u64)> {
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

pub(super) fn origin_matches_host(origin: &str, host: &str) -> bool {
    let Some((_, rest)) = origin.split_once("://") else {
        return false;
    };
    let origin_host = rest.split('/').next().unwrap_or(rest);
    !host.is_empty() && origin_host.eq_ignore_ascii_case(host)
}
