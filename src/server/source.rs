//! Source page subdomain: line-number/gutter markup, chunked source output,
//! source-page head metadata, and language labels.
//!
//! Moved out of `server.rs` as part of #172 (source subdomain). Behaviour,
//! markup and labels are unchanged.

use super::*;
use crate::plugin::FormatProvider;

/// Lines longer than this enable the source island's soft-wrap mode so the
/// browser never has to lay out a multi-million-pixel line box.
const SOFT_WRAP_LINE_CHARS: usize = 4096;

fn source_lines(text: &str, limit: usize) -> (String, String, usize) {
    let mut gutter = String::new();
    let mut code = String::new();
    let mut shown = 0usize;
    for (index, line) in text.split('\n').enumerate() {
        if index >= limit {
            break;
        }
        let number = index + 1;
        let _ = write!(
            gutter,
            "<a id=\"L{number}\" href=\"#L{number}\">{number}</a>"
        );
        escape_html_into(&mut code, line);
        code.push('\n');
        shown = number;
    }
    (gutter, code, shown)
}

/// 轻量源码模式：行号只是纯文本，不生成 #L 锚点，也不交给 source 岛增强。
fn source_lines_plain(text: &str) -> (String, String, usize) {
    let mut gutter = String::new();
    let mut code = String::new();
    let mut shown = 0usize;
    for (index, line) in text.split('\n').enumerate() {
        if index > 0 {
            gutter.push('\n');
        }
        let number = index + 1;
        let _ = write!(gutter, "{number}");
        escape_html_into(&mut code, line);
        code.push('\n');
        shown = number;
    }
    (gutter, code, shown)
}

/// Render the whole source as fixed-height chunks. The server never truncates:
/// offscreen chunks are skipped by the browser through `content-visibility`.
fn source_chunked(text: &str, chunk_lines: usize, code_class: &str) -> (String, usize) {
    let mut out = String::with_capacity(text.len() + text.len() / 8 + 4096);
    let mut lines = text.split('\n');
    let mut number = 0usize;
    loop {
        let start = number + 1;
        let mut gutter = String::with_capacity(chunk_lines * 8);
        let mut code = String::with_capacity(chunk_lines * 48);
        let mut rows = 0usize;
        while rows < chunk_lines {
            let Some(line) = lines.next() else {
                break;
            };
            number += 1;
            rows += 1;
            if rows > 1 {
                gutter.push('\n');
            }
            let _ = write!(gutter, "{number}");
            escape_html_into(&mut code, line);
            code.push('\n');
        }
        if rows == 0 {
            break;
        }
        let _ = write!(
            out,
            "<section class=\"source-chunk\" data-start=\"{start}\" data-rows=\"{rows}\" \
             style=\"--rows:{rows}\">\
             <pre class=\"gutter\">{gutter}</pre>\
             <pre class=\"code\"><code{code_class}>{code}</code></pre></section>"
        );
    }
    (out, number)
}

/// Preview target for HTML source pages: trusted origin, archive hand-off
/// through the main origin, or the second origin.
async fn source_preview_href(
    state: &AppState,
    info: &FileInfo,
    rel: &str,
    headers: &HeaderMap,
) -> Option<String> {
    if info.kind != Kind::Html || state.safe {
        return None;
    }
    if state.trust.trusted {
        Some(format!("/{}", encode_path(rel)))
    } else if archive::detect(&state.root, rel).await.is_some() {
        // HTML inside an archive hands off through the main origin first:
        // the unlock gate validates the session and passes a one-shot
        // entry token across the port boundary to the second origin.
        Some(format!("/{}", encode_path(rel)))
    } else {
        html_origin(state, headers).map(|origin| format!("{origin}/{}", encode_path(rel)))
    }
}

/// One-line notice shown when the file exceeds `--max-preview`.
fn source_lite_notice(info: &FileInfo, size: usize, source_lite: bool) -> String {
    if !source_lite {
        return String::new();
    }
    let message = if info.kind == Kind::Markdown {
        format!(
            "文件超过预览上限（{}），已直接显示源码（轻量模式：关闭语法高亮、缩略图、页内搜索和行锚点）。",
            format_size(size as u64)
        )
    } else {
        format!(
            "文件超过预览上限（{}），已启用轻量源码模式：关闭语法高亮、缩略图、页内搜索和行锚点。",
            format_size(size as u64)
        )
    };
    format!(
        "<p class=\"source-note source-notice source-lite-notice\">{}</p>",
        escape_html(&message)
    )
}

