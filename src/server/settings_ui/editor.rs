use super::*;

/// Shared snapshot/baseline context for the settings editor.
pub(super) struct EditorContext<'a> {
    snapshot: &'a RuntimeSnapshot,
    baseline: &'a crate::settings::StoredSettings,
}

/// Values shown in the settings form controls.
pub(super) struct EditorValues {
    pub(super) host: String,
    pub(super) port: String,
    pub(super) html_port: String,
    pub(super) root: String,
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
}

pub(super) fn editor_values(
    form: Option<&HashMap<String, String>>,
    ctx: &EditorContext<'_>,
    root_default: String,
) -> EditorValues {
    let snapshot = ctx.snapshot;
    let baseline = ctx.baseline;
    let effective = &snapshot.effective;
    let value = |name: &str, fallback: String| settings_field_value(form, name, fallback);
    let host = value("host", effective.host.clone());
    let port = value(
        "port",
        displayed_port_string(snapshot, PortField::Main, baseline, true),
    );
    let html_port = value(
        "html_port",
        displayed_port_string(snapshot, PortField::Html, baseline, true),
    );
    let root = value("root", root_default);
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
    EditorValues {
        host,
        port,
        html_port,
        root,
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
    }
}

/// Baseline values the confirmation dialog compares the form against.
pub(super) struct BaselineMapInput<'a> {
    baseline: &'a crate::settings::StoredSettings,
    snapshot: &'a RuntimeSnapshot,
    effective: &'a crate::settings::EffectiveSettings,
}

/// Port baselines use the same displayed value as the form.
pub(super) fn insert_port_baselines(
    map: &mut std::collections::BTreeMap<String, String>,
    input: &BaselineMapInput<'_>,
) {
    let port_baseline =
        |shown: Option<u16>| shown.map(|value| value.to_string()).unwrap_or_default();
    map.insert(
        "host".to_string(),
        input.baseline.host.clone().unwrap_or_default(),
    );
    map.insert(
        "port".to_string(),
        port_baseline(displayed_port(
            input.snapshot,
            PortField::Main,
            input.baseline,
            true,
        )),
    );
    map.insert(
        "html_port".to_string(),
        port_baseline(displayed_port(
            input.snapshot,
            PortField::Html,
            input.baseline,
            true,
        )),
    );
}

pub(super) fn settings_baseline_map(
    input: &BaselineMapInput<'_>,
) -> std::collections::BTreeMap<String, String> {
    let BaselineMapInput {
        baseline,
        effective,
        ..
    } = *input;
    let mut baseline_map: std::collections::BTreeMap<String, String> =
        std::collections::BTreeMap::new();
    insert_port_baselines(&mut baseline_map, input);
    {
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
        insert_limit_baselines(&mut baseline_map, baseline, effective);
    }
    baseline_map
}

/// Startup snapshot, profile baseline and trust editor state.
pub(super) struct EditorSetup {
    snapshot: RuntimeSnapshot,
    profile_location: instance::InstanceLocation,
    baseline: crate::settings::StoredSettings,
    root_default: String,
}

pub(super) fn editor_setup(runtime: &RuntimeSettings) -> EditorSetup {
    let mut snapshot = runtime.snapshot.lock().unwrap().clone();
    let instance_ctx = &runtime.instance;
    let profile_location = instance_ctx.location();
    let stored_profile = settings::load_stored_from(&profile_location.settings_path());
    snapshot.effective =
        crate::settings::effective_from_stored(&stored_profile, &snapshot.effective);
    runtime.snapshot.lock().unwrap().effective = snapshot.effective.clone();
    let effective = &snapshot.effective;
    // The form starts from the run unit's saved root.
    let baseline = settings_baseline(
        &stored_profile,
        snapshot.default_root.as_deref(),
        &snapshot.running.root.to_string_lossy(),
    );
    let root_default = baseline
        .root
        .clone()
        .unwrap_or_else(|| effective.root.to_string_lossy().to_string());
    EditorSetup {
        snapshot,
        profile_location,
        baseline,
        root_default,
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
    confirm_error: Option<&str>,
    status: StatusCode,
) -> Response {
    let EditorSetup {
        snapshot,
        profile_location,
        baseline,
        root_default,
    } = editor_setup(runtime);
    let effective = &snapshot.effective;
    let ctx = EditorContext {
        snapshot: &snapshot,
        baseline: &baseline,
    };
    let values = editor_values(form, &ctx, root_default);
    let tls = tls_editor_state(form, &snapshot.effective, snapshot.listening_tls);
    let settings_revision = crate::settings::settings_revision(&profile_location.settings_path());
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
    // Each field title carries its `?` trigger right after the text; the
    // explanation panel follows the control so no-JS inline fallback and the
    // mobile inline expansion both land directly under the field.
    let resource_limits_fields = resource_limits_fields_html(form, effective);
    let baseline_map = settings_baseline_map(&BaselineMapInput {
        baseline: &baseline,
        snapshot: &snapshot,
        effective,
    });
    let has_saved = profile_location.settings_path().exists();
    let runtime_banner = runtime_status_html(state, &snapshot, has_saved, &baseline);
    let baseline_json =
        escape_html(&serde_json::to_string(&baseline_map).unwrap_or_else(|_| "{}".to_string()));
    let confirm_dialog = settings_dialogs_html(form, confirm_error);
    let form_html = settings_form_html(&SettingsFormInput {
        state,
        form,
        csrf: &csrf,
        open_attr,
        chevron,
        resource_limits_fields: &resource_limits_fields,
        values,
        tls: &tls,
        plugin_overrides: &snapshot.effective.plugins,
    });
    let config_banner = settings_config_banner(&profile_location);
    let body = format!(
        "<div class=\"content-card settings-standalone-card\" id=\"settings-page\" data-session-ms=\"{session_ms}\">\
         <header class=\"settings-standalone-head\"><h1>设置</h1></header>\
         {notice}{config_banner}{runtime_banner}{form_html}\
         <input type=\"hidden\" id=\"settings-unit-baseline\" value=\"{baseline_json}\">{confirm_dialog}</div>",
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

/// Settings pages must never be framed, even at security level 2 where the
/// main-page CSP is deliberately absent.
pub(super) fn settings_csp_header(level: u8, nonce: &str) -> String {
    match csp_header(level, nonce) {
        Some(csp) => format!("{csp}; frame-ancestors 'none'"),
        None => "frame-ancestors 'none'".to_string(),
    }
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
                    runtime.instance.unit_name()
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
                runtime.instance.unit_name()
            ),
        )
        .await;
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
        StatusCode::OK,
    )
    .await;
    if method == Method::HEAD {
        *response.body_mut() = Body::empty();
    }
    response
}
