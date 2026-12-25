use super::*;

/// Bind the main listener, walking `--port-tries` consecutive ports.
async fn bind_main_listener(cli: &Cli) -> anyhow::Result<(tokio::net::TcpListener, u16)> {
    let mut bound = None;
    let mut last_err = None;
    for offset in 0..=cli.port_tries {
        let Some(port) = cli.port.checked_add(offset) else {
            break;
        };
        let addr = format_addr(&cli.host, port);
        match tokio::net::TcpListener::bind(&addr).await {
            Ok(listener) => {
                let actual = listener
                    .local_addr()
                    .map(|addr| addr.port())
                    .unwrap_or(port);
                bound = Some((listener, actual));
                break;
            }
            Err(err) => last_err = Some(err),
        }
    }
    bound.ok_or_else(|| {
        if last_err
            .as_ref()
            .is_some_and(|error| error.kind() == std::io::ErrorKind::AddrInUse)
        {
            anyhow::anyhow!("端口 {} 已被占用，请用 --port 换一个端口", cli.port)
        } else {
            anyhow::anyhow!(
                "无法绑定 {}:{}（尝试 {} 次）: {}",
                cli.host,
                cli.port,
                cli.port_tries as u32 + 1,
                last_err.map(|e| e.to_string()).unwrap_or_default()
            )
        }
    })
}

#[allow(clippy::too_many_arguments)]
fn build_runtime(
    effective: EffectiveSettings,
    trust: TrustState,
    state: &AppState,
    port: u16,
    html_port: Option<u16>,
    tls: bool,
    default_root: Option<String>,
    instance_ctx: &Arc<RuntimeContext>,
) -> RuntimeSettings {
    RuntimeSettings {
        snapshot: Arc::new(Mutex::new(RuntimeSnapshot {
            startup: effective.clone(),
            effective,
            running: RunningState {
                root: state.root.clone(),
                main_port: port,
                html_port,
                settings_port: None,
            },
            trusted: trust.trusted,
            security_level: trust.security_level,
            listening_tls: tls,
            default_root,
        })),
        csrf: random_nonce(),
        settings_sessions: Arc::new(Mutex::new(HashMap::new())),
        restart: Arc::new(tokio::sync::Notify::new()),
        instance: instance_ctx.clone(),
        save_lock: Arc::new(tokio::sync::Mutex::new(())),
    }
}

