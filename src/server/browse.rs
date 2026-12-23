//! Directory listings and archive browsing: the directory page, virtual
//! archive paths and the archive container download entry.
//!
//! Moved out of `server.rs` as part of #173 (browse subdomain). Behaviour,
//! templates, routes and copy are unchanged.

use super::archive_unlock::{self, ArchiveAccess};
use super::*;
use zeroize::Zeroizing;

/// Trusted non-safe roots follow archive symlinks and in-archive hard links;
/// untrusted roots (and the defensive safe case) keep skipping them.
fn archive_link_policy(state: &AppState) -> archive::LinkPolicy {
    if state.trust.trusted && !state.safe {
        archive::LinkPolicy::Trusted
    } else {
        archive::LinkPolicy::Skip
    }
}

pub(super) async fn load_archive(
    state: &AppState,
    request: &ArchiveRequest,
    is_head: bool,
    mode: ServeMode,
    access: &mut ArchiveAccess,
) -> Result<Arc<Extracted>, Box<Response>> {
    // A password remembered by this browser session (or the one candidate
    // password from an unlock POST) is tried before asking again.
    if let Some(password) = access.password_for(&request.path) {
        match extract_archive_once(state, request, Some(password)).await {
            Ok(extracted) => return Ok(extracted),
            Err(ExtractFailure::PasswordRequired) => {}
            Err(ExtractFailure::Error(error))
                if error.kind == archive::ArchiveErrorKind::BadPassword =>
            {
                // The archive changed (or its password was rotated) after the
                // session grant: drop the stale session and ask again from the
                // outermost layer instead of showing a dead-end error page.
                access.revoke();
            }
            Err(ExtractFailure::Error(error)) => {
                access.last_error = Some(error.clone());
                return Err(Box::new(
                    archive_error_response(state, mode, &error, is_head).await,
                ));
            }
        }
    }
    // Plain archives stay zero-touch: no password is needed or remembered.
    match extract_archive_once(state, request, None).await {
        Ok(extracted) => return Ok(extracted),
        Err(ExtractFailure::Error(error)) => {
            access.last_error = Some(error.clone());
            return Err(Box::new(
                archive_error_response(state, mode, &error, is_head).await,
            ));
        }
        Err(ExtractFailure::PasswordRequired) => {}
    }
    // One unlock POST carries one candidate password; it is used for the
    // first layer that still needs one. A later encrypted layer is asked
    // separately on the next round.
    if let Some(candidate) = access.take_candidate() {
        match extract_archive_once(state, request, Some(candidate.clone())).await {
            Ok(extracted) => {
                access.grant(&request.path, &candidate);
                return Ok(extracted);
            }
            Err(ExtractFailure::PasswordRequired) => {}
            Err(ExtractFailure::Error(error)) => {
                access.last_error = Some(error.clone());
                if error.kind == archive::ArchiveErrorKind::BadPassword {
                    access.pending = Some(access.prompt_for(request));
                    access.bad_password = Some(error.clone());
                }
                return Err(Box::new(
                    archive_error_response(state, mode, &error, is_head).await,
                ));
            }
        }
    }
    if mode == ServeMode::Static {
        if access.denied_grants() {
            access.revoke();
        }
        return Err(Box::new(plain_error(
            StatusCode::FORBIDDEN,
            "加密压缩包需要在主页面输入密码后预览",
            is_head,
        )));
    }
    // Fresh entry/refresh: drop the grants so the outermost layer is asked
    // again. In-archive link navigation (and the request right after an
    // unlock) keeps the session and only asks for still-locked layers.
    if access.denied_grants() {
        access.revoke();
    }
    access.pending = Some(access.prompt_for(request));
    Err(Box::new(
        archive_unlock::unlock_page(state, access, None, is_head).await,
    ))
}

enum ExtractFailure {
    PasswordRequired,
    Error(archive::ArchiveError),
}

