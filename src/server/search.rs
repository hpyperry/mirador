//! Full-text search subdomain: query handler, scoped batch scanner,
//! result rendering and cursor/scope helpers.
//!
//! Moved out of `server.rs` as part of #171 (search subdomain). Behaviour,
//! routes and copy are unchanged.

use super::*;
use crate::limits::SearchLimits;

pub(super) async fn search(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if internal_marker(&query) != Some("search") {
        return handle(State(state), method, uri, headers, Query(query)).await;
    }
    let is_head = method == Method::HEAD;
    if method != Method::GET && method != Method::HEAD {
        return error_page(
            &state,
            StatusCode::METHOD_NOT_ALLOWED,
            "这个操作暂时不支持",
            false,
        )
        .await;
    }
    if state.no_search {
        return error_page(&state, StatusCode::NOT_FOUND, "搜索功能未开启", is_head).await;
    }
    let q = query
        .get("q")
        .cloned()
        .unwrap_or_default()
        .trim()
        .to_string();
    let cursor = query
        .get("cursor")
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(0)
        .min(SEARCH_MAX_CURSOR);
    let scope = query
        .get("dir")
        .and_then(|raw| search_scope_rel(&state.root, raw));
    if query.contains_key("dir") && scope.is_none() {
        // Archive virtual paths (and hidden/skipped directories) are not valid
        // search roots. Fall back to global search and drop `dir` from the URL
        // so the address bar agrees with the rendered search form (#188).
        return search_redirect(&search_fallback_location(&q, cursor));
    }
    let results = if q.is_empty() {
        SearchResults::default()
    } else {
        let root = state.root.clone();
        let needle = q.clone();
        let max_preview = state.max_preview;
        let safe = state.safe;
        let limits = state.limits.search;
        let content_search = state.plugins.service(ServiceKind::ContentSearch);
        let scope_arg = scope.clone();
        match tokio::task::spawn_blocking(move || {
            search_files(
                &root,
                &needle,
                max_preview,
                safe,
                scope_arg.as_deref(),
                cursor,
                content_search,
                limits,
            )
        })
        .await
        {
            Ok(results) => results,
            Err(error) => {
                eprintln!("search: task failed: {error}");
                return error_page(
                    &state,
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "搜索失败，请稍后重试",
                    is_head,
                )
                .await;
            }
        }
    };
    let crumbs = page_crumbs(&state, "", PageKind::Search);
    let gap_crumb = gap_crumb_html(&crumbs);
    let content_search = state.plugins.service(ServiceKind::ContentSearch);
    let body = render_search(
        &state,
        &q,
        scope.as_deref(),
        &results,
        &crumbs,
        content_search,
    )
    .await;
    html_page(
        &state,
        StatusCode::OK,
        Page {
            title: if q.is_empty() {
                "搜索".to_string()
            } else {
                format!("搜索 {q}")
            },
            rel: scope.unwrap_or_default(),
            query: q,
            kind: PageKind::Search,
            body,
            topbar_title: None,
            gap_crumb,
            island_head: None,
        },
        is_head,
    )
    .await
}

#[derive(Default)]
pub(super) struct SearchResults {
    pub(super) groups: Vec<SearchGroup>,
    files: usize,
    folders: usize,
    hits: usize,
    pub(super) more: bool,
    pub(super) next_cursor: usize,
    scanned: usize,
    from_cursor: bool,
    pub(super) truncated: bool,
}

/// Search scans in bounded batches: a large work tree must never block the
/// request until every file has been read. The walker is deterministic, so a
/// cursor can resume from the next entry without re-reading skipped files.
/// The batch budgets themselves are user-tunable `SearchLimits` (#207); the
/// cursor encoding stays a fixed-width stride independent of them.
const SEARCH_CURSOR_STRIDE: usize = 10_000_000;
const SEARCH_MAX_CURSOR: usize = 2 * SEARCH_CURSOR_STRIDE;

