//! Shared embedded-asset registry and route registration for both origins.
//!
//! The asset list, MIME types and the subset exposed on the settings origin
//! live here once. The main origin keeps its "marker missing => ordinary file
//! path" fallback (real files under `_assets/` win); the settings origin has no
//! file fallback and answers 404 instead.

use std::collections::HashMap;

use axum::Router;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, Method, Uri};
use axum::response::Response;
use axum::routing::get;

use super::http::asset_response;
use super::{AppState, handle, internal_marker};

use crate::assets::{
    APP_JS, FORMATWORKER_CORE_JS, FORMATWORKER_JAVA_JS, HIGHLIGHT_CSS, HIGHLIGHT_JS, HLWORKER_JS,
    MARKDOWN_CSS, MATERIAL_SYMBOLS_FONT, MATERIAL_SYMBOLS_UI_FONT, ROBOTO_ITALIC, ROBOTO_MONO,
    ROBOTO_NORMAL, TREE_SITTER_JAVA_WASM, WEB_TREE_SITTER_WASM,
};

enum AssetSource {
    Bytes(&'static [u8]),
    Text(&'static str),
    AppCss,
}

struct AssetSpec {
    name: &'static str,
    mime: &'static str,
    source: AssetSource,
    main: bool,
    settings: bool,
}

const fn asset(
    name: &'static str,
    mime: &'static str,
    source: AssetSource,
    main: bool,
    settings: bool,
) -> AssetSpec {
    AssetSpec {
        name,
        mime,
        source,
        main,
        settings,
    }
}

const ASSETS: &[AssetSpec] = &[
    asset(
        "highlight.js",
        "text/javascript; charset=utf-8",
        AssetSource::Bytes(HIGHLIGHT_JS),
        true,
        false,
    ),
    asset(
        "highlight.css",
        "text/css; charset=utf-8",
        AssetSource::Text(HIGHLIGHT_CSS),
        true,
        false,
    ),
    asset(
        "markdown.css",
        "text/css; charset=utf-8",
        AssetSource::Text(MARKDOWN_CSS),
        true,
        true,
    ),
    asset(
        "app.css",
        "text/css; charset=utf-8",
        AssetSource::AppCss,
        true,
        true,
    ),
    asset(
        "app.js",
        "text/javascript; charset=utf-8",
        AssetSource::Bytes(APP_JS),
        true,
        true,
    ),
    asset(
        "hlworker.js",
        "text/javascript; charset=utf-8",
        AssetSource::Bytes(HLWORKER_JS),
        true,
        false,
    ),
    asset(
        "formatworker-core.js",
        "text/javascript; charset=utf-8",
        AssetSource::Bytes(FORMATWORKER_CORE_JS),
        true,
        false,
    ),
    asset(
        "formatworker-java.js",
        "text/javascript; charset=utf-8",
        AssetSource::Bytes(FORMATWORKER_JAVA_JS),
        true,
        false,
    ),
    asset(
        "web-tree-sitter.wasm",
        "application/wasm",
        AssetSource::Bytes(WEB_TREE_SITTER_WASM),
        true,
        false,
    ),
    asset(
        "tree-sitter-java_orchard.wasm",
        "application/wasm",
        AssetSource::Bytes(TREE_SITTER_JAVA_WASM),
        true,
        false,
    ),
    asset(
        "roboto-latin-wght-normal.woff2",
        "font/woff2",
        AssetSource::Bytes(ROBOTO_NORMAL),
        true,
        true,
    ),
    asset(
        "roboto-latin-wght-italic.woff2",
        "font/woff2",
        AssetSource::Bytes(ROBOTO_ITALIC),
        true,
        true,
    ),
    asset(
        "roboto-mono-latin-wght-normal.woff2",
        "font/woff2",
        AssetSource::Bytes(ROBOTO_MONO),
        true,
        true,
    ),
    asset(
        "material-symbols-rounded.woff2",
        "font/woff2",
        AssetSource::Bytes(MATERIAL_SYMBOLS_FONT),
        true,
        true,
    ),
    asset(
        "material-symbols-rounded-ui.woff2",
        "font/woff2",
        AssetSource::Bytes(MATERIAL_SYMBOLS_UI_FONT),
        true,
        true,
    ),
];

fn asset_payload(spec: &'static AssetSpec) -> Response {
    match spec.source {
        AssetSource::Bytes(bytes) => asset_response(bytes, spec.mime),
        AssetSource::Text(text) => asset_response(text.as_bytes(), spec.mime),
        AssetSource::AppCss => asset_response(crate::assets::app_css().into_bytes(), spec.mime),
    }
}

/// Register the main-origin `/_assets/...` routes. A request without the
/// internal marker falls through to the normal file handler so real files in
/// the root keep winning (see `internal_routes_require_marker_and_real_files_win`).
pub(super) fn with_main_assets(mut router: Router<AppState>) -> Router<AppState> {
    for spec in ASSETS.iter().filter(|spec| spec.main) {
        router = router.route(
            &format!("/_assets/{}", spec.name),
            get(
                move |State(state): State<AppState>,
                      method: Method,
                      uri: Uri,
                      headers: HeaderMap,
                      Query(query): Query<HashMap<String, String>>| async move {
                    if internal_marker(&query) == Some("asset") {
                        return asset_payload(spec);
                    }
                    handle(State(state), method, uri, headers, Query(query)).await
                },
            ),
        );
    }
    router
}

/// Register the settings-origin subset. Without the marker these paths are
/// 404s rather than file fallbacks: the settings origin has no file surface.
pub(super) fn with_settings_assets(mut router: Router<AppState>) -> Router<AppState> {
    for spec in ASSETS.iter().filter(|spec| spec.settings) {
        router = router.route(
            &format!("/_assets/{}", spec.name),
            get(
                move |Query(query): Query<HashMap<String, String>>| async move {
                    if internal_marker(&query) == Some("asset") {
                        return asset_payload(spec);
                    }
                    super::settings_ui::settings_not_found_response(false)
                },
            ),
        );
    }
    router
}
