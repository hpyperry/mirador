use super::*;

/// Shared snapshot/baseline context for the settings editor.
pub(super) struct EditorContext<'a> {
    snapshot: &'a RuntimeSnapshot,
    baseline: &'a crate::settings::StoredSettings,
    explicit_overrides: &'a std::collections::HashSet<String>,
    ephemeral: bool,
    editor_trusted: bool,
    editor_level: u8,
}

/// Values shown in the settings form controls.
pub(super) struct EditorValues {
    pub(super) host: String,
    pub(super) port: String,
    pub(super) port_tries: String,
    pub(super) html_port: String,
    pub(super) settings_port: String,
    pub(super) root: String,
    pub(super) profile_name: String,
    pub(super) max_preview: String,
    pub(super) max_preview_value: String,
    pub(super) max_preview_unit: String,
    pub(super) export_max_bytes: String,
    pub(super) export_max_bytes_value: String,
    pub(super) export_max_bytes_unit: String,
    pub(super) export_max_pages: String,
    pub(super) export_max_depth: String,
    pub(super) archive_max_depth: String,
    pub(super) safe: bool,
    pub(super) no_search: bool,
    pub(super) verbose: bool,
    pub(super) trusted: bool,
    pub(super) security_level: u8,
}

pub(super) fn editor_values(
    form: Option<&HashMap<String, String>>,
    ctx: &EditorContext<'_>,
    root_default: String,
) -> EditorValues {
    let snapshot = ctx.snapshot;
    let baseline = ctx.baseline;
    let explicit_overrides = ctx.explicit_overrides;
    let ephemeral = ctx.ephemeral;
    let effective = &snapshot.effective;
    let value = |name: &str, fallback: String| settings_field_value(form, name, fallback);
    let host = value("host", effective.host.clone());
    let port = value(
        "port",
        displayed_port_string(
            snapshot,
            PortField::Main,
            baseline,
            explicit_overrides,
            !ephemeral,
        ),
    );
    let port_tries = value("port_tries", effective.port_tries.to_string());
    let html_port = value(
        "html_port",
        displayed_port_string(
            snapshot,
            PortField::Html,
            baseline,
            explicit_overrides,
            !ephemeral,
        ),
    );
    let settings_port = value(
        "settings_port",
        displayed_port_string(
            snapshot,
            PortField::Settings,
            baseline,
            explicit_overrides,
            !ephemeral,
        ),
    );
    let root = value("root", root_default);
    let profile_name = value("profile_name", String::new());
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
    let safe = settings_checked(form, "safe", effective.safe);
    let no_search = settings_checked(form, "no_search", effective.no_search);
    let verbose = settings_checked(form, "verbose", effective.verbose);
    let trusted = match form {
        Some(form) => form_checkbox(form, "trusted"),
        None => ctx.editor_trusted,
    };
    let security_level = match form {
        Some(form) => form
            .get("security_level")
            .and_then(|value| value.parse::<u8>().ok())
            .filter(|level| *level <= 3)
            .unwrap_or(ctx.editor_level),
        None => ctx.editor_level,
    };
    EditorValues {
        host,
        port,
        port_tries,
        html_port,
        settings_port,
        root,
        profile_name,
        max_preview,
        max_preview_value,
        max_preview_unit,
        export_max_bytes,
        export_max_bytes_value,
        export_max_bytes_unit,
        export_max_pages,
        export_max_depth,
        archive_max_depth,
        safe,
        no_search,
        verbose,
        trusted,
        security_level,
    }
}

/// Baseline values the confirmation dialog compares the form against.
pub(super) struct BaselineMapInput<'a> {
    profile_location: Option<&'a instance::InstanceLocation>,
    override_displays: &'a [OverrideDisplay],
    baseline: &'a crate::settings::StoredSettings,
    snapshot: &'a RuntimeSnapshot,
    explicit_overrides: &'a std::collections::HashSet<String>,
    ephemeral: bool,
    trust_baseline: (Option<bool>, Option<u8>),
    effective: &'a crate::settings::EffectiveSettings,
}