pub(super) struct SearchGroup {
    path: String,
    kind: SearchKind,
    name_hit: bool,
    /// A text candidate whose content could not be read or decoded. Its name
    /// hit still needs a link to the containing directory.
    fallback_dir: bool,
    in_scope: bool,
    hits: Vec<SearchHit>,
    truncated: bool,
}

impl SearchGroup {
    fn count(&self) -> usize {
        self.hits.len() + usize::from(self.name_hit)
    }

    /// Ranking order within a scope: folder name, then the real file basename,
    /// then content-only matches. Ancestor directory names never promote a file
    /// into the basename tier (#198).
    fn match_rank(&self) -> u8 {
        if self.kind == SearchKind::Folder {
            0
        } else if self.name_hit {
            1
        } else {
            2
        }
    }
}

struct SearchHit {
    line: usize,
    text: String,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum SearchKind {
    Folder,
    Doc,
    Text,
    File,
}

impl SearchKind {
    fn label(self) -> &'static str {
        match self {
            SearchKind::Folder => "文件夹",
            SearchKind::Doc => "文档",
            SearchKind::Text => "源码",
            SearchKind::File => "文件",
        }
    }

    fn icon(self) -> &'static str {
        match self {
            SearchKind::Folder => icon("folder"),
            SearchKind::Doc => icon("file"),
            SearchKind::Text => icon("code"),
            SearchKind::File => icon("file"),
        }
    }

    fn badge(self) -> &'static str {
        match self {
            SearchKind::Folder => "folder",
            SearchKind::Doc => "doc",
            SearchKind::Text => "text",
            SearchKind::File => "file",
        }
    }

    fn rank(self) -> u8 {
        match self {
            SearchKind::Folder => 0,
            SearchKind::Doc => 1,
            SearchKind::Text => 2,
            SearchKind::File => 3,
        }
    }
}

pub(super) fn search_scope_input(dir: Option<&str>) -> String {
    match dir.filter(|value| !value.is_empty()) {
        Some(dir) => format!(
            "<input type=\"hidden\" name=\"dir\" value=\"{}\">",
            escape_html(dir)
        ),
        None => String::new(),
    }
}

fn search_page_form(q: &str, dir: Option<&str>, content_search: bool) -> String {
    let placeholder = if content_search {
        "搜索文件名和内容"
    } else {
        "搜索文件名"
    };
    format!(
        "<form class=\"search-page-form\" action=\"/search\" method=\"get\" role=\"search\" \
         data-loading-scene=\"search\">\
         <input type=\"hidden\" name=\"__mirador\" value=\"search\">{}\
         <input type=\"search\" name=\"q\" value=\"{}\" placeholder=\"{placeholder}\" \
         aria-label=\"{placeholder}\" autocomplete=\"off\">\
         <button class=\"action primary\" type=\"submit\">{}<span>搜索</span></button></form>",
        search_scope_input(dir),
        escape_html(q),
        icon("search")
    )
}

fn search_meta_badge(key: &str, icon_name: &str, label: &str) -> String {
    format!(
        "<span class=\"badge\" data-meta=\"{key}\">{}<span class=\"badge-label\">{}</span></span>",
        icon(icon_name),
        escape_html(label)
    )
}

/// Search page header. Totals are only presented as exact when the whole scan
/// finished without truncation and started at the beginning; a partial batch or
/// a cursor page shows "已显示 …" counts instead of pretending they are totals.
fn search_result_head(q: &str, results: &SearchResults, form: &str) -> String {
    let exact = !results.more && !results.truncated && !results.from_cursor;
    let prefix = if exact { "" } else { "已显示 " };
    let mut meta = search_meta_badge(
        "files",
        "folder",
        &format!("{prefix}{} 个文件", results.files),
    );
    if results.folders > 0 {
        meta.push_str(&search_meta_badge(
            "folders",
            "folder",
            &format!("{prefix}{} 个文件夹", results.folders),
        ));
    }
    meta.push_str(&search_meta_badge(
        "hits",
        "format_list_bulleted",
        &format!("{prefix}{} 条结果", results.hits),
    ));
    format!(
        "<header class=\"page-head search-head\"><div class=\"head-inner page-head-inner has-aside\">\
         <div class=\"grow\"><h1>搜索 “{}”</h1>\
         <div class=\"page-meta\" data-search-exact=\"{}\">{meta}</div></div>{form}</div></header>",
        escape_html(q),
        if exact { "1" } else { "0" },
    )
}

