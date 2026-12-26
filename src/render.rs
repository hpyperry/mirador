//! Markdown rendering: comrak core plus the security/URL layer.
//!
//! Per ADR 0040:
//! - parsing and output semantics follow comrak;
//! - extensions (tables, footnotes, alerts, task lists, …) are enabled together;
//! - protocol validation and root-relative URL rewriting stay custom.

use std::fmt::Write as _;

use percent_encoding::{AsciiSet, CONTROLS, percent_decode_str, utf8_percent_encode};

use comrak::html::ChildRendering;
use comrak::nodes::{AstNode, NodeValue, TableAlignment};
use comrak::{Arena, Options, create_formatter, parse_document};

const URL_SEGMENT_SET: &AsciiSet = &CONTROLS
    .add(b' ')
    .add(b'"')
    .add(b'#')
    .add(b'<')
    .add(b'>')
    .add(b'?')
    .add(b'`')
    .add(b'{')
    .add(b'}')
    .add(b'%')
    .add(b'/')
    .add(b'\\')
    .add(b':');

#[derive(Debug, Default)]
struct RenderCtx {
    doc_rel: String,
    line_anchors: bool,
    last_anchor_line: usize,
}

impl RenderCtx {
    fn new(doc_rel: &str, line_anchors: bool) -> Self {
        Self {
            doc_rel: doc_rel.to_string(),
            line_anchors,
            last_anchor_line: 0,
        }
    }
}

/// Render a Markdown document to an HTML fragment.
///
/// `doc_rel` is the document path relative to the server root, decoded and
/// without a leading slash (for example `guide/install.md`).
pub fn render_markdown(input: &str, doc_rel: &str) -> String {
    render_markdown_inner(input, doc_rel, false)
}

/// Like [`render_markdown`], but adds `data-sourcepos` to rendered blocks so
/// the browser can map a source line to the block that contains it.
pub fn render_markdown_with_sourcepos(input: &str, doc_rel: &str) -> String {
    render_markdown_inner(input, doc_rel, true)
}

fn render_markdown_inner(input: &str, doc_rel: &str, sourcepos: bool) -> String {
    let arena = Arena::new();
    let mut options = Options::default();
    options.extension.table = true;
    options.extension.strikethrough = true;
    options.extension.autolink = true;
    options.extension.tasklist = true;
    options.extension.superscript = true;
    options.extension.subscript = true;
    options.extension.footnotes = true;
    options.extension.inline_footnotes = true;
    options.extension.description_lists = true;
    options.extension.alerts = true;
    options.extension.shortcodes = true;
    options.extension.highlight = true;
    options.extension.insert = true;
    options.extension.spoiler = true;
    options.extension.math_dollars = true;
    options.extension.math_latex = true;
    // 空前缀只打开标题 id 与锚点，不加命名空间。
    options.extension.header_id_prefix = Some(String::new());
    options.extension.front_matter_delimiter = Some("---".to_string());
    options.render.r#unsafe = true;
    options.render.tasklist_classes = true;
    options.render.sourcepos = sourcepos;

    let root = parse_document(&arena, input, &options);
    trim_autolink_tails(&arena, root);
    let mut output = String::new();
    let ctx = RenderCtx::new(doc_rel, sourcepos);
    MvFormatter::format_document(root, &options, &mut output, ctx).expect("format markdown");
    if sourcepos {
        output = add_code_line_anchors(&output);
    }
    output
}

