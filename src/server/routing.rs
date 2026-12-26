use super::*;

pub(super) async fn handle(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    handle_inner(state, method, uri, headers, query, ServeMode::Preview).await
}

pub(super) async fn handle_static(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    handle_inner(state, method, uri, headers, query, ServeMode::Static).await
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn handle_inner(
    state: AppState,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    query: HashMap<String, String>,
    mode: ServeMode,
) -> Response {
    if method != Method::GET && method != Method::HEAD {
        return mode_error(
            &state,
            mode,
            StatusCode::METHOD_NOT_ALLOWED,
            "这个操作暂时不支持",
            false,
        )
        .await;
    }
    let is_head = method == Method::HEAD;

    let raw_path = uri.path();
    let decoded = match percent_decode_str(raw_path).decode_utf8() {
        Ok(value) => value,
        Err(_) => {
            return mode_error(
                &state,
                mode,
                StatusCode::BAD_REQUEST,
                "地址格式不正确",
                is_head,
            )
            .await;
        }
    };
    let rel = decoded.trim_start_matches('/');
    if rel.contains('\0') || rel.contains('\\') {
        return mode_error(
            &state,
            mode,
            StatusCode::BAD_REQUEST,
            "地址格式不正确",
            is_head,
        )
        .await;
    }

    if !state.safe
        && state.plugins.preview(PreviewKind::Archive)
        && let Some(request) = archive::detect(&state.root, rel).await
    {
        return handle_archive(
            &state, &request, raw_path, &uri, &query, &headers, is_head, mode,
        )
        .await;
    }

    let target = match resolve_path(&state.root, rel).await {
        Ok(path) => path,
        Err(status) => {
            let message = if status == StatusCode::FORBIDDEN {
                "无法打开这个地址"
            } else {
                "这个文件不存在，或已被移动"
            };
            return mode_error(&state, mode, status, message, is_head).await;
        }
    };

    let metadata = match tokio::fs::metadata(&target).await {
        Ok(meta) => meta,
        Err(_) => {
            return mode_error(
                &state,
                mode,
                StatusCode::NOT_FOUND,
                "这个文件不存在，或已被移动",
                is_head,
            )
            .await;
        }
    };

    if metadata.is_dir() {
        // The static HTML origin mirrors files only. Directory browsing stays
        // on the main origin, so the two origins cannot drift into two UIs.
        if mode == ServeMode::Static {
            return plain_error(StatusCode::NOT_FOUND, "Not Found", is_head);
        }
        if !raw_path.ends_with('/') {
            let location = directory_redirect_location(rel, uri.query());
            return redirect(&location);
        }
        if query.get("download").is_some_and(|value| value == "zip") {
            return directory_zip(&state, &target, rel, &query, is_head).await;
        }
        return list_dir(&state, &target, rel, is_head).await;
    }

    if !metadata.is_file() {
        return mode_error(
            &state,
            mode,
            StatusCode::NOT_FOUND,
            "这个文件无法预览",
            is_head,
        )
        .await;
    }

    // A file path ending in `/` (literal or encoded `%2f`) names a collection,
    // not the file. Python's static server and our archive entries both 404 it.
    if decoded.ends_with('/') {
        return mode_error(
            &state,
            mode,
            StatusCode::NOT_FOUND,
            "这个文件不存在，或已被移动",
            is_head,
        )
        .await;
    }

    if state.safe && !allowed_in_safe_mode(&target) {
        return mode_error(
            &state,
            mode,
            StatusCode::NOT_FOUND,
            "这个文件不存在，或已被移动",
            is_head,
        )
        .await;
    }

    return handle_file(
        &state,
        &target,
        rel,
        metadata.len(),
        metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH),
        &headers,
        &uri,
        &query,
        is_head,
        mode,
        None,
    )
    .await;
}

/// Everything the per-file dispatch needs, bundled to keep helper signatures
/// small.
struct FileRequest<'a> {
    state: &'a AppState,
    path: &'a Path,
    rel: &'a str,
    info: FileInfo,
    size: u64,
    mtime: SystemTime,
    headers: &'a HeaderMap,
    uri: &'a Uri,
    query: &'a HashMap<String, String>,
    is_head: bool,
    mode: ServeMode,
    archive_access: Option<&'a archive_unlock::ArchiveAccess>,
}

impl FileRequest<'_> {
    async fn not_found(&self) -> Response {
        mode_error(
            self.state,
            self.mode,
            StatusCode::NOT_FOUND,
            "这个文件不存在，或已被移动",
            self.is_head,
        )
        .await
    }
}

