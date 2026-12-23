//! Source page subdomain: line-number/gutter markup, chunked source output,
//! source-page head metadata, and language labels.
//!
//! Moved out of `server.rs` as part of #172 (source subdomain). Behaviour,
//! markup and labels are unchanged.

use super::*;
use crate::plugin::FormatProvider;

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
    let preview_href = if info.kind == Kind::Html && !state.safe {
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
    } else {
        None
    };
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
    // Types without any bundled/candidate provider still explain the reason
    // and next step instead of silently hiding the format action.
    let (format_attr, format_note_html) = if source_lite {
        (String::new(), String::new())
    } else {
        format_support(path, &format_providers)
    };
    let (source_markup, line_count) = if chunked_mode {
        let (chunks, total) = source_chunked(&text, SOURCE_CHUNK_LINES, &code_class);
        let gutter_digits = total_lines.to_string().len();
        (
            format!(
                "<div class=\"source-wrap source-chunked\" style=\"--gutter-width: calc(26px + {gutter_digits}ch)\"{lite_attr}{format_attr} data-source-lines=\"{total}\" \
                 data-chunk-lines=\"{chunk_lines}\">{chunks}</div>\
                 <p class=\"source-note\">文件较大（{size} · {total} 行），已分块加载完整内容。</p>",
                total = total,
                chunk_lines = SOURCE_CHUNK_LINES,
                chunks = chunks,
                size = format_size(size as u64)
            ),
            total,
        )
    } else if source_lite {
        let (gutter, code, shown) = source_lines_plain(&text);
        (
            format!(
                "<div class=\"source-wrap\"{lite_attr}><div class=\"source\">\
                 <pre class=\"gutter\">{gutter}</pre>\
                 <pre class=\"code\"><code>{code}</code></pre></div></div>",
                gutter = gutter,
                code = code
            ),
            shown,
        )
    } else {
        let (gutter, code, shown) = source_lines(&text, usize::MAX);
        (
            format!(
                "<div class=\"source-wrap\"{format_attr}><div class=\"source\">\
                 <pre class=\"gutter\">{gutter}</pre>\
                 <pre class=\"code\"><code{code_class}>{code}</code></pre></div></div>",
                gutter = gutter,
                code_class = code_class,
                code = code
            ),
            shown,
        )
    };
    let lite_notice = if source_lite {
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
    } else {
        String::new()
    };
    let crumbs = page_crumbs(state, rel, PageKind::Source);
    let kind_label = source_language_label(path, info);
    let mtime_label = format_mtime(mtime);
    let mut head = PageHead::new("source-head", &crumbs, name)
        .meta(
            PageMeta::with_icon(
                if info.kind == Kind::Markdown {
                    "description"
                } else {
                    "code"
                },
                kind_label,
            )
            .class("source-kind"),
        )
        .meta(PageMeta::with_icon("database", format_size(size as u64)))
        .meta(
            PageMeta::with_icon("translate", encoding_label.clone())
                .class("source-encoding")
                .title(format!("检测编码：{encoding_label}")),
        )
        .meta(PageMeta::with_icon(
            "format_list_numbered",
            format!("{line_count} 行"),
        ))
        .meta(PageMeta::with_icon("schedule", mtime_label.clone()));
    // Order: search, copy, then the remaining actions. Source pages keep the
    // ?download=1 route but do not render a download action (F-29).
    head = if source_lite {
        head
    } else {
        head.action(PageAction::button("find-open", "搜索", "search").aria("在文件中搜索"))
    };
    if format_provider.is_some() {
        head = head.action(
            PageAction::button("format-toggle", "格式化", "format_align_left")
                .aria("临时格式化代码"),
        );
    }
    head = head.action(
        PageAction::button("copy-file", "复制", "copy")
            .aria("复制全文")
            .data("charset", charset.clone()),
    );
    if source_lite {
        head = head.action(PageAction::link(
            format!("/{}?download=1", encode_path(rel)),
            "下载",
            "download",
        ));
    }
    if info.kind == Kind::Markdown {
        if !source_lite {
            head = head.action(PageAction::link(
                format!("/{}", encode_path(rel)),
                "预览",
                "book",
            ));
        }
    } else if let Some(href) = preview_href {
        head = head.action(PageAction::link(href, "预览", "book"));
    }
    head = head.topbar_title().island().file_tools();
    if source_lite {
        head = head.no_find();
    }
    let island_head = head.render_island_head();
    let gap_crumb = head.render_gap_crumb();
    let body = format!(
        "<div class=\"content-card\">{island_head}{notice_html}{lite_notice}{format_note_html}{source_markup}</div>",
        island_head = island_head.as_deref().unwrap_or_default(),
        notice_html = notice_html,
        lite_notice = lite_notice,
        format_note_html = format_note_html,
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

/// Explain why a known source type has no format action. Only types with a
/// documented limitation are listed; ordinary text files stay silent.
fn format_unsupported_note(path: &Path) -> Option<&'static str> {
    let ext = path
        .extension()
        .and_then(OsStr::to_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    Some(match ext.as_str() {
        "sh" | "bash" => {
            "Shell 无内置格式化器：需本机安装 shfmt 并在设置页“插件与能力 → 格式化器”中启用或配置路径；也可通过插件目录清单接入外部格式化器。"
        }
        "zsh" => {
            "Shell 无内置格式化器：shfmt 自动探测只覆盖 .sh/.bash，.zsh 需通过插件目录清单接入外部格式化器。"
        }
        "fish" => {
            "Shell 无内置格式化器：需本机安装 fish_indent 并在设置页“插件与能力 → 格式化器”中启用或配置路径；也可通过插件目录清单接入外部格式化器。"
        }
        "dtd" => {
            "DTD 无内置格式化器：内置 Prettier 的 XML 格式化器不支持 DTD 语法，需通过插件目录清单接入外部格式化器。"
        }
        "bat" | "cmd" => {
            "BAT/CMD 无内置格式化器：Prettier 与内置系统工具都不覆盖批处理脚本，需通过插件目录清单接入外部格式化器。"
        }
        _ => return None,
    })
}

/// Build the source container's format-provider attributes and, when no
/// provider matches a documented limitation, the explanatory note HTML.
fn format_support(path: &Path, providers: &[&FormatProvider]) -> (String, String) {
    let provider = providers.first().copied();
    let note_html = if provider.is_some() {
        String::new()
    } else {
        format_unsupported_note(path)
            .map(|text| {
                format!(
                    "<p class=\"source-note source-notice source-format-note\" data-format-unsupported=\"1\">{}</p>",
                    escape_html(text)
                )
            })
            .unwrap_or_default()
    };
    let attr = provider
        .map(|provider| {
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
                    FormatEngine::System { .. } => {
                        (extension.clone(), "system".to_string(), "system")
                    }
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
                FormatEngine::Prettier { parser, worker } => {
                    (parser.clone(), (*worker).to_string())
                }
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
        })
        .unwrap_or_default();
    (attr, note_html)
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

    #[test]
    fn unsupported_formatter_notes_cover_shell_dtd_and_batch_only() {
        let shell_note = format_unsupported_note(Path::new("deploy.sh")).unwrap();
        assert!(shell_note.contains("无内置格式化器"));
        assert!(shell_note.contains("shfmt"));
        assert!(
            format_unsupported_note(Path::new("fish.fish"))
                .unwrap()
                .contains("fish_indent")
        );
        assert!(
            format_unsupported_note(Path::new("legacy.dtd"))
                .unwrap()
                .contains("DTD 无内置格式化器")
        );
        assert!(
            format_unsupported_note(Path::new("script.bat"))
                .unwrap()
                .contains("BAT/CMD 无内置格式化器")
        );
        assert!(format_unsupported_note(Path::new("helper.cmd")).is_some());
        assert!(format_unsupported_note(Path::new("schema.xsd")).is_none());
        assert!(format_unsupported_note(Path::new("plain.txt")).is_none());
        assert!(format_unsupported_note(Path::new("Makefile")).is_none());
    }
}