/// Code blocks have no text nodes of their own, so the text-node line anchors
/// cannot reach lines inside a fence. Add `L<n>` anchors at each code line
/// start in sourcepos mode; line targeting can then land on the exact line.
fn add_code_line_anchors(html: &str) -> String {
    let mut out = String::with_capacity(html.len() + html.len() / 32);
    let mut cursor = 0;
    while let Some(relative) = html[cursor..].find("<pre ") {
        let pre_start = cursor + relative;
        let Some(tag_len) = html[pre_start..].find('>') else {
            break;
        };
        let tag_end = pre_start + tag_len;
        let tag = &html[pre_start..=tag_end];
        let Some((start_line, start_column, _)) = parse_sourcepos(tag) else {
            out.push_str(&html[cursor..=tag_end]);
            cursor = tag_end + 1;
            continue;
        };
        let Some(code_rel) = html[tag_end..].find("<code") else {
            out.push_str(&html[cursor..=tag_end]);
            cursor = tag_end + 1;
            continue;
        };
        let code_start = tag_end + code_rel;
        let Some(code_tag_len) = html[code_start..].find('>') else {
            break;
        };
        let code_content_start = code_start + code_tag_len + 1;
        let Some(code_end_rel) = html[code_content_start..].find("</code>") else {
            break;
        };
        let code_end = code_content_start + code_end_rel;
        out.push_str(&html[cursor..code_content_start]);
        let content = &html[code_content_start..code_end];
        let mut lines: Vec<&str> = content.split('\n').collect();
        if lines.last() == Some(&"") {
            lines.pop();
        }
        let first_line = start_line + usize::from(start_column < 5);
        for (index, line) in lines.iter().enumerate() {
            let number = first_line + index;
            out.push_str(&format!(
                "<span class=\"src-line\" id=\"L{number}\"></span>"
            ));
            out.push_str(line);
            if index + 1 < lines.len() {
                out.push('\n');
            }
        }
        if content.ends_with('\n') {
            out.push('\n');
        }
        cursor = code_end;
    }
    out.push_str(&html[cursor..]);
    out
}

fn parse_sourcepos(tag: &str) -> Option<(usize, usize, usize)> {
    let marker = "data-sourcepos=\"";
    let start = tag.find(marker)? + marker.len();
    let end = start + tag[start..].find('"')?;
    let value = &tag[start..end];
    let (from, to) = value.split_once('-')?;
    let mut from_parts = from.split(':');
    let start_line = from_parts.next()?.parse().ok()?;
    let start_column = from_parts.next()?.parse().ok()?;
    let end_line = to.split(':').next()?.parse().ok()?;
    Some((start_line, start_column, end_line))
}

/// Characters that end an autolink in Chinese prose but that comrak keeps in
/// the URL: full-width terminal punctuation and Unicode spaces (U+3000 and
/// friends). Splitting here restores the historical behavior without touching
/// CJK path segments inside a URL (`/wiki/中文条目` stays intact).
fn ends_autolink_tail(ch: char) -> bool {
    if ch.is_whitespace() && ch != ' ' {
        return true;
    }
    matches!(ch, '。' | '，' | '、' | '；' | '：' | '！' | '？')
}

fn is_autolink(url: &str, text: &str) -> bool {
    if text == url || url == format!("http://{text}") || url == format!("https://{text}") {
        return true;
    }
    percent_decode_str(url).decode_utf8_lossy() == text
}

/// comrak's autolink scanner treats CJK characters and U+3000 as URL
/// characters. Trim the prose tail back out of autolinks so a bare URL followed
/// by Chinese text does not swallow the sentence.
fn trim_autolink_tails<'a>(arena: &'a Arena<'a>, root: &'a AstNode<'a>) {
    let links: Vec<&'a AstNode<'a>> = root
        .descendants()
        .filter(|node| matches!(node.data().value, NodeValue::Link(_)))
        .collect();
    for link in links {
        let Some(child) = link.first_child() else {
            continue;
        };
        if child.next_sibling().is_some() {
            continue;
        }
        // `<https://…>` is an explicit autolink: keep the whole target even if
        // it contains CJK punctuation. Relaxed links start at the same column
        // as their text; angle links start one column earlier at `<`.
        if link.data().sourcepos.start.column < child.data().sourcepos.start.column {
            continue;
        }
        let text = match &child.data().value {
            NodeValue::Text(text) => text.clone(),
            _ => continue,
        };
        let url = match &link.data().value {
            NodeValue::Link(nl) => nl.url.clone(),
            _ => continue,
        };
        if !is_autolink(&url, &text) {
            continue;
        }
        let Some((split, _)) = text.char_indices().find(|(_, ch)| ends_autolink_tail(*ch)) else {
            continue;
        };
        if split == 0 {
            continue;
        }
        let prefix = &text[..split];
        let tail = &text[split..];
        let scheme = if prefix.starts_with("http://") || prefix.starts_with("https://") {
            None
        } else if prefix.starts_with("www.") && prefix.len() > 4 {
            Some("http://")
        } else {
            continue;
        };
        if let Some(scheme) = scheme {
            if let NodeValue::Link(nl) = &mut link.data_mut().value {
                nl.url = format!("{scheme}{prefix}");
            }
        } else if let NodeValue::Link(nl) = &mut link.data_mut().value {
            nl.url = prefix.to_string();
        }
        child.data_mut().value = NodeValue::Text(prefix.to_string().into());
        let tail_node =
            arena.alloc(NodeValue::Text(std::borrow::Cow::Owned(tail.to_string())).into());
        link.insert_after(tail_node);
    }
}

