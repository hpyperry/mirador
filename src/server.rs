use std::collections::{BTreeMap, HashMap, HashSet};
use std::ffi::OsStr;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::{Duration, Instant, SystemTime};

use anyhow::Context as _;
use axum::Json;
use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::{Multipart, Query, Request, State};
use axum::http::{HeaderMap, Method, StatusCode, Uri, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get};
use axum::serve::Listener;
use clap::Parser as _;
use percent_encoding::{
    AsciiSet, CONTROLS, NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode,
};
use rand::Rng;
use rustls::pki_types::pem::PemObject;
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt, ReadBuf};
use tokio_util::io::ReaderStream;
use tower_http::compression::CompressionLayer;
use walkdir::WalkDir;

use crate::archive::{self, ArchiveRequest, ArchiveStore, Extracted};
use crate::assets::{
    APP_CSS, APP_JS, FORMATWORKER_CORE_JS, FORMATWORKER_JAVA_JS, HIGHLIGHT_CSS, HIGHLIGHT_JS,
    HLWORKER_JS, MARKDOWN_CSS, MATERIAL_SYMBOLS_FONT, MATERIAL_SYMBOLS_UI_FONT, ROBOTO_ITALIC,
    ROBOTO_MONO, ROBOTO_NORMAL, TREE_SITTER_JAVA_WASM, WEB_TREE_SITTER_WASM,
};
use crate::cli::Cli;
use crate::encoding;
use crate::file_icons;
use crate::instance::{self, RuntimeContext};
use crate::plugin::{
    self, ActionKind, FormatEngine, IslandKind, PluginHost, PreviewKind, ServiceKind,
};
use crate::plugins::html::{self as html_plugin, FetchKind, fetch_kind};
use crate::plugins::media as media_plugin;
use crate::render::render_markdown_with_sourcepos;
use crate::settings::{self, EffectiveSettings, StoredSettings};
use crate::settings_link;
use crate::trust::{self, TrustState};

const IMAGE_EXT: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "svg", "webp", "bmp", "ico", "avif",
];
const TEXT_EXT: &[&str] = &[
    "txt",
    "log",
    "csv",
    "tsv",
    "json",
    "xml",
    "html",
    "htm",
    "xhtml",
    "xht",
    "css",
    "scss",
    "sass",
    "less",
    "js",
    "mjs",
    "cjs",
    "jsx",
    "ts",
    "tsx",
    "vue",
    "svelte",
    "py",
    "sh",
    "bash",
    "zsh",
    "fish",
    "c",
    "cc",
    "cpp",
    "cxx",
    "h",
    "hpp",
    "cs",
    "java",
    "kt",
    "kts",
    "go",
    "rs",
    "rb",
    "php",
    "pl",
    "pm",
    "lua",
    "sql",
    "ini",
    "cfg",
    "conf",
    "properties",
    "mf",
    "env",
    "diff",
    "patch",
    "mk",
    "bat",
    "ps1",
    "rst",
    "tex",
    "yaml",
    "yml",
    "toml",
    "gradle",
    "lock",
    "proto",
    "graphql",
    "gql",
    "srt",
    "vtt",
    "mdx",
];
const TEXT_NAMES: &[&str] = &[
    "Makefile",
    "Dockerfile",
    "Containerfile",
    "README",
    "LICENSE",
    "NOTICE",
    "Cargo.lock",
    "Cargo.toml",
    "go.mod",
    "go.sum",
    "pom.xml",
    "build.gradle",
    "build.gradle.kts",
    "requirements.txt",
    "Procfile",
    "Gemfile",
    "Rakefile",
    "Vagrantfile",
    ".gitignore",
    ".gitattributes",
    ".dockerignore",
    ".editorconfig",
    ".npmrc",
    ".nvmrc",
    ".env",
];
const SKIP_DIRS: &[&str] = &[
    ".git",
    ".svn",
    ".hg",
    ".idea",
    ".vscode",
    "node_modules",
    "__pycache__",
];
const PATH_SEGMENT_SET: &AsciiSet = &CONTROLS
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
    .add(b'\\');

/// Source pages above this size are still rendered in full, but split into
/// fixed-height chunks so `content-visibility: auto` can skip offscreen layout
/// and paint. Line anchors and syntax highlighting are added lazily per chunk.
const CHUNKED_SOURCE_THRESHOLD: u64 = 256 * 1024;
const SOURCE_CHUNK_LINES: usize = 500;
const DEFAULT_EXPORT_MAX_BYTES: u64 = 50 * 1024 * 1024;
const DEFAULT_EXPORT_MAX_PAGES: u32 = 200;
const DEFAULT_EXPORT_MAX_DEPTH: u32 = 16;
const MAX_FORMATTER_UPLOAD_BYTES: usize = 256 * 1024 * 1024;

/// The standalone HTML preview runs in an opaque origin: scripts may execute,
/// but they cannot read the mirador origin, local files or storage.
/// Direct SVG navigation is sandboxed as well. Links still work after a user
/// click, but embedded `<script>` elements do not run.
const SVG_SANDBOX_CSP: &str = "sandbox allow-top-navigation-by-user-activation";

#[derive(Clone)]
pub struct RuntimeSnapshot {
    pub effective: EffectiveSettings,
    pub trusted: bool,
    pub security_level: u8,
    pub listening_tls: bool,
    /// Canonical working directory captured at startup: the default `--root`
    /// when neither a profile value nor an explicit flag provides one. The
    /// settings process runs separately, so it cannot read the main cwd.
    pub default_root: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum SettingsFlash {
    Saved,
}

#[derive(Clone)]
pub struct SettingsSession {
    expires: Instant,
    link_hash: String,
    flash: Option<SettingsFlash>,
    last_seen: Instant,
    pending_lock: Option<Instant>,
}

#[derive(Clone)]
pub struct RuntimeSettings {
    pub snapshot: Arc<Mutex<RuntimeSnapshot>>,
    pub csrf: String,
    pub settings_sessions: Arc<Mutex<HashMap<String, SettingsSession>>>,
    pub restart: Arc<tokio::sync::Notify>,
    pub instance: Arc<RuntimeContext>,
    pub save_lock: Arc<tokio::sync::Mutex<()>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunOutcome {
    Stopped,
    Restart { profile: Option<String> },
}

#[derive(Clone)]
pub struct AppState {
    pub root: PathBuf,
    pub runtime: Option<Arc<RuntimeSettings>>,
    pub plugins: Arc<PluginHost>,
    pub safe: bool,
    pub no_search: bool,
    pub max_preview: u64,
    pub export_max_bytes: u64,
    pub export_max_pages: u32,
    pub export_max_depth: u32,
    pub trust: TrustState,
    pub verbose: bool,
    /// Port of the read-only HTML origin used for untrusted HTML. `None` means
    /// the second listener is unavailable (trusted/safe, or every port busy);
    /// untrusted HTML then falls back to the source page.
    pub html_port: Option<u16>,
    /// Actual bound main and settings listener ports, used for settings
    /// preflight validation (skipping sockets held by this process).
    pub main_port: Option<u16>,
    pub settings_port: Option<u16>,
    pub tls: bool,
    pub archives: ArchiveStore,
    tokens: Arc<Mutex<HashMap<String, TokenEntry>>>,
    zip_tokens: Arc<Mutex<HashMap<String, ZipToken>>>,
    cache: Arc<Mutex<HashMap<PathBuf, CacheEntry>>>,
}

/// A folder zip that has been built into the system temp directory and waits
/// for the browser to fetch it. Dropping the entry deletes the temp file.
struct ZipToken {
    rel: String,
    name: String,
    path: tempfile::TempPath,
    expires: Instant,
    created: Instant,
    size: u64,
}

const ZIP_TOKEN_TTL: Duration = Duration::from_secs(600);
const MAX_ZIP_TOKENS: usize = 8;
const MAX_ZIP_TEMP_BYTES: u64 = 256 * 1024 * 1024;
const MAX_OPEN_TOKENS: usize = 1024;

#[derive(Debug, Clone)]
struct TokenEntry {
    path: String,
    expires: Instant,
}

#[derive(Debug, Clone)]
struct CacheEntry {
    mtime: SystemTime,
    size: u64,
    rel: String,
    encoding: String,
    charset: String,
    lines: usize,
    html: String,
}

impl AppState {
    pub fn new(
        root: PathBuf,
        safe: bool,
        no_search: bool,
        max_preview: u64,
        trust: TrustState,
    ) -> Self {
        Self {
            root,
            runtime: None,
            plugins: Arc::new(PluginHost::builtins()),
            safe,
            no_search,
            max_preview,
            export_max_bytes: DEFAULT_EXPORT_MAX_BYTES,
            export_max_pages: DEFAULT_EXPORT_MAX_PAGES,
            export_max_depth: DEFAULT_EXPORT_MAX_DEPTH,
            trust,
            verbose: false,
            html_port: None,
            main_port: None,
            settings_port: None,
            tls: false,
            archives: ArchiveStore::new(),
            tokens: Arc::new(Mutex::new(HashMap::new())),
            zip_tokens: Arc::new(Mutex::new(HashMap::new())),
            cache: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn with_verbose(mut self, verbose: bool) -> Self {
        self.verbose = verbose;
        self
    }

    pub fn with_export_limits(mut self, max_bytes: u64, max_pages: u32, max_depth: u32) -> Self {
        self.export_max_bytes = max_bytes;
        self.export_max_pages = max_pages;
        self.export_max_depth = max_depth;
        self
    }

    pub fn with_html_port(mut self, port: Option<u16>) -> Self {
        self.html_port = port;
        self
    }

    pub fn with_listen_ports(mut self, main_port: u16, settings_port: Option<u16>) -> Self {
        self.main_port = Some(main_port);
        self.settings_port = settings_port;
        self
    }

    pub fn with_tls(mut self, tls: bool) -> Self {
        self.tls = tls;
        self
    }

    pub fn with_runtime(mut self, runtime: Arc<RuntimeSettings>) -> Self {
        self.runtime = Some(runtime);
        self
    }

    pub fn with_plugins(mut self, plugins: Arc<PluginHost>) -> Self {
        self.plugins = plugins;
        self
    }

    fn store_token(&self, rel: &str) -> String {
        let token = random_nonce();
        let now = Instant::now();
        let mut tokens = self.tokens.lock().unwrap();
        tokens.retain(|_, entry| entry.expires > now);
        while tokens.len() >= MAX_OPEN_TOKENS {
            let Some(oldest) = tokens
                .iter()
                .min_by_key(|(_, entry)| entry.expires)
                .map(|(key, _)| key.clone())
            else {
                break;
            };
            tokens.remove(&oldest);
        }
        tokens.insert(
            token.clone(),
            TokenEntry {
                path: rel.to_string(),
                expires: now + Duration::from_secs(60),
            },
        );
        token
    }

    fn store_zip_token(
        &self,
        rel: &str,
        name: String,
        path: tempfile::TempPath,
        size: u64,
    ) -> Option<String> {
        if size > MAX_ZIP_TEMP_BYTES {
            return None;
        }
        let token = random_nonce();
        let now = Instant::now();
        let mut tokens = self.zip_tokens.lock().unwrap();
        tokens.retain(|_, entry| entry.expires > now);
        while tokens.len() >= MAX_ZIP_TOKENS
            || tokens.values().map(|entry| entry.size).sum::<u64>() + size > MAX_ZIP_TEMP_BYTES
        {
            let Some(oldest) = tokens
                .iter()
                .min_by_key(|(_, entry)| entry.created)
                .map(|(key, _)| key.clone())
            else {
                break;
            };
            tokens.remove(&oldest);
        }
        tokens.insert(
            token.clone(),
            ZipToken {
                rel: rel.to_string(),
                name,
                path,
                expires: now + ZIP_TOKEN_TTL,
                created: now,
                size,
            },
        );
        Some(token)
    }

    fn consume_token(&self, token: &str, rel: &str) -> bool {
        let mut tokens = self.tokens.lock().unwrap();
        match tokens.remove(token) {
            Some(entry) => entry.path == rel && entry.expires > Instant::now(),
            None => false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Markdown,
    Html,
    Text,
    Binary,
}

#[derive(Debug, Clone)]
struct FileInfo {
    kind: Kind,
    mime: String,
}

pub fn app(state: AppState) -> Router {
    Router::new()
        .route("/search", get(search))
        .route("/_format", any(format_source))
        .route("/_nav", get(nav))
        .route("/_assets/highlight.js", get(asset_highlight_js))
        .route("/_assets/highlight.css", get(asset_highlight_css))
        .route("/_assets/markdown.css", get(asset_markdown_css))
        .route("/_assets/app.css", get(asset_app_css))
        .route("/_assets/app.js", get(asset_app_js))
        .route("/_assets/hlworker.js", get(asset_hlworker_js))
        .route(
            "/_assets/formatworker-core.js",
            get(asset_formatworker_core_js),
        )
        .route(
            "/_assets/formatworker-java.js",
            get(asset_formatworker_java_js),
        )
        .route(
            "/_assets/web-tree-sitter.wasm",
            get(asset_web_tree_sitter_wasm),
        )
        .route(
            "/_assets/tree-sitter-java_orchard.wasm",
            get(asset_tree_sitter_java_wasm),
        )
        .route(
            "/_assets/roboto-latin-wght-normal.woff2",
            get(asset_roboto_normal),
        )
        .route(
            "/_assets/roboto-latin-wght-italic.woff2",
            get(asset_roboto_italic),
        )
        .route(
            "/_assets/roboto-mono-latin-wght-normal.woff2",
            get(asset_roboto_mono),
        )
        .route(
            "/_assets/material-symbols-rounded.woff2",
            get(asset_material_symbols),
        )
        .route(
            "/_assets/material-symbols-rounded-ui.woff2",
            get(asset_material_symbols_ui),
        )
        .fallback(handle)
        .with_state(state.clone())
        .layer(middleware::from_fn_with_state(state, log_request))
        .layer(CompressionLayer::new())
}

/// Standalone settings origin. Only the settings page, its actions and the
/// embedded assets it needs are exposed here; the main origin has no settings
/// routes and cannot share DOM/script access with this origin.
pub fn settings_app(state: AppState) -> Router {
    Router::new()
        .route("/settings", get(settings_page).post(settings_save))
        .route("/settings/lock", any(settings_lock))
        .route("/_assets/markdown.css", get(settings_asset_markdown_css))
        .route("/_assets/app.css", get(settings_asset_app_css))
        .route("/_assets/app.js", get(settings_asset_app_js))
        .route(
            "/_assets/roboto-latin-wght-normal.woff2",
            get(settings_asset_roboto_normal),
        )
        .route(
            "/_assets/roboto-latin-wght-italic.woff2",
            get(settings_asset_roboto_italic),
        )
        .route(
            "/_assets/roboto-mono-latin-wght-normal.woff2",
            get(settings_asset_roboto_mono),
        )
        .route(
            "/_assets/material-symbols-rounded.woff2",
            get(settings_asset_material_symbols),
        )
        .route(
            "/_assets/material-symbols-rounded-ui.woff2",
            get(settings_asset_material_symbols_ui),
        )
        .fallback(settings_not_found)
        .with_state(state.clone())
        .layer(middleware::from_fn_with_state(state, log_request))
        .layer(CompressionLayer::new())
}

async fn settings_not_found(method: Method) -> Response {
    plain_error(StatusCode::NOT_FOUND, "页面不存在", method == Method::HEAD)
}

async fn settings_asset_markdown_css(Query(query): Query<HashMap<String, String>>) -> Response {
    if internal_marker(&query) == Some("asset") {
        asset_response(MARKDOWN_CSS.as_bytes(), "text/css; charset=utf-8")
    } else {
        plain_error(StatusCode::NOT_FOUND, "页面不存在", false)
    }
}

async fn settings_asset_app_css(Query(query): Query<HashMap<String, String>>) -> Response {
    if internal_marker(&query) == Some("asset") {
        asset_response_owned(
            crate::assets::app_css().into_bytes(),
            "text/css; charset=utf-8",
        )
    } else {
        plain_error(StatusCode::NOT_FOUND, "页面不存在", false)
    }
}

async fn settings_asset_app_js(Query(query): Query<HashMap<String, String>>) -> Response {
    if internal_marker(&query) == Some("asset") {
        asset_response(APP_JS, "text/javascript; charset=utf-8")
    } else {
        plain_error(StatusCode::NOT_FOUND, "页面不存在", false)
    }
}

async fn settings_asset_roboto_normal(Query(query): Query<HashMap<String, String>>) -> Response {
    if internal_marker(&query) == Some("asset") {
        asset_response(ROBOTO_NORMAL, "font/woff2")
    } else {
        plain_error(StatusCode::NOT_FOUND, "页面不存在", false)
    }
}

async fn settings_asset_roboto_italic(Query(query): Query<HashMap<String, String>>) -> Response {
    if internal_marker(&query) == Some("asset") {
        asset_response(ROBOTO_ITALIC, "font/woff2")
    } else {
        plain_error(StatusCode::NOT_FOUND, "页面不存在", false)
    }
}

async fn settings_asset_roboto_mono(Query(query): Query<HashMap<String, String>>) -> Response {
    if internal_marker(&query) == Some("asset") {
        asset_response(ROBOTO_MONO, "font/woff2")
    } else {
        plain_error(StatusCode::NOT_FOUND, "页面不存在", false)
    }
}

async fn settings_asset_material_symbols(Query(query): Query<HashMap<String, String>>) -> Response {
    if internal_marker(&query) == Some("asset") {
        asset_response(MATERIAL_SYMBOLS_FONT, "font/woff2")
    } else {
        plain_error(StatusCode::NOT_FOUND, "页面不存在", false)
    }
}

async fn settings_asset_material_symbols_ui(
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if internal_marker(&query) == Some("asset") {
        asset_response(MATERIAL_SYMBOLS_UI_FONT, "font/woff2")
    } else {
        plain_error(StatusCode::NOT_FOUND, "页面不存在", false)
    }
}

/// Read-only static server for the HTML origin. It deliberately has no mirador
/// routes: no search, no nav JSON, no embedded assets. Everything under the
/// root is served as raw bytes with its real MIME, and HTML runs as a normal
/// top-level document on this separate origin.
pub fn app_static(state: AppState) -> Router {
    Router::new()
        .fallback(handle_static)
        .with_state(state.clone())
        .layer(middleware::from_fn_with_state(state, log_request))
        .layer(CompressionLayer::new())
}

/// `--verbose` access log. Request paths are enough to tell whether the browser
/// asked for CSS; one-time trust tokens are redacted so logs can be shared.
async fn log_request(State(state): State<AppState>, request: Request, next: Next) -> Response {
    if !state.verbose {
        return next.run(request).await;
    }
    let method = request.method().clone();
    let uri = request.uri().clone();
    let dest = request
        .headers()
        .get("sec-fetch-dest")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("-")
        .to_string();
    let started = Instant::now();
    let response = next.run(request).await;
    let content_type = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("-");
    let content_length = response
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("-");
    eprintln!(
        "{} {} dest={} -> {} type={} len={} ({} ms)",
        method,
        loggable_uri(&uri),
        dest,
        response.status().as_u16(),
        content_type,
        content_length,
        started.elapsed().as_millis()
    );
    response
}

fn loggable_uri(uri: &Uri) -> String {
    let Some(query) = uri.query() else {
        return uri.path().to_string();
    };
    let mut redacted = String::new();
    for (index, part) in query.split('&').enumerate() {
        if index > 0 {
            redacted.push('&');
        }
        let (name, value) = match part.split_once('=') {
            Some((name, value)) => (name, Some(value)),
            None => (part, None),
        };
        if name.eq_ignore_ascii_case("open")
            || name.eq_ignore_ascii_case("token")
            || name.eq_ignore_ascii_case("access")
        {
            redacted.push_str(name);
            redacted.push_str("=***");
        } else if let Some(value) = value {
            redacted.push_str(name);
            redacted.push('=');
            redacted.push_str(value);
        } else {
            redacted.push_str(name);
        }
    }
    format!("{}?{}", uri.path(), redacted)
}

const INTERNAL_QUERY_KEY: &str = "__mirador";

fn internal_marker(query: &HashMap<String, String>) -> Option<&str> {
    query.get(INTERNAL_QUERY_KEY).map(String::as_str)
}

async fn asset_highlight_js(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    asset_or_file(
        state,
        method,
        uri,
        headers,
        query,
        HIGHLIGHT_JS,
        "text/javascript; charset=utf-8",
    )
    .await
}

async fn asset_highlight_css(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    asset_or_file(
        state,
        method,
        uri,
        headers,
        query,
        HIGHLIGHT_CSS.as_bytes(),
        "text/css; charset=utf-8",
    )
    .await
}

async fn asset_markdown_css(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    asset_or_file(
        state,
        method,
        uri,
        headers,
        query,
        MARKDOWN_CSS.as_bytes(),
        "text/css; charset=utf-8",
    )
    .await
}

async fn asset_app_css(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if internal_marker(&query) == Some("asset") {
        return asset_response_owned(
            crate::assets::app_css().into_bytes(),
            "text/css; charset=utf-8",
        );
    }
    handle(State(state), method, uri, headers, Query(query)).await
}

async fn asset_app_js(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    asset_or_file(
        state,
        method,
        uri,
        headers,
        query,
        APP_JS,
        "text/javascript; charset=utf-8",
    )
    .await
}

async fn asset_hlworker_js(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    asset_or_file(
        state,
        method,
        uri,
        headers,
        query,
        HLWORKER_JS,
        "text/javascript; charset=utf-8",
    )
    .await
}

async fn asset_formatworker_core_js(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    asset_or_file(
        state,
        method,
        uri,
        headers,
        query,
        FORMATWORKER_CORE_JS,
        "text/javascript; charset=utf-8",
    )
    .await
}

async fn asset_formatworker_java_js(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    asset_or_file(
        state,
        method,
        uri,
        headers,
        query,
        FORMATWORKER_JAVA_JS,
        "text/javascript; charset=utf-8",
    )
    .await
}

async fn asset_web_tree_sitter_wasm(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    asset_or_file(
        state,
        method,
        uri,
        headers,
        query,
        WEB_TREE_SITTER_WASM,
        "application/wasm",
    )
    .await
}

async fn asset_tree_sitter_java_wasm(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    asset_or_file(
        state,
        method,
        uri,
        headers,
        query,
        TREE_SITTER_JAVA_WASM,
        "application/wasm",
    )
    .await
}

async fn asset_roboto_normal(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    asset_or_file(
        state,
        method,
        uri,
        headers,
        query,
        ROBOTO_NORMAL,
        "font/woff2",
    )
    .await
}

async fn asset_roboto_italic(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    asset_or_file(
        state,
        method,
        uri,
        headers,
        query,
        ROBOTO_ITALIC,
        "font/woff2",
    )
    .await
}

async fn asset_roboto_mono(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    asset_or_file(
        state,
        method,
        uri,
        headers,
        query,
        ROBOTO_MONO,
        "font/woff2",
    )
    .await
}

async fn asset_material_symbols(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    asset_or_file(
        state,
        method,
        uri,
        headers,
        query,
        MATERIAL_SYMBOLS_FONT,
        "font/woff2",
    )
    .await
}

async fn asset_material_symbols_ui(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    asset_or_file(
        state,
        method,
        uri,
        headers,
        query,
        MATERIAL_SYMBOLS_UI_FONT,
        "font/woff2",
    )
    .await
}

async fn asset_or_file(
    state: AppState,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    query: HashMap<String, String>,
    bytes: &'static [u8],
    content_type: &'static str,
) -> Response {
    if internal_marker(&query) == Some("asset") {
        return asset_response(bytes, content_type);
    }
    handle(State(state), method, uri, headers, Query(query)).await
}

fn asset_response(bytes: &'static [u8], content_type: &'static str) -> Response {
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CONTENT_LENGTH, bytes.len().to_string())
        .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
        .header("X-Content-Type-Options", "nosniff")
        .body(Body::from(Bytes::from_static(bytes)))
        .unwrap()
}

fn asset_response_owned(bytes: Vec<u8>, content_type: &'static str) -> Response {
    let length = bytes.len();
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CONTENT_LENGTH, length.to_string())
        .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
        .header("X-Content-Type-Options", "nosniff")
        .body(Body::from(Bytes::from(bytes)))
        .unwrap()
}

pub fn load_tls(cert_path: &Path, key_path: &Path) -> anyhow::Result<tokio_rustls::TlsAcceptor> {
    let cert_bytes = std::fs::read(cert_path)
        .with_context(|| format!("无法读取 TLS 证书: {}", cert_path.display()))?;
    let certs = rustls::pki_types::CertificateDer::pem_slice_iter(&cert_bytes)
        .collect::<Result<Vec<_>, _>>()
        .with_context(|| format!("无法解析 TLS 证书: {}", cert_path.display()))?;
    if certs.is_empty() {
        anyhow::bail!("TLS 证书文件不包含有效证书: {}", cert_path.display());
    }
    let key_bytes = std::fs::read(key_path)
        .with_context(|| format!("无法读取 TLS 私钥: {}", key_path.display()))?;
    let key = rustls::pki_types::PrivateKeyDer::from_pem_slice(&key_bytes)
        .with_context(|| format!("无法解析 TLS 私钥: {}", key_path.display()))?;
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .context("TLS 协议版本初始化失败")?
        .with_no_client_auth()
        .with_single_cert(certs, key)
        .context("TLS 证书与私钥不匹配或格式无效")?;
    Ok(tokio_rustls::TlsAcceptor::from(Arc::new(config)))
}

fn host_has_port(host: &str) -> bool {
    if host.starts_with('[') {
        return host
            .find(']')
            .is_some_and(|end| host[end + 1..].starts_with(':'));
    }
    host.rsplit_once(':').is_some_and(|(name, port)| {
        !name.is_empty() && !port.is_empty() && port.chars().all(|ch| ch.is_ascii_digit())
    })
}

/// Build the 308 redirect response for a plaintext HTTP request arriving on a
/// TLS listener port. Returns None when the request line is malformed or the
/// Host header contains unsafe characters.
fn https_redirect_response(request: &str, local: std::net::SocketAddr) -> Option<String> {
    let first_line = request.lines().next()?.trim_end_matches('\r');
    let mut parts = first_line.split_whitespace();
    let _method = parts.next()?;
    let target = parts.next()?;
    if target.is_empty() || target.chars().any(|ch| ch.is_control()) {
        return None;
    }
    let mut host: Option<&str> = None;
    for line in request.lines().skip(1) {
        let line = line.trim_end_matches('\r');
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':')
            && name.trim().eq_ignore_ascii_case("host")
        {
            let value = value.trim();
            if value.is_empty() {
                continue;
            }
            if value.chars().any(|ch| {
                ch.is_control() || ch.is_whitespace() || matches!(ch, '/' | '\\' | '@' | '?' | '#')
            }) {
                return None;
            }
            host = Some(value);
            break;
        }
    }
    let fallback = format_addr(&local.ip().to_string(), local.port());
    let authority = match host {
        Some(value) if host_has_port(value) => value.to_string(),
        Some(value) => {
            if local.port() == 443 {
                value.to_string()
            } else {
                format!("{value}:{}", local.port())
            }
        }
        None => fallback,
    };
    let path = if let Some(rest) = target
        .strip_prefix("http://")
        .or_else(|| target.strip_prefix("https://"))
    {
        match rest.find(['/', '?']) {
            Some(index) if rest.as_bytes()[index] == b'/' => rest[index..].to_string(),
            Some(index) => format!("/{}", &rest[index..]),
            None => "/".to_string(),
        }
    } else if target.starts_with('/') {
        target.to_string()
    } else {
        format!("/{target}")
    };
    let location = format!("https://{authority}{path}");
    Some(format!(
        "HTTP/1.1 308 Permanent Redirect\r\nLocation: {location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    ))
}

async fn handle_plain_http(mut stream: tokio::net::TcpStream) {
    let local = stream
        .local_addr()
        .unwrap_or_else(|_| std::net::SocketAddr::from(([127, 0, 0, 1], 443)));
    let mut buffer = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    loop {
        match stream.read(&mut chunk).await {
            Ok(0) => break,
            Ok(read) => {
                buffer.extend_from_slice(&chunk[..read]);
                if buffer.windows(4).any(|window| window == b"\r\n\r\n") || buffer.len() >= 8192 {
                    break;
                }
            }
            Err(_) => return,
        }
    }
    let request = String::from_utf8_lossy(&buffer);
    if let Some(response) = https_redirect_response(&request, local) {
        let _ = stream.write_all(response.as_bytes()).await;
        let _ = stream.shutdown().await;
    }
}

const TLS_PEEK_TIMEOUT: Duration = Duration::from_secs(5);
const TLS_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
const TLS_MAX_HANDSHAKES: usize = 128;

struct TlsListener {
    accepted: tokio::sync::mpsc::UnboundedReceiver<(
        tokio_rustls::server::TlsStream<tokio::net::TcpStream>,
        std::net::SocketAddr,
    )>,
    local_addr: Result<std::net::SocketAddr, String>,
    accept_task: tokio::task::JoinHandle<()>,
}

impl TlsListener {
    fn new(tcp: tokio::net::TcpListener, acceptor: tokio_rustls::TlsAcceptor) -> Self {
        let local_addr = tcp.local_addr().map_err(|error| error.to_string());
        let (tx, accepted) = tokio::sync::mpsc::unbounded_channel();
        let semaphore = Arc::new(tokio::sync::Semaphore::new(TLS_MAX_HANDSHAKES));
        let accept_task = tokio::spawn(async move {
            loop {
                let (stream, addr) = match tcp.accept().await {
                    Ok(ok) => ok,
                    Err(_) => continue,
                };
                let acceptor = acceptor.clone();
                let tx = tx.clone();
                let Ok(permit) = semaphore.clone().acquire_owned().await else {
                    return;
                };
                tokio::spawn(async move {
                    let permit = permit;
                    let mut first = [0u8; 1];
                    let peek =
                        tokio::time::timeout(TLS_PEEK_TIMEOUT, stream.peek(&mut first)).await;
                    match peek {
                        Ok(Ok(1)) if first[0] == 0x16 => {
                            if let Ok(Ok(tls)) =
                                tokio::time::timeout(TLS_HANDSHAKE_TIMEOUT, acceptor.accept(stream))
                                    .await
                            {
                                let _ = tx.send((tls, addr));
                            }
                        }
                        Ok(Ok(0)) | Ok(Err(_)) | Err(_) => {}
                        Ok(Ok(_)) => {
                            tokio::spawn(async move {
                                let _permit = permit;
                                let _ = tokio::time::timeout(
                                    TLS_PEEK_TIMEOUT,
                                    handle_plain_http(stream),
                                )
                                .await;
                            });
                        }
                    }
                });
            }
        });
        Self {
            accepted,
            local_addr,
            accept_task,
        }
    }
}

impl Drop for TlsListener {
    fn drop(&mut self) {
        self.accept_task.abort();
    }
}

impl Listener for TlsListener {
    type Io = tokio_rustls::server::TlsStream<tokio::net::TcpStream>;
    type Addr = std::net::SocketAddr;

    async fn accept(&mut self) -> (Self::Io, Self::Addr) {
        if let Some(accepted) = self.accepted.recv().await {
            return accepted;
        }
        std::future::pending().await
    }

    fn local_addr(&self) -> std::io::Result<Self::Addr> {
        match &self.local_addr {
            Ok(addr) => Ok(*addr),
            Err(message) => Err(std::io::Error::other(message.clone())),
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn run(
    cli: Cli,
    root: PathBuf,
    max_preview: u64,
    export_max_bytes: u64,
    trust: TrustState,
    tls: Option<tokio_rustls::TlsAcceptor>,
    effective: EffectiveSettings,
    instance_ctx: Arc<RuntimeContext>,
) -> anyhow::Result<RunOutcome> {
    let plugins = Arc::new(PluginHost::load());
    if !plugins.diagnostics.is_empty() {
        for diagnostic in &plugins.diagnostics {
            eprintln!("mirador: 插件：{diagnostic}");
        }
    }
    let default_root = std::env::current_dir()
        .ok()
        .and_then(|dir| std::fs::canonicalize(dir).ok())
        .map(|dir| dir.to_string_lossy().to_string());
    let runtime = Arc::new(RuntimeSettings {
        snapshot: Arc::new(Mutex::new(RuntimeSnapshot {
            effective,
            trusted: trust.trusted,
            security_level: trust.security_level,
            listening_tls: tls.is_some(),
            default_root: default_root.clone(),
        })),
        csrf: random_nonce(),
        settings_sessions: Arc::new(Mutex::new(HashMap::new())),
        restart: Arc::new(tokio::sync::Notify::new()),
        instance: instance_ctx.clone(),
        save_lock: Arc::new(tokio::sync::Mutex::new(())),
    });
    let restart_signal = runtime.restart.clone();
    let mut state = AppState::new(root, cli.safe, cli.no_search, max_preview, trust)
        .with_verbose(cli.verbose)
        .with_tls(tls.is_some())
        .with_export_limits(export_max_bytes, cli.export_max_pages, cli.export_max_depth)
        .with_runtime(runtime.clone())
        .with_plugins(plugins);

    let mut bound = None;
    let mut last_err = None;
    for offset in 0..=cli.port_tries {
        let Some(port) = cli.port.checked_add(offset) else {
            break;
        };
        let addr = format_addr(&cli.host, port);
        match tokio::net::TcpListener::bind(&addr).await {
            Ok(listener) => {
                bound = Some((listener, port));
                break;
            }
            Err(err) => last_err = Some(err),
        }
    }
    let (listener, port) = bound.ok_or_else(|| {
        anyhow::anyhow!(
            "无法绑定 {}:{}（尝试 {} 次）: {}",
            cli.host,
            cli.port,
            cli.port_tries as u32 + 1,
            last_err.map(|e| e.to_string()).unwrap_or_default()
        )
    })?;

    // Untrusted HTML runs on its own origin. Trusted roots keep the plain
    // top-level raw path, and --safe never starts the second listener.
    let (html_listener, html_port) = if !cli.safe && !trust.trusted {
        bind_html(&cli, port).await
    } else {
        (None, None)
    };
    state = state
        .with_html_port(html_port)
        .with_listen_ports(port, None);

    let app = app(state.clone());
    let html_app = html_listener.as_ref().map(|_| app_static(state.clone()));

    let scheme = if tls.is_some() { "https" } else { "http" };
    let main_origin = format!("{scheme}://{}", format_addr(&cli.host, port));
    let (effective_snapshot, trusted_snapshot, security_snapshot) = {
        let snapshot = runtime.snapshot.lock().unwrap();
        (
            snapshot.effective.clone(),
            snapshot.trusted,
            snapshot.security_level,
        )
    };
    let runtime_record = instance::RuntimeRecord {
        code: instance_ctx.code.clone(),
        kind: instance_ctx.kind(),
        profile: instance_ctx.profile_name(),
        pid: std::process::id(),
        started_unix: instance::now_unix(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        root: instance_ctx.root.to_string_lossy().to_string(),
        config_id: instance_ctx.config_id(),
        config_dir: instance_ctx
            .config_dir()
            .map(|path| path.to_string_lossy().to_string()),
        settings_path: instance_ctx
            .settings_path()
            .map(|path| path.to_string_lossy().to_string()),
        lock_path: instance_ctx.lock_path.to_string_lossy().to_string(),
        main_origin,
        main_port: port,
        html_port,
        settings_origin: String::new(),
        settings_port: None,
        effective: Some(effective_snapshot),
        trusted: Some(trusted_snapshot),
        security_level: Some(security_snapshot),
        default_root,
        cli_overrides: instance_ctx.cli_overrides(),
    };
    let runtime_guard = match instance::write_runtime(&instance_ctx.base_dir, &runtime_record) {
        Ok(guard) => Some(guard),
        Err(error) => {
            eprintln!("warning: could not record instance runtime state: {error}");
            None
        }
    };
    print_banner(
        &cli,
        &state.root,
        max_preview,
        state.trust,
        port,
        html_port,
        tls.is_some(),
        instance_ctx.as_ref(),
    );

    let (shutdown_tx, _) = tokio::sync::broadcast::channel::<()>(1);
    let mut tasks = tokio::task::JoinSet::new();
    {
        let mut rx = shutdown_tx.subscribe();
        let acceptor = tls.clone();
        tasks.spawn(async move {
            if let Some(acceptor) = acceptor {
                axum::serve(TlsListener::new(listener, acceptor), app)
                    .with_graceful_shutdown(async move {
                        let _ = rx.recv().await;
                    })
                    .await
            } else {
                axum::serve(listener, app)
                    .with_graceful_shutdown(async move {
                        let _ = rx.recv().await;
                    })
                    .await
            }
        });
    }
    if let (Some(html_listener), Some(html_app)) = (html_listener, html_app) {
        let mut rx = shutdown_tx.subscribe();
        let acceptor = tls.clone();
        tasks.spawn(async move {
            if let Some(acceptor) = acceptor {
                axum::serve(TlsListener::new(html_listener, acceptor), html_app)
                    .with_graceful_shutdown(async move {
                        let _ = rx.recv().await;
                    })
                    .await
            } else {
                axum::serve(html_listener, html_app)
                    .with_graceful_shutdown(async move {
                        let _ = rx.recv().await;
                    })
                    .await
            }
        });
    }
    let mut restart_requested = false;
    let mut restart_profile: Option<String> = None;
    let mut restart_watch = tokio::time::interval(Duration::from_millis(100));
    tokio::select! {
        _ = shutdown_signal() => {
            let _ = shutdown_tx.send(());
        }
        _ = restart_signal.notified() => {
            restart_requested = true;
            let _ = shutdown_tx.send(());
        }
        _ = async {
            loop {
                restart_watch.tick().await;
                if instance::restart_request_pending(&instance_ctx.base_dir, &instance_ctx.code) {
                    break;
                }
            }
        } => {
            restart_profile = instance::take_restart_request(
                &instance_ctx.base_dir,
                &instance_ctx.code,
            )
            .flatten();
            let _ = instance::update_runtime_settings_origin(
                &instance_ctx.base_dir,
                &instance_ctx.code,
                "",
                None,
            );
            restart_requested = true;
            let _ = shutdown_tx.send(());
        }
        result = tasks.join_next() => {
            let _ = shutdown_tx.send(());
            if let Some(result) = result {
                result??;
            }
        }
    }
    while let Some(result) = tasks.join_next().await {
        result??;
    }
    drop(runtime_guard);
    Ok(if restart_requested {
        RunOutcome::Restart {
            profile: restart_profile,
        }
    } else {
        RunOutcome::Stopped
    })
}

struct SettingsProcessLock {
    path: PathBuf,
    file: Option<std::fs::File>,
}

impl SettingsProcessLock {
    fn acquire(path: &Path) -> anyhow::Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)?;
        file.try_lock()
            .map_err(|_| anyhow::anyhow!("已有设置页进程在运行"))?;
        Ok(Self {
            path: path.to_path_buf(),
            file: Some(file),
        })
    }
}

impl Drop for SettingsProcessLock {
    fn drop(&mut self) {
        self.file.take();
        let _ = std::fs::remove_file(&self.path);
    }
}

pub async fn run_settings_process(
    base_dir: PathBuf,
    record: instance::RuntimeRecord,
    ready_file: PathBuf,
) -> anyhow::Result<()> {
    let lock_path = instance::settings_process_lock_path(&base_dir, &record.code);
    let _process_lock = SettingsProcessLock::acquire(&lock_path)?;
    let effective = record
        .effective
        .clone()
        .ok_or_else(|| anyhow::anyhow!("运行记录缺少当前生效配置"))?;
    let trusted = record.trusted.unwrap_or(false);
    let security_level = record.security_level.unwrap_or(0);
    let root = PathBuf::from(&record.root);
    let profile_location = match record.kind {
        instance::InstanceKind::Profile => {
            let config_dir = record
                .config_dir
                .as_ref()
                .map(PathBuf::from)
                .ok_or_else(|| anyhow::anyhow!("运行记录缺少 profile 配置目录"))?;
            Some(instance::InstanceLocation {
                config_id: record
                    .config_id
                    .clone()
                    .or_else(|| record.profile.clone())
                    .unwrap_or_else(|| "profile".to_string()),
                config_dir,
                profile: record.profile.clone(),
            })
        }
        instance::InstanceKind::Ephemeral => None,
    };
    let runtime_ctx = Arc::new(RuntimeContext::new(
        base_dir.clone(),
        root.clone(),
        record.code.clone(),
        PathBuf::from(&record.lock_path),
        profile_location.clone(),
    ));
    runtime_ctx.set_cli_overrides(record.cli_overrides.clone());
    let runtime = Arc::new(RuntimeSettings {
        snapshot: Arc::new(Mutex::new(RuntimeSnapshot {
            effective: effective.clone(),
            trusted,
            security_level,
            listening_tls: record.main_origin.starts_with("https://"),
            default_root: record.default_root.clone(),
        })),
        csrf: random_nonce(),
        settings_sessions: Arc::new(Mutex::new(HashMap::new())),
        restart: Arc::new(tokio::sync::Notify::new()),
        instance: runtime_ctx.clone(),
        save_lock: Arc::new(tokio::sync::Mutex::new(())),
    });
    let host = effective.host.clone();
    let (listener, settings_port) = bind_settings(
        &host,
        effective.settings_port,
        record.main_port,
        record.html_port,
    )
    .await
    .ok_or_else(|| anyhow::anyhow!("无法绑定设置页端口"))?;
    let tls_acceptor = match (&effective.tls_cert, &effective.tls_key) {
        (Some(cert), Some(key)) => Some(load_tls(cert, key)?),
        _ => None,
    };
    let scheme = if tls_acceptor.is_some() {
        "https"
    } else {
        "http"
    };
    let link_host = match host.as_str() {
        "0.0.0.0" => "127.0.0.1",
        "::" => "::1",
        other => other,
    };
    let settings_origin = format!("{scheme}://{}", format_addr(link_host, settings_port));
    let max_preview_bytes =
        crate::cli::parse_size_for(&effective.max_preview, "--max-preview").unwrap_or(0);
    let export_max_bytes =
        crate::cli::parse_size_for(&effective.export_max_bytes, "--export-max-bytes").unwrap_or(0);
    let plugins = Arc::new(PluginHost::load());
    let state = AppState::new(
        root,
        effective.safe,
        effective.no_search,
        max_preview_bytes,
        TrustState::new(trusted, security_level),
    )
    .with_verbose(effective.verbose)
    .with_tls(tls_acceptor.is_some())
    .with_export_limits(
        export_max_bytes,
        effective.export_max_pages,
        effective.export_max_depth,
    )
    .with_listen_ports(record.main_port, Some(settings_port))
    .with_html_port(record.html_port)
    .with_runtime(runtime.clone())
    .with_plugins(plugins);

    let link_path = runtime_ctx.link_path();
    let cleanup_ctx = runtime_ctx.clone();
    let generated = settings_link::generate_at_path(&link_path)?;
    let generated_hash = settings_link::load_active(&link_path).map(|record| record.hash);
    let _ = instance::update_runtime_settings_origin(
        &base_dir,
        &record.code,
        &settings_origin,
        Some(settings_port),
    );
    let ready_text = format!(
        "设置页链接：{}\n有效期至：{}（{} 分钟内有效，可重复打开；保存并重启后失效）\n",
        settings_link::link_url(&settings_origin, &generated.token),
        generated.expires_label,
        settings_link::LINK_TTL.as_secs() / 60
    );
    if let Some(parent) = ready_file.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(&ready_file, ready_text)?;

    let app = settings_app(state);
    let restart = runtime.restart.clone();
    let stop_path = instance::settings_stop_path(&base_dir, &record.code);
    let main_lock = PathBuf::from(&record.lock_path);
    let expires_unix = generated.expires_unix;
    let shutdown = async move {
        let mut tick = tokio::time::interval(Duration::from_millis(150));
        let mut main_lock_misses = 0;
        loop {
            tokio::select! {
                _ = shutdown_signal() => break,
                _ = restart.notified() => break,
                _ = tick.tick() => {
                    if stop_path.exists() || settings_link::now_unix() >= expires_unix {
                        break;
                    }
                    if instance::runtime_lock_held(&main_lock) {
                        main_lock_misses = 0;
                    } else {
                        main_lock_misses += 1;
                        if main_lock_misses >= 3 {
                            break;
                        }
                    }
                }
            }
        }
    };
    let result = if let Some(acceptor) = tls_acceptor {
        axum::serve(TlsListener::new(listener, acceptor), app)
            .with_graceful_shutdown(shutdown)
            .await
    } else {
        axum::serve(listener, app)
            .with_graceful_shutdown(shutdown)
            .await
    };
    let _ = std::fs::remove_file(&ready_file);
    let _ = std::fs::remove_file(instance::settings_stop_path(&base_dir, &record.code));
    if let Some(expected_hash) = generated_hash.as_deref() {
        let _ = settings_link::revoke_if_hash(&link_path, expected_hash);
        let current_link = cleanup_ctx.link_path();
        if current_link != link_path {
            let _ = settings_link::revoke_if_hash(&current_link, expected_hash);
        }
    }
    let _ = instance::update_runtime_settings_origin(&base_dir, &record.code, "", None);
    result?;
    Ok(())
}

/// The HTML origin gets its own fixed retry budget: `--port-tries` describes
/// the main listener, and a caller that pins the main port to one attempt
/// should still let the HTML origin move out of the way.
const HTML_PORT_TRIES: u16 = 10;

async fn bind_html(cli: &Cli, main_port: u16) -> (Option<tokio::net::TcpListener>, Option<u16>) {
    let start = cli.html_port.unwrap_or_else(|| main_port.saturating_add(1));
    for offset in 0..HTML_PORT_TRIES {
        let Some(port) = start.checked_add(offset) else {
            break;
        };
        if port == main_port {
            continue;
        }
        let addr = format_addr(&cli.host, port);
        if let Ok(listener) = tokio::net::TcpListener::bind(&addr).await {
            let actual = listener
                .local_addr()
                .map(|addr| addr.port())
                .unwrap_or(port);
            return (Some(listener), Some(actual));
        }
    }
    eprintln!(
        "warning: HTML 第二 origin 无法绑定 {}:{} 起 {} 个端口；未信任 HTML 将回退源码页",
        cli.host, start, HTML_PORT_TRIES
    );
    (None, None)
}

const SETTINGS_PORT_TRIES: u16 = 10;

async fn bind_settings(
    host: &str,
    requested: Option<u16>,
    main_port: u16,
    html_port: Option<u16>,
) -> Option<(tokio::net::TcpListener, u16)> {
    let start = requested.unwrap_or_else(|| main_port.saturating_add(2));
    for offset in 0..SETTINGS_PORT_TRIES {
        let Some(port) = start.checked_add(offset) else {
            break;
        };
        if port == main_port || Some(port) == html_port {
            continue;
        }
        let addr = format_addr(host, port);
        if let Ok(listener) = tokio::net::TcpListener::bind(&addr).await {
            let actual = listener
                .local_addr()
                .map(|addr| addr.port())
                .unwrap_or(port);
            return Some((listener, actual));
        }
    }
    None
}

fn format_addr(host: &str, port: u16) -> String {
    if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

#[allow(clippy::too_many_arguments)]
fn print_banner(
    cli: &Cli,
    root: &Path,
    max_preview: u64,
    trust: TrustState,
    port: u16,
    html_port: Option<u16>,
    tls: bool,
    instance_ctx: &RuntimeContext,
) {
    let scheme = if tls { "https" } else { "http" };
    if APP_CSS.is_empty() || APP_JS.is_empty() {
        eprintln!(
            "warning: 内嵌 web 资产为空（app.css={} bytes, app.js={} bytes）；页面会丢样式或交互，请重新构建 web 资产",
            APP_CSS.len(),
            APP_JS.len()
        );
    }
    if cli.verbose {
        eprintln!(
            "assets: markdown.css={} B highlight.css={} B app.css={} B app.js={} B version={}",
            MARKDOWN_CSS.len(),
            HIGHLIGHT_CSS.len(),
            APP_CSS.len(),
            APP_JS.len(),
            crate::assets::asset_version()
        );
    }
    println!(
        "mirador {}  单文件离线只读目录与工作区浏览",
        env!("CARGO_PKG_VERSION")
    );
    println!("  root:        {}", root.display());
    println!("  listen:      {scheme}://{}", format_addr(&cli.host, port));
    println!(
        "  instance:    {} ({})",
        instance_ctx.code,
        instance_ctx.kind().label()
    );
    match instance_ctx.config_dir() {
        Some(config_dir) => println!("  config:      {}", config_dir.display()),
        None => println!("  config:      (临时实例，仅内存配置)"),
    }
    if !cli.safe && !trust.trusted {
        match html_port {
            Some(html_port) => {
                println!(
                    "  html:        {scheme}://{}",
                    format_addr(&cli.host, html_port)
                );
            }
            None => {
                println!("  html:        (未启动，未信任 HTML 回退源码页)");
            }
        }
    }
    println!(
        "  max preview: {}",
        if max_preview == 0 {
            "不限制".to_string()
        } else {
            format_size(max_preview)
        }
    );
    println!("  safe:        {}", on_off(cli.safe));
    println!("  search:      {}", on_off(!cli.no_search));
    println!("  trust:       {}", trust.describe());
    println!("  security:    {}", security_label(trust.security_level));
    if cli.host == "0.0.0.0" || cli.host == "::" {
        eprintln!(
            "warning: listening on {} exposes the root to the network; use --host 127.0.0.1 or --safe when appropriate",
            cli.host
        );
    }
}

fn on_off(value: bool) -> &'static str {
    if value { "on" } else { "off" }
}

fn security_label(level: u8) -> &'static str {
    match level {
        0 => "0 Strict",
        1 => "1 Allow HTTP",
        2 => "2 Disable (not recommended)",
        3 => "3 Allow localhost HTTP",
        _ => "unknown",
    }
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut signal) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            signal.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}

async fn handle(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    handle_inner(state, method, uri, headers, query, ServeMode::Preview).await
}

async fn handle_static(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    handle_inner(state, method, uri, headers, query, ServeMode::Static).await
}

#[allow(clippy::too_many_arguments)]
async fn handle_inner(
    state: AppState,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    query: HashMap<String, String>,
    mode: ServeMode,
) -> Response {
    if method != Method::GET && method != Method::HEAD {
        return mode_error(
            &state,
            mode,
            StatusCode::METHOD_NOT_ALLOWED,
            "这个操作暂时不支持",
            false,
        )
        .await;
    }
    let is_head = method == Method::HEAD;

    let raw_path = uri.path();
    let decoded = match percent_decode_str(raw_path).decode_utf8() {
        Ok(value) => value,
        Err(_) => {
            return mode_error(
                &state,
                mode,
                StatusCode::BAD_REQUEST,
                "地址格式不正确",
                is_head,
            )
            .await;
        }
    };
    let rel = decoded.trim_start_matches('/');
    if rel.contains('\0') || rel.contains('\\') {
        return mode_error(
            &state,
            mode,
            StatusCode::BAD_REQUEST,
            "地址格式不正确",
            is_head,
        )
        .await;
    }

    if !state.safe
        && state.plugins.preview(PreviewKind::Archive)
        && let Some(request) = archive::detect(&state.root, rel).await
    {
        return handle_archive(
            &state, &request, raw_path, &uri, &query, &headers, is_head, mode,
        )
        .await;
    }

    let target = match resolve_path(&state.root, rel).await {
        Ok(path) => path,
        Err(status) => {
            let message = if status == StatusCode::FORBIDDEN {
                "无法打开这个地址"
            } else {
                "这个文件不存在，或已被移动"
            };
            return mode_error(&state, mode, status, message, is_head).await;
        }
    };

    let metadata = match tokio::fs::metadata(&target).await {
        Ok(meta) => meta,
        Err(_) => {
            return mode_error(
                &state,
                mode,
                StatusCode::NOT_FOUND,
                "这个文件不存在，或已被移动",
                is_head,
            )
            .await;
        }
    };

    if metadata.is_dir() {
        // The static HTML origin mirrors files only. Directory browsing stays
        // on the main origin, so the two origins cannot drift into two UIs.
        if mode == ServeMode::Static {
            return plain_error(StatusCode::NOT_FOUND, "Not Found", is_head);
        }
        if !raw_path.ends_with('/') {
            let location = directory_redirect_location(rel, uri.query());
            return redirect(&location);
        }
        if query.get("download").is_some_and(|value| value == "zip") {
            return directory_zip(&state, &target, rel, &query, is_head).await;
        }
        return list_dir(&state, &target, rel, is_head).await;
    }

    if !metadata.is_file() {
        return mode_error(
            &state,
            mode,
            StatusCode::NOT_FOUND,
            "这个文件无法预览",
            is_head,
        )
        .await;
    }

    // A file path ending in `/` (literal or encoded `%2f`) names a collection,
    // not the file. Python's static server and our archive entries both 404 it.
    if decoded.ends_with('/') {
        return mode_error(
            &state,
            mode,
            StatusCode::NOT_FOUND,
            "这个文件不存在，或已被移动",
            is_head,
        )
        .await;
    }

    if state.safe && !allowed_in_safe_mode(&target) {
        return mode_error(
            &state,
            mode,
            StatusCode::NOT_FOUND,
            "这个文件不存在，或已被移动",
            is_head,
        )
        .await;
    }

    return handle_file(
        &state,
        &target,
        rel,
        metadata.len(),
        metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH),
        &headers,
        &uri,
        &query,
        is_head,
        mode,
    )
    .await;
}

#[allow(clippy::too_many_arguments)]
async fn handle_file(
    state: &AppState,
    path: &Path,
    rel: &str,
    size: u64,
    mtime: SystemTime,
    headers: &HeaderMap,
    uri: &Uri,
    query: &HashMap<String, String>,
    is_head: bool,
    mode: ServeMode,
) -> Response {
    let info = classify(path).await;

    // The second origin is a pure static mirror: never render, never show the
    // source page, never enforce `--max-preview`. HTML is raw and scripts run
    // on that origin, isolated from the mirador origin by the port boundary.
    if mode == ServeMode::Static {
        return serve_static_file(state, path, &info, size, is_head).await;
    }

    let fetch = fetch_kind(headers, path);
    let explicit_download = query.get("download").map(|v| v == "1").unwrap_or(false);
    let markdown_enabled = state.plugins.preview(PreviewKind::Markdown);
    let source_enabled = state.plugins.preview(PreviewKind::Source);
    let export_enabled = state.plugins.action(ActionKind::Export);
    let html_enabled = state.plugins.preview(PreviewKind::Html);

    if query
        .get("__mirador")
        .is_some_and(|value| value == "export")
    {
        if export_enabled
            && markdown_enabled
            && state.trust.trusted
            && !state.safe
            && info.kind == Kind::Markdown
        {
            return render_page(state, path, rel, is_head).await;
        }
        return mode_error(
            state,
            mode,
            StatusCode::NOT_FOUND,
            "这个文件不存在，或已被移动",
            is_head,
        )
        .await;
    }
    if query
        .get("__mirador")
        .is_some_and(|value| value == "offline")
    {
        if !export_enabled || !markdown_enabled || info.kind != Kind::Markdown {
            return mode_error(
                state,
                mode,
                StatusCode::NOT_FOUND,
                "这个文件不存在，或已被移动",
                is_head,
            )
            .await;
        }
        return offline_package(state, rel, query, is_head).await;
    }

    // `--max-preview` limits documents, not the CSS/JS/images those documents
    // load. A 30 MB image inside a preview must still render, and a relative
    // stylesheet must arrive as CSS even if it is large.
    if !explicit_download && fetch == FetchKind::Subresource && info.kind != Kind::Html {
        return match info.kind {
            Kind::Binary => serve_file(state, path, &info, size, false, is_head).await,
            _ => serve_raw(state, path, &info, size, is_head).await,
        };
    }

    // 图片/音视频是浏览器原生媒体，服务端只流式发原字节，不渲染也不嗅探内容；
    // 预览岛与直接打开都按原字节返回。`--max-preview` 只限制需要服务端处理的
    // 文档/源码/文本，媒体下载始终走 `?download=1`。
    // 超过 --max-preview 不再强制下载：Markdown 直接显示轻量源码，文本/源码页
    // 切换轻量模式；只有显式 ?download=1 才返回附件。
    if explicit_download {
        return serve_file(state, path, &info, size, true, is_head).await;
    }

    match info.kind {
        Kind::Binary if !markdown_enabled && !source_enabled => {
            serve_file(state, path, &info, size, false, is_head).await
        }
        Kind::Markdown if !markdown_enabled => serve_raw(state, path, &info, size, is_head).await,
        Kind::Text if !source_enabled => {
            serve_plain_fallback(state, path, &info, size, is_head).await
        }
        Kind::Html
            if !source_enabled
                && (state.safe || query.get("raw").is_some_and(|value| value == "1")) =>
        {
            serve_plain_fallback(state, path, &info, size, is_head).await
        }
        Kind::Html if !html_enabled => serve_file(state, path, &info, size, true, is_head).await,
        Kind::Markdown => {
            let oversized = state.max_preview > 0 && size > state.max_preview;
            if query.get("raw").map(|value| value == "1").unwrap_or(false) || oversized {
                if !source_enabled {
                    return serve_raw(state, path, &info, size, is_head).await;
                }
                return source_page(state, path, rel, &info, mtime, headers, None, is_head).await;
            }
            if state.trust.trusted {
                return render_page(state, path, rel, is_head).await;
            }
            if let Some(token) = query.get("open")
                && state.consume_token(token, rel)
            {
                return render_page(state, path, rel, is_head).await;
            }
            interstitial_page(state, rel, is_head).await
        }
        Kind::Html => {
            if state.safe || query.get("raw").map(|value| value == "1").unwrap_or(false) {
                if !source_enabled {
                    return serve_plain_fallback(state, path, &info, size, is_head).await;
                }
                return source_page(state, path, rel, &info, mtime, headers, None, is_head).await;
            }
            // A trusted root is the "simple static server" path: serve the
            // original HTML as a top-level document, like the Python version.
            if state.trust.trusted {
                return html_trusted_document(state, path, size, is_head).await;
            }
            // Untrusted HTML runs on a separate origin, not in a sandboxed
            // iframe on this one. That is what makes storage, service workers
            // and module scripts work without giving the page mirador's origin.
            if let Some(origin) = html_origin(state, headers) {
                return temporary_redirect(&html_redirect_location(&origin, uri));
            }
            if !source_enabled {
                return serve_plain_fallback(state, path, &info, size, is_head).await;
            }
            let notice = "HTML 第二 origin 未启动（端口被占用或不可用），已回退到源码页；\
                          修复端口后刷新即可直接运行。";
            source_page(
                state,
                path,
                rel,
                &info,
                mtime,
                headers,
                Some(notice),
                is_head,
            )
            .await
        }
        Kind::Text => source_page(state, path, rel, &info, mtime, headers, None, is_head).await,
        Kind::Binary => serve_file(state, path, &info, size, false, is_head).await,
    }
}

async fn serve_static_file(
    state: &AppState,
    path: &Path,
    info: &FileInfo,
    size: u64,
    is_head: bool,
) -> Response {
    match info.kind {
        Kind::Binary => serve_file(state, path, info, size, false, is_head).await,
        _ => serve_raw(state, path, info, size, is_head).await,
    }
}

fn html_origin(state: &AppState, headers: &HeaderMap) -> Option<String> {
    let port = state.html_port?;
    let host = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .map(host_without_port)
        .filter(|host| !host.is_empty())
        .unwrap_or("127.0.0.1");
    let scheme = if state.tls { "https" } else { "http" };
    Some(format!("{scheme}://{host}:{port}"))
}

fn host_without_port(host: &str) -> &str {
    let host = host.trim();
    if host.starts_with('[') {
        return host.find(']').map(|end| &host[..=end]).unwrap_or(host);
    }
    match host.rsplit_once(':') {
        Some((name, port)) if !name.is_empty() && port.chars().all(|ch| ch.is_ascii_digit()) => {
            name
        }
        _ => host,
    }
}

fn html_redirect_location(origin: &str, uri: &Uri) -> String {
    let mut location = format!("{origin}{}", uri.path());
    let kept: Vec<&str> = uri
        .query()
        .map(|query| {
            query
                .split('&')
                .filter(|part| {
                    !part.is_empty()
                        && !part.starts_with("view=")
                        && !part.starts_with("raw=")
                        && !part.starts_with("download=")
                        && !part.starts_with("open=")
                        && !part.starts_with("__mirador=")
                })
                .collect()
        })
        .unwrap_or_default();
    if !kept.is_empty() {
        location.push('?');
        location.push_str(&kept.join("&"));
    }
    location
}

fn temporary_redirect(location: &str) -> Response {
    Response::builder()
        .status(StatusCode::FOUND)
        .header(header::LOCATION, location)
        .header(header::CONTENT_LENGTH, "0")
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(Body::empty())
        .unwrap()
}

fn plain_error(status: StatusCode, message: &str, is_head: bool) -> Response {
    let body = if is_head {
        Body::empty()
    } else {
        Body::from(message.to_string())
    };
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::CONTENT_LENGTH, message.len().to_string())
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(body)
        .unwrap()
}

async fn mode_error(
    state: &AppState,
    mode: ServeMode,
    status: StatusCode,
    message: &str,
    is_head: bool,
) -> Response {
    match mode {
        ServeMode::Preview => error_page(state, status, message, is_head).await,
        ServeMode::Static => plain_error(status, message, is_head),
    }
}

async fn offline_package(
    state: &AppState,
    rel: &str,
    query: &HashMap<String, String>,
    is_head: bool,
) -> Response {
    if state.safe {
        return error_page(
            state,
            StatusCode::FORBIDDEN,
            "当前模式下不能导出离线包",
            is_head,
        )
        .await;
    }
    if let Some(token) = query.get("token") {
        return serve_dir_zip_token(state, rel, token, is_head).await;
    }
    let allowed = state.trust.trusted
        || query
            .get("open")
            .is_some_and(|token| state.consume_token(token, rel));
    if !allowed {
        return error_page(
            state,
            StatusCode::FORBIDDEN,
            "当前模式下不能导出离线包",
            is_head,
        )
        .await;
    }
    if query.get("prepare").map(|value| value == "1") != Some(true) {
        return json_response(
            StatusCode::BAD_REQUEST,
            serde_json::json!({ "error": "缺少 prepare 参数" }),
        );
    }
    if is_head {
        return plain_error(StatusCode::METHOD_NOT_ALLOWED, "Method Not Allowed", true);
    }
    let root = state.root.clone();
    let entry_rel = rel.to_string();
    let follow_links = state.trust.trusted;
    let style = query
        .get("style")
        .cloned()
        .unwrap_or_else(|| "xcode".to_string());
    let theme = query
        .get("theme")
        .cloned()
        .unwrap_or_else(|| "light".to_string());
    let palette = query
        .get("palette")
        .cloned()
        .unwrap_or_else(|| "tide".to_string());
    let built = match tokio::task::spawn_blocking(move || {
        crate::offline::build_zip(&root, &entry_rel, follow_links, &style, &theme, &palette)
    })
    .await
    {
        Ok(Ok(built)) => built,
        Ok(Err(error)) => {
            eprintln!("offline_package: 打包失败: {error}");
            return json_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                serde_json::json!({ "error": "无法生成离线包，请稍后重试" }),
            );
        }
        Err(_) => {
            return json_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                serde_json::json!({ "error": "无法生成离线包，请稍后重试" }),
            );
        }
    };
    let stem = rel
        .rsplit('/')
        .next()
        .unwrap_or("document")
        .trim_end_matches(".markdown")
        .trim_end_matches(".md");
    let name = format!("{stem}.zip");
    let size = built.size;
    let files = built.files;
    let Some(token) = state.store_zip_token(rel, name.clone(), built.temp, size) else {
        return json_response(
            StatusCode::PAYLOAD_TOO_LARGE,
            serde_json::json!({ "error": "离线包过大，无法导出" }),
        );
    };
    json_response(
        StatusCode::OK,
        serde_json::json!({ "token": token, "name": name, "size": size, "files": files }),
    )
}

fn normalize_dir_rel(rel: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for part in rel.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

async fn directory_zip(
    state: &AppState,
    path: &Path,
    rel: &str,
    query: &HashMap<String, String>,
    is_head: bool,
) -> Response {
    if state.safe || !state.trust.trusted {
        return error_page(
            state,
            StatusCode::FORBIDDEN,
            "当前模式下不能打包下载文件夹",
            is_head,
        )
        .await;
    }
    let zip_rel = normalize_dir_rel(rel.trim_end_matches('/'));
    let folder = folder_zip_name(state, &zip_rel);
    if query.contains_key("prepare") {
        return prepare_dir_zip(state, path, &zip_rel, &folder, is_head).await;
    }
    if let Some(token) = query.get("token") {
        return serve_dir_zip_token(state, &zip_rel, token, is_head).await;
    }
    let root = path.to_path_buf();
    let prefix = folder.clone();
    match tokio::task::spawn_blocking(move || build_dir_zip(&root, &prefix)).await {
        Ok(Ok(temp)) => stream_temp_zip(temp, &format!("{folder}.zip"), is_head).await,
        Ok(Err(error)) => {
            eprintln!("directory_zip: 打包失败: {error}");
            error_page(
                state,
                StatusCode::INTERNAL_SERVER_ERROR,
                "无法压缩这个文件夹，请稍后重试",
                is_head,
            )
            .await
        }
        Err(_) => {
            error_page(
                state,
                StatusCode::INTERNAL_SERVER_ERROR,
                "无法压缩这个文件夹，请稍后重试",
                is_head,
            )
            .await
        }
    }
}

fn folder_zip_name(state: &AppState, rel: &str) -> String {
    if rel.is_empty() {
        return root_name(state);
    }
    let name = rel.rsplit('/').next().unwrap_or("");
    if name.is_empty() || name == "." || name == ".." {
        root_name(state)
    } else {
        name.to_string()
    }
}

async fn prepare_dir_zip(
    state: &AppState,
    path: &Path,
    rel: &str,
    folder: &str,
    is_head: bool,
) -> Response {
    if is_head {
        return plain_error(StatusCode::METHOD_NOT_ALLOWED, "Method Not Allowed", true);
    }
    let root = path.to_path_buf();
    let prefix = folder.to_string();
    let temp = match tokio::task::spawn_blocking(move || build_dir_zip(&root, &prefix)).await {
        Ok(Ok(temp)) => temp,
        Ok(Err(error)) => {
            eprintln!("prepare_dir_zip: 打包失败: {error}");
            return json_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                serde_json::json!({ "error": "无法压缩这个文件夹，请稍后重试" }),
            );
        }
        Err(_) => {
            return json_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                serde_json::json!({ "error": "无法压缩这个文件夹，请稍后重试" }),
            );
        }
    };
    let name = format!("{folder}.zip");
    let temp_path: &Path = temp.as_ref();
    let size = std::fs::metadata(temp_path)
        .map(|meta| meta.len())
        .unwrap_or(0);
    let Some(token) = state.store_zip_token(rel, name.clone(), temp, size) else {
        return json_response(
            StatusCode::PAYLOAD_TOO_LARGE,
            serde_json::json!({ "error": "文件夹过大，无法打包下载" }),
        );
    };
    json_response(
        StatusCode::OK,
        serde_json::json!({ "token": token, "name": name }),
    )
}

async fn serve_dir_zip_token(state: &AppState, rel: &str, token: &str, is_head: bool) -> Response {
    let now = Instant::now();
    let entry = {
        let mut tokens = state.zip_tokens.lock().unwrap();
        tokens.retain(|_, entry| entry.expires > now);
        // Do not burn the one-time token on a URL that does not match its
        // folder; only the matching spelling consumes it.
        if tokens.get(token).is_some_and(|entry| entry.rel == rel) {
            tokens.remove(token)
        } else {
            None
        }
    };
    let Some(entry) = entry else {
        return plain_error(StatusCode::GONE, "下载链接已失效，请重新点击下载", is_head);
    };
    stream_temp_zip(entry.path, &entry.name, is_head).await
}

fn json_response(status: StatusCode, body: serde_json::Value) -> Response {
    let text = body.to_string();
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
        .header(header::CONTENT_LENGTH, text.len().to_string())
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(Body::from(text))
        .unwrap()
}

/// Open the prepared zip and stream it. `CleanupFile` deletes the temp file
/// once the response body is dropped, including when the client aborts.
async fn stream_temp_zip(temp: tempfile::TempPath, name: &str, is_head: bool) -> Response {
    let temp_path: &Path = temp.as_ref();
    let size = std::fs::metadata(temp_path)
        .map(|meta| meta.len())
        .unwrap_or(0);
    if is_head {
        drop(temp);
        return zip_headers(name, size).body(Body::empty()).unwrap();
    }
    let file = match tokio::fs::File::open(temp_path).await {
        Ok(file) => file,
        Err(_) => {
            drop(temp);
            return plain_error(StatusCode::INTERNAL_SERVER_ERROR, "无法读取压缩包", false);
        }
    };
    let cleanup = CleanupFile {
        file: Some(Box::pin(file)),
        temp: Some(temp),
    };
    zip_headers(name, size)
        .body(Body::from_stream(ReaderStream::new(cleanup)))
        .unwrap()
}

fn zip_headers(name: &str, size: u64) -> axum::http::response::Builder {
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/zip")
        .header(header::CONTENT_DISPOSITION, content_disposition(name))
        .header(header::CONTENT_LENGTH, size.to_string())
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
}

/// Wraps the temp zip so the file is removed after the response finishes.
struct CleanupFile {
    file: Option<Pin<Box<tokio::fs::File>>>,
    temp: Option<tempfile::TempPath>,
}

impl AsyncRead for CleanupFile {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        match self.file.as_mut() {
            Some(file) => file.as_mut().poll_read(cx, buf),
            None => Poll::Ready(Ok(())),
        }
    }
}

impl Drop for CleanupFile {
    fn drop(&mut self) {
        self.file.take();
        self.temp.take();
    }
}

/// Build `<folder>/…` into a temp zip. Symlinks and special files are skipped
/// so a folder download cannot escape the served root.
fn build_dir_zip(root: &Path, prefix: &str) -> std::io::Result<tempfile::TempPath> {
    let zip_error = |error: zip::result::ZipError| std::io::Error::other(error.to_string());
    let mut temp = tempfile::Builder::new()
        .prefix("mirador-zip-")
        .suffix(".zip")
        .tempfile()?;
    {
        let mut writer = zip::ZipWriter::new(temp.as_file_mut());
        let file_options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .unix_permissions(0o644);
        let dir_options = file_options.unix_permissions(0o755);
        writer
            .add_directory(format!("{prefix}/"), dir_options)
            .map_err(zip_error)?;
        for entry in WalkDir::new(root).follow_links(false) {
            let entry = entry.map_err(std::io::Error::other)?;
            let path = entry.path();
            if path == root {
                continue;
            }
            let file_type = entry.file_type();
            if file_type.is_symlink() {
                continue;
            }
            let Ok(relative) = path.strip_prefix(root) else {
                continue;
            };
            let name = format!("{prefix}/{}", relative.to_string_lossy().replace('\\', "/"));
            if file_type.is_dir() {
                writer
                    .add_directory(format!("{name}/"), dir_options)
                    .map_err(zip_error)?;
                continue;
            }
            if !file_type.is_file() {
                continue;
            }
            let mut file = std::fs::File::open(path)?;
            writer.start_file(name, file_options).map_err(zip_error)?;
            std::io::copy(&mut file, &mut writer)?;
        }
        writer.finish().map_err(zip_error)?;
    }
    std::io::Write::flush(temp.as_file_mut())?;
    Ok(temp.into_temp_path())
}

fn zip_overlay_html() -> &'static str {
    "<div class=\"zip-overlay\" id=\"zip-overlay\" hidden role=\"status\" aria-live=\"polite\">\
     <div class=\"zip-dialog\"><span class=\"zip-spinner\" aria-hidden=\"true\"></span>\
     <p class=\"zip-message\" id=\"zip-message\">正在压缩文件夹…</p>\
     <button class=\"action\" id=\"zip-close\" type=\"button\" hidden>关闭</button></div></div>"
}

async fn load_archive(
    state: &AppState,
    request: &ArchiveRequest,
    is_head: bool,
    mode: ServeMode,
) -> Result<Arc<Extracted>, Box<Response>> {
    let store = state.archives.clone();
    let request = request.clone();
    match tokio::task::spawn_blocking(move || store.get(&request)).await {
        Ok(Ok(extracted)) => Ok(extracted),
        Ok(Err(error)) => {
            let status = if error.too_large {
                StatusCode::PAYLOAD_TOO_LARGE
            } else {
                StatusCode::BAD_REQUEST
            };
            Err(Box::new(
                mode_error(
                    state,
                    mode,
                    status,
                    &format!("压缩包无法预览：{}", error.message),
                    is_head,
                )
                .await,
            ))
        }
        Err(_) => Err(Box::new(
            mode_error(
                state,
                mode,
                StatusCode::INTERNAL_SERVER_ERROR,
                "压缩包解压失败",
                is_head,
            )
            .await,
        )),
    }
}

#[allow(clippy::too_many_arguments)]
async fn handle_archive(
    state: &AppState,
    request: &ArchiveRequest,
    raw_path: &str,
    uri: &Uri,
    query: &HashMap<String, String>,
    headers: &HeaderMap,
    is_head: bool,
    mode: ServeMode,
) -> Response {
    let explicit_download = query.get("download").is_some_and(|value| value == "1");
    let entry = request.entry_rel.trim_matches('/');
    if entry.is_empty() {
        if mode == ServeMode::Static {
            // The static origin mirrors the container as a normal file. A
            // trailing slash still names the archive directory, so 404 it.
            if raw_path.ends_with('/') {
                return plain_error(StatusCode::NOT_FOUND, "Not Found", is_head);
            }
            let info = classify(&request.path).await;
            return serve_file(state, &request.path, &info, request.size, false, is_head).await;
        }
        if explicit_download {
            let info = classify(&request.path).await;
            return serve_file(state, &request.path, &info, request.size, true, is_head).await;
        }
        if !raw_path.ends_with('/') {
            let location = directory_redirect_location(&request.archive_rel, uri.query());
            return redirect(&location);
        }
        let extracted = match load_archive(state, request, is_head, mode).await {
            Ok(extracted) => extracted,
            Err(response) => return *response,
        };
        let view = ArchiveView {
            download_href: format!("/{}?download=1", encode_path(&request.archive_rel)),
        };
        return list_dir_with(
            state,
            &extracted.root,
            &request.archive_rel,
            is_head,
            Some(&view),
        )
        .await;
    }

    let extracted = match load_archive(state, request, is_head, mode).await {
        Ok(extracted) => extracted,
        Err(response) => return *response,
    };
    let entry_path = match archive::safe_entry_path(entry) {
        Ok(path) => path,
        Err(_) => {
            return mode_error(
                state,
                mode,
                StatusCode::BAD_REQUEST,
                "压缩包路径不正确",
                is_head,
            )
            .await;
        }
    };
    let target = extracted.root.join(&entry_path);
    let canonical = match tokio::fs::canonicalize(&target).await {
        Ok(path) => path,
        Err(_) => {
            return mode_error(
                state,
                mode,
                StatusCode::NOT_FOUND,
                "压缩包中没有这个条目",
                is_head,
            )
            .await;
        }
    };
    if !canonical.starts_with(&extracted.root) {
        return mode_error(
            state,
            mode,
            StatusCode::FORBIDDEN,
            "无法打开这个地址",
            is_head,
        )
        .await;
    }
    let metadata = match tokio::fs::metadata(&canonical).await {
        Ok(metadata) => metadata,
        Err(_) => {
            return mode_error(
                state,
                mode,
                StatusCode::NOT_FOUND,
                "压缩包中没有这个条目",
                is_head,
            )
            .await;
        }
    };
    let virtual_rel = format!(
        "{}/{}",
        request.archive_rel,
        entry_path.to_string_lossy().replace('\\', "/")
    );
    if metadata.is_dir() {
        if mode == ServeMode::Static {
            return plain_error(StatusCode::NOT_FOUND, "Not Found", is_head);
        }
        if !raw_path.ends_with('/') {
            let location = directory_redirect_location(&virtual_rel, uri.query());
            return redirect(&location);
        }
        let view = ArchiveView {
            download_href: format!("/{}?download=1", encode_path(&request.archive_rel)),
        };
        return list_dir_with(state, &canonical, &virtual_rel, is_head, Some(&view)).await;
    }
    if !metadata.is_file() || decoded_path_ends_with_slash(raw_path) {
        return mode_error(
            state,
            mode,
            StatusCode::NOT_FOUND,
            "压缩包中没有这个条目",
            is_head,
        )
        .await;
    }
    handle_file(
        state,
        &canonical,
        &virtual_rel,
        metadata.len(),
        metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH),
        headers,
        uri,
        query,
        is_head,
        mode,
    )
    .await
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum ServeMode {
    Preview,
    Static,
}

/// Whether the raw request path ends in `/` after percent-decoding. This also
/// catches `%2f`, which the router keeps distinct from a literal slash.
fn decoded_path_ends_with_slash(raw_path: &str) -> bool {
    percent_decode_str(raw_path)
        .decode_utf8()
        .map(|value| value.ends_with('/'))
        .unwrap_or(false)
}

async fn resolve_path(root: &Path, rel: &str) -> Result<PathBuf, StatusCode> {
    if rel.is_empty() {
        return Ok(root.to_path_buf());
    }
    let mut path = root.to_path_buf();
    let mut depth = 0usize;
    for segment in rel.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                if depth == 0 {
                    return Err(StatusCode::FORBIDDEN);
                }
                path.pop();
                depth -= 1;
            }
            _ => {
                path.push(segment);
                depth += 1;
            }
        }
    }
    let canonical = tokio::fs::canonicalize(&path)
        .await
        .map_err(|_| StatusCode::NOT_FOUND)?;
    if !canonical.starts_with(root) {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(canonical)
}

fn directory_redirect_location(rel: &str, query: Option<&str>) -> String {
    let path = if rel.is_empty() {
        "/".to_string()
    } else {
        format!("/{}/", encode_path(rel))
    };
    match query {
        Some(query) => format!("{path}?{query}"),
        None => path,
    }
}

fn redirect(location: &str) -> Response {
    Response::builder()
        .status(StatusCode::MOVED_PERMANENTLY)
        .header(header::LOCATION, location)
        .header(header::CONTENT_LENGTH, "0")
        .header("X-Content-Type-Options", "nosniff")
        .body(Body::empty())
        .unwrap()
}

struct ArchiveView {
    download_href: String,
}

async fn list_dir(state: &AppState, path: &Path, rel: &str, is_head: bool) -> Response {
    list_dir_with(state, path, rel, is_head, None).await
}

async fn list_dir_with(
    state: &AppState,
    path: &Path,
    rel: &str,
    is_head: bool,
    archive: Option<&ArchiveView>,
) -> Response {
    // Directory requests arrive with a trailing slash; normalize it so hrefs
    // do not become `/sub//c.md` and the parent of `/sub/` is `/`, not `/sub/`.
    let rel = rel.trim_end_matches('/');
    let mut dir = match tokio::fs::read_dir(path).await {
        Ok(dir) => dir,
        Err(error) => {
            eprintln!("list_dir: 无法读取目录 {}: {error}", path.display());
            return error_page(
                state,
                StatusCode::FORBIDDEN,
                "目录加载失败，请稍后重试",
                is_head,
            )
            .await;
        }
    };
    let mut entries = Vec::new();
    loop {
        let entry = match dir.next_entry().await {
            Ok(Some(entry)) => entry,
            Ok(None) => break,
            Err(error) => {
                eprintln!("list_dir: 目录迭代失败 {}: {error}", path.display());
                break;
            }
        };
        let name = entry.file_name().to_string_lossy().to_string();
        if name == ".DS_Store" {
            continue;
        }
        let metadata = match entry.metadata().await {
            Ok(meta) => meta,
            Err(error) => {
                eprintln!("list_dir: 无法读取条目 {}: {error}", entry.path().display());
                continue;
            }
        };
        let is_dir = metadata.is_dir();
        if is_dir && (name.starts_with('.') || SKIP_DIRS.contains(&name.as_str())) {
            continue;
        }
        if !is_dir && state.safe && !allowed_in_safe_mode(&entry.path()) {
            continue;
        }
        entries.push((is_dir, name, metadata));
    }
    entries.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| a.1.to_lowercase().cmp(&b.1.to_lowercase()))
    });

    // Folder zips would bypass the untrusted-file interstitial and --safe
    // filtering, so both modes keep the action off the page and the route shut.
    let can_zip = archive.is_none() && state.trust.trusted && !state.safe;
    let mut dir_rows = String::new();
    let mut file_rows = String::new();
    for (is_dir, name, metadata) in &entries {
        let href_raw = join_href(rel, name, *is_dir);
        let href = escape_html(&href_raw);
        let mtime = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        let mtime_secs = mtime
            .duration_since(SystemTime::UNIX_EPOCH)
            .map(|duration| duration.as_secs())
            .unwrap_or(0);
        let time_label = format_mtime(mtime);
        if *is_dir {
            let zip_link = if can_zip {
                format!(
                    "<a class=\"dl zip\" href=\"{href}?download=zip\" \
                     aria-label=\"打包下载 {name}\" data-tip=\"下载\" data-zip=\"1\">{download}\
                     <span class=\"dl-label\">下载</span></a>",
                    name = escape_html(name),
                    download = icon("download")
                )
            } else {
                String::new()
            };
            dir_rows.push_str(&format!(
                "<div class=\"dir-row\" data-kind=\"dir\" data-mtime=\"{mtime_secs}\">\
                 <span class=\"file-icon folder\">{icon}</span>\
                 <a class=\"nm\" href=\"{href}\" title=\"{name}\">{name}</a>\
                 <span class=\"meta-size\">—</span>\
                 <span class=\"meta-time\">{time_label}</span>\
                 <span class=\"row-actions\">{zip_link}</span></div>",
                icon = icon("folder"),
                name = escape_html(name),
                time_label = time_label,
                zip_link = zip_link
            ));
        } else {
            let size_bytes = metadata.len();
            let size_label = format_size(size_bytes);
            let html = html_plugin::is_html_path(Path::new(name));
            let source_link = if html && !state.safe && state.plugins.action(ActionKind::HtmlSource)
            {
                format!(
                    "<a class=\"dl\" href=\"{href}?raw=1\" title=\"查看 {name} 源码\" \
                     aria-label=\"查看 {name} 源码\">{code}<span class=\"dl-label\">源码</span></a>",
                    name = escape_html(name),
                    code = icon("code")
                )
            } else {
                String::new()
            };
            let media = if state.plugins.preview(PreviewKind::Media) {
                media_plugin::media_kind(Path::new(name))
            } else {
                None
            };
            let media_attrs = media
                .map(|kind| {
                    format!(
                        " data-media=\"{kind}\" data-media-src=\"{src}\" data-media-name=\"{label}\"",
                        kind = kind,
                        src = escape_html(&href_raw),
                        label = escape_html(name),
                    )
                })
                .unwrap_or_default();
            let file_icon = match file_icons::file_icon_for(name) {
                Some((_, svg)) => format!("<span class=\"file-icon\">{svg}</span>"),
                None => format!("<span class=\"file-icon\">{}</span>", icon("file")),
            };
            file_rows.push_str(&format!(
                "<div class=\"dir-row\" data-file=\"{file}\" data-kind=\"file\" \
                 data-size=\"{size_bytes}\" data-mtime=\"{mtime_secs}\"{media_attrs}>\
                 {file_icon}\
                 <a class=\"nm\" href=\"{href}\" title=\"{name}\">{name}</a>\
                 <span class=\"meta-size\">{size}</span>\
                 <span class=\"meta-time\">{time}</span>\
                 <span class=\"row-actions\">{source_link}\
                 <a class=\"dl\" href=\"{href}?download=1\" data-tip=\"下载\" \
                 aria-label=\"下载 {name}\">{download}<span class=\"dl-label\">下载</span></a>\
                 <span class=\"row-more more-menu\" hidden><button class=\"dl more-btn\" type=\"button\" \
                 aria-label=\"更多操作\" data-tip=\"更多\">{more}</button>\
                 <div class=\"more-panel\" hidden><div class=\"page-actions\"></div></div></span>\
                 </span></div>",
                file = escape_html(name),
                size_bytes = size_bytes,
                mtime_secs = mtime_secs,
                media_attrs = media_attrs,
                file_icon = file_icon,
                name = escape_html(name),
                size = size_label,
                time = time_label,
                source_link = source_link,
                download = icon("download"),
                more = icon("more")
            ));
        }
    }
    let mut list = String::new();
    list.push_str(&dir_rows);
    list.push_str(&file_rows);
    let sections = if list.is_empty() {
        "<div class=\"empty-state\">这个目录是空的。</div>".to_string()
    } else {
        let header = "<div class=\"dir-head\" role=\"row\">\
             <span class=\"head-icon\" aria-hidden=\"true\"></span>\
             <span class=\"head-col head-name\" role=\"columnheader\" aria-sort=\"none\">\
             <button class=\"dir-sort\" type=\"button\" data-sort=\"name\" title=\"按名称排序\" disabled>\
             名称<span class=\"sort-mark\" aria-hidden=\"true\"></span></button></span>\
             <span class=\"head-col head-size\" role=\"columnheader\" aria-sort=\"none\">\
             <button class=\"dir-sort\" type=\"button\" data-sort=\"size\" title=\"按大小排序\" disabled>\
             大小<span class=\"sort-mark\" aria-hidden=\"true\"></span></button></span>\
             <span class=\"head-col head-time\" role=\"columnheader\" aria-sort=\"none\">\
             <button class=\"dir-sort\" type=\"button\" data-sort=\"time\" title=\"按修改时间排序\" disabled>\
             修改时间<span class=\"sort-mark\" aria-hidden=\"true\"></span></button></span>\
             <span class=\"head-col head-actions\" role=\"columnheader\">操作</span>\
             </div>";
        format!("<div class=\"dir-list\">{header}{list}</div>")
    };
    let dir_name = if rel.is_empty() {
        root_name(state)
    } else {
        rel.rsplit('/').next().unwrap_or(rel).to_string()
    };
    let crumbs = page_crumbs(state, rel, PageKind::Dir);
    let gap_crumb = gap_crumb_html(&crumbs);
    // The archive download is the only directory-level action; it sits on the
    // left of the main island head like every other file action.
    let island_head = archive.as_ref().and_then(|view| {
        island_head_html(
            &[
                PageAction::link(view.download_href.clone(), "下载压缩包", "download")
                    .aria("下载压缩包"),
            ],
            &[],
            false,
            false,
        )
    });
    let body = format!(
        "<div class=\"content-card\">{island_head}{sections}</div>{overlay}",
        island_head = island_head.as_deref().unwrap_or_default(),
        sections = sections,
        overlay = if can_zip { zip_overlay_html() } else { "" }
    );
    html_page(
        state,
        StatusCode::OK,
        Page {
            title: dir_name,
            rel: rel.to_string(),
            query: String::new(),
            kind: PageKind::Dir,
            body,
            topbar_title: None,
            gap_crumb,
            island_head,
        },
        is_head,
    )
    .await
}

async fn search(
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
    let results = if q.is_empty() {
        SearchResults::default()
    } else {
        let root = state.root.clone();
        let needle = q.clone();
        let max_preview = state.max_preview;
        let safe = state.safe;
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
    let body = render_search(&q, scope.as_deref(), &results, &crumbs, content_search);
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

#[derive(Deserialize)]
struct FormatRequest {
    provider: String,
    #[serde(default)]
    filename: String,
    content: String,
}

fn text_response(status: StatusCode, body: impl Into<String>) -> Response {
    let body = body.into();
    let length = body.len();
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::CONTENT_LENGTH, length.to_string())
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(Body::from(body))
        .unwrap()
}

async fn format_source(
    State(state): State<AppState>,
    Query(query): Query<HashMap<String, String>>,
    request: Request,
) -> Response {
    if internal_marker(&query) != Some("format") {
        let method = request.method().clone();
        let uri = request.uri().clone();
        let headers = request.headers().clone();
        return handle(State(state), method, uri, headers, Query(query)).await;
    }
    if request.method() != Method::POST {
        return text_response(StatusCode::METHOD_NOT_ALLOWED, "这个操作暂时不支持");
    }
    if state.safe {
        return text_response(StatusCode::FORBIDDEN, "安全模式下不调用外部格式化器");
    }
    let body = match axum::body::to_bytes(request.into_body(), 33 * 1024 * 1024).await {
        Ok(bytes) => bytes,
        Err(_) => return text_response(StatusCode::PAYLOAD_TOO_LARGE, "请求体过大"),
    };
    let request: FormatRequest = match serde_json::from_slice(&body) {
        Ok(request) => request,
        Err(_) => return text_response(StatusCode::BAD_REQUEST, "请求格式不正确"),
    };
    let Some(provider) = state.plugins.provider_by_id(&request.provider).cloned() else {
        return text_response(StatusCode::BAD_REQUEST, "找不到对应的格式化器");
    };
    if !matches!(provider.engine, FormatEngine::System { .. }) {
        return text_response(StatusCode::BAD_REQUEST, "该格式化器在浏览器端运行");
    }
    let hard_limit = 32 * 1024 * 1024u64;
    let limit = if state.max_preview > 0 {
        state.max_preview.min(hard_limit)
    } else {
        hard_limit
    };
    if request.content.len() as u64 > limit {
        return text_response(
            StatusCode::PAYLOAD_TOO_LARGE,
            "文件超过预览上限，无法格式化",
        );
    }
    match plugin::execute_format_provider(&provider, &request.content, &request.filename).await {
        Ok(formatted) => text_response(StatusCode::OK, formatted),
        Err(error) => text_response(StatusCode::UNPROCESSABLE_ENTITY, error),
    }
}

fn settings_cookie_name(runtime: &RuntimeSettings) -> String {
    let key = instance::short_hash(&format!("instance:{}", runtime.instance.code));
    format!("mirador_settings_session_{key}")
}

fn session_cookie<'a>(runtime: &RuntimeSettings, headers: &'a HeaderMap) -> Option<&'a str> {
    let wanted = settings_cookie_name(runtime);
    let cookie = headers.get(header::COOKIE)?.to_str().ok()?;
    for part in cookie.split(';') {
        let Some((name, value)) = part.trim().split_once('=') else {
            continue;
        };
        if name == wanted {
            return Some(value);
        }
    }
    None
}

fn settings_session_state(runtime: &RuntimeSettings, headers: &HeaderMap) -> Option<(String, u64)> {
    let token = session_cookie(runtime, headers)?.to_string();
    let sessions = runtime.settings_sessions.lock().unwrap();
    let session = sessions.get(&token)?;
    let now = Instant::now();
    if session.expires <= now {
        return None;
    }
    let link_path = runtime.instance.link_path();
    let record = settings_link::load_active(&link_path)?;
    if record.hash != session.link_hash {
        return None;
    }
    let remaining = session.expires.saturating_duration_since(now);
    Some((
        token,
        u64::try_from(remaining.as_millis())
            .unwrap_or(u64::MAX)
            .max(1),
    ))
}

fn redirect_see_other(location: &str) -> Response {
    Response::builder()
        .status(StatusCode::SEE_OTHER)
        .header(header::LOCATION, location)
        .header(header::CONTENT_LENGTH, "0")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::empty())
        .unwrap()
}

fn origin_matches_host(origin: &str, host: &str) -> bool {
    let Some((_, rest)) = origin.split_once("://") else {
        return false;
    };
    let origin_host = rest.split('/').next().unwrap_or(rest);
    !host.is_empty() && origin_host.eq_ignore_ascii_case(host)
}

fn form_checkbox(form: &HashMap<String, String>, name: &str) -> bool {
    form.get(name)
        .is_some_and(|value| matches!(value.as_str(), "on" | "1" | "true"))
}

fn split_size_display(raw: &str) -> (String, String) {
    let text = raw.trim();
    if text == "0" {
        return ("0".to_string(), "B".to_string());
    }
    let upper = text.to_ascii_uppercase();
    for unit in ["K", "M", "G"] {
        if let Some(number) = upper.strip_suffix(unit) {
            let original_number = &text[..number.len()];
            if !original_number.is_empty() && original_number.chars().all(|ch| ch.is_ascii_digit())
            {
                return (original_number.to_string(), unit.to_string());
            }
        }
    }
    (text.to_string(), "B".to_string())
}

fn settings_from_form(form: &HashMap<String, String>) -> Result<StoredSettings, String> {
    let text = |name: &str| {
        form.get(name)
            .map(|value| value.trim().to_string())
            .unwrap_or_default()
    };
    let host = text("host");
    if host.is_empty() || host.chars().any(char::is_whitespace) {
        return Err("监听地址不能为空，也不能包含空白字符".to_string());
    }
    let port: u16 = text("port")
        .parse()
        .map_err(|_| "端口必须是 0–65535 的整数".to_string())?;
    let port_tries: u16 = text("port_tries")
        .parse()
        .map_err(|_| "端口回退次数必须是 0–65535 的整数".to_string())?;
    let html_port_raw = text("html_port");
    let html_port = if html_port_raw.is_empty() {
        None
    } else {
        Some(
            html_port_raw
                .parse::<u16>()
                .map_err(|_| "HTML 第二 origin 端口必须是 0–65535 的整数，或留空".to_string())?,
        )
    };
    let settings_port_raw = text("settings_port");
    let settings_port = if settings_port_raw.is_empty() {
        None
    } else {
        Some(
            settings_port_raw
                .parse::<u16>()
                .map_err(|_| "设置页端口必须是 0–65535 的整数，或留空".to_string())?,
        )
    };
    let root_raw = text("root");
    if root_raw.is_empty() {
        return Err("根目录不能为空".to_string());
    }
    let root = std::fs::canonicalize(&root_raw)
        .map_err(|_| format!("根目录不存在或无法访问：{root_raw}"))?;
    if !root.is_dir() {
        return Err(format!("根目录不是目录：{root_raw}"));
    }
    let size_value = |field: &str, flag: &str| -> Result<String, String> {
        if let Some(raw_value) = form.get(&format!("{field}_value")) {
            let number = raw_value.trim();
            if number.is_empty() {
                return Err(format!("{flag} 不能为空"));
            }
            if !number.chars().all(|ch| ch.is_ascii_digit()) {
                return Err(format!("{flag} 必须是 0 或正整数"));
            }
            let unit = form
                .get(&format!("{field}_unit"))
                .map(|value| value.trim().to_ascii_uppercase())
                .unwrap_or_else(|| "B".to_string());
            if !matches!(unit.as_str(), "B" | "K" | "M" | "G") {
                return Err(format!("{flag} 单位必须是 B/K/M/G"));
            }
            let combined = if number == "0" {
                "0".to_string()
            } else if unit == "B" {
                number.to_string()
            } else {
                format!("{number}{unit}")
            };
            crate::cli::parse_size_for(&combined, flag).map_err(|err| err.to_string())?;
            Ok(combined)
        } else {
            let raw = text(field);
            crate::cli::parse_size_for(&raw, flag).map_err(|err| err.to_string())?;
            Ok(raw)
        }
    };
    let max_preview = size_value("max_preview", "--max-preview")?;
    let export_max_bytes = size_value("export_max_bytes", "--export-max-bytes")?;
    let export_max_pages: u32 = text("export_max_pages")
        .parse()
        .map_err(|_| "导出最大页数必须是整数".to_string())?;
    let export_max_depth: u32 = text("export_max_depth")
        .parse()
        .map_err(|_| "导出最大深度必须是整数".to_string())?;
    Ok(StoredSettings {
        host: Some(host),
        port: Some(port),
        port_tries: Some(port_tries),
        html_port,
        settings_port,
        root: Some(root.to_string_lossy().to_string()),
        safe: Some(form_checkbox(form, "safe")),
        max_preview: Some(max_preview),
        export_max_bytes: Some(export_max_bytes),
        export_max_pages: Some(export_max_pages),
        export_max_depth: Some(export_max_depth),
        no_search: Some(form_checkbox(form, "no_search")),
        tls_cert: None,
        tls_key: None,
        verbose: Some(form_checkbox(form, "verbose")),
    })
}

async fn validate_listen_preflight(
    state: &AppState,
    stored: &StoredSettings,
) -> Result<(), String> {
    let host = stored.host.as_deref().unwrap_or("127.0.0.1");
    let port = stored.port.unwrap_or(state.main_port.unwrap_or(8000));
    if let Some(settings_port) = stored.settings_port {
        if settings_port == port {
            return Err("设置页端口不能与监听端口相同".to_string());
        }
        if stored.html_port == Some(settings_port) {
            return Err("设置页端口不能与 HTML 第二 origin 端口相同".to_string());
        }
    }
    if let Some(html_port) = stored.html_port
        && html_port != 0
        && html_port == port
    {
        return Err("HTML 第二 origin 端口不能与监听端口相同".to_string());
    }
    if tokio::net::lookup_host((host, port)).await.is_err() {
        return Err(format!("监听地址无法解析：{host}"));
    }
    let held_by_process = |candidate: u16| {
        state.main_port == Some(candidate)
            || state.settings_port == Some(candidate)
            || state.html_port == Some(candidate)
    };
    if port != 0 && state.main_port != Some(port) && !held_by_process(port) {
        match tokio::net::TcpListener::bind(format_addr(host, port)).await {
            Ok(listener) => drop(listener),
            Err(_) => return Err(format!("无法监听 {host}:{port}，端口可能被占用")),
        }
    }
    if let Some(settings_port) = stored.settings_port
        && settings_port != 0
        && !held_by_process(settings_port)
    {
        match tokio::net::TcpListener::bind(format_addr(host, settings_port)).await {
            Ok(listener) => drop(listener),
            Err(_) => {
                return Err(format!(
                    "无法监听设置页端口 {host}:{settings_port}，端口可能被占用"
                ));
            }
        }
    }
    if let Some(html_port) = stored.html_port
        && html_port != 0
        && !held_by_process(html_port)
    {
        match tokio::net::TcpListener::bind(format_addr(host, html_port)).await {
            Ok(listener) => drop(listener),
            Err(_) => {
                return Err(format!(
                    "无法监听 HTML 第二 origin 端口 {host}:{html_port}，端口可能被占用"
                ));
            }
        }
    }
    Ok(())
}

fn save_uploaded_tool(base_dir: &Path, command: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    use std::io::Write;
    let tools_dir = base_dir.join("tools");
    std::fs::create_dir_all(&tools_dir)
        .map_err(|error| format!("无法创建工具目录 {}：{error}", tools_dir.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tools_dir, std::fs::Permissions::from_mode(0o755));
    }
    let digest = {
        use sha2::{Digest, Sha256};
        let hash = Sha256::digest(bytes);
        let mut out = String::with_capacity(24);
        for byte in hash.iter().take(6) {
            out.push_str(&format!("{byte:02x}"));
        }
        out
    };
    let file_name = if cfg!(windows) {
        format!("{command}-{digest}.exe")
    } else {
        format!("{command}-{digest}")
    };
    let target = tools_dir.join(file_name);
    let temp = tools_dir.join(format!(".{command}.tmp"));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o755);
    }
    let mut file = options
        .open(&temp)
        .map_err(|error| format!("无法写入上传工具 {}：{error}", temp.display()))?;
    file.write_all(bytes)
        .map_err(|error| format!("无法写入上传工具 {}：{error}", temp.display()))?;
    drop(file);
    if std::fs::rename(&temp, &target).is_err() {
        let _ = std::fs::remove_file(&target);
        if std::fs::rename(&temp, &target).is_err() {
            std::fs::write(&target, bytes)
                .map_err(|error| format!("无法保存上传工具 {}：{error}", target.display()))?;
            let _ = std::fs::remove_file(&temp);
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o755));
    }
    Ok(target)
}

fn write_private_file(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(path)
        .map_err(|error| format!("无法写入 {}：{error}", path.display()))?;
    file.write_all(bytes)
        .map_err(|error| format!("无法写入 {}：{error}", path.display()))
}

fn parse_tls_path_field(
    form: &HashMap<String, String>,
    name: &str,
    label: &str,
) -> Result<Option<Option<PathBuf>>, String> {
    let Some(raw) = form.get(name) else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(Some(None));
    }
    if !Path::new(trimmed).is_absolute() {
        return Err(format!("{label}必须是服务器上的绝对路径"));
    }
    Ok(Some(Some(PathBuf::from(trimmed))))
}

fn remove_managed_tls_files(dir: &Path) {
    for name in ["cert.pem", "key.pem", "cert.pem.tmp", "key.pem.tmp"] {
        let _ = std::fs::remove_file(dir.join(name));
    }
    let _ = std::fs::remove_dir(dir);
}

fn resolve_tls_settings(
    form: &HashMap<String, String>,
    cert_upload: Option<&[u8]>,
    key_upload: Option<&[u8]>,
    current: &(Option<PathBuf>, Option<PathBuf>),
    tls_dir: &Path,
) -> Result<(Option<String>, Option<String>), String> {
    let clear = form_checkbox(form, "tls_clear");
    if clear {
        if cert_upload.is_some() || key_upload.is_some() {
            return Err("不要同时选择 TLS 文件和移除配置".to_string());
        }
        return Ok((None, None));
    }
    let manual_cert = parse_tls_path_field(form, "tls_cert_path", "TLS 证书路径")?;
    let manual_key = parse_tls_path_field(form, "tls_key_path", "TLS 私钥路径")?;
    let manual_cert = match manual_cert {
        None => current.0.clone(),
        Some(value) => value,
    };
    let manual_key = match manual_key {
        None => current.1.clone(),
        Some(value) => value,
    };
    if cert_upload.is_none() && key_upload.is_none() {
        if manual_cert.is_none() && manual_key.is_none() {
            return Ok((None, None));
        }
        let (Some(cert), Some(key)) = (&manual_cert, &manual_key) else {
            return Err("启用 TLS 需要同时提供证书和私钥".to_string());
        };
        if let Err(error) = load_tls(cert, key) {
            return Err(format!("TLS 配置无效：{error}"));
        }
        return Ok((
            Some(cert.to_string_lossy().to_string()),
            Some(key.to_string_lossy().to_string()),
        ));
    }
    std::fs::create_dir_all(tls_dir)
        .map_err(|error| format!("无法创建 TLS 配置目录 {}：{error}", tls_dir.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(tls_dir, std::fs::Permissions::from_mode(0o700));
    }
    let cert_tmp = tls_dir.join("cert.pem.tmp");
    let key_tmp = tls_dir.join("key.pem.tmp");
    let cert_final = tls_dir.join("cert.pem");
    let key_final = tls_dir.join("key.pem");
    let cleanup = || {
        let _ = std::fs::remove_file(&cert_tmp);
        let _ = std::fs::remove_file(&key_tmp);
    };
    if let Some(bytes) = cert_upload
        && let Err(error) = write_private_file(&cert_tmp, bytes)
    {
        cleanup();
        return Err(error);
    }
    if let Some(bytes) = key_upload
        && let Err(error) = write_private_file(&key_tmp, bytes)
    {
        cleanup();
        return Err(error);
    }
    let cert_check = if cert_upload.is_some() {
        cert_tmp.clone()
    } else if let Some(existing) = &manual_cert {
        existing.clone()
    } else {
        cleanup();
        return Err("启用 TLS 需要同时提供证书和私钥".to_string());
    };
    let key_check = if key_upload.is_some() {
        key_tmp.clone()
    } else if let Some(existing) = &manual_key {
        existing.clone()
    } else {
        cleanup();
        return Err("启用 TLS 需要同时提供证书和私钥".to_string());
    };
    if let Err(error) = load_tls(&cert_check, &key_check) {
        cleanup();
        return Err(format!("TLS 配置无效：{error}"));
    }
    let final_cert = if cert_upload.is_some() {
        let _ = std::fs::remove_file(&cert_final);
        std::fs::rename(&cert_tmp, &cert_final)
            .map_err(|error| format!("无法保存 TLS 证书：{error}"))?;
        cert_final.clone()
    } else {
        manual_cert.unwrap_or_else(|| cert_final.clone())
    };
    let final_key = if key_upload.is_some() {
        let _ = std::fs::remove_file(&key_final);
        std::fs::rename(&key_tmp, &key_final)
            .map_err(|error| format!("无法保存 TLS 私钥：{error}"))?;
        key_final.clone()
    } else {
        manual_key.unwrap_or_else(|| key_final.clone())
    };
    cleanup();
    Ok((
        Some(final_cert.to_string_lossy().to_string()),
        Some(final_key.to_string_lossy().to_string()),
    ))
}

fn settings_field_value(
    form: Option<&HashMap<String, String>>,
    name: &str,
    fallback: String,
) -> String {
    match form {
        Some(form) => form.get(name).cloned().unwrap_or_default(),
        None => fallback,
    }
}

fn settings_checked(form: Option<&HashMap<String, String>>, name: &str, fallback: bool) -> bool {
    match form {
        Some(form) => form_checkbox(form, name),
        None => fallback,
    }
}

fn plugin_card_html(
    record: &crate::plugin::PluginRecord,
    form: Option<&HashMap<String, String>>,
    overrides: &std::collections::BTreeMap<String, bool>,
    providers: &std::collections::BTreeMap<String, Vec<&crate::plugin::PluginRecord>>,
    formatter_paths: &BTreeMap<String, String>,
    formatter_style: bool,
) -> String {
    let descriptor = &record.descriptor;
    let core = descriptor.kind == crate::plugin::PluginKind::Core;
    let system_command = descriptor
        .id
        .strip_prefix("format-system-")
        .filter(|command| crate::plugin::is_supported_system_tool(command));
    let checked = if core {
        false
    } else if let Some(form) = form {
        form_checkbox(form, &format!("plugin:{}", descriptor.id))
    } else {
        record.status != crate::plugin::PluginStatus::Disabled
            && overrides.get(&descriptor.id) != Some(&false)
    };
    let status_class = match record.status {
        crate::plugin::PluginStatus::Active => "is-active",
        crate::plugin::PluginStatus::Disabled => "is-muted",
        crate::plugin::PluginStatus::Blocked | crate::plugin::PluginStatus::Unavailable => {
            "is-warn"
        }
        crate::plugin::PluginStatus::Failed => "is-error",
    };
    let status_chip = if system_command.is_some() {
        match record.status {
            crate::plugin::PluginStatus::Active => {
                "<span class=\"plugin-chip plugin-status is-active\">已生效</span>".to_string()
            }
            crate::plugin::PluginStatus::Disabled => format!(
                "<span class=\"plugin-chip plugin-status is-muted\">{}</span>",
                record.status.label()
            ),
            crate::plugin::PluginStatus::Unavailable => {
                "<span class=\"plugin-chip plugin-status is-warn\">未生效</span>".to_string()
            }
            _ => format!(
                "<span class=\"plugin-chip plugin-status {}\">{}</span>",
                status_class,
                escape_html(record.status.label())
            ),
        }
    } else if record.status == crate::plugin::PluginStatus::Active {
        String::new()
    } else {
        format!(
            "<span class=\"plugin-chip plugin-status {}\">{}</span>",
            status_class,
            escape_html(record.status.label())
        )
    };
    let reason = record
        .reason
        .as_ref()
        .map(|reason| {
            format!(
                "<p class=\"plugin-reason\">原因：{}</p>",
                escape_html(reason)
            )
        })
        .unwrap_or_default();
    let mut dep_targets: Vec<(Option<&crate::plugin::PluginRecord>, String)> = Vec::new();
    let mut seen_dep_ids = std::collections::BTreeSet::new();
    for capability in &descriptor.requires {
        let matched = providers.get(capability);
        let non_core: Vec<&crate::plugin::PluginRecord> = matched
            .map(|list| {
                list.iter()
                    .copied()
                    .filter(|provider| provider.descriptor.kind != crate::plugin::PluginKind::Core)
                    .collect()
            })
            .unwrap_or_default();
        if non_core.is_empty() {
            if matched.is_none_or(|list| list.is_empty()) {
                dep_targets.push((None, capability.clone()));
            }
            continue;
        }
        for provider in non_core {
            if seen_dep_ids.insert(provider.descriptor.id.clone()) {
                dep_targets.push((Some(provider), capability.clone()));
            }
        }
    }
    let deps = if dep_targets.is_empty() {
        String::new()
    } else {
        let mut chips = String::new();
        let mut names = Vec::new();
        for (provider, capability) in &dep_targets {
            match provider {
                Some(provider) => {
                    names.push(format!(
                        "{} ({})",
                        provider.descriptor.name, provider.descriptor.id
                    ));
                    chips.push_str(&format!(
                        "<span class=\"plugin-dep{off}\">{name} <code>{id}</code>{state}</span>",
                        off = if provider.active { "" } else { " is-off" },
                        name = escape_html(&provider.descriptor.name),
                        id = escape_html(&provider.descriptor.id),
                        state = if provider.active {
                            String::new()
                        } else {
                            format!(" <em>{}</em>", escape_html(provider.status.label()))
                        }
                    ));
                }
                None => {
                    names.push(format!("未声明的能力 {capability}"));
                    chips.push_str(&format!(
                        "<span class=\"plugin-dep is-missing\">未声明的能力 <code>{}</code></span>",
                        escape_html(capability)
                    ));
                }
            }
        }
        let tip = format!(
            "{} 依赖：{}。依赖插件被关闭或不可用时，本插件会标记“缺少依赖”且不会激活。",
            descriptor.name,
            names.join("、")
        );
        format!(
            "<div class=\"plugin-deps\"><span class=\"plugin-deps-label\">依赖</span>{chips}\
             <span class=\"settings-help\" tabindex=\"0\" role=\"note\" aria-label=\"{tip}\" data-tip=\"{tip}\">?</span></div>",
            tip = escape_html(&tip)
        )
    };
    let control_label = if formatter_style {
        if checked { "已启用" } else { "已停用" }
    } else {
        "启用"
    };
    let control = if core {
        format!(
            "<span class=\"plugin-locked\">{}始终启用</span>",
            icon("lock")
        )
    } else {
        format!(
            "<label class=\"plugin-toggle\"><input type=\"checkbox\" name=\"plugin:{id}\"{checked} \
             aria-label=\"启用插件 {name}\"><span class=\"plugin-switch\" aria-hidden=\"true\"></span>\
             <span class=\"plugin-toggle-label\">{control_label}</span></label>",
            id = escape_html(&descriptor.id),
            checked = if checked { " checked" } else { "" },
            name = escape_html(&descriptor.name),
            control_label = control_label
        )
    };
    let path_config = system_command
        .map(|command| plugin_path_config_html(command, record, form, formatter_paths))
        .unwrap_or_default();
    let expandable_class = if path_config.is_empty() {
        ""
    } else {
        " plugin-card-expandable"
    };
    if formatter_style {
        let title = system_command.unwrap_or(descriptor.name.as_str());
        let subtitle = if system_command.is_some() {
            format!("系统工具 · {}", descriptor.kind.label())
        } else if descriptor.kind == crate::plugin::PluginKind::Builtin {
            "内置 · 格式化器".to_string()
        } else {
            format!("外部插件 · {}", descriptor.kind.label())
        };
        let icon_name = if system_command.is_some() {
            "terminal"
        } else {
            "code"
        };
        let description = if system_command.is_some() {
            let base = descriptor.description.trim().trim_end_matches('。');
            if base.is_empty() {
                format!("用于 {title} 代码格式化。")
            } else {
                format!("{base}，用于代码格式化和规范检查。")
            }
        } else if descriptor.id == "format-prettier" {
            format!(
                "处理前端、样式与配置文件；{}",
                descriptor.description.trim().trim_end_matches('。')
            )
        } else if descriptor.description.trim().is_empty() {
            format!("用于 {title} 代码格式化。")
        } else {
            descriptor.description.clone()
        };
        let raw_reason = record
            .reason
            .clone()
            .unwrap_or_else(|| record.status.label().to_string());
        let alert = if !record.active && record.status != crate::plugin::PluginStatus::Disabled {
            let (alert_title, alert_detail) = if let Some(command) = system_command {
                if raw_reason.contains("找不到可执行文件") {
                    (
                        "找不到可执行文件".to_string(),
                        format!("系统无法找到 {command}，请检查可执行文件路径配置。"),
                    )
                } else if raw_reason.contains("可执行文件") {
                    ("可执行文件不可用".to_string(), raw_reason.clone())
                } else {
                    (record.status.label().to_string(), raw_reason.clone())
                }
            } else {
                (record.status.label().to_string(), raw_reason.clone())
            };
            format!(
                "<div class=\"fmt-card-alert\"><span class=\"fmt-card-alert-icon\">{icon}</span>\
                 <div class=\"fmt-card-alert-copy\"><div class=\"fmt-card-alert-title\">{alert_title}</div>\
                 <p class=\"fmt-card-alert-detail plugin-reason\">{alert_detail}</p></div></div>",
                icon = icon("error"),
                alert_title = escape_html(&alert_title),
                alert_detail = escape_html(&alert_detail)
            )
        } else {
            String::new()
        };
        let (state_class, state_label) = if record.status == crate::plugin::PluginStatus::Disabled {
            ("is-muted", "已禁用")
        } else if record.active {
            ("is-active", "已生效")
        } else {
            ("is-inactive", "未生效")
        };
        let alert_body = if alert.is_empty() {
            String::new()
        } else {
            format!("<div class=\"fmt-card-body\">{alert}</div>")
        };
        return format!(
            "<div class=\"plugin-card fmt-card{core_class}{expandable_class}\" data-plugin-id=\"{id}\"><div class=\"fmt-card-head\">\
             <div class=\"fmt-card-head-main\"><span class=\"fmt-card-icon\">{icon}</span>\
             <div class=\"fmt-card-heading\"><div class=\"fmt-card-title\"><span class=\"plugin-name\">{title}</span>\
             <span class=\"plugin-config-state {state_class}\">{state_label}</span>\
             <span class=\"fmt-card-info\" tabindex=\"0\" role=\"note\" aria-label=\"{description}\" data-tip=\"{description}\">{info_icon}</span></div>\
             <span class=\"plugin-chip plugin-kind\">{subtitle}</span></div></div>\
             <div class=\"fmt-card-side\">{control}</div></div>\
             <div class=\"fmt-card-divider\"></div>{alert_body}{path_config}\
             <code class=\"plugin-id\">{id}</code></div>",
            core_class = if core { " is-core" } else { "" },
            expandable_class = expandable_class,
            id = escape_html(&descriptor.id),
            icon = icon(icon_name),
            title = escape_html(title),
            subtitle = escape_html(&subtitle),
            state_class = state_class,
            state_label = state_label,
            description = escape_html(&description),
            info_icon = icon("info"),
            control = control,
            alert_body = alert_body,
            path_config = path_config
        );
    }
    format!(
        "<div class=\"plugin-card{core_class}{expandable_class}\"><div class=\"plugin-card-row\">\
         <div class=\"plugin-card-main\">\
         <div class=\"plugin-card-title\"><span class=\"plugin-name\">{name}</span>\
         <span class=\"plugin-chip plugin-kind\">{kind}</span>{status_chip}</div>\
         <p class=\"plugin-desc\">{description}</p>{reason}{deps}\
         <code class=\"plugin-id\">{id}</code></div>{control}</div>{path_config}</div>",
        core_class = if core { " is-core" } else { "" },
        expandable_class = expandable_class,
        deps = deps,
        name = escape_html(&descriptor.name),
        kind = escape_html(descriptor.kind.label()),
        description = escape_html(&descriptor.description),
        id = escape_html(&descriptor.id),
        path_config = path_config
    )
}

fn plugin_path_config_html(
    command: &str,
    record: &crate::plugin::PluginRecord,
    form: Option<&HashMap<String, String>>,
    saved: &BTreeMap<String, String>,
) -> String {
    let saved_path = saved.get(command).map(String::as_str).unwrap_or("");
    let value = match form {
        Some(form) => form
            .get(&format!("formatter_path_{command}"))
            .map(|value| value.trim())
            .unwrap_or(saved_path),
        None => saved_path,
    };
    let effective = record
        .effective_path
        .as_ref()
        .map(|path| path.to_string_lossy().to_string());
    let source = effective.as_deref().map(|path| {
        if saved_path.trim() == path.trim() {
            "设置路径"
        } else {
            "PATH 探测"
        }
    });
    let placeholder = format!("/usr/local/bin/{command}");
    let open_attr = "";
    let summary_text = if record.active {
        if let Some(path) = effective.as_deref() {
            let source = source.unwrap_or("PATH 探测");
            format!("{path}（{source}）")
        } else {
            "尚未配置有效的执行路径".to_string()
        }
    } else if record.status == crate::plugin::PluginStatus::Disabled {
        if value.is_empty() {
            "尚未配置有效的执行路径".to_string()
        } else {
            value.to_string()
        }
    } else if let Some(path) = effective.as_deref() {
        format!("{path}（不可用）")
    } else if value.is_empty() {
        "尚未配置有效的执行路径".to_string()
    } else {
        format!("{value}（不可用）")
    };
    format!(
        "<details class=\"plugin-config\"{open_attr}><summary class=\"plugin-config-summary\">\
         <span class=\"fmt-path-icon\">{folder_icon}</span>\
         <span class=\"fmt-path-copy\"><span class=\"plugin-config-label\">可执行文件路径</span>\
         <span class=\"plugin-config-value\" title=\"{summary}\">{summary}</span></span>\
         <span class=\"plugin-config-chevron\">{chevron}</span></summary>\
         <div class=\"plugin-config-body\">\
         <div class=\"settings-field\"><span>服务器上的工具路径</span>\
         <div class=\"path-picker\">\
         <input class=\"path-picker-input\" name=\"formatter_path_{command}\" value=\"{value}\" placeholder=\"{placeholder}\" autocomplete=\"off\" spellcheck=\"false\">\
         <label class=\"path-picker-button\" title=\"选择本机可执行文件上传\"><span class=\"path-picker-label\">选择文件</span>\
         <input class=\"path-picker-file\" type=\"file\" name=\"formatter_file_{command}\" aria-label=\"上传 {command} 可执行文件\"></label>\
         </div></div>\
         <p class=\"settings-path\">填写服务器上的工具路径，或点击“选择文件”上传；上传的文件会保存到全局 <code>tools/</code> 目录并自动填入路径，优先于手动填写。留空时会从系统 PATH 自动查找同名工具；找不到或无法使用时改用内置 Prettier。</p>\
         </div></details>",
        open_attr = open_attr,
        summary = escape_html(&summary_text),
        folder_icon = icon("folder"),
        chevron = icon("chevron"),
        command = escape_html(command),
        value = escape_html(value),
        placeholder = escape_html(&placeholder)
    )
}

#[allow(clippy::too_many_arguments)]
fn plugin_group_html(
    title: &str,
    description: &str,
    records: &[&crate::plugin::PluginRecord],
    form: Option<&HashMap<String, String>>,
    overrides: &std::collections::BTreeMap<String, bool>,
    providers: &std::collections::BTreeMap<String, Vec<&crate::plugin::PluginRecord>>,
    formatter_paths: &BTreeMap<String, String>,
    extra: &str,
    formatter_style: bool,
) -> String {
    if records.is_empty() && extra.is_empty() {
        return String::new();
    }
    let cards = records
        .iter()
        .map(|record| {
            plugin_card_html(
                record,
                form,
                overrides,
                providers,
                formatter_paths,
                formatter_style,
            )
        })
        .collect::<String>();
    let open_attr = "";
    format!(
        "<details class=\"plugin-group\"{open_attr}><summary class=\"plugin-group-head\">\
         <span class=\"plugin-group-title\">{title}</span>\
         <span class=\"plugin-group-meta\"><span class=\"plugin-group-count\">{count} 项</span>\
         <span class=\"plugin-group-chevron\">{chevron}</span></span></summary>\
         <div class=\"plugin-group-body\"><p class=\"plugin-group-desc\">{description}</p>\
         <div class=\"plugin-cards\">{cards}</div>{extra}</div></details>",
        count = records.len(),
        description = escape_html(description),
        chevron = icon("chevron"),
        open_attr = open_attr
    )
}

fn is_format_plugin(record: &crate::plugin::PluginRecord) -> bool {
    !record.provider_ids.is_empty()
        || record.descriptor.id.starts_with("format-")
        || record.descriptor.id.starts_with("plugin.")
}

fn formatter_paths_from_form(
    form: &HashMap<String, String>,
) -> Result<BTreeMap<String, String>, String> {
    let mut paths = BTreeMap::new();
    for (name, raw) in form {
        let Some(command) = name.strip_prefix("formatter_path_") else {
            continue;
        };
        if command.is_empty() {
            continue;
        }
        if !crate::plugin::is_supported_system_tool(command) {
            return Err(format!("不支持的格式化工具：{command}"));
        }
        let path = raw.trim();
        if path.is_empty() {
            continue;
        }
        if path.len() > 4096
            || path
                .chars()
                .any(|ch| ch == '\0' || ch == '\n' || ch == '\r')
        {
            return Err(format!("{command} 的路径格式不正确"));
        }
        if !Path::new(path).is_absolute() {
            return Err(format!("{command} 的路径必须是服务器上的绝对路径"));
        }
        paths.insert(command.to_string(), path.to_string());
    }
    Ok(paths)
}

fn plugin_summary_html(state: &AppState, form: Option<&HashMap<String, String>>) -> String {
    let host = &state.plugins;
    let (plugin_config, _) = crate::plugin::load_plugin_config();
    let overrides = plugin_config.overrides;
    let formatter_paths = plugin_config.formatter_paths;
    let core: Vec<_> = host
        .records
        .iter()
        .filter(|record| record.descriptor.kind == crate::plugin::PluginKind::Core)
        .collect();
    let content: Vec<_> = host
        .records
        .iter()
        .filter(|record| {
            record.descriptor.kind != crate::plugin::PluginKind::Core && !is_format_plugin(record)
        })
        .collect();
    let formatters: Vec<_> = host
        .records
        .iter()
        .filter(|record| {
            record.descriptor.kind != crate::plugin::PluginKind::Core && is_format_plugin(record)
        })
        .collect();
    let dirs_lines = if host.plugin_dirs.is_empty() {
        "（仅内置插件）".to_string()
    } else {
        host.plugin_dirs
            .iter()
            .map(|dir| escape_html(&dir.display().to_string()))
            .collect::<Vec<_>>()
            .join("<br>")
    };
    let diagnostics = if host.diagnostics.is_empty() {
        String::new()
    } else {
        format!(
            "<div class=\"plugin-diagnostics-wrap\"><p class=\"plugin-missing-title\">清单与配置诊断</p>\
             <ul class=\"plugin-diagnostics\">{}</ul></div>",
            host.diagnostics
                .iter()
                .map(|message| format!("<li>{}</li>", escape_html(message)))
                .collect::<String>()
        )
    };
    let mut providers: std::collections::BTreeMap<String, Vec<&crate::plugin::PluginRecord>> =
        std::collections::BTreeMap::new();
    for record in &host.records {
        for capability in &record.descriptor.provides {
            providers
                .entry(capability.clone())
                .or_default()
                .push(record);
        }
    }
    let core_html = plugin_group_html(
        "核心能力",
        "文件树、原始文件打开/下载、导航、文件名搜索、主题设置与安全外壳。核心服务始终内嵌，不可关闭。",
        &core,
        form,
        &overrides,
        &providers,
        &formatter_paths,
        "",
        false,
    );
    let content_html = plugin_group_html(
        "内容与预览",
        "对文件内容做理解、渲染和操作的内置扩展。关闭后回落到基础行为：浏览器直接打开原文件，或搜索只匹配文件名。",
        &content,
        form,
        &overrides,
        &providers,
        &formatter_paths,
        "",
        false,
    );
    let format_extra = format!(
        "<input type=\"hidden\" name=\"format_paths_form\" value=\"1\">\
         <input type=\"hidden\" name=\"plugins_revision\" value=\"{}\">",
        escape_html(
            &form
                .and_then(|values| values.get("plugins_revision").cloned())
                .unwrap_or_else(crate::plugin::plugin_config_revision)
        )
    );
    let format_html = plugin_group_html(
        "格式化器",
        "为源码页提供临时格式化的能力。Prettier 随程序内置；外部工具优先读取每个插件的路径配置，留空则按 PATH 探测，不可用时回落内置 Prettier。",
        &formatters,
        form,
        &overrides,
        &providers,
        &formatter_paths,
        &format_extra,
        true,
    );
    let open_attr = "";
    format!(
        "<details class=\"settings-group settings-disclosure settings-plugins\" id=\"settings-plugins\"{open_attr}>\
         <summary class=\"settings-summary\"><span class=\"settings-summary-text\"><span class=\"settings-summary-title\">插件与能力</span>\
         <span class=\"settings-summary-desc\">核心能力、内容与预览、格式化器的启用状态与开关</span></span>\
         <span class=\"settings-summary-actions\"><span class=\"settings-summary-flags\" data-summary-flags></span><span class=\"settings-disclosure-chevron\">{chevron}</span></span></summary>\
         <div class=\"settings-disclosure-body\">\
         <p class=\"settings-path\">插件开关随设置一起写入，点击“保存”或“保存并重启”后生效；核心能力不可关闭。</p>\
         {core_html}{content_html}{format_html}\
         <div class=\"plugin-footnote\"><p class=\"settings-path\">插件目录：<br>{dirs_lines}</p>{diagnostics}</div>\
         <input type=\"hidden\" name=\"plugins_form\" value=\"1\"></div></details>",
        chevron = icon("chevron"),
        dirs_lines = dirs_lines,
        open_attr = open_attr
    )
}

fn host_mode_label(host: &str) -> String {
    match host {
        "127.0.0.1" => "仅本机".to_string(),
        "0.0.0.0" => "对外开放".to_string(),
        other => other.to_string(),
    }
}

#[derive(Debug)]
struct OverrideDisplay {
    field: &'static str,
    /// Complete baseline text, e.g. `原配置值：777K` or `默认值：8000`.
    baseline: String,
}

fn bool_display(value: bool, on: &str, off: &str) -> String {
    if value { on } else { off }.to_string()
}

fn size_values_equal(left: &str, right: &str) -> bool {
    match (
        crate::cli::parse_size_for(left, "size"),
        crate::cli::parse_size_for(right, "size"),
    ) {
        (Ok(left), Ok(right)) => left == right,
        _ => left == right,
    }
}

/// The value each setting would have without this run's explicit CLI flags:
/// the profile's saved value, otherwise the built-in default. A stored
/// `html_port` / `settings_port` of `None` means "auto", which is also the
/// default.
fn settings_baseline(
    stored: &crate::settings::StoredSettings,
    default_root: Option<&str>,
    effective_root: &str,
) -> crate::settings::StoredSettings {
    let defaults = Cli::try_parse_from(["mirador"]).expect("built-in CLI defaults must parse");
    crate::settings::StoredSettings {
        host: stored.host.clone().or(Some(defaults.host)),
        port: stored.port.or(Some(defaults.port)),
        port_tries: stored.port_tries.or(Some(defaults.port_tries)),
        html_port: stored.html_port,
        settings_port: stored.settings_port,
        // Older runtime records predate `default_root`; fall back to the
        // effective root so we never invent an override.
        root: stored
            .root
            .clone()
            .or_else(|| default_root.map(str::to_string))
            .or_else(|| Some(effective_root.to_string())),
        safe: stored.safe.or(Some(defaults.safe)),
        max_preview: stored.max_preview.clone().or(Some(defaults.max_preview)),
        export_max_bytes: stored
            .export_max_bytes
            .clone()
            .or(Some(defaults.export_max_bytes)),
        export_max_pages: stored.export_max_pages.or(Some(defaults.export_max_pages)),
        export_max_depth: stored.export_max_depth.or(Some(defaults.export_max_depth)),
        no_search: stored.no_search.or(Some(defaults.no_search)),
        tls_cert: stored.tls_cert.clone(),
        tls_key: stored.tls_key.clone(),
        verbose: stored.verbose.or(Some(defaults.verbose)),
    }
}

fn build_override_displays(
    explicit: &std::collections::HashSet<String>,
    stored: &crate::settings::StoredSettings,
    effective: &crate::settings::EffectiveSettings,
    trusted_now: bool,
    level_now: u8,
    trust_original: (Option<bool>, Option<u8>),
    default_root: Option<&str>,
) -> Vec<OverrideDisplay> {
    let baseline = settings_baseline(stored, default_root, &effective.root.to_string_lossy());
    let has = |name: &str| explicit.contains(name);
    let mut out = Vec::new();
    // `active` means the flag was on the command line; `differs` means the
    // effective value is not what the profile (or built-in default) would
    // have produced. Only both together are a real CLI override.
    let mut push = |field: &'static str,
                    active: bool,
                    differs: bool,
                    stored_display: Option<String>,
                    default_display: Option<String>| {
        if !active || !differs {
            return;
        }
        let text = match (stored_display, default_display) {
            (Some(value), _) => format!("原配置值：{value}"),
            (None, Some(value)) => format!("默认值：{value}"),
            (None, None) => "默认值".to_string(),
        };
        out.push(OverrideDisplay {
            field,
            baseline: text,
        });
    };
    push(
        "host",
        has("host"),
        baseline.host.as_deref() != Some(effective.host.as_str()),
        stored.host.as_deref().map(host_mode_label),
        baseline.host.as_deref().map(host_mode_label),
    );
    push(
        "port",
        has("port"),
        baseline.port != Some(effective.port),
        stored.port.map(|value| value.to_string()),
        baseline.port.map(|value| value.to_string()),
    );
    push(
        "port_tries",
        has("port_tries"),
        baseline.port_tries != Some(effective.port_tries),
        stored.port_tries.map(|value| value.to_string()),
        baseline.port_tries.map(|value| value.to_string()),
    );
    push(
        "html_port",
        has("html_port"),
        baseline.html_port != effective.html_port,
        stored.html_port.map(|value| value.to_string()),
        Some(
            baseline
                .html_port
                .map(|value| value.to_string())
                .unwrap_or_else(|| "自动".to_string()),
        ),
    );
    push(
        "settings_port",
        has("settings_port"),
        baseline.settings_port != effective.settings_port,
        stored.settings_port.map(|value| value.to_string()),
        Some(
            baseline
                .settings_port
                .map(|value| value.to_string())
                .unwrap_or_else(|| "自动".to_string()),
        ),
    );
    let effective_root = effective.root.to_string_lossy();
    push(
        "root",
        has("root"),
        baseline.root.as_deref() != Some(effective_root.as_ref()),
        stored.root.clone(),
        baseline.root.clone(),
    );
    let baseline_safe = baseline.safe.unwrap_or(false);
    push(
        "safe",
        has("safe"),
        effective.safe != baseline_safe,
        stored.safe.map(|value| bool_display(value, "开启", "关闭")),
        Some(bool_display(baseline_safe, "开启", "关闭")),
    );
    let baseline_max_preview = baseline.max_preview.as_deref().unwrap_or("");
    push(
        "max_preview",
        has("max_preview"),
        !size_values_equal(baseline_max_preview, &effective.max_preview),
        stored.max_preview.clone(),
        Some(baseline_max_preview.to_string()),
    );
    let baseline_no_search = baseline.no_search.unwrap_or(false);
    push(
        "no_search",
        has("no_search"),
        effective.no_search != baseline_no_search,
        stored
            .no_search
            .map(|value| bool_display(value, "开启", "关闭")),
        Some(bool_display(baseline_no_search, "开启", "关闭")),
    );
    let baseline_export_bytes = baseline.export_max_bytes.as_deref().unwrap_or("");
    push(
        "export_max_bytes",
        has("export_max_bytes"),
        !size_values_equal(baseline_export_bytes, &effective.export_max_bytes),
        stored.export_max_bytes.clone(),
        Some(baseline_export_bytes.to_string()),
    );
    push(
        "export_max_pages",
        has("export_max_pages"),
        baseline.export_max_pages != Some(effective.export_max_pages),
        stored.export_max_pages.map(|value| value.to_string()),
        baseline.export_max_pages.map(|value| value.to_string()),
    );
    push(
        "export_max_depth",
        has("export_max_depth"),
        baseline.export_max_depth != Some(effective.export_max_depth),
        stored.export_max_depth.map(|value| value.to_string()),
        baseline.export_max_depth.map(|value| value.to_string()),
    );
    let effective_cert = effective
        .tls_cert
        .as_ref()
        .map(|path| path.to_string_lossy().to_string());
    push(
        "tls_cert",
        has("tls_cert"),
        baseline.tls_cert.as_deref() != effective_cert.as_deref(),
        stored.tls_cert.clone(),
        Some(
            baseline
                .tls_cert
                .clone()
                .unwrap_or_else(|| "未配置".to_string()),
        ),
    );
    let effective_key = effective
        .tls_key
        .as_ref()
        .map(|path| path.to_string_lossy().to_string());
    push(
        "tls_key",
        has("tls_key"),
        baseline.tls_key.as_deref() != effective_key.as_deref(),
        stored.tls_key.clone(),
        Some(
            baseline
                .tls_key
                .clone()
                .unwrap_or_else(|| "未配置".to_string()),
        ),
    );
    let baseline_verbose = baseline.verbose.unwrap_or(false);
    push(
        "verbose",
        has("verbose"),
        effective.verbose != baseline_verbose,
        stored
            .verbose
            .map(|value| bool_display(value, "开启", "关闭")),
        Some(bool_display(baseline_verbose, "开启", "关闭")),
    );
    let baseline_trusted = trust_original.0.unwrap_or(false);
    push(
        "trusted",
        has("trust") || has("untrusted"),
        trusted_now != baseline_trusted,
        trust_original
            .0
            .map(|value| bool_display(value, "信任", "不信任")),
        Some(bool_display(baseline_trusted, "信任", "不信任")),
    );
    let baseline_level = trust_original.1.unwrap_or(0);
    push(
        "security_level",
        has("security_level"),
        level_now != baseline_level,
        trust_original.1.map(|value| value.to_string()),
        Some(baseline_level.to_string()),
    );
    out
}

#[allow(clippy::too_many_arguments)]
async fn render_settings_page(
    state: &AppState,
    runtime: &RuntimeSettings,
    session_ms: u64,
    flash: Option<SettingsFlash>,
    form: Option<&HashMap<String, String>>,
    error: Option<&str>,
    dialog_error: Option<&str>,
    confirm_error: Option<&str>,
    status: StatusCode,
) -> Response {
    let snapshot = runtime.snapshot.lock().unwrap().clone();
    let effective = &snapshot.effective;
    let value = |name: &str, fallback: String| settings_field_value(form, name, fallback);
    let host = value("host", effective.host.clone());
    let port = value("port", effective.port.to_string());
    let port_tries = value("port_tries", effective.port_tries.to_string());
    let html_port = value(
        "html_port",
        effective
            .html_port
            .map(|port| port.to_string())
            .unwrap_or_default(),
    );
    let settings_port = value(
        "settings_port",
        effective
            .settings_port
            .map(|port| port.to_string())
            .unwrap_or_default(),
    );
    let root = value("root", effective.root.to_string_lossy().to_string());
    let profile_name_value = value("profile_name", String::new());
    let max_preview = value("max_preview", effective.max_preview.clone());
    let (max_preview_default_value, max_preview_default_unit) = split_size_display(&max_preview);
    let max_preview_value = value("max_preview_value", max_preview_default_value);
    let max_preview_unit = value("max_preview_unit", max_preview_default_unit);
    let export_max_bytes = value("export_max_bytes", effective.export_max_bytes.clone());
    let (export_default_value, export_default_unit) = split_size_display(&export_max_bytes);
    let export_max_bytes_value = value("export_max_bytes_value", export_default_value);
    let export_max_bytes_unit = value("export_max_bytes_unit", export_default_unit);
    let export_max_pages = value("export_max_pages", effective.export_max_pages.to_string());
    let export_max_depth = value("export_max_depth", effective.export_max_depth.to_string());
    let tls_clear = settings_checked(form, "tls_clear", false);
    let tls_cert_path = value(
        "tls_cert_path",
        effective
            .tls_cert
            .as_ref()
            .map(|path| path.to_string_lossy().to_string())
            .unwrap_or_default(),
    );
    let tls_key_path = value(
        "tls_key_path",
        effective
            .tls_key
            .as_ref()
            .map(|path| path.to_string_lossy().to_string())
            .unwrap_or_default(),
    );
    let tls_configured = effective.tls_cert.is_some() && effective.tls_key.is_some();
    let current_tls = match (
        &effective.tls_cert,
        &effective.tls_key,
        snapshot.listening_tls,
    ) {
        (Some(cert), Some(key), true) => format!(
            "当前监听：HTTPS。已配置证书 {}，私钥 {}。",
            cert.display(),
            key.display()
        ),
        (Some(_), Some(_), false) => {
            "当前监听：HTTP。TLS 配置已保存，重启后切换为 HTTPS。".to_string()
        }
        (_, _, true) => "当前监听：HTTPS。TLS 配置已保存为移除，重启后切换为 HTTP。".to_string(),
        (_, _, false) => "当前监听：HTTP。未配置 TLS。".to_string(),
    };
    let tls_clear_label = if tls_configured {
        format!(
            "<label class=\"settings-check\"><input type=\"checkbox\" name=\"tls_clear\"{}><span>移除 TLS 配置（改回 HTTP）</span></label>",
            if tls_clear { " checked" } else { "" }
        )
    } else {
        String::new()
    };
    let safe = settings_checked(form, "safe", effective.safe);
    let no_search = settings_checked(form, "no_search", effective.no_search);
    let verbose = settings_checked(form, "verbose", effective.verbose);
    let trusted = match form {
        Some(form) => form_checkbox(form, "trusted"),
        None => snapshot.trusted,
    };
    let security_level = match form {
        Some(form) => form
            .get("security_level")
            .and_then(|value| value.parse::<u8>().ok())
            .filter(|level| *level <= 3)
            .unwrap_or(snapshot.security_level),
        None => snapshot.security_level,
    };
    let checked = |flag: bool| if flag { " checked" } else { "" };
    let selected = |flag: bool| if flag { " selected" } else { "" };
    let csrf = format!(
        "<input type=\"hidden\" name=\"csrf\" value=\"{}\">",
        escape_html(&runtime.csrf)
    );
    let notice = if let Some(error) = error {
        format!(
            "<p class=\"source-note source-notice settings-error\" role=\"alert\">{}</p>",
            escape_html(error)
        )
    } else if flash == Some(SettingsFlash::Saved) {
        "<p class=\"source-note source-notice settings-saved\" id=\"settings-saved-status\" role=\"status\">设置已保存，尚未重启；点击“保存并重启”后生效。</p>".to_string()
    } else {
        String::new()
    };
    let open_attr = "";
    let chevron = icon("chevron");
    let instance_ctx = &runtime.instance;
    let profile_location = instance_ctx.profile_location();
    let host_local = selected(host == "127.0.0.1");
    let host_all = selected(host == "0.0.0.0");
    let host_custom_option = if host != "127.0.0.1" && host != "0.0.0.0" {
        format!(
            "<option value=\"{}\" selected>当前命令行值（{}）</option>",
            escape_html(&host),
            escape_html(&host)
        )
    } else {
        String::new()
    };
    let ephemeral = profile_location.is_none();
    let stored_profile = profile_location
        .as_ref()
        .map(|location| settings::load_stored_from(&location.settings_path()))
        .unwrap_or_default();
    let explicit_overrides: std::collections::HashSet<String> =
        instance_ctx.cli_overrides().into_iter().collect();
    let trust_baseline = trust::stored_for_root(&state.root);
    let override_displays = if ephemeral {
        Vec::new()
    } else {
        build_override_displays(
            &explicit_overrides,
            &stored_profile,
            effective,
            snapshot.trusted,
            snapshot.security_level,
            trust_baseline,
            snapshot.default_root.as_deref(),
        )
    };
    let mark_for = |field: &str| -> String {
        override_displays
            .iter()
            .find(|entry| entry.field == field)
            .map(|entry| {
                format!(
                    "<span class=\"settings-override-mark\" data-override-field=\"{}\">命令行覆盖 · {}</span>",
                    entry.field,
                    escape_html(&entry.baseline)
                )
            })
            .unwrap_or_default()
    };
    let mark_host = mark_for("host");
    let mark_port = mark_for("port");
    let mark_port_tries = mark_for("port_tries");
    let mark_html_port = mark_for("html_port");
    let mark_settings_port = mark_for("settings_port");
    let mark_root = mark_for("root");
    let mark_safe = mark_for("safe");
    let mark_max_preview = mark_for("max_preview");
    let mark_no_search = mark_for("no_search");
    let mark_trusted = mark_for("trusted");
    let mark_security_level = mark_for("security_level");
    let mark_export_max_bytes = mark_for("export_max_bytes");
    let mark_export_max_pages = mark_for("export_max_pages");
    let mark_export_max_depth = mark_for("export_max_depth");
    let mark_tls_cert = mark_for("tls_cert");
    let mark_tls_key = mark_for("tls_key");
    let mark_verbose = mark_for("verbose");
    let override_notice = if override_displays.is_empty() {
        String::new()
    } else {
        format!(
            "<p class=\"source-note source-notice settings-override-notice\" id=\"settings-override-notice\" role=\"status\">当前有 {} 项设置被命令行参数覆盖；保存后将把当前生效值写入 Profile 配置。</p>",
            override_displays.len()
        )
    };
    let mut baseline_map: std::collections::BTreeMap<String, String> =
        std::collections::BTreeMap::new();
    if profile_location.is_some() {
        let baseline = settings_baseline(
            &stored_profile,
            snapshot.default_root.as_deref(),
            &effective.root.to_string_lossy(),
        );
        let bool_text = |value: bool| if value { "true" } else { "false" }.to_string();
        // If a size means the same as the effective value (20M vs 20480K),
        // keep the effective spelling so the form is not reported as edited.
        let aligned_size = |baseline_value: &str, effective_value: &str| -> String {
            if size_values_equal(baseline_value, effective_value) {
                effective_value.to_string()
            } else {
                baseline_value.to_string()
            }
        };
        baseline_map.insert(
            "host".to_string(),
            baseline.host.clone().unwrap_or_default(),
        );
        baseline_map.insert(
            "port".to_string(),
            baseline
                .port
                .map(|value| value.to_string())
                .unwrap_or_default(),
        );
        baseline_map.insert(
            "port_tries".to_string(),
            baseline
                .port_tries
                .map(|value| value.to_string())
                .unwrap_or_default(),
        );
        baseline_map.insert(
            "html_port".to_string(),
            baseline
                .html_port
                .map(|value| value.to_string())
                .unwrap_or_default(),
        );
        baseline_map.insert(
            "settings_port".to_string(),
            baseline
                .settings_port
                .map(|value| value.to_string())
                .unwrap_or_default(),
        );
        baseline_map.insert(
            "root".to_string(),
            baseline.root.clone().unwrap_or_default(),
        );
        baseline_map.insert(
            "safe".to_string(),
            bool_text(baseline.safe.unwrap_or(false)),
        );
        baseline_map.insert(
            "max_preview".to_string(),
            aligned_size(
                baseline.max_preview.as_deref().unwrap_or(""),
                &effective.max_preview,
            ),
        );
        baseline_map.insert(
            "export_max_bytes".to_string(),
            aligned_size(
                baseline.export_max_bytes.as_deref().unwrap_or(""),
                &effective.export_max_bytes,
            ),
        );
        baseline_map.insert(
            "export_max_pages".to_string(),
            baseline
                .export_max_pages
                .map(|value| value.to_string())
                .unwrap_or_default(),
        );
        baseline_map.insert(
            "export_max_depth".to_string(),
            baseline
                .export_max_depth
                .map(|value| value.to_string())
                .unwrap_or_default(),
        );
        baseline_map.insert(
            "no_search".to_string(),
            bool_text(baseline.no_search.unwrap_or(false)),
        );
        baseline_map.insert(
            "tls_cert_path".to_string(),
            baseline.tls_cert.clone().unwrap_or_default(),
        );
        baseline_map.insert(
            "tls_key_path".to_string(),
            baseline.tls_key.clone().unwrap_or_default(),
        );
        baseline_map.insert(
            "verbose".to_string(),
            bool_text(baseline.verbose.unwrap_or(false)),
        );
        baseline_map.insert(
            "trusted".to_string(),
            bool_text(trust_baseline.0.unwrap_or(false)),
        );
        baseline_map.insert(
            "security_level".to_string(),
            trust_baseline.1.unwrap_or(0).to_string(),
        );
    }
    let baseline_json =
        escape_html(&serde_json::to_string(&baseline_map).unwrap_or_else(|_| "{}".to_string()));
    let confirm_action = match form.and_then(|form| form.get("action")).map(String::as_str) {
        Some("restart") => "restart",
        _ => "save",
    };
    let confirm_open_attr = if confirm_error.is_some() {
        format!(" data-open-confirm=\"1\" data-confirm-action=\"{confirm_action}\"")
    } else {
        String::new()
    };
    let confirm_error_hidden = if confirm_error.is_some() {
        ""
    } else {
        " hidden"
    };
    let confirm_error_text = escape_html(confirm_error.unwrap_or(""));
    let confirm_dialog = format!(
        "<dialog class=\"settings-profile-dialog settings-confirm-dialog\" id=\"settings-confirm-dialog\" aria-labelledby=\"settings-confirm-title\"{confirm_open_attr}>\
         <form class=\"settings-profile-form\" id=\"settings-confirm-form\" method=\"dialog\">\
         <div class=\"settings-profile-head\"><span class=\"settings-profile-icon\">{icon}</span>\
         <div class=\"settings-profile-heading\"><h2 class=\"settings-profile-title\" id=\"settings-confirm-title\">确认保存设置</h2>\
         <p class=\"settings-profile-desc\" id=\"settings-confirm-desc\">确认后立即写入 Profile。</p></div></div>\
         <div class=\"settings-confirm-groups\" id=\"settings-confirm-changes-list\"></div>\
         <p class=\"settings-profile-error\" id=\"settings-confirm-error\" role=\"alert\"{confirm_error_hidden}>{confirm_error_text}</p>\
         <div class=\"settings-profile-actions\"><button class=\"action\" type=\"button\" id=\"settings-confirm-cancel\">取消</button>\
         <button class=\"action primary\" type=\"button\" id=\"settings-confirm-confirm\">确认保存</button></div>\
         </form></dialog>",
        confirm_open_attr = confirm_open_attr,
        icon = icon("description"),
        confirm_error_hidden = confirm_error_hidden,
        confirm_error_text = confirm_error_text,
    );
    let profile_dialog = if ephemeral {
        let dialog_error_text = dialog_error.unwrap_or("");
        let dialog_error_hidden = if dialog_error.is_some() {
            ""
        } else {
            " hidden"
        };
        let pending_action = match form.and_then(|form| form.get("action")).map(String::as_str) {
            Some("restart") => "restart",
            _ => "save",
        };
        let dialog_open_attr = if dialog_error.is_some() {
            format!(" data-open=\"1\" data-pending-action=\"{pending_action}\"")
        } else {
            String::new()
        };
        let confirm_label = if pending_action == "restart" {
            "创建并重启"
        } else {
            "创建并保存"
        };
        format!(
            "<dialog class=\"settings-profile-dialog\" id=\"settings-profile-dialog\" aria-labelledby=\"settings-profile-title\"{dialog_open_attr}>\
             <form class=\"settings-profile-form\" id=\"settings-profile-form\" method=\"dialog\">\
             <div class=\"settings-profile-head\"><span class=\"settings-profile-icon\">{icon}</span>\
             <div class=\"settings-profile-heading\"><h2 class=\"settings-profile-title\" id=\"settings-profile-title\">保存为持久 Profile</h2>\
             <p class=\"settings-profile-desc\">当前实例为临时模式，配置仅保存在内存中。设置名称后将创建共享 Profile，用于后续启动与保存。</p></div></div>\
             <label class=\"settings-field settings-profile-field\"><span>profile 名称</span>\
             <input id=\"settings-profile-input\" value=\"{value}\" maxlength=\"64\" placeholder=\"例如 team-a\" autocomplete=\"off\" spellcheck=\"false\"></label>\
             <p class=\"settings-profile-error\" id=\"settings-profile-error\" role=\"alert\"{dialog_error_hidden}>{dialog_error_text}</p>\
             <p class=\"settings-profile-hint\">名称仅支持字母、数字、-、_、.，长度不超过 64；不能以 . 结尾或使用系统保留名，且不得与已有 Profile 重名。</p>\
             <div class=\"settings-profile-actions\"><button class=\"action\" type=\"button\" id=\"settings-profile-cancel\">取消</button>\
             <button class=\"action primary\" type=\"button\" id=\"settings-profile-confirm\">{confirm_label}</button></div>\
             </form></dialog>",
            dialog_open_attr = dialog_open_attr,
            icon = icon("description"),
            value = escape_html(&profile_name_value),
            dialog_error_hidden = dialog_error_hidden,
            dialog_error_text = escape_html(dialog_error_text),
            confirm_label = confirm_label,
        )
    } else {
        String::new()
    };
    let form_html = format!(
        "<form class=\"settings-form\" method=\"post\" enctype=\"multipart/form-data\" action=\"/settings?__mirador=settings\">{csrf}\
         <details class=\"settings-group settings-disclosure\"{open_attr}>\
         <summary class=\"settings-summary\"><span class=\"settings-summary-text\"><span class=\"settings-summary-title\">服务</span>\
         <span class=\"settings-summary-desc\">监听地址、端口、HTML 第二 origin 与根目录</span></span>\
         <span class=\"settings-summary-actions\"><span class=\"settings-summary-flags\" data-summary-flags></span><span class=\"settings-disclosure-chevron\">{chevron}</span></span></summary>\
         <div class=\"settings-disclosure-body\">\
         <label class=\"settings-field\"><span>监听范围{mark_host}</span>\
         <select name=\"host\" required>\
         <option value=\"127.0.0.1\"{host_local}>仅本机（127.0.0.1）</option>\
         <option value=\"0.0.0.0\"{host_all}>对外开放（0.0.0.0，局域网可访问）</option>\
         {host_custom_option}</select></label>\
         <label class=\"settings-field\"><span>监听端口{mark_port}</span><input name=\"port\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" autocomplete=\"off\" value=\"{port}\" required></label>\
         <label class=\"settings-field\"><span>端口回退次数{mark_port_tries}</span><input name=\"port_tries\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" autocomplete=\"off\" value=\"{port_tries}\" required></label>\
         <label class=\"settings-field\"><span>HTML 第二 origin 端口{mark_html_port}</span><input name=\"html_port\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" autocomplete=\"off\" value=\"{html_port}\" placeholder=\"留空自动\"></label>\
         <label class=\"settings-field\"><span>设置页端口{mark_settings_port}</span><input name=\"settings_port\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" autocomplete=\"off\" value=\"{settings_port}\" placeholder=\"留空自动\"></label>\
         <label class=\"settings-field\"><span>根目录（实例定位，只读）{mark_root}</span><input name=\"root\" value=\"{root}\" readonly required></label>\
         </div></details>\
         <details class=\"settings-group settings-disclosure\"{open_attr}>\
         <summary class=\"settings-summary\"><span class=\"settings-summary-text\"><span class=\"settings-summary-title\">内容与预览</span>\
         <span class=\"settings-summary-desc\">安全模式、预览上限、搜索、Trust 与安全级别</span></span>\
         <span class=\"settings-summary-actions\"><span class=\"settings-summary-flags\" data-summary-flags></span><span class=\"settings-disclosure-chevron\">{chevron}</span></span></summary>\
         <div class=\"settings-disclosure-body\">\
         <label class=\"settings-check\"><input type=\"checkbox\" name=\"safe\"{safe}><span>安全模式（只预览 Markdown、图片与 HTML 源码）{mark_safe}</span></label>\
         <label class=\"settings-field\"><span>预览上限（max-preview）{mark_max_preview}</span>\
         <input type=\"hidden\" name=\"max_preview\" value=\"{max_preview}\" data-label=\"预览上限（max-preview）\">\
         <div class=\"settings-size-field\"><input name=\"max_preview_value\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" autocomplete=\"off\" value=\"{max_preview_value}\" aria-label=\"预览上限数值\" required>\
         <select name=\"max_preview_unit\" aria-label=\"预览上限单位\"><option value=\"B\"{max_unit_b}>字节</option><option value=\"K\"{max_unit_k}>KB</option><option value=\"M\"{max_unit_m}>MB</option><option value=\"G\"{max_unit_g}>GB</option></select></div></label>\
         <label class=\"settings-check\"><input type=\"checkbox\" name=\"no_search\"{no_search}><span>关闭搜索{mark_no_search}</span></label>\
         <label class=\"settings-check\"><input type=\"checkbox\" name=\"trusted\"{trusted}><span>信任当前根目录{mark_trusted}</span></label>\
         <label class=\"settings-field\"><span>安全级别（0–3）{mark_security_level}</span><select name=\"security_level\">\
         <option value=\"0\"{sel0}>0 · Strict</option><option value=\"1\"{sel1}>1 · HTTP</option>\
         <option value=\"2\"{sel2}>2 · Disable</option><option value=\"3\"{sel3}>3 · localhost HTTP</option></select></label>\
         </div></details>\
         <details class=\"settings-group settings-disclosure\"{open_attr}>\
         <summary class=\"settings-summary\"><span class=\"settings-summary-text\"><span class=\"settings-summary-title\">导出</span>\
         <span class=\"settings-summary-desc\">单文件 HTML 与离线包资源上限、页数与深度</span></span>\
         <span class=\"settings-summary-actions\"><span class=\"settings-summary-flags\" data-summary-flags></span><span class=\"settings-disclosure-chevron\">{chevron}</span></span></summary>\
         <div class=\"settings-disclosure-body\">\
         <label class=\"settings-field\"><span>导出资源上限{mark_export_max_bytes}</span>\
         <input type=\"hidden\" name=\"export_max_bytes\" value=\"{export_max_bytes}\" data-label=\"导出资源上限\">\
         <div class=\"settings-size-field\"><input name=\"export_max_bytes_value\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" autocomplete=\"off\" value=\"{export_max_bytes_value}\" aria-label=\"导出资源上限数值\" required>\
         <select name=\"export_max_bytes_unit\" aria-label=\"导出资源上限单位\"><option value=\"B\"{export_unit_b}>字节</option><option value=\"K\"{export_unit_k}>KB</option><option value=\"M\"{export_unit_m}>MB</option><option value=\"G\"{export_unit_g}>GB</option></select></div></label>\
         <label class=\"settings-field\"><span>导出最大页数{mark_export_max_pages}</span><input name=\"export_max_pages\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" autocomplete=\"off\" value=\"{export_max_pages}\" required></label>\
         <label class=\"settings-field\"><span>导出最大深度{mark_export_max_depth}</span><input name=\"export_max_depth\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" autocomplete=\"off\" value=\"{export_max_depth}\" required></label>\
         </div></details>\
         <details class=\"settings-group settings-disclosure\"{open_attr}>\
         <summary class=\"settings-summary\"><span class=\"settings-summary-text\"><span class=\"settings-summary-title\">TLS 与诊断</span>\
         <span class=\"settings-summary-desc\">HTTPS 证书与私钥、移除 TLS、请求日志</span></span>\
         <span class=\"settings-summary-actions\"><span class=\"settings-summary-flags\" data-summary-flags></span><span class=\"settings-disclosure-chevron\">{chevron}</span></span></summary>\
         <div class=\"settings-disclosure-body\">\
         <p class=\"settings-path\">{current_tls}</p>\
         <div class=\"settings-field\"><span>TLS 证书服务器路径{mark_tls_cert}</span><div class=\"path-picker\">\
         <input class=\"path-picker-input\" name=\"tls_cert_path\" value=\"{tls_cert_path}\" placeholder=\"/path/to/cert.crt\" autocomplete=\"off\" spellcheck=\"false\">\
         <label class=\"path-picker-button\" title=\"选择本机证书文件上传\"><span class=\"path-picker-label\">选择文件</span>\
         <input class=\"path-picker-file\" type=\"file\" name=\"tls_cert_file\" accept=\".crt,.pem,.cer,application/x-pem-file\" aria-label=\"上传 TLS 证书\"></label>\
         </div></div>\
         <div class=\"settings-field\"><span>TLS 私钥服务器路径{mark_tls_key}</span><div class=\"path-picker\">\
         <input class=\"path-picker-input\" name=\"tls_key_path\" value=\"{tls_key_path}\" placeholder=\"/path/to/key.key\" autocomplete=\"off\" spellcheck=\"false\">\
         <label class=\"path-picker-button\" title=\"选择本机私钥文件上传\"><span class=\"path-picker-label\">选择文件</span>\
         <input class=\"path-picker-file\" type=\"file\" name=\"tls_key_file\" accept=\".key,.pem,application/x-pem-file\" aria-label=\"上传 TLS 私钥\"></label>\
         </div></div>\
         <p class=\"settings-path\">可手动填写服务器绝对路径，或点击“选择文件”上传到当前实例配置目录的 <code>tls/</code>；同时提供时上传文件优先。</p>\
         {tls_clear_label}\
         <label class=\"settings-check\"><input type=\"checkbox\" name=\"verbose\"{verbose}><span>输出请求日志{mark_verbose}</span></label>\
         </div></details>\
         {plugin_section}\
         <div class=\"settings-actions\">\
         <button class=\"action\" type=\"submit\" name=\"action\" value=\"save\">保存</button>\
         <button class=\"action primary\" type=\"submit\" name=\"action\" value=\"restart\">保存并重启</button></div></form>",
        csrf = csrf,
        host_local = host_local,
        host_all = host_all,
        host_custom_option = host_custom_option,
        port = escape_html(&port),
        port_tries = escape_html(&port_tries),
        html_port = escape_html(&html_port),
        settings_port = escape_html(&settings_port),
        root = escape_html(&root),
        max_preview = escape_html(&max_preview),
        max_preview_value = escape_html(&max_preview_value),
        max_unit_b = selected(max_preview_unit == "B"),
        max_unit_k = selected(max_preview_unit == "K"),
        max_unit_m = selected(max_preview_unit == "M"),
        max_unit_g = selected(max_preview_unit == "G"),
        export_max_bytes_value = escape_html(&export_max_bytes_value),
        export_unit_b = selected(export_max_bytes_unit == "B"),
        export_unit_k = selected(export_max_bytes_unit == "K"),
        export_unit_m = selected(export_max_bytes_unit == "M"),
        export_unit_g = selected(export_max_bytes_unit == "G"),
        safe = checked(safe),
        no_search = checked(no_search),
        trusted = checked(trusted),
        sel0 = selected(security_level == 0),
        sel1 = selected(security_level == 1),
        sel2 = selected(security_level == 2),
        sel3 = selected(security_level == 3),
        export_max_bytes = escape_html(&export_max_bytes),
        export_max_pages = escape_html(&export_max_pages),
        export_max_depth = escape_html(&export_max_depth),
        current_tls = escape_html(&current_tls),
        tls_cert_path = escape_html(&tls_cert_path),
        tls_key_path = escape_html(&tls_key_path),
        chevron = chevron,
        tls_clear_label = tls_clear_label,
        verbose = checked(verbose),
        plugin_section = plugin_summary_html(state, form),
        mark_host = mark_host,
        mark_port = mark_port,
        mark_port_tries = mark_port_tries,
        mark_html_port = mark_html_port,
        mark_settings_port = mark_settings_port,
        mark_root = mark_root,
        mark_safe = mark_safe,
        mark_max_preview = mark_max_preview,
        mark_no_search = mark_no_search,
        mark_trusted = mark_trusted,
        mark_security_level = mark_security_level,
        mark_export_max_bytes = mark_export_max_bytes,
        mark_export_max_pages = mark_export_max_pages,
        mark_export_max_depth = mark_export_max_depth,
        mark_tls_cert = mark_tls_cert,
        mark_tls_key = mark_tls_key,
        mark_verbose = mark_verbose
    );
    let copy_icon = icon("copy");
    let current_panel = match &profile_location {
        Some(location) => {
            let settings_path = location.settings_path();
            let saved = settings_path.exists();
            let settings_state = if saved {
                "已保存"
            } else {
                "尚未创建，使用默认值"
            };
            let state_class = if saved { "is-saved" } else { "is-pending" };
            let config_dir = escape_html(&location.config_dir.display().to_string());
            format!(
                "<section class=\"settings-config-section\">\
                 <div class=\"settings-config-section-head\"><h2 class=\"settings-config-label\">实例配置</h2>\
                 <div class=\"settings-config-meta\"><span class=\"settings-config-kind\">共享 profile</span>\
                 <span class=\"settings-config-code\">运行码 <code>{code}</code></span></div></div>\
                 <dl class=\"settings-config-rows\">\
                 <div class=\"settings-config-row\"><dt>Profile</dt><dd><code class=\"settings-config-inline\">{profile_name}</code></dd></div>\
                 <div class=\"settings-config-row\"><dt>配置文件</dt><dd><span class=\"settings-config-file\"><code>settings.toml</code>\
                 <span class=\"settings-config-state {state_class}\">{settings_state}</span></span></dd></div>\
                 <div class=\"settings-config-row\"><dt>配置目录</dt><dd class=\"settings-config-path-row\">\
                 <code class=\"settings-config-path\" id=\"settings-config-path\" title=\"{config_dir}\">{config_dir}</code>\
                 <button class=\"settings-copy-btn\" type=\"button\" data-copy-config=\"#settings-config-path\" aria-label=\"复制实例配置目录\" title=\"复制实例配置目录\">{copy_icon}</button></dd></div>\
                 </dl>\
                 <p class=\"settings-config-footnote\">共享 profile；各实例使用启动时的配置快照，修改后重启生效。</p>\
                 </section>",
                code = escape_html(&instance_ctx.code),
                profile_name = escape_html(&location.display_name()),
                config_dir = config_dir,
                settings_state = settings_state,
                state_class = state_class,
                copy_icon = copy_icon
            )
        }
        None => format!(
            "<section class=\"settings-config-section\">\
             <div class=\"settings-config-section-head\"><h2 class=\"settings-config-label\">实例配置</h2>\
             <div class=\"settings-config-meta\"><span class=\"settings-config-kind is-ephemeral\">临时实例</span>\
             <span class=\"settings-config-code\">运行码 <code>{code}</code></span></div></div>\
             <dl class=\"settings-config-rows\">\
             <div class=\"settings-config-row\"><dt>配置来源</dt><dd><span class=\"settings-config-state is-pending\">内存</span></dd></div>\
             <div class=\"settings-config-row\"><dt>配置文件</dt><dd><span class=\"settings-config-state is-pending\">无</span></dd></div>\
             </dl>\
             </section>",
            code = escape_html(&instance_ctx.code)
        ),
    };
    let shared_panel = format!(
        "<section class=\"settings-config-section settings-config-section-shared\">\
         <div class=\"settings-config-section-head\"><h2 class=\"settings-config-label\">全局共享配置</h2>\
         </div>\
         <dl class=\"settings-config-rows\">\
         <div class=\"settings-config-row\"><dt>插件与格式化器</dt><dd class=\"settings-config-path-row\">\
         <code class=\"settings-config-path\" id=\"settings-plugins-path\" title=\"{plugins}\">{plugins}</code>\
         <button class=\"settings-copy-btn\" type=\"button\" data-copy-config=\"#settings-plugins-path\" aria-label=\"复制插件与格式化器路径\" title=\"复制插件与格式化器路径\">{copy_icon}</button></dd></div>\
         <div class=\"settings-config-row\"><dt>Trust 与安全级别</dt><dd class=\"settings-config-path-row\">\
         <code class=\"settings-config-path\" id=\"settings-trust-path\" title=\"{trust_path}\">{trust_path}</code>\
         <button class=\"settings-copy-btn\" type=\"button\" data-copy-config=\"#settings-trust-path\" aria-label=\"复制 Trust 配置路径\" title=\"复制 Trust 配置路径\">{copy_icon}</button></dd></div>\
         </dl>\
         </section>",
        plugins = escape_html(&settings::plugins_path_display()),
        trust_path = escape_html(&trust::config_path_display()),
        copy_icon = copy_icon
    );
    let config_banner = format!(
        "<div class=\"settings-config-banner\" id=\"settings-config-banner\">\
         <div class=\"settings-config-head\">\
         <span class=\"settings-config-icon\">{icon}</span>\
         <div class=\"settings-config-heading\"><span class=\"settings-config-title\">配置位置</span></div></div>\
         <div class=\"settings-config-grid\">{current_panel}{shared_panel}</div></div>",
        icon = icon("description"),
        current_panel = current_panel,
        shared_panel = shared_panel
    );
    let instance_kind_attr = if ephemeral { "ephemeral" } else { "profile" };
    let body = format!(
        "<div class=\"content-card settings-standalone-card\" id=\"settings-page\" data-session-ms=\"{session_ms}\" data-instance-kind=\"{instance_kind_attr}\">\
         <header class=\"settings-standalone-head\"><h1>设置</h1></header>\
         {notice}{override_notice}{config_banner}{form_html}{profile_dialog}\
         <input type=\"hidden\" id=\"settings-profile-baseline\" value=\"{baseline_json}\">{confirm_dialog}</div>"
    );
    settings_document(state, status, body, false).await
}

fn font_preloads(version: &str) -> String {
    [
        "roboto-latin-wght-normal.woff2",
        "roboto-latin-wght-italic.woff2",
        "roboto-mono-latin-wght-normal.woff2",
        "material-symbols-rounded-ui.woff2",
    ]
    .iter()
    .map(|name| {
        format!(
            "<link rel=\"preload\" href=\"/_assets/{name}?__mirador=asset&v={version}\" as=\"font\" type=\"font/woff2\" crossorigin>"
        )
    })
    .collect::<String>()
}

async fn settings_document(
    state: &AppState,
    status: StatusCode,
    body: String,
    is_head: bool,
) -> Response {
    let nonce = random_nonce();
    let version = crate::assets::asset_version();
    let html = format!(
        "<!doctype html><html lang=\"zh-CN\" class=\"no-js settings-standalone-html\" data-palette=\"tide\"><head><meta charset=\"utf-8\">\
         {font_preloads}\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
         <meta name=\"robots\" content=\"noindex,nofollow\">\
         <title>设置 · mirador</title>\
         <script nonce=\"{nonce}\">(function(){{var d=document.documentElement;\
         d.classList.remove('no-js');d.classList.add('js');try{{\
         var t=localStorage.getItem('mirador-theme');\
         if(t==='light'||t==='dark'){{d.dataset.theme=t;d.dataset.themeMode=t;}}\
         else if(t==='system'){{d.dataset.themeMode='system';}}\
         var p=localStorage.getItem('mirador-palette');\
         if(p==='fog'||p==='moss'||p==='tide'||p==='clay'||p==='dusk'||p==='rose'){{d.dataset.palette=p;}}\
         else{{d.dataset.palette='tide';}}\
         }}catch(e){{}}}})();</script>\
         <link rel=\"stylesheet\" href=\"/_assets/markdown.css?__mirador=asset&v={version}\">\
         <link rel=\"stylesheet\" href=\"/_assets/app.css?__mirador=asset&v={version}\">\
         <link rel=\"icon\" href=\"data:,\">\
         <script nonce=\"{nonce}\" src=\"/_assets/app.js?__mirador=asset&v={version}\" defer></script>\
         </head><body class=\"settings-standalone-body\" data-page=\"settings\" data-islands=\"settings\">\
         <main class=\"settings-standalone-main\">{body}</main></body></html>",
        body = body,
        font_preloads = font_preloads(version)
    );
    let length = html.len();
    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CONTENT_LENGTH, length.to_string())
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff");
    if let Some(csp) = csp_header(state.trust.security_level, &nonce) {
        builder = builder.header(
            "Content-Security-Policy",
            format!("{csp}; frame-ancestors 'none'"),
        );
    }
    builder = builder
        .header("X-Frame-Options", "DENY")
        .header(header::REFERRER_POLICY, "same-origin");
    let body = if is_head {
        Body::empty()
    } else {
        Body::from(html)
    };
    builder.body(body).unwrap()
}

async fn settings_session_ended_page(state: &AppState, message: &str) -> Response {
    let body = format!(
        "<div class=\"content-card settings-standalone-card settings-session-ended\">\
         <header class=\"settings-standalone-head\"><h1>设置</h1></header>\
         <p class=\"settings-ended-message\" role=\"alert\">{}</p></div>",
        escape_html(message)
    );
    settings_document(state, StatusCode::NOT_FOUND, body, false).await
}

async fn settings_page(
    State(state): State<AppState>,
    method: Method,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if internal_marker(&query) != Some("settings") {
        return plain_error(StatusCode::NOT_FOUND, "页面不存在", method == Method::HEAD);
    }
    if method != Method::GET && method != Method::HEAD {
        return plain_error(StatusCode::METHOD_NOT_ALLOWED, "Method Not Allowed", false);
    }
    let Some(runtime) = state.runtime.clone() else {
        return plain_error(StatusCode::NOT_FOUND, "页面不存在", method == Method::HEAD);
    };
    if method == Method::GET
        && let Some(access) = query.get("access")
    {
        let link_path = runtime.instance.link_path();
        let Some(record) = settings_link::validate_active(&link_path, access) else {
            return settings_session_ended_page(
                &state,
                &format!(
                    "设置链接无效或已过期，请重新运行 mirador settings-link {} 生成新链接。",
                    runtime.instance.code
                ),
            )
            .await;
        };
        let session = random_session_token();
        let now = Instant::now();
        let remaining = record
            .expires_unix
            .saturating_sub(settings_link::now_unix())
            .max(1);
        {
            let mut sessions = runtime.settings_sessions.lock().unwrap();
            sessions
                .retain(|_, existing| existing.expires > now && existing.link_hash == record.hash);
            sessions.insert(
                session.clone(),
                SettingsSession {
                    expires: now + Duration::from_secs(remaining),
                    link_hash: record.hash,
                    flash: None,
                    last_seen: now,
                    pending_lock: None,
                },
            );
        }
        let mut cookie = format!(
            "{}={session}; Path=/settings; HttpOnly; SameSite=Strict",
            settings_cookie_name(&runtime)
        );
        if state.tls {
            cookie.push_str("; Secure");
        }
        return Response::builder()
            .status(StatusCode::SEE_OTHER)
            .header(header::LOCATION, "/settings?__mirador=settings")
            .header(header::SET_COOKIE, cookie)
            .header(header::CACHE_CONTROL, "no-store")
            .header(header::REFERRER_POLICY, "no-referrer")
            .header(header::CONTENT_LENGTH, "0")
            .body(Body::empty())
            .unwrap();
    }
    let Some((session_token, session_ms)) = settings_session_state(&runtime, &headers) else {
        if query.get("ping").is_some_and(|value| value == "1") {
            return plain_error(StatusCode::NOT_FOUND, "页面不存在", method == Method::HEAD);
        }
        return settings_session_ended_page(
            &state,
            "设置会话已失效或服务已重启，请重新运行 mirador settings-link <新运行码> 生成新链接。",
        )
        .await;
    };
    if query.get("ping").is_some_and(|value| value == "1") {
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
            .header(header::CACHE_CONTROL, "no-store")
            .body(Body::from("ok"))
            .unwrap();
    }
    if let Some(name) = query.get("check_profile") {
        let payload = match instance::location_for_new_profile(&runtime.instance.base_dir, name) {
            Ok(location) if location.config_dir.exists() => serde_json::json!({
                "available": false,
                "error": format!(
                    "profile 已存在：{}，请换一个名称",
                    location.display_name()
                ),
            }),
            Ok(_) => serde_json::json!({ "available": true }),
            Err(error) => serde_json::json!({
                "available": false,
                "error": format!("profile 名称无效：{error}"),
            }),
        };
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
            .header(header::CACHE_CONTROL, "no-store")
            .body(Body::from(payload.to_string()))
            .unwrap();
    }
    let flash = {
        let mut sessions = runtime.settings_sessions.lock().unwrap();
        match sessions.get_mut(&session_token) {
            Some(session) => {
                session.last_seen = Instant::now();
                if session.flash == Some(SettingsFlash::Saved) {
                    session.flash.take()
                } else {
                    session.flash
                }
            }
            None => None,
        }
    };
    let mut response = render_settings_page(
        &state,
        &runtime,
        session_ms,
        flash,
        None,
        None,
        None,
        None,
        StatusCode::OK,
    )
    .await;
    if method == Method::HEAD {
        *response.body_mut() = Body::empty();
    }
    response
}

async fn settings_lock(
    State(state): State<AppState>,
    method: Method,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if internal_marker(&query) != Some("settings") {
        return plain_error(StatusCode::NOT_FOUND, "页面不存在", false);
    }
    if method != Method::POST {
        return plain_error(StatusCode::METHOD_NOT_ALLOWED, "Method Not Allowed", false);
    }
    let runtime = state.runtime.clone();
    if let Some(runtime) = runtime.as_ref()
        && let Some(token) = session_cookie(runtime, &headers)
    {
        let token = token.to_string();
        let now = Instant::now();
        let mut schedule = false;
        {
            let mut sessions = runtime.settings_sessions.lock().unwrap();
            if let Some(session) = sessions.get_mut(&token) {
                // A reload sends pagehide after the new document may already have
                // touched the session; ignore locks for a freshly seen session.
                if now.saturating_duration_since(session.last_seen) >= Duration::from_millis(150) {
                    session.pending_lock = Some(now);
                    schedule = true;
                }
            }
        }
        if schedule {
            let runtime = runtime.clone();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(300)).await;
                let mut sessions = runtime.settings_sessions.lock().unwrap();
                if let Some(session) = sessions.get(&token)
                    && session.pending_lock == Some(now)
                    && session.last_seen <= now
                {
                    sessions.remove(&token);
                }
            });
        }
    }
    Response::builder()
        .status(StatusCode::NO_CONTENT)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::empty())
        .unwrap()
}

struct ProfileStagingGuard {
    path: Option<PathBuf>,
}

impl Drop for ProfileStagingGuard {
    fn drop(&mut self) {
        if let Some(path) = &self.path {
            let _ = std::fs::remove_dir_all(path);
        }
    }
}

async fn settings_save(
    State(state): State<AppState>,
    method: Method,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
    mut multipart: Multipart,
) -> Response {
    if internal_marker(&query) != Some("settings") {
        return plain_error(StatusCode::NOT_FOUND, "页面不存在", false);
    }
    if method != Method::POST {
        return plain_error(StatusCode::METHOD_NOT_ALLOWED, "Method Not Allowed", false);
    }
    let Some(runtime) = state.runtime.clone() else {
        return plain_error(StatusCode::NOT_FOUND, "页面不存在", false);
    };
    let Some((session_token, session_ms)) = settings_session_state(&runtime, &headers) else {
        return settings_session_ended_page(
            &state,
            &format!(
                "设置会话已过期，本次保存未执行；请重新运行 mirador settings-link {} 生成新链接。",
                runtime.instance.code
            ),
        )
        .await;
    };
    let original_link_path = runtime.instance.link_path();
    let _save_guard = runtime.save_lock.lock().await;
    let mut form: HashMap<String, String> = HashMap::new();
    let mut cert_upload: Option<Vec<u8>> = None;
    let mut key_upload: Option<Vec<u8>> = None;
    let mut formatter_uploads: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    loop {
        let field = match multipart.next_field().await {
            Ok(Some(field)) => field,
            Ok(None) => break,
            Err(_) => {
                return error_page(&state, StatusCode::BAD_REQUEST, "表单格式不正确", false).await;
            }
        };
        let Some(name) = field.name().map(str::to_string) else {
            continue;
        };
        if name == "tls_cert_file" || name == "tls_key_file" {
            let filename = field.file_name().map(str::to_string);
            let bytes = match field.bytes().await {
                Ok(bytes) => bytes,
                Err(_) => {
                    return error_page(&state, StatusCode::BAD_REQUEST, "无法读取上传文件", false)
                        .await;
                }
            };
            if filename.as_deref().is_some_and(|value| !value.is_empty()) && !bytes.is_empty() {
                if bytes.len() > 1024 * 1024 {
                    return error_page(
                        &state,
                        StatusCode::PAYLOAD_TOO_LARGE,
                        "TLS 文件不能超过 1 MB",
                        false,
                    )
                    .await;
                }
                if name == "tls_cert_file" {
                    cert_upload = Some(bytes.to_vec());
                } else {
                    key_upload = Some(bytes.to_vec());
                }
            }
        } else if let Some(command) = name.strip_prefix("formatter_file_") {
            if command.is_empty() || !crate::plugin::is_supported_system_tool(command) {
                return error_page(
                    &state,
                    StatusCode::BAD_REQUEST,
                    "不支持的格式化工具上传",
                    false,
                )
                .await;
            }
            let filename = field.file_name().map(str::to_string);
            let bytes = match field.bytes().await {
                Ok(bytes) => bytes,
                Err(_) => {
                    return error_page(&state, StatusCode::BAD_REQUEST, "无法读取上传文件", false)
                        .await;
                }
            };
            if filename.as_deref().is_some_and(|value| !value.is_empty()) && !bytes.is_empty() {
                if bytes.len() > MAX_FORMATTER_UPLOAD_BYTES {
                    return error_page(
                        &state,
                        StatusCode::PAYLOAD_TOO_LARGE,
                        "可执行文件不能超过 256 MB",
                        false,
                    )
                    .await;
                }
                formatter_uploads.insert(command.to_string(), bytes.to_vec());
            }
        } else {
            match field.text().await {
                Ok(text) => {
                    form.insert(name, text);
                }
                Err(_) => {
                    return error_page(&state, StatusCode::BAD_REQUEST, "表单格式不正确", false)
                        .await;
                }
            }
        }
    }
    let token = form.get("csrf").map(String::as_str).unwrap_or("");
    if token != runtime.csrf {
        return error_page(
            &state,
            StatusCode::FORBIDDEN,
            "设置请求已失效，请刷新设置页后重试",
            false,
        )
        .await;
    }
    if let Some(origin) = headers
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok())
    {
        let host = headers
            .get(header::HOST)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("");
        if !origin_matches_host(origin, host) {
            return error_page(&state, StatusCode::FORBIDDEN, "不允许的跨站提交", false).await;
        }
    }
    let mut stored = match settings_from_form(&form) {
        Ok(stored) => stored,
        Err(message) => {
            return render_settings_page(
                &state,
                &runtime,
                session_ms,
                None,
                Some(&form),
                None,
                None,
                Some(&message),
                StatusCode::BAD_REQUEST,
            )
            .await;
        }
    };
    if let Err(message) = validate_listen_preflight(&state, &stored).await {
        return render_settings_page(
            &state,
            &runtime,
            session_ms,
            None,
            Some(&form),
            None,
            None,
            Some(&message),
            StatusCode::BAD_REQUEST,
        )
        .await;
    }
    let mut staging_guard = ProfileStagingGuard { path: None };
    let mut new_profile: Option<(instance::InstanceLocation, PathBuf)> = None;
    let save_location = match runtime.instance.profile_location() {
        Some(location) => location,
        None => {
            let raw_name = form
                .get("profile_name")
                .map(|value| value.trim())
                .unwrap_or("");
            if raw_name.is_empty() {
                return render_settings_page(
                    &state,
                    &runtime,
                    session_ms,
                    None,
                    Some(&form),
                    None,
                    Some("请填写 profile 名称"),
                    None,
                    StatusCode::BAD_REQUEST,
                )
                .await;
            }
            let final_location =
                match instance::location_for_new_profile(&runtime.instance.base_dir, raw_name) {
                    Ok(location) => location,
                    Err(error) => {
                        return render_settings_page(
                            &state,
                            &runtime,
                            session_ms,
                            None,
                            Some(&form),
                            None,
                            Some(&format!("profile 名称无效：{error}")),
                            None,
                            StatusCode::BAD_REQUEST,
                        )
                        .await;
                    }
                };
            if final_location.config_dir.exists() {
                return render_settings_page(
                    &state,
                    &runtime,
                    session_ms,
                    None,
                    Some(&form),
                    None,
                    Some(&format!(
                        "profile 已存在：{}，请换一个名称",
                        final_location.display_name()
                    )),
                    None,
                    StatusCode::CONFLICT,
                )
                .await;
            }
            let staging = match instance::create_profile_staging(
                &runtime.instance.base_dir,
                &final_location.config_id,
            ) {
                Ok(path) => path,
                Err(error) => {
                    return render_settings_page(
                        &state,
                        &runtime,
                        session_ms,
                        None,
                        Some(&form),
                        None,
                        None,
                        Some(&format!("创建 profile 暂存目录失败：{error}")),
                        StatusCode::INTERNAL_SERVER_ERROR,
                    )
                    .await;
                }
            };
            staging_guard.path = Some(staging.clone());
            let staging_location = instance::InstanceLocation {
                config_dir: staging.clone(),
                ..final_location.clone()
            };
            new_profile = Some((final_location, staging));
            staging_location
        }
    };
    let security_level = match form.get("security_level") {
        Some(value) => match value.parse::<u8>() {
            Ok(level) if level <= 3 => level,
            _ => {
                return render_settings_page(
                    &state,
                    &runtime,
                    session_ms,
                    None,
                    Some(&form),
                    None,
                    None,
                    Some("安全级别必须是 0–3 的整数"),
                    StatusCode::BAD_REQUEST,
                )
                .await;
            }
        },
        None => runtime.snapshot.lock().unwrap().security_level,
    };
    let trusted = form_checkbox(&form, "trusted");
    let formatter_paths_update = if form_checkbox(&form, "format_paths_form") {
        match formatter_paths_from_form(&form) {
            Ok(paths) => Some(paths),
            Err(message) => {
                return render_settings_page(
                    &state,
                    &runtime,
                    session_ms,
                    None,
                    Some(&form),
                    None,
                    None,
                    Some(&message),
                    StatusCode::BAD_REQUEST,
                )
                .await;
            }
        }
    } else {
        None
    };
    let plugins_form = form_checkbox(&form, "plugins_form");
    // Validate and stage the shared plugins.toml before any durable write.
    // The prepared update holds the file lock until commit, so another
    // instance cannot save between the revision check and this save.
    let mut prepared_plugins =
        if plugins_form || formatter_paths_update.is_some() || !formatter_uploads.is_empty() {
            let base_dir = runtime.instance.base_dir.clone();
            let prepared = crate::plugin::prepare_plugin_config_update(
                form.get("plugins_revision").map(String::as_str),
                |plugin_config| {
                    if plugins_form {
                        for record in &state.plugins.records {
                            if record.descriptor.kind == crate::plugin::PluginKind::Core {
                                continue;
                            }
                            let field = format!("plugin:{}", record.descriptor.id);
                            if form_checkbox(&form, &field) {
                                plugin_config.overrides.remove(&record.descriptor.id);
                            } else {
                                plugin_config
                                    .overrides
                                    .insert(record.descriptor.id.clone(), false);
                            }
                        }
                    }
                    if let Some(paths) = formatter_paths_update.clone() {
                        plugin_config.formatter_paths = paths;
                    }
                    for (command, bytes) in &formatter_uploads {
                        let path = save_uploaded_tool(&base_dir, command, bytes)?;
                        plugin_config
                            .formatter_paths
                            .insert(command.clone(), path.to_string_lossy().to_string());
                    }
                    Ok(())
                },
            );
            match prepared {
                Ok(prepared) => Some(prepared),
                Err(error) => {
                    let status = if error.contains("已被其他实例修改") {
                        StatusCode::CONFLICT
                    } else {
                        StatusCode::INTERNAL_SERVER_ERROR
                    };
                    return render_settings_page(
                        &state,
                        &runtime,
                        session_ms,
                        None,
                        Some(&form),
                        None,
                        None,
                        Some(&format!("保存插件配置失败：{error}")),
                        status,
                    )
                    .await;
                }
            }
        } else {
            None
        };
    let current_tls = {
        let snapshot = runtime.snapshot.lock().unwrap();
        (
            snapshot.effective.tls_cert.clone(),
            snapshot.effective.tls_key.clone(),
        )
    };
    match resolve_tls_settings(
        &form,
        cert_upload.as_deref(),
        key_upload.as_deref(),
        &current_tls,
        &save_location.tls_dir(),
    ) {
        Ok((cert, key)) => {
            if cert.is_none() && key.is_none() {
                remove_managed_tls_files(&save_location.tls_dir());
            }
            stored.tls_cert = cert;
            stored.tls_key = key;
        }
        Err(message) => {
            drop(prepared_plugins.take());
            return render_settings_page(
                &state,
                &runtime,
                session_ms,
                None,
                Some(&form),
                None,
                None,
                Some(&message),
                StatusCode::BAD_REQUEST,
            )
            .await;
        }
    }
    if let Some((final_location, staging)) = &new_profile {
        for path in [&mut stored.tls_cert, &mut stored.tls_key] {
            if let Some(raw) = path.as_deref()
                && let Ok(relative) = Path::new(raw).strip_prefix(staging)
            {
                *path = Some(
                    final_location
                        .config_dir
                        .join(relative)
                        .to_string_lossy()
                        .to_string(),
                );
            }
        }
    }
    stored.root = Some(state.root.to_string_lossy().to_string());
    if let Err(error) = settings::save_stored_to(&save_location.settings_path(), &stored) {
        drop(prepared_plugins.take());
        return render_settings_page(
            &state,
            &runtime,
            session_ms,
            None,
            Some(&form),
            None,
            None,
            Some(&format!("保存设置失败：{error}")),
            StatusCode::INTERNAL_SERVER_ERROR,
        )
        .await;
    }
    if let Err(error) = crate::trust::persist_values(&state.root, trusted, security_level) {
        eprintln!("warning: could not persist trust values: {error}");
    }
    if let Some(prepared) = prepared_plugins.take()
        && let Err(error) = prepared.commit()
    {
        let status = if error.contains("已被其他实例修改") {
            StatusCode::CONFLICT
        } else {
            StatusCode::INTERNAL_SERVER_ERROR
        };
        return render_settings_page(
            &state,
            &runtime,
            session_ms,
            None,
            Some(&form),
            None,
            None,
            Some(&format!("保存插件配置失败：{error}")),
            status,
        )
        .await;
    }
    if let Some((final_location, staging)) = new_profile.take() {
        if let Err(error) =
            instance::commit_new_profile(&runtime.instance.base_dir, &final_location, &staging)
        {
            let message = error.to_string();
            if message.contains("profile 已存在") {
                return render_settings_page(
                    &state,
                    &runtime,
                    session_ms,
                    None,
                    Some(&form),
                    None,
                    Some(&message),
                    None,
                    StatusCode::CONFLICT,
                )
                .await;
            }
            return render_settings_page(
                &state,
                &runtime,
                session_ms,
                None,
                Some(&form),
                None,
                None,
                Some(&format!("保存 profile 失败：{message}")),
                StatusCode::INTERNAL_SERVER_ERROR,
            )
            .await;
        }
        staging_guard.path = None;
        runtime.instance.set_profile_location(final_location);
        if let Err(error) =
            settings_link::move_link(&original_link_path, &runtime.instance.link_path())
        {
            eprintln!("warning: could not move settings link after profile promotion: {error}");
        }
        if let Err(error) = instance::update_runtime_profile(
            &runtime.instance.base_dir,
            &runtime.instance.code,
            runtime.instance.profile_location().as_ref(),
        ) {
            eprintln!("warning: could not update runtime profile record: {error}");
        }
    }
    runtime.instance.clear_cli_overrides();
    let _ =
        instance::clear_runtime_cli_overrides(&runtime.instance.base_dir, &runtime.instance.code);
    if form.get("action").map(String::as_str) == Some("save") {
        let current = {
            let snapshot = runtime.snapshot.lock().unwrap();
            snapshot.effective.clone()
        };
        let new_effective = EffectiveSettings {
            host: stored.host.clone().unwrap_or_else(|| current.host.clone()),
            port: stored.port.unwrap_or(current.port),
            port_tries: stored.port_tries.unwrap_or(current.port_tries),
            html_port: stored.html_port,
            settings_port: stored.settings_port,
            root: state.root.clone(),
            safe: stored.safe.unwrap_or(current.safe),
            max_preview: stored
                .max_preview
                .clone()
                .unwrap_or_else(|| current.max_preview.clone()),
            export_max_bytes: stored
                .export_max_bytes
                .clone()
                .unwrap_or_else(|| current.export_max_bytes.clone()),
            export_max_pages: stored.export_max_pages.unwrap_or(current.export_max_pages),
            export_max_depth: stored.export_max_depth.unwrap_or(current.export_max_depth),
            no_search: stored.no_search.unwrap_or(current.no_search),
            tls_cert: stored.tls_cert.as_ref().map(PathBuf::from),
            tls_key: stored.tls_key.as_ref().map(PathBuf::from),
            verbose: stored.verbose.unwrap_or(current.verbose),
        };
        {
            let mut snapshot = runtime.snapshot.lock().unwrap();
            snapshot.effective = new_effective;
            snapshot.trusted = trusted;
            snapshot.security_level = security_level;
        }
        if let Some(session) = runtime
            .settings_sessions
            .lock()
            .unwrap()
            .get_mut(&session_token)
        {
            session.flash = Some(SettingsFlash::Saved);
        }
        return redirect_see_other("/settings?__mirador=settings");
    }
    if let Err(error) = instance::request_restart(
        &runtime.instance.base_dir,
        &runtime.instance.code,
        runtime.instance.profile_name().as_deref(),
    ) {
        return render_settings_page(
            &state,
            &runtime,
            session_ms,
            None,
            Some(&form),
            None,
            None,
            Some(&format!("请求重启服务失败：{error}")),
            StatusCode::INTERNAL_SERVER_ERROR,
        )
        .await;
    }
    let current_link_path = runtime.instance.link_path();
    if let Err(error) = settings_link::revoke(&original_link_path) {
        eprintln!("warning: could not revoke settings link: {error}");
    }
    if current_link_path != original_link_path
        && let Err(error) = settings_link::revoke(&current_link_path)
    {
        eprintln!("warning: could not revoke settings link: {error}");
    }
    runtime.settings_sessions.lock().unwrap().clear();
    let restart = runtime.restart.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(250));
        restart.notify_one();
    });
    redirect_see_other("/settings?__mirador=settings")
}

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

fn nav_root_name(root: &Path) -> String {
    root.file_name()
        .and_then(OsStr::to_str)
        .filter(|name| !name.is_empty())
        .unwrap_or("docs")
        .to_string()
}

fn nav_rel_path(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

/// Split an internal nav path into safe components. `dir` rejects hidden and
/// skipped directories; `active` allows a hidden last segment (e.g. `.env`).
fn nav_path_parts(raw: &str, allow_hidden: bool) -> Option<Vec<String>> {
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
    safe: bool,
    partial: &mut bool,
) -> std::io::Result<Vec<NavNode>> {
    let entries = read_nav_entries(root, dir, safe, partial)?;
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
                    safe,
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
                children,
            });
        } else {
            nodes.push(NavNode {
                name: entry.name,
                href: Some(format!("/{}", encode_path(&entry.rel))),
                path: entry.rel,
                kind: "file",
                file_kind: Some(nav_file_kind(&entry.path)),
                children: None,
            });
        }
    }
    Ok(nodes)
}

fn nav_payload(root: &Path, safe: bool, active: Option<&str>) -> std::io::Result<NavPayload> {
    let spine = active.and_then(nav_active_spine).unwrap_or_default();
    let mut partial = false;
    let tree = nav_children(root, root, 0, NAV_PRELOAD_DEPTH, &spine, safe, &mut partial)?;
    Ok(NavPayload {
        root: nav_root_name(root),
        partial,
        tree,
    })
}

fn nav_dir_payload(root: &Path, raw: &str, safe: bool) -> Result<NavDirPayload, StatusCode> {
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
        safe,
        &mut partial,
    )
    .map_err(|error| {
        eprintln!("nav: 无法读取目录 {}: {error}", canonical.display());
        StatusCode::INTERNAL_SERVER_ERROR
    })?;
    Ok(NavDirPayload {
        root: nav_root_name(root),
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

async fn nav(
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
    let safe = state.safe;
    let dir = query.get("dir").cloned();
    let active = query.get("active").cloned();

    if let Some(dir) = dir {
        return match tokio::task::spawn_blocking(move || nav_dir_payload(&root, &dir, safe)).await {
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

    match tokio::task::spawn_blocking(move || nav_payload(&root, safe, active.as_deref())).await {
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

#[derive(Default)]
struct SearchResults {
    groups: Vec<SearchGroup>,
    files: usize,
    hits: usize,
    more: bool,
    next_cursor: usize,
    scanned: usize,
}

/// Search scans in bounded batches: a large work tree must never block the
/// request until every file has been read. The walker is deterministic, so a
/// cursor can resume from the next entry without re-reading skipped files.
const SEARCH_SCAN_FILE_LIMIT: usize = 2000;
const SEARCH_SCAN_TIME_LIMIT: Duration = Duration::from_millis(1200);
const SEARCH_MAX_GROUPS: usize = 40;
const SEARCH_MAX_HITS: usize = 200;
const SEARCH_HITS_PER_FILE: usize = 5;
const SEARCH_CURSOR_STRIDE: usize = 10_000_000;
const SEARCH_MAX_CURSOR: usize = 2 * SEARCH_CURSOR_STRIDE;

struct SearchGroup {
    path: String,
    kind: SearchKind,
    name_hit: bool,
    in_scope: bool,
    hits: Vec<SearchHit>,
}

struct SearchHit {
    line: usize,
    text: String,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum SearchKind {
    Doc,
    Text,
    File,
}

impl SearchKind {
    fn label(self) -> &'static str {
        match self {
            SearchKind::Doc => "文档",
            SearchKind::Text => "源码",
            SearchKind::File => "文件",
        }
    }

    fn icon(self) -> &'static str {
        match self {
            SearchKind::Doc => icon("file"),
            SearchKind::Text => icon("code"),
            SearchKind::File => icon("file"),
        }
    }

    fn rank(self) -> u8 {
        match self {
            SearchKind::Doc => 0,
            SearchKind::Text => 1,
            SearchKind::File => 2,
        }
    }
}

fn search_scope_input(dir: Option<&str>) -> String {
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
        "<form class=\"search-page-form\" action=\"/search\" method=\"get\" role=\"search\">\
         <input type=\"hidden\" name=\"__mirador\" value=\"search\">{}\
         <input type=\"search\" name=\"q\" value=\"{}\" placeholder=\"{placeholder}\" \
         aria-label=\"{placeholder}\" autocomplete=\"off\">\
         <button class=\"action primary\" type=\"submit\">{}<span>搜索</span></button></form>",
        search_scope_input(dir),
        escape_html(q),
        icon("search")
    )
}

fn render_search(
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
    let head = PageHead::new("search-head", crumbs, format!("搜索 “{q}”"))
        .meta(PageMeta::with_icon(
            "folder",
            format!("{} 个文件", results.files),
        ))
        .meta(PageMeta::with_icon(
            "format_list_bulleted",
            format!("{} 条结果", results.hits),
        ))
        .aside(form);
    let mut body = format!(
        "<div class=\"content-card\">{}<div class=\"page-body\">",
        head.render()
    );
    if results.groups.is_empty() {
        if results.more {
            body.push_str(&format!(
                "<div class=\"empty-state\">{}<div>已扫描前 {} 个文件，暂未找到；可以继续搜索或换更短的关键词。</div></div>",
                icon("search"),
                results.scanned
            ));
        } else {
            body.push_str(&format!(
                "<div class=\"empty-state\">{}<div>没有找到相关内容。试试更短的关键词。</div></div>",
                icon("search")
            ));
        }
    } else {
        for group in &results.groups {
            let count = group.hits.len() + usize::from(group.name_hit);
            body.push_str(&format!(
                "<section class=\"result-group\"><a class=\"result-head\" href=\"/{}\" aria-label=\"打开 {}\">\
                 <span class=\"path\">{}<span>{}</span></span>\
                 <span class=\"badge badge-{}\">{}</span>\
                 <span class=\"badge\">{} 条结果</span></a>",
                escape_html(&encode_path(&group.path)),
                escape_html(&group.path),
                group.kind.icon(),
                escape_html(&group.path),
                match group.kind {
                    SearchKind::Doc => "doc",
                    SearchKind::Text => "text",
                    SearchKind::File => "file",
                },
                group.kind.label(),
                count
            ));
            for hit in &group.hits {
                let href = match group.kind {
                    SearchKind::Doc => {
                        format!("/{}#L{}", encode_path(&group.path), hit.line)
                    }
                    SearchKind::Text if html_plugin::is_html_rel(&group.path) => {
                        format!("/{}?raw=1#L{}", encode_path(&group.path), hit.line)
                    }
                    SearchKind::Text => {
                        format!("/{}#L{}", encode_path(&group.path), hit.line)
                    }
                    SearchKind::File => format!("/{}", encode_path(&group.path)),
                };
                let href = escape_html(&href);
                body.push_str(&format!(
                    "<a class=\"hit\" href=\"{href}\" aria-label=\"打开 {} 第 {} 行\">\
                     <div class=\"hit-top\"><span>第 {} 行</span></div>\
                     <p class=\"hit-snippet\">{}</p></a>",
                    escape_html(&group.path),
                    hit.line,
                    hit.line,
                    escape_html(&hit.text)
                ));
            }
            body.push_str("</section>");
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
        body.push_str(&format!(
            "<div class=\"search-more-wrap\"><p class=\"search-note\">已扫描前 {} 个文件，当前显示这一批结果。</p>\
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

#[allow(clippy::too_many_arguments)]
fn search_files(
    root: &Path,
    needle: &str,
    max_preview: u64,
    safe: bool,
    scope_raw: Option<&str>,
    cursor: usize,
    content_search: bool,
) -> SearchResults {
    let needle = needle.to_lowercase();
    let started = Instant::now();
    let scope_rel = scope_raw.and_then(|raw| search_scope_rel(root, raw));
    let scope_dir = scope_rel.as_ref().map(|rel| root.join(rel));
    let has_scope = scope_dir.is_some();
    let (mut phase, mut local) = decode_search_cursor(cursor, has_scope);
    let mut groups: Vec<SearchGroup> = Vec::new();
    let mut total_hits = 0usize;
    let mut scanned = 0usize;
    let mut consumed = local;
    let mut stopped_early = false;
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
            if scanned >= SEARCH_SCAN_FILE_LIMIT || started.elapsed() >= SEARCH_SCAN_TIME_LIMIT {
                stopped_early = true;
                exhausted = false;
                break;
            }
            consumed = index + 1;
            if !entry.file_type().is_file() {
                continue;
            }
            if safe && !allowed_in_safe_mode(entry.path()) {
                continue;
            }
            scanned += 1;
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
            let name_hit = rel.to_lowercase().contains(&needle);
            let mut hits = Vec::new();
            if text_candidate
                && (max_preview == 0
                    || entry
                        .metadata()
                        .map(|meta| meta.len() <= max_preview)
                        .unwrap_or(false))
            {
                let Ok(bytes) = std::fs::read(entry.path()) else {
                    continue;
                };
                let Some(decoded) = encoding::decode(&bytes, true) else {
                    continue;
                };
                for (index, line) in decoded.text.lines().enumerate() {
                    if line.to_lowercase().contains(&needle) {
                        let snippet: String = line.trim().chars().take(240).collect();
                        hits.push(SearchHit {
                            line: index + 1,
                            text: snippet,
                        });
                        total_hits += 1;
                        if hits.len() >= SEARCH_HITS_PER_FILE || total_hits >= SEARCH_MAX_HITS {
                            break;
                        }
                    }
                }
            }
            if name_hit || !hits.is_empty() {
                groups.push(SearchGroup {
                    path: rel,
                    kind,
                    name_hit,
                    in_scope: phase == 0,
                    hits,
                });
                if groups.len() >= SEARCH_MAX_GROUPS || total_hits >= SEARCH_MAX_HITS {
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
            .then_with(|| b.name_hit.cmp(&a.name_hit))
            .then_with(|| a.kind.rank().cmp(&b.kind.rank()))
            .then_with(|| a.path.to_lowercase().cmp(&b.path.to_lowercase()))
    });
    let files = groups.len();
    let name_hits = groups.iter().filter(|group| group.name_hit).count();
    SearchResults {
        groups,
        files,
        hits: total_hits + name_hits,
        more: stopped_early,
        next_cursor,
        scanned,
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
async fn source_page(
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
    let format_attr = format_provider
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
            for candidate in &format_providers {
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
        })
        .unwrap_or_default();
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

async fn render_page(state: &AppState, path: &Path, rel: &str, is_head: bool) -> Response {
    let metadata = match tokio::fs::metadata(path).await {
        Ok(meta) => meta,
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
    let mtime = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
    let size = metadata.len();
    let cached = {
        let cache = state.cache.lock().unwrap();
        cache
            .get(path)
            .filter(|entry| entry.mtime == mtime && entry.size == size && entry.rel == rel)
            .map(|entry| {
                (
                    entry.html.clone(),
                    entry.encoding.clone(),
                    entry.charset.clone(),
                    entry.lines,
                )
            })
    };
    let (rendered, encoding_label, charset, line_count) = if let Some(cached) = cached {
        cached
    } else {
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
        let Some(decoded) = encoding::decode(&bytes, true) else {
            let info = FileInfo {
                kind: Kind::Binary,
                mime: "application/octet-stream".to_string(),
            };
            return serve_file(state, path, &info, size, true, is_head).await;
        };
        let encoding_label = decoded.label();
        let charset = decoded.detected.charset().to_string();
        // Same counting rule as the source page so both views agree.
        let line_count = decoded.text.split('\n').count();
        let html = render_markdown_with_sourcepos(&decoded.text, rel);
        let mut cache = state.cache.lock().unwrap();
        if cache.len() > 128 {
            cache.clear();
        }
        cache.insert(
            path.to_path_buf(),
            CacheEntry {
                mtime,
                size,
                rel: rel.to_string(),
                encoding: encoding_label.clone(),
                charset: charset.clone(),
                lines: line_count,
                html: html.clone(),
            },
        );
        (html, encoding_label, charset, line_count)
    };

    let name = path
        .file_name()
        .and_then(OsStr::to_str)
        .unwrap_or("Markdown");
    let encoded = encode_path(rel);
    let crumbs = page_crumbs(state, rel, PageKind::Doc);
    let lower_name = name.to_ascii_lowercase();
    let export_stem = if lower_name.ends_with(".markdown") {
        &name[..name.len() - ".markdown".len()]
    } else if lower_name.ends_with(".md") {
        &name[..name.len() - ".md".len()]
    } else {
        name
    };
    let offline_open_token = if state.trust.trusted || state.safe {
        None
    } else {
        Some(state.store_token(rel))
    };
    let mut html_action = PageAction::button("export-html", "导出 HTML", "file-code")
        .class("export-action")
        .aria("导出 HTML")
        .data("export-max-bytes", state.export_max_bytes.to_string())
        .data("export-max-pages", state.export_max_pages.to_string())
        .data("export-max-depth", state.export_max_depth.to_string())
        .data(
            "export-follow-links",
            if state.trust.trusted && !state.safe {
                "1"
            } else {
                "0"
            },
        )
        .data(
            "export-offline-url",
            format!("/{encoded}?__mirador=offline"),
        );
    if let Some(token) = offline_open_token {
        html_action = html_action.data("export-offline-open", token);
    }
    if state.safe {
        html_action = html_action.data("export-offline-disabled", "1");
    }
    let head = PageHead::new("doc-head", &crumbs, name)
        .meta(PageMeta::with_icon("description", "Markdown").class("doc-kind"))
        .meta(PageMeta::with_icon("database", format_size(size)))
        .meta(
            PageMeta::with_icon("translate", encoding_label.clone())
                .class("doc-encoding")
                .title(format!("检测编码：{encoding_label}")),
        )
        .meta(PageMeta::with_icon(
            "format_list_numbered",
            format!("{line_count} 行"),
        ))
        .meta(PageMeta::with_icon("schedule", format_mtime(mtime)))
        .action(PageAction::button("find-open", "搜索", "search").aria("在文件中搜索"))
        .action(
            PageAction::button("copy-file", "复制", "copy")
                .aria("复制全文")
                .data("charset", charset.clone()),
        )
        .action(PageAction::link(
            format!("/{encoded}?download=1"),
            "下载",
            "download",
        ))
        .action(PageAction::link(
            format!("/{encoded}?raw=1"),
            "源码",
            "code",
        ))
        .action(
            PageAction::button("export-png", "导出图片", "image")
                .class("export-action")
                .aria("导出图片")
                .data("export-name", export_stem),
        )
        .action(
            PageAction::button("export-pdf", "导出 PDF", "print")
                .class("export-action")
                .aria("导出 PDF"),
        )
        .action(html_action)
        .topbar_title()
        .island()
        .file_tools();
    let island_head = head.render_island_head();
    let gap_crumb = head.render_gap_crumb();
    let body = format!(
        "<article class=\"content-card doc-card\">{island_head}\
         <div class=\"toc-inline\" id=\"toc-slot\"><details class=\"toc\"><summary>本页目录</summary><nav class=\"toc-list\" aria-label=\"本页目录\"></nav></details></div>\
         <div class=\"doc-prose\"><article class=\"markdown-body\">{rendered}</article></div></article>",
        island_head = island_head.as_deref().unwrap_or_default(),
        rendered = rendered
    );
    html_page(
        state,
        StatusCode::OK,
        Page {
            title: name.to_string(),
            rel: rel.to_string(),
            query: String::new(),
            kind: PageKind::Doc,
            body,
            topbar_title: Some(name.to_string()),
            gap_crumb,
            island_head,
        },
        is_head,
    )
    .await
}

async fn interstitial_page(state: &AppState, rel: &str, is_head: bool) -> Response {
    let token = state.store_token(rel);
    let encoded = encode_path(rel);
    let cancel = match rel.rfind('/') {
        Some(index) => format!("/{}/", encode_path(&rel[..index])),
        None => "/".to_string(),
    };
    let body = format!(
        "<div class=\"content-card\"><div class=\"trust-panel\"><div class=\"trust-icon\">{lock}</div>\
         <h1>此目录尚未受信任</h1><p>这个 Markdown 文件所在的目录尚未受信任。仍要打开吗？</p>\
         <p class=\"trust-path\">{rel}</p><div class=\"trust-actions\">\
         <a class=\"action\" href=\"{cancel}\">取消</a>\
         <a class=\"action primary\" href=\"/{encoded}?open={token}\">仍要打开</a></div></div></div>",
        lock = icon("lock"),
        rel = escape_html(rel)
    );
    html_page(
        state,
        StatusCode::OK,
        Page {
            title: "此目录尚未受信任".to_string(),
            rel: rel.to_string(),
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

fn source_language_label(path: &Path, info: &FileInfo) -> String {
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
        "xml" | "html" | "htm" | "xhtml" | "xht" => "xml",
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

async fn serve_file(
    state: &AppState,
    path: &Path,
    info: &FileInfo,
    size: u64,
    attachment: bool,
    is_head: bool,
) -> Response {
    let extra: &[(&'static str, &'static str)] = if info.mime == "image/svg+xml" {
        &[("Content-Security-Policy", SVG_SANDBOX_CSP)]
    } else {
        &[]
    };
    let charset = streaming_charset(path, info, size).await;
    let content_type = content_type_with_charset(info, charset);
    stream_file(state, path, &content_type, size, attachment, extra, is_head).await
}

async fn serve_raw(
    state: &AppState,
    path: &Path,
    info: &FileInfo,
    size: u64,
    is_head: bool,
) -> Response {
    let mime = raw_mime(path, info);
    let charset = streaming_charset(path, info, size).await;
    let content_type = apply_charset(&mime, charset);
    stream_file(state, path, &content_type, size, false, &[], is_head).await
}

/// Source preview is unavailable (plugin disabled or safe mode): never inline
/// HTML/XHTML raw bytes on the main origin, return inert text instead.
async fn serve_plain_fallback(
    state: &AppState,
    path: &Path,
    info: &FileInfo,
    size: u64,
    is_head: bool,
) -> Response {
    let charset = streaming_charset(path, info, size).await;
    let content_type = apply_charset("text/plain", charset);
    stream_file(state, path, &content_type, size, false, &[], is_head).await
}

async fn streaming_charset(path: &Path, info: &FileInfo, size: u64) -> Option<&'static str> {
    if !matches!(info.kind, Kind::Text | Kind::Markdown) {
        return None;
    }
    let prefix = read_prefix(path, encoding::DETECT_WINDOW).await?;
    let truncated = (prefix.len() as u64) < size;
    encoding::detect_prefix(&prefix, true, truncated).map(|detected| detected.charset())
}

async fn html_trusted_document(
    state: &AppState,
    path: &Path,
    size: u64,
    is_head: bool,
) -> Response {
    stream_file(state, path, "text/html", size, false, &[], is_head).await
}

async fn stream_file(
    state: &AppState,
    path: &Path,
    content_type: &str,
    size: u64,
    attachment: bool,
    extra: &[(&'static str, &'static str)],
    is_head: bool,
) -> Response {
    let file = match tokio::fs::File::open(path).await {
        Ok(file) => file,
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
    let name = path
        .file_name()
        .and_then(OsStr::to_str)
        .unwrap_or("download");
    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CONTENT_LENGTH, size.to_string())
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff");
    if attachment {
        builder = builder.header(header::CONTENT_DISPOSITION, content_disposition(name));
    }
    for (name, value) in extra {
        builder = builder.header(*name, *value);
    }
    let body = if is_head {
        Body::empty()
    } else {
        Body::from_stream(ReaderStream::new(file))
    };
    builder.body(body).unwrap()
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum PageKind {
    Dir,
    Doc,
    Source,
    Search,
    Other,
}

struct Page {
    title: String,
    rel: String,
    query: String,
    kind: PageKind,
    body: String,
    topbar_title: Option<String>,
    gap_crumb: Option<String>,
    island_head: Option<String>,
}

fn icon(name: &str) -> &'static str {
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

fn root_name(state: &AppState) -> String {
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

fn page_crumbs(state: &AppState, rel: &str, kind: PageKind) -> String {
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
struct PageMeta {
    icon: Option<&'static str>,
    label: String,
    class: Option<&'static str>,
    title: Option<String>,
}

impl PageMeta {
    fn with_icon(icon: &'static str, label: impl Into<String>) -> Self {
        Self {
            icon: Some(icon),
            label: label.into(),
            class: None,
            title: None,
        }
    }

    fn class(mut self, class: &'static str) -> Self {
        self.class = Some(class);
        self
    }

    fn title(mut self, title: impl Into<String>) -> Self {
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
enum PageAction {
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
    fn link(href: impl Into<String>, label: &'static str, icon: &'static str) -> Self {
        Self::Link {
            href: href.into(),
            label,
            icon,
            primary: false,
            aria: None,
        }
    }

    fn button(id: &'static str, label: &'static str, icon: &'static str) -> Self {
        Self::Button {
            id,
            label,
            icon,
            class: None,
            aria: None,
            data: Vec::new(),
        }
    }

    fn aria(mut self, aria: &'static str) -> Self {
        match &mut self {
            Self::Link { aria: slot, .. } | Self::Button { aria: slot, .. } => {
                *slot = Some(aria);
            }
        }
        self
    }

    fn class(mut self, class: &'static str) -> Self {
        if let Self::Button { class: slot, .. } = &mut self {
            *slot = Some(class);
        }
        self
    }

    fn data(mut self, name: &'static str, value: impl Into<String>) -> Self {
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
fn gap_crumb_html(crumbs: &str) -> Option<String> {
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
fn island_head_html(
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
struct PageHead {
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
    fn new(kind: &'static str, crumbs: &str, title: impl Into<String>) -> Self {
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
    fn topbar_title(mut self) -> Self {
        self.title_in_topbar = true;
        self
    }

    /// Move the metadata and actions into the sticky row at the top of the
    /// main island. The breadcrumb is rendered by [`render_gap_crumb`].
    fn island(mut self) -> Self {
        self.island_layout = true;
        self
    }

    /// Enable the in-file search panel and the copy-full-text action.
    fn file_tools(mut self) -> Self {
        self.file_tools = true;
        self
    }

    /// Keep copy/full-file tools but omit the in-file find panel.
    fn no_find(mut self) -> Self {
        self.find_panel = false;
        self
    }

    fn render_island_head(&self) -> Option<String> {
        if !self.island_layout {
            return None;
        }
        island_head_html(&self.actions, &self.meta, self.file_tools, self.find_panel)
    }

    fn render_gap_crumb(&self) -> Option<String> {
        gap_crumb_html(&self.crumbs)
    }

    fn subtitle(mut self, text: impl Into<String>) -> Self {
        self.subtitle = Some(text.into());
        self
    }

    fn meta(mut self, meta: PageMeta) -> Self {
        self.meta.push(meta);
        self
    }

    fn action(mut self, action: PageAction) -> Self {
        self.actions.push(action);
        self
    }

    /// Raw markup rendered between the title block and actions (search form).
    fn aside(mut self, html: impl Into<String>) -> Self {
        self.aside = Some(html.into());
        self
    }

    fn render(&self) -> String {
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

async fn html_page(state: &AppState, status: StatusCode, page: Page, is_head: bool) -> Response {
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

async fn error_page(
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

async fn classify(path: &Path) -> FileInfo {
    let ext = path
        .extension()
        .and_then(OsStr::to_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    let name = path.file_name().and_then(OsStr::to_str).unwrap_or("");

    let text_candidate = ext == "md"
        || ext == "markdown"
        || ext == "html"
        || ext == "htm"
        || is_text_ext(&ext)
        || is_text_name(name);
    if text_candidate
        && let Some(prefix) = read_prefix(path, 512).await
        && encoding::is_unsupported_utf32(&prefix)
    {
        return FileInfo {
            kind: Kind::Binary,
            mime: "application/octet-stream".to_string(),
        };
    }

    if ext == "md" || ext == "markdown" {
        return FileInfo {
            kind: Kind::Markdown,
            mime: "text/markdown; charset=utf-8".to_string(),
        };
    }
    if ext == "html" || ext == "htm" {
        return FileInfo {
            kind: Kind::Html,
            mime: "text/html".to_string(),
        };
    }
    if IMAGE_EXT.contains(&ext.as_str()) {
        return FileInfo {
            kind: Kind::Binary,
            mime: image_mime(&ext).to_string(),
        };
    }
    if ext == "pdf" {
        return FileInfo {
            kind: Kind::Binary,
            mime: "application/pdf".to_string(),
        };
    }
    if archive::ArchiveKind::detect(path).is_some() {
        return FileInfo {
            kind: Kind::Binary,
            mime: guess_binary_mime(&ext),
        };
    }
    if is_text_ext(&ext) || is_text_name(name) {
        let mime = match ext.as_str() {
            "json" => "application/json",
            "xml" => "application/xml",
            _ => "text/plain",
        };
        return FileInfo {
            kind: Kind::Text,
            mime: format!("{mime}; charset=utf-8"),
        };
    }

    if sniff_text(path, ext.is_empty()).await == Some(true) {
        return FileInfo {
            kind: Kind::Text,
            mime: "text/plain; charset=utf-8".to_string(),
        };
    }
    FileInfo {
        kind: Kind::Binary,
        mime: guess_binary_mime(&ext),
    }
}

async fn read_prefix(path: &Path, limit: usize) -> Option<Vec<u8>> {
    let file = tokio::fs::File::open(path).await.ok()?;
    let mut buffer = Vec::new();
    file.take(limit as u64)
        .read_to_end(&mut buffer)
        .await
        .ok()?;
    Some(buffer)
}

async fn sniff_text(path: &Path, allow_bom: bool) -> Option<bool> {
    let mut file = tokio::fs::File::open(path).await.ok()?;
    let mut buffer = [0u8; 512];
    let read = file.read(&mut buffer).await.ok()?;
    let prefix = &buffer[..read];
    if allow_bom && encoding::is_unsupported_utf32(prefix) {
        return Some(false);
    }
    if allow_bom && encoding::has_utf16_bom(prefix) {
        return Some(true);
    }
    Some(!prefix.contains(&0))
}

fn allowed_in_safe_mode(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(OsStr::to_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    ext == "md"
        || ext == "markdown"
        || ext == "html"
        || ext == "htm"
        || IMAGE_EXT.contains(&ext.as_str())
}

fn is_text_ext(ext: &str) -> bool {
    TEXT_EXT.contains(&ext)
}

fn is_text_name(name: &str) -> bool {
    TEXT_NAMES.contains(&name)
}

fn image_mime(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        _ => "application/octet-stream",
    }
}

fn guess_binary_mime(ext: &str) -> String {
    if ext.is_empty() {
        return "application/octet-stream".to_string();
    }
    if ext.eq_ignore_ascii_case("wasm") {
        return "application/wasm".to_string();
    }
    mime_guess::from_ext(ext)
        .first_raw()
        .unwrap_or("application/octet-stream")
        .to_string()
}

fn content_type_with_charset(info: &FileInfo, charset: Option<&str>) -> String {
    // HTML files keep their own BOM/meta encoding (ADR 0015); never force a
    // charset on trusted raw HTML or its downloads/subresources.
    if info.mime == "text/html" {
        return "text/html".to_string();
    }
    match charset {
        Some(charset) => apply_charset(&info.mime, Some(charset)),
        None => content_type(info),
    }
}

fn apply_charset(mime: &str, charset: Option<&str>) -> String {
    let Some(charset) = charset else {
        return mime.to_string();
    };
    if mime.trim_start().starts_with("text/html") {
        return "text/html".to_string();
    }
    let base = mime.split(';').next().unwrap_or(mime).trim();
    let textual = base.starts_with("text/") || base.contains("json") || base.ends_with("xml");
    if textual {
        format!("{base}; charset={}", charset.to_ascii_lowercase())
    } else {
        mime.to_string()
    }
}

fn content_type(info: &FileInfo) -> String {
    if info.mime.starts_with("text/") {
        if info.mime.contains("charset=") {
            info.mime.clone()
        } else {
            format!("{}; charset=utf-8", info.mime)
        }
    } else {
        info.mime.clone()
    }
}

/// Subresource requests (a stylesheet or a script inside an HTML preview) need
/// the real asset MIME. Navigation requests still get the source page.
fn raw_mime(path: &Path, info: &FileInfo) -> String {
    let ext = path
        .extension()
        .and_then(OsStr::to_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    let mime = match ext.as_str() {
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" | "cjs" => "text/javascript; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "webmanifest" => "application/manifest+json; charset=utf-8",
        "xml" => "application/xml; charset=utf-8",
        "html" | "htm" => "text/html",
        "md" => "text/markdown; charset=utf-8",
        "txt" => "text/plain; charset=utf-8",
        "wasm" => "application/wasm",
        _ => {
            // The static HTML origin is a real file server: prefer the
            // extension MIME (e.g. .xhtml) over `classify`'s generic text MIME.
            // An extensionless file keeps `classify`'s text/binary decision.
            if ext.is_empty() {
                return content_type(info);
            }
            return mime_guess::from_ext(&ext)
                .first_raw()
                .map(str::to_string)
                .unwrap_or_else(|| content_type(info));
        }
    };
    mime.to_string()
}

fn content_disposition(name: &str) -> String {
    let fallback: String = name
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | ' ') {
                ch
            } else {
                '_'
            }
        })
        .collect();
    let fallback = fallback.trim();
    let fallback = if fallback.is_empty() {
        "download"
    } else {
        fallback
    };
    let encoded = utf8_percent_encode(name, NON_ALPHANUMERIC);
    format!("attachment; filename=\"{fallback}\"; filename*=UTF-8''{encoded}")
}

fn join_href(rel_dir: &str, name: &str, is_dir: bool) -> String {
    let encoded_name = encode_segment(name);
    let mut href = if rel_dir.is_empty() {
        format!("/{encoded_name}")
    } else {
        format!("/{}/{}", encode_path(rel_dir), encoded_name)
    };
    if is_dir {
        href.push('/');
    }
    href
}

fn encode_segment(value: &str) -> String {
    utf8_percent_encode(value, PATH_SEGMENT_SET).to_string()
}

fn encode_path(value: &str) -> String {
    value
        .split('/')
        .map(encode_segment)
        .collect::<Vec<_>>()
        .join("/")
}

fn escape_html(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    escape_html_into(&mut out, value);
    out
}

fn escape_html_into(out: &mut String, value: &str) {
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
}

fn csp_header(level: u8, nonce: &str) -> Option<String> {
    if level == 2 {
        return None;
    }
    let (img_extra, style_extra, font_extra) = match level {
        3 => (
            " http://localhost:* http://127.0.0.1:*",
            " http://localhost:* http://127.0.0.1:*",
            " http://localhost:* http://127.0.0.1:*",
        ),
        1 => (" http:", " http:", " http:"),
        _ => ("", "", ""),
    };
    Some(format!(
        "default-src 'none'; img-src 'self' https: data:{img_extra}; \
         media-src 'self' https: data:{img_extra}; script-src 'nonce-{nonce}'; \
         style-src 'self' 'unsafe-inline' https: data:{style_extra}; \
         font-src 'self' https: data:{font_extra}; frame-src 'none'; \
         worker-src 'self'; \
         form-action 'self'; connect-src 'self'; base-uri 'none'; object-src 'none'"
    ))
}

fn random_session_token() -> String {
    let mut bytes = [0u8; 32];
    rand::rng().fill_bytes(&mut bytes);
    let mut out = String::with_capacity(64);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn random_nonce() -> String {
    let mut bytes = [0u8; 16];
    rand::rng().fill_bytes(&mut bytes);
    let mut out = String::with_capacity(32);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn format_mtime(time: SystemTime) -> String {
    let offset = time::UtcOffset::current_local_offset().unwrap_or(time::UtcOffset::UTC);
    let datetime = OffsetDateTime::from(time).to_offset(offset);
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}",
        datetime.year(),
        datetime.month() as u8,
        datetime.day(),
        datetime.hour(),
        datetime.minute()
    )
}

fn format_size(bytes: u64) -> String {
    if bytes == 0 {
        return "0 KB".to_string();
    }
    const KIB: u64 = 1024;
    if bytes < KIB {
        return "<1 KB".to_string();
    }
    const UNITS: [&str; 5] = ["KB", "MB", "GB", "TB", "PB"];
    let mut value = bytes as f64 / KIB as f64;
    let mut unit = 0usize;
    while value >= 1024.0 && unit + 1 < UNITS.len() {
        value /= 1024.0;
        unit += 1;
    }
    let mut rounded = (value * 10.0).round() / 10.0;
    if rounded >= 1024.0 && unit + 1 < UNITS.len() {
        rounded /= 1024.0;
        unit += 1;
        rounded = (rounded * 10.0).round() / 10.0;
    }
    if rounded.fract() == 0.0 {
        format!("{} {}", rounded as u64, UNITS[unit])
    } else {
        format!("{rounded:.1} {}", UNITS[unit])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;
    use axum::http::{HeaderMap, Request};
    use clap::Parser;
    use std::io::Write;
    use tower::ServiceExt;

    fn fixture() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join("a.md"), "# hi\n\nsecond\n").unwrap();
        std::fs::write(root.join("b.txt"), "hello\nworld\n").unwrap();
        std::fs::write(root.join("a b.txt"), "space name\n").unwrap();
        std::fs::write(root.join("img.png"), b"\x89PNG\r\n\x1a\n").unwrap();
        std::fs::write(root.join("bin.dat"), b"abc\0def").unwrap();
        std::fs::write(root.join("code.rs"), "fn main() {}\n").unwrap();
        std::fs::write(
            root.join("page.html"),
            "<!doctype html><html><body><h1>Page</h1><p>HTML 预览</p><link rel=\"stylesheet\" href=\"style.css\"></body></html>\n",
        )
        .unwrap();
        std::fs::write(root.join("style.css"), "body { color: red; }\n").unwrap();
        std::fs::write(
            root.join("evil.svg"),
            "<svg xmlns=\"http://www.w3.org/2000/svg\"><script>document.documentElement.dataset.x=1</script></svg>\n",
        )
        .unwrap();
        std::fs::create_dir(root.join("sub")).unwrap();
        std::fs::write(root.join("sub").join("c.md"), "# c\n").unwrap();
        dir
    }

    #[tokio::test]
    async fn dir_rows_expose_file_names_for_return_navigation() {
        let dir = fixture();
        let app = app(state(dir.path(), false, 1 << 20, 0));
        let (status, _, body) = call(app, Method::GET, "/").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("data-file=\"a.md\""), "{html}");
        assert!(html.contains("data-file=\"a b.txt\""), "{html}");
    }

    #[tokio::test]
    async fn directory_listing_has_sortable_header_and_folder_time() {
        let dir = fixture();
        std::fs::write(dir.path().join("Dockerfile"), "FROM scratch\n").unwrap();
        std::fs::write(dir.path().join("Makefile"), "all:\n").unwrap();
        let app = app(state(dir.path(), false, 1 << 20, 0));
        let (status, _, body) = call(app, Method::GET, "/").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("class=\"dir-head\""), "{html}");
        assert!(html.contains("data-sort=\"name\""), "{html}");
        assert!(html.contains("data-sort=\"size\""), "{html}");
        assert!(html.contains("data-sort=\"time\""), "{html}");
        assert!(!html.contains("aria-sort=\"ascending\""), "{html}");
        assert_eq!(html.matches("aria-sort=\"none\"").count(), 3, "{html}");
        let folder_row = html
            .split("<div class=\"dir-row\"")
            .find(|chunk| chunk.starts_with(" data-kind=\"dir\""))
            .expect("missing directory row");
        let folder_row = folder_row.split("</div>").next().unwrap();
        assert!(folder_row.contains("data-mtime=\""), "{folder_row}");
        assert!(
            folder_row.contains("class=\"meta-size\">—</span>"),
            "{folder_row}"
        );
        assert!(folder_row.contains("class=\"meta-time\">"), "{folder_row}");
        let file_row = html
            .split("<div class=\"dir-row\"")
            .find(|chunk| chunk.starts_with(" data-file=\"a.md\""))
            .expect("missing file row");
        let file_row = file_row.split("</div>").next().unwrap();
        assert!(file_row.contains("data-kind=\"file\""), "{file_row}");
        assert!(file_row.contains("data-size=\""), "{file_row}");
        assert!(file_row.contains("data-mtime=\""), "{file_row}");
        assert!(
            file_row.contains("class=\"file-icon\"><svg")
                && file_row.contains("file-type-icon file-type-icon-markdown"),
            "{file_row}"
        );
        assert!(!file_row.contains("file-icon--"), "{file_row}");
        assert!(folder_row.contains("file-icon folder"), "{folder_row}");
        assert!(!folder_row.contains("file-type-icon"), "{folder_row}");
        for (file, icon_name) in [
            ("code.rs", "rust"),
            ("img.png", "image"),
            ("page.html", "html"),
            ("style.css", "css"),
            ("Dockerfile", "docker"),
            ("Makefile", "makefile"),
        ] {
            let row = html
                .split("<div class=\"dir-row\"")
                .find(|chunk| chunk.starts_with(&format!(" data-file=\"{file}\"")))
                .unwrap_or_else(|| panic!("missing row {file}"));
            let row = row.split("</div>").next().unwrap();
            assert!(
                row.contains(&format!("file-type-icon file-type-icon-{icon_name}")),
                "{file}: {row}"
            );
        }
        let unknown_row = html
            .split("<div class=\"dir-row\"")
            .find(|chunk| chunk.starts_with(" data-file=\"bin.dat\""))
            .expect("missing unknown row");
        let unknown_row = unknown_row.split("</div>").next().unwrap();
        assert!(!unknown_row.contains("file-type-icon"), "{unknown_row}");
        assert!(
            unknown_row.contains("class=\"icon material-symbols-rounded\" data-icon=\"draft\""),
            "{unknown_row}"
        );
        assert!(
            !unknown_row.contains("<svg class=\"icon\""),
            "{unknown_row}"
        );
    }

    #[test]
    fn fetch_kind_handles_legacy_wildcard_accept() {
        let mut headers = HeaderMap::new();
        headers.insert(header::ACCEPT, "*/*".parse().unwrap());
        for file in ["docs.js", "data.json", "style.css", "app.webmanifest"] {
            assert_eq!(
                fetch_kind(&headers, Path::new(file)),
                FetchKind::Subresource,
                "{file}"
            );
        }
        for file in ["note.md", "note.txt", "page.html"] {
            assert_eq!(
                fetch_kind(&headers, Path::new(file)),
                FetchKind::Navigation,
                "{file}"
            );
        }

        headers.insert(
            header::ACCEPT,
            "text/html,application/xhtml+xml".parse().unwrap(),
        );
        assert_eq!(
            fetch_kind(&headers, Path::new("docs.js")),
            FetchKind::Navigation
        );

        // A client that sends no Accept at all keeps the old navigation
        // behavior; only the explicit `*/*` shape is treated as a legacy
        // subresource request.
        let headers = HeaderMap::new();
        assert_eq!(
            fetch_kind(&headers, Path::new("docs.js")),
            FetchKind::Navigation
        );
    }

    #[test]
    fn fetch_kind_prefers_fetch_metadata() {
        let mut headers = HeaderMap::new();
        headers.insert(header::ACCEPT, "*/*".parse().unwrap());
        headers.insert("sec-fetch-dest", "script".parse().unwrap());
        assert_eq!(
            fetch_kind(&headers, Path::new("docs.js")),
            FetchKind::Subresource
        );
        headers.insert("sec-fetch-dest", "document".parse().unwrap());
        assert_eq!(
            fetch_kind(&headers, Path::new("docs.js")),
            FetchKind::Navigation
        );

        let mut headers = HeaderMap::new();
        headers.insert(header::ACCEPT, "text/html".parse().unwrap());
        headers.insert("sec-fetch-mode", "no-cors".parse().unwrap());
        assert_eq!(
            fetch_kind(&headers, Path::new("docs.js")),
            FetchKind::Subresource
        );
        headers.insert("sec-fetch-mode", "navigate".parse().unwrap());
        assert_eq!(
            fetch_kind(&headers, Path::new("docs.js")),
            FetchKind::Navigation
        );
    }

    fn nav_find<'a>(nodes: &'a [serde_json::Value], name: &str) -> &'a serde_json::Value {
        nodes
            .iter()
            .find(|node| node["name"] == name)
            .unwrap_or_else(|| panic!("missing nav node {name}"))
    }

    fn nav_child<'a>(node: &'a serde_json::Value, name: &str) -> &'a serde_json::Value {
        nav_find(node["children"].as_array().unwrap(), name)
    }

    fn write_zip(path: &Path, entries: &[(&str, &[u8])]) {
        let file = std::fs::File::create(path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        for (name, data) in entries {
            writer.start_file(*name, options).unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap();
    }

    fn write_tar_gz(path: &Path, entries: &[(&str, &[u8])]) {
        let file = std::fs::File::create(path).unwrap();
        let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
        let mut builder = tar::Builder::new(encoder);
        for (name, data) in entries {
            let mut header = tar::Header::new_gnu();
            header.set_size(data.len() as u64);
            header.set_mode(0o644);
            header.set_cksum();
            builder.append_data(&mut header, *name, *data).unwrap();
        }
        builder.finish().unwrap();
        let encoder = builder.into_inner().unwrap();
        encoder.finish().unwrap();
    }

    fn write_7z(path: &Path, entries: &[(&str, &[u8])]) {
        let mut writer = sevenz_rust2::ArchiveWriter::create(path).unwrap();
        for (name, data) in entries {
            writer
                .push_archive_entry(
                    sevenz_rust2::ArchiveEntry::new_file(name),
                    Some(std::io::Cursor::new(data.to_vec())),
                )
                .unwrap();
        }
        writer.finish().unwrap();
    }

    fn archive_fixture() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let entries: &[(&str, &[u8])] = &[
            ("docs/a.md", b"# Archive A\n\n![pic](pic.png)\n"),
            ("docs/pic.png", b"\x89PNG\r\n\x1a\n"),
            (
                "docs/page.html",
                b"<!doctype html><html><body><h1>Archive HTML</h1><link rel=\"stylesheet\" href=\"style.css\"></body></html>\n",
            ),
            ("docs/style.css", b"body { color: red; }\n"),
            ("inner.zip", b"PK\x03\x04\x00not a real nested zip"),
        ];
        write_zip(&root.join("sample.zip"), entries);
        write_tar_gz(&root.join("sample.tar.gz"), &[("docs/a.md", b"# Tar A\n")]);
        write_7z(&root.join("sample.7z"), &[("docs/a.md", b"# Seven A\n")]);
        for name in [
            "sample.tar",
            "sample.tar.bz2",
            "sample.tar.xz",
            "high-dict.tar.xz",
            "sample.jar",
            "sample.epub",
            "sample.cbz",
        ] {
            std::fs::copy(
                Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("tests/fixtures/archives/root")
                    .join(name),
                root.join(name),
            )
            .unwrap();
        }
        std::fs::create_dir(root.join("not.zip")).unwrap();
        std::fs::write(root.join("not.zip").join("real.txt"), "real\n").unwrap();
        dir
    }

    fn state(root: &Path, safe: bool, max_preview: u64, level: u8) -> AppState {
        state_with_trust(root, safe, max_preview, level, true)
    }

    fn state_untrusted(root: &Path, safe: bool, max_preview: u64, level: u8) -> AppState {
        state_with_trust(root, safe, max_preview, level, false)
    }

    fn state_with_trust(
        root: &Path,
        safe: bool,
        max_preview: u64,
        level: u8,
        trusted: bool,
    ) -> AppState {
        AppState::new(
            std::fs::canonicalize(root).unwrap(),
            safe,
            false,
            max_preview,
            TrustState::new(trusted, level),
        )
    }

    async fn call(app: Router, method: Method, uri: &str) -> (StatusCode, HeaderMap, Vec<u8>) {
        call_with_headers(app, method, uri, &[]).await
    }

    async fn call_with_headers(
        app: Router,
        method: Method,
        uri: &str,
        headers: &[(&str, &str)],
    ) -> (StatusCode, HeaderMap, Vec<u8>) {
        let mut builder = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let request = builder.body(Body::empty()).unwrap();
        let response = app.oneshot(request).await.unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let body = to_bytes(response.into_body(), 10_000_000)
            .await
            .unwrap()
            .to_vec();
        (status, headers, body)
    }

    #[tokio::test]
    async fn settings_link_reopens_until_replaced_and_lock_clears_session() {
        let dir = fixture();
        let root = std::fs::canonicalize(dir.path()).unwrap();
        let links_dir = tempfile::tempdir().unwrap();
        let first = settings_link::generate_in_dir(links_dir.path()).unwrap();
        let link_path = settings_link::link_path_in(links_dir.path());
        let runtime = Arc::new(RuntimeSettings {
            snapshot: Arc::new(Mutex::new(RuntimeSnapshot {
                effective: crate::settings::EffectiveSettings::from_cli(
                    &Cli::try_parse_from(["mirador"]).unwrap(),
                    &root,
                ),
                trusted: true,
                security_level: 0,
                listening_tls: false,
                default_root: None,
            })),
            csrf: "test-csrf".to_string(),
            settings_sessions: Arc::new(Mutex::new(HashMap::new())),
            restart: Arc::new(tokio::sync::Notify::new()),
            instance: Arc::new(RuntimeContext::new(
                links_dir.path().to_path_buf(),
                root.clone(),
                "abcd2345".to_string(),
                links_dir.path().join("instance.lock"),
                Some(crate::instance::InstanceLocation {
                    config_id: "test".to_string(),
                    config_dir: links_dir.path().to_path_buf(),
                    profile: Some("test".to_string()),
                }),
            )),
            save_lock: Arc::new(tokio::sync::Mutex::new(())),
        });
        let mut state = state(dir.path(), false, 0, 0);
        state.runtime = Some(runtime.clone());
        let main_app = app(state.clone());
        let app = settings_app(state);
        let get = |app: axum::Router, uri: String, cookie: Option<String>| async move {
            let mut builder = Request::builder().method(Method::GET).uri(uri);
            if let Some(cookie) = cookie {
                builder = builder.header(header::COOKIE, cookie);
            }
            let response = app
                .oneshot(builder.body(Body::empty()).unwrap())
                .await
                .unwrap();
            (response.status(), response.headers().clone(), String::new())
        };

        let (status, _, _) = get(
            app.clone(),
            "/settings?__mirador=settings".to_string(),
            None,
        )
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        let main_settings = main_app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/settings?__mirador=settings")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(main_settings.status(), StatusCode::NOT_FOUND);
        let main_lock = main_app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/settings/lock?__mirador=settings")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(main_lock.status(), StatusCode::METHOD_NOT_ALLOWED);

        let link_uri = format!("/settings?__mirador=settings&access={}", first.token);
        let request = Request::builder()
            .method(Method::GET)
            .uri(&link_uri)
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::SEE_OTHER);
        assert_eq!(
            response.headers().get(header::LOCATION).unwrap(),
            "/settings?__mirador=settings"
        );
        assert_eq!(
            response.headers().get(header::REFERRER_POLICY).unwrap(),
            "no-referrer"
        );
        let set_cookie = response
            .headers()
            .get(header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        assert!(set_cookie.contains("HttpOnly"), "{set_cookie}");
        assert!(set_cookie.contains("SameSite=Strict"), "{set_cookie}");
        let cookie = set_cookie.split(';').next().unwrap().to_string();
        assert!(cookie.starts_with("mirador_settings_session_"));
        assert!(link_path.exists());

        let (status, _, _) = get(app.clone(), link_uri.clone(), None).await;
        assert_eq!(status, StatusCode::SEE_OTHER);
        assert!(link_path.exists());

        let request = Request::builder()
            .method(Method::GET)
            .uri("/settings?__mirador=settings")
            .header(header::COOKIE, &cookie)
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = to_bytes(response.into_body(), 10_000_000).await.unwrap();
        let html = String::from_utf8_lossy(&body);
        assert!(html.contains("settings-standalone-card"), "{html}");
        assert!(html.contains("<h1>设置</h1>"), "{html}");
        assert!(html.contains("name=\"csrf\""), "{html}");
        assert!(html.contains("settings.toml"), "{html}");
        assert!(html.contains("data-session-ms=\""), "{html}");
        assert!(html.contains("data-islands=\"settings\""), "{html}");
        assert!(!html.contains("class=\"topbar\""), "{html}");
        assert!(!html.contains("id=\"settings-open\""), "{html}");
        assert!(!html.contains("data-islands=\"appearance"), "{html}");
        let response_headers = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/settings?__mirador=settings")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap()
            .headers()
            .clone();
        assert!(
            response_headers
                .get("content-security-policy")
                .unwrap()
                .to_str()
                .unwrap()
                .contains("frame-ancestors 'none'")
        );
        assert_eq!(response_headers.get("x-frame-options").unwrap(), "DENY");
        let asset = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/_assets/app.css?__mirador=asset")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(asset.status(), StatusCode::OK);
        let main_asset = main_app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/_assets/app.css?__mirador=asset")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(main_asset.status(), StatusCode::OK);

        let (status, _, _) = get(
            app.clone(),
            "/settings?__mirador=settings&ping=1".to_string(),
            Some(cookie.clone()),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let (status, _, _) = get(
            app.clone(),
            "/settings?__mirador=settings&ping=1".to_string(),
            None,
        )
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND);

        tokio::time::sleep(Duration::from_millis(200)).await;
        let request = Request::builder()
            .method(Method::POST)
            .uri("/settings/lock?__mirador=settings")
            .header(header::COOKIE, &cookie)
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert!(response.headers().get(header::SET_COOKIE).is_none());
        let (status, _, _) = get(
            app.clone(),
            "/settings?__mirador=settings".to_string(),
            Some(cookie.clone()),
        )
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND);

        let second = settings_link::generate_in_dir(links_dir.path()).unwrap();
        let exchange = |app: axum::Router, token: String| async move {
            let request = Request::builder()
                .method(Method::GET)
                .uri(format!("/settings?__mirador=settings&access={token}"))
                .body(Body::empty())
                .unwrap();
            let response = app.oneshot(request).await.unwrap();
            (
                response.status(),
                response
                    .headers()
                    .get(header::SET_COOKIE)
                    .and_then(|value| value.to_str().ok())
                    .map(|value| value.split(';').next().unwrap().to_string()),
            )
        };
        let (status, second_cookie) = exchange(app.clone(), second.token).await;
        assert_eq!(status, StatusCode::SEE_OTHER);
        let second_cookie = second_cookie.unwrap();
        let third = settings_link::generate_in_dir(links_dir.path()).unwrap();
        let (status, third_cookie) = exchange(app.clone(), third.token).await;
        assert_eq!(status, StatusCode::SEE_OTHER);
        let third_cookie = third_cookie.unwrap();
        let (status, _, _) = get(
            app.clone(),
            "/settings?__mirador=settings".to_string(),
            Some(second_cookie),
        )
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        let (status, _, _) = get(
            app.clone(),
            "/settings?__mirador=settings".to_string(),
            Some(third_cookie.clone()),
        )
        .await;
        assert_eq!(status, StatusCode::OK);

        {
            let mut sessions = runtime.settings_sessions.lock().unwrap();
            for session in sessions.values_mut() {
                session.expires = Instant::now() - Duration::from_secs(1);
            }
        }
        let (status, _, _) = get(
            app.clone(),
            "/settings?__mirador=settings".to_string(),
            Some(third_cookie),
        )
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND);

        let expired_token = settings_link::generate_in_dir(links_dir.path()).unwrap();
        let record = settings_link::load_active(&link_path).unwrap();
        let expired = settings_link::LinkRecord {
            hash: record.hash,
            expires_unix: settings_link::now_unix().saturating_sub(1),
        };
        std::fs::write(&link_path, toml::to_string(&expired).unwrap()).unwrap();
        let (status, _) = exchange(app.clone(), expired_token.token).await;
        assert_eq!(status, StatusCode::NOT_FOUND);

        let (status, _, _) = get(
            app.clone(),
            "/settings/unlock?__mirador=settings".to_string(),
            None,
        )
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        let (status, _, _) = get(app.clone(), "/settings".to_string(), None).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        let (status, _, _) = get(app.clone(), "/settings/lock".to_string(), None).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn directory_listing_and_redirect() {
        let dir = fixture();
        let app = app(state(dir.path(), false, 0, 0));
        let (status, _, body) = call(app.clone(), Method::GET, "/").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("a.md"));
        assert!(html.contains("sub/"));
        assert!(!html.contains("上级目录"));
        assert!(!html.contains("id=\"toc-nav\""));

        let (_, _, body) = call(app.clone(), Method::GET, "/sub/").await;
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("aria-label=\"面包屑\""), "{html}");
        assert!(html.contains("<a href=\"/\">"), "{html}");
        assert!(!html.contains("上级目录"), "{html}");
        assert!(!html.contains("<h2>目录</h2>"), "{html}");
        assert!(!html.contains("<h2>文件</h2>"), "{html}");
        assert!(html.contains("href=\"/sub/c.md\""), "{html}");
        assert!(!html.contains("//c.md"), "{html}");

        let (status, headers, _) = call(app, Method::GET, "/sub").await;
        assert_eq!(status, StatusCode::MOVED_PERMANENTLY);
        assert_eq!(headers.get(header::LOCATION).unwrap(), "/sub/");
    }

    #[tokio::test]
    async fn file_trailing_slash_is_not_found() {
        let dir = fixture();
        let app = app(state(dir.path(), false, 0, 0));
        for uri in ["/b.txt/", "/b.txt%2f", "/b.txt%2F", "/sub/../b.txt/"] {
            let (status, _, _) = call(app.clone(), Method::GET, uri).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
        }
        let (status, _, _) = call(app.clone(), Method::HEAD, "/b.txt/").await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        let (status, _, _) = call(app, Method::GET, "/sub/").await;
        assert_eq!(status, StatusCode::OK);
    }

    #[tokio::test]
    async fn directory_index_is_listed_not_served() {
        let dir = fixture();
        std::fs::write(
            dir.path().join("sub").join("index.html"),
            "<h1>INDEX</h1>\n",
        )
        .unwrap();
        let app = app(state(dir.path(), false, 0, 0));
        let (status, _, body) = call(app, Method::GET, "/sub/").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("index.html"), "{html}");
        assert!(html.contains("c.md"), "{html}");
        assert!(!html.contains("<h1>INDEX</h1>"), "{html}");
    }

    #[tokio::test]
    async fn source_and_download() {
        let dir = fixture();
        let app = app(state(dir.path(), false, 0, 0));
        let (status, _, body) = call(app.clone(), Method::GET, "/b.txt").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("id=\"L1\""));
        assert!(html.contains("hello"));
        assert!(html.contains("class=\"more-panel\""), "{html}");
        assert!(!html.contains("b.txt?download=1"), "{html}");

        let (status, _, body) = call(app.clone(), Method::GET, "/a.md?raw=1").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("<h1>a.md</h1>"), "{html}");
        assert!(html.contains("预览"), "{html}");
        assert!(html.contains("href=\"/a.md\""), "{html}");
        assert!(html.contains("id=\"L1\""), "{html}");
        assert!(html.contains("&lt;1 KB"), "{html}");
        assert!(html.contains("island-meta-item"), "{html}");

        let (status, _, body) = call(app.clone(), Method::GET, "/b.txt").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("<h1>b.txt</h1>"), "{html}");
        assert!(html.contains(">文本<"), "{html}");
        assert!(
            html.contains("title=\"检测编码：UTF-8\">UTF-8</span>"),
            "{html}"
        );
        assert!(html.contains("3 行"), "{html}");

        let (status, headers, body) = call(app.clone(), Method::GET, "/b.txt?download=1").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_DISPOSITION)
                .unwrap()
                .to_str()
                .unwrap()
                .contains("attachment")
        );
        assert_eq!(body, b"hello\nworld\n");

        std::fs::write(
            dir.path().join("page.xhtml"),
            "<?xml version=\"1.0\"?><html xmlns=\"http://www.w3.org/1999/xhtml\"><body><p>xhtmlneedle</p></body></html>\n",
        )
        .unwrap();
        let (status, headers, body) = call(app.clone(), Method::GET, "/page.xhtml").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("text/html")
        );
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("<h1>page.xhtml</h1>"), "{html}");
        assert!(html.contains("id=\"L1\""), "{html}");
        assert!(html.contains("xhtmlneedle"), "{html}");
        assert!(html.contains(">XHTML<"), "{html}");

        let (status, headers, _) = call(app, Method::GET, "/a%20b.txt").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("text/html")
        );
    }

    #[tokio::test]
    async fn large_source_page_renders_full_content_in_chunks() {
        let dir = fixture();
        let mut content = "line with some text 0123456789\n".repeat(11_999);
        content.push_str("last line marker");
        std::fs::write(dir.path().join("big.txt"), &content).unwrap();
        let app = app(state(dir.path(), false, 0, 0));

        let (status, _, body) = call(app, Method::GET, "/big.txt").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(
            html.contains("class=\"source-wrap source-chunked\""),
            "{html}"
        );
        assert!(html.contains("data-source-lines=\"12000\""), "{html}");
        assert!(html.contains("data-chunk-lines=\"500\""), "{html}");
        assert_eq!(html.matches("class=\"source-chunk\"").count(), 24);
        assert!(html.contains("last line marker"), "last line missing");
        assert!(html.contains("已分块加载完整内容"), "{html}");
        assert!(!html.contains("浏览器按可视区域"), "{html}");
        assert!(!html.contains("source-virtual"), "{html}");
        assert!(!html.contains("?text=1"), "{html}");
        assert!(!html.contains("前 1000 行"), "{html}");
    }

    #[tokio::test]
    async fn large_few_line_file_is_not_chunked() {
        let dir = fixture();
        let long_line = "x".repeat(300 * 1024);
        std::fs::write(
            dir.path().join("long.txt"),
            format!("{long_line}\nsecond\nthird\n"),
        )
        .unwrap();
        let app = app(state(dir.path(), false, 0, 0));

        let (status, _, body) = call(app, Method::GET, "/long.txt").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(!html.contains("source-chunked"), "{html}");
        assert!(!html.contains("文件较大"), "{html}");
        assert!(html.contains("second"), "{html}");
    }

    #[tokio::test]
    async fn page_head_is_shared_across_page_types() {
        let dir = fixture();
        let app = app(state(dir.path(), false, 0, 0));
        let cases = [
            "/",
            "/a.md",
            "/a.md?raw=1",
            "/search?__mirador=search&q=second",
        ];
        for uri in cases {
            let (status, _, body) = call(app.clone(), Method::GET, uri).await;
            assert_eq!(status, StatusCode::OK, "{uri}");
            let html = String::from_utf8(body).unwrap();
            assert!(html.contains("class=\"gap-crumb\""), "{uri}: {html}");
            assert!(html.contains("class=\"crumbs\""), "{uri}: {html}");
        }

        // Only the search page still owns a content page head; file pages keep
        // their identity in the topbar, gap breadcrumb and island head.
        let (_, _, body) = call(
            app.clone(),
            Method::GET,
            "/search?__mirador=search&q=second",
        )
        .await;
        let html = String::from_utf8(body).unwrap();
        assert!(
            html.contains("<header class=\"page-head search-head\">"),
            "{html}"
        );

        let (_, _, body) = call(app, Method::GET, "/a.md").await;
        let html = String::from_utf8(body).unwrap();
        assert!(
            html.contains("<div class=\"topbar-title\"><h1>a.md</h1></div>"),
            "{html}"
        );
        assert!(html.contains("class=\"island-head\""), "{html}");
        assert!(html.contains("id=\"find-open\""), "{html}");
        assert!(html.contains("id=\"copy-file\""), "{html}");
        assert!(html.contains("id=\"find-panel\""), "{html}");
        assert!(
            html.contains("class=\"island-meta-item doc-kind meta-chip"),
            "{html}"
        );
        assert!(html.contains("class=\"page-actions\""), "{html}");
        assert!(!html.contains("page-head"), "{html}");
        assert!(!html.contains("class=\"sr-only\">a.md"), "{html}");
    }

    #[tokio::test]
    async fn markdown_renders_when_trusted() {
        let dir = fixture();
        let app = app(state(dir.path(), false, 0, 0));
        let (status, _, body) = call(app.clone(), Method::GET, "/a.md").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("<h1 id=\"hi\""), "{html}");
        assert!(html.contains("class=\"markdown-body\""));
        assert!(html.contains("UTF-8"), "{html}");
        assert!(html.contains("data-sourcepos="), "{html}");
        assert!(html.contains("class=\"shell has-toc\""));
        assert!(html.contains("class=\"toc-rail\" id=\"toc-rail\""));
        assert!(html.contains("id=\"toc-slot\""));
        assert!(html.contains(
            "data-islands=\"appearance nav search islandhead more totop scrollbar filetools toc code linetarget media export\""
        ));
        assert!(html.contains("<html lang=\"zh-CN\" class=\"no-js\" data-palette=\"tide\">"));
        assert!(html.contains("id=\"appearance-toggle\""));
        assert!(html.contains("id=\"appearance-pop\""));
        assert!(html.contains("aria-label=\"外观：Material 3，跟随系统\""));
        assert!(!html.contains("data-style"));
        assert!(!html.contains("mirador-style"));
        assert!(html.contains("data-theme-opt=\"system\""));
        assert!(html.contains("data-icon=\"palette\""));
        assert!(!html.contains("id=\"theme-toggle\""));
        assert!(html.contains("id=\"export-png\""));
        assert!(html.contains("data-export-name=\"a\""));
        assert!(html.contains("id=\"export-pdf\""));
        assert!(html.contains("id=\"export-html\""));
        assert!(html.contains("data-export-max-bytes=\"52428800\""));
        assert!(html.contains("data-export-max-pages=\"200\""));
        assert!(html.contains("data-export-max-depth=\"16\""));
        assert!(html.contains("data-export-follow-links=\"1\""));
        assert!(html.contains("data-export-offline-url=\"/a.md?__mirador=offline\""));
        assert!(!html.contains("id=\"export-offline\""), "{html}");
        assert!(html.contains("class=\"markdown-body\""));
        assert!(html.contains("id=\"nav-toggle\""));
        assert!(html.contains("id=\"nav-panel\""));
        assert!(!html.contains("sidebar-toggle"));
        assert!(html.contains("class=\"search-wrap\""));
        assert!(!html.contains("id=\"toc-toggle\""));
        assert!(!html.contains("<h1>源码</h1>"));

        let (status, _, body) = call(app, Method::GET, "/a.md?raw=1").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("<h1>a.md</h1>"));
        assert!(!html.contains("<h1>源码</h1>"));
        assert!(html.contains("id=\"L1\""));
        assert!(!html.contains("id=\"export-png\""));
        assert!(!html.contains(
            "data-islands=\"appearance nav search totop toc linetarget code media export\""
        ));
    }

    #[tokio::test]
    async fn export_markdown_render_requires_trusted_root() {
        let dir = fixture();
        let trusted = app(state(dir.path(), false, 0, 0));
        let (status, _, body) = call(trusted, Method::GET, "/a.md?__mirador=export").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("class=\"markdown-body\""), "{html}");

        let untrusted = app(state_untrusted(dir.path(), false, 0, 0));
        let (status, _, body) = call(untrusted, Method::GET, "/a.md?__mirador=export").await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        let html = String::from_utf8(body).unwrap();
        assert!(!html.contains("class=\"markdown-body\""), "{html}");
        assert!(
            html.contains("data-export-follow-links=\"0\"")
                || !html.contains("data-export-follow-links")
        );

        let safe = app(state(dir.path(), true, 0, 0));
        let (status, _, _) = call(safe.clone(), Method::GET, "/a.md?__mirador=export").await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        let (status, _, body) = call(safe, Method::GET, "/a.md").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(
            html.contains("data-export-offline-disabled=\"1\""),
            "{html}"
        );
    }

    #[tokio::test]
    async fn markdown_extension_scope_matches_adr_0018() {
        let dir = fixture();
        std::fs::write(
            dir.path().join("a.markdown"),
            "# Markdown Ext\n\nunique_markdown_body\n",
        )
        .unwrap();
        std::fs::write(dir.path().join("a.mdx"), "# MDX\n\n<Component />\n").unwrap();
        let app = app(state(dir.path(), false, 0, 0));

        let (status, _, body) = call(app.clone(), Method::GET, "/a.markdown").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("class=\"markdown-body\""), "{html}");
        assert!(html.contains("<h1 id=\"markdown-ext\""), "{html}");

        let (status, _, body) = call(app.clone(), Method::GET, "/a.markdown?raw=1").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("<h1>a.markdown</h1>"), "{html}");
        assert!(html.contains("id=\"L1\""), "{html}");

        let (status, _, body) = call(app.clone(), Method::GET, "/a.mdx").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("class=\"source-wrap\""), "{html}");
        assert!(html.contains("<h1>a.mdx</h1>"), "{html}");
        assert!(html.contains(">MDX<"), "{html}");
        assert!(!html.contains("class=\"markdown-body\""), "{html}");

        let (_, _, body) = call(
            app.clone(),
            Method::GET,
            "/search?__mirador=search&q=unique_markdown_body",
        )
        .await;
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("href=\"/a.markdown#L3\""), "{html}");

        let (_, _, body) = call(
            app.clone(),
            Method::GET,
            "/search?__mirador=search&q=Component",
        )
        .await;
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("href=\"/a.mdx#L3\""), "{html}");

        let (_, _, body) = call(app, Method::GET, "/_nav?__mirador=nav").await;
        let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let tree = payload["tree"].as_array().unwrap();
        let markdown = tree
            .iter()
            .find(|node| node["name"] == "a.markdown")
            .unwrap();
        assert_eq!(markdown["file_kind"], "doc");
        let mdx = tree.iter().find(|node| node["name"] == "a.mdx").unwrap();
        assert_eq!(mdx["file_kind"], "text");

        let safe_app = super::app(state(dir.path(), true, 0, 0));
        let (status, _, _) = call(safe_app.clone(), Method::GET, "/a.markdown").await;
        assert_eq!(status, StatusCode::OK);
        let (status, _, _) = call(safe_app, Method::GET, "/a.mdx").await;
        assert_eq!(status, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn legacy_encodings_preview_label_search_and_charset() {
        let dir = fixture();
        let gbk_md = encoding_rs::GBK
            .encode("# 中文标题\n\n唯一正文标记\n")
            .0
            .into_owned();
        std::fs::write(dir.path().join("gbk.md"), &gbk_md).unwrap();
        let gbk_txt = encoding_rs::GBK
            .encode("编码测试 GBK 文本\n")
            .0
            .into_owned();
        std::fs::write(dir.path().join("gbk.txt"), &gbk_txt).unwrap();
        let gbk_css = encoding_rs::GBK
            .encode("body::after { content: \"这是一个用于测试编码检测的中文句子\"; }\n")
            .0
            .into_owned();
        std::fs::write(dir.path().join("gbk.css"), &gbk_css).unwrap();

        let utf16_text = "UTF-16LE 文本\n";
        let mut utf16 = vec![0xFF, 0xFE];
        for unit in utf16_text.encode_utf16() {
            utf16.extend_from_slice(&unit.to_le_bytes());
        }
        std::fs::write(dir.path().join("utf16.txt"), &utf16).unwrap();
        let mut utf16_md = vec![0xFF, 0xFE];
        for unit in "# UTF-16 标题\n".encode_utf16() {
            utf16_md.extend_from_slice(&unit.to_le_bytes());
        }
        std::fs::write(dir.path().join("utf16.md"), &utf16_md).unwrap();

        let utf32_text = "UTF-32 文本\n";
        let mut utf32 = vec![0xFF, 0xFE, 0x00, 0x00];
        for ch in utf32_text.chars() {
            utf32.extend_from_slice(&(ch as u32).to_le_bytes());
        }
        std::fs::write(dir.path().join("utf32.txt"), &utf32).unwrap();

        let app = app(state(dir.path(), false, 0, 0));

        let (status, _, body) = call(app.clone(), Method::GET, "/gbk.md").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("中文标题"), "{html}");
        assert!(
            html.contains("class=\"island-meta-item doc-kind meta-chip")
                && html.contains("Markdown"),
            "{html}"
        );
        assert!(html.contains("GBK"), "{html}");

        let (_, _, body) = call(app.clone(), Method::GET, "/gbk.md?raw=1").await;
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("source-encoding"), "{html}");
        assert!(
            html.contains("title=\"检测编码：GBK\">GBK</span>"),
            "{html}"
        );
        assert!(html.contains("中文标题"), "{html}");

        let (_, _, body) = call(
            app.clone(),
            Method::GET,
            "/search?__mirador=search&q=%E4%B8%AD%E6%96%87",
        )
        .await;
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("href=\"/gbk.md#L1\""), "{html}");
        assert!(html.contains("中文标题"), "{html}");

        let (_, _, body) = call(app.clone(), Method::GET, "/gbk.txt").await;
        let html = String::from_utf8(body).unwrap();
        assert!(
            html.contains("title=\"检测编码：GBK\">GBK</span>"),
            "{html}"
        );
        assert!(html.contains("编码测试 GBK 文本"), "{html}");

        let (_, headers, body) = call(app.clone(), Method::GET, "/gbk.md?download=1").await;
        assert_eq!(body, gbk_md);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .contains("charset=gbk")
        );

        let (_, headers, body) = call_with_headers(
            app.clone(),
            Method::GET,
            "/gbk.css",
            &[("Sec-Fetch-Dest", "style")],
        )
        .await;
        assert_eq!(body, gbk_css);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .contains("charset=gbk")
        );

        let (_, _, body) = call(app.clone(), Method::GET, "/utf16.txt").await;
        let html = String::from_utf8(body).unwrap();
        assert!(
            html.contains("title=\"检测编码：UTF-16LE BOM\">UTF-16LE BOM</span>"),
            "{html}"
        );
        assert!(html.contains("UTF-16LE 文本"), "{html}");

        let (_, _, body) = call(app.clone(), Method::GET, "/utf16.md").await;
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("UTF-16 标题"), "{html}");
        assert!(html.contains("UTF-16LE BOM"), "{html}");

        let (_, headers, body) = call(app.clone(), Method::GET, "/utf32.txt").await;
        assert_eq!(body, utf32);
        assert_eq!(
            headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
            "application/octet-stream"
        );

        let (_, headers, _) = call(app, Method::GET, "/page.html?download=1").await;
        assert_eq!(
            headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
            "text/html"
        );
    }

    #[tokio::test]
    async fn untrusted_markdown_needs_one_time_token() {
        let dir = fixture();
        let app = app(AppState::new(
            std::fs::canonicalize(dir.path()).unwrap(),
            false,
            false,
            0,
            TrustState::new(false, 0),
        ));
        let (status, _, body) = call(app.clone(), Method::GET, "/a.md").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("仍要打开"));
        let start = html.find("?open=").unwrap() + "?open=".len();
        let end = html[start..].find('"').unwrap() + start;
        let token = &html[start..end];

        let uri = format!("/a.md?open={token}");
        let (status, _, body) = call(app.clone(), Method::GET, &uri).await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("<h1 id=\"hi\""), "{html}");

        let (_, _, body) = call(app.clone(), Method::GET, &uri).await;
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("仍要打开"));

        let (status, _, body) = call(app, Method::GET, "/a.md?raw=1").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("<h1>a.md</h1>"));
        assert!(!html.contains("<h1>源码</h1>"));
    }

    #[tokio::test]
    async fn html_untrusted_redirects_to_second_origin() {
        let dir = fixture();
        let state = state_untrusted(dir.path(), false, 0, 0).with_html_port(Some(8001));
        let app = app(state.clone());
        let static_app = app_static(state);

        let (status, headers, _) = call_with_headers(
            app.clone(),
            Method::GET,
            "/page.html",
            &[("Host", "localhost:8000")],
        )
        .await;
        assert_eq!(status, StatusCode::FOUND);
        assert_eq!(
            headers.get(header::LOCATION).unwrap().to_str().unwrap(),
            "http://localhost:8001/page.html"
        );

        // <object>/<embed> frame navigations must not bypass the handoff.
        let (status, headers, _) = call_with_headers(
            app.clone(),
            Method::GET,
            "/page.html",
            &[("Host", "localhost:8000"), ("Sec-Fetch-Dest", "iframe")],
        )
        .await;
        assert_eq!(status, StatusCode::FOUND);
        assert_eq!(
            headers.get(header::LOCATION).unwrap().to_str().unwrap(),
            "http://localhost:8001/page.html"
        );

        // The obsolete ?view=1 parameter follows the same handoff and is dropped.
        let (status, headers, _) = call_with_headers(
            app.clone(),
            Method::GET,
            "/page.html?view=1",
            &[("Host", "localhost:8000")],
        )
        .await;
        assert_eq!(status, StatusCode::FOUND);
        assert_eq!(
            headers.get(header::LOCATION).unwrap().to_str().unwrap(),
            "http://localhost:8001/page.html"
        );

        // ?raw=1 stays on the main origin and links its preview tab to the
        // second origin.
        let (status, _, body) = call_with_headers(
            app.clone(),
            Method::GET,
            "/page.html?raw=1",
            &[("Host", "localhost:8000")],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("more-panel"), "{html}");
        assert!(
            html.contains("href=\"http://localhost:8001/page.html\""),
            "{html}"
        );
        assert!(html.contains("id=\"L1\""), "{html}");
        assert!(!html.contains("<iframe"), "{html}");

        // The static origin serves the original document, not the source page
        // and not an mirador shell.
        let (status, headers, body) = call(static_app.clone(), Method::GET, "/page.html").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
            "text/html"
        );
        assert!(!headers.contains_key("Content-Security-Policy"));
        let html = String::from_utf8(body).unwrap();
        assert!(html.starts_with("<!doctype html>"), "{html}");
        assert!(html.contains("<h1>Page</h1>"), "{html}");
        assert!(!html.contains("more-btn"), "{html}");
        assert!(!html.contains("<iframe"), "{html}");

        // Real asset MIME on the static origin.
        let (status, headers, body) = call(static_app.clone(), Method::GET, "/style.css").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("text/css")
        );
        assert_eq!(String::from_utf8(body).unwrap(), "body { color: red; }\n");

        // Directories and mirador's internal routes do not exist there.
        for uri in [
            "/",
            "/sub/",
            "/_nav?__mirador=nav",
            "/search?__mirador=search",
        ] {
            let (status, _, body) = call(static_app.clone(), Method::GET, uri).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
            let text = String::from_utf8(body).unwrap();
            assert!(!text.contains("mirador"), "{uri}: {text}");
        }

        // Static errors still honour HEAD.
        let (status, headers, body) = call(static_app.clone(), Method::HEAD, "/missing").await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert!(body.is_empty());
        assert!(headers.contains_key(header::CONTENT_LENGTH));

        // SVG keeps the existing direct-navigation sandbox CSP.
        let (status, headers, _) = call(static_app.clone(), Method::GET, "/evil.svg").await;
        assert_eq!(status, StatusCode::OK);
        let csp = headers
            .get("Content-Security-Policy")
            .unwrap()
            .to_str()
            .unwrap();
        assert!(csp.starts_with("sandbox"), "{csp}");

        // The main origin still treats CSS as a subresource when an HTML page
        // asks for it, and still shows the source page for a document
        // navigation.
        let (status, headers, body) = call_with_headers(
            app.clone(),
            Method::GET,
            "/style.css",
            &[("Sec-Fetch-Dest", "style")],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("text/css")
        );
        assert_eq!(String::from_utf8(body).unwrap(), "body { color: red; }\n");

        let (status, headers, body) = call(app.clone(), Method::GET, "/style.css").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("text/html")
        );
        assert!(
            String::from_utf8(body)
                .unwrap()
                .contains("<h1>style.css</h1>")
        );

        // Directory listing keeps the source entry.
        let (_, _, body) = call(app, Method::GET, "/").await;
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("href=\"/page.html?raw=1\""), "{html}");
        assert!(html.contains("查看 page.html 源码"), "{html}");
    }

    #[tokio::test]
    async fn html_second_origin_unavailable_falls_back_to_source() {
        let dir = fixture();
        let app = app(state_untrusted(dir.path(), false, 0, 0));

        let (status, headers, body) = call(app.clone(), Method::GET, "/page.html").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
            "text/html; charset=utf-8"
        );
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("HTML 第二 origin 未启动"), "{html}");
        assert!(html.contains("<h1>page.html</h1>"), "{html}");
        assert!(!html.contains("<iframe"), "{html}");
    }

    #[test]
    fn html_origin_helpers_strip_ports_and_keep_ipv6() {
        assert_eq!(host_without_port("localhost:8000"), "localhost");
        assert_eq!(host_without_port("[::1]:8000"), "[::1]");
        assert_eq!(host_without_port("example.com"), "example.com");
        assert_eq!(
            html_redirect_location(
                "http://localhost:8001",
                &"/a%20b.html?x=1&view=1".parse().unwrap()
            ),
            "http://localhost:8001/a%20b.html?x=1"
        );
        let tls_state = AppState::new(
            PathBuf::from("."),
            false,
            false,
            0,
            TrustState::new(true, 0),
        )
        .with_html_port(Some(8443))
        .with_tls(true);
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, "localhost:8443".parse().unwrap());
        assert_eq!(
            html_origin(&tls_state, &headers).as_deref(),
            Some("https://localhost:8443")
        );
    }

    #[test]
    fn https_redirect_keeps_host_port_path_query_and_method() {
        let local: std::net::SocketAddr = "127.0.0.1:8443".parse().unwrap();
        let get = "GET /doc.md?x=1 HTTP/1.1\r\nHost: 127.0.0.1:8443\r\n\r\n";
        let response = https_redirect_response(get, local).unwrap();
        assert!(
            response.starts_with("HTTP/1.1 308 Permanent Redirect\r\n"),
            "{response}"
        );
        assert!(
            response.contains("Location: https://127.0.0.1:8443/doc.md?x=1\r\n"),
            "{response}"
        );
        let post =
            "POST /a/file.md HTTP/1.1\r\nHost: localhost:9443\r\nContent-Length: 3\r\n\r\nabc";
        let response = https_redirect_response(post, local).unwrap();
        assert!(
            response.contains("Location: https://localhost:9443/a/file.md\r\n"),
            "{response}"
        );
        let no_port = "HEAD /x HTTP/1.1\r\nHost: example.test\r\n\r\n";
        let response = https_redirect_response(no_port, local).unwrap();
        assert!(
            response.contains("Location: https://example.test:8443/x\r\n"),
            "{response}"
        );
        let no_host = "GET /x?y=2 HTTP/1.0\r\n\r\n";
        let response = https_redirect_response(no_host, local).unwrap();
        assert!(
            response.contains("Location: https://127.0.0.1:8443/x?y=2\r\n"),
            "{response}"
        );
        let absolute = "GET http://example.test/p?q=1 HTTP/1.1\r\nHost: example.test:8443\r\n\r\n";
        let response = https_redirect_response(absolute, local).unwrap();
        assert!(
            response.contains("Location: https://example.test:8443/p?q=1\r\n"),
            "{response}"
        );
        assert!(https_redirect_response("not-http\r\n\r\n", local).is_none());
        let bad_host = "GET / HTTP/1.1\r\nHost: evil.test/path\r\n\r\n";
        assert!(https_redirect_response(bad_host, local).is_none());
    }

    #[tokio::test]
    async fn trusted_html_is_served_raw() {
        let dir = fixture();
        let app = app(state(dir.path(), false, 0, 0));

        for uri in ["/page.html", "/page.html?view=1"] {
            let (status, headers, body) = call(app.clone(), Method::GET, uri).await;
            assert_eq!(status, StatusCode::OK);
            assert!(
                headers
                    .get(header::CONTENT_TYPE)
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .starts_with("text/html")
            );
            assert!(!headers.contains_key("Content-Security-Policy"));
            let html = String::from_utf8(body).unwrap();
            assert!(html.starts_with("<!doctype html>"), "{uri}: {html}");
            assert!(html.contains("<h1>Page</h1>"), "{uri}: {html}");
            assert!(!html.contains("more-btn"), "{uri}: {html}");
            assert!(!html.contains("<iframe"), "{uri}: {html}");
        }

        let (status, headers, body) = call_with_headers(
            app.clone(),
            Method::GET,
            "/page.html",
            &[("Sec-Fetch-Dest", "iframe")],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert!(!headers.contains_key("Content-Security-Policy"));
        assert!(
            String::from_utf8(body)
                .unwrap()
                .starts_with("<!doctype html>")
        );

        let (status, _, body) = call(app, Method::GET, "/page.html?raw=1").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("more-panel"), "{html}");
        assert!(html.contains("href=\"/page.html\""), "{html}");
        assert!(!html.contains("<iframe"), "{html}");
    }

    #[tokio::test]
    async fn html_safe_mode_is_source_only() {
        let dir = fixture();
        let app = app(state(dir.path(), true, 0, 0));
        for uri in ["/page.html", "/page.html?view=1"] {
            let (status, _, body) = call(app.clone(), Method::GET, uri).await;
            assert_eq!(status, StatusCode::OK);
            let html = String::from_utf8(body).unwrap();
            assert!(html.contains("<h1>page.html</h1>"), "{uri}: {html}");
            assert!(!html.contains("<iframe"), "{uri}: {html}");
            assert!(!html.contains(">预览<"), "{uri}: {html}");
        }
        let (_, _, body) = call(app, Method::GET, "/").await;
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("page.html"), "{html}");
        assert!(!html.contains("href=\"/page.html?raw=1\""), "{html}");
    }

    #[tokio::test]
    async fn svg_is_sandboxed() {
        let dir = fixture();
        let app = app(state(dir.path(), false, 0, 0));
        let (status, headers, body) = call(app, Method::GET, "/evil.svg").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            headers
                .get("Content-Security-Policy")
                .unwrap()
                .to_str()
                .unwrap(),
            SVG_SANDBOX_CSP
        );
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("image/svg+xml")
        );
        assert!(String::from_utf8(body).unwrap().contains("<script>"));
    }

    #[tokio::test]
    async fn html_search_hits_open_source_lines() {
        let dir = fixture();
        let app = app(state(dir.path(), false, 0, 0));
        let (status, _, body) = call(app, Method::GET, "/search?__mirador=search&q=HTML").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("href=\"/page.html?raw=1#L1\""), "{html}");
        assert!(html.contains("href=\"/page.html\""), "{html}");
    }

    #[tokio::test]
    async fn subresources_bypass_max_preview() {
        let dir = fixture();
        let app = app(state(dir.path(), false, 5, 0));
        let (status, headers, body) = call_with_headers(
            app.clone(),
            Method::GET,
            "/style.css",
            &[("Sec-Fetch-Dest", "style")],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert!(!headers.contains_key(header::CONTENT_DISPOSITION));
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("text/css")
        );
        assert_eq!(String::from_utf8(body).unwrap(), "body { color: red; }\n");

        let (status, headers, _) = call_with_headers(
            app.clone(),
            Method::GET,
            "/img.png",
            &[("Sec-Fetch-Dest", "image")],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert!(!headers.contains_key(header::CONTENT_DISPOSITION));

        let (status, headers, body) = call(app, Method::GET, "/style.css").await;
        assert_eq!(status, StatusCode::OK);
        assert!(!headers.contains_key(header::CONTENT_DISPOSITION));
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("data-source-lite=\"1\""), "{html}");
        assert!(html.contains("body { color: red; }"), "{html}");
    }

    #[tokio::test]
    async fn directory_zip_download_and_token() {
        let dir = fixture();
        let app = app(state(dir.path(), false, 0, 0));

        let (status, headers, body) = call(app.clone(), Method::GET, "/sub/?download=zip").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            headers.get(header::CONTENT_TYPE).unwrap(),
            "application/zip"
        );
        assert!(
            headers
                .get(header::CONTENT_DISPOSITION)
                .unwrap()
                .to_str()
                .unwrap()
                .contains("sub.zip")
        );
        assert!(body.starts_with(b"PK"), "zip magic");
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(body)).unwrap();
        let names = (0..archive.len())
            .map(|index| archive.by_index(index).unwrap().name().unwrap().to_string())
            .collect::<Vec<_>>();
        assert!(names.iter().any(|name| name == "sub/c.md"), "{names:?}");

        let (status, headers, body) =
            call(app.clone(), Method::GET, "/sub/?download=zip&prepare=1").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("application/json")
        );
        let value: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let token = value["token"].as_str().expect("token").to_string();
        // A mismatched URL spelling must not burn the token.
        let wrong = format!("/?download=zip&token={token}");
        let (status, _, _) = call(app.clone(), Method::GET, &wrong).await;
        assert_eq!(status, StatusCode::GONE);
        let uri = format!("/sub/?download=zip&token={token}");
        let (status, _, body) = call(app.clone(), Method::GET, &uri).await;
        assert_eq!(status, StatusCode::OK);
        assert!(body.starts_with(b"PK"));
        // The token is single use.
        let (status, _, _) = call(app, Method::GET, &uri).await;
        assert_eq!(status, StatusCode::GONE);
    }

    #[tokio::test]
    async fn offline_package_builds_zip_and_requires_trust() {
        let dir = fixture();
        std::fs::create_dir_all(dir.path().join("目录")).unwrap();
        std::fs::write(dir.path().join("目录").join("标.md"), "# 标\n").unwrap();
        std::fs::write(
            dir.path().join("doc.md"),
            "# Offline\n\n[other](other.md)\n\n![img](pic.png)\n\n\
             [标](目录/标.md)\n\n`[说明](目录/标.md)`\n",
        )
        .unwrap();
        std::fs::write(
            dir.path().join("other.md"),
            "# Other\n\nBack [doc](doc.md)\n",
        )
        .unwrap();
        std::fs::write(dir.path().join("pic.png"), b"fake-png-bytes").unwrap();
        let trusted = app(state(dir.path(), false, 0, 0));
        let (status, _, body) = call(
            trusted.clone(),
            Method::GET,
            "/doc.md?__mirador=offline&prepare=1",
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let token = json["token"].as_str().unwrap().to_string();
        assert!(json["size"].as_u64().unwrap() > 0);
        let (status, _, body) = call(
            trusted,
            Method::GET,
            &format!("/doc.md?__mirador=offline&token={token}"),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert!(body.starts_with(b"PK"), "zip magic");
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(body)).unwrap();
        let names: Vec<String> = (0..archive.len())
            .map(|index| archive.by_index(index).unwrap().name().unwrap().to_string())
            .collect();
        assert!(names.iter().any(|name| name == "index.html"), "{names:?}");
        assert!(
            names.iter().any(|name| name == "other.md.html"),
            "{names:?}"
        );
        assert!(names.iter().any(|name| name == "pic.png"), "{names:?}");
        assert!(
            names.iter().any(|name| name == "目录/标.md.html"),
            "{names:?}"
        );
        assert!(
            names.iter().any(|name| name == "_mirador/offline.css"),
            "{names:?}"
        );
        let mut index_html = String::new();
        std::io::Read::read_to_string(&mut archive.by_name("index.html").unwrap(), &mut index_html)
            .unwrap();
        assert!(
            index_html.contains("href=\"other.md.html\""),
            "{index_html}"
        );
        assert!(
            index_html.contains("href=\"目录/标.md.html\""),
            "{index_html}"
        );
        assert!(index_html.contains("src=\"pic.png\""), "{index_html}");

        let untrusted = app(state_untrusted(dir.path(), false, 0, 0));
        let (status, _, _) = call(
            untrusted.clone(),
            Method::GET,
            "/doc.md?__mirador=offline&prepare=1",
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        let safe = app(state(dir.path(), true, 0, 0));
        let (status, _, _) = call(safe, Method::GET, "/doc.md?__mirador=offline&prepare=1").await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn directory_zip_requires_trust_and_skips_archives() {
        let dir = fixture();
        let (_, _, body) = call(app(state(dir.path(), false, 0, 0)), Method::GET, "/").await;
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("download=zip"), "{html}");
        assert!(html.contains("data-zip=\"1\""), "{html}");
        assert!(html.contains("id=\"zip-overlay\""), "{html}");

        let untrusted = app(state_untrusted(dir.path(), false, 0, 0));
        let (status, _, _) = call(untrusted.clone(), Method::GET, "/sub/?download=zip").await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        let (_, _, body) = call(untrusted, Method::GET, "/").await;
        let html = String::from_utf8(body).unwrap();
        assert!(!html.contains("download=zip"), "{html}");
        assert!(!html.contains("id=\"zip-overlay\""), "{html}");

        let safe = app(state(dir.path(), true, 0, 0));
        let (status, _, _) = call(safe.clone(), Method::GET, "/sub/?download=zip").await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        let (_, _, body) = call(
            app(state(dir.path(), false, 0, 0)),
            Method::GET,
            "/sub/?download=zip",
        )
        .await;
        assert!(body.starts_with(b"PK"));
    }

    #[tokio::test]
    async fn archive_directories_have_no_folder_zip() {
        let dir = archive_fixture();
        let app = app(state(dir.path(), false, 0, 0));
        let (status, _, body) = call(app, Method::GET, "/sample.zip/").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(!html.contains("data-zip"), "{html}");
    }

    #[tokio::test]
    async fn archive_virtual_paths_and_formats() {
        let dir = archive_fixture();
        let app = app(state(dir.path(), false, 0, 0));

        let (status, headers, _) = call(app.clone(), Method::GET, "/sample.zip").await;
        assert_eq!(status, StatusCode::MOVED_PERMANENTLY);
        assert_eq!(headers.get(header::LOCATION).unwrap(), "/sample.zip/");

        let (status, _, body) = call(app.clone(), Method::GET, "/sample.zip/").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("class=\"current\">sample.zip"), "{html}");
        assert!(html.contains("下载压缩包"), "{html}");
        assert!(html.contains("href=\"/sample.zip/docs/\""), "{html}");

        let (status, _, body) = call(app.clone(), Method::GET, "/sample.zip/docs/").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("a.md"), "{html}");
        assert!(html.contains("page.html"), "{html}");
        assert!(html.contains("<a href=\"/\">"), "{html}");

        let (status, _, body) = call(app.clone(), Method::GET, "/sample.zip/docs/a.md").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("src=\"/sample.zip/docs/pic.png\""), "{html}");
        assert!(
            html.contains("href=\"/sample.zip/docs/a.md?raw=1\""),
            "{html}"
        );

        let (status, headers, _) = call(app.clone(), Method::GET, "/sample.zip/docs/pic.png").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("image/png")
        );

        let (status, headers, body) =
            call(app.clone(), Method::GET, "/sample.zip/docs/page.html").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
            "text/html"
        );
        assert!(!headers.contains_key("Content-Security-Policy"));
        assert!(
            String::from_utf8(body)
                .unwrap()
                .contains("<h1>Archive HTML</h1>")
        );

        let (status, headers, body) = call_with_headers(
            app.clone(),
            Method::GET,
            "/sample.zip/docs/style.css",
            &[("Sec-Fetch-Dest", "style")],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("text/css")
        );
        assert_eq!(String::from_utf8(body).unwrap(), "body { color: red; }\n");

        let (status, _, body) = call(app.clone(), Method::GET, "/sample.zip/docs/style.css").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            String::from_utf8(body)
                .unwrap()
                .contains("<h1>style.css</h1>")
        );

        let (status, _, body) = call(app.clone(), Method::GET, "/sample.zip/docs/a.md?raw=1").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("<h1>a.md</h1>"), "{html}");
        assert!(html.contains("id=\"L1\""), "{html}");

        for uri in ["/sample.zip/docs/a.md/", "/sample.zip/docs/a.md%2f"] {
            let (status, _, _) = call(app.clone(), Method::GET, uri).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
        }

        let (status, headers, body) =
            call(app.clone(), Method::GET, "/sample.zip/docs/a.md?download=1").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_DISPOSITION)
                .unwrap()
                .to_str()
                .unwrap()
                .contains("attachment")
        );
        assert!(String::from_utf8(body).unwrap().contains("# Archive A"));

        let (status, headers, _) = call(app.clone(), Method::GET, "/sample.zip?download=1").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_DISPOSITION)
                .unwrap()
                .to_str()
                .unwrap()
                .contains("attachment")
        );

        let (status, headers, _) = call(app.clone(), Method::GET, "/sample.zip/inner.zip").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("application/zip")
        );

        let (status, _, body) = call(app.clone(), Method::GET, "/sample.tar.gz/docs/a.md").await;
        assert_eq!(status, StatusCode::OK);
        assert!(String::from_utf8(body).unwrap().contains("Tar A"));

        for (name, label) in [
            ("sample.tar", "tar ·"),
            ("sample.tar.bz2", "tar.bz2 ·"),
            ("sample.tar.xz", "tar.xz ·"),
        ] {
            let (status, _, body) = call(app.clone(), Method::GET, &format!("/{name}/")).await;
            assert_eq!(status, StatusCode::OK, "{name}");
            assert!(
                String::from_utf8(body).unwrap().contains(label),
                "{name} label"
            );
            let (status, _, body) =
                call(app.clone(), Method::GET, &format!("/{name}/docs/a.md")).await;
            assert_eq!(status, StatusCode::OK, "{name}");
            assert!(
                String::from_utf8(body).unwrap().contains("Archive A"),
                "{name} entry"
            );
        }

        let (status, _, body) = call(app.clone(), Method::GET, "/sample.jar/").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("class=\"current\">sample.jar"), "{html}");
        assert!(html.contains("META-INF"), "{html}");
        let (status, _, body) =
            call(app.clone(), Method::GET, "/sample.jar/META-INF/MANIFEST.MF").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            String::from_utf8(body)
                .unwrap()
                .contains("Manifest-Version")
        );

        let (status, _, body) = call(app.clone(), Method::GET, "/sample.epub/").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            String::from_utf8(body)
                .unwrap()
                .contains("class=\"current\">sample.epub")
        );
        let (status, headers, body) = call(
            app.clone(),
            Method::GET,
            "/sample.epub/OEBPS/chapter1.xhtml",
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("text/html")
        );
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("<h1>chapter1.xhtml</h1>"), "{html}");
        assert!(html.contains("id=\"L1\""), "{html}");
        assert!(html.contains("xhtmlneedle"), "{html}");

        let (status, _, body) = call(app.clone(), Method::GET, "/sample.cbz/").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            String::from_utf8(body)
                .unwrap()
                .contains("class=\"current\">sample.cbz")
        );
        let (status, headers, _) = call(app.clone(), Method::GET, "/sample.cbz/page-01.png").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("image/png")
        );

        let (status, _, body) = call(app.clone(), Method::GET, "/high-dict.tar.xz/").await;
        assert!(
            matches!(
                status,
                StatusCode::BAD_REQUEST | StatusCode::PAYLOAD_TOO_LARGE
            ),
            "{status}"
        );
        assert!(String::from_utf8_lossy(&body).contains("tar.xz"));

        let (status, headers, _) = call(app.clone(), Method::GET, "/sample.tar/inner.zip").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("application/zip")
        );

        let (status, _, body) = call(app.clone(), Method::GET, "/sample.7z/docs/a.md").await;
        assert_eq!(status, StatusCode::OK);
        assert!(String::from_utf8(body).unwrap().contains("Seven A"));

        // A real directory named `not.zip` is a directory, not an archive.
        let (status, _, body) = call(app, Method::GET, "/not.zip/").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("real.txt"), "{html}");
        assert!(!html.contains("下载压缩包"), "{html}");
    }

    #[tokio::test]
    async fn archive_container_bypasses_max_preview() {
        let dir = archive_fixture();
        let app = app(state(dir.path(), false, 5, 0));
        let (status, _, _) = call(app.clone(), Method::GET, "/sample.zip/").await;
        assert_eq!(status, StatusCode::OK);
        let (status, headers, body) = call(app.clone(), Method::GET, "/sample.zip/docs/a.md").await;
        assert_eq!(status, StatusCode::OK);
        assert!(!headers.contains_key(header::CONTENT_DISPOSITION));
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("data-source-lite=\"1\""), "{html}");
        assert!(html.contains("Archive A"), "{html}");
    }

    #[tokio::test]
    async fn archive_rejects_bad_paths() {
        let dir = archive_fixture();
        write_zip(
            &dir.path().join("evil.zip"),
            &[("../escape.txt", b"escaped\n")],
        );
        let app = app(state(dir.path(), false, 0, 0));

        let (status, _, body) = call(app.clone(), Method::GET, "/evil.zip/").await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert!(String::from_utf8(body).unwrap().contains("越界路径"));

        let (status, _, _) = call(app.clone(), Method::GET, "/sample.zip/../a.md").await;
        assert_eq!(status, StatusCode::BAD_REQUEST);

        let too_big = dir.path().join("too-big.zip");
        let file = std::fs::File::create(&too_big).unwrap();
        file.set_len(200 * 1024 * 1024 + 1).unwrap();
        let (status, _, body) = call(app.clone(), Method::GET, "/too-big.zip/").await;
        assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("无法预览"), "{html}");
        assert!(
            html.contains("压缩包无法预览：压缩包超过 200 MB 上限"),
            "{html}"
        );
        assert!(!html.contains("页面不存在"), "{html}");

        let (status, _, _) = call(app, Method::GET, "/sample.zip/docs/../docs/a.md").await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn archive_is_hidden_in_safe_mode() {
        let dir = archive_fixture();
        let app = app(state(dir.path(), true, 0, 0));
        for uri in [
            "/sample.zip",
            "/sample.zip/",
            "/sample.zip/docs/a.md",
            "/sample.epub",
            "/sample.epub/",
            "/sample.tar.xz/",
        ] {
            let (status, _, _) = call(app.clone(), Method::GET, uri).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
        }
    }

    #[tokio::test]
    async fn archive_markdown_uses_trust_interstitial() {
        let dir = archive_fixture();
        let app = app(state_untrusted(dir.path(), false, 0, 0));
        let (status, _, body) = call(app.clone(), Method::GET, "/sample.zip/docs/a.md").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("仍要打开"), "{html}");
        let start = html.find("?open=").unwrap() + "?open=".len();
        let end = html[start..].find('"').unwrap() + start;
        let token = &html[start..end];
        let (status, _, body) = call(
            app,
            Method::GET,
            &format!("/sample.zip/docs/a.md?open={token}"),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert!(String::from_utf8(body).unwrap().contains("Archive A"));
    }

    #[tokio::test]
    async fn archive_html_entry_uses_second_origin() {
        let dir = archive_fixture();
        let state = state_untrusted(dir.path(), false, 0, 0).with_html_port(Some(8001));
        let app = app(state.clone());
        let static_app = app_static(state);

        let (status, headers, _) = call(app, Method::GET, "/sample.zip/docs/page.html").await;
        assert_eq!(status, StatusCode::FOUND);
        assert_eq!(
            headers.get(header::LOCATION).unwrap().to_str().unwrap(),
            "http://127.0.0.1:8001/sample.zip/docs/page.html"
        );

        let (status, headers, body) = call(static_app.clone(), Method::GET, "/sample.zip").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .contains("zip")
        );
        assert!(body.starts_with(b"PK"), "archive bytes");

        let (status, _, _) = call(static_app.clone(), Method::GET, "/sample.zip/").await;
        assert_eq!(status, StatusCode::NOT_FOUND);

        let (status, _, body) = call(static_app, Method::GET, "/sample.zip/docs/page.html").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.starts_with("<!doctype html>"), "{html}");
        assert!(html.contains("<h1>Archive HTML</h1>"), "{html}");
        assert!(!html.contains("more-btn"), "{html}");
        assert!(!html.contains("<iframe"), "{html}");
    }

    #[tokio::test]
    async fn binary_type_and_head() {
        let dir = fixture();
        let app = app(state(dir.path(), false, 0, 0));
        let (status, headers, _) = call(app.clone(), Method::GET, "/bin.dat").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            headers.get(header::CONTENT_TYPE).unwrap(),
            "application/octet-stream"
        );

        let (status, headers, body) = call(app, Method::HEAD, "/b.txt").await;
        assert_eq!(status, StatusCode::OK);
        assert!(headers.contains_key(header::CONTENT_LENGTH));
        assert!(body.is_empty());
    }

    #[tokio::test]
    async fn traversal_is_forbidden() {
        let dir = fixture();
        let app = app(state(dir.path(), false, 0, 0));
        let (status, _, _) = call(app, Method::GET, "/..%2F..%2Fetc%2Fpasswd").await;
        assert!(status == StatusCode::FORBIDDEN || status == StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn resolve_path_normalizes_and_stays_inside_root() {
        let dir = fixture();
        let root = std::fs::canonicalize(dir.path()).unwrap();
        assert_eq!(
            resolve_path(&root, "sub/../a.md").await.unwrap(),
            root.join("a.md")
        );
        assert_eq!(
            resolve_path(&root, "sub/./c.md").await.unwrap(),
            root.join("sub/c.md")
        );
        assert!(resolve_path(&root, "../etc/passwd").await.is_err());
    }

    #[tokio::test]
    async fn windows_style_paths_and_encoded_nul_are_rejected() {
        let dir = fixture();
        let app = app(state(dir.path(), false, 0, 0));

        let (status, _, _) = call(app.clone(), Method::GET, "/sub%5Cc.md").await;
        assert_eq!(status, StatusCode::BAD_REQUEST);

        let (status, _, _) = call(app.clone(), Method::GET, "/C:/Windows/win.ini").await;
        assert!(
            status == StatusCode::FORBIDDEN || status == StatusCode::NOT_FOUND,
            "{status}"
        );

        let (status, _, _) = call(app.clone(), Method::GET, "/a.md%00.png").await;
        assert_eq!(status, StatusCode::BAD_REQUEST);

        // Traversal encoded twice is not decoded twice by the router; it is just
        // a missing literal filename.
        let (status, _, _) = call(app, Method::GET, "/%252e%252e/%252e%252e/etc/passwd").await;
        assert_eq!(status, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn unicode_filenames_are_addressable() {
        let dir = fixture();
        std::fs::write(dir.path().join("中文 文件.txt"), "中文内容\n").unwrap();
        let app = app(state(dir.path(), false, 0, 0));
        let (status, headers, body) = call(
            app,
            Method::GET,
            "/%E4%B8%AD%E6%96%87%20%E6%96%87%E4%BB%B6.txt",
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("text/html")
        );
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("中文内容"), "{html}");
    }

    #[tokio::test]
    async fn safe_mode_filters_files() {
        let dir = fixture();
        let app = app(state(dir.path(), true, 0, 0));
        let (status, _, _) = call(app.clone(), Method::GET, "/b.txt").await;
        assert_eq!(status, StatusCode::NOT_FOUND);

        let (status, _, _) = call(app.clone(), Method::GET, "/a.md").await;
        assert_eq!(status, StatusCode::OK);

        let (status, _, _) = call(app, Method::GET, "/img.png").await;
        assert_eq!(status, StatusCode::OK);
    }

    #[tokio::test]
    async fn max_preview_uses_lightweight_source() {
        let dir = fixture();
        std::fs::write(dir.path().join("clip.mp4"), [0u8; 8]).unwrap();
        std::fs::write(dir.path().join("tone.wav"), [0u8; 8]).unwrap();
        let app = app(state(dir.path(), false, 5, 0));

        // 超过 --max-preview 的源码/文本不再强制下载，而是轻量源码页。
        let (status, headers, body) = call(app.clone(), Method::GET, "/b.txt").await;
        assert_eq!(status, StatusCode::OK);
        assert!(!headers.contains_key(header::CONTENT_DISPOSITION));
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("data-source-lite=\"1\""), "{html}");
        assert!(html.contains("hello"), "{html}");
        assert!(!html.contains("id=\"find-open\""), "{html}");
        assert!(!html.contains("id=\"find-panel\""), "{html}");
        assert!(!html.contains("/_assets/highlight.js"), "{html}");
        assert!(!html.contains("minimap"), "{html}");

        let (status, headers, body) = call(app.clone(), Method::GET, "/b.txt?download=1").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_DISPOSITION)
                .unwrap()
                .to_str()
                .unwrap()
                .contains("attachment")
        );
        assert_eq!(body, b"hello\nworld\n");

        // 超过上限的 Markdown 点击后直接显示源码（不再渲染 Markdown，不下载）。
        let (status, headers, body) = call(app.clone(), Method::GET, "/a.md").await;
        assert_eq!(status, StatusCode::OK);
        assert!(!headers.contains_key(header::CONTENT_DISPOSITION));
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("data-source-lite=\"1\""), "{html}");
        assert!(html.contains("# hi"), "{html}");
        assert!(!html.contains("class=\"markdown-body\""), "{html}");
        assert!(!html.contains("data-tip=\"预览\""), "{html}");
        assert!(!html.contains("/_assets/highlight.js"), "{html}");

        // HTML 正常渲染，但源码页同样遵循轻量源码规则。
        let (status, headers, body) = call(app.clone(), Method::GET, "/page.html").await;
        assert_eq!(status, StatusCode::OK);
        assert!(!headers.contains_key(header::CONTENT_DISPOSITION));
        let raw_html = String::from_utf8(body).unwrap();
        assert!(raw_html.contains("<h1>Page</h1>"), "{raw_html}");
        assert!(!raw_html.contains("data-source-lite"), "{raw_html}");
        let (status, _, body) = call(app.clone(), Method::GET, "/page.html?raw=1").await;
        assert_eq!(status, StatusCode::OK);
        let source_html = String::from_utf8(body).unwrap();
        assert!(
            source_html.contains("data-source-lite=\"1\""),
            "{source_html}"
        );
        assert!(source_html.contains("Page"), "{source_html}");
        assert!(
            !source_html.contains("/_assets/highlight.js"),
            "{source_html}"
        );

        // 超过 --max-preview 的图片/音视频仍按原字节内联，目录行保留预览标记；
        // 只有显式 ?download=1 才强制附件。
        for (path, mime) in [
            ("/img.png", "image/png"),
            ("/clip.mp4", "video/mp4"),
            ("/tone.wav", "audio/"),
        ] {
            let (status, headers, body) = call(app.clone(), Method::GET, path).await;
            assert_eq!(status, StatusCode::OK, "{path}");
            assert!(!headers.contains_key(header::CONTENT_DISPOSITION), "{path}");
            assert!(
                headers
                    .get(header::CONTENT_TYPE)
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .starts_with(mime),
                "{path}"
            );
            assert_eq!(body.len(), 8, "{path}");

            let (status, headers, _) =
                call(app.clone(), Method::GET, &format!("{path}?download=1")).await;
            assert_eq!(status, StatusCode::OK, "{path}");
            assert!(
                headers
                    .get(header::CONTENT_DISPOSITION)
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .contains("attachment"),
                "{path}"
            );
        }
        // 超大且多于 500 行的源码仍分块输出全文，但同样处于轻量模式。
        let mut big = String::new();
        for i in 0..600 {
            big.push_str(&format!("lite line {i} {}\n", "x".repeat(500)));
        }
        std::fs::write(dir.path().join("big-lite.txt"), big).unwrap();
        let (status, headers, body) = call(app.clone(), Method::GET, "/big-lite.txt").await;
        assert_eq!(status, StatusCode::OK);
        assert!(!headers.contains_key(header::CONTENT_DISPOSITION));
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("source-chunked"), "{html}");
        assert!(html.contains("data-source-lite=\"1\""), "{html}");
        assert!(html.contains("lite line 599"), "{html}");
        assert!(html.contains("已分块加载完整内容"), "{html}");
        assert!(!html.contains("id=\"L1\""), "{html}");
        assert!(!html.contains("/_assets/highlight.js"), "{html}");

        let (_, _, body) = call(app, Method::GET, "/").await;
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("data-media=\"image\" data-media-src=\"/img.png\""));
        assert!(html.contains("data-media=\"video\" data-media-src=\"/clip.mp4\""));
        assert!(html.contains("data-media=\"audio\" data-media-src=\"/tone.wav\""));
    }

    #[test]
    fn content_disposition_is_ascii_fallback_plus_rfc5987() {
        let value = content_disposition("report.pdf");
        assert!(
            value.starts_with("attachment; filename=\"report.pdf\""),
            "{value}"
        );
        assert!(value.contains("filename*=UTF-8''report%2Epdf"), "{value}");

        let value = content_disposition("报告 2024.txt");
        assert!(value.contains("filename=\"__ 2024.txt\""), "{value}");
        assert!(
            value.contains("filename*=UTF-8''%E6%8A%A5%E5%91%8A%202024%2Etxt"),
            "{value}"
        );
    }

    #[test]
    fn content_disposition_sanitizes_header_metacharacters() {
        // A filename is attacker-controlled on disk; CR/LF and quotes must not
        // escape into the header syntax.
        let value = content_disposition("a\"b\r\nc\\d;e.txt");
        assert!(!value.contains('\r'), "{value}");
        assert!(!value.contains('\n'), "{value}");
        assert_eq!(value.matches('"').count(), 2, "{value}");
        assert!(value.contains("filename=\"a_b__c_d_e.txt\""), "{value}");
        assert!(value.contains("%0D%0A"), "{value}");
    }

    #[test]
    fn content_disposition_never_has_an_empty_fallback() {
        for name in ["", "   "] {
            let value = content_disposition(name);
            assert!(value.contains("filename=\"download\""), "{name:?}: {value}");
        }
        for name in ["😀", "\"\""] {
            let value = content_disposition(name);
            let fallback = value
                .split("filename=\"")
                .nth(1)
                .and_then(|rest| rest.split('"').next())
                .unwrap();
            assert!(!fallback.trim().is_empty(), "{name:?}: {value}");
        }
    }

    #[tokio::test]
    async fn download_headers_are_hardened() {
        let dir = fixture();
        std::fs::write(dir.path().join("报告 2024.txt"), "hi\n").unwrap();
        let app = app(state(dir.path(), false, 0, 0));
        let (status, headers, _) = call(
            app,
            Method::GET,
            "/%E6%8A%A5%E5%91%8A%202024.txt?download=1",
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let disposition = headers
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap();
        assert!(disposition.contains("attachment"), "{disposition}");
        assert!(disposition.contains("filename*=UTF-8''"), "{disposition}");
        assert_eq!(headers.get("X-Content-Type-Options").unwrap(), "nosniff");
        assert_eq!(headers.get(header::CACHE_CONTROL).unwrap(), "no-store");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn symlink_escape_is_forbidden() {
        use std::os::unix::fs::symlink;
        let dir = fixture();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("secret.txt"), "secret").unwrap();
        symlink(
            outside.path().join("secret.txt"),
            dir.path().join("escape.txt"),
        )
        .unwrap();
        symlink(outside.path(), dir.path().join("escape-dir")).unwrap();

        let app = app(state(dir.path(), false, 0, 0));
        let (status, _, body) = call(app.clone(), Method::GET, "/escape.txt").await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert!(!String::from_utf8_lossy(&body).contains("secret"));

        let (status, _, _) = call(app, Method::GET, "/escape-dir/secret.txt").await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn render_cache_keeps_rel_for_symlink_aliases() {
        use std::os::unix::fs::symlink;
        let dir = fixture();
        std::fs::write(
            dir.path().join("sub").join("pic.md"),
            "# pic\n\n![p](pic.png)\n",
        )
        .unwrap();
        std::fs::write(dir.path().join("sub").join("pic.png"), b"png").unwrap();
        symlink(
            dir.path().join("sub").join("pic.md"),
            dir.path().join("alias.md"),
        )
        .unwrap();
        let app = app(state(dir.path(), false, 0, 0));
        let (status, _, body) = call(app.clone(), Method::GET, "/sub/pic.md").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("src=\"/sub/pic.png\""), "{html}");
        let (status, _, body) = call(app, Method::GET, "/alias.md").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("src=\"/pic.png\""), "{html}");
        assert!(!html.contains("src=\"/sub/pic.png\""), "{html}");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn symlink_inside_root_is_allowed() {
        use std::os::unix::fs::symlink;
        let dir = fixture();
        symlink(dir.path().join("a.md"), dir.path().join("alias.md")).unwrap();
        let app = app(state(dir.path(), false, 0, 0));
        let (status, _, body) = call(app, Method::GET, "/alias.md").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("<h1 id=\"hi\""), "{html}");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn nav_skips_unreadable_directories() {
        use std::os::unix::fs::PermissionsExt;
        let dir = fixture();
        let locked = dir.path().join("locked");
        std::fs::create_dir(&locked).unwrap();
        std::fs::write(locked.join("secret.md"), "secret\n").unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
        let app = app(state(dir.path(), false, 0, 0));
        let (status, _, body) = call(app, Method::GET, "/_nav?__mirador=nav").await;
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(status, StatusCode::OK);
        let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(payload["partial"], true);
        assert!(
            payload["tree"]
                .as_array()
                .unwrap()
                .iter()
                .any(|node| node["name"] == "a.md")
        );
        assert!(!payload["tree"].as_array().unwrap().iter().any(|node| {
            node["name"] == "locked"
                && node["children"]
                    .as_array()
                    .is_some_and(|children| !children.is_empty())
        }));
    }

    #[tokio::test]
    async fn nav_endpoint_lists_preloaded_tree_without_hidden_dirs() {
        let dir = fixture();
        std::fs::create_dir(dir.path().join(".hidden")).unwrap();
        std::fs::write(dir.path().join(".hidden").join("h.md"), "# hidden\n").unwrap();
        let app = app(state(dir.path(), false, 0, 0));
        let (status, headers, body) = call(app, Method::GET, "/_nav?__mirador=nav").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("application/json")
        );
        let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(
            payload["root"],
            dir.path().file_name().unwrap().to_str().unwrap()
        );
        let tree = payload["tree"].as_array().unwrap();
        assert_eq!(tree[0]["type"], "dir", "directories sort first");
        assert!(
            tree.iter()
                .any(|node| node["name"] == "img.png" && node["file_kind"] == "image")
        );
        assert!(
            tree.iter()
                .any(|node| node["name"] == "bin.dat" && node["file_kind"] == "binary")
        );
        let sub = tree.iter().find(|node| node["name"] == "sub").unwrap();
        assert!(
            sub["children"]
                .as_array()
                .unwrap()
                .iter()
                .any(|node| node["name"] == "c.md")
        );
        assert!(!body.windows(8).any(|window| window == b".hidden"));

        let safe_app = super::app(state(dir.path(), true, 0, 0));
        let (status, _, safe_body) = call(safe_app, Method::GET, "/_nav?__mirador=nav").await;
        assert_eq!(status, StatusCode::OK);
        assert!(!safe_body.windows(7).any(|window| window == b"bin.dat"));
        assert!(safe_body.windows(7).any(|window| window == b"img.png"));
    }

    #[tokio::test]
    async fn nav_preloads_three_levels_and_lazy_loads_deeper() {
        let dir = fixture();
        let root = dir.path();
        let level3 = root.join("l1/l2/l3");
        std::fs::create_dir_all(level3.join("l4")).unwrap();
        std::fs::write(level3.join("sibling.md"), "# sibling\n").unwrap();
        std::fs::write(level3.join("l4").join("deep.md"), "# deep\n").unwrap();
        let app = app(state(root, false, 0, 0));

        let (status, headers, body) = call(app.clone(), Method::GET, "/_nav?__mirador=nav").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(headers.get(header::CACHE_CONTROL).unwrap(), "no-store");
        let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let tree = payload["tree"].as_array().unwrap();
        let l3 = nav_child(nav_child(nav_find(tree, "l1"), "l2"), "l3");
        assert!(
            l3.get("children").is_none(),
            "level 3 must be a placeholder"
        );
        assert!(
            !String::from_utf8_lossy(&body).contains("deep.md"),
            "level 4 must not be preloaded"
        );

        let (status, _, body) =
            call(app.clone(), Method::GET, "/_nav?__mirador=nav&dir=l1/l2/l3").await;
        assert_eq!(status, StatusCode::OK);
        let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let nodes = payload["nodes"].as_array().unwrap();
        let l4 = nav_find(nodes, "l4");
        assert!(
            l4.get("children").is_none(),
            "lazy response is one level only"
        );
        assert!(nav_find(nodes, "sibling.md")["type"] == "file");
        assert!(
            !String::from_utf8_lossy(&body).contains("deep.md"),
            "lazy response must not include grandchildren"
        );

        let (status, _, body) = call(app, Method::GET, "/_nav?__mirador=nav&dir=l1/l2/l3/l4").await;
        assert_eq!(status, StatusCode::OK);
        let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let nodes = payload["nodes"].as_array().unwrap();
        assert!(nav_find(nodes, "deep.md")["type"] == "file");
    }

    #[tokio::test]
    async fn nav_active_spine_reveals_deep_current_file() {
        let dir = fixture();
        let root = dir.path();
        let level4 = root.join("l1/l2/l3/l4");
        std::fs::create_dir_all(level4.join("other")).unwrap();
        std::fs::write(level4.join("deep.md"), "# deep\n").unwrap();
        let app = app(state(root, false, 0, 0));

        let (status, _, body) = call(
            app.clone(),
            Method::GET,
            "/_nav?__mirador=nav&active=l1/l2/l3/l4/deep.md",
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let tree = payload["tree"].as_array().unwrap();
        let l4 = nav_child(nav_child(nav_child(nav_find(tree, "l1"), "l2"), "l3"), "l4");
        let children = l4["children"].as_array().unwrap();
        assert!(nav_find(children, "deep.md")["type"] == "file");
        let other = nav_find(children, "other");
        assert!(
            other.get("children").is_none(),
            "siblings off the active spine stay lazy"
        );

        let (status, _, body) = call(
            app,
            Method::GET,
            "/_nav?__mirador=nav&active=../../outside.md",
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert!(!String::from_utf8_lossy(&body).contains("outside.md"));
    }

    #[tokio::test]
    async fn nav_lazy_dir_rejects_unsafe_paths() {
        let dir = fixture();
        let root = dir.path();
        std::fs::create_dir_all(root.join("l1/l2")).unwrap();
        std::fs::write(root.join("l1/l2/x.md"), "# x\n").unwrap();
        std::fs::create_dir_all(root.join(".hidden")).unwrap();
        std::fs::create_dir_all(root.join("node_modules")).unwrap();
        let app = app(state(root, false, 0, 0));

        for uri in [
            "/_nav?__mirador=nav&dir=..",
            "/_nav?__mirador=nav&dir=../",
            "/_nav?__mirador=nav&dir=l1/../../",
            "/_nav?__mirador=nav&dir=/etc",
            "/_nav?__mirador=nav&dir=a.md",
            "/_nav?__mirador=nav&dir=.hidden",
            "/_nav?__mirador=nav&dir=node_modules",
            "/_nav?__mirador=nav&dir=l1%5C..",
            "/_nav?__mirador=nav&dir=l1%00",
        ] {
            let (status, _, body) = call(app.clone(), Method::GET, uri).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
            assert!(
                !String::from_utf8_lossy(&body).contains("x.md"),
                "{uri} leaked a child"
            );
        }

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let outside = tempfile::tempdir().unwrap();
            std::fs::write(outside.path().join("secret.md"), "secret\n").unwrap();
            symlink(outside.path(), root.join("outside")).unwrap();
            symlink(root.join("l1"), root.join("link")).unwrap();
            for uri in [
                "/_nav?__mirador=nav&dir=outside",
                "/_nav?__mirador=nav&dir=link",
            ] {
                let (status, _, _) = call(app.clone(), Method::GET, uri).await;
                assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
            }
        }
    }

    #[tokio::test]
    async fn nav_lazy_dir_keeps_safe_and_hidden_rules() {
        let dir = fixture();
        let root = dir.path();
        let sub = root.join("sub");
        std::fs::create_dir_all(sub.join(".hidden-dir")).unwrap();
        std::fs::create_dir_all(sub.join("node_modules")).unwrap();
        std::fs::write(sub.join("notes.txt"), "text\n").unwrap();
        std::fs::write(sub.join(".hidden-dir/h.md"), "# h\n").unwrap();
        std::fs::write(sub.join("node_modules/n.md"), "# n\n").unwrap();
        std::fs::write(sub.join("pic.png"), b"\x89PNG\r\n\x1a\n").unwrap();

        let safe_app = app(state(root, true, 0, 0));
        let (status, _, body) = call(safe_app, Method::GET, "/_nav?__mirador=nav&dir=sub").await;
        assert_eq!(status, StatusCode::OK);
        let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let names: Vec<&str> = payload["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|node| node["name"].as_str().unwrap())
            .collect();
        assert!(names.contains(&"c.md"));
        assert!(names.contains(&"pic.png"));
        assert!(!names.contains(&"notes.txt"));
        assert!(!names.contains(&".hidden-dir"));
        assert!(!names.contains(&"node_modules"));

        let full_app = app(state(root, false, 0, 0));
        let (status, _, body) = call(full_app, Method::GET, "/_nav?__mirador=nav&dir=sub").await;
        assert_eq!(status, StatusCode::OK);
        let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let names: Vec<&str> = payload["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|node| node["name"].as_str().unwrap())
            .collect();
        assert!(names.contains(&"notes.txt"));
        assert!(!names.contains(&".hidden-dir"));
        assert!(!names.contains(&"node_modules"));
    }

    #[tokio::test]
    async fn nav_lazy_dir_decodes_percent_encoded_names() {
        let dir = fixture();
        let root = dir.path();
        std::fs::create_dir_all(root.join("my dir")).unwrap();
        std::fs::write(root.join("my dir").join("中文.md"), "# 中文\n").unwrap();
        let app = app(state(root, false, 0, 0));
        let (status, _, body) = call(app, Method::GET, "/_nav?__mirador=nav&dir=my%20dir").await;
        assert_eq!(status, StatusCode::OK);
        assert!(String::from_utf8_lossy(&body).contains("中文.md"));
    }

    #[tokio::test]
    async fn csp_levels() {
        let dir = fixture();
        let strict = app(state(dir.path(), false, 0, 0));
        let (_, headers, _) = call(strict.clone(), Method::GET, "/").await;
        let csp = headers
            .get("Content-Security-Policy")
            .unwrap()
            .to_str()
            .unwrap();
        assert!(csp.contains("script-src 'nonce-"));
        assert!(csp.contains("form-action 'self'"));
        assert!(csp.contains("connect-src 'self'"));
        assert!(csp.contains("frame-src 'none'"));
        assert!(csp.contains("worker-src 'self'"));
        assert!(!csp.contains("'self' 'nonce"));

        let (_, headers, _) = call(strict, Method::GET, "/").await;
        let csp2 = headers
            .get("Content-Security-Policy")
            .unwrap()
            .to_str()
            .unwrap();
        assert_ne!(nonce_of(csp), nonce_of(csp2));

        let allow_http = app(state(dir.path(), false, 0, 1));
        let (_, headers, _) = call(allow_http, Method::GET, "/").await;
        let csp = headers
            .get("Content-Security-Policy")
            .unwrap()
            .to_str()
            .unwrap();
        assert!(csp.contains("http:"));

        let allow_local = app(state(dir.path(), false, 0, 3));
        let (_, headers, _) = call(allow_local, Method::GET, "/").await;
        let csp = headers
            .get("Content-Security-Policy")
            .unwrap()
            .to_str()
            .unwrap();
        assert!(csp.contains("http://localhost:*"));

        let disabled = app(state(dir.path(), false, 0, 2));
        let (_, headers, _) = call(disabled, Method::GET, "/").await;
        assert!(!headers.contains_key("Content-Security-Policy"));
    }

    fn nonce_of(csp: &str) -> &str {
        csp.split("script-src 'nonce-")
            .nth(1)
            .and_then(|rest| rest.split('\'').next())
            .unwrap()
    }

    #[test]
    fn search_resumes_in_batches_from_cursor() {
        let dir = tempfile::tempdir().unwrap();
        for index in 0..45 {
            std::fs::write(
                dir.path().join(format!("doc-{index:02}.md")),
                format!("# needle {index}\n"),
            )
            .unwrap();
        }
        let first = search_files(dir.path(), "needle", 0, false, None, 0, true);
        assert_eq!(first.groups.len(), SEARCH_MAX_GROUPS);
        assert!(first.more, "first batch should stop at the group limit");
        assert!(first.next_cursor > 0);
        let second = search_files(
            dir.path(),
            "needle",
            0,
            false,
            None,
            first.next_cursor,
            true,
        );
        assert_eq!(second.groups.len(), 5);
        assert!(!second.more, "second batch should reach the end");
        assert_eq!(first.groups.len() + second.groups.len(), 45);
    }

    #[tokio::test]
    async fn search_groups_docs_text_and_files() {
        let dir = fixture();
        let app = app(state(dir.path(), false, 0, 0));
        let (status, _, body) = call(
            app.clone(),
            Method::GET,
            "/search?__mirador=search&q=second",
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("a.md"), "{html}");
        assert!(
            html.contains("class=\"result-head\" href=\"/a.md\""),
            "{html}"
        );
        assert!(html.contains("href=\"/a.md#L3\""), "{html}");
        assert!(html.contains("1 条结果"), "{html}");
        assert!(!html.contains("打开文档"), "{html}");
        assert!(!html.contains("源码 Ln"), "{html}");
        assert!(!html.contains("命中"), "{html}");
        assert!(!html.contains("实时扫描"), "{html}");
        assert!(!html.contains("?raw=1#L3"), "{html}");

        let (_, _, body) = call(app.clone(), Method::GET, "/search?__mirador=search&q=hello").await;
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("b.txt"), "{html}");
        assert!(html.contains("href=\"/b.txt#L1\""), "{html}");
        assert!(!html.contains("源码 Ln"), "{html}");

        let (_, _, body) = call(
            app.clone(),
            Method::GET,
            "/search?__mirador=search&q=fn%20main",
        )
        .await;
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("code.rs"), "{html}");
        assert!(html.contains("href=\"/code.rs#L1\""), "{html}");
        assert!(!html.contains("源码 Ln"), "{html}");

        let (_, _, body) = call(
            app.clone(),
            Method::GET,
            "/search?__mirador=search&q=img.png",
        )
        .await;
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("img.png"), "{html}");
        assert!(
            html.contains("class=\"result-head\" href=\"/img.png\""),
            "{html}"
        );
        assert!(!html.contains("文件名命中"), "{html}");

        let (_, _, body) = call(app.clone(), Method::GET, "/search?__mirador=search&q=zzz").await;
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("没有找到相关内容"), "{html}");

        let (status, _, _) = call(app, Method::GET, "/search?__mirador=search").await;
        assert_eq!(status, StatusCode::OK);
    }

    #[tokio::test]
    async fn safe_search_skips_blocked_files() {
        let dir = fixture();
        let app = app(state(dir.path(), true, 0, 0));
        let (_, _, body) = call(app.clone(), Method::GET, "/search?__mirador=search&q=hello").await;
        let html = String::from_utf8(body).unwrap();
        assert!(!html.contains("b.txt"), "{html}");
        assert!(
            html.contains("0 个文件") && html.contains("0 条结果"),
            "{html}"
        );

        let (_, _, body) = call(app, Method::GET, "/search?__mirador=search&q=second").await;
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("a.md"), "{html}");
    }

    #[test]
    fn wasm_uses_the_webassembly_mime() {
        assert_eq!(guess_binary_mime("wasm"), "application/wasm");
        assert_eq!(guess_binary_mime("WASM"), "application/wasm");
    }

    #[test]
    fn raw_mime_prefers_the_real_extension() {
        let text = FileInfo {
            kind: Kind::Text,
            mime: "text/plain; charset=utf-8".to_string(),
        };
        assert_eq!(
            raw_mime(Path::new("chapter.xhtml"), &text),
            "application/xhtml+xml"
        );
        assert_eq!(raw_mime(Path::new("app.wasm"), &text), "application/wasm");
        assert_eq!(
            raw_mime(Path::new("README"), &text),
            "text/plain; charset=utf-8"
        );
    }

    #[test]
    fn file_size_display_starts_at_kb() {
        assert_eq!(format_size(0), "0 KB");
        assert_eq!(format_size(1), "<1 KB");
        assert_eq!(format_size(1023), "<1 KB");
        assert_eq!(format_size(1024), "1 KB");
        assert_eq!(format_size(1536), "1.5 KB");
        assert_eq!(format_size(3985), "3.9 KB");
        assert_eq!(format_size(19442), "19 KB");
        assert_eq!(format_size(1024 * 1024 - 1), "1 MB");
        assert_eq!(format_size(1024 * 1024), "1 MB");
        assert_eq!(format_size(20 * 1024 * 1024), "20 MB");
        assert_eq!(format_size(1024 * 1024 * 1024), "1 GB");
    }

    #[test]
    fn source_language_labels_are_friendly() {
        let md = FileInfo {
            kind: Kind::Markdown,
            mime: String::new(),
        };
        let text = FileInfo {
            kind: Kind::Text,
            mime: String::new(),
        };
        assert_eq!(source_language_label(Path::new("a.md"), &md), "Markdown");
        assert_eq!(
            source_language_label(Path::new("a.markdown"), &text),
            "Markdown"
        );
        assert_eq!(source_language_label(Path::new("a.mdx"), &text), "MDX");
        assert_eq!(source_language_label(Path::new("a.rs"), &text), "Rust");
        assert_eq!(source_language_label(Path::new("a.xhtml"), &text), "XHTML");
        assert_eq!(
            source_language_label(Path::new("MANIFEST.MF"), &text),
            "Manifest"
        );
        assert_eq!(
            source_language_label(Path::new("a.ts"), &text),
            "TypeScript"
        );
        assert_eq!(source_language_label(Path::new("a.txt"), &text), "文本");
        assert_eq!(
            source_language_label(Path::new("Makefile"), &text),
            "Makefile"
        );
    }

    #[tokio::test]
    async fn no_search_disables_route_and_box() {
        let dir = fixture();
        let app = app(AppState::new(
            std::fs::canonicalize(dir.path()).unwrap(),
            false,
            true,
            0,
            TrustState::new(true, 0),
        ));
        let (status, _, _) = call(
            app.clone(),
            Method::GET,
            "/search?__mirador=search&q=second",
        )
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        let (_, _, body) = call(app, Method::GET, "/").await;
        let html = String::from_utf8(body).unwrap();
        assert!(!html.contains("class=\"search\""));
    }

    #[tokio::test]
    async fn render_cache_invalidates_on_mtime_and_size() {
        let dir = fixture();
        let app = app(state(dir.path(), false, 0, 0));
        let (_, _, body) = call(app.clone(), Method::GET, "/a.md").await;
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("<h1 id=\"hi\""), "{html}");

        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(dir.path().join("a.md"), "# changed\n").unwrap();

        let (_, _, body) = call(app, Method::GET, "/a.md").await;
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("<h1 id=\"changed\""), "{html}");
        assert!(!html.contains("<h1 id=\"hi\""), "{html}");
    }

    #[tokio::test]
    async fn internal_routes_require_marker_and_real_files_win() {
        let dir = fixture();
        std::fs::write(dir.path().join("search"), "a real search file\n").unwrap();
        std::fs::write(dir.path().join("_nav"), "a real nav file\n").unwrap();
        std::fs::create_dir(dir.path().join("_assets")).unwrap();
        std::fs::write(
            dir.path().join("_assets").join("app.css"),
            "a real app css\n",
        )
        .unwrap();
        let app = app(state(dir.path(), false, 0, 0));

        let (status, _, body) = call(app.clone(), Method::GET, "/search").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("a real search file"), "{html}");
        assert!(html.contains("<h1>search</h1>"), "{html}");

        let (status, _, body) =
            call(app.clone(), Method::GET, "/search?__mirador=search&q=hello").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("class=\"search-page-form\""), "{html}");
        assert!(!html.contains("a real search file"), "{html}");

        let (status, _, body) = call(app.clone(), Method::GET, "/_nav").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("a real nav file"), "{html}");

        let (status, headers, body) = call(app.clone(), Method::GET, "/_nav?__mirador=nav").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("application/json")
        );
        assert!(String::from_utf8(body).unwrap().contains("\"tree\""));

        let (status, headers, body) = call(app.clone(), Method::GET, "/_assets/app.css").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("text/html")
        );
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("a real app css"), "{html}");

        let (status, headers, body) =
            call(app.clone(), Method::GET, "/_assets/app.css?__mirador=asset").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("text/css")
        );
        assert!(!String::from_utf8(body).unwrap().contains("a real app css"));

        let (status, _, _) = call(app, Method::GET, "/_assets/highlight.js").await;
        assert_eq!(status, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn font_assets_and_versioned_app_css() {
        let dir = fixture();
        let app = app(state(dir.path(), false, 0, 0));
        for (name, min_len) in [
            ("roboto-latin-wght-normal.woff2", 30_000usize),
            ("roboto-latin-wght-italic.woff2", 30_000),
            ("roboto-mono-latin-wght-normal.woff2", 20_000),
            ("material-symbols-rounded.woff2", 4_000_000),
            ("material-symbols-rounded-ui.woff2", 20_000),
        ] {
            let path = format!("/_assets/{name}?__mirador=asset");
            let (status, headers, body) = call(app.clone(), Method::GET, &path).await;
            assert_eq!(status, StatusCode::OK, "{name}");
            assert_eq!(
                headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
                "font/woff2",
                "{name}"
            );
            assert_eq!(
                headers
                    .get(header::CACHE_CONTROL)
                    .unwrap()
                    .to_str()
                    .unwrap(),
                "public, max-age=31536000, immutable",
                "{name}"
            );
            assert!(body.len() > min_len, "{name}: {}", body.len());
            assert!(body.starts_with(b"wOF2"), "{name}");
            let unmarked = format!("/_assets/{name}");
            let (status, _, _) = call(app.clone(), Method::GET, &unmarked).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{name} without marker");
        }
        let (status, headers, body) =
            call(app.clone(), Method::GET, "/_assets/app.css?__mirador=asset").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
            "text/css; charset=utf-8"
        );
        let css = String::from_utf8(body).unwrap();
        assert!(!css.contains("__MIRADOR_ASSET_VERSION__"));
        assert!(!css.contains("mirador.invalid"));
        let version = crate::assets::asset_version();
        for name in [
            "roboto-latin-wght-normal.woff2",
            "roboto-latin-wght-italic.woff2",
            "roboto-mono-latin-wght-normal.woff2",
            "material-symbols-rounded.woff2",
            "material-symbols-rounded-ui.woff2",
        ] {
            assert!(
                css.contains(&format!("/_assets/{name}?__mirador=asset&v={version}")),
                "missing versioned font url {name}"
            );
        }
        assert!(css.contains("@font-face"));
    }

    #[tokio::test]
    async fn assets_and_source_highlight_class() {
        let dir = fixture();
        let app = app(state(dir.path(), false, 0, 0));
        let (status, headers, body) = call(
            app.clone(),
            Method::GET,
            "/_assets/highlight.js?__mirador=asset",
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("text/javascript")
        );
        assert!(body.len() > 1000);

        let (status, _, _) = call(
            app.clone(),
            Method::GET,
            "/_assets/highlight.css?__mirador=asset",
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let (status, _, _) = call(
            app.clone(),
            Method::GET,
            "/_assets/markdown.css?__mirador=asset",
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let (status, _, _) =
            call(app.clone(), Method::GET, "/_assets/app.css?__mirador=asset").await;
        assert_eq!(status, StatusCode::OK);
        let (status, headers, body) =
            call(app.clone(), Method::GET, "/_assets/app.js?__mirador=asset").await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("text/javascript")
        );
        assert!(body.len() > 10_000);

        let (_, _, body) = call(app.clone(), Method::GET, "/a.md").await;
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("/_assets/markdown.css?__mirador=asset"));
        assert!(!html.contains("/_assets/highlight.js?__mirador=asset"));
        assert!(html.contains("/_assets/app.css?__mirador=asset"));
        assert!(html.contains("name=\"description\""));
        assert!(html.contains("/_assets/app.js?__mirador=asset"));
        assert!(html.contains("rel=\"icon\" href=\"data:,\""));
        assert!(!html.contains("favicon."));
        assert!(html.contains("class=\"icon-btn brand\""));
        assert!(html.contains("data-icon=\"home\""));
        for name in [
            "roboto-latin-wght-normal.woff2",
            "roboto-latin-wght-italic.woff2",
            "roboto-mono-latin-wght-normal.woff2",
            "material-symbols-rounded-ui.woff2",
        ] {
            assert!(
                html.contains(&format!(
                    "rel=\"preload\" href=\"/_assets/{name}?__mirador=asset&v={}\" as=\"font\" type=\"font/woff2\" crossorigin",
                    crate::assets::asset_version()
                )),
                "missing preload for {name}"
            );
        }
        assert!(html.contains(&format!(
            "__mirador=asset&v={}",
            crate::assets::asset_version()
        )));
        assert!(html.contains("nonce="));

        let (_, _, body) = call(app, Method::GET, "/code.rs").await;
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("/_assets/highlight.js?__mirador=asset"));
        assert!(html.contains("class=\"language-rust\""));
    }

    #[tokio::test]
    async fn directory_zip_normalizes_traversal_prefix() {
        let dir = fixture();
        let app = app(state(dir.path(), false, 0, 0));
        let (status, _, body) = call(app.clone(), Method::GET, "/sub/../?download=zip").await;
        assert_eq!(status, StatusCode::OK);
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(body)).unwrap();
        let names = (0..archive.len())
            .map(|index| archive.by_index(index).unwrap().name().unwrap().to_string())
            .collect::<Vec<_>>();
        assert!(
            names
                .iter()
                .all(|name| !name.contains("..") && !name.starts_with('/')),
            "{names:?}"
        );
        assert!(
            names.iter().any(|name| name.ends_with("/a.md")),
            "{names:?}"
        );

        let (status, _, body) =
            call(app.clone(), Method::GET, "/sub/../?download=zip&prepare=1").await;
        assert_eq!(status, StatusCode::OK);
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let token = json["token"].as_str().unwrap();
        let (status, _, body) = call(
            app,
            Method::GET,
            &format!("/sub/../?download=zip&token={token}"),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert!(body.starts_with(b"PK"));
    }

    #[tokio::test]
    async fn html_subresource_keeps_origin_handoff_and_safe_source() {
        let dir = fixture();
        let untrusted = app(state_untrusted(dir.path(), false, 0, 0).with_html_port(Some(8001)));
        for dest in ["empty", "script"] {
            let (status, headers, _) = call_with_headers(
                untrusted.clone(),
                Method::GET,
                "/page.html",
                &[("Host", "localhost:8000"), ("Sec-Fetch-Dest", dest)],
            )
            .await;
            assert_eq!(status, StatusCode::FOUND, "{dest}");
            assert_eq!(
                headers.get(header::LOCATION).unwrap().to_str().unwrap(),
                "http://localhost:8001/page.html"
            );
        }
        let safe = app(state(dir.path(), true, 0, 0));
        let (status, _, body) = call_with_headers(
            safe,
            Method::GET,
            "/page.html",
            &[("Sec-Fetch-Dest", "script")],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("data-page=\"source\""), "{html}");
        assert!(!html.contains("<h1>Page</h1>"), "{html}");
    }

    #[tokio::test]
    async fn directory_redirect_never_emits_protocol_relative_location() {
        assert_eq!(directory_redirect_location("sub", None), "/sub/");
        assert_eq!(directory_redirect_location("", None), "/");
        assert_eq!(directory_redirect_location("sub", Some("a=1")), "/sub/?a=1");
        let dir = fixture();
        let app = app(state(dir.path(), false, 0, 0));
        let (status, headers, _) = call(app, Method::GET, "//sub").await;
        if status == StatusCode::MOVED_PERMANENTLY {
            assert_eq!(headers.get(header::LOCATION).unwrap(), "/sub/");
        }
    }

    #[test]
    fn loggable_uri_redacts_open_token_and_access() {
        let uri: Uri = "/x?open=abc&token=def&access=ghi&q=1".parse().unwrap();
        let logged = loggable_uri(&uri);
        assert_eq!(logged, "/x?open=***&token=***&access=***&q=1");
        let uri: Uri = "/x?TOKEN=secret&open=x&ACCESS=hidden".parse().unwrap();
        let logged = loggable_uri(&uri);
        assert!(!logged.contains("secret"));
        assert!(!logged.contains("hidden"));
        assert!(!logged.contains("open=x"));
    }

    #[test]
    fn open_and_zip_token_quotas_are_bounded() {
        let state = state(Path::new(env!("CARGO_MANIFEST_DIR")), false, 0, 0);
        for index in 0..(MAX_OPEN_TOKENS + 40) {
            let _ = state.store_token(&format!("doc-{index}.md"));
        }
        assert!(state.tokens.lock().unwrap().len() <= MAX_OPEN_TOKENS);

        let temp = tempfile::NamedTempFile::new().unwrap();
        let path: &Path = temp.path();
        let mut old_paths = Vec::new();
        for index in 0..(MAX_ZIP_TOKENS + 2) {
            let file = tempfile::NamedTempFile::new().unwrap();
            let temp_path = file.into_temp_path();
            old_paths.push(temp_path.to_path_buf());
            assert!(
                state
                    .store_zip_token("doc.md", format!("{index}.zip"), temp_path, 16)
                    .is_some()
            );
        }
        assert!(state.zip_tokens.lock().unwrap().len() <= MAX_ZIP_TOKENS);
        assert!(!old_paths[0].exists());
        let _ = path;
        let file = tempfile::NamedTempFile::new().unwrap();
        let temp_path = file.into_temp_path();
        assert!(
            state
                .store_zip_token(
                    "doc.md",
                    "big.zip".to_string(),
                    temp_path,
                    MAX_ZIP_TEMP_BYTES + 1
                )
                .is_none()
        );
    }

    #[tokio::test]
    async fn archive_nested_directories_have_no_folder_zip() {
        let dir = archive_fixture();
        let app = app(state(dir.path(), false, 0, 0));
        for uri in ["/sample.zip/", "/sample.zip/docs/"] {
            let (status, _, body) = call(app.clone(), Method::GET, uri).await;
            assert_eq!(status, StatusCode::OK);
            let html = String::from_utf8(body).unwrap();
            assert!(!html.contains("data-zip"), "{uri}: {html}");
            assert!(!html.contains("download=zip"), "{uri}: {html}");
        }
    }

    #[test]
    fn tls_listener_idle_connection_does_not_block_plain_redirect() {
        #[derive(Debug)]
        struct NoCert;
        impl rustls::server::ResolvesServerCert for NoCert {
            fn resolve(
                &self,
                _hello: rustls::server::ClientHello<'_>,
            ) -> Option<Arc<rustls::sign::CertifiedKey>> {
                None
            }
        }
        let runtime = tokio::runtime::Runtime::new().unwrap();
        runtime.block_on(async {
            #[allow(deprecated)]
            let provider = Arc::new(rustls::crypto::ring::default_provider());
            let config = rustls::ServerConfig::builder_with_provider(provider)
                .with_safe_default_protocol_versions()
                .unwrap()
                .with_no_client_auth()
                .with_cert_resolver(Arc::new(NoCert));
            let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(config));
            let tcp = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = tcp.local_addr().unwrap();
            let mut listener = TlsListener::new(tcp, acceptor);
            let accept_task = tokio::spawn(async move {
                let _ = listener.accept().await;
            });
            let idle = tokio::net::TcpStream::connect(addr).await.unwrap();
            tokio::time::sleep(Duration::from_millis(50)).await;
            let mut plain = tokio::net::TcpStream::connect(addr).await.unwrap();
            plain
                .write_all(b"GET /x HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
                .await
                .unwrap();
            let mut response = Vec::new();
            tokio::time::timeout(Duration::from_secs(2), plain.read_to_end(&mut response))
                .await
                .expect("plain HTTP connection must not be blocked by an idle peer")
                .unwrap();
            let text = String::from_utf8_lossy(&response);
            assert!(text.contains("308 Permanent Redirect"), "{text}");
            drop(idle);
            accept_task.abort();
        });
    }

    #[tokio::test]
    async fn source_page_copy_charset_and_lite_download_policy() {
        let dir = fixture();
        let gbk = encoding_rs::GBK.encode("中文\n").0.into_owned();
        std::fs::write(dir.path().join("gbk-copy.txt"), &gbk).unwrap();
        let trusted = app(state(dir.path(), false, 0, 0));
        let (_, _, body) = call(trusted, Method::GET, "/gbk-copy.txt").await;
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("data-charset=\"GBK\""), "{html}");
        assert!(!html.contains("?download=1"), "{html}");

        let lite = app(state(dir.path(), false, 1, 0));
        let (_, _, body) = call(lite, Method::GET, "/b.txt").await;
        let html = String::from_utf8(body).unwrap();
        if html.contains("data-source-lite=\"1\"") {
            assert!(html.contains("b.txt?download=1"), "{html}");
        }
    }

    #[test]
    fn size_display_and_form_fields_parse_units() {
        assert_eq!(split_size_display("0"), ("0".to_string(), "B".to_string()));
        assert_eq!(
            split_size_display("11K"),
            ("11".to_string(), "K".to_string())
        );
        assert_eq!(
            split_size_display("50m"),
            ("50".to_string(), "M".to_string())
        );
        assert_eq!(split_size_display("2G"), ("2".to_string(), "G".to_string()));
        assert_eq!(
            split_size_display("512"),
            ("512".to_string(), "B".to_string())
        );

        let dir = fixture();
        let root = std::fs::canonicalize(dir.path()).unwrap();
        let mut form = HashMap::new();
        form.insert("host".to_string(), "127.0.0.1".to_string());
        form.insert("port".to_string(), "8080".to_string());
        form.insert("port_tries".to_string(), "0".to_string());
        form.insert("root".to_string(), root.to_string_lossy().to_string());
        form.insert("max_preview_value".to_string(), "20".to_string());
        form.insert("max_preview_unit".to_string(), "m".to_string());
        form.insert("export_max_bytes_value".to_string(), "0".to_string());
        form.insert("export_max_bytes_unit".to_string(), "G".to_string());
        form.insert("export_max_pages".to_string(), "200".to_string());
        form.insert("export_max_depth".to_string(), "16".to_string());
        let stored = settings_from_form(&form).expect("valid structured size fields");
        assert_eq!(stored.max_preview.as_deref(), Some("20M"));
        assert_eq!(stored.export_max_bytes.as_deref(), Some("0"));

        form.insert("max_preview_value".to_string(), "512".to_string());
        form.insert("max_preview_unit".to_string(), "B".to_string());
        let stored = settings_from_form(&form).expect("bare byte size");
        assert_eq!(stored.max_preview.as_deref(), Some("512"));

        form.insert("max_preview_value".to_string(), "25Msdhjsad".to_string());
        let error = settings_from_form(&form).expect_err("invalid numeric value");
        assert!(error.contains("0 或正整数"), "{error}");
        form.insert("max_preview_value".to_string(), "".to_string());
        let error = settings_from_form(&form).expect_err("empty numeric value");
        assert!(error.contains("不能为空"), "{error}");
        form.insert("max_preview_value".to_string(), "12".to_string());
        form.insert("max_preview_unit".to_string(), "T".to_string());
        let error = settings_from_form(&form).expect_err("invalid unit");
        assert!(error.contains("单位必须是 B/K/M/G"), "{error}");
    }

    #[test]
    fn managed_tls_cleanup_removes_only_profile_files() {
        let dir = fixture();
        let tls_dir = dir.path().join("tls");
        std::fs::create_dir_all(&tls_dir).unwrap();
        std::fs::write(tls_dir.join("cert.pem"), "cert").unwrap();
        std::fs::write(tls_dir.join("key.pem"), "key").unwrap();
        std::fs::write(tls_dir.join("keep.txt"), "external").unwrap();
        remove_managed_tls_files(&tls_dir);
        assert!(!tls_dir.join("cert.pem").exists());
        assert!(!tls_dir.join("key.pem").exists());
        assert!(tls_dir.join("keep.txt").exists());
    }

    #[tokio::test]
    async fn directory_href_escapes_ampersand_filenames() {
        let dir = fixture();
        std::fs::write(dir.path().join("a&amp;b.txt"), "amp\n").unwrap();
        let app = app(state(dir.path(), false, 0, 0));
        let (status, _, body) = call(app.clone(), Method::GET, "/").await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("href=\"/a&amp;amp;b.txt\""), "{html}");
        let (status, _, body) = call(app, Method::GET, "/a&amp;b.txt").await;
        assert_eq!(status, StatusCode::OK);
        assert!(String::from_utf8(body).unwrap().contains("amp"));
    }

    fn explicit(fields: &[&str]) -> HashSet<String> {
        fields.iter().map(|field| (*field).to_string()).collect()
    }

    #[test]
    fn override_display_compares_with_defaults_for_an_unsaved_profile() {
        let stored = StoredSettings::default();
        let mut cli = Cli::try_parse_from(["mirador"]).unwrap();
        cli.port = 8123;
        cli.port_tries = 0;
        cli.max_preview = "20480K".to_string();
        let effective = EffectiveSettings::from_cli(&cli, Path::new("/srv/site"));
        let overrides = build_override_displays(
            &explicit(&["host", "port", "port_tries", "root", "max_preview"]),
            &stored,
            &effective,
            false,
            0,
            (None, None),
            Some("/srv/site"),
        );
        let fields: Vec<&str> = overrides.iter().map(|entry| entry.field).collect();
        assert_eq!(fields, ["port", "port_tries"], "{overrides:?}");
        let port = overrides
            .iter()
            .find(|entry| entry.field == "port")
            .unwrap();
        assert_eq!(port.baseline, "默认值：8000");
        let tries = overrides
            .iter()
            .find(|entry| entry.field == "port_tries")
            .unwrap();
        assert_eq!(tries.baseline, "默认值：10");
    }

    #[test]
    fn override_display_keeps_saved_profile_value_as_baseline() {
        let stored = StoredSettings {
            host: Some("0.0.0.0".to_string()),
            ..StoredSettings::default()
        };
        let mut cli = Cli::try_parse_from(["mirador"]).unwrap();
        cli.host = "127.0.0.1".to_string();
        let effective = EffectiveSettings::from_cli(&cli, Path::new("/srv/site"));
        let overrides = build_override_displays(
            &explicit(&["host", "root"]),
            &stored,
            &effective,
            false,
            0,
            (None, None),
            Some("/srv/elsewhere"),
        );
        assert_eq!(overrides.len(), 2, "{overrides:?}");
        let host = overrides
            .iter()
            .find(|entry| entry.field == "host")
            .unwrap();
        assert_eq!(host.baseline, "原配置值：对外开放");
        let root = overrides
            .iter()
            .find(|entry| entry.field == "root")
            .unwrap();
        assert_eq!(root.baseline, "默认值：/srv/elsewhere");
    }
}
