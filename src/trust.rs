//! Trust state for the served root.
//!
//! The interactive prompt and TOML config live here; the server renders the
//! one-time confirmation interstitial for untrusted Markdown files.

use std::collections::BTreeMap;
use std::io::{IsTerminal, Write};
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

use crate::cli::Cli;
use crate::fsutil::{self, AtomicFallback, LockMode, WriteMode};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TrustState {
    pub trusted: bool,
    pub security_level: u8,
}

impl TrustState {
    pub fn new(trusted: bool, security_level: u8) -> Self {
        Self {
            trusted,
            security_level,
        }
    }

    pub fn describe(self) -> &'static str {
        if self.trusted { "trusted" } else { "untrusted" }
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct TrustConfig {
    #[serde(default)]
    roots: BTreeMap<String, RootTrust>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct RootTrust {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    trusted: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    security_level: Option<u8>,
}

impl TrustConfig {
    fn same_root(existing: &str, root: &Path) -> bool {
        Path::new(existing) == root
            || std::fs::canonicalize(existing).is_ok_and(|path| path == root)
    }

    /// Find the persisted entry for `root`, accepting an existing entry whose
    /// spelling canonicalizes to the same directory.
    fn root_entry(&self, root: &Path) -> Option<&RootTrust> {
        self.roots
            .get(&root.to_string_lossy().to_string())
            .or_else(|| {
                self.roots
                    .iter()
                    .find_map(|(key, entry)| Self::same_root(key, root).then_some(entry))
            })
    }

    /// Merge equivalent stored root spellings into the canonical key so a
    /// repeated `run --trust` can never add a duplicate entry.
    fn root_entry_mut(&mut self, root: &Path) -> &mut RootTrust {
        let key = root.to_string_lossy().to_string();
        let mut duplicates = Vec::new();
        let mut merged = RootTrust::default();
        for (existing, entry) in &self.roots {
            let same = Self::same_root(existing, root);
            if same {
                if merged.trusted.is_none() {
                    merged.trusted = entry.trusted;
                }
                if merged.security_level.is_none() {
                    merged.security_level = entry.security_level;
                }
                duplicates.push(existing.clone());
            }
        }
        for duplicate in duplicates {
            self.roots.remove(&duplicate);
        }
        self.roots.insert(key.clone(), merged);
        self.roots.get_mut(&key).expect("newly inserted root entry")
    }
}

fn config_path() -> Option<PathBuf> {
    crate::settings::config_dir().map(|dir| dir.join("trust.toml"))
}

pub fn config_path_display() -> String {
    config_path()
        .map(|path| path.display().to_string())
        .unwrap_or_else(|| "(配置目录不可用)".to_string())
}

fn lock_config_dir(dir: &Path) -> Result<std::fs::File> {
    std::fs::create_dir_all(dir).with_context(|| format!("无法创建配置目录: {}", dir.display()))?;
    let path = dir.join("trust.lock");
    let file = fsutil::open_lock(&path)
        .with_context(|| format!("无法打开信任配置锁: {}", path.display()))?;
    fsutil::acquire_lock(&file, LockMode::Blocking)
        .with_context(|| format!("无法锁定信任配置: {}", path.display()))?;
    Ok(file)
}

fn update_config(update: impl FnOnce(&mut TrustConfig)) -> Result<()> {
    let Some(path) = config_path() else {
        return Ok(());
    };
    let dir = path.parent().expect("trust.toml has parent");
    let lock = lock_config_dir(dir)?;
    let mut config = load_config_from(&path);
    update(&mut config);
    let result = save_config_to(&path, &config);
    let _ = lock.unlock();
    result
}

fn load_config_from(path: &Path) -> TrustConfig {
    match std::fs::read_to_string(path) {
        Ok(text) => toml::from_str(&text).unwrap_or_else(|err| {
            eprintln!(
                "warning: could not parse trust config {}: {err}",
                path.display()
            );
            TrustConfig::default()
        }),
        Err(_) => TrustConfig::default(),
    }
}

fn load_config() -> TrustConfig {
    config_path()
        .map(|path| load_config_from(&path))
        .unwrap_or_default()
}

fn save_config_to(path: &Path, config: &TrustConfig) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .with_context(|| format!("无法创建配置目录: {}", parent.display()))?;
    }
    let text = toml::to_string_pretty(config).context("无法序列化 trust config")?;
    fsutil::write_atomic(
        path,
        text.as_bytes(),
        WriteMode::Default,
        AtomicFallback::ReadTempOrEmpty,
    )?;
    Ok(())
}

/// Original stored trust/security values for a root, if any.
pub fn stored_for_root(root: &Path) -> (Option<bool>, Option<u8>) {
    let key = root.to_string_lossy().to_string();
    let config = load_config();
    match config.roots.get(&key) {
        Some(entry) => (entry.trusted, entry.security_level),
        None => (None, None),
    }
}