create_formatter!(MvFormatter<RenderCtx>, {
    NodeValue::Text(ref literal) => |context, node, entering| {
        if entering {
            if context.user.line_anchors {
                let line = node.data().sourcepos.start.line;
                if line > 0 && context.user.last_anchor_line != line {
                    context.user.last_anchor_line = line;
                    let anchor = format!("<span class=\"src-line\" id=\"L{line}\"></span>");
                    context.write_str(&anchor)?;
                }
            }
            context.escape(literal)?;
        }
    },
    NodeValue::Link(ref nl) => |context, node, entering| {
        let _ = node;
        if !is_safe_link(&nl.url) {
            // Rejected targets render as their label content, never as a link.
            return Ok(ChildRendering::HTML);
        }
        let url = rewrite_target(&nl.url, &context.user.doc_rel);
        if entering {
            context.write_str("<a href=\"")?;
            context.escape_href(&url)?;
            if !nl.title.is_empty() {
                context.write_str("\" title=\"")?;
                context.escape(&nl.title)?;
            }
            context.write_str("\">")?;
        } else {
            context.write_str("</a>")?;
        }
    },
    NodeValue::Image(ref nl) => |context, node, entering| {
        if !is_safe_link(&nl.url) {
            // Rejected images render as their alt text, not as an image.
            return if entering {
                Ok(ChildRendering::Plain)
            } else {
                Ok(ChildRendering::HTML)
            };
        }
        let url = rewrite_target(&nl.url, &context.user.doc_rel);
        let mut ancestor = node.parent();
        let mut inside_link = false;
        while let Some(parent) = ancestor {
            if matches!(&parent.data().value, NodeValue::Link(_)) {
                inside_link = true;
                break;
            }
            ancestor = parent.parent();
        }
        let wrapped = !inside_link;
        if entering {
            if wrapped {
                context.write_str("<a class=\"zoom\" href=\"")?;
                context.escape_href(&url)?;
                context.write_str("\">")?;
            }
            context.write_str("<img src=\"")?;
            context.escape_href(&url)?;
            context.write_str("\" alt=\"")?;
            return Ok(ChildRendering::Plain);
        }
        if !nl.title.is_empty() {
            context.write_str("\" title=\"")?;
            context.escape(&nl.title)?;
        }
        context.write_str("\" />")?;
        if wrapped {
            context.write_str("</a>")?;
        }
    },
    NodeValue::Strikethrough(_) => |context, node, entering| {
        let _ = node;
        if entering {
            context.write_str("<s>")?;
        } else {
            context.write_str("</s>")?;
        }
    },
    NodeValue::Table(_) => |context, node, entering| {
        let _ = node;
        if entering {
            context.write_str("<div class=\"table-scroll\"><table>\n")?;
        } else {
            context.write_str("</table></div>\n")?;
        }
    },
    NodeValue::TableCell => |context, node, entering| {
        let Some(row) = node.parent() else {
            return Ok(ChildRendering::HTML);
        };
        let NodeValue::TableRow(table_row) = &row.data().value else {
            return Ok(ChildRendering::HTML);
        };
        let in_header = table_row.header;
        let Some(table) = row.parent() else {
            return Ok(ChildRendering::HTML);
        };
        let table_data = table.data();
        let alignments = match &table_data.value {
            NodeValue::Table(table) => &table.alignments,
            _ => return Ok(ChildRendering::HTML),
        };
        let mut index = 0usize;
        let mut sibling = row.first_child();
        while let Some(cell) = sibling {
            if cell.same_node(node) {
                break;
            }
            index += 1;
            sibling = cell.next_sibling();
        }
        if entering {
            context.cr()?;
            context.write_str(if in_header { "<th" } else { "<td" })?;
            if let Some(alignment) = alignments.get(index) {
                match alignment {
                    TableAlignment::Left => context.write_str(" style=\"text-align:left\"")?,
                    TableAlignment::Right => context.write_str(" style=\"text-align:right\"")?,
                    TableAlignment::Center => context.write_str(" style=\"text-align:center\"")?,
                    TableAlignment::None => {}
                }
            }
            context.write_str(">")?;
        } else {
            context.write_str(if in_header { "</th>" } else { "</td>" })?;
        }
    },
});

