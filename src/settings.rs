//! Persisted user settings.
//!
//! Command-line flags stay available for one-run overrides and tests; values
//! saved from the settings page live in `settings.toml` in the mirador config
//! directory. A restart re-launches the binary without arguments so the saved
//! file becomes the source of truth.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

use crate::cli::Cli;
use crate::fsutil::{self, AtomicFallback, LockMode, WriteMode};
use crate::limits::{ArchiveLimits, FolderZipLimits, FormatLimits, Limits, SearchLimits};

pub fn config_dir() -> Option<PathBuf> {
    let raw = if let Ok(dir) = std::env::var("MIRADOR_CONFIG_DIR")
        && !dir.trim().is_empty()
    {
        PathBuf::from(dir)
    } else {
        directories::ProjectDirs::from("", "", "mirador")?
            .config_dir()
            .to_path_buf()
    };
    if raw.is_dir() {
        std::fs::canonicalize(&raw).ok().or(Some(raw))
    } else {
        Some(raw)
    }
}

/// Ensure the base config directory exists and return its canonical path so
/// lock/instance/run identities do not split across symlinked path spellings.
pub fn prepare_config_dir() -> Option<PathBuf> {
    let raw = config_dir()?;
    if std::fs::create_dir_all(&raw).is_err() {
        return Some(raw);
    }
    std::fs::canonicalize(&raw).ok().or(Some(raw))
}