async fn extract_archive_once(
    state: &AppState,
    request: &ArchiveRequest,
    password: Option<Zeroizing<String>>,
) -> Result<Arc<Extracted>, ExtractFailure> {
    let store = state.archives.clone();
    let request = request.clone();
    let links = archive_link_policy(state);
    match tokio::task::spawn_blocking(move || {
        store.get_with_access(&request, links, password.as_ref().map(|p| p.as_str()))
    })
    .await
    {
        Ok(Ok(extracted)) => Ok(extracted),
        Ok(Err(error)) => match error.kind {
            archive::ArchiveErrorKind::PasswordRequired => Err(ExtractFailure::PasswordRequired),
            _ => Err(ExtractFailure::Error(error)),
        },
        Err(_) => Err(ExtractFailure::Error(archive::ArchiveError::new(
            "压缩包解压失败",
        ))),
    }
}

async fn archive_error_response(
    state: &AppState,
    mode: ServeMode,
    error: &archive::ArchiveError,
    is_head: bool,
) -> Response {
    let status = if error.is_too_large() {
        StatusCode::PAYLOAD_TOO_LARGE
    } else {
        StatusCode::BAD_REQUEST
    };
    mode_error(
        state,
        mode,
        status,
        &format!("压缩包无法预览：{}", error.message),
        is_head,
    )
    .await
}

/// Where a walked virtual path ended up.
enum WalkKind {
    Dir,
    File,
    /// An archive that is allowed to be entered by the depth limit, but was
    /// requested as a file (`/a.zip/b.zip` without a trailing slash, a
    /// container download, or the static HTML origin).
    Container {
        size: u64,
    },
}

pub(super) struct ArchiveWalk {
    /// Outermost-to-innermost extractions. Keeping every `Arc` alive for the
    /// duration of the request prevents cache eviction from deleting a parent
    /// tree while a nested entry is still being served.
    layers: Vec<Arc<Extracted>>,
    /// Virtual URL prefix of the innermost archive (`outer.zip/inner.zip`).
    archive_rel: String,
    /// Real path in the innermost extraction cache.
    path: PathBuf,
    /// Virtual rel of the target (`outer.zip/inner.zip/docs/a.md`).
    rel: String,
    kind: WalkKind,
}

struct ArchiveView {
    download_href: String,
    skipped: archive::SkippedEntries,
    /// Links materialized in the extraction cache under Trust mode.
    followed: archive::FollowedLinks,
    /// How many archive layers the current virtual directory sits inside
    /// (outermost = 1). Used to show the depth-limit notice.
    depth: usize,
}

