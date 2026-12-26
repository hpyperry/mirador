//! Site-wide navigation: the `/_nav` payload, lazy directory loading and the
//! active-path spine.
//!
//! Moved out of `server.rs` as part of #170 (nav subdomain). Behaviour,
//! routes and payload fields are unchanged.

use super::page::root_display_name;
use super::*;

/// How many directory levels the initial navigation response contains. The
/// root's direct children are level 1; a level-3 directory is a placeholder
/// until the user expands it. The active path may extend one narrow spine
/// beyond this limit so the current file stays visible in one request.
const NAV_PRELOAD_DEPTH: usize = 3;
const NAV_PATH_MAX_LEN: usize = 4096;

#[derive(Serialize)]
struct NavPayload {
    root: String,
    partial: bool,
    tree: Vec<NavNode>,
}

#[derive(Serialize)]
struct NavDirPayload {
    root: String,
    dir: String,
    partial: bool,
    nodes: Vec<NavNode>,
}

#[derive(Serialize)]
struct NavNode {
    name: String,
    path: String,
    #[serde(rename = "type")]
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    href: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    file_kind: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    loading_scene: Option<&'static str>,
    /// `None` means "not loaded yet"; `Some([])` is a loaded empty directory.
    #[serde(skip_serializing_if = "Option::is_none")]
    children: Option<Vec<NavNode>>,
}

struct NavEntry {
    is_dir: bool,
    name: String,
    path: PathBuf,
    rel: String,
    sort_key: String,
}

fn nav_file_kind(path: &Path) -> &'static str {
    let name = path.file_name().and_then(OsStr::to_str).unwrap_or("");
    let ext = path
        .extension()
        .and_then(OsStr::to_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext == "md" || ext == "markdown" {
        "doc"
    } else if IMAGE_EXT.contains(&ext.as_str()) {
        "image"
    } else if ext == "pdf" {
        "pdf"
    } else if is_text_ext(&ext) || is_text_name(name) {
        "text"
    } else {
        "binary"
    }
}

#[derive(Clone, Copy)]
struct NavLinkOptions {
    safe: bool,
    html_preview: bool,
    source_preview: bool,
    markdown_preview: bool,
    archive_preview: bool,
}

fn nav_link_scene(path: &Path, options: NavLinkOptions) -> Option<&'static str> {
    if options.archive_preview && !options.safe && archive::ArchiveKind::detect(path).is_some() {
        return Some("extract");
    }
    if html_plugin::is_html_path(path) {
        let opens_page = if options.safe {
            options.html_preview || !options.source_preview
        } else {
            options.html_preview
        };
        return opens_page.then_some("preview");
    }
    match nav_file_kind(path) {
        "doc" if options.markdown_preview => Some("preview"),
        "text" | "image" | "pdf" => Some("preview"),
        _ if media_plugin::media_kind(path).is_some() => Some("preview"),
        _ => None,
    }
}

fn nav_rel_path(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

/// Split an internal nav path into safe components. `dir` rejects hidden and
/// skipped directories; `active` allows a hidden last segment (e.g. `.env`).
pub(super) fn nav_path_parts(raw: &str, allow_hidden: bool) -> Option<Vec<String>> {
    if raw.is_empty() || raw.len() > NAV_PATH_MAX_LEN {
        return None;
    }
    if raw.contains('\0') || raw.contains('\\') || raw.starts_with('/') {
        return None;
    }
    let mut parts = Vec::new();
    for segment in raw.split('/') {
        match segment {
            "" | "." => continue,
            ".." => return None,
            _ => {
                if cfg!(windows) && segment.contains(':') {
                    return None;
                }
                if !allow_hidden && (segment.starts_with('.') || SKIP_DIRS.contains(&segment)) {
                    return None;
                }
                parts.push(segment.to_string());
            }
        }
    }
    if parts.is_empty() { None } else { Some(parts) }
}

fn nav_active_spine(raw: &str) -> Option<HashSet<String>> {
    let parts = nav_path_parts(raw, true)?;
    let mut spine = HashSet::new();
    let mut prefix = String::new();
    for part in parts {
        if !prefix.is_empty() {
            prefix.push('/');
        }
        prefix.push_str(&part);
        spine.insert(prefix.clone());
    }
    Some(spine)
}

fn nav_dir_relative(raw: &str) -> Option<String> {
    let parts = nav_path_parts(raw, false)?;
    Some(parts.join("/"))
}

fn read_nav_entries(
    root: &Path,
    dir: &Path,
    safe: bool,
    partial: &mut bool,
) -> std::io::Result<Vec<NavEntry>> {
    let read_dir = std::fs::read_dir(dir)?;
    let mut entries = Vec::new();
    for entry in read_dir {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                eprintln!("nav: 目录 {} 中有条目无法读取: {error}", dir.display());
                *partial = true;
                continue;
            }
        };
        let name = entry.file_name().to_string_lossy().to_string();
        if name == ".DS_Store" {
            continue;
        }
        let file_type = match entry.file_type() {
            Ok(file_type) => file_type,
            Err(error) => {
                eprintln!("nav: 无法读取条目类型 {}: {error}", entry.path().display());
                *partial = true;
                continue;
            }
        };
        let is_dir = file_type.is_dir();
        if is_dir && (name.starts_with('.') || SKIP_DIRS.contains(&name.as_str())) {
            continue;
        }
        if !is_dir && !file_type.is_file() {
            continue;
        }
        if !is_dir && safe && !allowed_in_safe_mode(&entry.path()) {
            continue;
        }
        entries.push(NavEntry {
            is_dir,
            rel: nav_rel_path(root, &entry.path()),
            sort_key: name.to_lowercase(),
            name,
            path: entry.path(),
        });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.sort_key.cmp(&b.sort_key))
    });
    Ok(entries)
}