pub fn plugins_path_display() -> String {
    config_dir()
        .map(|dir| dir.join("plugins.toml").display().to_string())
        .unwrap_or_else(|| "(配置目录不可用)".to_string())
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StoredSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port_tries: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub html_port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings_port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub safe: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_preview: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub export_max_bytes: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub export_max_pages: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub export_max_depth: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archive_max_bytes: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archive_max_extracted_bytes: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archive_max_entries: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archive_max_entry_bytes: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archive_cache_bytes: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub search_scan_files: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub search_scan_time_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub search_max_groups: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub search_max_hits: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub search_hits_per_file: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder_zip_max_bytes: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format_max_upload_bytes: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format_max_output_bytes: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format_max_concurrency: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archive_max_depth: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub no_search: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tls_cert: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tls_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verbose: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EffectiveSettings {
    pub host: String,
    pub port: u16,
    pub port_tries: u16,
    pub html_port: Option<u16>,
    pub settings_port: Option<u16>,
    pub root: PathBuf,
    pub safe: bool,
    pub max_preview: String,
    pub export_max_bytes: String,
    pub export_max_pages: u32,
    pub export_max_depth: u32,
    #[serde(default = "crate::limits::text_archive_max_bytes")]
    pub archive_max_bytes: String,
    #[serde(default = "crate::limits::text_archive_max_extracted_bytes")]
    pub archive_max_extracted_bytes: String,
    #[serde(default = "crate::limits::default_archive_max_entries")]
    pub archive_max_entries: usize,
    #[serde(default = "crate::limits::text_archive_max_entry_bytes")]
    pub archive_max_entry_bytes: String,
    #[serde(default = "crate::limits::text_archive_cache_bytes")]
    pub archive_cache_bytes: String,
    #[serde(default = "crate::limits::default_search_scan_files")]
    pub search_scan_files: usize,
    #[serde(default = "crate::limits::default_search_scan_time_ms")]
    pub search_scan_time_ms: u64,
    #[serde(default = "crate::limits::default_search_max_groups")]
    pub search_max_groups: usize,
    #[serde(default = "crate::limits::default_search_max_hits")]
    pub search_max_hits: usize,
    #[serde(default = "crate::limits::default_search_hits_per_file")]
    pub search_hits_per_file: usize,
    #[serde(default = "crate::limits::text_folder_zip_max_bytes")]
    pub folder_zip_max_bytes: String,
    #[serde(default = "crate::limits::text_format_max_upload_bytes")]
    pub format_max_upload_bytes: String,
    #[serde(default = "crate::limits::text_format_max_output_bytes")]
    pub format_max_output_bytes: String,
    #[serde(default = "crate::limits::default_format_max_concurrency")]
    pub format_max_concurrency: usize,
    /// Maximum archive nesting layers (outermost = 1). Defaults to 2 when an
    /// older runtime record predates this field.
    #[serde(default = "default_archive_max_depth")]
    pub archive_max_depth: u32,
    pub no_search: bool,
    pub tls_cert: Option<PathBuf>,
    pub tls_key: Option<PathBuf>,
    pub verbose: bool,
}

fn default_archive_max_depth() -> u32 {
    crate::cli::DEFAULT_ARCHIVE_MAX_DEPTH
}

impl EffectiveSettings {
    pub fn from_cli(cli: &Cli, root: &Path) -> Self {
        Self {
            host: cli.host.clone(),
            port: cli.port,
            port_tries: cli.port_tries,
            html_port: cli.html_port,
            settings_port: cli.settings_port,
            root: root.to_path_buf(),
            safe: cli.safe,
            max_preview: cli.max_preview.clone(),
            export_max_bytes: cli.export_max_bytes.clone(),
            export_max_pages: cli.export_max_pages,
            export_max_depth: cli.export_max_depth,
            archive_max_bytes: cli.archive_max_bytes.clone(),
            archive_max_extracted_bytes: cli.archive_max_extracted_bytes.clone(),
            archive_max_entries: cli.archive_max_entries,
            archive_max_entry_bytes: cli.archive_max_entry_bytes.clone(),
            archive_cache_bytes: cli.archive_cache_bytes.clone(),
            search_scan_files: cli.search_scan_files,
            search_scan_time_ms: cli.search_scan_time_ms,
            search_max_groups: cli.search_max_groups,
            search_max_hits: cli.search_max_hits,
            search_hits_per_file: cli.search_hits_per_file,
            folder_zip_max_bytes: cli.folder_zip_max_bytes.clone(),
            format_max_upload_bytes: cli.format_max_upload_bytes.clone(),
            format_max_output_bytes: cli.format_max_output_bytes.clone(),
            format_max_concurrency: cli.format_max_concurrency,
            archive_max_depth: cli.archive_max_depth,
            no_search: cli.no_search,
            tls_cert: cli.tls_cert.clone(),
            tls_key: cli.tls_key.clone(),
            verbose: cli.verbose,
        }
    }

    pub fn to_stored(&self) -> StoredSettings {
        StoredSettings {
            host: Some(self.host.clone()),
            port: Some(self.port),
            port_tries: Some(self.port_tries),
            html_port: self.html_port,
            settings_port: self.settings_port,
            root: Some(self.root.to_string_lossy().to_string()),
            safe: Some(self.safe),
            max_preview: Some(self.max_preview.clone()),
            export_max_bytes: Some(self.export_max_bytes.clone()),
            export_max_pages: Some(self.export_max_pages),
            export_max_depth: Some(self.export_max_depth),
            archive_max_bytes: Some(self.archive_max_bytes.clone()),
            archive_max_extracted_bytes: Some(self.archive_max_extracted_bytes.clone()),
            archive_max_entries: Some(self.archive_max_entries),
            archive_max_entry_bytes: Some(self.archive_max_entry_bytes.clone()),
            archive_cache_bytes: Some(self.archive_cache_bytes.clone()),
            search_scan_files: Some(self.search_scan_files),
            search_scan_time_ms: Some(self.search_scan_time_ms),
            search_max_groups: Some(self.search_max_groups),
            search_max_hits: Some(self.search_max_hits),
            search_hits_per_file: Some(self.search_hits_per_file),
            folder_zip_max_bytes: Some(self.folder_zip_max_bytes.clone()),
            format_max_upload_bytes: Some(self.format_max_upload_bytes.clone()),
            format_max_output_bytes: Some(self.format_max_output_bytes.clone()),
            format_max_concurrency: Some(self.format_max_concurrency),
            archive_max_depth: Some(self.archive_max_depth),
            no_search: Some(self.no_search),
            tls_cert: self
                .tls_cert
                .as_ref()
                .map(|path| path.to_string_lossy().to_string()),
            tls_key: self
                .tls_key
                .as_ref()
                .map(|path| path.to_string_lossy().to_string()),
            verbose: Some(self.verbose),
        }
    }
}

/// Rebuild the settings-page edit snapshot from `settings.toml` on disk,
/// keeping the defaults for keys the file does not set. Used when a settings
/// page is opened after another writer changed the file.
pub fn effective_from_stored(
    stored: &StoredSettings,
    defaults: &EffectiveSettings,
) -> EffectiveSettings {
    let Ok(mut value) = serde_json::to_value(defaults) else {
        return defaults.clone();
    };
    let Ok(saved) = serde_json::to_value(stored) else {
        return defaults.clone();
    };
    if let (Some(target), Some(saved)) = (value.as_object_mut(), saved.as_object()) {
        for (key, item) in saved {
            if !item.is_null() {
                target.insert(key.clone(), item.clone());
            }
        }
    }
    serde_json::from_value(value).unwrap_or_else(|_| defaults.clone())
}

impl EffectiveSettings {
    /// Parse and validate this profile's resource limits. Used by the main
    /// process and the on-demand settings process so both share one effective
    /// configuration; invalid persisted values fail loudly instead of being
    /// treated as unlimited.
    pub fn limits(&self) -> Result<Limits, String> {
        self.to_stored().limits()
    }
}

impl StoredSettings {
    /// Parse and validate the resource-limit fields. Missing fields fall back
    /// to the built-in defaults (older `settings.toml` files keep working);
    /// explicit zero or malformed values are rejected.
    pub fn limits(&self) -> Result<Limits, String> {
        let defaults = Limits::default();
        let size = |raw: &Option<String>, flag: &str, fallback: u64| -> Result<u64, String> {
            match raw.as_deref() {
                Some(raw) => {
                    crate::cli::parse_size_for(raw, flag).map_err(|error| error.to_string())
                }
                None => Ok(fallback),
            }
        };
        let limits = Limits {
            archive: ArchiveLimits {
                max_bytes: size(
                    &self.archive_max_bytes,
                    "--archive-max-bytes",
                    defaults.archive.max_bytes,
                )?,
                max_extracted_bytes: size(
                    &self.archive_max_extracted_bytes,
                    "--archive-max-extracted-bytes",
                    defaults.archive.max_extracted_bytes,
                )?,
                max_entries: self
                    .archive_max_entries
                    .unwrap_or(defaults.archive.max_entries),
                max_entry_bytes: size(
                    &self.archive_max_entry_bytes,
                    "--archive-max-entry-bytes",
                    defaults.archive.max_entry_bytes,
                )?,
                cache_bytes: size(
                    &self.archive_cache_bytes,
                    "--archive-cache-bytes",
                    defaults.archive.cache_bytes,
                )?,
            },
            search: SearchLimits {
                scan_files: self.search_scan_files.unwrap_or(defaults.search.scan_files),
                scan_time_ms: self
                    .search_scan_time_ms
                    .unwrap_or(defaults.search.scan_time_ms),
                max_groups: self.search_max_groups.unwrap_or(defaults.search.max_groups),
                max_hits: self.search_max_hits.unwrap_or(defaults.search.max_hits),
                hits_per_file: self
                    .search_hits_per_file
                    .unwrap_or(defaults.search.hits_per_file),
            },
            folder_zip: FolderZipLimits {
                max_bytes: size(
                    &self.folder_zip_max_bytes,
                    "--folder-zip-max-bytes",
                    defaults.folder_zip.max_bytes,
                )?,
            },
            format: FormatLimits {
                max_upload_bytes: size(
                    &self.format_max_upload_bytes,
                    "--format-max-upload-bytes",
                    defaults.format.max_upload_bytes,
                )?,
                max_output_bytes: size(
                    &self.format_max_output_bytes,
                    "--format-max-output-bytes",
                    defaults.format.max_output_bytes,
                )?,
                max_concurrency: self
                    .format_max_concurrency
                    .unwrap_or(defaults.format.max_concurrency),
            },
        };
        limits.validate()?;
        Ok(limits)
    }
}

pub fn load_stored_from(path: &Path) -> StoredSettings {
    match std::fs::read_to_string(path) {
        Ok(text) => toml::from_str(&text).unwrap_or_else(|err| {
            eprintln!(
                "warning: could not parse settings {}: {err}",
                path.display()
            );
            StoredSettings::default()
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => StoredSettings::default(),
        Err(error) => {
            eprintln!(
                "warning: could not read settings {}: {error}",
                path.display()
            );
            StoredSettings::default()
        }
    }
}

/// SHA-256 of the raw settings.toml bytes, rendered into a hidden form field.
pub fn settings_revision(path: &Path) -> String {
    use sha2::{Digest, Sha256};
    let bytes = std::fs::read(path).unwrap_or_default();
    let digest = Sha256::digest(&bytes);
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

pub fn save_stored_to(path: &Path, settings: &StoredSettings) -> Result<()> {
    save_stored_to_if_revision(path, settings, None)
}

/// Save settings under the file lock, optionally requiring that the file still
/// has `expected_revision` (the hash rendered into the settings form).
pub fn save_stored_to_if_revision(
    path: &Path,
    settings: &StoredSettings,
    expected_revision: Option<&str>,
) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .with_context(|| format!("无法创建实例配置目录: {}", parent.display()))?;
    }
    let lock_path = path.with_extension("toml.lock");
    let lock = fsutil::open_lock(&lock_path)
        .with_context(|| format!("无法打开配置写锁: {}", lock_path.display()))?;
    match fsutil::acquire_lock(&lock, LockMode::Retry) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
            anyhow::bail!("等待设置文件写锁超时: {}", path.display());
        }
        Err(error) => {
            return Err(anyhow::anyhow!(
                "无法锁定设置文件 {}: {error}",
                path.display()
            ));
        }
    }
    if let Some(expected) = expected_revision
        && expected != settings_revision(path)
    {
        anyhow::bail!("配置已被其他实例修改，请刷新设置页后重试");
    }
    let text = toml::to_string_pretty(settings).context("无法序列化设置")?;
    fsutil::write_atomic(
        path,
        text.as_bytes(),
        WriteMode::Default,
        AtomicFallback::ReadTempOrEmpty,
    )?;
    Ok(())
}