/// Inputs for the source page island head.
struct SourceHeadInputs<'a> {
    state: &'a AppState,
    path: &'a Path,
    rel: &'a str,
    name: &'a str,
    info: &'a FileInfo,
    mtime: SystemTime,
    encoding_label: &'a str,
    charset: &'a str,
    line_count: usize,
    source_lite: bool,
    format_provider: bool,
    preview_href: Option<&'a str>,
    size: u64,
}

fn source_page_head(input: SourceHeadInputs<'_>) -> PageHead {
    let crumbs = page_crumbs(input.state, input.rel, PageKind::Source);
    let kind_label = source_language_label(input.path, input.info);
    let mtime_label = format_mtime(input.mtime);
    let mut head = PageHead::new("source-head", &crumbs, input.name)
        .meta(
            PageMeta::with_icon(
                if input.info.kind == Kind::Markdown {
                    "description"
                } else {
                    "code"
                },
                kind_label,
            )
            .class("source-kind"),
        )
        .meta(PageMeta::with_icon("database", format_size(input.size)))
        .meta(
            PageMeta::with_icon("translate", input.encoding_label.to_string())
                .class("source-encoding")
                .title(format!("检测编码：{}", input.encoding_label)),
        )
        .meta(PageMeta::with_icon(
            "format_list_numbered",
            format!("{} 行", input.line_count),
        ))
        .meta(PageMeta::with_icon("schedule", mtime_label.clone()));
    // Order: search, copy, then the remaining actions. Source pages keep the
    // ?download=1 route but do not render a download action (F-29).
    if !input.source_lite {
        head = head.action(PageAction::button("find-open", "搜索", "search").aria("在文件中搜索"));
    }
    if input.format_provider {
        head = head.action(
            PageAction::button("format-toggle", "格式化", "format_align_left")
                .aria("临时格式化代码"),
        );
    }
    head = head.action(
        PageAction::button("copy-file", "复制", "copy")
            .aria("复制全文")
            .data("charset", input.charset.to_string()),
    );
    if input.source_lite {
        head = head.action(PageAction::link(
            format!("/{}?download=1", encode_path(input.rel)),
            "下载",
            "download",
        ));
    }
    if input.info.kind == Kind::Markdown {
        if !input.source_lite {
            head = head.action(PageAction::link(
                format!("/{}", encode_path(input.rel)),
                "预览",
                "book",
            ));
        }
    } else if let Some(href) = input.preview_href {
        head = head.action(PageAction::link(href, "预览", "book"));
    }
    head = head.topbar_title().island().file_tools();
    if input.source_lite {
        head = head.no_find();
    }
    head
}

/// Source body markup: chunked, lightweight or fully highlighted.
struct SourceView<'a> {
    text: &'a str,
    source_lite: bool,
    chunked_mode: bool,
    total_lines: usize,
    code_class: &'a str,
    lite_attr: &'a str,
    format_attr: &'a str,
    soft_wrap_attr: &'a str,
    size: usize,
}

