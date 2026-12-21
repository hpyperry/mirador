//! HTML document head 的公共生成器：字体预载、asset URL、主题首帧启动脚本
//! 与基础样式/脚本链接由 `html_page` 与设置页外壳共用，避免两套 shell 各自漂移。
//!
//! 只负责 `<head>`；`<html>` 的 class、body 结构与响应头/CSP 仍由各自外壳决定。

use super::*;

/// 页面 `<head>` 预载的字体文件（资产名只在此时维护一份）。
const FONT_PRELOADS: &[&str] = &[
    "roboto-latin-wght-normal.woff2",
    "roboto-latin-wght-italic.woff2",
    "roboto-mono-latin-wght-normal.woff2",
    "material-symbols-rounded-ui.woff2",
];

/// 内部资产 URL（带 `__mirador=asset` 标记与版本号），head 与路由约定共享。
pub(super) fn asset_href(name: &str, version: &str) -> String {
    format!("/_assets/{name}?__mirador=asset&v={version}")
}

/// 字体预载 `<link>`，由两套页面外壳共用。
pub(super) fn font_preloads(version: &str) -> String {
    FONT_PRELOADS
        .iter()
        .map(|name| {
            format!(
                "<link rel=\"preload\" href=\"{}\" as=\"font\" type=\"font/woff2\" crossorigin>",
                asset_href(name, version)
            )
        })
        .collect()
}

/// 一套文档外壳的 `<head>` 差异项。公共部分（charset、字体预载、viewport、
/// 主题首帧脚本、markdown/app 样式与脚本、icon）由 [`document_head`] 统一生成。
pub(super) struct DocumentHead<'a> {
    pub(super) html_class: &'a str,
    pub(super) title: &'a str,
    pub(super) description: Option<&'a str>,
    pub(super) noindex: bool,
    /// 插在 markdown.css 与 app.css 之间的附加样式（如 highlight.css）。
    pub(super) style_links: &'a str,
    /// 插在 app.js 之后的附加脚本（如 highlight.js）。
    pub(super) scripts: &'a str,
}

/// 生成从 doctype 到 `</head>` 的文档开头，主题首帧脚本带响应 nonce 且位于
/// 样式表之前；调用方随后拼接自己的 `<body>`。
pub(super) fn document_head(version: &str, nonce: &str, head: &DocumentHead<'_>) -> String {
    let description = head
        .description
        .map(|text| {
            format!(
                "<meta name=\"description\" content=\"{}\">",
                escape_html(text)
            )
        })
        .unwrap_or_default();
    let robots = if head.noindex {
        "<meta name=\"robots\" content=\"noindex,nofollow\">"
    } else {
        ""
    };
    format!(
        "<!doctype html><html lang=\"zh-CN\" class=\"{html_class}\" data-palette=\"{palette}\">\
         <head><meta charset=\"utf-8\">\
         {preloads}\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
         {description}{robots}\
         <title>{title} · mirador</title>\
         {boot}\
         <link rel=\"stylesheet\" href=\"{markdown_css}\">\
         {style_links}\
         <link rel=\"stylesheet\" href=\"{app_css}\">\
         <link rel=\"icon\" href=\"data:,\">\
         <script nonce=\"{nonce}\" src=\"{app_js}\" defer></script>\
         {scripts}\
         </head>",
        html_class = head.html_class,
        palette = crate::theme::default_palette(),
        preloads = font_preloads(version),
        description = description,
        robots = robots,
        title = escape_html(head.title),
        boot = crate::theme::theme_boot_script(nonce),
        markdown_css = asset_href("markdown.css", version),
        style_links = head.style_links,
        app_css = asset_href("app.css", version),
        nonce = nonce,
        app_js = asset_href("app.js", version),
        scripts = head.scripts,
    )
}