/// Command-line flag names present in the invocation (canonical clap field ids).
pub fn explicit_flags(args: &[String]) -> HashSet<&'static str> {
    let mut flags = HashSet::new();
    for raw in args.iter().skip(1) {
        let name = raw.split('=').next().unwrap_or(raw);
        let field = match name {
            "--host" => "host",
            "--port" => "port",
            "--port-tries" => "port_tries",
            "--html-port" => "html_port",
            "--settings-port" => "settings_port",
            "--root" => "root",
            "--safe" => "safe",
            "--max-preview" => "max_preview",
            "--export-max-bytes" => "export_max_bytes",
            "--export-max-pages" => "export_max_pages",
            "--export-max-depth" => "export_max_depth",
            "--archive-max-bytes" => "archive_max_bytes",
            "--archive-max-extracted-bytes" => "archive_max_extracted_bytes",
            "--archive-max-entries" => "archive_max_entries",
            "--archive-max-entry-bytes" => "archive_max_entry_bytes",
            "--archive-cache-bytes" => "archive_cache_bytes",
            "--search-scan-files" => "search_scan_files",
            "--search-scan-time-ms" => "search_scan_time_ms",
            "--search-max-groups" => "search_max_groups",
            "--search-max-hits" => "search_max_hits",
            "--search-hits-per-file" => "search_hits_per_file",
            "--folder-zip-max-bytes" => "folder_zip_max_bytes",
            "--format-max-upload-bytes" => "format_max_upload_bytes",
            "--format-max-output-bytes" => "format_max_output_bytes",
            "--format-max-concurrency" => "format_max_concurrency",
            "--archive-max-depth" => "archive_max_depth",
            "--no-search" => "no_search",
            "--trust" => "trust",
            "--untrusted" => "untrusted",
            "--security-level" => "security_level",
            "--tls-cert" => "tls_cert",
            "--tls-key" => "tls_key",
            "--verbose" => "verbose",
            _ => continue,
        };
        flags.insert(field);
    }
    flags
}

