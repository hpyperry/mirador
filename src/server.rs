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
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt, ReadBuf};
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
mod browse;
mod document;
mod http;
mod nav;
mod page;
mod search;
mod settings_help;
mod settings_runtime;
mod settings_ui;
mod source;
use browse::{handle_archive, list_dir};
use nav::{nav, nav_path_parts};
use page::{
    Page, PageAction, PageHead, PageKind, PageMeta, error_page, gap_crumb_html, html_page, icon,
    island_head_html, page_crumbs, root_name,
};
use search::{page_search_dir, search, search_scope_input};
pub use settings_ui::{run_settings_process, settings_app};
use source::source_page;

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
    limits: Limits,
    trust: TrustState,
    tls: Option<tokio_rustls::TlsAcceptor>,
    effective: EffectiveSettings,
    instance_ctx: Arc<RuntimeContext>,
) -> anyhow::Result<RunOutcome> {
    let plugins = Arc::new(PluginHost::load().with_format_limits(limits.format));
    if !plugins.diagnostics.is_empty() {
        for diagnostic in &plugins.diagnostics {
            eprintln!("mirador: 插件：{diagnostic}");
        }
    }
    let default_root = std::env::current_dir()
        .ok()
        .and_then(|dir| std::fs::canonicalize(dir).ok())
        .map(|dir| dir.to_string_lossy().to_string());
    let mut state = AppState::new(root, cli.safe, cli.no_search, max_preview, trust)
        .with_verbose(cli.verbose)
        .with_tls(tls.is_some())
        .with_export_limits(export_max_bytes, cli.export_max_pages, cli.export_max_depth)
        .with_limits(limits)
        .with_archive_max_depth(cli.archive_max_depth)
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
                let actual = listener
                    .local_addr()
                    .map(|addr| addr.port())
                    .unwrap_or(port);
                bound = Some((listener, actual));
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
    let runtime = Arc::new(RuntimeSettings {
        snapshot: Arc::new(Mutex::new(RuntimeSnapshot {
            startup: effective.clone(),
            effective,
            running: RunningState {
                root: state.root.clone(),
                main_port: port,
                html_port,
                settings_port: None,
            },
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
    state = state.with_runtime(runtime.clone());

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
        None,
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
    archive_access: Option<&archive_unlock::ArchiveAccess>,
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
                // Untrusted HTML from an encrypted archive must carry the
                // unlock through the port boundary: the second origin is a
                // document request whose cross-origin Referer has no path, so
                // hand it a one-shot entry pass on the shared host cookie.
                if archive_unlock::is_document_request(headers)
                    && let Some(access) = archive_access
                {
                    access.set_entry_pass();
                }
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
        .unwrap_or_else(|| crate::theme::export_default_theme().to_string());
    let palette = query
        .get("palette")
        .cloned()
        .unwrap_or_else(|| crate::theme::default_palette().to_string());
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
        Ok(Ok(temp)) => {
            let temp_path: &Path = temp.as_ref();
            let size = std::fs::metadata(temp_path)
                .map(|meta| meta.len())
                .unwrap_or(0);
            if size > state.limits.folder_zip.max_bytes {
                return error_page(
                    state,
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "文件夹过大，无法打包下载",
                    is_head,
                )
                .await;
            }
            stream_temp_zip(temp, &format!("{folder}.zip"), is_head).await
        }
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

/// Open the prepared zip and stream it. `CleanupFile` deletes the temp file
/// once the response body is dropped, including when the client aborts.
async fn stream_temp_zip(temp: tempfile::TempPath, name: &str, is_head: bool) -> Response {
    let temp_path: &Path = temp.as_ref();
    let size = std::fs::metadata(temp_path)
        .map(|meta| meta.len())
        .unwrap_or(0);
    let disposition = Some(content_disposition(name));
    if is_head {
        drop(temp);
        return file_response("application/zip", size, disposition, &[], Body::empty());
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
    file_response(
        "application/zip",
        size,
        disposition,
        &[],
        Body::from_stream(ReaderStream::new(cleanup)),
    )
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

#[derive(Deserialize)]
struct FormatRequest {
    provider: String,
    #[serde(default)]
    filename: String,
    content: String,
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
    match plugin::execute_format_provider(
        &state.plugins,
        &provider,
        &request.content,
        &request.filename,
    )
    .await
    {
        Ok(formatted) => text_response(StatusCode::OK, formatted),
        Err(error) => text_response(StatusCode::UNPROCESSABLE_ENTITY, error),
    }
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
    stream_file(
        state,
        path,
        html_plugin::html_mime(path),
        size,
        false,
        &[],
        is_head,
    )
    .await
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
    let disposition = attachment.then(|| content_disposition(name));
    let body = if is_head {
        Body::empty()
    } else {
        Body::from_stream(ReaderStream::new(file))
    };
    file_response(content_type, size, disposition, extra, body)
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
    if html_plugin::is_html_path(path) {
        return FileInfo {
            kind: Kind::Html,
            mime: html_plugin::html_mime(path).to_string(),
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
        || html_plugin::is_html_path(path)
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
    // HTML/XHTML files keep their own BOM/meta/XML declaration encoding
    // (ADR 0015); never force a charset on trusted raw documents or their
    // downloads/subresources.
    if is_html_mime(&info.mime) {
        return info.mime.clone();
    }
    match charset {
        Some(charset) => apply_charset(&info.mime, Some(charset)),
        None => content_type(info),
    }
}

fn is_html_mime(mime: &str) -> bool {
    let base = mime.split(';').next().unwrap_or(mime).trim();
    base.eq_ignore_ascii_case("text/html") || base.eq_ignore_ascii_case("application/xhtml+xml")
}

fn apply_charset(mime: &str, charset: Option<&str>) -> String {
    let Some(charset) = charset else {
        return mime.to_string();
    };
    if is_html_mime(mime) {
        return mime.split(';').next().unwrap_or(mime).trim().to_string();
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
        "html" | "htm" | "xhtml" | "xht" => html_plugin::html_mime(path),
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
