use super::*;

pub(super) async fn settings_lock(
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

/// Revoke the settings link(s), clear sessions and nudge the restart signal.
pub(super) fn revoke_and_notify_restart(runtime: &Arc<RuntimeSettings>, original_link_path: &Path) {
    let current_link_path = runtime.instance.link_path();
    if let Err(error) = settings_link::revoke(original_link_path) {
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
}

/// Apply a save-only submit to the runtime snapshot and mark the session.
pub(super) fn apply_saved_snapshot(
    runtime: &Arc<RuntimeSettings>,
    stored: &crate::settings::StoredSettings,
    new_root: PathBuf,
    session_token: &str,
    remember_saved: bool,
) {
    let current = {
        let snapshot = runtime.snapshot.lock().unwrap();
        snapshot.effective.clone()
    };
    let new_effective = EffectiveSettings {
        host: stored.host.clone().unwrap_or_else(|| current.host.clone()),
        port: stored.port.unwrap_or(current.port),
        html_port: stored.html_port,
        plugins: stored.plugins.clone(),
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
    }
    if let Some(session) = runtime
        .settings_sessions
        .lock()
        .unwrap()
        .get_mut(session_token)
    {
        session.flash = remember_saved.then_some(SettingsFlash::Saved);
    }
}

/// Startup snapshot plus saved baseline used to preserve untouched auto ports
/// during a save.
pub(super) struct SaveBaseline {
    has_profile: bool,
    snapshot_before: RuntimeSnapshot,
    baseline_before: crate::settings::StoredSettings,
}

pub(super) fn load_save_baseline(runtime: &Arc<RuntimeSettings>) -> SaveBaseline {
    let has_profile = true;
    let stored_before = settings::load_stored_from(&runtime.instance.settings_path());
    let snapshot_before = runtime.snapshot.lock().unwrap().clone();
    let baseline_before = settings_baseline(
        &stored_before,
        snapshot_before.default_root.as_deref(),
        &snapshot_before.running.root.to_string_lossy(),
    );
    SaveBaseline {
        has_profile,
        snapshot_before,
        baseline_before,
    }
}

/// Finish a save-only submit: update the snapshot, keep the link, redirect.
pub(super) fn finish_save_only(
    runtime: &Arc<RuntimeSettings>,
    stored: &crate::settings::StoredSettings,
    new_root: PathBuf,
    session_token: &str,
    wants_json: bool,
) -> Response {
    apply_saved_snapshot(runtime, stored, new_root, session_token, !wants_json);
    if wants_json {
        let settings_revision =
            crate::settings::settings_revision(&runtime.instance.settings_path());
        return json_response(
            StatusCode::OK,
            serde_json::json!({
                "ok": true,
                "action": "save",
                "redirect": "/settings?__mirador=settings",
                "settings_revision": settings_revision,
            }),
        );
    }
    see_other("/settings?__mirador=settings")
}

/// Ask the instance to restart, revoke the link and redirect.
pub(super) async fn finish_restart(
    runtime: &Arc<RuntimeSettings>,
    original_link_path: &Path,
    wants_json: bool,
    failure: &SaveFailure<'_>,
) -> Response {
    let unit_name = runtime.instance.unit_name();
    if let Err(error) = instance::request_restart(
        &runtime.instance.base_dir,
        &runtime.instance.code,
        Some(unit_name.as_str()),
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
    revoke_and_notify_restart(runtime, original_link_path);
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

/// CSRF token and same-origin checks for a settings save.
pub(super) async fn validate_save_request(
    state: &AppState,
    runtime: &Arc<RuntimeSettings>,
    headers: &HeaderMap,
    form: &HashMap<String, String>,
    wants_json: bool,
) -> Result<(), Response> {
    let token = form.get("csrf").map(String::as_str).unwrap_or("");
    if token != runtime.csrf {
        return Err(settings_save_early_error(
            state,
            wants_json,
            StatusCode::FORBIDDEN,
            "设置请求已失效，请刷新设置页后重试",
        )
        .await);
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
            return Err(settings_save_early_error(
                state,
                wants_json,
                StatusCode::FORBIDDEN,
                "不允许的跨站提交",
            )
            .await);
        }
    }
    Ok(())
}

/// Parse the settings form and validate the listen preflight.
pub(super) async fn parse_stored_form(
    state: &AppState,
    form: &HashMap<String, String>,
    snapshot_before: &RuntimeSnapshot,
    baseline_before: &crate::settings::StoredSettings,
    has_profile: bool,
    failure: &SaveFailure<'_>,
) -> Result<crate::settings::StoredSettings, Response> {
    let mut stored = match settings_from_form(form) {
        Ok(stored) => stored,
        Err(message) => {
            return Err(failure
                .respond(&message, SaveErrorDialog::Confirm, StatusCode::BAD_REQUEST)
                .await);
        }
    };
    stored.plugins = snapshot_before.effective.plugins.clone();
    if form_checkbox(form, "plugins_form") {
        for record in &state.plugins.records {
            if record.descriptor.kind == crate::plugin::PluginKind::Core {
                continue;
            }
            let field = format!("plugin:{}", record.descriptor.id);
            if form_checkbox(form, &field) {
                stored.plugins.remove(&record.descriptor.id);
            } else {
                stored.plugins.insert(record.descriptor.id.clone(), false);
            }
        }
    }
    // An untouched auto port keeps its "auto" meaning even though the form
    // showed the actual bound port; only a different number is an edit.
    preserve_auto_ports(&mut stored, snapshot_before, baseline_before, has_profile);
    if let Err(message) = validate_listen_preflight(state, &stored).await {
        return Err(failure
            .respond(&message, SaveErrorDialog::Confirm, StatusCode::BAD_REQUEST)
            .await);
    }
    Ok(stored)
}

/// TLS uploads resolved against the current listener configuration.
pub(super) struct TlsUploads<'a> {
    form: &'a HashMap<String, String>,
    cert: Option<&'a [u8]>,
    key: Option<&'a [u8]>,
}

/// Store or clear TLS paths from the form and uploads.
pub(super) async fn apply_tls_uploads(
    uploads: TlsUploads<'_>,
    runtime: &Arc<RuntimeSettings>,
    save_location: &instance::InstanceLocation,
    stored: &mut crate::settings::StoredSettings,
    failure: &SaveFailure<'_>,
) -> Result<(), Response> {
    let current_tls = {
        let snapshot = runtime.snapshot.lock().unwrap();
        (
            snapshot.effective.tls_cert.clone(),
            snapshot.effective.tls_key.clone(),
        )
    };
    match resolve_tls_settings(
        uploads.form,
        uploads.cert,
        uploads.key,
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
            return Err(failure
                .respond(&message, SaveErrorDialog::Confirm, StatusCode::BAD_REQUEST)
                .await);
        }
    }
    Ok(())
}

/// Resolve the settings session or the expired-session response.
pub(super) async fn require_settings_session(
    state: &AppState,
    runtime: &Arc<RuntimeSettings>,
    headers: &HeaderMap,
    wants_json: bool,
) -> Result<(String, u64), Response> {
    let Some((session_token, session_ms)) = settings_session_state(runtime, headers) else {
        let message = format!(
            "设置链接已失效，本次保存未执行；请重新运行 mirador settings-link {} 生成新链接。",
            runtime.instance.unit_name()
        );
        if wants_json {
            return Err(save_json_error(
                &message,
                SaveErrorDialog::Confirm,
                StatusCode::NOT_FOUND,
            ));
        }
        return Err(settings_session_ended_page(state, &message).await);
    };
    Ok((session_token, session_ms))
}

/// Marker and method guard shared by the settings save endpoint.
pub(super) fn save_route_guard(
    query: &HashMap<String, String>,
    method: &Method,
) -> Option<Response> {
    if internal_marker(query) != Some("settings") {
        return Some(settings_not_found_response(false));
    }
    if *method != Method::POST {
        return Some(settings_method_not_allowed());
    }
    None
}

/// Hold the settings write lock from the required revision check through TLS
/// side files and the settings commit, so a stale page cannot write anything.
async fn commit_saved_settings(
    save_location: &instance::InstanceLocation,
    stored: &mut crate::settings::StoredSettings,
    form: &HashMap<String, String>,
    runtime: &Arc<RuntimeSettings>,
    uploads: TlsUploads<'_>,
    failure: &SaveFailure<'_>,
) -> Result<(), Response> {
    let Some(expected_revision) = form
        .get("settings_revision")
        .map(String::as_str)
        .filter(|revision| !revision.is_empty())
    else {
        return Err(failure
            .respond(
                "设置页缺少配置版本，请刷新设置页后重试",
                SaveErrorDialog::Confirm,
                StatusCode::BAD_REQUEST,
            )
            .await);
    };
    let path = save_location.settings_path();
    let write_lock = match crate::settings::SettingsWriteLock::acquire(&path) {
        Ok(lock) => lock,
        Err(error) => {
            return Err(failure
                .respond(
                    &format!("保存设置失败：{error}"),
                    SaveErrorDialog::Confirm,
                    StatusCode::INTERNAL_SERVER_ERROR,
                )
                .await);
        }
    };
    if let Err(error) = write_lock.check_revision(&path, expected_revision) {
        return Err(failure
            .respond(
                &format!("保存设置失败：{error}"),
                SaveErrorDialog::Confirm,
                StatusCode::CONFLICT,
            )
            .await);
    }
    apply_tls_uploads(uploads, runtime, save_location, stored, failure).await?;
    if let Err(error) = write_lock.write(&path, stored) {
        return Err(failure
            .respond(
                &format!("保存设置失败：{error}"),
                SaveErrorDialog::Confirm,
                StatusCode::INTERNAL_SERVER_ERROR,
            )
            .await);
    }
    Ok(())
}

pub(super) async fn settings_save(
    State(state): State<AppState>,
    method: Method,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
    multipart: Multipart,
) -> Response {
    if let Some(response) = save_route_guard(&query, &method) {
        return response;
    }
    let wants_json = wants_json_response(&headers);
    let Some(runtime) = state.runtime.clone() else {
        return settings_not_found_response(false);
    };
    let (session_token, session_ms) =
        match require_settings_session(&state, &runtime, &headers, wants_json).await {
            Ok(session) => session,
            Err(response) => return response,
        };
    let original_link_path = runtime.instance.link_path();
    let _save_guard = runtime.save_lock.lock().await;
    let SaveFormData {
        form,
        cert_upload,
        key_upload,
        formatter_uploads: _,
    } = match read_save_form(&state, wants_json, multipart).await {
        Ok(data) => data,
        Err(response) => return response,
    };
    if let Err(response) =
        validate_save_request(&state, &runtime, &headers, &form, wants_json).await
    {
        return response;
    }
    let failure = SaveFailure {
        state: &state,
        runtime: &runtime,
        session_ms,
        form: &form,
        json: wants_json,
    };
    // Keep this destructuring compact so settings_save stays within the line gate.
    #[rustfmt::skip]
    let SaveBaseline { has_profile, snapshot_before, baseline_before } =
        load_save_baseline(&runtime);
    let mut stored = match parse_stored_form(
        &state,
        &form,
        &snapshot_before,
        &baseline_before,
        has_profile,
        &failure,
    )
    .await
    {
        Ok(stored) => stored,
        Err(response) => return response,
    };
    let save_location = runtime.instance.location();
    let new_root = PathBuf::from(stored.root.as_deref().unwrap_or_default());
    let uploads = TlsUploads {
        form: &form,
        cert: cert_upload.as_deref(),
        key: key_upload.as_deref(),
    };
    if let Err(response) = commit_saved_settings(
        &save_location,
        &mut stored,
        &form,
        &runtime,
        uploads,
        &failure,
    )
    .await
    {
        return response;
    }
    if form.get("action").map(String::as_str) == Some("save") {
        return finish_save_only(&runtime, &stored, new_root, &session_token, wants_json);
    }
    finish_restart(&runtime, &original_link_path, wants_json, &failure).await
}
