use super::*;

pub(super) async fn mode_error(
    state: &AppState,
    mode: ServeMode,
    status: StatusCode,
    message: &str,
    is_head: bool,
) -> Response {
    match mode {
        ServeMode::Preview => error_page(state, status, message, is_head).await,
        ServeMode::Static => plain_error(status, message, is_head),
    }
}

#[derive(Deserialize)]
pub(super) struct FormatRequest {
    provider: String,
    #[serde(default)]
    filename: String,
    content: String,
}

pub(super) async fn format_source(
    State(state): State<AppState>,
    Query(query): Query<HashMap<String, String>>,
    request: Request,
) -> Response {
    if internal_marker(&query) != Some("format") {
        let method = request.method().clone();
        let uri = request.uri().clone();
        let headers = request.headers().clone();
        return handle(State(state), method, uri, headers, Query(query)).await;
    }
    if request.method() != Method::POST {
        return text_response(StatusCode::METHOD_NOT_ALLOWED, "这个操作暂时不支持");
    }
    if state.safe {
        return text_response(StatusCode::FORBIDDEN, "安全模式下不调用外部格式化器");
    }
    let body = match axum::body::to_bytes(request.into_body(), 33 * 1024 * 1024).await {
        Ok(bytes) => bytes,
        Err(_) => return text_response(StatusCode::PAYLOAD_TOO_LARGE, "请求体过大"),
    };
    let request: FormatRequest = match serde_json::from_slice(&body) {
        Ok(request) => request,
        Err(_) => return text_response(StatusCode::BAD_REQUEST, "请求格式不正确"),
    };
    let Some(provider) = state.plugins.provider_by_id(&request.provider).cloned() else {
        return text_response(StatusCode::BAD_REQUEST, "找不到对应的格式化器");
    };
    if !matches!(provider.engine, FormatEngine::System { .. }) {
        return text_response(StatusCode::BAD_REQUEST, "该格式化器在浏览器端运行");
    }
    let hard_limit = 32 * 1024 * 1024u64;
    let limit = if state.max_preview > 0 {
        state.max_preview.min(hard_limit)
    } else {
        hard_limit
    };
    if request.content.len() as u64 > limit {
        return text_response(
            StatusCode::PAYLOAD_TOO_LARGE,
            "文件超过预览上限，无法格式化",
        );
    }
    match plugin::execute_format_provider(
        &state.plugins,
        &provider,
        &request.content,
        &request.filename,
    )
    .await
    {
        Ok(formatted) => text_response(StatusCode::OK, formatted),
        Err(error) => json_response(
            StatusCode::UNPROCESSABLE_ENTITY,
            serde_json::json!({
                "kind": error.kind,
                "message": error.message,
                "hint": error.hint,
            }),
        ),
    }
}

/// Cached Markdown rendering plus the encoding metadata shown in the page head.
struct RenderedDoc {
    html: String,
    encoding: String,
    charset: String,
    lines: usize,
}

/// Render (or reuse) the cached Markdown HTML. The error variant carries the
/// page-level response for a missing file or a binary download.
async fn load_rendered_doc(
    state: &AppState,
    path: &Path,
    rel: &str,
    size: u64,
    mtime: SystemTime,
    is_head: bool,
) -> Result<RenderedDoc, Response> {
    let cached = {
        let cache = state.cache.lock().unwrap();
        cache
            .get(path)
            .filter(|entry| entry.mtime == mtime && entry.size == size && entry.rel == rel)
            .map(|entry| RenderedDoc {
                html: entry.html.clone(),
                encoding: entry.encoding.clone(),
                charset: entry.charset.clone(),
                lines: entry.lines,
            })
    };
    if let Some(cached) = cached {
        return Ok(cached);
    }
    let bytes = match tokio::fs::read(path).await {
        Ok(bytes) => bytes,
        Err(_) => {
            return Err(error_page(
                state,
                StatusCode::NOT_FOUND,
                "这个文件不存在，或已被移动",
                is_head,
            )
            .await);
        }
    };
    let Some(decoded) = encoding::decode(&bytes, true) else {
        let info = FileInfo {
            kind: Kind::Binary,
            mime: "application/octet-stream".to_string(),
        };
        return Err(serve_file(state, path, &info, size, true, is_head).await);
    };
    let encoding_label = decoded.label();
    let charset = decoded.detected.charset().to_string();
    // Same counting rule as the source page so both views agree.
    let line_count = decoded.text.split('\n').count();
    let html = render_markdown_with_sourcepos(&decoded.text, rel);
    let mut cache = state.cache.lock().unwrap();
    if cache.len() > 128 {
        cache.clear();
    }
    cache.insert(
        path.to_path_buf(),
        CacheEntry {
            mtime,
            size,
            rel: rel.to_string(),
            encoding: encoding_label.clone(),
            charset: charset.clone(),
            lines: line_count,
            html: html.clone(),
        },
    );
    Ok(RenderedDoc {
        html,
        encoding: encoding_label,
        charset,
        lines: line_count,
    })
}