fn archive_view_for(archive_rel: &str, layers: &[Arc<Extracted>]) -> ArchiveView {
    let skipped = layers
        .iter()
        .fold(archive::SkippedEntries::default(), |acc, layer| {
            acc.merged(layer.skipped)
        });
    let followed = layers
        .iter()
        .fold(archive::FollowedLinks::default(), |acc, layer| {
            acc.merged(layer.followed)
        });
    ArchiveView {
        download_href: format!("/{}?download=1", encode_path(archive_rel)),
        skipped,
        followed,
        depth: layers.len(),
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn handle_archive(
    state: &AppState,
    request: &ArchiveRequest,
    raw_path: &str,
    uri: &Uri,
    query: &HashMap<String, String>,
    headers: &HeaderMap,
    is_head: bool,
    mode: ServeMode,
) -> Response {
    let mut access = ArchiveAccess::from_request(state, headers, raw_path, uri.query());
    access.set_outer_archive(&request.archive_rel);
    archive_unlock::apply_entry_gate(&mut access, headers, mode);
    let mut response = handle_archive_with_access(
        state,
        request,
        raw_path,
        uri,
        query,
        headers,
        is_head,
        mode,
        &mut access,
    )
    .await;
    access.apply_cookie(&mut response);
    response
}

#[allow(clippy::too_many_arguments)]
async fn handle_archive_with_access(
    state: &AppState,
    request: &ArchiveRequest,
    raw_path: &str,
    uri: &Uri,
    query: &HashMap<String, String>,
    headers: &HeaderMap,
    is_head: bool,
    mode: ServeMode,
    access: &mut ArchiveAccess,
) -> Response {
    let explicit_download = query.get("download").is_some_and(|value| value == "1");
    let entry = request.entry_rel.trim_matches('/');
    if entry.is_empty() {
        return handle_archive_root(state, request, raw_path, uri, query, is_head, mode, access)
            .await;
    }

    let outer = match load_archive(state, request, is_head, mode, access).await {
        Ok(extracted) => extracted,
        Err(response) => return *response,
    };
    let walk = match walk_archive(
        state, request, outer, raw_path, query, is_head, mode, access,
    )
    .await
    {
        Ok(walk) => walk,
        Err(response) => return response,
    };
    match walk.kind {
        WalkKind::Container { size } => {
            if mode == ServeMode::Static {
                // The static origin mirrors the container as a normal file. A
                // trailing slash still names the archive directory, so 404 it.
                if decoded_path_ends_with_slash(raw_path) {
                    return plain_error(StatusCode::NOT_FOUND, "Not Found", is_head);
                }
                let info = classify(&walk.path).await;
                return serve_file(state, &walk.path, &info, size, false, is_head).await;
            }
            if explicit_download {
                let info = classify(&walk.path).await;
                return serve_file(state, &walk.path, &info, size, true, is_head).await;
            }
            let location = directory_redirect_location(&walk.rel, uri.query());
            redirect(&location)
        }
        WalkKind::Dir => {
            serve_archive_directory(state, &walk, raw_path, uri, query, is_head, mode).await
        }
        WalkKind::File => {
            let (size, mtime) = match tokio::fs::metadata(&walk.path).await {
                Ok(metadata) => (
                    metadata.len(),
                    metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH),
                ),
                Err(_) => {
                    return mode_error(
                        state,
                        mode,
                        StatusCode::NOT_FOUND,
                        "压缩包中没有这个条目",
                        is_head,
                    )
                    .await;
                }
            };
            handle_file(
                state,
                &walk.path,
                &walk.rel,
                size,
                mtime,
                headers,
                uri,
                query,
                is_head,
                mode,
                Some(access),
            )
            .await
        }
    }
}

/// `/a.zip` - a real archive container (never a nested layer).
#[allow(clippy::too_many_arguments)]
async fn handle_archive_root(
    state: &AppState,
    request: &ArchiveRequest,
    raw_path: &str,
    uri: &Uri,
    query: &HashMap<String, String>,
    is_head: bool,
    mode: ServeMode,
    access: &mut ArchiveAccess,
) -> Response {
    if mode == ServeMode::Static {
        // The static origin mirrors the container as a normal file. A
        // trailing slash still names the archive directory, so 404 it.
        if raw_path.ends_with('/') {
            return plain_error(StatusCode::NOT_FOUND, "Not Found", is_head);
        }
        let info = classify(&request.path).await;
        return serve_file(state, &request.path, &info, request.size, false, is_head).await;
    }
    if query.get("download").is_some_and(|value| value == "1") {
        let info = classify(&request.path).await;
        return serve_file(state, &request.path, &info, request.size, true, is_head).await;
    }
    if !raw_path.ends_with('/') {
        let location = directory_redirect_location(&request.archive_rel, uri.query());
        return redirect(&location);
    }
    let extracted = match load_archive(state, request, is_head, mode, access).await {
        Ok(extracted) => extracted,
        Err(response) => return *response,
    };
    if query.get("download").is_some_and(|value| value == "zip") {
        return directory_zip(state, &extracted.root, &request.archive_rel, query, is_head).await;
    }
    let layers = [extracted.clone()];
    let view = archive_view_for(&request.archive_rel, &layers);
    list_dir_with(
        state,
        &extracted.root,
        &request.archive_rel,
        is_head,
        Some(&view),
    )
    .await
}

/// Bad-walk outcomes share one mode-aware error page.
#[derive(Clone, Copy)]
enum WalkFault {
    BadPath,
    NotFound,
    Forbidden,
}

impl WalkFault {
    fn status(self) -> StatusCode {
        match self {
            Self::BadPath => StatusCode::BAD_REQUEST,
            Self::NotFound => StatusCode::NOT_FOUND,
            Self::Forbidden => StatusCode::FORBIDDEN,
        }
    }

    fn message(self) -> &'static str {
        match self {
            Self::BadPath => "压缩包路径不正确",
            Self::NotFound => "压缩包中没有这个条目",
            Self::Forbidden => "无法打开这个地址",
        }
    }
}

async fn walk_fault(
    state: &AppState,
    mode: ServeMode,
    fault: WalkFault,
    is_head: bool,
) -> Response {
    mode_error(state, mode, fault.status(), fault.message(), is_head).await
}