/// Split the displayed path so the client can highlight basename and directory
/// segments independently without touching icons or badges. Folder results keep
/// a trailing slash so they read as directories.
fn split_result_path(group: &SearchGroup) -> (String, String) {
    let (dir, name) = match group.path.rsplit_once('/') {
        Some((dir, name)) => (format!("{dir}/"), name.to_string()),
        None => (String::new(), group.path.clone()),
    };
    let name = if group.kind == SearchKind::Folder {
        format!("{name}/")
    } else {
        name
    };
    (dir, name)
}

async fn search_group_html(state: &AppState, group: &SearchGroup) -> String {
    let (dir, name) = split_result_path(group);
    let display = format!("{dir}{name}");
    let href = if group.fallback_dir {
        let dir = group.path.rsplit_once('/').map_or("", |(dir, _)| dir);
        if dir.is_empty() {
            "/".to_string()
        } else {
            format!("/{}/", encode_path(dir))
        }
    } else {
        match group.kind {
            SearchKind::Folder => format!("/{}/", encode_path(&group.path)),
            _ => format!("/{}", encode_path(&group.path)),
        }
    };
    let return_attrs = if group.fallback_dir {
        format!(
            " data-return-dir=\"{}\" data-return-file=\"{}\"",
            escape_html(&href),
            escape_html(&name)
        )
    } else {
        String::new()
    };
    let match_kind = match group.kind {
        SearchKind::Folder => "folder",
        _ if group.name_hit => "name",
        _ => "content",
    };
    let count = group.count();
    let count_label = if group.truncated {
        format!("{count}+ 条结果")
    } else {
        format!("{count} 条结果")
    };
    let truncated_attr = if group.truncated {
        " data-truncated=\"1\""
    } else {
        ""
    };
    let link_scene = if group.fallback_dir || group.kind == SearchKind::Folder {
        Some("generic")
    } else if matches!(group.kind, SearchKind::Doc | SearchKind::Text) {
        Some("preview")
    } else {
        super::routing::file_link_scene(state, &state.root.join(&group.path), true).await
    };
    let scene_attr = link_scene
        .map(|scene| format!(" data-loading-scene=\"{scene}\""))
        .unwrap_or_default();
    let mut html = format!(
        "<section class=\"result-group\" data-kind=\"{}\" data-match=\"{match_kind}\" data-hits=\"{count}\"{truncated_attr}>\
         <a class=\"result-head\" href=\"{}\"{}{} aria-label=\"打开 {}\">\
         <span class=\"path\">{}<span class=\"result-path\"><span class=\"result-dir\">{}</span><span class=\"result-name\">{}</span></span></span>\
         <span class=\"badge badge-{}\">{}</span><span class=\"badge\">{}</span></a>",
        group.kind.badge(),
        escape_html(&href),
        return_attrs,
        scene_attr.as_str(),
        escape_html(&display),
        group.kind.icon(),
        escape_html(&dir),
        escape_html(&name),
        group.kind.badge(),
        group.kind.label(),
        escape_html(&count_label),
    );
    for hit in &group.hits {
        let href = match group.kind {
            SearchKind::Doc => format!("/{}#L{}", encode_path(&group.path), hit.line),
            SearchKind::Text if html_plugin::is_html_rel(&group.path) => {
                format!("/{}?raw=1#L{}", encode_path(&group.path), hit.line)
            }
            _ => format!("/{}#L{}", encode_path(&group.path), hit.line),
        };
        let href = escape_html(&href);
        html.push_str(&format!(
            "<a class=\"hit\" href=\"{href}\"{scene_attr} aria-label=\"打开 {} 第 {} 行\">\
             <div class=\"hit-top\"><span>第 {} 行</span></div>\
             <p class=\"hit-snippet\">{}</p></a>",
            escape_html(&group.path),
            hit.line,
            hit.line,
            escape_html(&hit.text),
            scene_attr = scene_attr
        ));
    }
    html.push_str("</section>");
    html
}

