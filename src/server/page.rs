//! Page shell and `PageHead` subdomain: page kinds, document/page head
//! builders, top bar and breadcrumb chrome, metadata/actions and error pages.
//!
//! Moved out of `server.rs` as part of #174 (page shell / PageHead subdomain).
//! Behaviour, markup, copy and icon mappings are unchanged.

use super::*;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum PageKind {
    Dir,
    Doc,
    Source,
    Search,
    Other,
}

pub(super) struct Page {
    pub(super) title: String,
    pub(super) rel: String,
    pub(super) query: String,
    pub(super) kind: PageKind,
    pub(super) body: String,
    pub(super) topbar_title: Option<String>,
    pub(super) gap_crumb: Option<String>,
    pub(super) island_head: Option<String>,
}

pub(super) fn icon(name: &str) -> &'static str {
    match name {
        "search" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"search\" aria-hidden=\"true\"></span>"
        }
        "chevron" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"chevron_right\" aria-hidden=\"true\"></span>"
        }
        "folder" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"folder\" aria-hidden=\"true\"></span>"
        }
        "file" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"draft\" aria-hidden=\"true\"></span>"
        }
        "code" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"code\" aria-hidden=\"true\"></span>"
        }
        "download" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"download\" aria-hidden=\"true\"></span>"
        }
        "image" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"image\" aria-hidden=\"true\"></span>"
        }
        "print" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"print\" aria-hidden=\"true\"></span>"
        }
        "close" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"close\" aria-hidden=\"true\"></span>"
        }
        "copy" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"content_copy\" aria-hidden=\"true\"></span>"
        }
        "check" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"check\" aria-hidden=\"true\"></span>"
        }
        "more" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"more_vert\" aria-hidden=\"true\"></span>"
        }
        "more-horiz" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"more_horiz\" aria-hidden=\"true\"></span>"
        }
        "info" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"info\" aria-hidden=\"true\"></span>"
        }
        "home" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"home\" aria-hidden=\"true\"></span>"
        }
        "panel" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"menu\" aria-hidden=\"true\"></span>"
        }
        "palette" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"palette\" aria-hidden=\"true\"></span>"
        }
        "sun" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"light_mode\" aria-hidden=\"true\"></span>"
        }
        "moon" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"dark_mode\" aria-hidden=\"true\"></span>"
        }
        "monitor" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"computer\" aria-hidden=\"true\"></span>"
        }
        "arrow-left" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"arrow_back\" aria-hidden=\"true\"></span>"
        }
        "book" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"visibility\" aria-hidden=\"true\"></span>"
        }
        "lock" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"lock\" aria-hidden=\"true\"></span>"
        }
        "file-search" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"find_in_page\" aria-hidden=\"true\"></span>"
        }
        "external" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"open_in_new\" aria-hidden=\"true\"></span>"
        }
        "shield" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"verified_user\" aria-hidden=\"true\"></span>"
        }
        "file-code" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"code_blocks\" aria-hidden=\"true\"></span>"
        }
        "description" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"description\" aria-hidden=\"true\"></span>"
        }
        "database" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"database\" aria-hidden=\"true\"></span>"
        }
        "translate" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"translate\" aria-hidden=\"true\"></span>"
        }
        "format_list_numbered" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"format_list_numbered\" aria-hidden=\"true\"></span>"
        }
        "format_align_left" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"format_align_left\" aria-hidden=\"true\"></span>"
        }
        "format_list_bulleted" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"format_list_bulleted\" aria-hidden=\"true\"></span>"
        }
        "schedule" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"schedule\" aria-hidden=\"true\"></span>"
        }
        "folder_zip" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"folder_zip\" aria-hidden=\"true\"></span>"
        }
        "html" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"html\" aria-hidden=\"true\"></span>"
        }
        "css" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"css\" aria-hidden=\"true\"></span>"
        }
        "table_chart" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"table_chart\" aria-hidden=\"true\"></span>"
        }
        "picture_as_pdf" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"picture_as_pdf\" aria-hidden=\"true\"></span>"
        }
        "slideshow" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"slideshow\" aria-hidden=\"true\"></span>"
        }
        "data_object" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"data_object\" aria-hidden=\"true\"></span>"
        }
        "music_note" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"music_note\" aria-hidden=\"true\"></span>"
        }
        "movie" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"movie\" aria-hidden=\"true\"></span>"
        }
        "text_fields" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"text_fields\" aria-hidden=\"true\"></span>"
        }
        "markdown" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"markdown\" aria-hidden=\"true\"></span>"
        }
        "article" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"article\" aria-hidden=\"true\"></span>"
        }
        "file_json" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"file_json\" aria-hidden=\"true\"></span>"
        }
        "javascript" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"javascript\" aria-hidden=\"true\"></span>"
        }
        "terminal" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"terminal\" aria-hidden=\"true\"></span>"
        }
        "photo" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"photo\" aria-hidden=\"true\"></span>"
        }
        "error" => {
            "<span class=\"icon material-symbols-rounded\" data-icon=\"error\" aria-hidden=\"true\"></span>"
        }
        _ => "",
    }
}