/// Persist explicit trust and security level values for the root (settings page).
pub fn persist_values(root: &Path, trusted: bool, security_level: u8) -> Result<()> {
    update_config(|config| {
        let entry = config.root_entry_mut(root);
        entry.trusted = Some(trusted);
        entry.security_level = Some(security_level);
    })
}

/// One persisted root entry, with explicit values carrying defaults for display.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrustEntry {
    pub root: String,
    pub trusted: bool,
    pub security_level: u8,
}

/// All roots currently present in `trust.toml`, sorted by path.
pub fn list_entries() -> Vec<TrustEntry> {
    load_config()
        .roots
        .into_iter()
        .map(|(root, entry)| TrustEntry {
            root,
            trusted: entry.trusted.unwrap_or(false),
            security_level: entry.security_level.unwrap_or(0),
        })
        .collect()
}

/// SHA-256 of the raw `trust.toml` bytes, for the global settings form.
pub fn trust_revision() -> String {
    let text = config_path()
        .and_then(|path| std::fs::read_to_string(path).ok())
        .unwrap_or_default();
    crate::util::sha256_hex(&text)
}

/// A validated Trust update whose lock remains held until commit, so a global
/// save can check both Trust and plugins revisions before writing any file.
pub struct PreparedTrustUpdate {
    lock: std::fs::File,
    path: PathBuf,
    config: TrustConfig,
}

impl PreparedTrustUpdate {
    pub fn commit(self) -> Result<(), String> {
        let result = save_config_to(&self.path, &self.config)
            .map_err(|error| format!("保存 Trust 配置失败：{error}"));
        let _ = self.lock.unlock();
        result
    }
}

/// Check the Trust revision under its file lock and stage the replacement
/// entries without writing the config yet.
pub fn prepare_entries_checked(
    entries: &[TrustEntry],
    expected_revision: &str,
) -> Result<PreparedTrustUpdate, String> {
    let path = config_path().ok_or_else(|| "配置目录不可用".to_string())?;
    let dir = path.parent().expect("trust.toml has parent");
    let lock = lock_config_dir(dir).map_err(|error| format!("无法锁定 Trust 配置：{error}"))?;
    let text = std::fs::read_to_string(&path).unwrap_or_default();
    if crate::util::sha256_hex(&text) != expected_revision {
        return Err("Trust 配置已被其他实例修改，请刷新设置页后重试".to_string());
    }
    let mut config = TrustConfig::default();
    for entry in entries {
        config.roots.insert(
            entry.root.clone(),
            RootTrust {
                trusted: Some(entry.trusted),
                security_level: Some(entry.security_level),
            },
        );
    }
    Ok(PreparedTrustUpdate { lock, path, config })
}

/// Replace the trust entries after checking the revision under the trust file
/// lock. The global settings page can add, edit, and remove entries.
pub fn save_entries_checked(entries: &[TrustEntry], expected_revision: &str) -> Result<(), String> {
    prepare_entries_checked(entries, expected_revision)?.commit()
}

pub const TRUST_PROMPT: &str = "信任该目录将允许其中 HTML 在主站点无 CSP、以同源脚本运行（可读全站数据）；不信任仍可只读浏览与下载。\n是否信任该目录？[y/N] ";

fn read_prompt_answer() -> Option<bool> {
    if !std::io::stdin().is_terminal() {
        return None;
    }
    print!("{TRUST_PROMPT}");
    let _ = std::io::stdout().flush();
    let mut line = String::new();
    if std::io::stdin().read_line(&mut line).is_err() {
        return Some(false);
    }
    Some(matches!(
        line.trim().to_ascii_lowercase().as_str(),
        "y" | "yes" | "是" | "信任"
    ))
}

/// Trust precedence: explicit flags, then the stored answer, then the
/// interactive prompt. Explicit flags and prompted answers are persisted;
/// `run` options always belong to the run unit's stored configuration.
fn decide_trust(
    cli_trust: bool,
    cli_untrusted: bool,
    stored: Option<bool>,
    prompt: impl FnOnce() -> Option<bool>,
) -> (bool, bool) {
    if cli_trust {
        (true, true)
    } else if cli_untrusted {
        (false, true)
    } else if let Some(value) = stored {
        (value, false)
    } else {
        match prompt() {
            Some(value) => (value, true),
            None => (false, false),
        }
    }
}

/// Security level precedence: explicit flag (persisted), then stored, then 0.
fn decide_level(cli_level: Option<u8>, stored: Option<u8>) -> (u8, bool) {
    match cli_level {
        Some(level) => (level, true),
        None => (stored.unwrap_or(0), false),
    }
}