#[allow(clippy::too_many_arguments)]
fn runtime_record(
    instance_ctx: &RuntimeContext,
    main_origin: String,
    port: u16,
    html_port: Option<u16>,
    runtime: &RuntimeSettings,
    default_root: Option<String>,
) -> instance::RuntimeRecord {
    let (effective_snapshot, trusted_snapshot, security_snapshot) = {
        let snapshot = runtime.snapshot.lock().unwrap();
        (
            snapshot.effective.clone(),
            snapshot.trusted,
            snapshot.security_level,
        )
    };
    instance::RuntimeRecord {
        code: instance_ctx.code.clone(),
        kind: instance_ctx.kind(),
        profile: instance_ctx.profile_name(),
        pid: std::process::id(),
        started_unix: instance::now_unix(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        root: instance_ctx.root.to_string_lossy().to_string(),
        config_id: instance_ctx.config_id(),
        config_dir: instance_ctx
            .config_dir()
            .map(|path| path.to_string_lossy().to_string()),
        settings_path: instance_ctx
            .settings_path()
            .map(|path| path.to_string_lossy().to_string()),
        lock_path: instance_ctx.lock_path.to_string_lossy().to_string(),
        main_origin,
        main_port: port,
        html_port,
        settings_origin: String::new(),
        settings_port: None,
        effective: Some(effective_snapshot),
        trusted: Some(trusted_snapshot),
        security_level: Some(security_snapshot),
        default_root,
        cli_overrides: instance_ctx.cli_overrides(),
    }
}

/// Serve both listeners until a signal, restart request or listener failure,
/// then drain the remaining tasks.
#[allow(clippy::too_many_arguments)]
async fn serve_until_stop(
    app: Router,
    html_app: Option<Router>,
    html_listener: Option<tokio::net::TcpListener>,
    listener: tokio::net::TcpListener,
    tls: Option<tokio_rustls::TlsAcceptor>,
    restart_signal: Arc<tokio::sync::Notify>,
    instance_ctx: &RuntimeContext,
) -> anyhow::Result<(bool, Option<String>)> {
    let (shutdown_tx, _) = tokio::sync::broadcast::channel::<()>(1);
    let mut tasks = tokio::task::JoinSet::new();
    {
        let mut rx = shutdown_tx.subscribe();
        let acceptor = tls.clone();
        tasks.spawn(async move {
            if let Some(acceptor) = acceptor {
                axum::serve(TlsListener::new(listener, acceptor), app)
                    .with_graceful_shutdown(async move {
                        let _ = rx.recv().await;
                    })
                    .await
            } else {
                axum::serve(listener, app)
                    .with_graceful_shutdown(async move {
                        let _ = rx.recv().await;
                    })
                    .await
            }
        });
    }
    if let (Some(html_listener), Some(html_app)) = (html_listener, html_app) {
        let mut rx = shutdown_tx.subscribe();
        let acceptor = tls.clone();
        tasks.spawn(async move {
            if let Some(acceptor) = acceptor {
                axum::serve(TlsListener::new(html_listener, acceptor), html_app)
                    .with_graceful_shutdown(async move {
                        let _ = rx.recv().await;
                    })
                    .await
            } else {
                axum::serve(html_listener, html_app)
                    .with_graceful_shutdown(async move {
                        let _ = rx.recv().await;
                    })
                    .await
            }
        });
    }
    let mut restart_requested = false;
    let mut restart_profile: Option<String> = None;
    let mut restart_watch = tokio::time::interval(Duration::from_millis(100));
    tokio::select! {
        _ = shutdown_signal() => {
            let _ = shutdown_tx.send(());
        }
        _ = restart_signal.notified() => {
            restart_requested = true;
            let _ = shutdown_tx.send(());
        }
        _ = async {
            loop {
                restart_watch.tick().await;
                if instance::restart_request_pending(&instance_ctx.base_dir, &instance_ctx.code) {
                    break;
                }
            }
        } => {
            restart_profile =
                instance::take_restart_request(&instance_ctx.base_dir, &instance_ctx.code)
                    .flatten();
            let _ = instance::update_runtime_settings_origin(
                &instance_ctx.base_dir,
                &instance_ctx.code,
                "",
                None,
            );
            restart_requested = true;
            let _ = shutdown_tx.send(());
        }
        result = tasks.join_next() => {
            let _ = shutdown_tx.send(());
            if let Some(result) = result {
                result??;
            }
        }
    }
    while let Some(result) = tasks.join_next().await {
        result??;
    }
    Ok((restart_requested, restart_profile))
}

#[allow(clippy::too_many_arguments)]
pub async fn run(
    cli: Cli,
    root: PathBuf,
    max_preview: u64,
    export_max_bytes: u64,
    limits: Limits,
    trust: TrustState,
    tls: Option<tokio_rustls::TlsAcceptor>,
    effective: EffectiveSettings,
    instance_ctx: Arc<RuntimeContext>,
) -> anyhow::Result<RunOutcome> {
    let plugins = Arc::new(PluginHost::load().with_format_limits(limits.format));
    if !plugins.diagnostics.is_empty() {
        for diagnostic in &plugins.diagnostics {
            eprintln!("mirador: 插件：{diagnostic}");
        }
    }
    let default_root = std::env::current_dir()
        .ok()
        .and_then(|dir| std::fs::canonicalize(dir).ok())
        .map(|dir| dir.to_string_lossy().to_string());
    let mut state = AppState::new(root, cli.safe, cli.no_search, max_preview, trust)
        .with_verbose(cli.verbose)
        .with_tls(tls.is_some())
        .with_export_limits(export_max_bytes, cli.export_max_pages, cli.export_max_depth)
        .with_limits(limits)
        .with_archive_max_depth(cli.archive_max_depth)
        .with_plugins(plugins);

    let (listener, port) = bind_main_listener(&cli).await?;

    // Untrusted HTML runs on its own origin. Trusted roots keep the plain
    // top-level raw path, and --safe never starts the second listener.
    let (html_listener, html_port) = if !cli.safe && !trust.trusted {
        bind_html(&cli, port).await
    } else {
        (None, None)
    };
    state = state
        .with_html_port(html_port)
        .with_listen_ports(port, None);
    let runtime = Arc::new(build_runtime(
        effective,
        trust,
        &state,
        port,
        html_port,
        tls.is_some(),
        default_root.clone(),
        &instance_ctx,
    ));
    let restart_signal = runtime.restart.clone();
    state = state.with_runtime(runtime.clone());

    let app = app(state.clone());
    let html_app = html_listener.as_ref().map(|_| app_static(state.clone()));

    let scheme = if tls.is_some() { "https" } else { "http" };
    let main_origin = format!("{scheme}://{}", format_addr(&cli.host, port));
    let runtime_record = runtime_record(
        &instance_ctx,
        main_origin,
        port,
        html_port,
        &runtime,
        default_root,
    );
    let runtime_guard = match instance::write_runtime(&instance_ctx.base_dir, &runtime_record) {
        Ok(guard) => Some(guard),
        Err(error) => {
            eprintln!("warning: could not record instance runtime state: {error}");
            None
        }
    };
    print_banner(
        &cli,
        &state.root,
        max_preview,
        state.trust,
        port,
        html_port,
        tls.is_some(),
        instance_ctx.as_ref(),
    );

    let (restart_requested, restart_profile) = serve_until_stop(
        app,
        html_app,
        html_listener,
        listener,
        tls,
        restart_signal,
        &instance_ctx,
    )
    .await?;
    drop(runtime_guard);
    Ok(if restart_requested {
        RunOutcome::Restart {
            profile: restart_profile,
        }
    } else {
        RunOutcome::Stopped
    })
}

/// The HTML origin gets its own fixed retry budget: `--port-tries` describes
/// the main listener, and a caller that pins the main port to one attempt
/// should still let the HTML origin move out of the way.
pub(super) const HTML_PORT_TRIES: u16 = 10;

pub(super) async fn bind_html(
    cli: &Cli,
    main_port: u16,
) -> (Option<tokio::net::TcpListener>, Option<u16>) {
    let start = cli.html_port.unwrap_or_else(|| main_port.saturating_add(1));
    for offset in 0..HTML_PORT_TRIES {
        let Some(port) = start.checked_add(offset) else {
            break;
        };
        if port == main_port {
            continue;
        }
        let addr = format_addr(&cli.host, port);
        if let Ok(listener) = tokio::net::TcpListener::bind(&addr).await {
            let actual = listener
                .local_addr()
                .map(|addr| addr.port())
                .unwrap_or(port);
            return (Some(listener), Some(actual));
        }
    }
    eprintln!(
        "warning: HTML 第二 origin 无法绑定 {}:{} 起 {} 个端口；未信任 HTML 将回退源码页",
        cli.host, start, HTML_PORT_TRIES
    );
    (None, None)
}

pub(super) fn format_addr(host: &str, port: u16) -> String {
    if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn print_banner(
    cli: &Cli,
    root: &Path,
    max_preview: u64,
    trust: TrustState,
    port: u16,
    html_port: Option<u16>,
    tls: bool,
    instance_ctx: &RuntimeContext,
) {
    let scheme = if tls { "https" } else { "http" };
    if APP_CSS.is_empty() || APP_JS.is_empty() {
        eprintln!(
            "warning: 内嵌 web 资产为空（app.css={} bytes, app.js={} bytes）；页面会丢样式或交互，请重新构建 web 资产",
            APP_CSS.len(),
            APP_JS.len()
        );
    }
    if cli.verbose {
        eprintln!(
            "assets: markdown.css={} B highlight.css={} B app.css={} B app.js={} B version={}",
            MARKDOWN_CSS.len(),
            HIGHLIGHT_CSS.len(),
            APP_CSS.len(),
            APP_JS.len(),
            crate::assets::asset_version()
        );
    }
    println!(
        "mirador {}  单文件离线只读目录与工作区浏览",
        env!("CARGO_PKG_VERSION")
    );
    println!("  root:        {}", root.display());
    println!("  listen:      {scheme}://{}", format_addr(&cli.host, port));
    println!(
        "  instance:    {} ({})",
        instance_ctx.code,
        instance_ctx.kind().label()
    );
    match instance_ctx.config_dir() {
        Some(config_dir) => println!("  config:      {}", config_dir.display()),
        None => println!("  config:      (临时实例，仅内存配置)"),
    }
    if !cli.safe && !trust.trusted {
        match html_port {
            Some(html_port) => {
                println!(
                    "  html:        {scheme}://{}",
                    format_addr(&cli.host, html_port)
                );
            }
            None => {
                println!("  html:        (未启动，未信任 HTML 回退源码页)");
            }
        }
    }
    println!(
        "  max preview: {}",
        if max_preview == 0 {
            "不限制".to_string()
        } else {
            format_size(max_preview)
        }
    );
    println!("  safe:        {}", on_off(cli.safe));
    println!("  search:      {}", on_off(!cli.no_search));
    println!("  trust:       {}", trust.describe());
    println!("  security:    {}", security_label(trust.security_level));
    if cli.host == "0.0.0.0" || cli.host == "::" {
        eprintln!(
            "warning: listening on {} exposes the root to the network; use --host 127.0.0.1 or --safe when appropriate",
            cli.host
        );
    }
}

pub(super) fn on_off(value: bool) -> &'static str {
    if value { "on" } else { "off" }
}

pub(super) fn security_label(level: u8) -> &'static str {
    match level {
        0 => "0 Strict",
        1 => "1 Allow HTTP",
        2 => "2 Disable (not recommended)",
        3 => "3 Allow localhost HTTP",
        _ => "unknown",
    }
}

pub(super) async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut signal) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            signal.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}
