use std::collections::{BTreeMap, HashMap, HashSet};
use std::ffi::OsStr;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use anyhow::Context as _;
use axum::Json;
use axum::Router;
use axum::body::Body;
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
use rustls::pki_types::pem::PemObject;
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_util::io::ReaderStream;
use tower_http::compression::CompressionLayer;
use walkdir::WalkDir;

use crate::archive::{self, ArchiveRequest, ArchiveStore, Extracted};
use crate::assets::{APP_CSS, APP_JS, HIGHLIGHT_CSS, MARKDOWN_CSS};
use crate::cli::Cli;
use crate::encoding;
use crate::file_icons;
use crate::html_escape::{escape_html, escape_html_into};
use crate::instance::{self, RuntimeContext};
use crate::limits::Limits;
use crate::plugin::{
    self, ActionKind, FormatEngine, IslandKind, PluginHost, PreviewKind, ServiceKind,
};
use crate::plugins::html::{self as html_plugin, FetchKind, fetch_kind};
use crate::plugins::media as media_plugin;
use crate::render::render_markdown_with_sourcepos;
use crate::settings::{self, EffectiveSettings, StoredSettings};
use crate::settings_link;
use crate::trust::{self, TrustState};
use crate::util::random_hex;

mod archive_unlock;
mod asset_routes;
mod boot;
mod browse;
mod content;
mod dirzip;
mod document;
mod http;
mod mime;
mod nav;
mod page;
mod page_icon;
mod paths;
mod routing;
mod search;
mod settings_help;
mod settings_runtime;
mod settings_ui;
mod source;
mod tls;
pub use boot::run;
use boot::{format_addr, shutdown_signal};
use browse::{handle_archive, list_dir};
use content::{
    format_source, html_trusted_document, interstitial_page, mode_error, offline_package,
    render_page, serve_file, serve_plain_fallback, serve_raw,
};
use dirzip::{directory_zip, serve_dir_zip_token};
use mime::*;
use nav::{nav, nav_path_parts};
use page::{
    Page, PageAction, PageHead, PageKind, PageMeta, error_page, error_page_titled, gap_crumb_html,
    html_page, icon, island_head_html, page_crumbs, root_name,
};
use paths::*;
use routing::{handle, handle_file, handle_static, html_origin};
#[cfg(test)]
use routing::{host_without_port, html_redirect_location};
use search::{page_search_dir, search, search_scope_input};
pub use settings_ui::{run_settings_process, settings_app};
use source::source_page;
use tls::TlsListener;
#[cfg(test)]
use tls::https_redirect_response;
pub use tls::load_tls;

use http::{
    empty_response, file_response, html_response, json_response, plain_error, redirect, see_other,
    see_other_with_headers, temporary_redirect, text_response,
};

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

/// The standalone HTML preview runs in an opaque origin: scripts may execute,
/// but they cannot read the mirador origin, local files or storage.
/// Direct SVG navigation is sandboxed as well. Links still work after a user
/// click, but embedded `<script>` elements do not run.
const SVG_SANDBOX_CSP: &str = "sandbox allow-top-navigation-by-user-activation";

/// Actual listener and root values of the running process. These are fixed at
/// startup: a save-only edit moves `RuntimeSnapshot.effective` forward for the
/// next start but must never change what this process is serving.
#[derive(Clone)]
pub struct RunningState {
    pub root: PathBuf,
    pub main_port: u16,
    pub html_port: Option<u16>,
    pub settings_port: Option<u16>,
}

#[derive(Clone)]
pub struct RuntimeSnapshot {
    /// Settings-page snapshot for the next start. It begins as the launch
    /// configuration and follows save-only edits.
    pub effective: EffectiveSettings,
    /// Configuration this process was launched with (CLI overrides applied).
    /// Used to tell an actual fallback port from a saved but unapplied edit.
    pub startup: EffectiveSettings,
    /// What the process is actually serving right now; save-only never touches it.
    pub running: RunningState,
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
    /// User-tunable resource limits (#207), fixed for this process run.
    pub limits: Limits,
    /// Maximum archive nesting layers, with the outermost archive counted as
    /// layer 1 (default 2 = one nested archive; configurable 1..=5).
    pub archive_max_depth: u32,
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
    /// Cookie-scoped in-memory unlock grants for encrypted archives (#215).
    pub archive_unlocks: archive::ArchiveUnlocks,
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
            limits: Limits::default(),
            archive_max_depth: crate::cli::DEFAULT_ARCHIVE_MAX_DEPTH,
            trust,
            verbose: false,
            html_port: None,
            main_port: None,
            settings_port: None,
            tls: false,
            archives: ArchiveStore::new(),
            archive_unlocks: archive::ArchiveUnlocks::new(),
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

    /// Apply validated resource limits and rebuild the archive cache store
    /// with the matching archive budget.
    pub fn with_limits(mut self, limits: Limits) -> Self {
        self.limits = limits;
        self.archives = ArchiveStore::with_limits(limits.archive);
        self
    }

    pub fn with_archive_max_depth(mut self, max_depth: u32) -> Self {
        self.archive_max_depth = max_depth;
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
        let max_bytes = self.limits.folder_zip.max_bytes;
        if size > max_bytes {
            return None;
        }
        let token = random_nonce();
        let now = Instant::now();
        let mut tokens = self.zip_tokens.lock().unwrap();
        tokens.retain(|_, entry| entry.expires > now);
        while tokens.len() >= MAX_ZIP_TOKENS
            || tokens.values().map(|entry| entry.size).sum::<u64>() + size > max_bytes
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
    asset_routes::with_main_assets(
        Router::new()
            .route("/search", get(search))
            .route("/_format", any(format_source))
            .route("/_nav", get(nav))
            .route("/_archive", any(archive_unlock::archive_unlock_route)),
    )
    .fallback(handle)
    .with_state(state.clone())
    .layer(middleware::from_fn_with_state(state, log_request))
    .layer(CompressionLayer::new())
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

fn random_nonce() -> String {
    random_hex(16)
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
mod tests;