/// `?__mirador=export` / `offline` entry points; `None` for every other file
/// request so the normal preview pipeline continues.
async fn handle_special_queries(req: &FileRequest<'_>) -> Option<Response> {
    let marker = req.query.get("__mirador")?;
    let markdown_enabled = req.state.plugins.preview(PreviewKind::Markdown);
    match marker.as_str() {
        "export" => Some(
            if req.state.plugins.action(ActionKind::Export)
                && markdown_enabled
                && req.state.trust.trusted
                && !req.state.safe
                && req.info.kind == Kind::Markdown
            {
                render_page(req.state, req.path, req.rel, req.is_head).await
            } else {
                req.not_found().await
            },
        ),
        "offline" => Some(
            if !req.state.plugins.action(ActionKind::Export)
                || !markdown_enabled
                || req.info.kind != Kind::Markdown
            {
                req.not_found().await
            } else {
                offline_package(req.state, req.rel, req.query, req.is_head).await
            },
        ),
        _ => None,
    }
}

async fn serve_by_kind(req: &FileRequest<'_>) -> Response {
    let state = req.state;
    let (path, rel, info, size, is_head) = (req.path, req.rel, &req.info, req.size, req.is_head);
    let source_enabled = state.plugins.preview(PreviewKind::Source);
    let markdown_enabled = state.plugins.preview(PreviewKind::Markdown);
    let html_enabled = state.plugins.preview(PreviewKind::Html);
    match info.kind {
        Kind::Binary if !markdown_enabled && !source_enabled => {
            serve_file(state, path, info, size, false, is_head).await
        }
        Kind::Markdown if !markdown_enabled => serve_raw(state, path, info, size, is_head).await,
        Kind::Text if !source_enabled => {
            serve_plain_fallback(state, path, info, size, is_head).await
        }
        Kind::Html
            if !source_enabled
                && (state.safe || req.query.get("raw").is_some_and(|value| value == "1")) =>
        {
            serve_plain_fallback(state, path, info, size, is_head).await
        }
        Kind::Html if !html_enabled => serve_file(state, path, info, size, true, is_head).await,
        Kind::Markdown => {
            let oversized = state.max_preview > 0 && size > state.max_preview;
            if req
                .query
                .get("raw")
                .map(|value| value == "1")
                .unwrap_or(false)
                || oversized
            {
                if !source_enabled {
                    return serve_raw(state, path, info, size, is_head).await;
                }
                return source_page(
                    state,
                    path,
                    rel,
                    info,
                    req.mtime,
                    req.headers,
                    None,
                    is_head,
                )
                .await;
            }
            if state.trust.trusted {
                return render_page(state, path, rel, is_head).await;
            }
            if let Some(token) = req.query.get("open")
                && state.consume_token(token, rel)
            {
                return render_page(state, path, rel, is_head).await;
            }
            interstitial_page(state, rel, is_head).await
        }
        Kind::Html => {
            if state.safe
                || req
                    .query
                    .get("raw")
                    .map(|value| value == "1")
                    .unwrap_or(false)
            {
                if !source_enabled {
                    return serve_plain_fallback(state, path, info, size, is_head).await;
                }
                return source_page(
                    state,
                    path,
                    rel,
                    info,
                    req.mtime,
                    req.headers,
                    None,
                    is_head,
                )
                .await;
            }
            // A trusted root is the "simple static server" path: serve the
            // original HTML as a top-level document, like the Python version.
            if state.trust.trusted {
                return html_trusted_document(state, path, size, is_head).await;
            }
            // Untrusted HTML runs on a separate origin, not in a sandboxed
            // iframe on this one. That is what makes storage, service workers
            // and module scripts work without giving the page mirador's origin.
            if let Some(origin) = html_origin(state, req.headers) {
                // Untrusted HTML from an encrypted archive must carry the
                // unlock through the port boundary: the second origin is a
                // document request whose cross-origin Referer has no path, so
                // hand it a one-shot entry pass on the shared host cookie.
                if archive_unlock::is_document_request(req.headers)
                    && let Some(access) = req.archive_access
                {
                    access.set_entry_pass();
                }
                return temporary_redirect(&html_redirect_location(&origin, req.uri));
            }
            if !source_enabled {
                return serve_plain_fallback(state, path, info, size, is_head).await;
            }
            let notice = "HTML 独立端口未启动，已回退到源码页；修复端口后刷新即可。";
            source_page(
                state,
                path,
                rel,
                info,
                req.mtime,
                req.headers,
                Some(notice),
                is_head,
            )
            .await
        }
        Kind::Text => {
            source_page(
                state,
                path,
                rel,
                info,
                req.mtime,
                req.headers,
                None,
                is_head,
            )
            .await
        }
        Kind::Binary => serve_file(state, path, info, size, false, is_head).await,
    }
}