pub(super) fn root_name(state: &AppState) -> String {
    state
        .root
        .file_name()
        .and_then(OsStr::to_str)
        .filter(|name| !name.is_empty())
        .unwrap_or("docs")
        .to_string()
}

fn crumbs_html(rel: &str, kind: PageKind) -> String {
    if kind == PageKind::Search {
        return "<span class=\"current\">搜索</span>".to_string();
    }
    if kind == PageKind::Other {
        return String::new();
    }
    let parts: Vec<&str> = rel.split('/').filter(|part| !part.is_empty()).collect();
    if parts.is_empty() {
        return String::new();
    }
    let mut html = String::new();
    let mut accumulated = String::new();
    for (index, part) in parts.iter().enumerate() {
        if index > 0 {
            html.push_str(icon("chevron"));
        }
        accumulated.push('/');
        accumulated.push_str(part);
        if index + 1 == parts.len() {
            html.push_str("<span class=\"current\">");
            html.push_str(&escape_html(part));
            html.push_str("</span>");
        } else {
            html.push_str("<a href=\"");
            html.push_str(&escape_html(&encode_path(&accumulated)));
            html.push_str("/\">");
            html.push_str(&escape_html(part));
            html.push_str("</a>");
        }
    }
    html
}

pub(super) fn page_crumbs(state: &AppState, rel: &str, kind: PageKind) -> String {
    let root = format!("<a href=\"/\">{}</a>", escape_html(&root_name(state)));
    let tail = crumbs_html(rel, kind);
    if tail.is_empty() {
        format!("{}{root}", icon("folder"))
    } else {
        format!("{}{root}{}{tail}", icon("folder"), icon("chevron"))
    }
}

/// Material Symbols ligature name for a page-meta icon key.
fn meta_symbol(name: &str) -> &'static str {
    match name {
        "description" | "book" => "description",
        "database" => "database",
        "translate" => "translate",
        "format_list_numbered" => "format_list_numbered",
        "format_list_bulleted" => "format_list_bulleted",
        "schedule" => "schedule",
        "folder" => "folder",
        "code" => "code",
        _ => "description",
    }
}

/// A single badge in a page header, e.g. `Markdown`, `3.1 KB`, `UTF-8`.
pub(super) struct PageMeta {
    icon: Option<&'static str>,
    label: String,
    class: Option<&'static str>,
    title: Option<String>,
}

impl PageMeta {
    pub(super) fn with_icon(icon: &'static str, label: impl Into<String>) -> Self {
        Self {
            icon: Some(icon),
            label: label.into(),
            class: None,
            title: None,
        }
    }

    pub(super) fn class(mut self, class: &'static str) -> Self {
        self.class = Some(class);
        self
    }

    pub(super) fn title(mut self, title: impl Into<String>) -> Self {
        self.title = Some(title.into());
        self
    }

    /// Island-head meta chip. The icon is rendered through CSS `attr(data-icon)`
    /// so `textContent` stays clean for copy/search probes.
    fn render_text(&self) -> String {
        let class = self
            .class
            .map(|class| format!(" {class}"))
            .unwrap_or_default();
        let primary = self
            .class
            .map(|class| class.contains("doc-kind") || class.contains("source-kind"))
            .unwrap_or(false);
        let chip = if primary {
            " meta-chip meta-chip--primary"
        } else {
            " meta-chip"
        };
        let icon_attr = self
            .icon
            .map(|icon| format!(" data-icon=\"{}\"", meta_symbol(icon)))
            .unwrap_or_default();
        let title = self
            .title
            .as_deref()
            .map(|title| format!(" title=\"{}\"", escape_html(title)))
            .unwrap_or_default();
        format!(
            "<span class=\"island-meta-item{class}{chip}\"{icon_attr}{title}>{label}</span>",
            label = escape_html(&self.label)
        )
    }

    fn render(&self) -> String {
        let icon = self.icon.map(icon).unwrap_or_default();
        let class = self
            .class
            .map(|class| format!(" {class}"))
            .unwrap_or_default();
        let title = self
            .title
            .as_ref()
            .map(|title| format!(" title=\"{}\"", escape_html(title)))
            .unwrap_or_default();
        format!(
            "<span class=\"badge{class}\"{title}>{icon}<span>{label}</span></span>",
            label = escape_html(&self.label)
        )
    }
}