/// Port baselines: the actual bound value unless a CLI override lists it.
pub(super) fn insert_port_baselines(
    map: &mut std::collections::BTreeMap<String, String>,
    input: &BaselineMapInput<'_>,
) {
    let override_fields: std::collections::HashSet<&str> = input
        .override_displays
        .iter()
        .map(|entry| entry.field)
        .collect();
    let port_baseline = |field: &str, configured: Option<u16>, shown: Option<u16>| -> String {
        if override_fields.contains(field) {
            configured
                .map(|value| value.to_string())
                .unwrap_or_default()
        } else {
            shown.map(|value| value.to_string()).unwrap_or_default()
        }
    };
    map.insert(
        "host".to_string(),
        input.baseline.host.clone().unwrap_or_default(),
    );
    map.insert(
        "port".to_string(),
        port_baseline(
            "port",
            input.baseline.port,
            displayed_port(
                input.snapshot,
                PortField::Main,
                input.baseline,
                input.explicit_overrides,
                !input.ephemeral,
            ),
        ),
    );
    map.insert(
        "html_port".to_string(),
        port_baseline(
            "html_port",
            input.baseline.html_port,
            displayed_port(
                input.snapshot,
                PortField::Html,
                input.baseline,
                input.explicit_overrides,
                !input.ephemeral,
            ),
        ),
    );
    map.insert(
        "settings_port".to_string(),
        port_baseline(
            "settings_port",
            input.baseline.settings_port,
            displayed_port(
                input.snapshot,
                PortField::Settings,
                input.baseline,
                input.explicit_overrides,
                !input.ephemeral,
            ),
        ),
    );
}

pub(super) fn settings_baseline_map(
    input: &BaselineMapInput<'_>,
) -> std::collections::BTreeMap<String, String> {
    let BaselineMapInput {
        profile_location,
        baseline,
        trust_baseline,
        effective,
        ..
    } = *input;
    let mut baseline_map: std::collections::BTreeMap<String, String> =
        std::collections::BTreeMap::new();
    insert_port_baselines(&mut baseline_map, input);
    if profile_location.is_some() {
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
            "port_tries".to_string(),
            baseline
                .port_tries
                .map(|value| value.to_string())
                .unwrap_or_default(),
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
        insert_limit_baselines(&mut baseline_map, baseline, effective);
    }
    baseline_map
}

/// Startup snapshot, profile baseline and trust editor state.
pub(super) struct EditorSetup {
    snapshot: RuntimeSnapshot,
    profile_location: Option<instance::InstanceLocation>,
    baseline: crate::settings::StoredSettings,
    root_default: String,
    trust_baseline: (Option<bool>, Option<u8>),
    editor_trusted: bool,
    editor_level: u8,
    stored_profile: crate::settings::StoredSettings,
    explicit_overrides: std::collections::HashSet<String>,
    ephemeral: bool,
}