async fn render_search(
    state: &AppState,
    q: &str,
    dir: Option<&str>,
    results: &SearchResults,
    crumbs: &str,
    content_search: bool,
) -> String {
    let form = search_page_form(q, dir, content_search);
    if q.is_empty() {
        let subtitle = if content_search {
            "搜索文件名和内容，支持 Markdown 与文本文件。"
        } else {
            "只搜索文件名；启用内容搜索插件后会同时扫描可识别文本内容。"
        };
        let head = PageHead::new("search-head", crumbs, "搜索")
            .subtitle(subtitle)
            .aside(form);
        return format!(
            "<div class=\"content-card\">{head}<div class=\"page-body\">\
             <div class=\"empty-state\">{}<div>在上方输入关键词开始搜索。</div></div></div></div>",
            icon("search"),
            head = head.render()
        );
    }
    let exact = !results.more && !results.truncated && !results.from_cursor;
    let head = search_result_head(q, results, &form);
    let mut body = format!(
        "<div class=\"content-card\">{head}<div class=\"page-body\" data-search-state=\"{}\"{}{}{}>",
        if exact { "exact" } else { "partial" },
        if results.more {
            " data-search-more=\"1\""
        } else {
            ""
        },
        if results.truncated {
            " data-search-truncated=\"1\""
        } else {
            ""
        },
        if results.from_cursor {
            " data-search-from-cursor=\"1\""
        } else {
            ""
        },
    );
    if results.groups.is_empty() {
        if results.more {
            body.push_str(&format!(
                "<div class=\"empty-state\">{}<div>这一轮搜索了 {} 个文件，暂未找到。请换一个更短的关键词。</div></div>",
                icon("search"),
                results.scanned
            ));
        } else {
            body.push_str(&format!(
                "<div class=\"empty-state\">{}<div>没有找到相关内容。请换一个更短的关键词。</div></div>",
                icon("search")
            ));
        }
    } else {
        for group in &results.groups {
            body.push_str(&search_group_html(state, group).await);
        }
    }
    if results.more {
        let more_href = match dir.filter(|value| !value.is_empty()) {
            Some(dir) => format!(
                "/search?__mirador=search&q={}&dir={}&cursor={}",
                utf8_percent_encode(q, NON_ALPHANUMERIC),
                utf8_percent_encode(dir, NON_ALPHANUMERIC),
                results.next_cursor
            ),
            None => format!(
                "/search?__mirador=search&q={}&cursor={}",
                utf8_percent_encode(q, NON_ALPHANUMERIC),
                results.next_cursor
            ),
        };
        let truncated_attr = if results.truncated {
            " data-search-truncated=\"1\""
        } else {
            ""
        };
        body.push_str(&format!(
            "<div class=\"search-more-wrap\" data-search-more=\"1\"{truncated_attr}>\
             <p class=\"search-note\">这一轮搜索了 {} 个文件，还有更多文件未搜索。</p>\
             <a class=\"action search-more\" href=\"{}\">{}<span>继续搜索</span></a></div>",
            results.scanned,
            escape_html(&more_href),
            icon("search")
        ));
    }
    body.push_str("</div></div>");
    body
}

