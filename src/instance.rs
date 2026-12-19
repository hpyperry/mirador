//! Per-instance configuration locations and runtime registry.
//!
//! Global configuration (plugins, trust) stays in the base config directory.
//! Each serving instance gets its own directory (`instances/<id>/` or an
//! explicit `--profile <dir>`), its own settings/TLS/settings-link files, and
//! an OS file lock under `run/locks/`. A running process registers a short
//! runtime code in `run/<code>.toml`; stale records are detected by checking
//! whether the instance lock is still held by a live process.

use std::fs::{File, OpenOptions};
use std::io::Write as _;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result, bail};
use rand::RngExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const RUN_DIR: &str = "run";
const LOCK_DIR: &str = "locks";
const INSTANCES_DIR: &str = "instances";
const CODE_ALPHABET: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";

#[derive(Debug, Clone)]
pub struct InstanceLocation {
    /// Persistent config identity: profile name, `root-<hash>`, or `path-<hash>`.
    pub config_id: String,
    /// Directory holding this instance's `settings.toml`, `tls/` and link file.
    pub config_dir: PathBuf,
    /// Raw `--profile` value when supplied.
    pub profile: Option<String>,
}

impl InstanceLocation {
    pub fn settings_path(&self) -> PathBuf {
        self.config_dir.join("settings.toml")
    }

    pub fn link_path(&self) -> PathBuf {
        self.config_dir.join("settings-link.toml")
    }

    pub fn tls_dir(&self) -> PathBuf {
        self.config_dir.join("tls")
    }
}

/// Resolved instance context shared with the server for footer, settings page,
/// links and runtime registration.
#[derive(Debug, Clone)]
pub struct RuntimeContext {
    pub base_dir: PathBuf,
    pub location: InstanceLocation,
    pub root: PathBuf,
    pub code: String,
    pub lock_path: PathBuf,
}

impl RuntimeContext {
    pub fn config_id(&self) -> &str {
        &self.location.config_id
    }

    pub fn config_dir(&self) -> &Path {
        &self.location.config_dir
    }

    pub fn settings_path(&self) -> PathBuf {
        self.location.settings_path()
    }

    pub fn link_path(&self) -> PathBuf {
        self.location.link_path()
    }

    pub fn tls_dir(&self) -> PathBuf {
        self.location.tls_dir()
    }
}

/// Location for the default instance, keyed by the canonical root path.
pub fn location_for_root(base: &Path, root: &Path) -> InstanceLocation {
    let hash = short_hash(&root.to_string_lossy());
    let config_id = format!("root-{hash}");
    InstanceLocation {
        config_id: config_id.clone(),
        config_dir: base.join(INSTANCES_DIR).join(&config_id),
        profile: None,
    }
}

/// Location for `--profile <name>` or `--profile <directory>`.
pub fn location_for_profile(base: &Path, raw: &str) -> Result<InstanceLocation> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        bail!("--profile 不能为空");
    }
    let path = Path::new(trimmed);
    let looks_like_path = path.is_absolute()
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains(':');
    if looks_like_path {
        let config_dir = normalize_profile_dir(trimmed)?;
        let hash = short_hash(&config_dir.to_string_lossy());
        return Ok(InstanceLocation {
            config_id: format!("path-{hash}"),
            config_dir,
            profile: Some(trimmed.to_string()),
        });
    }
    validate_profile_name(trimmed)?;
    let mut config_dir = base.join(INSTANCES_DIR).join(trimmed);
    if let Ok(canonical) = std::fs::canonicalize(&config_dir)
        && canonical.is_dir()
    {
        config_dir = canonical;
    }
    Ok(InstanceLocation {
        config_id: trimmed.to_string(),
        config_dir,
        profile: Some(trimmed.to_string()),
    })
}

fn validate_profile_name(name: &str) -> Result<()> {
    if name.len() > 64
        || name == "."
        || name == ".."
        || !name
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
    {
        bail!(
            "profile 名称只能包含字母、数字、'-'、'_'、'.'，长度不超过 64；指定目录请使用带分隔符的路径"
        );
    }
    Ok(())
}