/// Walk the segments after the outermost archive one layer at a time. An
/// archive file becomes the next layer only while `layers.len() < max_depth`;
/// at the limit (and for non-archive files) it is an ordinary entry, so a
/// deeper path through it is a plain 404. Extraction is lazy: no inner
/// archive is touched until its own path segment is requested.
#[allow(clippy::too_many_arguments)]
pub(super) async fn walk_archive(
    state: &AppState,
    request: &ArchiveRequest,
    outer: Arc<Extracted>,
    raw_path: &str,
    query: &HashMap<String, String>,
    is_head: bool,
    mode: ServeMode,
    access: &mut ArchiveAccess,
) -> Result<ArchiveWalk, Response> {
    let entry = request.entry_rel.trim_matches('/');
    let entry_path = match archive::safe_entry_path(entry) {
        Ok(path) => path,
        Err(_) => {
            return Err(walk_fault(state, mode, WalkFault::BadPath, is_head).await);
        }
    };
    let components: Vec<String> = entry_path
        .components()
        .map(|part| part.as_os_str().to_string_lossy().into_owned())
        .collect();
    let explicit_download = query.get("download").is_some_and(|value| value == "1");
    let trailing_slash = decoded_path_ends_with_slash(raw_path);
    let max_depth = state.archive_max_depth as usize;
    // Trusted roots may follow a symlink out of the extraction cache to any
    // host path. Untrusted roots never materialize links, so the containment
    // check below stays the hard boundary for them.
    let follows_links = archive_link_policy(state) == archive::LinkPolicy::Trusted;
    let mut layers = vec![outer];
    let mut archive_rel = request.archive_rel.clone();
    let mut current_root = layers[0].root.clone();
    let mut inside = PathBuf::new();
    let mut index = 0usize;

    loop {
        if index >= components.len() {
            // The target is the root directory of the innermost archive.
            return Ok(ArchiveWalk {
                layers,
                archive_rel: archive_rel.clone(),
                path: current_root,
                rel: archive_rel,
                kind: WalkKind::Dir,
            });
        }
        inside.push(&components[index]);
        let target = current_root.join(&inside);
        let canonical = match tokio::fs::canonicalize(&target).await {
            Ok(path) => path,
            Err(_) => {
                return Err(walk_fault(state, mode, WalkFault::NotFound, is_head).await);
            }
        };
        if !follows_links && !canonical.starts_with(&current_root) {
            return Err(walk_fault(state, mode, WalkFault::Forbidden, is_head).await);
        }
        let metadata = match tokio::fs::metadata(&canonical).await {
            Ok(metadata) => metadata,
            Err(_) => {
                return Err(walk_fault(state, mode, WalkFault::NotFound, is_head).await);
            }
        };
        let inner_rel = format!(
            "{}/{}",
            archive_rel,
            inside.to_string_lossy().replace('\\', "/")
        );
        let last = index + 1 == components.len();
        if metadata.is_dir() {
            if last {
                return Ok(ArchiveWalk {
                    layers,
                    archive_rel,
                    path: canonical,
                    rel: inner_rel,
                    kind: WalkKind::Dir,
                });
            }
            index += 1;
            continue;
        }
        if !metadata.is_file() {
            return Err(walk_fault(state, mode, WalkFault::NotFound, is_head).await);
        }
        let size = metadata.len();
        let mtime = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        if let Some(kind) = archive::ArchiveKind::detect(&canonical)
            && layers.len() < max_depth
        {
            if last && (explicit_download || mode == ServeMode::Static || !trailing_slash) {
                return Ok(ArchiveWalk {
                    layers,
                    archive_rel: inner_rel.clone(),
                    path: canonical,
                    rel: inner_rel,
                    kind: WalkKind::Container { size },
                });
            }
            let next = ArchiveRequest {
                path: canonical,
                archive_rel: inner_rel.clone(),
                entry_rel: String::new(),
                kind,
                size,
                mtime,
            };
            let extracted = match load_archive(state, &next, is_head, mode, access).await {
                Ok(extracted) => extracted,
                Err(response) => return Err(*response),
            };
            current_root = extracted.root.clone();
            layers.push(extracted);
            archive_rel = inner_rel;
            inside = PathBuf::new();
            index += 1;
            continue;
        }
        // An archive past the depth limit, or an ordinary file. Nothing can
        // live below a file, and a file URL must not carry a trailing slash.
        if !last || trailing_slash {
            return Err(walk_fault(state, mode, WalkFault::NotFound, is_head).await);
        }
        return Ok(ArchiveWalk {
            layers,
            archive_rel,
            path: canonical,
            rel: inner_rel,
            kind: WalkKind::File,
        });
    }
}