/// Mirrors VS Code 1.142's preview policy, except that `vscode:` links are
/// rejected on this standalone server.
fn is_safe_link(url: &str) -> bool {
    let trimmed = url.trim();
    let lower = trimmed.to_lowercase();
    if lower.starts_with("vscode:") || lower.starts_with("vscode-insiders:") {
        return false;
    }
    if lower.starts_with("javascript:")
        || lower.starts_with("vbscript:")
        || lower.starts_with("file:")
    {
        return false;
    }
    if lower.starts_with("data:") {
        if lower.starts_with("data:image/gif;")
            || lower.starts_with("data:image/png;")
            || lower.starts_with("data:image/jpeg;")
            || lower.starts_with("data:image/webp;")
        {
            return true;
        }
        if let Some(rest) = trimmed.strip_prefix("data:image/") {
            return rest.contains(';');
        }
        return false;
    }
    true
}

fn rewrite_target(target: &str, doc_rel: &str) -> String {
    let target = target.trim();
    if target.is_empty()
        || target.starts_with('#')
        || has_scheme(target)
        || target.starts_with("//")
    {
        return target.to_string();
    }
    let (path, suffix) = split_suffix(target);
    if path.is_empty() {
        let encoded_doc = doc_rel
            .split('/')
            .filter(|segment| !segment.is_empty())
            .map(|segment| utf8_percent_encode(segment, URL_SEGMENT_SET).to_string())
            .collect::<Vec<_>>()
            .join("/");
        if !encoded_doc.is_empty() {
            return format!("/{encoded_doc}{suffix}");
        }
        return target.to_string();
    }
    let Some(decoded) = decode_twice(path) else {
        return target.to_string();
    };

    let mut segments: Vec<String> = if decoded.starts_with('/') {
        Vec::new()
    } else {
        parent_segments(doc_rel)
    };
    let root_relative = decoded.starts_with('/');
    let mut depth = segments.len();

    for segment in decoded.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                if depth == 0 {
                    return target.to_string();
                }
                segments.pop();
                depth -= 1;
            }
            _ => {
                segments.push(segment.to_string());
                depth += 1;
            }
        }
    }

    let encoded = segments
        .iter()
        .map(|segment| utf8_percent_encode(segment, URL_SEGMENT_SET).to_string())
        .collect::<Vec<_>>()
        .join("/");
    if root_relative || !encoded.is_empty() {
        format!("/{encoded}{suffix}")
    } else {
        format!("/{suffix}")
    }
}

fn split_suffix(target: &str) -> (&str, &str) {
    match target.find(['?', '#']) {
        Some(index) => (&target[..index], &target[index..]),
        None => (target, ""),
    }
}

fn decode_twice(value: &str) -> Option<String> {
    let once = percent_decode_str(value).decode_utf8().ok()?.to_string();
    let twice = percent_decode_str(&once).decode_utf8().ok()?.to_string();
    Some(twice)
}

fn parent_segments(doc_rel: &str) -> Vec<String> {
    let mut segments: Vec<String> = doc_rel
        .split('/')
        .filter(|part| !part.is_empty())
        .map(|part| part.to_string())
        .collect();
    segments.pop();
    segments
}