/// A link or button in the right-hand action area of a page header.
pub(super) enum PageAction {
    Link {
        href: String,
        label: &'static str,
        icon: &'static str,
        primary: bool,
        aria: Option<&'static str>,
    },
    Button {
        id: &'static str,
        label: &'static str,
        icon: &'static str,
        class: Option<&'static str>,
        aria: Option<&'static str>,
        data: Vec<(&'static str, String)>,
    },
}

impl PageAction {
    pub(super) fn link(href: impl Into<String>, label: &'static str, icon: &'static str) -> Self {
        Self::Link {
            href: href.into(),
            label,
            icon,
            primary: false,
            aria: None,
        }
    }

    pub(super) fn button(id: &'static str, label: &'static str, icon: &'static str) -> Self {
        Self::Button {
            id,
            label,
            icon,
            class: None,
            aria: None,
            data: Vec::new(),
        }
    }

    pub(super) fn aria(mut self, aria: &'static str) -> Self {
        match &mut self {
            Self::Link { aria: slot, .. } | Self::Button { aria: slot, .. } => {
                *slot = Some(aria);
            }
        }
        self
    }

    pub(super) fn class(mut self, class: &'static str) -> Self {
        if let Self::Button { class: slot, .. } = &mut self {
            *slot = Some(class);
        }
        self
    }

    pub(super) fn data(mut self, name: &'static str, value: impl Into<String>) -> Self {
        if let Self::Button { data, .. } = &mut self {
            data.push((name, value.into()));
        }
        self
    }

    fn render(&self) -> String {
        match self {
            Self::Link {
                href,
                label,
                icon: icon_name,
                primary,
                aria,
            } => format!(
                "<a class=\"action{primary}\" href=\"{href}\" data-tip=\"{label}\"{aria}>\
                 {icon}<span>{label}</span></a>",
                primary = if *primary { " primary" } else { "" },
                href = escape_html(href),
                aria = aria
                    .map(|aria| format!(" aria-label=\"{}\"", escape_html(aria)))
                    .unwrap_or_else(|| format!(" aria-label=\"{}\"", escape_html(label))),
                icon = icon(icon_name),
                label = escape_html(label)
            ),
            Self::Button {
                id,
                label,
                icon: icon_name,
                class,
                aria,
                data,
            } => {
                let data = data
                    .iter()
                    .map(|(name, value)| format!(" data-{name}=\"{}\"", escape_html(value)))
                    .collect::<String>();
                format!(
                    "<button class=\"action{class}\" type=\"button\" id=\"{id}\" data-tip=\"{label}\"{data}\
                     {aria}>{icon}<span>{label}</span></button>",
                    class = class.map(|class| format!(" {class}")).unwrap_or_default(),
                    aria = aria
                        .map(|aria| format!(" aria-label=\"{}\"", escape_html(aria)))
                        .unwrap_or_else(|| format!(" aria-label=\"{}\"", escape_html(label))),
                    icon = icon(icon_name),
                    label = escape_html(label)
                )
            }
        }
    }
}

/// Topbar "more" menu for page actions.
pub(super) fn gap_crumb_html(crumbs: &str) -> Option<String> {
    if crumbs.is_empty() {
        return None;
    }
    Some(format!(
        "<nav class=\"crumbs\" aria-label=\"面包屑\">{crumbs}</nav>"
    ))
}

/// Sticky top row of the main island: actions on the left, file metadata on
/// the right. The "more" popup is empty by default; the island-head runtime
/// moves the action nodes into it when the row gets too narrow.
pub(super) fn island_head_html(
    actions: &[PageAction],
    meta: &[PageMeta],
    file_tools: bool,
    find_panel_enabled: bool,
) -> Option<String> {
    if actions.is_empty() && meta.is_empty() {
        return None;
    }
    let actions_html = actions.iter().map(PageAction::render).collect::<String>();
    let meta_html = meta
        .iter()
        .map(PageMeta::render_text)
        .collect::<Vec<_>>()
        .join("");
    let find_panel = if file_tools && find_panel_enabled {
        format!(
            "<div class=\"find-panel\" id=\"find-panel\" role=\"search\" aria-label=\"在文件中查找\" hidden>\
             <input id=\"find-input\" class=\"find-input\" type=\"search\" \
             placeholder=\"在文件中查找\" aria-label=\"在文件中查找\" autocomplete=\"off\">\
             <span class=\"find-count\" id=\"find-count\" role=\"status\" aria-live=\"polite\">0/0</span>\
             <button class=\"icon-btn find-prev\" type=\"button\" aria-label=\"上一个匹配\" \
             data-tip=\"上一个\">{chevron}</button>\
             <button class=\"icon-btn find-next\" type=\"button\" aria-label=\"下一个匹配\" \
             data-tip=\"下一个\">{chevron}</button>\
             <button class=\"icon-btn find-close\" type=\"button\" aria-label=\"关闭查找\" \
             data-tip=\"关闭\">{close}</button></div>",
            chevron = icon("chevron"),
            close = icon("close")
        )
    } else {
        String::new()
    };
    let meta_attr = if meta.is_empty() {
        ""
    } else {
        " data-has-meta=\"1\""
    };
    Some(format!(
        "<div class=\"island-head\"{meta_attr}><div class=\"island-actions\">{actions_html}</div>\
         <div class=\"more-menu island-more\"><button class=\"icon-btn more-btn\" type=\"button\" \
         aria-label=\"更多\" data-tip=\"更多\" aria-expanded=\"false\">{more}\
         <span class=\"more-label\">更多</span></button>\
         <div class=\"more-panel\" hidden><div class=\"page-actions\"></div></div></div>\
         <div class=\"island-meta\">{meta_html}</div>\
         <div class=\"more-menu island-meta-menu\"><button class=\"icon-btn more-btn meta-btn\" type=\"button\" \
         aria-label=\"文件信息\" data-tip=\"信息\" aria-expanded=\"false\">{info}\
         <span class=\"more-label\">信息</span></button>\
         <div class=\"more-panel meta-panel\" hidden><div class=\"meta-panel-body\"></div></div></div>\
         {find_panel}</div>",
        more = icon("more-horiz"),
        info = icon("info")
    ))
}

/// Shared header for Markdown, source, directory and search pages.
///
/// The builder owns the common structure (crumbs, title, meta badges,
/// actions) so the four page types cannot drift apart again. The caller owns
/// the surrounding card element and the page body.
pub(super) struct PageHead {
    kind: &'static str,
    crumbs: String,
    title: String,
    subtitle: Option<String>,
    meta: Vec<PageMeta>,
    actions: Vec<PageAction>,
    aside: Option<String>,
    island_layout: bool,
    title_in_topbar: bool,
    file_tools: bool,
    find_panel: bool,
}

impl PageHead {
    pub(super) fn new(kind: &'static str, crumbs: &str, title: impl Into<String>) -> Self {
        Self {
            kind,
            crumbs: crumbs.to_string(),
            title: title.into(),
            subtitle: None,
            meta: Vec::new(),
            actions: Vec::new(),
            aside: None,
            island_layout: false,
            title_in_topbar: false,
            file_tools: false,
            find_panel: true,
        }
    }