/// Apply stored service and preview values only where the current invocation
/// did not pass the flag.
fn apply_stored_service(cli: &mut Cli, stored: &StoredSettings, explicit: &HashSet<&'static str>) {
    if !explicit.contains("host")
        && let Some(host) = &stored.host
    {
        cli.host = host.clone();
    }
    if !explicit.contains("port")
        && let Some(port) = stored.port
    {
        cli.port = port;
    }
    if !explicit.contains("port_tries")
        && let Some(port_tries) = stored.port_tries
    {
        cli.port_tries = port_tries;
    }
    if !explicit.contains("html_port")
        && let Some(html_port) = stored.html_port
    {
        cli.html_port = Some(html_port);
    }
    if !explicit.contains("settings_port") {
        cli.settings_port = stored.settings_port;
    }
    if !explicit.contains("root")
        && let Some(root) = &stored.root
    {
        cli.root = Some(PathBuf::from(root));
    }
    if !explicit.contains("safe")
        && let Some(safe) = stored.safe
    {
        cli.safe = safe;
    }
    if !explicit.contains("max_preview")
        && let Some(max_preview) = &stored.max_preview
    {
        cli.max_preview = max_preview.clone();
    }
    if !explicit.contains("export_max_bytes")
        && let Some(export_max_bytes) = &stored.export_max_bytes
    {
        cli.export_max_bytes = export_max_bytes.clone();
    }
    if !explicit.contains("export_max_pages")
        && let Some(export_max_pages) = stored.export_max_pages
    {
        cli.export_max_pages = export_max_pages;
    }
    if !explicit.contains("export_max_depth")
        && let Some(export_max_depth) = stored.export_max_depth
    {
        cli.export_max_depth = export_max_depth;
    }
}