async fn serve_archive_directory(
    state: &AppState,
    walk: &ArchiveWalk,
    raw_path: &str,
    uri: &Uri,
    query: &HashMap<String, String>,
    is_head: bool,
    mode: ServeMode,
) -> Response {
    if mode == ServeMode::Static {
        return plain_error(StatusCode::NOT_FOUND, "Not Found", is_head);
    }
    if !raw_path.ends_with('/') {
        let location = directory_redirect_location(&walk.rel, uri.query());
        return redirect(&location);
    }
    if query.get("download").is_some_and(|value| value == "zip") {
        return directory_zip(state, &walk.path, &walk.rel, query, is_head).await;
    }
    let view = archive_view_for(&walk.archive_rel, &walk.layers);
    list_dir_with(state, &walk.path, &walk.rel, is_head, Some(&view)).await
}

fn archive_notice_html(view: &ArchiveView, links: archive::LinkPolicy) -> String {
    let mut html = String::new();
    if let Some(text) = view.skipped.notice_for(links) {
        html.push_str(&format!(
            "<div class=\"archive-notice\" role=\"status\">{icon}<p>{text}</p></div>",
            icon = icon("info"),
            text = escape_html(&text)
        ));
    }
    // Trusted archives that materialized links spell out the security cost
    // instead of looking like a sandboxed preview.
    if let Some(text) = view.followed.notice() {
        html.push_str(&format!(
            "<div class=\"archive-notice archive-link-notice\" role=\"status\">{icon}<p>{text}</p></div>",
            icon = icon("info"),
            text = escape_html(&text)
        ));
    }
    html
}

/// Shown on the deepest allowed archive directory when it still contains
/// archive files: those are ordinary downloads (a deeper path through them is
/// a plain 404), and the notice makes the limit explicit to the reader.
fn archive_depth_notice_html(max_depth: u32) -> String {
    format!(
        "<div class=\"archive-notice archive-depth-notice\" role=\"status\">{icon}<p>\
         当前已处于允许的最深嵌套层（{max_depth} 层）：此目录中的压缩包按普通文件提供下载，不再展开。</p></div>",
        icon = icon("info"),
    )
}

/// Parent directory URL for an empty-state action. `None` at the site root so
/// the root page never renders a link to itself.
fn directory_parent_href(rel: &str) -> Option<String> {
    let rel = rel.trim_matches('/');
    if rel.is_empty() {
        return None;
    }
    let parent = rel.rsplit_once('/').map(|(parent, _)| parent).unwrap_or("");
    Some(if parent.is_empty() {
        "/".to_string()
    } else {
        format!("/{}/", encode_path(parent))
    })
}

