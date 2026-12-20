//! Instance types, shared profile configuration and runtime registry.
//!
//! An instance is one serving process identified by its runtime code. Without
//! `--profile` it is ephemeral: settings stay in memory and no instance config
//! directory is created. With `--profile` it loads a shared profile directory
//! (`instances/<name>/` or an explicit directory); several instances may use
//! the same profile concurrently. Every running process registers a short
//! runtime code in `run/<code>.toml` and holds its own liveness lock under
//! `run/locks/`; stale records are removed once that lock is no longer held.

use std::fs::{File, OpenOptions};
use std::io::Write as _;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result, bail};
use rand::RngExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const RUN_DIR: &str = "run";
const LOCK_DIR: &str = "locks";
const INSTANCES_DIR: &str = "instances";
const CODE_ALPHABET: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum InstanceKind {
    #[default]
    Ephemeral,
    Profile,
}

impl InstanceKind {
    pub fn label(self) -> &'static str {
        match self {
            Self::Ephemeral => "临时",
            Self::Profile => "持久",
        }
    }
}

#[derive(Debug, Clone)]
pub struct InstanceLocation {
    /// Persistent config identity: profile name or `path-<hash>`.
    pub config_id: String,
    /// Directory holding this profile's `settings.toml`, `tls/` and link file.
    pub config_dir: PathBuf,
    /// Raw `--profile` value when supplied, or the chosen profile name.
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

    pub fn display_name(&self) -> String {
        match &self.profile {
            Some(raw) if is_simple_profile_name(raw) => raw.clone(),
            _ => self.config_id.clone(),
        }
    }
}

/// Resolved instance context shared with the server for footer, settings page,
/// links and runtime registration. The profile location can be attached when
/// an ephemeral instance is saved into a new persistent profile.
#[derive(Debug)]
pub struct RuntimeContext {
    pub base_dir: PathBuf,
    pub root: PathBuf,
    pub code: String,
    pub lock_path: PathBuf,
    location: Mutex<Option<InstanceLocation>>,
    cli_overrides: Mutex<Vec<String>>,
}

impl RuntimeContext {
    pub fn new(
        base_dir: PathBuf,
        root: PathBuf,
        code: String,
        lock_path: PathBuf,
        location: Option<InstanceLocation>,
    ) -> Self {
        Self {
            base_dir,
            root,
            code,
            lock_path,
            location: Mutex::new(location),
            cli_overrides: Mutex::new(Vec::new()),
        }
    }

    pub fn set_cli_overrides(&self, fields: Vec<String>) {
        *self.cli_overrides.lock().unwrap() = fields;
    }

    pub fn cli_overrides(&self) -> Vec<String> {
        self.cli_overrides.lock().unwrap().clone()
    }

    pub fn clear_cli_overrides(&self) {
        self.cli_overrides.lock().unwrap().clear();
    }

    pub fn kind(&self) -> InstanceKind {
        if self.profile_location().is_some() {
            InstanceKind::Profile
        } else {
            InstanceKind::Ephemeral
        }
    }

    pub fn profile_location(&self) -> Option<InstanceLocation> {
        self.location.lock().unwrap().clone()
    }

    pub fn set_profile_location(&self, location: InstanceLocation) {
        *self.location.lock().unwrap() = Some(location);
    }

    /// Raw `--profile` value or chosen profile name, used when restarting.
    pub fn profile_name(&self) -> Option<String> {
        self.profile_location()
            .and_then(|location| location.profile)
    }

    pub fn config_id(&self) -> Option<String> {
        self.profile_location().map(|location| location.config_id)
    }

    pub fn config_dir(&self) -> Option<PathBuf> {
        self.profile_location().map(|location| location.config_dir)
    }

    pub fn settings_path(&self) -> Option<PathBuf> {
        self.profile_location()
            .map(|location| location.settings_path())
    }

    pub fn tls_dir(&self) -> Option<PathBuf> {
        self.profile_location().map(|location| location.tls_dir())
    }