    /// Move the file title to the centered topbar slot.
    pub(super) fn topbar_title(mut self) -> Self {
        self.title_in_topbar = true;
        self
    }

    /// Move the metadata and actions into the sticky row at the top of the
    /// main island. The breadcrumb is rendered by [`render_gap_crumb`].
    pub(super) fn island(mut self) -> Self {
        self.island_layout = true;
        self
    }

    /// Enable the in-file search panel and the copy-full-text action.
    pub(super) fn file_tools(mut self) -> Self {
        self.file_tools = true;
        self
    }

    /// Keep copy/full-file tools but omit the in-file find panel.
    pub(super) fn no_find(mut self) -> Self {
        self.find_panel = false;
        self
    }

    pub(super) fn render_island_head(&self) -> Option<String> {
        if !self.island_layout {
            return None;
        }
        island_head_html(&self.actions, &self.meta, self.file_tools, self.find_panel)
    }

    pub(super) fn render_gap_crumb(&self) -> Option<String> {
        gap_crumb_html(&self.crumbs)
    }

    pub(super) fn subtitle(mut self, text: impl Into<String>) -> Self {
        self.subtitle = Some(text.into());
        self
    }

    pub(super) fn meta(mut self, meta: PageMeta) -> Self {
        self.meta.push(meta);
        self
    }

    pub(super) fn action(mut self, action: PageAction) -> Self {
        self.actions.push(action);
        self
    }

    /// Raw markup rendered between the title block and actions (search form).
    pub(super) fn aside(mut self, html: impl Into<String>) -> Self {
        self.aside = Some(html.into());
        self
    }