/// Island head for a rendered document: type/encoding/line badges and the
/// copy/download/source/export actions.
fn doc_page_head(
    state: &AppState,
    rel: &str,
    name: &str,
    size: u64,
    mtime: SystemTime,
    doc: &RenderedDoc,
) -> PageHead {
    let encoded = encode_path(rel);
    let crumbs = page_crumbs(state, rel, PageKind::Doc);
    let lower_name = name.to_ascii_lowercase();
    let export_stem = if lower_name.ends_with(".markdown") {
        &name[..name.len() - ".markdown".len()]
    } else if lower_name.ends_with(".md") {
        &name[..name.len() - ".md".len()]
    } else {
        name
    };
    let offline_open_token = if state.trust.trusted || state.safe {
        None
    } else {
        Some(state.store_token(rel))
    };
    let mut html_action = PageAction::button("export-html", "导出 HTML", "file-code")
        .class("export-action")
        .aria("导出 HTML")
        .data("export-max-bytes", state.export_max_bytes.to_string())
        .data("export-max-pages", state.export_max_pages.to_string())
        .data("export-max-depth", state.export_max_depth.to_string())
        .data(
            "export-follow-links",
            if state.trust.trusted && !state.safe {
                "1"
            } else {
                "0"
            },
        )
        .data(
            "export-offline-url",
            format!("/{encoded}?__mirador=offline"),
        );
    if let Some(token) = offline_open_token {
        html_action = html_action.data("export-offline-open", token);
    }
    if state.safe {
        html_action = html_action.data("export-offline-disabled", "1");
    }
    PageHead::new("doc-head", &crumbs, name)
        .meta(PageMeta::with_icon("description", "Markdown").class("doc-kind"))
        .meta(PageMeta::with_icon("database", format_size(size)))
        .meta(
            PageMeta::with_icon("translate", doc.encoding.clone())
                .class("doc-encoding")
                .title(format!("检测编码：{}", doc.encoding)),
        )
        .meta(PageMeta::with_icon(
            "format_list_numbered",
            format!("{} 行", doc.lines),
        ))
        .meta(PageMeta::with_icon("schedule", format_mtime(mtime)))
        .action(PageAction::button("find-open", "搜索", "search").aria("在文件中搜索"))
        .action(
            PageAction::button("copy-file", "复制", "copy")
                .aria("复制全文")
                .data("charset", doc.charset.clone()),
        )
        .action(PageAction::link(
            format!("/{encoded}?download=1"),
            "下载",
            "download",
        ))
        .action(PageAction::link(format!("/{encoded}?raw=1"), "源码", "code").loading("preview"))
        .action(
            PageAction::button("export-png", "导出图片", "image")
                .class("export-action")
                .aria("导出图片")
                .data("export-name", export_stem),
        )
        .action(
            PageAction::button("export-pdf", "导出 PDF", "print")
                .class("export-action")
                .aria("导出 PDF"),
        )
        .action(html_action)
        .topbar_title()
        .island()
        .file_tools()
}