fn empty_state_html(rel: &str, filtered: usize, safe: bool) -> String {
    let filtered_out = filtered > 0;
    let kind = if filtered_out { "filtered" } else { "empty" };
    let root = rel.trim_matches('/').is_empty();
    let parent_href = directory_parent_href(rel);
    // Five mutually exclusive presentations: true-empty root / shallow / deep,
    // and filtered / safe. Root is an extra attribute so a filtered root keeps
    // its "no parent link" guarantee without a sixth state.
    let state = if filtered_out {
        if safe { "safe" } else { "filtered" }
    } else if root {
        "root"
    } else if parent_href.as_deref() == Some("/") {
        "shallow"
    } else {
        "deep"
    };
    // Formal, concise product copy: no colloquial phrasing and no internal
    // filtering details (hidden directory names, skip rules, allow-lists).
    let (title, description) = match state {
        "filtered" => ("目录内容未显示", "该目录中暂无可显示的内容。"),
        "safe" => (
            "安全模式已隐藏部分内容",
            "当前仅显示安全模式允许访问的内容。",
        ),
        "root" => (
            "根目录为空",
            "根目录中暂无文件或子目录，添加文件或文件夹后刷新页面即可查看。",
        ),
        _ => ("此目录为空", "该目录中暂无文件或子目录。"),
    };
    let chip = if filtered_out {
        let (safe_class, icon_name, label) = if safe {
            (
                " is-safe",
                "lock",
                format!("安全模式 · {filtered} 项未显示"),
            )
        } else {
            ("", "info", format!("{filtered} 项未显示"))
        };
        format!(
            "<div class=\"empty-chip-row\"><span class=\"empty-chip{safe_class}\">\
             {icon}<span>{label}</span></span></div>",
            icon = icon(icon_name)
        )
    } else {
        String::new()
    };
    let mut actions = String::new();
    if let Some(href) = parent_href.as_deref() {
        actions.push_str(&format!(
            "<a class=\"action primary\" href=\"{href}\" data-empty-action=\"parent\">\
             {icon}<span>返回上一级</span></a>",
            href = escape_html(href),
            icon = icon("arrow-left")
        ));
        if href != "/" {
            actions.push_str(&format!(
                "<a class=\"action\" href=\"/\" data-empty-action=\"home\">\
                 {icon}<span>返回首页</span></a>",
                icon = icon("home")
            ));
        }
    }
    let actions_html = if actions.is_empty() {
        String::new()
    } else {
        format!("<div class=\"page-actions\">{actions}</div>")
    };
    let root_attr = if root { " data-empty-root=\"1\"" } else { "" };
    format!(
        "<section class=\"empty-state empty-a\" data-empty-kind=\"{kind}\" \
         data-empty-filtered=\"{filtered}\" data-empty-state=\"{state}\"{root_attr} \
         aria-labelledby=\"empty-title\">\
         <div class=\"empty-icon\" aria-hidden=\"true\">{folder}</div>{chip}\
         <h1 id=\"empty-title\">{title}</h1><p class=\"empty-desc\">{description}</p>{actions_html}</section>",
        folder = icon("folder")
    )
}

/// Directory island body: rows when present, otherwise the direction A empty
/// state. `content-card--empty` lets the shell center the state vertically on
/// desktop while keeping an archive island head at the top.
fn dir_content_html(
    island_head: Option<&str>,
    notice: &str,
    rows: &str,
    rel: &str,
    filtered: usize,
    safe: bool,
) -> String {
    let empty = rows.is_empty();
    let sections = if empty {
        empty_state_html(rel, filtered, safe)
    } else {
        format!("<div class=\"dir-list\">{DIR_HEAD_HTML}{rows}</div>")
    };
    let card_class = if empty {
        "content-card content-card--empty"
    } else {
        "content-card"
    };
    format!(
        "<div class=\"{card_class}\">{island_head}{notice}{sections}</div>",
        island_head = island_head.unwrap_or_default(),
    )
}

const DIR_HEAD_HTML: &str = "<div class=\"dir-head\" role=\"row\">\
     <span class=\"head-icon\" aria-hidden=\"true\"></span>\
     <span class=\"head-col head-name\" role=\"columnheader\" aria-sort=\"none\">\
     <button class=\"dir-sort\" type=\"button\" data-sort=\"name\" title=\"按名称排序\" disabled>\
     名称<span class=\"sort-mark\" aria-hidden=\"true\"></span></button></span>\
     <span class=\"head-col head-size\" role=\"columnheader\" aria-sort=\"none\">\
     <button class=\"dir-sort\" type=\"button\" data-sort=\"size\" title=\"按大小排序\" disabled>\
     大小<span class=\"sort-mark\" aria-hidden=\"true\"></span></button></span>\
     <span class=\"head-col head-time\" role=\"columnheader\" aria-sort=\"none\">\
     <button class=\"dir-sort\" type=\"button\" data-sort=\"time\" title=\"按修改时间排序\" disabled>\
     修改时间<span class=\"sort-mark\" aria-hidden=\"true\"></span></button></span>\
     <span class=\"head-col head-actions\" role=\"columnheader\">操作</span>\
     </div>";

fn mtime_parts(metadata: &std::fs::Metadata) -> (u64, String) {
    let mtime = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
    let mtime_secs = mtime
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0);
    (mtime_secs, format_mtime(mtime))
}