fn has_scheme(value: &str) -> bool {
    let mut chars = value.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !first.is_ascii_alphabetic() {
        return false;
    }
    for ch in chars {
        if ch == ':' {
            return true;
        }
        if !(ch.is_ascii_alphanumeric() || matches!(ch, '+' | '-' | '.')) {
            return false;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_core_markdown() {
        let html = render_markdown("# 标题\n\n**粗** 与 ~~删~~\n", "docs/a.md");
        assert!(html.contains("<h1 id=\"标题\""), "{html}");
        assert!(html.contains("<strong>粗</strong>"));
        assert!(html.contains("<s>删</s>"));
        assert!(!html.contains("<del>"));
    }

    #[test]
    fn sourcepos_is_opt_in_for_line_targets() {
        let input = "# 标题\n\n正文\n";
        let plain = render_markdown(input, "docs/a.md");
        assert!(!plain.contains("data-sourcepos"));
        let located = render_markdown_with_sourcepos(input, "docs/a.md");
        assert!(
            located.contains("<h1 id=\"标题\" data-sourcepos=\"1:1-1:"),
            "{located}"
        );
        assert!(located.contains("<p data-sourcepos=\"3:1-3:"), "{located}");
        assert!(
            located.contains("<span class=\"src-line\" id=\"L3\"></span>正文"),
            "{located}"
        );
        assert!(!plain.contains("src-line"), "{plain}");
    }

    #[test]
    fn code_blocks_get_line_anchors_for_sourcepos() {
        let input = "```rust\nfn main() {}\nlet x = 1;\n```\n";
        let located = render_markdown_with_sourcepos(input, "docs/a.md");
        assert!(
            located.contains("<span class=\"src-line\" id=\"L2\"></span>fn main() {}"),
            "{located}"
        );
        assert!(located.contains("id=\"L3\""), "{located}");
        assert!(!render_markdown(input, "docs/a.md").contains("src-line"));
    }

    #[test]
    fn table_alignment_uses_style() {
        let html = render_markdown("| a | b |\n|:--|--:|\n| 1 | 2 |\n", "docs/a.md");
        assert!(html.contains("style=\"text-align:left\""));
        assert!(html.contains("style=\"text-align:right\""));
        assert!(!html.contains("align=\"left\""));
    }

    #[test]
    fn protocol_policy() {
        let html = render_markdown("[x](javascript:alert(1))", "docs/a.md");
        assert!(!html.contains("href="));
        assert!(html.contains("x"));

        let html = render_markdown("![x](data:image/svg+xml;base64,AAAA)", "docs/a.md");
        assert!(html.contains("src=\"data:image/svg+xml;base64,AAAA\""));

        let html = render_markdown("[x](vscode:command:foo)", "docs/a.md");
        assert!(!html.contains("href="));

        let html = render_markdown("![x](data:image/png,AAAA)", "docs/a.md");
        assert!(!html.contains("<img"));
    }

    #[test]
    fn rewrites_relative_urls() {
        let html = render_markdown("![x](img/a.png)", "docs/a.md");
        assert!(html.contains("src=\"/docs/img/a.png\""));
        let html = render_markdown("![x](../img/a.png)", "docs/sub/a.md");
        assert!(html.contains("src=\"/docs/img/a.png\""));
        let html = render_markdown("[x](/abs/a.md)", "docs/a.md");
        assert!(html.contains("href=\"/abs/a.md\""));
        let html = render_markdown("[x](https://e.com/a)", "docs/a.md");
        assert!(html.contains("href=\"https://e.com/a\""));
        let html = render_markdown("[x](#锚)", "docs/a.md");
        assert!(html.contains("href=\"#%"));
    }

    #[test]
    fn double_decode_and_colon_are_safe() {
        let html = render_markdown("![x](a%2520b.png)", "docs/a.md");
        assert!(html.contains("src=\"/docs/a%20b.png\""));
        let html = render_markdown("[x](%6aavascript:alert(1))", "docs/a.md");
        assert!(!html.contains("href=\"javascript:"));
        assert!(html.contains("javascript%3A"));
    }

    #[test]
    fn front_matter_is_consumed_and_raw_html_passes() {
        let html = render_markdown("---\ntitle: x\n---\n\n# Hi", "docs/a.md");
        assert!(!html.contains("title: x"));
        assert!(html.contains("<h1 id=\"hi\""), "{html}");
        let html = render_markdown("<div>raw</div>", "docs/a.md");
        assert!(html.contains("<div>raw</div>"));
    }

    #[test]
    fn image_zoom_wrapper_respects_links() {
        let html = render_markdown("![x](p.png)", "docs/a.md");
        assert!(html.contains("<a class=\"zoom\" href=\"/docs/p.png\">"));
        assert!(html.contains("<img src=\"/docs/p.png\""));

        let html = render_markdown("[![i](p.png)](u.md)", "docs/a.md");
        assert!(!html.contains("class=\"zoom\""));
    }

    #[test]
    fn task_checkboxes_are_readonly_and_headings_have_ids() {
        let html = render_markdown("- [x] done\n\n# Title", "docs/a.md");
        assert!(html.contains("class=\"task-list-item\""));
        assert!(html.contains("<input type=\"checkbox\""));
        assert!(html.contains("checked=\"\""));
        assert!(html.contains("disabled=\"\""));
        assert!(!html.contains("[x] done"));
        assert!(html.contains("<h1 id=\"title\""), "{html}");
        assert!(html.contains("href=\"#title\""), "{html}");
    }

    #[test]
    fn golden_outputs_are_frozen() {
        let cases = [
            (
                "# Hi\n",
                "<h1 id=\"hi\">Hi<a href=\"#hi\" aria-label=\"Link to heading 'Hi'\" data-heading-content=\"Hi\" class=\"anchor\"></a></h1>\n",
            ),
            ("**粗**\n", "<p><strong>粗</strong></p>\n"),
            ("~~删~~\n", "<p><s>删</s></p>\n"),
            (
                "- [x] done\n",
                "<ul class=\"contains-task-list\">\n<li class=\"task-list-item\"><input type=\"checkbox\" class=\"task-list-item-checkbox\" checked=\"\" disabled=\"\" /> done</li>\n</ul>\n",
            ),
            (
                "![x](p.png)\n",
                "<p><a class=\"zoom\" href=\"/docs/p.png\"><img src=\"/docs/p.png\" alt=\"x\" /></a></p>\n",
            ),
            ("[x](javascript:alert(1))\n", "<p>x</p>\n"),
            (
                "[x](data:image/png;base64,AAAA)\n",
                "<p><a href=\"data:image/png;base64,AAAA\">x</a></p>\n",
            ),
            ("[x](vscode:command:foo)\n", "<p>x</p>\n"),
            (
                "[x](img/a.png)\n",
                "<p><a href=\"/docs/img/a.png\">x</a></p>\n",
            ),
            (
                "---\ntitle: x\n---\n\n# Hi\n",
                "<h1 id=\"hi\">Hi<a href=\"#hi\" aria-label=\"Link to heading 'Hi'\" data-heading-content=\"Hi\" class=\"anchor\"></a></h1>\n",
            ),
            ("<div>raw</div>\n", "<div>raw</div>\n"),
            (
                "文字\n---\n",
                "<h2 id=\"文字\">文字<a href=\"#文字\" aria-label=\"Link to heading '文字'\" data-heading-content=\"文字\" class=\"anchor\"></a></h2>\n",
            ),
            ("中文*强调*中文\n", "<p>中文<em>强调</em>中文</p>\n"),
            ("2*3*4\n", "<p>2<em>3</em>4</p>\n"),
        ];
        for (input, expected) in cases {
            assert_eq!(render_markdown(input, "docs/a.md"), expected, "{input:?}");
        }
    }

    #[test]
    fn large_input_stays_usable() {
        let input = "word **bold** [x](u.md)\n\n".repeat(40_000);
        let start = std::time::Instant::now();
        let html = render_markdown(&input, "docs/a.md");
        assert!(!html.is_empty());
        assert!(start.elapsed() < std::time::Duration::from_secs(5));
    }
}
