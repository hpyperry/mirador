use super::*;

#[tokio::test]
async fn settings_link_reopens_until_replaced_and_lock_clears_session() {
    let dir = fixture();
    let root = std::fs::canonicalize(dir.path()).unwrap();
    let links_dir = tempfile::tempdir().unwrap();
    let first = settings_link::generate_in_dir(links_dir.path()).unwrap();
    let link_path = settings_link::link_path_in(links_dir.path());
    let effective = crate::settings::EffectiveSettings::from_cli(
        &Cli::try_parse_from(["mirador"]).unwrap(),
        &root,
    );
    let runtime = Arc::new(RuntimeSettings {
        snapshot: Arc::new(Mutex::new(RuntimeSnapshot {
            startup: effective.clone(),
            effective,
            running: RunningState {
                root: root.clone(),
                main_port: 0,
                html_port: None,
                settings_port: None,
            },
            trusted: true,
            security_level: 0,
            listening_tls: false,
            default_root: None,
        })),
        csrf: "test-csrf".to_string(),
        settings_sessions: Arc::new(Mutex::new(HashMap::new())),
        restart: Arc::new(tokio::sync::Notify::new()),
        instance: Arc::new(RuntimeContext::new(
            links_dir.path().to_path_buf(),
            root.clone(),
            "abcd2345".to_string(),
            links_dir.path().join("instance.lock"),
            Some(crate::instance::InstanceLocation {
                config_id: "test".to_string(),
                config_dir: links_dir.path().to_path_buf(),
                profile: Some("test".to_string()),
            }),
        )),
        save_lock: Arc::new(tokio::sync::Mutex::new(())),
    });
    let mut state = state(dir.path(), false, 0, 0);
    state.runtime = Some(runtime.clone());
    let main_app = app(state.clone());
    let app = settings_app(state);
    let get = |app: axum::Router, uri: String, cookie: Option<String>| async move {
        let mut builder = Request::builder().method(Method::GET).uri(uri);
        if let Some(cookie) = cookie {
            builder = builder.header(header::COOKIE, cookie);
        }
        let response = app
            .oneshot(builder.body(Body::empty()).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let body = to_bytes(response.into_body(), 10_000_000).await.unwrap();
        (status, headers, String::from_utf8_lossy(&body).to_string())
    };

    let (status, _, _) = get(
        app.clone(),
        "/settings?__mirador=settings".to_string(),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let main_settings = main_app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/settings?__mirador=settings")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(main_settings.status(), StatusCode::NOT_FOUND);
    let main_lock = main_app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/settings/lock?__mirador=settings")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(main_lock.status(), StatusCode::METHOD_NOT_ALLOWED);

    let link_uri = format!("/settings?__mirador=settings&access={}", first.token);
    let request = Request::builder()
        .method(Method::GET)
        .uri(&link_uri)
        .body(Body::empty())
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::SEE_OTHER);
    assert_eq!(
        response.headers().get(header::LOCATION).unwrap(),
        "/settings?__mirador=settings"
    );
    assert_eq!(
        response.headers().get(header::REFERRER_POLICY).unwrap(),
        "no-referrer"
    );
    let set_cookie = response
        .headers()
        .get(header::SET_COOKIE)
        .unwrap()
        .to_str()
        .unwrap()
        .to_string();
    assert!(set_cookie.contains("HttpOnly"), "{set_cookie}");
    assert!(set_cookie.contains("SameSite=Strict"), "{set_cookie}");
    let cookie = set_cookie.split(';').next().unwrap().to_string();
    assert!(cookie.starts_with("mirador_settings_session_"));
    assert!(link_path.exists());

    let (status, _, _) = get(app.clone(), link_uri.clone(), None).await;
    assert_eq!(status, StatusCode::SEE_OTHER);
    assert!(link_path.exists());

    let request = Request::builder()
        .method(Method::GET)
        .uri("/settings?__mirador=settings")
        .header(header::COOKIE, &cookie)
        .body(Body::empty())
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), 10_000_000).await.unwrap();
    let html = String::from_utf8_lossy(&body);
    assert!(html.contains("settings-standalone-card"), "{html}");
    assert!(html.contains("<h1>设置</h1>"), "{html}");
    assert!(html.contains("name=\"csrf\""), "{html}");
    assert!(html.contains("id=\"settings-profile-name\""), "{html}");
    assert!(html.contains("data-session-ms=\""), "{html}");
    assert!(html.contains("data-islands=\"settings\""), "{html}");
    assert!(!html.contains("class=\"topbar\""), "{html}");
    assert!(!html.contains("id=\"settings-open\""), "{html}");
    assert!(!html.contains("data-islands=\"appearance"), "{html}");
    let response_headers = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/settings?__mirador=settings")
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap()
        .headers()
        .clone();
    assert!(
        response_headers
            .get("content-security-policy")
            .unwrap()
            .to_str()
            .unwrap()
            .contains("frame-ancestors 'none'")
    );
    assert_eq!(response_headers.get("x-frame-options").unwrap(), "DENY");
    let asset = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/_assets/app.css?__mirador=asset")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(asset.status(), StatusCode::OK);
    assert_eq!(
        asset.headers().get("x-content-type-options").unwrap(),
        "nosniff"
    );
    assert_eq!(
        asset.headers().get(header::CACHE_CONTROL).unwrap(),
        "public, max-age=31536000, immutable"
    );
    let unmarked_asset = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/_assets/app.css")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unmarked_asset.status(), StatusCode::NOT_FOUND);
    let main_asset = main_app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/_assets/app.css?__mirador=asset")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(main_asset.status(), StatusCode::OK);

    let (status, headers, body) = get(
        app.clone(),
        "/settings?__mirador=settings&ping=1".to_string(),
        Some(cookie.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers.get("x-content-type-options").unwrap(), "nosniff");
    assert_eq!(headers.get(header::CONTENT_LENGTH).unwrap(), "2");
    assert_eq!(body, "ok");
    let (status, headers, body) = get(
        app.clone(),
        "/settings?__mirador=settings&check_profile=header-probe".to_string(),
        Some(cookie.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers.get("x-content-type-options").unwrap(), "nosniff");
    assert_eq!(
        headers
            .get(header::CONTENT_LENGTH)
            .unwrap()
            .to_str()
            .unwrap(),
        body.len().to_string()
    );
    assert!(body.contains("\"available\":true"), "{body}");
    let (status, _, _) = get(
        app.clone(),
        "/settings?__mirador=settings&ping=1".to_string(),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    tokio::time::sleep(Duration::from_millis(200)).await;
    let request = Request::builder()
        .method(Method::POST)
        .uri("/settings/lock?__mirador=settings")
        .header(header::COOKIE, &cookie)
        .body(Body::empty())
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        response.headers().get("x-content-type-options").unwrap(),
        "nosniff"
    );
    // Axum fills an exact zero length hint for empty bodies; hyper omits
    // Content-Length for 204 on the wire.
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert!(response.headers().get(header::SET_COOKIE).is_none());
    let (status, _, _) = get(
        app.clone(),
        "/settings?__mirador=settings".to_string(),
        Some(cookie.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let second = settings_link::generate_in_dir(links_dir.path()).unwrap();
    let exchange = |app: axum::Router, token: String| async move {
        let request = Request::builder()
            .method(Method::GET)
            .uri(format!("/settings?__mirador=settings&access={token}"))
            .body(Body::empty())
            .unwrap();
        let response = app.oneshot(request).await.unwrap();
        (
            response.status(),
            response
                .headers()
                .get(header::SET_COOKIE)
                .and_then(|value| value.to_str().ok())
                .map(|value| value.split(';').next().unwrap().to_string()),
        )
    };
    let (status, second_cookie) = exchange(app.clone(), second.token).await;
    assert_eq!(status, StatusCode::SEE_OTHER);
    let second_cookie = second_cookie.unwrap();
    let third = settings_link::generate_in_dir(links_dir.path()).unwrap();
    let (status, third_cookie) = exchange(app.clone(), third.token).await;
    assert_eq!(status, StatusCode::SEE_OTHER);
    let third_cookie = third_cookie.unwrap();
    let (status, _, _) = get(
        app.clone(),
        "/settings?__mirador=settings".to_string(),
        Some(second_cookie),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _, _) = get(
        app.clone(),
        "/settings?__mirador=settings".to_string(),
        Some(third_cookie.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    {
        let mut sessions = runtime.settings_sessions.lock().unwrap();
        for session in sessions.values_mut() {
            session.expires = Instant::now() - Duration::from_secs(1);
        }
    }
    let (status, _, _) = get(
        app.clone(),
        "/settings?__mirador=settings".to_string(),
        Some(third_cookie),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let expired_token = settings_link::generate_in_dir(links_dir.path()).unwrap();
    let record = settings_link::load_active(&link_path).unwrap();
    let expired = settings_link::LinkRecord {
        hash: record.hash,
        expires_unix: settings_link::now_unix().saturating_sub(1),
    };
    std::fs::write(&link_path, toml::to_string(&expired).unwrap()).unwrap();
    let (status, _) = exchange(app.clone(), expired_token.token).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let (status, _, _) = get(
        app.clone(),
        "/settings/unlock?__mirador=settings".to_string(),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _, _) = get(app.clone(), "/settings".to_string(), None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _, _) = get(app.clone(), "/settings/lock".to_string(), None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[test]
fn size_display_and_form_fields_parse_units() {
    assert_eq!(split_size_display("0"), ("0".to_string(), "B".to_string()));
    assert_eq!(
        split_size_display("11K"),
        ("11".to_string(), "K".to_string())
    );
    assert_eq!(
        split_size_display("50m"),
        ("50".to_string(), "M".to_string())
    );
    assert_eq!(split_size_display("2G"), ("2".to_string(), "G".to_string()));
    assert_eq!(
        split_size_display("512"),
        ("512".to_string(), "B".to_string())
    );

    let dir = fixture();
    let root = std::fs::canonicalize(dir.path()).unwrap();
    let mut form = HashMap::new();
    form.insert("host".to_string(), "127.0.0.1".to_string());
    form.insert("port".to_string(), "8080".to_string());
    form.insert("port_tries".to_string(), "0".to_string());
    form.insert("root".to_string(), root.to_string_lossy().to_string());
    form.insert("max_preview_value".to_string(), "20".to_string());
    form.insert("max_preview_unit".to_string(), "m".to_string());
    form.insert("export_max_bytes_value".to_string(), "0".to_string());
    form.insert("export_max_bytes_unit".to_string(), "G".to_string());
    form.insert("export_max_pages".to_string(), "200".to_string());
    form.insert("export_max_depth".to_string(), "16".to_string());
    let stored = settings_from_form(&form).expect("valid structured size fields");
    assert_eq!(stored.max_preview.as_deref(), Some("20M"));
    assert_eq!(stored.export_max_bytes.as_deref(), Some("0"));

    form.insert("max_preview_value".to_string(), "512".to_string());
    form.insert("max_preview_unit".to_string(), "B".to_string());
    let stored = settings_from_form(&form).expect("bare byte size");
    assert_eq!(stored.max_preview.as_deref(), Some("512"));

    form.insert("max_preview_value".to_string(), "25Msdhjsad".to_string());
    let error = settings_from_form(&form).expect_err("invalid numeric value");
    assert!(error.contains("0 或正整数"), "{error}");
    form.insert("max_preview_value".to_string(), "".to_string());
    let error = settings_from_form(&form).expect_err("empty numeric value");
    assert!(error.contains("不能为空"), "{error}");
    form.insert("max_preview_value".to_string(), "12".to_string());
    form.insert("max_preview_unit".to_string(), "T".to_string());
    let error = settings_from_form(&form).expect_err("invalid unit");
    assert!(error.contains("单位必须是 B/K/M/G"), "{error}");
}

#[test]
fn resource_limit_form_fields_parse_default_and_validate() {
    let dir = fixture();
    let root = std::fs::canonicalize(dir.path()).unwrap();
    let mut form = HashMap::new();
    form.insert("host".to_string(), "127.0.0.1".to_string());
    form.insert("port".to_string(), "8080".to_string());
    form.insert("port_tries".to_string(), "0".to_string());
    form.insert("root".to_string(), root.to_string_lossy().to_string());
    form.insert("max_preview".to_string(), "20M".to_string());
    form.insert("export_max_bytes".to_string(), "50M".to_string());
    form.insert("export_max_pages".to_string(), "200".to_string());
    form.insert("export_max_depth".to_string(), "16".to_string());

    // Older/partial forms without the resource limits still parse with
    // the built-in defaults (#207).
    let defaults = settings_from_form(&form).expect("missing limits use defaults");
    assert_eq!(defaults.search_max_groups, Some(40));
    assert_eq!(defaults.limits().unwrap(), Limits::default());

    form.insert("archive_max_bytes".to_string(), "150M".to_string());
    form.insert("archive_max_entries".to_string(), "1234".to_string());
    form.insert("search_scan_files".to_string(), "1800".to_string());
    form.insert("search_scan_time_ms".to_string(), "900".to_string());
    form.insert("folder_zip_max_bytes".to_string(), "128M".to_string());
    form.insert("format_max_output_bytes".to_string(), "16M".to_string());
    form.insert("format_max_concurrency".to_string(), "3".to_string());
    let stored = settings_from_form(&form).expect("valid resource limits");
    let limits = stored.limits().unwrap();
    assert_eq!(limits.archive.max_bytes, 150 * 1024 * 1024);
    assert_eq!(limits.archive.max_entries, 1234);
    assert_eq!(limits.search.scan_files, 1800);
    assert_eq!(limits.search.scan_time_ms, 900);
    assert_eq!(limits.folder_zip.max_bytes, 128 * 1024 * 1024);
    assert_eq!(limits.format.max_output_bytes, 16 * 1024 * 1024);
    assert_eq!(limits.format.max_concurrency, 3);

    form.insert("archive_max_bytes".to_string(), "0".to_string());
    let error = settings_from_form(&form).expect_err("zero archive limit rejected");
    assert!(error.contains("压缩包最大体积上限必须大于 0"), "{error}");
    form.insert("archive_max_bytes".to_string(), "150M".to_string());
    form.insert("format_max_concurrency".to_string(), "17".to_string());
    let error = settings_from_form(&form).expect_err("out-of-range concurrency rejected");
    assert!(error.contains("格式化并发数不能超过 16"), "{error}");
}

#[test]
fn override_display_marks_cli_resource_limits_against_defaults() {
    let stored = StoredSettings::default();
    let mut cli = Cli::try_parse_from([
        "mirador",
        "--search-max-groups",
        "7",
        "--archive-max-bytes",
        "10M",
        "--format-max-concurrency",
        "4",
    ])
    .unwrap();
    cli.search_max_groups = 7;
    let effective = EffectiveSettings::from_cli(&cli, Path::new("/srv/site"));
    let overrides = build_override_displays(
        &explicit(&[
            "search_max_groups",
            "archive_max_bytes",
            "format_max_concurrency",
            "search_max_hits",
        ]),
        &stored,
        &effective,
        false,
        0,
        (None, None),
        Some("/srv/site"),
    );
    assert_eq!(
        overrides
            .iter()
            .map(|entry| entry.field)
            .collect::<Vec<_>>(),
        [
            "archive_max_bytes",
            "search_max_groups",
            "format_max_concurrency"
        ]
    );
    let find = |field: &str| overrides.iter().find(|entry| entry.field == field).unwrap();
    assert_eq!(find("search_max_groups").baseline, "默认值：40");
    assert_eq!(find("archive_max_bytes").baseline, "默认值：200M");
    assert_eq!(find("format_max_concurrency").baseline, "默认值：2");
}

#[test]
fn configured_folder_zip_limit_is_enforced_by_tokens() {
    let dir = fixture();
    let state = AppState::new(
        std::fs::canonicalize(dir.path()).unwrap(),
        false,
        false,
        0,
        TrustState::new(true, 0),
    )
    .with_limits(Limits {
        folder_zip: crate::limits::FolderZipLimits { max_bytes: 4 },
        ..Default::default()
    });
    let file = tempfile::NamedTempFile::new().unwrap();
    let temp_path = file.into_temp_path();
    assert!(
        state
            .store_zip_token("doc.md", "ok.zip".to_string(), temp_path, 4)
            .is_some()
    );
    let file = tempfile::NamedTempFile::new().unwrap();
    let temp_path = file.into_temp_path();
    assert!(
        state
            .store_zip_token("doc.md", "big.zip".to_string(), temp_path, 5)
            .is_none()
    );
}

#[test]
fn managed_tls_cleanup_removes_only_profile_files() {
    let dir = fixture();
    let tls_dir = dir.path().join("tls");
    std::fs::create_dir_all(&tls_dir).unwrap();
    std::fs::write(tls_dir.join("cert.pem"), "cert").unwrap();
    std::fs::write(tls_dir.join("key.pem"), "key").unwrap();
    std::fs::write(tls_dir.join("keep.txt"), "external").unwrap();
    remove_managed_tls_files(&tls_dir);
    assert!(!tls_dir.join("cert.pem").exists());
    assert!(!tls_dir.join("key.pem").exists());
    assert!(tls_dir.join("keep.txt").exists());
}

fn explicit(fields: &[&str]) -> HashSet<String> {
    fields.iter().map(|field| (*field).to_string()).collect()
}

#[test]
fn override_display_compares_with_defaults_for_an_unsaved_profile() {
    let stored = StoredSettings::default();
    let mut cli = Cli::try_parse_from(["mirador"]).unwrap();
    cli.port = 8123;
    cli.port_tries = 0;
    cli.max_preview = "20480K".to_string();
    let effective = EffectiveSettings::from_cli(&cli, Path::new("/srv/site"));
    let overrides = build_override_displays(
        &explicit(&["host", "port", "port_tries", "root", "max_preview"]),
        &stored,
        &effective,
        false,
        0,
        (None, None),
        Some("/srv/site"),
    );
    let fields: Vec<&str> = overrides.iter().map(|entry| entry.field).collect();
    assert_eq!(fields, ["port", "port_tries"], "{overrides:?}");
    let port = overrides
        .iter()
        .find(|entry| entry.field == "port")
        .unwrap();
    assert_eq!(port.baseline, "默认值：8000");
    let tries = overrides
        .iter()
        .find(|entry| entry.field == "port_tries")
        .unwrap();
    assert_eq!(tries.baseline, "默认值：10");
}

#[test]
fn override_display_keeps_saved_profile_value_as_baseline() {
    let stored = StoredSettings {
        host: Some("0.0.0.0".to_string()),
        ..StoredSettings::default()
    };
    let mut cli = Cli::try_parse_from(["mirador"]).unwrap();
    cli.host = "127.0.0.1".to_string();
    let effective = EffectiveSettings::from_cli(&cli, Path::new("/srv/site"));
    let overrides = build_override_displays(
        &explicit(&["host", "root"]),
        &stored,
        &effective,
        false,
        0,
        (None, None),
        Some("/srv/elsewhere"),
    );
    assert_eq!(overrides.len(), 2, "{overrides:?}");
    let host = overrides
        .iter()
        .find(|entry| entry.field == "host")
        .unwrap();
    assert_eq!(host.baseline, "原配置值：对外开放");
    let root = overrides
        .iter()
        .find(|entry| entry.field == "root")
        .unwrap();
    assert_eq!(root.baseline, "默认值：/srv/elsewhere");
}

#[test]
fn archive_max_depth_form_and_override_display() {
    let mut form = HashMap::new();
    form.insert("host".to_string(), "127.0.0.1".to_string());
    form.insert("port".to_string(), "8080".to_string());
    form.insert("port_tries".to_string(), "0".to_string());
    let dir = fixture();
    form.insert(
        "root".to_string(),
        std::fs::canonicalize(dir.path())
            .unwrap()
            .to_string_lossy()
            .to_string(),
    );
    form.insert("max_preview_value".to_string(), "20".to_string());
    form.insert("max_preview_unit".to_string(), "m".to_string());
    form.insert("export_max_bytes_value".to_string(), "0".to_string());
    form.insert("export_max_bytes_unit".to_string(), "G".to_string());
    form.insert("export_max_pages".to_string(), "200".to_string());
    form.insert("export_max_depth".to_string(), "16".to_string());
    form.insert("archive_max_depth".to_string(), "3".to_string());
    let stored = settings_from_form(&form).expect("valid archive depth");
    assert_eq!(stored.archive_max_depth, Some(3));
    for bad in ["0", "6", "", "abc", "-1"] {
        form.insert("archive_max_depth".to_string(), bad.to_string());
        let error = settings_from_form(&form).expect_err("invalid archive depth");
        assert!(error.contains("1–5"), "{bad:?}: {error}");
    }
    // A payload from an older form omits the field: keep the default.
    form.remove("archive_max_depth");
    let stored = settings_from_form(&form).expect("missing archive depth defaults");
    assert_eq!(stored.archive_max_depth, Some(2));

    let cli = Cli::try_parse_from(["mirador", "--archive-max-depth", "3"]).unwrap();
    assert_eq!(cli.archive_max_depth, 3);
    let effective = EffectiveSettings::from_cli(&cli, Path::new("/srv/site"));
    let overrides = build_override_displays(
        &explicit(&["archive_max_depth"]),
        &StoredSettings::default(),
        &effective,
        false,
        0,
        (None, None),
        Some("/srv/site"),
    );
    let entry = overrides
        .iter()
        .find(|entry| entry.field == "archive_max_depth")
        .expect("archive depth override display");
    assert_eq!(entry.baseline, "默认值：2");
}