    pub(super) fn render(&self) -> String {
        let subtitle = self
            .subtitle
            .as_ref()
            .map(|text| format!("<p class=\"page-subtitle\">{}</p>", escape_html(text)))
            .unwrap_or_default();
        let meta = if self.meta.is_empty() || self.island_layout {
            String::new()
        } else {
            format!(
                "<div class=\"page-meta\">{}</div>",
                self.meta.iter().map(PageMeta::render).collect::<String>()
            )
        };
        let actions = if self.actions.is_empty() || self.island_layout {
            String::new()
        } else {
            format!(
                "<div class=\"page-actions\">{}</div>",
                self.actions
                    .iter()
                    .map(PageAction::render)
                    .collect::<String>()
            )
        };
        let inner_class = if self.aside.is_some() {
            "head-inner page-head-inner has-aside"
        } else {
            "head-inner page-head-inner"
        };
        let has_header = !self.title_in_topbar
            || !meta.is_empty()
            || self.aside.is_some()
            || !actions.is_empty();
        if has_header {
            format!(
                "<header class=\"page-head {kind}\"><div class=\"{inner_class}\">\
                 <div class=\"grow\">{title_tag}{subtitle}{meta}</div>{aside}{actions}\
                 </div></header>",
                kind = self.kind,
                title_tag = if self.title_in_topbar {
                    String::new()
                } else {
                    format!("<h1>{}</h1>", escape_html(&self.title))
                },
                aside = self.aside.as_deref().unwrap_or_default()
            )
        } else {
            String::new()
        }
    }
}

fn topbar_search(query: &str, dir: &str, content_search: bool) -> String {
    let placeholder = if content_search {
        "搜索文件名和内容"
    } else {
        "搜索文件名"
    };
    let dir_href = if dir.is_empty() {
        String::new()
    } else {
        format!("&dir={}", utf8_percent_encode(dir, NON_ALPHANUMERIC))
    };
    format!(
        "<div class=\"search-wrap\">\
         <a class=\"icon-btn search-open\" id=\"search-open\" href=\"/search?__mirador=search{dir_href}\" \
         aria-label=\"全局搜索\" data-tip=\"全局搜索\" \
         aria-expanded=\"false\">{search}</a>\
         <div class=\"search-pop\" id=\"search-pop\" hidden>\
         <form class=\"search-form\" id=\"search-form\" action=\"/search\" method=\"get\" role=\"search\">\
         <input type=\"hidden\" name=\"__mirador\" value=\"search\">{dir_input}\
         {search}<input id=\"search-input\" type=\"search\" name=\"q\" value=\"{query}\" \
         placeholder=\"{placeholder}\" aria-label=\"{placeholder}\" autocomplete=\"off\">\
         <button class=\"search-submit\" type=\"submit\">搜索</button></form>\
         <div class=\"search-hint\"><span><kbd class=\"kbd\">Enter</kbd> 打开搜索页</span>\
         <span><kbd class=\"kbd\">Esc</kbd> 关闭</span></div></div></div>",
        search = icon("search"),
        dir_input = search_scope_input(Some(dir)),
        placeholder = placeholder,
        query = escape_html(query)
    )
}

pub(super) async fn html_page(
    state: &AppState,
    status: StatusCode,
    page: Page,
    is_head: bool,
) -> Response {
    let nonce = random_nonce();
    let version = crate::assets::asset_version();
    let search_dir = match page.kind {
        PageKind::Dir => page.rel.trim_end_matches('/').to_string(),
        PageKind::Doc | PageKind::Source => page
            .rel
            .rsplit_once('/')
            .map(|(dir, _)| dir.to_string())
            .unwrap_or_default(),
        PageKind::Search => page.rel.clone(),
        PageKind::Other => String::new(),
    };
    let search = if state.no_search {
        String::new()
    } else {
        topbar_search(
            &page.query,
            &search_dir,
            state.plugins.service(ServiceKind::ContentSearch),
        )
    };
    let is_doc = page.kind == PageKind::Doc;
    let source_lite = page.kind == PageKind::Source && page.body.contains("data-source-lite=\"1\"");
    let shell_class = if is_doc { "shell has-toc" } else { "shell" };
    let toc_rail = if is_doc {
        "<aside class=\"toc-rail\" id=\"toc-rail\" aria-label=\"本页目录\"></aside>".to_string()
    } else {
        String::new()
    };
    let page_class = match page.kind {
        PageKind::Dir => "dir",
        PageKind::Doc => "doc",
        PageKind::Source => "source",
        PageKind::Search => "search",
        PageKind::Other => "other",
    };
    let has_gap_crumb = page.gap_crumb.is_some();
    let has_island_head = page.island_head.is_some();
    let app_class = if has_gap_crumb {
        "app has-gap-crumb"
    } else {
        "app"
    };
    let mut islands = vec!["appearance", "nav"];
    if !state.no_search {
        islands.push("search");
    }
    if has_island_head {
        islands.extend(["islandhead", "more"]);
    }
    if page.kind == PageKind::Dir {
        islands.extend(["dirrows", "dirzip"]);
        if state.plugins.island(IslandKind::Media) {
            islands.push("media");
        }
        if !has_island_head {
            islands.push("more");
        }
    }
    islands.push("totop");
    islands.push("scrollbar");
    if is_doc || page.kind == PageKind::Source {
        islands.push("filetools");
    }
    if is_doc {
        for (enabled, island) in [
            (state.plugins.island(IslandKind::Toc), "toc"),
            (state.plugins.island(IslandKind::Code), "code"),
            (state.plugins.island(IslandKind::LineTarget), "linetarget"),
            (state.plugins.island(IslandKind::Media), "media"),
            (state.plugins.island(IslandKind::Export), "export"),
        ] {
            if enabled {
                islands.push(island);
            }
        }
    }
    // 轻量源码模式不挂 source/minimap 岛：关闭语法高亮、行锚点与 minimap。
    if page.kind == PageKind::Source && !source_lite {
        for (enabled, island) in [
            (state.plugins.island(IslandKind::Source), "source"),
            (state.plugins.island(IslandKind::Minimap), "minimap"),
        ] {
            if enabled {
                islands.push(island);
            }
        }
    }
    let islands = islands.join(" ");
    if let Some(runtime) = state.runtime.as_ref()
        && let Some(record) = instance::read_runtime_record_unchecked(
            &runtime.instance.base_dir,
            &runtime.instance.code,
        )
        && record.kind == instance::InstanceKind::Profile
        && runtime.instance.profile_location().is_none()
        && let Some(config_dir) = record.config_dir.as_ref()
    {
        runtime
            .instance
            .set_profile_location(instance::InstanceLocation {
                config_id: record
                    .config_id
                    .clone()
                    .or_else(|| record.profile.clone())
                    .unwrap_or_else(|| "profile".to_string()),
                config_dir: PathBuf::from(config_dir),
                profile: record.profile.clone(),
            });
    }
    let instance_info = state
        .runtime
        .as_ref()
        .map(|runtime| {
            let code = escape_html(&runtime.instance.code);
            let (kind_key, kind_label, profile_value) = match runtime.instance.profile_location() {
                Some(location) => ("profile", "持久实例", location.display_name()),
                None => ("ephemeral", "临时实例", "无（仅内存配置）".to_string()),
            };
            let kind_class = if kind_key == "profile" { " is-profile" } else { "" };
            let info_icon = icon("info");
            format!(
                "<div class=\"instance-wrap\">\
                 <button class=\"icon-btn instance-toggle\" id=\"instance-toggle\" type=\"button\" \
                 aria-label=\"实例信息\" aria-expanded=\"false\" aria-controls=\"instance-pop\" data-tip=\"实例信息\">{info_icon}</button>\
                 <div class=\"instance-pop\" id=\"instance-pop\" hidden role=\"dialog\" aria-label=\"实例信息\" \
                 data-instance-code=\"{code}\" data-instance-kind=\"{kind_key}\">\
                 <div class=\"instance-head\"><span class=\"instance-head-icon\">{info_icon}</span>\
                 <div class=\"instance-heading\"><span class=\"instance-title\">实例信息</span>\
                 <span class=\"instance-subtitle\">当前运行的 mirador 实例</span></div></div>\
                 <div class=\"instance-rows\">\
                 <div class=\"instance-row\"><span class=\"instance-key\">类型</span>\
                 <span class=\"instance-value\"><span class=\"instance-pill{kind_class}\">{kind_label}</span></span></div>\
                 <div class=\"instance-row\"><span class=\"instance-key\">Profile</span>\
                 <span class=\"instance-value instance-profile\">{profile}</span></div>\
                 <div class=\"instance-row\"><span class=\"instance-key\">运行码</span>\
                 <span class=\"instance-value\"><code class=\"instance-code\">{code}</code></span></div></div>\
                 <p class=\"instance-hint\">在服务器执行 <code>mirador settings-link {code}</code> 生成设置页链接。</p>\
                 </div></div>",
                info_icon = info_icon,
                code = code,
                kind_key = kind_key,
                kind_label = kind_label,
                kind_class = kind_class,
                profile = escape_html(&profile_value),
            )
        })
        .unwrap_or_default();
    let root = escape_html(&root_name(state));
    let current_path = match page.kind {
        PageKind::Dir | PageKind::Doc | PageKind::Source => page.rel.as_str(),
        _ => "",
    };
    let current_is_dir = if page.kind == PageKind::Dir { "1" } else { "0" };
    // highlight.js only matters when the page actually renders code: source
    // pages always, Markdown pages only when the server-rendered body has a
    // <pre> block. Directory/search/trust pages skip the 1 MB bundle.
    let needs_highlight = state.plugins.highlight_enabled()
        && ((page.kind == PageKind::Source && !source_lite)
            || (page.kind == PageKind::Doc && page.body.contains("<pre")));
    let highlight_css = if needs_highlight {
        format!(
            "<link rel=\"stylesheet\" href=\"/_assets/highlight.css?__mirador=asset&v={version}\">"
        )
    } else {
        String::new()
    };
    let highlight_js = if needs_highlight {
        format!(
            "<script nonce=\"{nonce}\" src=\"/_assets/highlight.js?__mirador=asset&v={version}\" defer></script>"
        )
    } else {
        String::new()
    };
    let html = format!(
        "<!doctype html><html lang=\"zh-CN\" class=\"no-js\" data-palette=\"tide\"><head><meta charset=\"utf-8\">\
         {font_preloads}\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
         <meta name=\"description\" content=\"mirador：单文件、零外部请求的离线只读目录与工作区浏览服务器\">\
         <title>{title} · mirador</title>\
         <script nonce=\"{nonce}\">(function(){{var d=document.documentElement;\
         d.classList.remove('no-js');d.classList.add('js');try{{\
         var t=localStorage.getItem('mirador-theme');\
         if(t==='light'||t==='dark'){{d.dataset.theme=t;d.dataset.themeMode=t;}}\
         else if(t==='system'){{d.dataset.themeMode='system';}}\
         var p=localStorage.getItem('mirador-palette');\
         if(p==='fog'||p==='moss'||p==='clay'||p==='dusk'||p==='rose'){{d.dataset.palette=p;}}\
         else{{d.dataset.palette='tide';}}\
         }}catch(e){{}}}})();</script>\
         <link rel=\"stylesheet\" href=\"/_assets/markdown.css?__mirador=asset&v={version}\">\
         {highlight_css}\
         <link rel=\"stylesheet\" href=\"/_assets/app.css?__mirador=asset&v={version}\">\
         <link rel=\"icon\" href=\"data:,\">\
         <script nonce=\"{nonce}\" src=\"/_assets/app.js?__mirador=asset&v={version}\" defer></script>\
         {highlight_js}\
         </head><body data-totop=\"1\" data-page=\"{page_class}\" data-islands=\"{islands}\"{source_lite_attr} \
         data-current-path=\"{current_path}\" data-current-dir=\"{current_is_dir}\">\
         <div class=\"{app_class}\"><header class=\"topbar\">\
         <a class=\"icon-btn brand\" href=\"/\" aria-label=\"返回首页\">{home}</a>\
         <button class=\"icon-btn nav-toggle\" id=\"nav-toggle\" type=\"button\" aria-label=\"打开全站导航\" \
         data-tip=\"全站导航\" aria-expanded=\"false\">{panel}</button>\
         {topbar_title}\
         <div class=\"topbar-actions\">{search}<div class=\"appearance-wrap\">\
         <button class=\"icon-btn appearance-toggle\" id=\"appearance-toggle\" type=\"button\" \
         aria-label=\"外观：Material 3，跟随系统\" aria-expanded=\"false\" aria-controls=\"appearance-pop\" \
         data-tip=\"Material 3 · 跟随系统\">{palette}</button>\
         <div class=\"appearance-pop\" id=\"appearance-pop\" hidden>\
         <div class=\"appearance-group\">\
         <div class=\"appearance-label\" id=\"appearance-style-label\">风格</div>\
         <div class=\"appearance-options\">\
         <button class=\"appearance-opt\" type=\"button\" aria-checked=\"true\" disabled>\
         <span class=\"icon material-symbols-rounded\" data-icon=\"palette\" aria-hidden=\"true\"></span>Material 3</button></div></div>\
         <div class=\"appearance-group\">\
         <div class=\"appearance-label\" id=\"appearance-palette-label\">色板</div>\
         <div class=\"appearance-options palette-options\" role=\"radiogroup\" aria-labelledby=\"appearance-palette-label\">\
         <button class=\"appearance-opt palette-opt\" type=\"button\" role=\"radio\" aria-checked=\"true\" data-palette-opt=\"tide\"><span class=\"palette-dot\" aria-hidden=\"true\"></span>潮蓝</button>\
         <button class=\"appearance-opt palette-opt\" type=\"button\" role=\"radio\" aria-checked=\"false\" data-palette-opt=\"fog\"><span class=\"palette-dot\" aria-hidden=\"true\"></span>雾蓝灰</button>\
         <button class=\"appearance-opt palette-opt\" type=\"button\" role=\"radio\" aria-checked=\"false\" data-palette-opt=\"moss\"><span class=\"palette-dot\" aria-hidden=\"true\"></span>苔绿</button>\
         <button class=\"appearance-opt palette-opt\" type=\"button\" role=\"radio\" aria-checked=\"false\" data-palette-opt=\"clay\"><span class=\"palette-dot\" aria-hidden=\"true\"></span>暖陶</button>\
         <button class=\"appearance-opt palette-opt\" type=\"button\" role=\"radio\" aria-checked=\"false\" data-palette-opt=\"dusk\"><span class=\"palette-dot\" aria-hidden=\"true\"></span>暮紫</button>\
         <button class=\"appearance-opt palette-opt\" type=\"button\" role=\"radio\" aria-checked=\"false\" data-palette-opt=\"rose\"><span class=\"palette-dot\" aria-hidden=\"true\"></span>玫灰</button></div></div>\
         <div class=\"appearance-group\">\
         <div class=\"appearance-label\" id=\"appearance-theme-label\">明暗</div>\
         <div class=\"appearance-options\" role=\"radiogroup\" aria-labelledby=\"appearance-theme-label\">\
         <button class=\"appearance-opt\" type=\"button\" role=\"radio\" aria-checked=\"true\" \
         data-theme-opt=\"system\"><span class=\"icon material-symbols-rounded\" data-icon=\"brightness_auto\" aria-hidden=\"true\"></span>跟随系统</button>\
         <button class=\"appearance-opt\" type=\"button\" role=\"radio\" aria-checked=\"false\" \
         data-theme-opt=\"light\"><span class=\"icon material-symbols-rounded\" data-icon=\"light_mode\" aria-hidden=\"true\"></span>浅色</button>\
         <button class=\"appearance-opt\" type=\"button\" role=\"radio\" aria-checked=\"false\" \
         data-theme-opt=\"dark\"><span class=\"icon material-symbols-rounded\" data-icon=\"dark_mode\" aria-hidden=\"true\"></span>深色</button></div></div>\
         <span class=\"theme-status\" id=\"appearance-status\" role=\"status\" aria-live=\"polite\"></span>\
         </div></div>{instance_info}</div>\
         </header>\
         {gap_crumb}\
         <aside class=\"nav-panel\" id=\"nav-panel\" data-root=\"{root}\" aria-label=\"全站导航\" aria-hidden=\"true\"></aside>\
         <div class=\"nav-scrim\" id=\"nav-scrim\"></div>\
         <div class=\"{shell_class}\" id=\"shell\"><main class=\"main\">{body}</main>{toc_rail}</div></div></body></html>",
        title = escape_html(&page.title),
        nonce = nonce,
        version = version,
        font_preloads = font_preloads(version),
        highlight_css = highlight_css,
        highlight_js = highlight_js,
        source_lite_attr = if source_lite {
            " data-source-lite=\"1\""
        } else {
            ""
        },
        page_class = page_class,
        islands = islands,
        root = root,
        current_path = escape_html(current_path),
        current_is_dir = current_is_dir,
        panel = icon("panel"),
        home = icon("home"),
        app_class = app_class,
        gap_crumb = page
            .gap_crumb
            .as_deref()
            .map(|crumbs| format!("<div class=\"gap-crumb\">{}</div>", crumbs))
            .unwrap_or_default(),
        topbar_title = page
            .topbar_title
            .as_deref()
            .map(|title| format!(
                "<div class=\"topbar-title\"><h1>{}</h1></div>",
                escape_html(title)
            ))
            .unwrap_or_default(),
        search = search,
        shell_class = shell_class,
        toc_rail = toc_rail,
        instance_info = instance_info,
        palette = icon("palette"),
        body = page.body
    );
    let length = html.len();
    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CONTENT_LENGTH, length.to_string())
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff");
    if let Some(csp) = csp_header(state.trust.security_level, &nonce) {
        builder = builder.header("Content-Security-Policy", csp);
    }
    let body = if is_head {
        Body::empty()
    } else {
        Body::from(html)
    };
    builder.body(body).unwrap()
}

pub(super) async fn error_page(
    state: &AppState,
    status: StatusCode,
    message: &str,
    is_head: bool,
) -> Response {
    let title = match status {
        StatusCode::FORBIDDEN => "无法访问",
        StatusCode::BAD_REQUEST | StatusCode::METHOD_NOT_ALLOWED => "请求无法处理",
        StatusCode::NOT_FOUND => "页面不存在",
        StatusCode::PAYLOAD_TOO_LARGE => "无法预览",
        status if status.is_server_error() => "服务异常",
        _ => "请求无法处理",
    };
    let body = format!(
        "<div class=\"content-card\"><div class=\"empty-state\"><div class=\"trust-icon\">{error_icon}</div><h1>{title}</h1>\
         <p>{message}</p><a class=\"action primary\" href=\"/\">返回首页</a></div></div>",
        error_icon = icon("error"),
        title = escape_html(title),
        message = escape_html(message)
    );
    html_page(
        state,
        status,
        Page {
            title: title.to_string(),
            rel: String::new(),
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
