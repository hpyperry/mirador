use std::ffi::OsStr;
use std::path::Path;

use axum::http::{HeaderMap, header};

use super::{Contribution, builtin_plugin, descriptor};
use crate::plugin::{Plugin, PluginKind, PreviewKind};

pub(super) fn plugin() -> Box<dyn Plugin> {
    builtin_plugin(
        descriptor(
            "ext-html",
            "HTML 文件处理",
            PluginKind::Builtin,
            &["core.fs", "core.trust", "core.csp"],
            &["ext.html"],
            "Trusted 原文、未信任第二 origin 隔离、HTML 子资源 MIME 与源码入口",
        ),
        vec![Contribution::Preview(PreviewKind::Html, 800)],
    )
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum FetchKind {
    Navigation,
    Iframe,
    Subresource,
}

fn is_xhtml_path(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("xhtml") || ext.eq_ignore_ascii_case("xht"))
}

/// `.html` / `.htm` and the XHTML family (`.xhtml` / `.xht`) share the same
/// Trust gate, second-origin handoff and source preview.
pub(crate) fn is_html_path(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            ext.eq_ignore_ascii_case("html")
                || ext.eq_ignore_ascii_case("htm")
                || ext.eq_ignore_ascii_case("xhtml")
                || ext.eq_ignore_ascii_case("xht")
        })
}

/// Raw/document MIME for an HTML-family file. XHTML keeps its XML media type
/// so browsers parse it as XML; everything else keeps the HTML media type.
pub(crate) fn html_mime(path: &Path) -> &'static str {
    if is_xhtml_path(path) {
        "application/xhtml+xml"
    } else {
        "text/html"
    }
}

pub(crate) fn is_html_rel(rel: &str) -> bool {
    is_html_path(Path::new(rel))
}

/// Text files that an HTML page may load as a subresource. `.md` / `.txt`
/// deliberately stay out: a browser navigation to them must keep showing the
/// source page. Binary assets (images, fonts, wasm) never reach this split.
const LEGACY_SUBRESOURCE_EXTENSIONS: &[&str] = &[
    "js",
    "mjs",
    "cjs",
    "css",
    "json",
    "map",
    "webmanifest",
    "xml",
];

fn is_legacy_subresource_path(path: &Path) -> bool {
    path.extension().and_then(OsStr::to_str).is_some_and(|ext| {
        LEGACY_SUBRESOURCE_EXTENSIONS
            .iter()
            .any(|known| ext.eq_ignore_ascii_case(known))
    })
}

pub(crate) fn fetch_kind(headers: &HeaderMap, path: &Path) -> FetchKind {
    if let Some(dest) = headers
        .get("sec-fetch-dest")
        .and_then(|value| value.to_str().ok())
    {
        return match dest.to_ascii_lowercase().as_str() {
            "document" => FetchKind::Navigation,
            // `<object>`/`<embed>` can load a document outside the iframe's
            // opaque origin. Treat them as frame navigations so an HTML file
            // still gets the sandbox CSP instead of raw bytes.
            "iframe" | "frame" | "object" | "embed" => FetchKind::Iframe,
            _ => FetchKind::Subresource,
        };
    }
    // Some clients send Fetch Metadata mode without dest.
    if let Some(mode) = headers
        .get("sec-fetch-mode")
        .and_then(|value| value.to_str().ok())
    {
        return if mode.eq_ignore_ascii_case("navigate") {
            FetchKind::Navigation
        } else {
            FetchKind::Subresource
        };
    }
    if let Some(accept) = headers
        .get(header::ACCEPT)
        .and_then(|value| value.to_str().ok())
    {
        let accept = accept.to_ascii_lowercase();
        if accept.contains("text/html") || accept.contains("application/xhtml+xml") {
            return FetchKind::Navigation;
        }
        if accept.contains("text/css")
            || accept.contains("text/javascript")
            || accept.contains("application/javascript")
            || accept.contains("application/json")
        {
            return FetchKind::Subresource;
        }
        // Chrome < 76 and some embedded browsers send `Accept: */*` for
        // classic scripts and fetch(). Without Sec-Fetch-* that is
        // indistinguishable from a navigation by headers alone, so use the
        // extension as the tie-breaker. Browser navigations still send
        // text/html, which is handled above.
        if (accept.trim().is_empty() || accept.trim() == "*/*") && is_legacy_subresource_path(path)
        {
            return FetchKind::Subresource;
        }
    }
    FetchKind::Navigation
}