/// The loading scene for a same-origin link that opens this file, or `None`
/// when the link's ordinary response is a direct download (or otherwise must
/// not opt into delayed loading). `archive_enterable` is false at the archive
/// depth limit, where an archive link is an ordinary file again.
pub(super) async fn file_link_scene(
    state: &AppState,
    path: &Path,
    archive_enterable: bool,
) -> Option<&'static str> {
    if archive_enterable
        && !state.safe
        && state.plugins.preview(PreviewKind::Archive)
        && archive::ArchiveKind::detect(path).is_some()
    {
        return Some("extract");
    }
    let info = classify(path).await;
    let html_preview = state.plugins.preview(PreviewKind::Html);
    let source_preview = state.plugins.preview(PreviewKind::Source);
    let markdown_preview = state.plugins.preview(PreviewKind::Markdown);
    match info.kind {
        // Without the Markdown previewer this response is raw text, not a
        // rendered page; leave it unmarked rather than guess a scene.
        Kind::Markdown if markdown_preview => Some("preview"),
        // Text keeps a readable text/plain fallback even without the source
        // previewer, so its link always opens a page.
        Kind::Text => Some("preview"),
        Kind::Html if html_preview || (state.safe && !source_preview) => Some("preview"),
        Kind::Binary if browser_displays_mime(&info.mime) => Some("preview"),
        _ => None,
    }
}

fn browser_displays_mime(mime: &str) -> bool {
    mime == "application/pdf"
        || mime.starts_with("image/")
        || mime.starts_with("audio/")
        || mime.starts_with("video/")
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn handle_file(
    state: &AppState,
    path: &Path,
    rel: &str,
    size: u64,
    mtime: SystemTime,
    headers: &HeaderMap,
    uri: &Uri,
    query: &HashMap<String, String>,
    is_head: bool,
    mode: ServeMode,
    archive_access: Option<&archive_unlock::ArchiveAccess>,
) -> Response {
    let info = classify(path).await;

    // The second origin is a pure static mirror: never render, never show the
    // source page, never enforce `--max-preview`. HTML is raw and scripts run
    // on that origin, isolated from the mirador origin by the port boundary.
    if mode == ServeMode::Static {
        return serve_static_file(state, path, &info, size, is_head).await;
    }

    let req = FileRequest {
        state,
        path,
        rel,
        info,
        size,
        mtime,
        headers,
        uri,
        query,
        is_head,
        mode,
        archive_access,
    };
    let fetch = fetch_kind(headers, path);
    let explicit_download = query.get("download").map(|v| v == "1").unwrap_or(false);

    if let Some(response) = handle_special_queries(&req).await {
        return response;
    }

    // `--max-preview` limits documents, not the CSS/JS/images those documents
    // load. A 30 MB image inside a preview must still render, and a relative
    // stylesheet must arrive as CSS even if it is large.
    if !explicit_download && fetch == FetchKind::Subresource && req.info.kind != Kind::Html {
        return match req.info.kind {
            Kind::Binary => serve_file(state, path, &req.info, size, false, is_head).await,
            _ => serve_raw(state, path, &req.info, size, is_head).await,
        };
    }

    // 图片/音视频是浏览器原生媒体，服务端只流式发原字节，不渲染也不嗅探内容；
    // 预览岛与直接打开都按原字节返回。`--max-preview` 只限制需要服务端处理的
    // 文档/源码/文本，媒体下载始终走 `?download=1`。
    // 超过 --max-preview 不再强制下载：Markdown 直接显示轻量源码，文本/源码页
    // 切换轻量模式；只有显式 ?download=1 才返回附件。
    if explicit_download {
        return serve_file(state, path, &req.info, size, true, is_head).await;
    }

    serve_by_kind(&req).await
}

pub(super) async fn serve_static_file(
    state: &AppState,
    path: &Path,
    info: &FileInfo,
    size: u64,
    is_head: bool,
) -> Response {
    match info.kind {
        Kind::Binary => serve_file(state, path, info, size, false, is_head).await,
        _ => serve_raw(state, path, info, size, is_head).await,
    }
}

pub(super) fn html_origin(state: &AppState, headers: &HeaderMap) -> Option<String> {
    let port = state.html_port?;
    let host = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .map(host_without_port)
        .filter(|host| !host.is_empty())
        .unwrap_or("127.0.0.1");
    let scheme = if state.tls { "https" } else { "http" };
    Some(format!("{scheme}://{host}:{port}"))
}

pub(super) fn host_without_port(host: &str) -> &str {
    let host = host.trim();
    if host.starts_with('[') {
        return host.find(']').map(|end| &host[..=end]).unwrap_or(host);
    }
    match host.rsplit_once(':') {
        Some((name, port)) if !name.is_empty() && port.chars().all(|ch| ch.is_ascii_digit()) => {
            name
        }
        _ => host,
    }
}

pub(super) fn html_redirect_location(origin: &str, uri: &Uri) -> String {
    let mut location = format!("{origin}{}", uri.path());
    let kept: Vec<&str> = uri
        .query()
        .map(|query| {
            query
                .split('&')
                .filter(|part| {
                    !part.is_empty()
                        && !part.starts_with("view=")
                        && !part.starts_with("raw=")
                        && !part.starts_with("download=")
                        && !part.starts_with("open=")
                        && !part.starts_with("__mirador=")
                })
                .collect()
        })
        .unwrap_or_default();
    if !kept.is_empty() {
        location.push('?');
        location.push_str(&kept.join("&"));
    }
    location
}
