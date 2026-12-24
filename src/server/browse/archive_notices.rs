//! Archive directory notice indicator and merged bubble (#233).

use super::*;

/// Archive-page notices live in one top-right reminder marker in the island
/// head. Several notices (skipped entries, Trust-followed links, depth limit)
/// merge into the same bubble; with JS disabled the native `<details>` summary
/// still opens it. `#233`.
pub(super) fn archive_notices_html(
    view: Option<&ArchiveView>,
    at_limit: bool,
    max_depth: u32,
    links: archive::LinkPolicy,
) -> String {
    let mut items: Vec<(&'static str, &'static str, String)> = Vec::new();
    if let Some(view) = view {
        if let Some(text) = view.skipped.notice_for(links) {
            items.push(("archive-notice", "已跳过部分条目", text));
        }
        // Trusted archives that materialized links spell out the security cost
        // instead of looking like a sandboxed preview.
        if let Some(text) = view.followed.notice() {
            items.push((
                "archive-notice archive-link-notice",
                "链接条目已按 Trust 模式解压",
                text,
            ));
        }
    }
    // On the deepest allowed layer any archive file is an ordinary download:
    // a deeper path through it is a plain 404.
    if at_limit {
        items.push((
            "archive-notice archive-depth-notice",
            "已达到最深嵌套层",
            format!(
                "当前已处于允许的最深嵌套层（{max_depth} 层）：此目录中的压缩包按普通文件提供下载，不再展开。"
            ),
        ));
    }
    if items.is_empty() {
        return String::new();
    }
    let count = items.len();
    let mut html = format!(
        "<details class=\"archive-notices\" data-archive-notices>\
         <summary class=\"archive-notices-trigger\" aria-label=\"查看压缩包提示（{count} 项）\" title=\"压缩包提示\">\
         <span class=\"archive-notices-glyph\" aria-hidden=\"true\">{icon}</span>\
         <span class=\"archive-notices-count\" aria-hidden=\"true\">{count}</span></summary>\
         <div class=\"archive-notices-panel\" role=\"note\">",
        icon = icon("error")
    );
    for (class, title, text) in items {
        html.push_str(&format!(
            "<div class=\"{class}\" role=\"status\">\
             <span class=\"archive-notice-glyph\" aria-hidden=\"true\">{icon}</span>\
             <div class=\"archive-notice-copy\"><p class=\"archive-notice-title\">{title}</p>\
             <p class=\"archive-notice-body\">{text}</p></div></div>",
            icon = icon("info"),
            text = escape_html(&text)
        ));
    }
    html.push_str("</div></details>");
    html
}