fn dir_row_html(rel: &str, name: &str, metadata: &std::fs::Metadata, can_zip: bool) -> String {
    let href_raw = join_href(rel, name, true);
    let href = escape_html(&href_raw);
    let (mtime_secs, time_label) = mtime_parts(metadata);
    let zip_link = if can_zip {
        format!(
            "<a class=\"dl zip\" href=\"{href}?download=zip\" \
             aria-label=\"打包下载 {name}\" data-tip=\"下载\" data-zip=\"1\">{download}\
             <span class=\"dl-label\">下载</span></a>",
            name = escape_html(name),
            download = icon("download")
        )
    } else {
        String::new()
    };
    format!(
        "<div class=\"dir-row\" data-kind=\"dir\" data-name=\"{name}\" data-mtime=\"{mtime_secs}\">\
         <span class=\"file-icon folder\">{icon}</span>\
         <a class=\"nm\" href=\"{href}\" title=\"{name}\">{name}</a>\
         <span class=\"meta-size\">—</span>\
         <span class=\"meta-time\">{time_label}</span>\
         <span class=\"row-actions\">{zip_link}</span></div>",
        icon = icon("folder"),
        name = escape_html(name),
        time_label = time_label,
        zip_link = zip_link
    )
}

fn file_row_html(state: &AppState, rel: &str, name: &str, metadata: &std::fs::Metadata) -> String {
    let href_raw = join_href(rel, name, false);
    let href = escape_html(&href_raw);
    let (mtime_secs, time_label) = mtime_parts(metadata);
    let size_bytes = metadata.len();
    let size_label = format_size(size_bytes);
    let html = html_plugin::is_html_path(Path::new(name));
    let source_link = if html && !state.safe && state.plugins.action(ActionKind::HtmlSource) {
        format!(
            "<a class=\"dl\" href=\"{href}?raw=1\" title=\"查看 {name} 源码\" \
             aria-label=\"查看 {name} 源码\">{code}<span class=\"dl-label\">源码</span></a>",
            name = escape_html(name),
            code = icon("code")
        )
    } else {
        String::new()
    };
    let media = if state.plugins.preview(PreviewKind::Media) {
        media_plugin::media_kind(Path::new(name))
    } else {
        None
    };
    let media_attrs = media
        .map(|kind| {
            format!(
                " data-media=\"{kind}\" data-media-src=\"{src}\" data-media-name=\"{label}\"",
                kind = kind,
                src = escape_html(&href_raw),
                label = escape_html(name),
            )
        })
        .unwrap_or_default();
    let file_icon = match file_icons::file_icon_for(name) {
        Some((_, svg)) => format!("<span class=\"file-icon\">{svg}</span>"),
        None => format!("<span class=\"file-icon\">{}</span>", icon("file")),
    };
    format!(
        "<div class=\"dir-row\" data-file=\"{file}\" data-kind=\"file\" \
         data-size=\"{size_bytes}\" data-mtime=\"{mtime_secs}\"{media_attrs}>\
         {file_icon}\
         <a class=\"nm\" href=\"{href}\" title=\"{name}\">{name}</a>\
         <span class=\"meta-size\">{size}</span>\
         <span class=\"meta-time\">{time}</span>\
         <span class=\"row-actions\">{source_link}\
         <a class=\"dl\" href=\"{href}?download=1\" data-tip=\"下载\" \
         aria-label=\"下载 {name}\">{download}<span class=\"dl-label\">下载</span></a>\
         <span class=\"row-more more-menu\" hidden><button class=\"dl more-btn\" type=\"button\" \
         aria-label=\"更多操作\" data-tip=\"更多\">{more}</button>\
         <div class=\"more-panel\" hidden><div class=\"page-actions\"></div></div></span>\
         </span></div>",
        file = escape_html(name),
        size_bytes = size_bytes,
        mtime_secs = mtime_secs,
        media_attrs = media_attrs,
        file_icon = file_icon,
        name = escape_html(name),
        size = size_label,
        time = time_label,
        source_link = source_link,
        download = icon("download"),
        more = icon("more")
    )
}

pub(super) async fn list_dir(state: &AppState, path: &Path, rel: &str, is_head: bool) -> Response {
    list_dir_with(state, path, rel, is_head, None).await
}