pub(super) async fn render_page(
    state: &AppState,
    path: &Path,
    rel: &str,
    is_head: bool,
) -> Response {
    let metadata = match tokio::fs::metadata(path).await {
        Ok(meta) => meta,
        Err(_) => {
            return error_page(
                state,
                StatusCode::NOT_FOUND,
                "这个文件不存在，或已被移动",
                is_head,
            )
            .await;
        }
    };
    let mtime = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
    let size = metadata.len();
    let doc = match load_rendered_doc(state, path, rel, size, mtime, is_head).await {
        Ok(doc) => doc,
        Err(response) => return response,
    };
    let name = path
        .file_name()
        .and_then(OsStr::to_str)
        .unwrap_or("Markdown");
    let head = doc_page_head(state, rel, name, size, mtime, &doc);
    let island_head = head.render_island_head();
    let gap_crumb = head.render_gap_crumb();
    let body = format!(
        "<article class=\"content-card doc-card\">{island_head}\
         <div class=\"toc-inline\" id=\"toc-slot\"><details class=\"toc\"><summary>本页目录</summary><nav class=\"toc-list\" aria-label=\"本页目录\"></nav></details></div>\
         <div class=\"doc-prose\"><article class=\"markdown-body\">{rendered}</article></div></article>",
        island_head = island_head.as_deref().unwrap_or_default(),
        rendered = doc.html
    );
    html_page(
        state,
        StatusCode::OK,
        Page {
            title: name.to_string(),
            rel: rel.to_string(),
            query: String::new(),
            kind: PageKind::Doc,
            body,
            topbar_title: Some(name.to_string()),
            gap_crumb,
            island_head,
        },
        is_head,
    )
    .await
}

pub(super) async fn serve_file(
    state: &AppState,
    path: &Path,
    info: &FileInfo,
    size: u64,
    attachment: bool,
    is_head: bool,
) -> Response {
    let extra: &[(&'static str, &'static str)] = if info.mime == "image/svg+xml" {
        &[("Content-Security-Policy", SVG_SANDBOX_CSP)]
    } else {
        &[]
    };
    let charset = streaming_charset(path, info, size).await;
    let content_type = content_type_with_charset(info, charset);
    stream_file(state, path, &content_type, size, attachment, extra, is_head).await
}

pub(super) async fn serve_raw(
    state: &AppState,
    path: &Path,
    info: &FileInfo,
    size: u64,
    is_head: bool,
) -> Response {
    let mime = raw_mime(path, info);
    let charset = streaming_charset(path, info, size).await;
    let content_type = apply_charset(&mime, charset);
    stream_file(state, path, &content_type, size, false, &[], is_head).await
}

/// Source preview is unavailable (plugin disabled or safe mode): never inline
/// HTML/XHTML raw bytes on the main origin, return inert text instead.
pub(super) async fn serve_plain_fallback(
    state: &AppState,
    path: &Path,
    info: &FileInfo,
    size: u64,
    is_head: bool,
) -> Response {
    let charset = streaming_charset(path, info, size).await;
    let content_type = apply_charset("text/plain", charset);
    stream_file(state, path, &content_type, size, false, &[], is_head).await
}

pub(super) async fn streaming_charset(
    path: &Path,
    info: &FileInfo,
    size: u64,
) -> Option<&'static str> {
    if !matches!(info.kind, Kind::Text | Kind::Markdown) {
        return None;
    }
    let prefix = read_prefix(path, encoding::DETECT_WINDOW).await?;
    let truncated = (prefix.len() as u64) < size;
    encoding::detect_prefix(&prefix, true, truncated).map(|detected| detected.charset())
}

pub(super) async fn html_trusted_document(
    state: &AppState,
    path: &Path,
    size: u64,
    is_head: bool,
) -> Response {
    stream_file(
        state,
        path,
        html_plugin::html_mime(path),
        size,
        false,
        &[],
        is_head,
    )
    .await
}

pub(super) async fn stream_file(
    state: &AppState,
    path: &Path,
    content_type: &str,
    size: u64,
    attachment: bool,
    extra: &[(&'static str, &'static str)],
    is_head: bool,
) -> Response {
    let file = match tokio::fs::File::open(path).await {
        Ok(file) => file,
        Err(_) => {
            return error_page(
                state,
                StatusCode::NOT_FOUND,
                "这个文件不存在，或已被移动",
                is_head,
            )
            .await;
        }
    };
    let name = path
        .file_name()
        .and_then(OsStr::to_str)
        .unwrap_or("download");
    let disposition = attachment.then(|| content_disposition(name));
    let body = if is_head {
        Body::empty()
    } else {
        Body::from_stream(ReaderStream::new(file))
    };
    file_response(content_type, size, disposition, extra, body)
}