/// Normalize a `dir` search scope: relative path under the root, no hidden or
/// skipped directory segments. Invalid values are ignored (global search).
fn search_scope_rel(root: &Path, raw: &str) -> Option<String> {
    let trimmed = raw.trim_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    let parts = nav_path_parts(trimmed, false)?;
    let mut path = root.to_path_buf();
    for part in &parts {
        path.push(part);
    }
    let canonical = std::fs::canonicalize(&path).ok()?;
    if !canonical.starts_with(root) || !canonical.is_dir() {
        return None;
    }
    Some(parts.join("/"))
}

/// Top-bar search scope for a page. Only real, searchable directories keep a
/// `dir`; archive virtual paths and hidden/skipped directories fall back to
/// global search so the URL and form agree (#188).
pub(super) fn page_search_dir(root: &Path, kind: PageKind, rel: &str) -> String {
    let dir = match kind {
        PageKind::Dir => rel.trim_end_matches('/').to_string(),
        PageKind::Doc | PageKind::Source => rel
            .rsplit_once('/')
            .map(|(dir, _)| dir.to_string())
            .unwrap_or_default(),
        PageKind::Search => rel.to_string(),
        PageKind::Other => String::new(),
    };
    search_scope_rel(root, &dir).unwrap_or_default()
}

fn search_fallback_location(q: &str, cursor: usize) -> String {
    let mut location = format!(
        "/search?__mirador=search&q={}",
        utf8_percent_encode(q, NON_ALPHANUMERIC)
    );
    if cursor > 0 {
        location.push_str(&format!("&cursor={cursor}"));
    }
    location
}

fn search_redirect(location: &str) -> Response {
    Response::builder()
        .status(StatusCode::FOUND)
        .header(header::LOCATION, location)
        .header(header::CONTENT_LENGTH, "0")
        .header("X-Content-Type-Options", "nosniff")
        .body(Body::empty())
        .unwrap()
}

fn encode_search_cursor(phase: u8, index: usize) -> usize {
    phase as usize * SEARCH_CURSOR_STRIDE + index
}

fn decode_search_cursor(cursor: usize, has_scope: bool) -> (u8, usize) {
    if cursor == 0 {
        return (if has_scope { 0 } else { 1 }, 0);
    }
    let phase = (cursor / SEARCH_CURSOR_STRIDE).min(2) as u8;
    let index = cursor % SEARCH_CURSOR_STRIDE;
    if phase == 0 && !has_scope {
        (1, 0)
    } else {
        (phase, index)
    }
}

fn search_folder_group(
    entry: &walkdir::DirEntry,
    root: &Path,
    needle: &str,
    in_scope: bool,
) -> Option<SearchGroup> {
    if entry.depth() == 0 || !entry.file_type().is_dir() {
        return None;
    }
    let name = entry.file_name().to_string_lossy().to_lowercase();
    if !name.contains(needle) {
        return None;
    }
    let rel = entry
        .path()
        .strip_prefix(root)
        .unwrap_or(entry.path())
        .to_string_lossy()
        .replace('\\', "/");
    Some(SearchGroup {
        path: rel,
        kind: SearchKind::Folder,
        name_hit: true,
        fallback_dir: false,
        in_scope,
        hits: Vec::new(),
        truncated: false,
    })
}

