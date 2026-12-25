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

pub(super) struct ProfileStagingGuard {
    path: Option<PathBuf>,
}

impl Drop for ProfileStagingGuard {
    fn drop(&mut self) {
        if let Some(path) = &self.path {
            let _ = std::fs::remove_dir_all(path);
        }
    }
}

/// Resolve where this save lands, staging a new profile directory when the
/// instance was started without one.
#[allow(clippy::type_complexity)]
pub(super) async fn resolve_save_location(
    runtime: &RuntimeSettings,
    form: &HashMap<String, String>,
    failure: &SaveFailure<'_>,
) -> Result<
    (
        instance::InstanceLocation,
        ProfileStagingGuard,
        Option<(instance::InstanceLocation, PathBuf)>,
    ),
    Response,
> {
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
                return Err(failure
                    .respond(
                        "请填写 profile 名称",
                        SaveErrorDialog::Profile,
                        StatusCode::BAD_REQUEST,
                    )
                    .await);
            }
            let final_location =
                match instance::location_for_new_profile(&runtime.instance.base_dir, raw_name) {
                    Ok(location) => location,
                    Err(error) => {
                        let message = format!("profile 名称无效：{error}");
                        return Err(failure
                            .respond(&message, SaveErrorDialog::Profile, StatusCode::BAD_REQUEST)
                            .await);
                    }
                };
            if final_location.config_dir.exists() {
                let message = format!(
                    "profile 已存在：{}，请换一个名称",
                    final_location.display_name()
                );
                return Err(failure
                    .respond(&message, SaveErrorDialog::Profile, StatusCode::CONFLICT)
                    .await);
            }
            let staging = match instance::create_profile_staging(
                &runtime.instance.base_dir,
                &final_location.config_id,
            ) {
                Ok(path) => path,
                Err(error) => {
                    let message = format!("创建 profile 暂存目录失败：{error}");
                    return Err(failure
                        .respond(
                            &message,
                            SaveErrorDialog::Confirm,
                            StatusCode::INTERNAL_SERVER_ERROR,
                        )
                        .await);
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
    Ok((save_location, staging_guard, new_profile))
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
    trusted: bool,
    security_level: u8,
    session_token: &str,
) {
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
        .get_mut(session_token)
    {
        session.flash = Some(SettingsFlash::Saved);
    }
}

/// Validate and stage the shared plugins.toml update, holding its lock until
/// the caller commits.
pub(super) async fn stage_plugins_update(
    state: &AppState,
    runtime: &Arc<RuntimeSettings>,
    form: &HashMap<String, String>,
    formatter_paths_update: Option<BTreeMap<String, String>>,
    formatter_uploads: &BTreeMap<String, Vec<u8>>,
    failure: &SaveFailure<'_>,
) -> Result<Option<crate::plugin::PreparedPluginConfigUpdate>, Response> {
    let plugins_form = form_checkbox(form, "plugins_form");
    // Validate and stage the shared plugins.toml before any durable write.
    // The prepared update holds the file lock until commit, so another
    // instance cannot save between the revision check and this save.
    let prepared_plugins =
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
                            if form_checkbox(form, &field) {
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
                    for (command, bytes) in formatter_uploads {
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
                    return Err(failure
                        .respond(&message, SaveErrorDialog::Confirm, status)
                        .await);
                }
            }
        } else {
            None
        };
    Ok(prepared_plugins)
}

/// Startup snapshot plus profile baseline used to detect CLI overrides and
/// untouched auto ports during a save.
pub(super) struct SaveBaseline {
    has_profile: bool,
    explicit_before: std::collections::HashSet<String>,
    snapshot_before: RuntimeSnapshot,
    baseline_before: crate::settings::StoredSettings,
}

pub(super) fn load_save_baseline(runtime: &Arc<RuntimeSettings>) -> SaveBaseline {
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
    SaveBaseline {
        has_profile,
        explicit_before,
        snapshot_before,
        baseline_before,
    }
}