pub(super) async fn offline_package(
    state: &AppState,
    rel: &str,
    query: &HashMap<String, String>,
    is_head: bool,
) -> Response {
    if state.safe {
        return error_page(
            state,
            StatusCode::FORBIDDEN,
            "当前模式下不能导出离线包",
            is_head,
        )
        .await;
    }
    if let Some(token) = query.get("token") {
        return serve_dir_zip_token(state, rel, token, is_head).await;
    }
    let allowed = state.trust.trusted
        || query
            .get("open")
            .is_some_and(|token| state.consume_token(token, rel));
    if !allowed {
        return error_page(
            state,
            StatusCode::FORBIDDEN,
            "当前模式下不能导出离线包",
            is_head,
        )
        .await;
    }
    if query.get("prepare").map(|value| value == "1") != Some(true) {
        return json_response(
            StatusCode::BAD_REQUEST,
            serde_json::json!({ "error": "缺少 prepare 参数" }),
        );
    }
    if is_head {
        return plain_error(StatusCode::METHOD_NOT_ALLOWED, "Method Not Allowed", true);
    }
    let root = state.root.clone();
    let entry_rel = rel.to_string();
    let follow_links = state.trust.trusted;
    let style = query
        .get("style")
        .cloned()
        .unwrap_or_else(|| "xcode".to_string());
    let theme = query
        .get("theme")
        .cloned()
        .unwrap_or_else(|| crate::theme::export_default_theme().to_string());
    let palette = query
        .get("palette")
        .cloned()
        .unwrap_or_else(|| crate::theme::default_palette().to_string());
    let built = match tokio::task::spawn_blocking(move || {
        crate::offline::build_zip(&root, &entry_rel, follow_links, &style, &theme, &palette)
    })
    .await
    {
        Ok(Ok(built)) => built,
        Ok(Err(error)) => {
            eprintln!("offline_package: 打包失败: {error}");
            return json_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                serde_json::json!({ "error": "无法生成离线包，请稍后重试" }),
            );
        }
        Err(_) => {
            return json_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                serde_json::json!({ "error": "无法生成离线包，请稍后重试" }),
            );
        }
    };
    let stem = rel
        .rsplit('/')
        .next()
        .unwrap_or("document")
        .trim_end_matches(".markdown")
        .trim_end_matches(".md");
    let name = format!("{stem}.zip");
    let size = built.size;
    let files = built.files;
    let Some(token) = state.store_zip_token(rel, name.clone(), built.temp, size) else {
        return json_response(
            StatusCode::PAYLOAD_TOO_LARGE,
            serde_json::json!({ "error": "离线包过大，无法导出" }),
        );
    };
    json_response(
        StatusCode::OK,
        serde_json::json!({ "token": token, "name": name, "size": size, "files": files }),
    )
}

pub(super) async fn interstitial_page(state: &AppState, rel: &str, is_head: bool) -> Response {
    let token = state.store_token(rel);
    let encoded = encode_path(rel);
    let cancel = match rel.rfind('/') {
        Some(index) => format!("/{}/", encode_path(&rel[..index])),
        None => "/".to_string(),
    };
    let body = format!(
        "<div class=\"content-card\"><div class=\"trust-panel\"><div class=\"trust-icon\">{lock}</div>\
         <h1>此目录尚未受信任</h1><p>仍要打开吗？</p>\
         <p class=\"trust-path\">{rel}</p><div class=\"trust-actions\">\
         <a class=\"action\" href=\"{cancel}\" data-loading-scene=\"generic\">取消</a>\
         <a class=\"action primary\" href=\"/{encoded}?open={token}\" data-loading-scene=\"preview\">仍要打开</a></div></div></div>",
        lock = icon("lock"),
        rel = escape_html(rel)
    );
    html_page(
        state,
        StatusCode::OK,
        Page {
            title: "此目录尚未受信任".to_string(),
            rel: rel.to_string(),
            query: String::new(),
            kind: PageKind::Other,
            body,
            topbar_title: None,
            gap_crumb: None,
            island_head: None,
        },
        is_head,
    )
    .await
}
