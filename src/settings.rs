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

pub fn save_stored_to(path: &Path, settings: &StoredSettings) -> Result<()> {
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

/// Apply stored values only where the current invocation did not pass the flag.
pub fn apply_stored(cli: &mut Cli, stored: &StoredSettings, explicit: &HashSet<&'static str>) {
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
}