async fn list_dir_with(
    state: &AppState,
    path: &Path,
    rel: &str,
    is_head: bool,
    archive: Option<&ArchiveView>,
) -> Response {
    // Directory requests arrive with a trailing slash; normalize it so hrefs
    // do not become `/sub//c.md` and the parent of `/sub/` is `/`, not `/sub/`.
    let rel = rel.trim_end_matches('/');
    let mut dir = match tokio::fs::read_dir(path).await {
        Ok(dir) => dir,
        Err(error) => {
            eprintln!("list_dir: 无法读取目录 {}: {error}", path.display());
            return error_page(
                state,
                StatusCode::FORBIDDEN,
                "目录加载失败，请稍后重试",
                is_head,
            )
            .await;
        }
    };
    // Trusted archive links are materialized as real symlinks, so directory
    // entries must be stat'ed through the link to show a directory row and the
    // right size (untrusted archives never contain links). Real directories
    // keep the existing non-following metadata behaviour.
    let follow_archive_links =
        archive.is_some() && archive_link_policy(state) == archive::LinkPolicy::Trusted;
    let mut entries = Vec::new();
    let mut filtered = 0usize;
    loop {
        let entry = match dir.next_entry().await {
            Ok(Some(entry)) => entry,
            Ok(None) => break,
            Err(error) => {
                eprintln!("list_dir: 目录迭代失败 {}: {error}", path.display());
                break;
            }
        };
        let name = entry.file_name().to_string_lossy().to_string();
        if name == ".DS_Store" {
            continue;
        }
        let metadata = match if follow_archive_links {
            tokio::fs::metadata(entry.path()).await
        } else {
            entry.metadata().await
        } {
            Ok(meta) => meta,
            Err(error) => {
                eprintln!("list_dir: 无法读取条目 {}: {error}", entry.path().display());
                filtered += 1;
                continue;
            }
        };
        let is_dir = metadata.is_dir();
        if is_dir && (name.starts_with('.') || SKIP_DIRS.contains(&name.as_str())) {
            filtered += 1;
            continue;
        }
        if !is_dir && state.safe && !allowed_in_safe_mode(&entry.path()) {
            filtered += 1;
            continue;
        }
        entries.push((is_dir, name, metadata));
    }
    entries.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| a.1.to_lowercase().cmp(&b.1.to_lowercase()))
    });

    // Folder zips would bypass the untrusted-file interstitial and --safe
    // filtering, so both modes keep the action off the page and the route shut.
    // Archive virtual directories use the same zipped-subtree route; the
    // caller has already canonicalized the target inside the extraction cache.
    let can_zip = state.trust.trusted && !state.safe;
    // At the deepest allowed layer any archive file in this directory is an
    // ordinary download, not a container. Detect that before draining entries
    // into rows so the page can explain the limit.
    let archive_at_limit = archive
        .is_some_and(|view| view.depth >= state.archive_max_depth as usize)
        && entries.iter().any(|(is_dir, name, _)| {
            !*is_dir && archive::ArchiveKind::detect(Path::new(name)).is_some()
        });
    let mut rows = String::new();
    for (is_dir, name, metadata) in &entries {
        if *is_dir {
            rows.push_str(&dir_row_html(rel, name, metadata, can_zip));
        } else {
            rows.push_str(&file_row_html(state, rel, name, metadata));
        }
    }
    let dir_name = if rel.is_empty() {
        root_name(state)
    } else {
        rel.rsplit('/').next().unwrap_or(rel).to_string()
    };
    let crumbs = page_crumbs(state, rel, PageKind::Dir);
    let gap_crumb = gap_crumb_html(&crumbs);
    // The archive download is the only directory-level action; it sits on the
    // left of the main island head like every other file action.
    let island_head = archive.as_ref().and_then(|view| {
        island_head_html(
            &[
                PageAction::link(view.download_href.clone(), "下载压缩包", "download")
                    .aria("下载压缩包"),
            ],
            &[],
            false,
            false,
        )
    });
    let links = archive_link_policy(state);
    let mut notice = archive
        .map(|view| archive_notice_html(view, links))
        .unwrap_or_default();
    if archive_at_limit {
        notice.push_str(&archive_depth_notice_html(state.archive_max_depth));
    }
    let body = dir_content_html(
        island_head.as_deref(),
        &notice,
        &rows,
        rel,
        filtered,
        state.safe,
    );
    html_page(
        state,
        StatusCode::OK,
        Page {
            title: dir_name,
            rel: rel.to_string(),
            query: String::new(),
            kind: PageKind::Dir,
            body,
            topbar_title: None,
            gap_crumb,
            island_head,
        },
        is_head,
    )
    .await
}