    pub fn link_path(&self) -> PathBuf {
        match self.profile_location() {
            Some(location) => location.link_path(),
            None => ephemeral_link_path(&self.base_dir, &self.code),
        }
    }

    pub fn public_label(&self) -> String {
        match self.profile_location() {
            None => "临时实例".to_string(),
            Some(location) => match &location.profile {
                Some(raw) if is_simple_profile_name(raw) => format!("配置 {raw}"),
                _ => "持久实例".to_string(),
            },
        }
    }
}

fn is_simple_profile_name(raw: &str) -> bool {
    let trimmed = raw.trim();
    !trimmed.is_empty()
        && trimmed == raw
        && !trimmed.contains('/')
        && !trimmed.contains('\\')
        && !trimmed.contains(':')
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

/// Location for a new persistent profile created from the settings page.
pub fn location_for_new_profile(base: &Path, raw: &str) -> Result<InstanceLocation> {
    let trimmed = raw.trim();
    validate_new_profile_name(trimmed)?;
    let config_dir = base.join(INSTANCES_DIR).join(trimmed);
    Ok(InstanceLocation {
        config_id: trimmed.to_string(),
        config_dir,
        profile: Some(trimmed.to_string()),
    })
}

pub fn validate_new_profile_name(name: &str) -> Result<()> {
    if name.is_empty() {
        bail!("profile 名称不能为空");
    }
    if name.contains('/') || name.contains('\\') || name.contains(':') {
        bail!("profile 名称只能填写名称，不能包含路径分隔符");
    }
    validate_profile_name(name)
}

pub fn validate_profile_name(name: &str) -> Result<()> {
    if name.len() > 64
        || name == "."
        || name == ".."
        || name.ends_with('.')
        || !name
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
    {
        bail!(
            "profile 名称只能包含字母、数字、'-'、'_'、'.'，长度不超过 64 且不能以 '.' 结尾；指定目录请使用带分隔符的路径"
        );
    }
    let upper = name.to_ascii_uppercase();
    let reserved = matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (upper.len() == 4
            && (upper.starts_with("COM") || upper.starts_with("LPT"))
            && upper.as_bytes()[3].is_ascii_digit()
            && upper.as_bytes()[3] != b'0');
    if reserved {
        bail!("profile 名称不能使用系统保留名：{name}");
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

pub fn lock_path_for_code(base: &Path, code: &str) -> PathBuf {
    locks_dir(base).join(format!("{code}.lock"))
}

pub fn ephemeral_link_path(base: &Path, code: &str) -> PathBuf {
    run_dir(base).join(format!("{code}.link.toml"))
}

pub fn settings_stop_path(base: &Path, code: &str) -> PathBuf {
    run_dir(base).join(format!("{code}.settings.stop"))
}

pub fn settings_ready_path(base: &Path, code: &str) -> PathBuf {
    run_dir(base).join(format!("{code}.settings.ready"))
}

pub fn settings_process_lock_path(base: &Path, code: &str) -> PathBuf {
    locks_dir(base).join(format!("settings-{code}.lock"))
}

pub fn restart_request_path(base: &Path, code: &str) -> PathBuf {
    run_dir(base).join(format!("{code}.restart.toml"))
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RestartRequest {
    #[serde(default)]
    pub profile: Option<String>,
}

pub fn request_restart(base: &Path, code: &str, profile: Option<&str>) -> Result<()> {
    let path = restart_request_path(base, code);
    let temp = path.with_extension("toml.tmp");
    let request = RestartRequest {
        profile: profile.map(str::to_string),
    };
    let text = toml::to_string(&request).context("无法序列化重启请求")?;
    write_private(&temp, &text)?;
    if std::fs::rename(&temp, &path).is_err() {
        write_private(&path, &text)?;
        let _ = std::fs::remove_file(&temp);
    }
    Ok(())
}

pub fn restart_request_pending(base: &Path, code: &str) -> bool {
    restart_request_path(base, code).exists()
}

pub fn take_restart_request(base: &Path, code: &str) -> Option<Option<String>> {
    let path = restart_request_path(base, code);
    let text = std::fs::read_to_string(&path).ok()?;
    let _ = std::fs::remove_file(&path);
    let request: RestartRequest = toml::from_str(&text).unwrap_or_default();
    Some(request.profile)
}

pub fn runtime_lock_held(lock_path: &Path) -> bool {
    lock_held(lock_path)
}

pub fn read_runtime_record_unchecked(base: &Path, code: &str) -> Option<RuntimeRecord> {
    if !code_is_valid(code) {
        return None;
    }
    let path = run_dir(base).join(format!("{code}.toml"));
    let text = std::fs::read_to_string(path).ok()?;
    toml::from_str(&text).ok()
}

pub fn update_runtime_settings_origin(
    base: &Path,
    code: &str,
    origin: &str,
    port: Option<u16>,
) -> Result<()> {
    let dir = run_dir(base);
    let path = dir.join(format!("{code}.toml"));
    let Ok(text) = std::fs::read_to_string(&path) else {
        return Ok(());
    };
    let Ok(mut record) = toml::from_str::<RuntimeRecord>(&text) else {
        return Ok(());
    };
    record.settings_origin = origin.to_string();
    record.settings_port = port;
    let temp = dir.join(format!("{code}.toml.tmp"));
    let text = toml::to_string_pretty(&record).context("无法序列化实例运行信息")?;
    write_private(&temp, &text)?;
    if std::fs::rename(&temp, &path).is_err() {
        write_private(&path, &text)?;
        let _ = std::fs::remove_file(&temp);
    }
    Ok(())
}

pub fn clear_runtime_cli_overrides(base: &Path, code: &str) -> Result<()> {
    let dir = run_dir(base);
    let path = dir.join(format!("{code}.toml"));
    let Ok(text) = std::fs::read_to_string(&path) else {
        return Ok(());
    };
    let Ok(mut record) = toml::from_str::<RuntimeRecord>(&text) else {
        return Ok(());
    };
    record.cli_overrides.clear();
    let temp = dir.join(format!("{code}.toml.tmp"));
    let text = toml::to_string_pretty(&record).context("无法序列化实例运行信息")?;
    write_private(&temp, &text)?;
    if std::fs::rename(&temp, &path).is_err() {
        write_private(&path, &text)?;
        let _ = std::fs::remove_file(&temp);
    }
    Ok(())
}

pub fn link_path_for_record(base: &Path, record: &RuntimeRecord) -> Result<PathBuf> {
    match record.kind {
        InstanceKind::Ephemeral => Ok(ephemeral_link_path(base, &record.code)),
        InstanceKind::Profile => {
            let config_dir = record
                .config_dir
                .as_deref()
                .ok_or_else(|| anyhow::anyhow!("实例 {} 缺少配置目录", record.code))?;
            Ok(Path::new(config_dir).join("settings-link.toml"))
        }
    }
}

/// Exclusive OS file lock held for the lifetime of the serving process.
pub struct InstanceLock {
    path: PathBuf,
    file: Option<File>,
}

impl InstanceLock {
    pub fn acquire_code(base: &Path, code: &str) -> Result<Self> {
        let lock_path = lock_path_for_code(base, code);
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
                bail!("运行码 {code} 的实例锁已被占用，请重试");
            }
            Err(std::fs::TryLockError::Error(error)) => {
                bail!("无法锁定实例 {}: {error}", lock_path.display());
            }
        }
        Ok(Self {
            path: lock_path,
            file: Some(file),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for InstanceLock {
    fn drop(&mut self) {
        self.file.take();
        let _ = std::fs::remove_file(&self.path);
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
    #[serde(default)]
    pub kind: InstanceKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
    pub pid: u32,
    pub started_unix: u64,
    pub version: String,
    pub root: String,
    /// Canonical startup working directory: the default `--root` for this
    /// instance. The settings process uses it to tell a CLI root override
    /// apart from the built-in default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_root: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings_path: Option<String>,
    pub lock_path: String,
    pub main_origin: String,
    pub main_port: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub html_port: Option<u16>,
    pub settings_origin: String,
    pub settings_port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effective: Option<crate::settings::EffectiveSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trusted: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub security_level: Option<u8>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cli_overrides: Vec<String>,
}

pub struct RuntimeFileGuard {
    path: PathBuf,
    extra_paths: Vec<PathBuf>,
}

impl RuntimeFileGuard {
    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for RuntimeFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
        for path in &self.extra_paths {
            let _ = std::fs::remove_file(path);
        }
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
    let mut extra_paths = Vec::new();
    if record.kind == InstanceKind::Ephemeral {
        let link = ephemeral_link_path(base, &record.code);
        extra_paths.push(link.with_extension("lock"));
        extra_paths.push(link);
    }
    Ok(RuntimeFileGuard { path, extra_paths })
}

/// Rewrite the identity fields of an existing runtime record after an
/// ephemeral instance saves its settings into a new persistent profile.
pub fn update_runtime_profile(
    base: &Path,
    code: &str,
    location: Option<&InstanceLocation>,
) -> Result<()> {
    let dir = run_dir(base);
    let path = dir.join(format!("{code}.toml"));
    let text = std::fs::read_to_string(&path)
        .with_context(|| format!("无法读取运行记录 {}", path.display()))?;
    let mut record: RuntimeRecord = toml::from_str(&text).context("无法解析实例运行信息")?;
    match location {
        Some(location) => {
            record.kind = InstanceKind::Profile;
            record.profile = location.profile.clone();
            record.config_id = Some(location.config_id.clone());
            record.config_dir = Some(location.config_dir.to_string_lossy().to_string());
            record.settings_path = Some(location.settings_path().to_string_lossy().to_string());
        }
        None => {
            record.kind = InstanceKind::Ephemeral;
            record.profile = None;
            record.config_id = None;
            record.config_dir = None;
            record.settings_path = None;
        }
    }
    let temp = dir.join(format!("{code}.toml.tmp"));
    let text = toml::to_string_pretty(&record).context("无法序列化实例运行信息")?;
    write_private(&temp, &text)?;
    if std::fs::rename(&temp, &path).is_err() {
        write_private(&path, &text)?;
        let _ = std::fs::remove_file(&temp);
    }
    Ok(())
}

fn remove_ephemeral_aux(base: &Path, code: &str) {
    let link = ephemeral_link_path(base, code);
    let _ = std::fs::remove_file(link.with_extension("lock"));
    let _ = std::fs::remove_file(link);
}

/// Remove abandoned profile staging directories older than an hour. Fresh
/// directories may belong to another instance's in-flight first save.
pub fn cleanup_stale_staging(base: &Path) {
    let dir = base.join(INSTANCES_DIR);
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return;
    };
    let cutoff = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
        .saturating_sub(3600);
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        if !name.starts_with(".staging-") || !path.is_dir() {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        let modified = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_secs())
            .unwrap_or(u64::MAX);
        if modified < cutoff {
            let _ = std::fs::remove_dir_all(&path);
        }
    }
}

/// Remove runtime files whose instance lock is no longer held, plus stale temp files.
pub fn cleanup_stale_runtime(base: &Path) {
    cleanup_stale_staging(base);
    let dir = run_dir(base);
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return;
    };
    let mut live_codes = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        if name.ends_with(".tmp") {
            let _ = std::fs::remove_file(&path);
            continue;
        }
        if !name.ends_with(".toml") || name.ends_with(".link.toml") {
            continue;
        }
        let Some(text) = std::fs::read_to_string(&path).ok() else {
            continue;
        };
        match toml::from_str::<RuntimeRecord>(&text) {
            Ok(record) => {
                if lock_held(Path::new(&record.lock_path)) {
                    live_codes.push(record.code.clone());
                } else {
                    let _ = std::fs::remove_file(&path);
                    let _ = std::fs::remove_file(&record.lock_path);
                    if record.kind == InstanceKind::Ephemeral {
                        remove_ephemeral_aux(base, &record.code);
                    }
                }
            }
            Err(_) => {
                let _ = std::fs::remove_file(&path);
            }
        }
    }
    // Remove orphan files left by ephemeral instances that are no longer registered.
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
                continue;
            };
            if let Some(code) = name.strip_suffix(".link.toml")
                && !live_codes.iter().any(|live| live == code)
            {
                let _ = std::fs::remove_file(path.with_extension("lock"));
                let _ = std::fs::remove_file(path);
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
        let _ = std::fs::remove_file(&record.lock_path);
        if record.kind == InstanceKind::Ephemeral {
            remove_ephemeral_aux(base, &record.code);
        }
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
        if path
            .file_name()
            .and_then(|value| value.to_str())
            .is_some_and(|name| name.ends_with(".link.toml"))
        {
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
            let _ = std::fs::remove_file(&record.lock_path);
            if record.kind == InstanceKind::Ephemeral {
                remove_ephemeral_aux(base, &record.code);
            }
        }
    }
    records.sort_by(|left, right| {
        left.started_unix
            .cmp(&right.started_unix)
            .then_with(|| left.code.cmp(&right.code))
    });
    records
}

/// Create a private staging directory for a profile that is being created from
/// an ephemeral instance's first save.
pub fn create_profile_staging(base: &Path, name: &str) -> Result<PathBuf> {
    let dir = base.join(INSTANCES_DIR);
    std::fs::create_dir_all(&dir)
        .with_context(|| format!("无法创建实例配置目录: {}", dir.display()))?;
    let mut rng = rand::rng();
    for _ in 0..32 {
        let suffix: String = (0..8)
            .map(|_| CODE_ALPHABET[rng.random_range(0..CODE_ALPHABET.len())] as char)
            .collect();
        let staging = dir.join(format!(".staging-{name}-{suffix}"));
        match std::fs::create_dir(&staging) {
            Ok(()) => {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ =
                        std::fs::set_permissions(&staging, std::fs::Permissions::from_mode(0o700));
                }
                return Ok(staging);
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(error)
                    .with_context(|| format!("无法创建 profile 暂存目录: {}", staging.display()));
            }
        }
    }
    bail!("无法生成唯一的 profile 暂存目录")
}

struct ProfileCreateLock {
    _file: File,
}

fn acquire_profile_create_lock(base: &Path) -> Result<ProfileCreateLock> {
    let dir = locks_dir(base);
    std::fs::create_dir_all(&dir)
        .with_context(|| format!("无法创建运行锁目录: {}", dir.display()))?;
    let lock_path = dir.join("profile-create.lock");
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(&lock_path)
        .with_context(|| format!("无法打开 profile 创建锁: {}", lock_path.display()))?;
    for _ in 0..400 {
        match file.try_lock() {
            Ok(()) => return Ok(ProfileCreateLock { _file: file }),
            Err(std::fs::TryLockError::WouldBlock) => {
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
            Err(error) => bail!("无法锁定 profile 创建操作: {error}"),
        }
    }
    bail!("等待 profile 创建锁超时")
}

/// Atomically publish a staged profile directory after checking the name is
/// still free. Serialized across processes with a small lock file so two
/// ephemeral instances cannot claim the same name at once.
pub fn commit_new_profile(base: &Path, location: &InstanceLocation, staging: &Path) -> Result<()> {
    let _lock = acquire_profile_create_lock(base)?;
    if location.config_dir.exists() {
        bail!("profile 已存在：{}，请换一个名称", location.display_name());
    }
    std::fs::rename(staging, &location.config_dir)
        .with_context(|| format!("无法创建 profile 目录 {}", location.config_dir.display()))?;
    Ok(())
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

    #[test]
    fn ephemeral_context_has_no_config_location() {
        let base = tempfile::tempdir().unwrap();
        let ctx = RuntimeContext::new(
            base.path().to_path_buf(),
            base.path().to_path_buf(),
            "abcd2345".to_string(),
            base.path().join("run/locks/abcd2345.lock"),
            None,
        );
        assert_eq!(ctx.kind(), InstanceKind::Ephemeral);
        assert!(ctx.config_dir().is_none());
        assert!(ctx.settings_path().is_none());
        assert!(ctx.tls_dir().is_none());
        assert_eq!(
            ctx.link_path(),
            ephemeral_link_path(base.path(), "abcd2345")
        );
        assert_eq!(ctx.public_label(), "临时实例");
    }

    #[test]
    fn new_profile_rejects_paths_and_duplicates() {
        let base = tempfile::tempdir().unwrap();
        assert!(location_for_new_profile(base.path(), "team-a").is_ok());
        assert!(location_for_new_profile(base.path(), "../escape").is_err());
        assert!(location_for_new_profile(base.path(), "a/b").is_err());
        let location = location_for_new_profile(base.path(), "shared").unwrap();
        let staging = create_profile_staging(base.path(), "shared").unwrap();
        commit_new_profile(base.path(), &location, &staging).unwrap();
        assert!(location.config_dir.is_dir());
        let staging2 = create_profile_staging(base.path(), "shared").unwrap();
        assert!(commit_new_profile(base.path(), &location, &staging2).is_err());
        let _ = std::fs::remove_dir_all(&staging2);
    }

    #[test]
    fn reserved_and_trailing_dot_profile_names_are_rejected() {
        let base = tempfile::tempdir().unwrap();
        for name in ["CON", "nul", "COM1", "lpt9", "team."] {
            assert!(
                location_for_new_profile(base.path(), name).is_err(),
                "{name}"
            );
        }
        assert!(location_for_new_profile(base.path(), "COM0").is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn stale_staging_directories_are_reclaimed() {
        let base = tempfile::tempdir().unwrap();
        let stale = create_profile_staging(base.path(), "old").unwrap();
        let fresh = create_profile_staging(base.path(), "new").unwrap();
        let old_time = SystemTime::now() - std::time::Duration::from_secs(2 * 3600);
        std::fs::File::open(&stale)
            .unwrap()
            .set_modified(old_time)
            .unwrap();
        cleanup_stale_staging(base.path());
        assert!(!stale.exists());
        assert!(fresh.exists());
    }

    #[test]
    fn runtime_profile_update_rewrites_identity() {
        let base = tempfile::tempdir().unwrap();
        let code = "abcd2345".to_string();
        let lock_path = lock_path_for_code(base.path(), &code);
        std::fs::create_dir_all(lock_path.parent().unwrap()).unwrap();
        std::fs::write(&lock_path, "").unwrap();
        let record = RuntimeRecord {
            code: code.clone(),
            kind: InstanceKind::Ephemeral,
            profile: None,
            pid: 1,
            started_unix: 1,
            version: "test".to_string(),
            root: "/tmp".to_string(),
            default_root: None,
            config_id: None,
            config_dir: None,
            settings_path: None,
            lock_path: lock_path.to_string_lossy().to_string(),
            main_origin: "http://127.0.0.1:1".to_string(),
            main_port: 1,
            html_port: None,
            settings_origin: String::new(),
            settings_port: None,
            effective: None,
            trusted: None,
            security_level: None,
            cli_overrides: Vec::new(),
        };
        let _guard = write_runtime(base.path(), &record).unwrap();
        let location = location_for_new_profile(base.path(), "saved").unwrap();
        update_runtime_profile(base.path(), &code, Some(&location)).unwrap();
        let text = std::fs::read_to_string(run_dir(base.path()).join("abcd2345.toml")).unwrap();
        let parsed: RuntimeRecord = toml::from_str(&text).unwrap();
        assert_eq!(parsed.kind, InstanceKind::Profile);
        assert_eq!(parsed.profile.as_deref(), Some("saved"));
        assert_eq!(
            parsed.config_dir.as_deref(),
            Some(location.config_dir.to_string_lossy().as_ref())
        );
    }
}