/// Apply stored resource limits, TLS and runtime flags.
fn apply_stored_limits(cli: &mut Cli, stored: &StoredSettings, explicit: &HashSet<&'static str>) {
    if !explicit.contains("archive_max_bytes")
        && let Some(value) = &stored.archive_max_bytes
    {
        cli.archive_max_bytes = value.clone();
    }
    if !explicit.contains("archive_max_extracted_bytes")
        && let Some(value) = &stored.archive_max_extracted_bytes
    {
        cli.archive_max_extracted_bytes = value.clone();
    }
    if !explicit.contains("archive_max_entries")
        && let Some(value) = stored.archive_max_entries
    {
        cli.archive_max_entries = value;
    }
    if !explicit.contains("archive_max_entry_bytes")
        && let Some(value) = &stored.archive_max_entry_bytes
    {
        cli.archive_max_entry_bytes = value.clone();
    }
    if !explicit.contains("archive_cache_bytes")
        && let Some(value) = &stored.archive_cache_bytes
    {
        cli.archive_cache_bytes = value.clone();
    }
    if !explicit.contains("search_scan_files")
        && let Some(value) = stored.search_scan_files
    {
        cli.search_scan_files = value;
    }
    if !explicit.contains("search_scan_time_ms")
        && let Some(value) = stored.search_scan_time_ms
    {
        cli.search_scan_time_ms = value;
    }
    if !explicit.contains("search_max_groups")
        && let Some(value) = stored.search_max_groups
    {
        cli.search_max_groups = value;
    }
    if !explicit.contains("search_max_hits")
        && let Some(value) = stored.search_max_hits
    {
        cli.search_max_hits = value;
    }
    if !explicit.contains("search_hits_per_file")
        && let Some(value) = stored.search_hits_per_file
    {
        cli.search_hits_per_file = value;
    }
    if !explicit.contains("folder_zip_max_bytes")
        && let Some(value) = &stored.folder_zip_max_bytes
    {
        cli.folder_zip_max_bytes = value.clone();
    }
    if !explicit.contains("format_max_upload_bytes")
        && let Some(value) = &stored.format_max_upload_bytes
    {
        cli.format_max_upload_bytes = value.clone();
    }
    if !explicit.contains("format_max_output_bytes")
        && let Some(value) = &stored.format_max_output_bytes
    {
        cli.format_max_output_bytes = value.clone();
    }
    if !explicit.contains("format_max_concurrency")
        && let Some(value) = stored.format_max_concurrency
    {
        cli.format_max_concurrency = value;
    }
    if !explicit.contains("archive_max_depth")
        && let Some(archive_max_depth) = stored.archive_max_depth
        && (1..=5).contains(&archive_max_depth)
    {
        cli.archive_max_depth = archive_max_depth;
    }
    if !explicit.contains("no_search")
        && let Some(no_search) = stored.no_search
    {
        cli.no_search = no_search;
    }
    if !explicit.contains("tls_cert")
        && let Some(cert) = &stored.tls_cert
    {
        cli.tls_cert = Some(PathBuf::from(cert));
    }
    if !explicit.contains("tls_key")
        && let Some(key) = &stored.tls_key
    {
        cli.tls_key = Some(PathBuf::from(key));
    }
    if !explicit.contains("verbose")
        && let Some(verbose) = stored.verbose
    {
        cli.verbose = verbose;
    }
}