/// Trust/security values for the save, adopting the target root entry when the
/// root changed.
pub(super) async fn resolve_trust_from_form(
    form: &HashMap<String, String>,
    runtime: &Arc<RuntimeSettings>,
    stored: &crate::settings::StoredSettings,
    snapshot_before: &RuntimeSnapshot,
    failure: &SaveFailure<'_>,
) -> Result<(bool, u8, PathBuf), Response> {
    let security_level = match form.get("security_level") {
        Some(value) => match value.parse::<u8>() {
            Ok(level) if level <= 3 => level,
            _ => {
                return Err(failure
                    .respond(
                        "安全级别必须是 0–3 的整数",
                        SaveErrorDialog::Confirm,
                        StatusCode::BAD_REQUEST,
                    )
                    .await);
            }
        },
        None => runtime.snapshot.lock().unwrap().security_level,
    };
    let trusted = form_checkbox(form, "trusted");
    let new_root = PathBuf::from(stored.root.as_deref().unwrap_or_default());
    let (trusted, security_level) =
        saved_trust_values(trusted, security_level, snapshot_before, &new_root);
    Ok((trusted, security_level, new_root))
}

/// Finish a save-only submit: update the snapshot, keep the link, redirect.
pub(super) fn finish_save_only(
    runtime: &Arc<RuntimeSettings>,
    stored: &crate::settings::StoredSettings,
    new_root: PathBuf,
    trusted: bool,
    security_level: u8,
    session_token: &str,
    wants_json: bool,
) -> Response {
    apply_saved_snapshot(
        runtime,
        stored,
        new_root,
        trusted,
        security_level,
        session_token,
    );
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
    see_other("/settings?__mirador=settings")
}

/// Ask the instance to restart, revoke the link and redirect.
pub(super) async fn finish_restart(
    runtime: &Arc<RuntimeSettings>,
    original_link_path: &Path,
    wants_json: bool,
    failure: &SaveFailure<'_>,
) -> Response {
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
    explicit_before: &std::collections::HashSet<String>,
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
    // An untouched auto port keeps its "auto" meaning even though the form
    // showed the actual bound port; only a different number is an edit.
    preserve_auto_ports(
        &mut stored,
        snapshot_before,
        baseline_before,
        explicit_before,
        has_profile,
    );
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
    prepared_plugins: &mut Option<crate::plugin::PreparedPluginConfigUpdate>,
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
            drop(prepared_plugins.take());
            return Err(failure
                .respond(&message, SaveErrorDialog::Confirm, StatusCode::BAD_REQUEST)
                .await);
        }
    }
    Ok(())
}

/// Commit the staged profile directory and move the runtime identity to it.
pub(super) async fn commit_new_profile(
    runtime: &Arc<RuntimeSettings>,
    new_profile: Option<(instance::InstanceLocation, PathBuf)>,
    original_link_path: &Path,
    staging_guard: &mut ProfileStagingGuard,
    failure: &SaveFailure<'_>,
) -> Result<(), Response> {
    let Some((final_location, staging)) = new_profile else {
        return Ok(());
    };
    if let Err(error) =
        instance::commit_new_profile(&runtime.instance.base_dir, &final_location, &staging)
    {
        let message = error.to_string();
        if message.contains("profile 已存在") {
            return Err(failure
                .respond(&message, SaveErrorDialog::Profile, StatusCode::CONFLICT)
                .await);
        }
        let message = format!("保存 profile 失败：{message}");
        return Err(failure
            .respond(
                &message,
                SaveErrorDialog::Confirm,
                StatusCode::INTERNAL_SERVER_ERROR,
            )
            .await);
    }
    staging_guard.path = None;
    runtime.instance.set_profile_location(final_location);
    if let Err(error) = settings_link::move_link(original_link_path, &runtime.instance.link_path())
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
    Ok(())
}