fn nav_children(
    root: &Path,
    dir: &Path,
    depth: usize,
    max_depth: usize,
    spine: &HashSet<String>,
    links: NavLinkOptions,
    partial: &mut bool,
) -> std::io::Result<Vec<NavNode>> {
    let entries = read_nav_entries(root, dir, links.safe, partial)?;
    let mut nodes = Vec::with_capacity(entries.len());
    for entry in entries {
        if entry.is_dir {
            let load_children = depth + 1 < max_depth || spine.contains(&entry.rel);
            let children = if load_children {
                match nav_children(
                    root,
                    &entry.path,
                    depth + 1,
                    max_depth,
                    spine,
                    links,
                    partial,
                ) {
                    Ok(children) => Some(children),
                    Err(error) => {
                        eprintln!("nav: 无法读取目录 {}: {error}", entry.path.display());
                        *partial = true;
                        None
                    }
                }
            } else {
                None
            };
            nodes.push(NavNode {
                name: entry.name,
                path: entry.rel,
                kind: "dir",
                href: None,
                file_kind: None,
                loading_scene: None,
                children,
            });
        } else {
            nodes.push(NavNode {
                name: entry.name,
                href: Some(format!("/{}", encode_path(&entry.rel))),
                path: entry.rel,
                kind: "file",
                file_kind: Some(nav_file_kind(&entry.path)),
                loading_scene: nav_link_scene(&entry.path, links),
                children: None,
            });
        }
    }
    Ok(nodes)
}

fn nav_payload(
    root: &Path,
    active: Option<&str>,
    links: NavLinkOptions,
) -> std::io::Result<NavPayload> {
    let spine = active.and_then(nav_active_spine).unwrap_or_default();
    let mut partial = false;
    let tree = nav_children(
        root,
        root,
        0,
        NAV_PRELOAD_DEPTH,
        &spine,
        links,
        &mut partial,
    )?;
    Ok(NavPayload {
        root: root_display_name(root),
        partial,
        tree,
    })
}

fn nav_dir_payload(
    root: &Path,
    raw: &str,
    links: NavLinkOptions,
) -> Result<NavDirPayload, StatusCode> {
    let rel = nav_dir_relative(raw).ok_or(StatusCode::NOT_FOUND)?;
    let mut path = root.to_path_buf();
    for part in rel.split('/') {
        path.push(part);
        let metadata = std::fs::symlink_metadata(&path).map_err(|_| StatusCode::NOT_FOUND)?;
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            return Err(StatusCode::NOT_FOUND);
        }
    }
    let canonical = std::fs::canonicalize(&path).map_err(|_| StatusCode::NOT_FOUND)?;
    if !canonical.starts_with(root) {
        return Err(StatusCode::FORBIDDEN);
    }
    let mut partial = false;
    let nodes = nav_children(
        root,
        &canonical,
        NAV_PRELOAD_DEPTH,
        NAV_PRELOAD_DEPTH,
        &HashSet::new(),
        links,
        &mut partial,
    )
    .map_err(|error| {
        eprintln!("nav: 无法读取目录 {}: {error}", canonical.display());
        StatusCode::INTERNAL_SERVER_ERROR
    })?;
    Ok(NavDirPayload {
        root: root_display_name(root),
        dir: rel,
        partial,
        nodes,
    })
}

fn nav_dir_error_text(status: StatusCode) -> &'static str {
    match status {
        StatusCode::FORBIDDEN => "目录不可访问",
        StatusCode::NOT_FOUND => "目录不存在",
        _ => "导航加载失败",
    }
}

pub(super) async fn nav(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if internal_marker(&query) != Some("nav") {
        return handle(State(state), method, uri, headers, Query(query)).await;
    }
    let root = state.root.clone();
    let root_label = root.display().to_string();
    let links = NavLinkOptions {
        safe: state.safe,
        html_preview: state.plugins.preview(PreviewKind::Html),
        source_preview: state.plugins.preview(PreviewKind::Source),
        markdown_preview: state.plugins.preview(PreviewKind::Markdown),
        archive_preview: state.plugins.preview(PreviewKind::Archive),
    };
    let dir = query.get("dir").cloned();
    let active = query.get("active").cloned();

    if let Some(dir) = dir {
        return match tokio::task::spawn_blocking(move || nav_dir_payload(&root, &dir, links)).await
        {
            Ok(Ok(payload)) => {
                if payload.partial {
                    eprintln!("nav: 目录 {} 中部分条目无法读取", payload.dir);
                }
                ([(header::CACHE_CONTROL, "no-store")], Json(payload)).into_response()
            }
            Ok(Err(status)) => {
                eprintln!("nav: 目录加载失败 root={root_label}: {status}");
                (status, nav_dir_error_text(status)).into_response()
            }
            Err(error) => {
                eprintln!("nav: 导航任务失败 root={root_label}: {error}");
                (StatusCode::INTERNAL_SERVER_ERROR, "导航加载失败").into_response()
            }
        };
    }

    match tokio::task::spawn_blocking(move || nav_payload(&root, active.as_deref(), links)).await {
        Ok(Ok(payload)) => {
            if payload.partial {
                eprintln!("nav: 部分目录无法读取，已返回不完整树");
            }
            ([(header::CACHE_CONTROL, "no-store")], Json(payload)).into_response()
        }
        Ok(Err(error)) => {
            eprintln!("nav: 构建导航失败 root={root_label}: {error}");
            (StatusCode::INTERNAL_SERVER_ERROR, "导航加载失败").into_response()
        }
        Err(error) => {
            eprintln!("nav: 导航任务失败 root={root_label}: {error}");
            (StatusCode::INTERNAL_SERVER_ERROR, "导航加载失败").into_response()
        }
    }
}