/// Apply stored values only where the current invocation did not pass the flag.
pub fn apply_stored(cli: &mut Cli, stored: &StoredSettings, explicit: &HashSet<&'static str>) {
    apply_stored_service(cli, stored, explicit);
    apply_stored_limits(cli, stored, explicit);
}
#[cfg(test)]
mod tests {
    use super::*;
    use clap::Parser;

    #[test]
    fn explicit_flags_tracks_equals_form() {
        let args: Vec<String> = ["mirador", "--port=9000", "--root", "/tmp"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let flags = explicit_flags(&args);
        assert!(flags.contains("port"));
        assert!(flags.contains("root"));
        assert!(!flags.contains("host"));
    }

    #[test]
    fn stored_round_trips_and_respects_explicit_flags() {
        let mut cli = Cli::try_parse_from(["mirador"]).unwrap();
        let stored = StoredSettings {
            host: Some("0.0.0.0".to_string()),
            port: Some(9100),
            settings_port: Some(9102),
            safe: Some(true),
            max_preview: Some("1K".to_string()),
            archive_max_depth: Some(3),
            ..Default::default()
        };
        let mut explicit = HashSet::new();
        explicit.insert("port");
        cli.port = 8001;
        apply_stored(&mut cli, &stored, &explicit);
        assert_eq!(cli.host, "0.0.0.0");
        assert_eq!(cli.port, 8001);
        assert_eq!(cli.settings_port, Some(9102));
        assert!(cli.safe);
        assert_eq!(cli.max_preview, "1K");
        assert_eq!(cli.archive_max_depth, 3);
        assert_eq!(
            EffectiveSettings::from_cli(&cli, std::path::Path::new("/tmp"))
                .to_stored()
                .settings_port,
            Some(9102)
        );
    }

    #[test]
    fn stored_limits_round_trip_and_cli_flags_override_them() {
        let mut cli = Cli::try_parse_from(["mirador", "--search-max-groups", "7"]).unwrap();
        let stored = StoredSettings {
            archive_max_bytes: Some("150M".to_string()),
            archive_max_extracted_bytes: Some("2G".to_string()),
            archive_max_entries: Some(1234),
            archive_max_entry_bytes: Some("50M".to_string()),
            archive_cache_bytes: Some("3G".to_string()),
            search_scan_files: Some(1800),
            search_scan_time_ms: Some(900),
            search_max_groups: Some(25),
            search_max_hits: Some(150),
            search_hits_per_file: Some(4),
            folder_zip_max_bytes: Some("128M".to_string()),
            format_max_upload_bytes: Some("100M".to_string()),
            format_max_output_bytes: Some("16M".to_string()),
            format_max_concurrency: Some(3),
            ..Default::default()
        };
        let explicit = explicit_flags(&["mirador".into(), "--search-max-groups=7".into()]);
        apply_stored(&mut cli, &stored, &explicit);
        let limits = cli.limits().unwrap();
        assert_eq!(limits.archive.max_bytes, 150 * 1024 * 1024);
        assert_eq!(limits.archive.max_extracted_bytes, 2 * 1024 * 1024 * 1024);
        assert_eq!(limits.archive.max_entries, 1234);
        assert_eq!(limits.archive.max_entry_bytes, 50 * 1024 * 1024);
        assert_eq!(limits.archive.cache_bytes, 3 * 1024 * 1024 * 1024);
        assert_eq!(limits.search.scan_files, 1800);
        assert_eq!(limits.search.scan_time_ms, 900);
        // The explicit CLI flag wins over the stored profile value.
        assert_eq!(limits.search.max_groups, 7);
        assert_eq!(limits.search.max_hits, 150);
        assert_eq!(limits.search.hits_per_file, 4);
        assert_eq!(limits.folder_zip.max_bytes, 128 * 1024 * 1024);
        assert_eq!(limits.format.max_upload_bytes, 100 * 1024 * 1024);
        assert_eq!(limits.format.max_output_bytes, 16 * 1024 * 1024);
        assert_eq!(limits.format.max_concurrency, 3);
    }

    #[test]
    fn stored_limits_default_for_old_profiles_and_reject_zero() {
        let defaults = StoredSettings::default().limits().unwrap();
        assert_eq!(defaults, Limits::default());
        let zero = StoredSettings {
            archive_max_bytes: Some("0".to_string()),
            ..Default::default()
        };
        assert!(zero.limits().unwrap_err().contains("必须大于 0"));
        let search_zero = StoredSettings {
            search_max_hits: Some(0),
            ..Default::default()
        };
        assert!(search_zero.limits().unwrap_err().contains("必须大于 0"));
        let concurrency = StoredSettings {
            format_max_concurrency: Some(99),
            ..Default::default()
        };
        assert!(concurrency.limits().unwrap_err().contains("不能超过 16"));
        let effective = EffectiveSettings::from_cli(
            &Cli::try_parse_from(["mirador"]).unwrap(),
            Path::new("/tmp"),
        );
        assert_eq!(effective.limits().unwrap(), Limits::default());
        let serialized = toml::to_string(&StoredSettings {
            search_max_groups: Some(25),
            ..Default::default()
        })
        .unwrap();
        assert!(
            serialized.contains("search_max_groups = 25"),
            "{serialized}"
        );
    }

    #[test]
    fn save_stored_to_round_trips_and_releases_its_lock() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        let stored = StoredSettings {
            port: Some(9123),
            ..Default::default()
        };
        save_stored_to(&path, &stored).unwrap();
        let loaded = load_stored_from(&path);
        assert_eq!(loaded.port, Some(9123));
        assert!(!path.with_extension("toml.tmp").exists());
        // The write lock is released when the save returns, so the next save
        // (this or another process) can proceed.
        save_stored_to(&path, &loaded).unwrap();
    }

    #[test]
    fn save_stored_to_if_revision_rejects_stale_writes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        let first = StoredSettings {
            max_preview: Some("30M".to_string()),
            ..Default::default()
        };
        save_stored_to(&path, &first).unwrap();
        let newer = StoredSettings {
            max_preview: Some("40M".to_string()),
            ..Default::default()
        };
        let stale = settings_revision(&path);
        save_stored_to_if_revision(&path, &newer, Some(&stale)).unwrap();
        assert_eq!(load_stored_from(&path).max_preview.as_deref(), Some("40M"));

        let latest = StoredSettings {
            max_preview: Some("50M".to_string()),
            ..Default::default()
        };
        save_stored_to_if_revision(&path, &latest, Some(&stale)).unwrap_err();
        assert_eq!(load_stored_from(&path).max_preview.as_deref(), Some("40M"));
    }
}