/// Scan one file: basename hits (including binary/oversized files) and content
/// hits for searchable text. `truncated` records dropped matches so the page
/// never presents capped counts as exact totals.
#[allow(clippy::too_many_arguments)]
fn search_file_group(
    entry: &walkdir::DirEntry,
    root: &Path,
    needle: &str,
    max_preview: u64,
    content_search: bool,
    in_scope: bool,
    limits: SearchLimits,
    total_hits: &mut usize,
    truncated: &mut bool,
) -> Option<SearchGroup> {
    let rel = entry
        .path()
        .strip_prefix(root)
        .unwrap_or(entry.path())
        .to_string_lossy()
        .replace('\\', "/");
    let ext = entry
        .path()
        .extension()
        .and_then(OsStr::to_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    let is_doc = content_search && (ext == "md" || ext == "markdown");
    let text_candidate = content_search && (is_doc || search_text_candidate(entry.path()));
    let kind = if is_doc {
        SearchKind::Doc
    } else if text_candidate {
        SearchKind::Text
    } else {
        SearchKind::File
    };
    let name_hit = entry
        .file_name()
        .to_string_lossy()
        .to_lowercase()
        .contains(needle);
    let mut hits = Vec::new();
    let mut file_truncated = false;
    let mut fallback_dir = false;
    if text_candidate
        && (max_preview == 0
            || entry
                .metadata()
                .map(|meta| meta.len() <= max_preview)
                .unwrap_or(false))
    {
        let decoded = std::fs::read(entry.path())
            .ok()
            .and_then(|bytes| encoding::decode(&bytes, true));
        let Some(decoded) = decoded else {
            fallback_dir = name_hit;
            return name_hit.then_some(SearchGroup {
                path: rel,
                kind,
                name_hit,
                fallback_dir,
                in_scope,
                hits,
                truncated: file_truncated,
            });
        };
        for (index, line) in decoded.text.lines().enumerate() {
            if !line.to_lowercase().contains(needle) {
                continue;
            }
            if *total_hits >= limits.max_hits {
                *truncated = true;
                break;
            }
            if hits.len() >= limits.hits_per_file {
                file_truncated = true;
                break;
            }
            let snippet: String = line.trim().chars().take(240).collect();
            hits.push(SearchHit {
                line: index + 1,
                text: snippet,
            });
            *total_hits += 1;
            if *total_hits >= limits.max_hits {
                *truncated = true;
                break;
            }
        }
    }
    if file_truncated {
        *truncated = true;
    }
    if name_hit || !hits.is_empty() {
        Some(SearchGroup {
            path: rel,
            kind,
            name_hit,
            fallback_dir,
            in_scope,
            hits,
            truncated: file_truncated,
        })
    } else {
        None
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn search_files(
    root: &Path,
    needle: &str,
    max_preview: u64,
    safe: bool,
    scope_raw: Option<&str>,
    cursor: usize,
    content_search: bool,
    limits: SearchLimits,
) -> SearchResults {
    let needle = needle.to_lowercase();
    let started = Instant::now();
    let scan_time_limit = Duration::from_millis(limits.scan_time_ms);
    let scope_rel = scope_raw.and_then(|raw| search_scope_rel(root, raw));
    let scope_dir = scope_rel.as_ref().map(|rel| root.join(rel));
    let has_scope = scope_dir.is_some();
    let from_cursor = cursor > 0;
    let (mut phase, mut local) = decode_search_cursor(cursor, has_scope);
    let mut groups: Vec<SearchGroup> = Vec::new();
    let mut total_hits = 0usize;
    let mut scanned = 0usize;
    let mut consumed = local;
    let mut stopped_early = false;
    let mut truncated = false;
    let mut last_phase = phase;

    'phases: while phase <= 1 {
        last_phase = phase;
        let walk_root = if phase == 0 {
            scope_dir.clone().unwrap_or_else(|| root.to_path_buf())
        } else {
            root.to_path_buf()
        };
        let skip_dir = scope_dir.clone();
        let walker = WalkDir::new(&walk_root)
            .follow_links(false)
            .sort_by_file_name()
            .into_iter()
            .filter_entry(|entry| {
                if skipped_search_entry(entry) {
                    return false;
                }
                if phase == 1
                    && entry.depth() > 0
                    && skip_dir.as_ref().is_some_and(|dir| entry.path() == dir)
                {
                    return false;
                }
                true
            });
        let mut exhausted = true;
        for (index, entry) in walker.flatten().enumerate() {
            if index < local {
                continue;
            }
            if scanned >= limits.scan_files || started.elapsed() >= scan_time_limit {
                stopped_early = true;
                exhausted = false;
                break;
            }
            consumed = index + 1;
            if entry.file_type().is_dir() {
                if let Some(group) = search_folder_group(&entry, root, &needle, phase == 0) {
                    groups.push(group);
                    if groups.len() >= limits.max_groups {
                        stopped_early = true;
                        exhausted = false;
                        break;
                    }
                }
                continue;
            }
            if !entry.file_type().is_file() {
                continue;
            }
            if safe && !allowed_in_safe_mode(entry.path()) {
                continue;
            }
            scanned += 1;
            let group = search_file_group(
                &entry,
                root,
                &needle,
                max_preview,
                content_search,
                phase == 0,
                limits,
                &mut total_hits,
                &mut truncated,
            );
            if let Some(group) = group {
                groups.push(group);
                if groups.len() >= limits.max_groups || total_hits >= limits.max_hits {
                    stopped_early = true;
                    exhausted = false;
                    break;
                }
            }
        }
        if stopped_early && !exhausted {
            break 'phases;
        }
        phase += 1;
        local = 0;
        consumed = 0;
    }
    let saved_phase = if stopped_early { last_phase } else { 1 };
    let next_cursor = encode_search_cursor(saved_phase, consumed);
    groups.sort_by(|a, b| {
        b.in_scope
            .cmp(&a.in_scope)
            .then_with(|| a.match_rank().cmp(&b.match_rank()))
            .then_with(|| a.kind.rank().cmp(&b.kind.rank()))
            .then_with(|| a.path.to_lowercase().cmp(&b.path.to_lowercase()))
    });
    let folders = groups
        .iter()
        .filter(|group| group.kind == SearchKind::Folder)
        .count();
    let files = groups.len() - folders;
    let hits = groups.iter().map(SearchGroup::count).sum();
    SearchResults {
        groups,
        files,
        folders,
        hits,
        more: stopped_early,
        next_cursor,
        scanned,
        from_cursor,
        truncated,
    }
}

fn search_known_binary(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(OsStr::to_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    IMAGE_EXT.contains(&ext.as_str())
        || ext == "pdf"
        || media_plugin::media_kind(path).is_some()
        || archive::ArchiveKind::detect(path).is_some()
        || matches!(
            ext.as_str(),
            "woff"
                | "woff2"
                | "ttf"
                | "otf"
                | "eot"
                | "wasm"
                | "exe"
                | "dll"
                | "so"
                | "dylib"
                | "bin"
                | "class"
                | "o"
                | "a"
                | "lib"
                | "icns"
                | "sqlite"
                | "db"
                | "pyc"
                | "pyo"
                | "tar"
                | "gz"
                | "bz2"
                | "xz"
                | "zst"
                | "7z"
                | "rar"
        )
}

fn search_text_candidate(path: &Path) -> bool {
    if search_known_binary(path) {
        return false;
    }
    let name = path.file_name().and_then(OsStr::to_str).unwrap_or("");
    let ext = path
        .extension()
        .and_then(OsStr::to_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    ext == "md" || is_text_ext(&ext) || is_text_name(name) || sniff_text_sync(path).unwrap_or(false)
}

fn sniff_text_sync(path: &Path) -> Option<bool> {
    use std::io::Read;
    let mut file = std::fs::File::open(path).ok()?;
    let mut buffer = [0u8; 512];
    let read = file.read(&mut buffer).ok()?;
    let prefix = &buffer[..read];
    if encoding::is_unsupported_utf32(prefix) {
        return Some(false);
    }
    if encoding::has_utf16_bom(prefix) {
        return Some(true);
    }
    Some(!prefix.contains(&0))
}

fn skipped_search_entry(entry: &walkdir::DirEntry) -> bool {
    if !entry.file_type().is_dir() || entry.depth() == 0 {
        return false;
    }
    let name = entry.file_name().to_string_lossy();
    name.starts_with('.') || SKIP_DIRS.contains(&name.as_ref())
}