fn normalize_profile_dir(raw: &str) -> Result<PathBuf> {
    let path = Path::new(raw);
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .context("无法获取当前目录")?
            .join(path)
    };
    let cleaned = lexical_clean(&absolute);
    if cleaned.exists() {
        let canonical = std::fs::canonicalize(&cleaned)
            .with_context(|| format!("无法解析 profile 目录: {}", cleaned.display()))?;
        if !canonical.is_dir() {
            bail!("profile 路径不是目录: {}", canonical.display());
        }
        return Ok(canonical);
    }
    let mut suffix = Vec::new();
    let mut ancestor = cleaned.as_path();
    while !ancestor.exists() {
        let Some(name) = ancestor.file_name() else {
            return Ok(cleaned);
        };
        suffix.push(name.to_os_string());
        let Some(parent) = ancestor.parent() else {
            return Ok(cleaned);
        };
        ancestor = parent;
    }
    let mut base = std::fs::canonicalize(ancestor).unwrap_or_else(|_| ancestor.to_path_buf());
    for part in suffix.into_iter().rev() {
        base.push(part);
    }
    Ok(base)
}

fn lexical_clean(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    out.push(component.as_os_str());
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

pub fn short_hash(text: &str) -> String {
    let digest = Sha256::digest(text.as_bytes());
    let mut out = String::with_capacity(12);
    for byte in digest.iter().take(6) {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

pub fn run_dir(base: &Path) -> PathBuf {
    base.join(RUN_DIR)
}

fn locks_dir(base: &Path) -> PathBuf {
    run_dir(base).join(LOCK_DIR)
}

pub fn lock_path_for(base: &Path, config_dir: &Path) -> PathBuf {
    let key = short_hash(&config_dir.to_string_lossy());
    locks_dir(base).join(format!("{key}.lock"))
}

/// Exclusive OS file lock held for the lifetime of the serving process.
pub struct InstanceLock {
    path: PathBuf,
    _file: File,
}

impl InstanceLock {
    pub fn acquire(base: &Path, config_dir: &Path) -> Result<Self> {
        let lock_path = lock_path_for(base, config_dir);
        let parent = lock_path.parent().expect("lock path has parent");
        std::fs::create_dir_all(parent)
            .with_context(|| format!("无法创建运行锁目录: {}", parent.display()))?;
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&lock_path)
            .with_context(|| format!("无法打开实例锁: {}", lock_path.display()))?;
        match file.try_lock() {
            Ok(()) => {}
            Err(std::fs::TryLockError::WouldBlock) => {
                bail!(
                    "该实例配置已有进程在运行：{}\n如需同时运行多个实例，请使用 --profile 指定不同名称或目录。",
                    config_dir.display()
                );
            }
            Err(std::fs::TryLockError::Error(error)) => {
                bail!("无法锁定实例配置 {}: {error}", config_dir.display());
            }
        }
        Ok(Self {
            path: lock_path,
            _file: file,
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

fn lock_held(lock_path: &Path) -> bool {
    let Ok(file) = OpenOptions::new().read(true).write(true).open(lock_path) else {
        return false;
    };
    match file.try_lock() {
        Ok(()) => {
            let _ = file.unlock();
            false
        }
        Err(std::fs::TryLockError::WouldBlock) => true,
        Err(std::fs::TryLockError::Error(_)) => true,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeRecord {
    pub code: String,
    pub pid: u32,
    pub started_unix: u64,
    pub version: String,
    pub root: String,
    pub config_id: String,
    pub config_dir: String,
    pub settings_path: String,
    pub lock_path: String,
    pub main_origin: String,
    pub main_port: u16,
    pub settings_origin: String,
    pub settings_port: Option<u16>,
}

pub struct RuntimeFileGuard {
    path: PathBuf,
}

impl RuntimeFileGuard {
    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for RuntimeFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

pub fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub fn generate_code(base: &Path) -> String {
    let dir = run_dir(base);
    let mut rng = rand::rng();
    loop {
        let mut code = String::with_capacity(8);
        for _ in 0..8 {
            let index = rng.random_range(0..CODE_ALPHABET.len());
            code.push(CODE_ALPHABET[index] as char);
        }
        if !dir.join(format!("{code}.toml")).exists() {
            return code;
        }
    }
}

/// Write `run/<code>.toml` atomically; the returned guard removes it on normal exit.
pub fn write_runtime(base: &Path, record: &RuntimeRecord) -> Result<RuntimeFileGuard> {
    let dir = run_dir(base);
    std::fs::create_dir_all(&dir)
        .with_context(|| format!("无法创建运行目录: {}", dir.display()))?;
    let path = dir.join(format!("{}.toml", record.code));
    let temp = dir.join(format!("{}.toml.tmp", record.code));
    let text = toml::to_string_pretty(record).context("无法序列化实例运行信息")?;
    write_private(&temp, &text)?;
    if std::fs::rename(&temp, &path).is_err() {
        write_private(&path, &text)?;
        let _ = std::fs::remove_file(&temp);
    }
    Ok(RuntimeFileGuard { path })
}

/// Remove runtime files whose instance lock is no longer held, plus stale temp files.
pub fn cleanup_stale_runtime(base: &Path) {
    let dir = run_dir(base);
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        if name.ends_with(".tmp") {
            let _ = std::fs::remove_file(&path);
            continue;
        }
        if !name.ends_with(".toml") {
            continue;
        }
        let Some(text) = std::fs::read_to_string(&path).ok() else {
            continue;
        };
        match toml::from_str::<RuntimeRecord>(&text) {
            Ok(record) => {
                if !lock_held(Path::new(&record.lock_path)) {
                    let _ = std::fs::remove_file(&path);
                }
            }
            Err(_) => {
                let _ = std::fs::remove_file(&path);
            }
        }
    }
}

fn code_is_valid(code: &str) -> bool {
    (6..=16).contains(&code.len())
        && code
            .chars()
            .all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit())
}

pub fn read_runtime_record(base: &Path, code: &str) -> Option<RuntimeRecord> {
    if !code_is_valid(code) {
        return None;
    }
    let dir = run_dir(base);
    let path = dir.join(format!("{code}.toml"));
    let text = std::fs::read_to_string(&path).ok()?;
    let record: RuntimeRecord = toml::from_str(&text).ok()?;
    if record.code != code {
        return None;
    }
    if !lock_held(Path::new(&record.lock_path)) {
        let _ = std::fs::remove_file(&path);
        return None;
    }
    Some(record)
}

pub fn list_live_instances(base: &Path) -> Vec<RuntimeRecord> {
    cleanup_stale_runtime(base);
    let dir = run_dir(base);
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut records = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|value| value.to_str()) != Some("toml") {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(record) = toml::from_str::<RuntimeRecord>(&text) else {
            continue;
        };
        if lock_held(Path::new(&record.lock_path)) {
            records.push(record);
        } else {
            let _ = std::fs::remove_file(&path);
        }
    }
    records.sort_by(|left, right| {
        left.started_unix
            .cmp(&right.started_unix)
            .then_with(|| left.code.cmp(&right.code))
    });
    records
}

fn write_private(path: &Path, text: &str) -> Result<()> {
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(path)
        .with_context(|| format!("无法写入 {}", path.display()))?;
    file.write_all(text.as_bytes())
        .with_context(|| format!("无法写入 {}", path.display()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_location_is_stable_for_same_canonical_root() {
        let base = Path::new("/tmp/mirador-base");
        let root = Path::new("/tmp/some-root");
        let first = location_for_root(base, root);
        let second = location_for_root(base, root);
        assert_eq!(first.config_id, second.config_id);
        assert!(first.config_id.starts_with("root-"));
        assert_eq!(
            first.config_dir,
            base.join("instances").join(&first.config_id)
        );
        assert_ne!(
            first.config_id,
            location_for_root(base, Path::new("/tmp/other-root")).config_id
        );
    }

    #[test]
    fn profile_name_and_path_resolve_differently() {
        let base = tempfile::tempdir().unwrap();
        let named = location_for_profile(base.path(), "team-a").unwrap();
        assert_eq!(named.config_id, "team-a");
        assert_eq!(named.config_dir, base.path().join("instances/team-a"));
        let custom = tempfile::tempdir().unwrap();
        let custom_raw = custom.path().to_string_lossy().to_string();
        let path = location_for_profile(base.path(), &custom_raw).unwrap();
        assert!(path.config_id.starts_with("path-"));
        assert_eq!(
            path.config_dir,
            std::fs::canonicalize(custom.path()).unwrap()
        );
        assert!(location_for_profile(base.path(), "bad name").is_err());
    }
}