/// Point staged TLS paths at the final profile directory.
pub(super) fn rewrite_staged_tls_paths(
    stored: &mut crate::settings::StoredSettings,
    new_profile: Option<&(instance::InstanceLocation, PathBuf)>,
) {
    if let Some((final_location, staging)) = new_profile {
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
}

/// Commit the prepared plugins.toml update.
pub(super) async fn commit_plugins_config(
    prepared_plugins: &mut Option<crate::plugin::PreparedPluginConfigUpdate>,
    failure: &SaveFailure<'_>,
) -> Result<(), Response> {
    if let Some(prepared) = prepared_plugins.take()
        && let Err(error) = prepared.commit()
    {
        let status = if error.contains("已被其他实例修改") {
            StatusCode::CONFLICT
        } else {
            StatusCode::INTERNAL_SERVER_ERROR
        };
        let message = format!("保存插件配置失败：{error}");
        return Err(failure
            .respond(&message, SaveErrorDialog::Confirm, status)
            .await);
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
            runtime.instance.code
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

/// Parse the optional formatter path edits.
pub(super) async fn formatter_paths_update(
    form: &HashMap<String, String>,
    failure: &SaveFailure<'_>,
) -> Result<Option<BTreeMap<String, String>>, Response> {
    if !form_checkbox(form, "format_paths_form") {
        return Ok(None);
    }
    match formatter_paths_from_form(form) {
        Ok(paths) => Ok(Some(paths)),
        Err(message) => Err(failure
            .respond(&message, SaveErrorDialog::Confirm, StatusCode::BAD_REQUEST)
            .await),
    }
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

async fn store_saved_settings(
    save_location: &instance::InstanceLocation,
    stored: &crate::settings::StoredSettings,
    has_profile: bool,
    form: &HashMap<String, String>,
    failure: &SaveFailure<'_>,
    prepared_plugins: &mut Option<crate::plugin::PreparedPluginConfigUpdate>,
) -> Result<(), Response> {
    let expected_revision = if has_profile {
        form.get("settings_revision").map(String::as_str)
    } else {
        None
    };
    if let Err(error) = crate::settings::save_stored_to_if_revision(
        &save_location.settings_path(),
        stored,
        expected_revision,
    ) {
        drop(prepared_plugins.take());
        let conflict = error.to_string().contains("已被其他实例修改");
        let status = if conflict {
            StatusCode::CONFLICT
        } else {
            StatusCode::INTERNAL_SERVER_ERROR
        };
        return Err(failure
            .respond(
                &format!("保存设置失败：{error}"),
                SaveErrorDialog::Confirm,
                status,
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
        formatter_uploads,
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
    let SaveBaseline { has_profile, explicit_before, snapshot_before, baseline_before } =
        load_save_baseline(&runtime);
    let mut stored = match parse_stored_form(
        &state,
        &form,
        &snapshot_before,
        &baseline_before,
        &explicit_before,
        has_profile,
        &failure,
    )
    .await
    {
        Ok(stored) => stored,
        Err(response) => return response,
    };
    let (save_location, mut staging_guard, mut new_profile) =
        match resolve_save_location(&runtime, &form, &failure).await {
            Ok(resolved) => resolved,
            Err(response) => return response,
        };
    let (trusted, security_level, new_root) =
        match resolve_trust_from_form(&form, &runtime, &stored, &snapshot_before, &failure).await {
            Ok(values) => values,
            Err(response) => return response,
        };
    let formatter_paths_update = match formatter_paths_update(&form, &failure).await {
        Ok(paths) => paths,
        Err(response) => return response,
    };
    let mut prepared_plugins = match stage_plugins_update(
        &state,
        &runtime,
        &form,
        formatter_paths_update,
        &formatter_uploads,
        &failure,
    )
    .await
    {
        Ok(prepared) => prepared,
        Err(response) => return response,
    };
    if let Err(response) = apply_tls_uploads(
        TlsUploads {
            form: &form,
            cert: cert_upload.as_deref(),
            key: key_upload.as_deref(),
        },
        &runtime,
        &save_location,
        &mut stored,
        &mut prepared_plugins,
        &failure,
    )
    .await
    {
        return response;
    }
    rewrite_staged_tls_paths(&mut stored, new_profile.as_ref());
    if let Err(response) = store_saved_settings(
        &save_location,
        &stored,
        has_profile,
        &form,
        &failure,
        &mut prepared_plugins,
    )
    .await
    {
        return response;
    }
    if let Err(error) = crate::trust::persist_values(&new_root, trusted, security_level) {
        eprintln!("warning: could not persist trust values: {error}");
    }
    if let Err(response) = commit_plugins_config(&mut prepared_plugins, &failure).await {
        return response;
    }
    if let Err(response) = commit_new_profile(
        &runtime,
        new_profile.take(),
        &original_link_path,
        &mut staging_guard,
        &failure,
    )
    .await
    {
        return response;
    }
    runtime.instance.clear_cli_overrides();
    let _ =
        instance::clear_runtime_cli_overrides(&runtime.instance.base_dir, &runtime.instance.code);
    if form.get("action").map(String::as_str) == Some("save") {
        return finish_save_only(
            &runtime,
            &stored,
            new_root,
            trusted,
            security_level,
            &session_token,
            wants_json,
        );
    }
    finish_restart(&runtime, &original_link_path, wants_json, &failure).await
}
