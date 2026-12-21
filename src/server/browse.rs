//! Directory listings and archive browsing: the directory page, virtual
//! archive paths and the archive container download entry.
//!
//! Moved out of `server.rs` as part of #173 (browse subdomain). Behaviour,
//! templates, routes and copy are unchanged.

use super::*;

fn zip_overlay_html() -> &'static str {
    "<div class=\"zip-overlay\" id=\"zip-overlay\" hidden role=\"status\" aria-live=\"polite\">\
     <div class=\"zip-dialog\"><span class=\"zip-spinner\" aria-hidden=\"true\"></span>\
     <p class=\"zip-message\" id=\"zip-message\">正在压缩文件夹…</p>\
     <button class=\"action\" id=\"zip-close\" type=\"button\" hidden>关闭</button></div></div>"
}

async fn load_archive(
    state: &AppState,
    request: &ArchiveRequest,
    is_head: bool,
    mode: ServeMode,
) -> Result<Arc<Extracted>, Box<Response>> {
    let store = state.archives.clone();
    let request = request.clone();
    match tokio::task::spawn_blocking(move || store.get(&request)).await {
        Ok(Ok(extracted)) => Ok(extracted),
        Ok(Err(error)) => {
            let status = if error.too_large {
                StatusCode::PAYLOAD_TOO_LARGE
            } else {
                StatusCode::BAD_REQUEST
            };
            Err(Box::new(
                mode_error(
                    state,
                    mode,
                    status,
                    &format!("压缩包无法预览：{}", error.message),
                    is_head,
                )
                .await,
            ))
        }
        Err(_) => Err(Box::new(
            mode_error(
                state,
                mode,
                StatusCode::INTERNAL_SERVER_ERROR,
                "压缩包解压失败",
                is_head,
            )
            .await,
        )),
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
    let explicit_download = query.get("download").is_some_and(|value| value == "1");
    let entry = request.entry_rel.trim_matches('/');
    if entry.is_empty() {
        if mode == ServeMode::Static {
            // The static origin mirrors the container as a normal file. A
            // trailing slash still names the archive directory, so 404 it.
            if raw_path.ends_with('/') {
                return plain_error(StatusCode::NOT_FOUND, "Not Found", is_head);
            }
            let info = classify(&request.path).await;
            return serve_file(state, &request.path, &info, request.size, false, is_head).await;
        }
        if explicit_download {
            let info = classify(&request.path).await;
            return serve_file(state, &request.path, &info, request.size, true, is_head).await;
        }
        if !raw_path.ends_with('/') {
            let location = directory_redirect_location(&request.archive_rel, uri.query());
            return redirect(&location);
        }
        let extracted = match load_archive(state, request, is_head, mode).await {
            Ok(extracted) => extracted,
            Err(response) => return *response,
        };
        let view = ArchiveView {
            download_href: format!("/{}?download=1", encode_path(&request.archive_rel)),
        };
        return list_dir_with(
            state,
            &extracted.root,
            &request.archive_rel,
            is_head,
            Some(&view),
        )
        .await;
    }

    let extracted = match load_archive(state, request, is_head, mode).await {
        Ok(extracted) => extracted,
        Err(response) => return *response,
    };
    let entry_path = match archive::safe_entry_path(entry) {
        Ok(path) => path,
        Err(_) => {
            return mode_error(
                state,
                mode,
                StatusCode::BAD_REQUEST,
                "压缩包路径不正确",
                is_head,
            )
            .await;
        }
    };
    let target = extracted.root.join(&entry_path);
    let canonical = match tokio::fs::canonicalize(&target).await {
        Ok(path) => path,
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
    if !canonical.starts_with(&extracted.root) {
        return mode_error(
            state,
            mode,
            StatusCode::FORBIDDEN,
            "无法打开这个地址",
            is_head,
        )
        .await;
    }
    let metadata = match tokio::fs::metadata(&canonical).await {
        Ok(metadata) => metadata,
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
    let virtual_rel = format!(
        "{}/{}",
        request.archive_rel,
        entry_path.to_string_lossy().replace('\\', "/")
    );
    if metadata.is_dir() {
        if mode == ServeMode::Static {
            return plain_error(StatusCode::NOT_FOUND, "Not Found", is_head);
        }
        if !raw_path.ends_with('/') {
            let location = directory_redirect_location(&virtual_rel, uri.query());
            return redirect(&location);
        }
        let view = ArchiveView {
            download_href: format!("/{}?download=1", encode_path(&request.archive_rel)),
        };
        return list_dir_with(state, &canonical, &virtual_rel, is_head, Some(&view)).await;
    }
    if !metadata.is_file() || decoded_path_ends_with_slash(raw_path) {
        return mode_error(
            state,
            mode,
            StatusCode::NOT_FOUND,
            "压缩包中没有这个条目",
            is_head,
        )
        .await;
    }
    handle_file(
        state,
        &canonical,
        &virtual_rel,
        metadata.len(),
        metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH),
        headers,
        uri,
        query,
        is_head,
        mode,
    )
    .await
}

struct ArchiveView {
    download_href: String,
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
    let mut entries = Vec::new();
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
        let metadata = match entry.metadata().await {
            Ok(meta) => meta,
            Err(error) => {
                eprintln!("list_dir: 无法读取条目 {}: {error}", entry.path().display());
                continue;
            }
        };
        let is_dir = metadata.is_dir();
        if is_dir && (name.starts_with('.') || SKIP_DIRS.contains(&name.as_str())) {
            continue;
        }
        if !is_dir && state.safe && !allowed_in_safe_mode(&entry.path()) {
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
    let can_zip = archive.is_none() && state.trust.trusted && !state.safe;
    let mut dir_rows = String::new();
    let mut file_rows = String::new();
    for (is_dir, name, metadata) in &entries {
        let href_raw = join_href(rel, name, *is_dir);
        let href = escape_html(&href_raw);
        let mtime = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        let mtime_secs = mtime
            .duration_since(SystemTime::UNIX_EPOCH)
            .map(|duration| duration.as_secs())
            .unwrap_or(0);
        let time_label = format_mtime(mtime);
        if *is_dir {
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
            dir_rows.push_str(&format!(
                "<div class=\"dir-row\" data-kind=\"dir\" data-mtime=\"{mtime_secs}\">\
                 <span class=\"file-icon folder\">{icon}</span>\
                 <a class=\"nm\" href=\"{href}\" title=\"{name}\">{name}</a>\
                 <span class=\"meta-size\">—</span>\
                 <span class=\"meta-time\">{time_label}</span>\
                 <span class=\"row-actions\">{zip_link}</span></div>",
                icon = icon("folder"),
                name = escape_html(name),
                time_label = time_label,
                zip_link = zip_link
            ));
        } else {
            let size_bytes = metadata.len();
            let size_label = format_size(size_bytes);
            let html = html_plugin::is_html_path(Path::new(name));
            let source_link = if html && !state.safe && state.plugins.action(ActionKind::HtmlSource)
            {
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
            file_rows.push_str(&format!(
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
            ));
        }
    }
    let mut list = String::new();
    list.push_str(&dir_rows);
    list.push_str(&file_rows);
    let sections = if list.is_empty() {
        "<div class=\"empty-state\">这个目录是空的。</div>".to_string()
    } else {
        let header = "<div class=\"dir-head\" role=\"row\">\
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
        format!("<div class=\"dir-list\">{header}{list}</div>")
    };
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
    let body = format!(
        "<div class=\"content-card\">{island_head}{sections}</div>{overlay}",
        island_head = island_head.as_deref().unwrap_or_default(),
        sections = sections,
        overlay = if can_zip { zip_overlay_html() } else { "" }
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