/// Resolve trust and security level for `root`.
///
/// `--trust` / `--untrusted`, `--security-level` and an interactive answer are
/// all persisted as settings for this root.
pub fn resolve(cli: &Cli, root: &Path) -> Result<TrustState> {
    let config = load_config();
    let stored = config.root_entry(root);

    let (trusted, persist_trust) = decide_trust(
        cli.trust,
        cli.untrusted,
        stored.and_then(|entry| entry.trusted),
        read_prompt_answer,
    );
    let (level, persist_level) = decide_level(
        cli.security_level,
        stored.and_then(|entry| entry.security_level),
    );

    if persist_trust || persist_level {
        let merge_trust = persist_trust.then_some(trusted);
        let merge_level = persist_level.then_some(level);
        if let Err(err) = update_config(|config| {
            let entry = config.root_entry_mut(root);
            if let Some(value) = merge_trust {
                entry.trusted = Some(value);
            }
            if let Some(value) = merge_level {
                entry.security_level = Some(value);
            }
        }) {
            eprintln!("warning: could not save trust config: {err}");
        }
    }

    Ok(TrustState::new(trusted, level))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trust_flags_win_and_persist() {
        assert_eq!(
            decide_trust(true, false, Some(false), || Some(false)),
            (true, true)
        );
        assert_eq!(
            decide_trust(false, true, Some(true), || Some(true)),
            (false, true)
        );
    }

    #[test]
    fn stored_trust_is_used_without_prompting() {
        assert_eq!(
            decide_trust(false, false, Some(true), || panic!("prompt")),
            (true, false)
        );
        assert_eq!(
            decide_trust(false, false, Some(false), || panic!("prompt")),
            (false, false)
        );
    }

    #[test]
    fn missing_trust_prompts_and_persists() {
        assert_eq!(
            decide_trust(false, false, None, || Some(true)),
            (true, true)
        );
        assert_eq!(
            decide_trust(false, false, None, || Some(false)),
            (false, true)
        );
    }

    #[test]
    fn non_tty_prompt_is_not_persisted() {
        assert_eq!(decide_trust(false, false, None, || None), (false, false));
    }

    #[test]
    fn security_level_flag_persists_and_stored_level_is_reused() {
        assert_eq!(decide_level(Some(3), Some(1)), (3, true));
        assert_eq!(decide_level(None, Some(1)), (1, false));
        assert_eq!(decide_level(None, None), (0, false));
    }

    #[test]
    fn config_round_trips_and_creates_parent_dirs() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested").join("trust.toml");
        let mut config = TrustConfig::default();
        config.roots.insert(
            "/tmp/docs".to_string(),
            RootTrust {
                trusted: Some(true),
                security_level: Some(3),
            },
        );
        save_config_to(&path, &config).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("trusted = true"));
        assert!(text.contains("security_level = 3"));

        let loaded = load_config_from(&path);
        let entry = loaded.roots.get("/tmp/docs").unwrap();
        assert_eq!(entry.trusted, Some(true));
        assert_eq!(entry.security_level, Some(3));
    }

    #[test]
    fn merging_equivalent_root_spellings_leaves_one_entry() {
        let dir = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(dir.path()).unwrap();
        let canonical = root.to_string_lossy().to_string();
        let trailing = format!("{canonical}{}", std::path::MAIN_SEPARATOR);
        let mut config = TrustConfig::default();
        config.roots.insert(
            canonical.clone(),
            RootTrust {
                trusted: Some(false),
                security_level: Some(1),
            },
        );
        config.roots.insert(
            trailing.clone(),
            RootTrust {
                trusted: Some(false),
                security_level: None,
            },
        );
        assert!(config.root_entry(&root).is_some());
        config.root_entry_mut(&root).trusted = Some(true);
        assert_eq!(config.roots.len(), 1);
        assert_eq!(config.roots.keys().next().unwrap(), &canonical);
        assert_eq!(config.roots[&canonical].trusted, Some(true));
        config.root_entry_mut(&root).trusted = Some(true);
        assert_eq!(config.roots.len(), 1);
    }

    #[test]
    fn missing_config_is_empty_and_malformed_falls_back_to_default() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("absent.toml");
        assert!(load_config_from(&missing).roots.is_empty());

        let malformed = dir.path().join("broken.toml");
        std::fs::write(&malformed, "not = [valid").unwrap();
        assert!(load_config_from(&malformed).roots.is_empty());
    }

    #[test]
    fn unset_fields_are_omitted_from_toml() {
        let mut config = TrustConfig::default();
        config.roots.insert(
            "/tmp/docs".to_string(),
            RootTrust {
                trusted: Some(false),
                security_level: None,
            },
        );
        let text = toml::to_string_pretty(&config).unwrap();
        assert!(text.contains("trusted = false"));
        assert!(!text.contains("security_level"));
    }

    #[test]
    fn trust_prompt_explains_same_origin_html_consequence() {
        assert!(TRUST_PROMPT.contains("HTML"));
        assert!(TRUST_PROMPT.contains("同源脚本"));
        assert!(TRUST_PROMPT.ends_with("是否信任该目录？[y/N] "));
    }
}