impl SourceView<'_> {
    fn markup(&self) -> (String, usize) {
        if self.chunked_mode {
            let (chunks, total) = source_chunked(self.text, SOURCE_CHUNK_LINES, self.code_class);
            let gutter_digits = self.total_lines.to_string().len();
            (
                format!(
                    "<div class=\"source-wrap source-chunked\" style=\"--gutter-width: calc(26px + {gutter_digits}ch)\"{lite_attr}{format_attr}{soft_wrap_attr} data-source-lines=\"{total}\" \
                     data-chunk-lines=\"{chunk_lines}\">{chunks}</div>\
                     <p class=\"source-note\">文件较大（{size} · {total} 行），已分块加载完整内容。</p>",
                    total = total,
                    chunk_lines = SOURCE_CHUNK_LINES,
                    chunks = chunks,
                    size = format_size(self.size as u64),
                    lite_attr = self.lite_attr,
                    format_attr = self.format_attr,
                    soft_wrap_attr = self.soft_wrap_attr
                ),
                total,
            )
        } else if self.source_lite {
            let (gutter, code, shown) = source_lines_plain(self.text);
            (
                format!(
                    "<div class=\"source-wrap\"{lite_attr}{soft_wrap_attr}><div class=\"source\">\
                     <pre class=\"gutter\">{gutter}</pre>\
                     <pre class=\"code\"><code>{code}</code></pre></div></div>",
                    gutter = gutter,
                    code = code,
                    lite_attr = self.lite_attr,
                    soft_wrap_attr = self.soft_wrap_attr
                ),
                shown,
            )
        } else {
            let (gutter, code, shown) = source_lines(self.text, usize::MAX);
            (
                format!(
                    "<div class=\"source-wrap\"{format_attr}{soft_wrap_attr}><div class=\"source\">\
                     <pre class=\"gutter\">{gutter}</pre>\
                     <pre class=\"code\"><code{code_class}>{code}</code></pre></div></div>",
                    gutter = gutter,
                    code_class = self.code_class,
                    code = code,
                    format_attr = self.format_attr,
                    soft_wrap_attr = self.soft_wrap_attr
                ),
                shown,
            )
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn source_page(
    state: &AppState,
    path: &Path,
    rel: &str,
    info: &FileInfo,
    mtime: SystemTime,
    headers: &HeaderMap,
    notice: Option<&str>,
    is_head: bool,
) -> Response {
    let bytes = match tokio::fs::read(path).await {
        Ok(bytes) => bytes,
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
    let size = bytes.len();
    let Some(decoded) = encoding::decode(&bytes, true) else {
        let binary = FileInfo {
            kind: Kind::Binary,
            mime: "application/octet-stream".to_string(),
        };
        return serve_file(state, path, &binary, size as u64, true, is_head).await;
    };
    let encoding_label = decoded.label();
    let charset = decoded.detected.charset().to_string();
    let text = decoded.text;
    let source_lite = state.max_preview > 0 && size as u64 > state.max_preview;
    // Chunking exists for very long files; a large file with only a handful of
    // lines (for example a minified bundle) fits in one block and should not
    // show the "large file" note.
    let total_lines = text.split('\n').count();
    let chunked_mode = size as u64 > CHUNKED_SOURCE_THRESHOLD && total_lines > SOURCE_CHUNK_LINES;
    let name = path.file_name().and_then(OsStr::to_str).unwrap_or("文件");
    let preview_href = source_preview_href(state, info, rel, headers).await;
    let notice_html = notice
        .map(|text| {
            format!(
                "<p class=\"source-note source-notice\">{}</p>",
                escape_html(text)
            )
        })
        .unwrap_or_default();
    let highlight_enabled = state.plugins.highlight_enabled();
    let code_class = if source_lite || !highlight_enabled {
        String::new()
    } else {
        highlight_language(path)
            .map(|lang| format!(" class=\"language-{lang}\""))
            .unwrap_or_default()
    };
    let lite_attr = if source_lite {
        " data-source-lite=\"1\""
    } else {
        ""
    };
    let format_providers = if source_lite {
        Vec::new()
    } else {
        state.plugins.format_providers_for_mode(path, !state.safe)
    };
    let format_provider = format_providers.first().copied();
    // Sources without a usable provider show neither the format action nor a
    // "missing formatter" notice (#221); the support matrix lives in the docs.
    let format_attr = if source_lite {
        String::new()
    } else {
        format_attrs(path, &format_providers)
    };
    // A single very long source line can exceed Chromium's maximum layout
    // width and paint nothing. Enable soft wrapping only for those files, and
    // let the source island re-wrap highlighted lines with aligned gutters.
    let soft_wrap = !source_lite
        && text
            .split('\n')
            .any(|line| line.chars().count() > SOFT_WRAP_LINE_CHARS);
    let soft_wrap_attr = if soft_wrap {
        " data-soft-wrap=\"1\""
    } else {
        ""
    };
    let view = SourceView {
        text: &text,
        source_lite,
        chunked_mode,
        total_lines,
        code_class: &code_class,
        lite_attr,
        format_attr: &format_attr,
        soft_wrap_attr,
        size,
    };
    let (source_markup, line_count) = view.markup();
    let lite_notice = source_lite_notice(info, size, source_lite);
    let head = source_page_head(SourceHeadInputs {
        state,
        path,
        rel,
        name,
        info,
        mtime,
        encoding_label: &encoding_label,
        charset: &charset,
        line_count,
        source_lite,
        format_provider: format_provider.is_some(),
        preview_href: preview_href.as_deref(),
        size: size as u64,
    });
    let island_head = head.render_island_head();
    let gap_crumb = head.render_gap_crumb();
    let body = format!(
        "<div class=\"content-card\">{island_head}{notice_html}{lite_notice}{source_markup}</div>",
        island_head = island_head.as_deref().unwrap_or_default(),
        notice_html = notice_html,
        lite_notice = lite_notice,
        source_markup = source_markup
    );
    html_page(
        state,
        StatusCode::OK,
        Page {
            title: format!("{name} · 源码"),
            rel: rel.to_string(),
            query: String::new(),
            kind: PageKind::Source,
            body,
            topbar_title: Some(name.to_string()),
            gap_crumb,
            island_head,
        },
        is_head,
    )
    .await
}

pub(super) fn source_language_label(path: &Path, info: &FileInfo) -> String {
    if info.kind == Kind::Markdown {
        return "Markdown".to_string();
    }
    let ext = path
        .extension()
        .and_then(OsStr::to_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    let label = match ext.as_str() {
        "md" | "markdown" => "Markdown",
        "mdx" => "MDX",
        "html" | "htm" => "HTML",
        "xhtml" | "xht" => "XHTML",
        "xml" => "XML",
        "xsd" => "XSD",
        "dtd" => "DTD",
        "bat" | "cmd" => "BAT",
        "toml" => "TOML",
        "ini" | "cfg" | "conf" | "properties" => "INI",
        "yaml" | "yml" => "YAML",
        "json" => "JSON",
        "mf" => "Manifest",
        "rs" => "Rust",
        "py" => "Python",
        "js" | "mjs" | "cjs" | "jsx" => "JavaScript",
        "ts" | "tsx" => "TypeScript",
        "go" => "Go",
        "java" => "Java",
        "kt" | "kts" => "Kotlin",
        "c" | "h" => "C",
        "cc" | "cpp" | "cxx" | "hpp" | "hh" => "C++",
        "cs" => "C#",
        "rb" => "Ruby",
        "php" => "PHP",
        "pl" | "pm" => "Perl",
        "lua" => "Lua",
        "sql" => "SQL",
        "sh" | "bash" | "zsh" | "fish" => "Shell",
        "css" => "CSS",
        "scss" => "SCSS",
        "sass" => "Sass",
        "less" => "Less",
        "diff" | "patch" => "Diff",
        "swift" => "Swift",
        "dart" => "Dart",
        "scala" => "Scala",
        "r" => "R",
        "tex" => "LaTeX",
        "proto" => "Protobuf",
        "graphql" | "gql" => "GraphQL",
        _ => match path.file_name().and_then(OsStr::to_str).unwrap_or("") {
            "Dockerfile" | "Containerfile" => "Dockerfile",
            "Makefile" => "Makefile",
            _ => "文本",
        },
    };
    label.to_string()
}

fn highlight_language(path: &Path) -> Option<&'static str> {
    let name = path.file_name().and_then(OsStr::to_str).unwrap_or("");
    match name {
        "Dockerfile" | "Containerfile" => return Some("dockerfile"),
        "Makefile" => return Some("makefile"),
        _ => {}
    }
    let ext = path
        .extension()
        .and_then(OsStr::to_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    Some(match ext.as_str() {
        "rs" => "rust",
        "py" => "python",
        "js" | "mjs" | "cjs" | "jsx" => "javascript",
        "ts" | "tsx" => "typescript",
        "go" => "go",
        "java" => "java",
        "kt" | "kts" => "kotlin",
        "c" | "h" => "c",
        "cc" | "cpp" | "cxx" | "hpp" | "hh" => "cpp",
        "cs" => "csharp",
        "rb" => "ruby",
        "php" => "php",
        "pl" | "pm" => "perl",
        "lua" => "lua",
        "sql" => "sql",
        "sh" | "bash" | "zsh" | "fish" => "bash",
        "yaml" | "yml" => "yaml",
        "toml" | "ini" | "cfg" | "conf" | "properties" | "env" => "ini",
        "json" | "json5" | "jsonc" => "json",
        "xml" | "html" | "htm" | "xhtml" | "xht" | "xsd" | "dtd" => "xml",
        "bat" | "cmd" => "dos",
        "css" => "css",
        "scss" => "scss",
        "sass" => "sass",
        "less" => "less",
        "md" | "markdown" | "mdx" => "markdown",
        "diff" | "patch" => "diff",
        "swift" => "swift",
        "dart" => "dart",
        "scala" => "scala",
        "r" => "r",
        "tex" => "latex",
        "proto" => "protobuf",
        "graphql" | "gql" => "graphql",
        _ => return None,
    })
}

/// Build the source container's format-provider attributes. Source types with
/// no available provider stay silent: the page renders neither the format
/// action nor a "missing formatter" notice (#221).
fn format_attrs(path: &Path, providers: &[&FormatProvider]) -> String {
    let Some(provider) = providers.first().copied() else {
        return String::new();
    };
    let file_name = path
        .file_name()
        .and_then(OsStr::to_str)
        .unwrap_or("source.txt");
    let extension = path
        .extension()
        .and_then(OsStr::to_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    let mut candidates = Vec::new();
    for candidate in providers {
        let (language, worker, engine) = match &candidate.engine {
            FormatEngine::Prettier { parser, worker } => {
                (parser.clone(), (*worker).to_string(), "prettier")
            }
            FormatEngine::System { .. } => (extension.clone(), "system".to_string(), "system"),
        };
        candidates.push(serde_json::json!({
            "provider": candidate.id,
            "engine": engine,
            "worker": worker,
            "language": language,
            "filename": file_name,
        }));
    }
    let (language, worker) = match &provider.engine {
        FormatEngine::Prettier { parser, worker } => (parser.clone(), (*worker).to_string()),
        FormatEngine::System { .. } => (extension.clone(), "system".to_string()),
    };
    let candidates = serde_json::to_string(&candidates).unwrap_or_default();
    format!(
        " data-format-provider=\"{}\" data-format-engine=\"{}\" data-format-worker=\"{}\" data-format-language=\"{}\" data-format-filename=\"{}\" data-format-candidates=\"{}\"",
        escape_html(&provider.id),
        provider.engine.kind(),
        escape_html(&worker),
        escape_html(&language),
        escape_html(file_name),
        escape_html(&candidates)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn xsd_dtd_bat_extensions_map_to_labels_and_highlighting() {
        let text = FileInfo {
            kind: Kind::Text,
            mime: String::new(),
        };
        for (name, label) in [
            ("schema.xsd", "XSD"),
            ("legacy.dtd", "DTD"),
            ("script.bat", "BAT"),
            ("helper.cmd", "BAT"),
        ] {
            let path = Path::new(name);
            assert_eq!(source_language_label(path, &text), label, "{name}");
        }
        for (name, language) in [
            ("schema.xsd", "xml"),
            ("legacy.dtd", "xml"),
            ("script.bat", "dos"),
            ("helper.cmd", "dos"),
        ] {
            let path = Path::new(name);
            assert_eq!(highlight_language(path), Some(language), "{name}");
        }
        assert_eq!(highlight_language(Path::new("plain.txt")), None);
    }

    fn prettier_provider(id: &str, parser: &str, worker: &'static str) -> FormatProvider {
        FormatProvider {
            id: id.to_string(),
            plugin_id: "format-prettier".to_string(),
            label: "Test".to_string(),
            extensions: vec![parser.to_string()],
            file_names: Vec::new(),
            engine: FormatEngine::Prettier {
                parser: parser.to_string(),
                worker,
            },
            priority: 200,
        }
    }

    #[test]
    fn format_attrs_only_appear_when_a_provider_matches() {
        // #221: no provider means no provider attributes, and the page shows no
        // "missing formatter" notice either (see feature tests).
        for name in [
            "deploy.sh",
            "prompt.zsh",
            "fish.fish",
            "legacy.dtd",
            "script.bat",
            "helper.cmd",
            "plain.txt",
            "Makefile",
        ] {
            assert_eq!(format_attrs(Path::new(name), &[]), "", "{name}");
        }
        let builtin = prettier_provider("prettier-json", "json", "core");
        let attrs = format_attrs(Path::new("data.json"), &[&builtin]);
        assert!(
            attrs.contains("data-format-provider=\"prettier-json\""),
            "{attrs}"
        );
        assert!(attrs.contains("data-format-engine=\"prettier\""), "{attrs}");
        assert!(attrs.contains("data-format-candidates="), "{attrs}");
        // Shell types get provider attributes only when a system tool matched.
        let system = FormatProvider {
            id: "system-shfmt".to_string(),
            plugin_id: "format-system-shfmt".to_string(),
            label: "Shell · shfmt".to_string(),
            extensions: vec!["sh".to_string()],
            file_names: Vec::new(),
            engine: FormatEngine::System {
                program: PathBuf::from("/usr/bin/shfmt"),
                args: Vec::new(),
                fallback_args: Vec::new(),
                env: Vec::new(),
                timeout_ms: 5_000,
            },
            priority: 300,
        };
        let shell = format_attrs(Path::new("deploy.sh"), &[&system, &builtin]);
        assert!(
            shell.contains("data-format-provider=\"system-shfmt\""),
            "{shell}"
        );
        assert!(shell.contains("data-format-engine=\"system\""), "{shell}");
    }
}