pub(super) fn editor_setup(
    runtime: &RuntimeSettings,
    form: Option<&HashMap<String, String>>,
) -> EditorSetup {
    let mut snapshot = runtime.snapshot.lock().unwrap().clone();
    let instance_ctx = &runtime.instance;
    let profile_location = instance_ctx.profile_location();
    let ephemeral = profile_location.is_none();
    let stored_profile = profile_location
        .as_ref()
        .map(|location| settings::load_stored_from(&location.settings_path()))
        .unwrap_or_default();
    let explicit_overrides: std::collections::HashSet<String> =
        instance_ctx.cli_overrides().into_iter().collect();
    if profile_location.is_some() && explicit_overrides.is_empty() {
        snapshot.effective =
            crate::settings::effective_from_stored(&stored_profile, &snapshot.effective);
        runtime.snapshot.lock().unwrap().effective = snapshot.effective.clone();
    }
    let effective = &snapshot.effective;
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
    EditorSetup {
        snapshot,
        profile_location,
        baseline,
        root_default,
        trust_baseline,
        editor_trusted,
        editor_level,
        stored_profile,
        explicit_overrides,
        ephemeral,
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn render_settings_page(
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
    let EditorSetup {
        snapshot,
        profile_location,
        baseline,
        root_default,
        trust_baseline,
        editor_trusted,
        editor_level,
        stored_profile,
        explicit_overrides,
        ephemeral,
    } = editor_setup(runtime, form);
    let instance_ctx = &runtime.instance;
    let effective = &snapshot.effective;
    let ctx = EditorContext {
        snapshot: &snapshot,
        baseline: &baseline,
        explicit_overrides: &explicit_overrides,
        ephemeral,
        editor_trusted,
        editor_level,
    };
    let values = editor_values(form, &ctx, root_default);
    let tls = tls_editor_state(form, &snapshot.effective, snapshot.listening_tls);
    let settings_revision = profile_location
        .as_ref()
        .map(|location| crate::settings::settings_revision(&location.settings_path()))
        .unwrap_or_default();
    let csrf = format!(
        "<input type=\"hidden\" name=\"csrf\" value=\"{}\">\
         <input type=\"hidden\" name=\"settings_revision\" value=\"{}\">",
        escape_html(&runtime.csrf),
        escape_html(&settings_revision)
    );
    let notice = if let Some(error) = error {
        format!(
            "<p class=\"source-note source-notice settings-error\" role=\"alert\">{}</p>",
            escape_html(error)
        )
    } else if flash == Some(SettingsFlash::Saved) {
        "<p class=\"source-note source-notice settings-saved\" id=\"settings-saved-status\" role=\"status\">设置已保存。</p>".to_string()
    } else {
        String::new()
    };
    let open_attr = "";
    let chevron = icon("chevron");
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
    // Each field title carries its `?` trigger right after the text; the
    // explanation panel follows the control so no-JS inline fallback and the
    // mobile inline expansion both land directly under the field.
    let resource_limits_fields = resource_limits_fields_html(form, effective, &override_displays);
    let override_notice = if override_displays.is_empty() {
        String::new()
    } else {
        format!(
            "<p class=\"source-note source-notice settings-override-notice\" id=\"settings-override-notice\" role=\"status\">当前有 {} 项设置被命令行参数覆盖；保存后将把当前生效值写入 Profile 配置。</p>",
            override_displays.len()
        )
    };
    let baseline_map = settings_baseline_map(&BaselineMapInput {
        profile_location: profile_location.as_ref(),
        override_displays: &override_displays,
        baseline: &baseline,
        snapshot: &snapshot,
        explicit_overrides: &explicit_overrides,
        ephemeral,
        trust_baseline,
        effective,
    });
    let has_saved = profile_location
        .as_ref()
        .is_some_and(|location| location.settings_path().exists());
    let runtime_banner = runtime_status_html(state, &snapshot, has_saved, &baseline);
    let baseline_json =
        escape_html(&serde_json::to_string(&baseline_map).unwrap_or_else(|_| "{}".to_string()));
    let (confirm_dialog, profile_dialog) = settings_dialogs_html(
        form,
        confirm_error,
        dialog_error,
        &values.profile_name,
        ephemeral,
    );
    let form_html = settings_form_html(&SettingsFormInput {
        state,
        form,
        csrf: &csrf,
        open_attr,
        chevron,
        override_displays: &override_displays,
        resource_limits_fields: &resource_limits_fields,
        values,
        tls: &tls,
    });
    let config_banner = settings_config_banner(profile_location.as_ref(), instance_ctx);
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

pub(super) async fn settings_document(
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

pub(super) async fn settings_session_ended_page(state: &AppState, message: &str) -> Response {
    let body = format!(
        "<div class=\"content-card settings-standalone-card settings-session-ended\">\
         <header class=\"settings-standalone-head\"><h1>设置</h1></header>\
         <p class=\"settings-ended-message\" role=\"alert\">{}</p></div>",
        escape_html(message)
    );
    settings_document(state, StatusCode::NOT_FOUND, body, false).await
}

pub(super) async fn settings_page(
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
                    "设置链接已失效，请重新运行 mirador settings-link {} 生成新链接。",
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
            &format!(
                "设置链接已失效，请重新运行 mirador settings-link {} 生成新链接。",
                runtime.instance.code
            ),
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
