//! Read-only archive preview backed by a process-private extraction cache.
//!
//! The server exposes an archive as a virtual directory (`/a.zip/docs/x.md`).
//! Nested archives (`/outer.zip/inner.zip/docs/x.md`) are entered lazily, one
//! layer per path segment, up to the configured depth. This module only
//! detects archive paths, extracts them safely and caches each extracted tree
//! independently. Layer walking, the depth limit and page rendering stay in
//! `server/browse.rs` and `server.rs`.

use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::fmt;
use std::fs::{self, File};
use std::hash::{Hash, Hasher};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::limits::{ArchiveLimits, size_label};
use crate::util::sha256_hex;
use zeroize::Zeroizing;

const STALE_AGE: Duration = Duration::from_secs(24 * 60 * 60);
const OWNER_LOCK_FILE: &str = ".mirador-owner.lock";
/// XZ blocks declare their own dictionary size. Cap the decoder allocation so
/// a tiny archive cannot reserve gigabytes before the extracted-size budget is
/// applied; 128 MiB still allows the common `xz -9` preset.
const XZ_MEM_LIMIT_KB: u32 = 128 * 1024;
const SEVEN_Z_MEM_LIMIT_KB: usize = 128 * 1024;
/// Longest symlink target we materialize in Trust mode. Linux `PATH_MAX` is
/// 4096 bytes; anything longer cannot be created on common filesystems and is
/// skipped and counted instead of failing the whole archive.
const MAX_SYMLINK_TARGET: usize = 4096;
/// How long an in-memory unlock grant survives without use. Refreshing/entering
/// again always asks for the password; this only bounds abandoned tabs.
const UNLOCK_TTL: Duration = Duration::from_secs(30 * 60);
const MAX_UNLOCK_SESSIONS: usize = 32;
const PASSWORD_FINGERPRINT_DOMAIN: &str = "mirador-archive-password\0";

/// ZIP-based containers exposed as virtual archives. They keep their own
/// extension as the page label; extraction is always the ZIP path.
const ZIP_CONTAINER_EXT: &[&str] = &[
    "zip", "jar", "war", "ear", "apk", "aar", "whl", "nupkg", "vsix", "xpi", "ipa", "aab", "epub",
    "cbz", "kmz",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArchiveKind {
    Zip,
    Tar,
    TarGz,
    TarBz2,
    TarXz,
    SevenZ,
}

impl ArchiveKind {
    pub fn detect(path: &Path) -> Option<Self> {
        let name = path.file_name()?.to_str()?.to_ascii_lowercase();
        if name.ends_with(".tar.gz") || name.ends_with(".tgz") {
            Some(Self::TarGz)
        } else if name.ends_with(".tar.bz2") || name.ends_with(".tbz2") || name.ends_with(".tbz") {
            Some(Self::TarBz2)
        } else if name.ends_with(".tar.xz") || name.ends_with(".txz") {
            Some(Self::TarXz)
        } else if name.ends_with(".tar") {
            Some(Self::Tar)
        } else if name.ends_with(".7z") {
            Some(Self::SevenZ)
        } else {
            let ext = path.extension()?.to_str()?.to_ascii_lowercase();
            ZIP_CONTAINER_EXT
                .contains(&ext.as_str())
                .then_some(Self::Zip)
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Zip => "ZIP",
            Self::Tar => "tar",
            Self::TarGz => "tar.gz",
            Self::TarBz2 => "tar.bz2",
            Self::TarXz => "tar.xz",
            Self::SevenZ => "7Z",
        }
    }

    /// tar aliases normalize to their canonical compression label; ZIP
    /// containers keep the container extension visible (JAR, EPUB, CBZ).
    pub fn label_for(self, path: &Path) -> String {
        if self != Self::Zip {
            return self.label().to_string();
        }
        let ext = path
            .extension()
            .and_then(OsStr::to_str)
            .unwrap_or("zip")
            .to_ascii_uppercase();
        if ext == "ZIP" { "ZIP".to_string() } else { ext }
    }
}

#[derive(Debug, Clone)]
pub struct ArchiveRequest {
    pub path: PathBuf,
    pub archive_rel: String,
    pub entry_rel: String,
    pub kind: ArchiveKind,
    pub size: u64,
    pub mtime: SystemTime,
}

/// Find the first path segment that is a real archive file. A real directory
/// named `foo.zip` wins and is traversed as a normal directory.
pub async fn detect(root: &Path, rel: &str) -> Option<ArchiveRequest> {
    let segments: Vec<&str> = rel.split('/').filter(|part| !part.is_empty()).collect();
    let mut prefix = String::new();
    for (index, segment) in segments.iter().enumerate() {
        if !prefix.is_empty() {
            prefix.push('/');
        }
        prefix.push_str(segment);
        let candidate = root.join(&prefix);
        let canonical = tokio::fs::canonicalize(&candidate).await.ok()?;
        if !canonical.starts_with(root) {
            return None;
        }
        let metadata = tokio::fs::metadata(&canonical).await.ok()?;
        if metadata.is_dir() {
            continue;
        }
        if !metadata.is_file() {
            return None;
        }
        let kind = ArchiveKind::detect(&canonical)?;
        return Some(ArchiveRequest {
            path: canonical,
            archive_rel: prefix,
            entry_rel: segments[index + 1..].join("/"),
            kind,
            size: metadata.len(),
            mtime: metadata.modified().unwrap_or(UNIX_EPOCH),
        });
    }
    None
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArchiveErrorKind {
    Other,
    TooLarge,
    /// The archive has encrypted entries and no usable password was supplied.
    /// Callers turn this into a password prompt instead of an error page.
    PasswordRequired,
    /// The supplied password did not decrypt the archive (or the encrypted
    /// data is damaged; the two cases are indistinguishable for AES/ZipCrypto).
    BadPassword,
}

#[derive(Debug, Clone)]
pub struct ArchiveError {
    pub message: String,
    pub kind: ArchiveErrorKind,
}

impl ArchiveError {
    pub(crate) fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            kind: ArchiveErrorKind::Other,
        }
    }

    fn too_large(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            kind: ArchiveErrorKind::TooLarge,
        }
    }

    fn password_required() -> Self {
        Self {
            message: "压缩包已加密，需要输入密码".to_string(),
            kind: ArchiveErrorKind::PasswordRequired,
        }
    }

    fn bad_password() -> Self {
        Self {
            message: "密码不正确，或加密数据已损坏，请重试".to_string(),
            kind: ArchiveErrorKind::BadPassword,
        }
    }

    pub fn is_too_large(&self) -> bool {
        self.kind == ArchiveErrorKind::TooLarge
    }
}

impl fmt::Display for ArchiveError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for ArchiveError {}

/// How link-like archive entries are treated while extracting.
///
/// `Skip` is the safety default for untrusted roots: nothing is written and
/// every link/device/FIFO entry is counted in [`SkippedEntries`]. `Trusted`
/// follows Linux `tar`/`unzip` semantics for trusted roots: symlinks and
/// in-archive hard links are materialized in the extraction cache, while
/// devices, FIFOs, sockets and other special entries are still skipped. A
/// trusted symlink is deliberately allowed to point anywhere on the host.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum LinkPolicy {
    #[default]
    Skip,
    Trusted,
}

/// Counts entries an archive asked us to create that we refuse to write:
/// symlinks, hardlinks, character/block devices, FIFOs and other special
/// files. They never become files in the extraction cache; normal entries in
/// the same archive stay previewable and the directory page shows a notice.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SkippedEntries {
    pub symlinks: usize,
    pub hardlinks: usize,
    pub special: usize,
}

impl SkippedEntries {
    pub fn total(self) -> usize {
        self.symlinks + self.hardlinks + self.special
    }

    pub fn is_empty(self) -> bool {
        self.total() == 0
    }

    /// Combine skip counters from every archive layer in a nested path so a
    /// directory page reports the whole chain instead of only the innermost
    /// archive.
    pub fn merged(self, other: Self) -> Self {
        Self {
            symlinks: self.symlinks + other.symlinks,
            hardlinks: self.hardlinks + other.hardlinks,
            special: self.special + other.special,
        }
    }

    /// User-visible skipped-entry notice for the default (untrusted) policy.
    pub fn notice(self) -> Option<String> {
        self.notice_for(LinkPolicy::Skip)
    }

    /// User-visible skipped-entry notice rendered on archive directory pages.
    /// `None` when nothing was skipped, so ordinary archives stay silent. The
    /// trusted wording no longer calls links unsupported because trusted
    /// symlinks and in-archive hard links are followed instead.
    pub fn notice_for(self, links: LinkPolicy) -> Option<String> {
        if self.is_empty() {
            return None;
        }
        let mut parts = Vec::new();
        if self.symlinks > 0 {
            parts.push(format!("软链接 {}", self.symlinks));
        }
        if self.hardlinks > 0 {
            parts.push(format!("硬链接 {}", self.hardlinks));
        }
        if self.special > 0 {
            parts.push(format!("设备/FIFO {}", self.special));
        }
        let what = match links {
            LinkPolicy::Skip => "不支持的链接或设备条目",
            LinkPolicy::Trusted => "无法处理的链接或设备条目",
        };
        Some(format!(
            "已跳过 {} 个{what}（{}）；这些条目不会被解压写出，其余内容可正常预览。",
            self.total(),
            parts.join("、")
        ))
    }
}

/// Link entries that were materialized in the extraction cache under
/// [`LinkPolicy::Trusted`]. Merged across nested layers so the Trust-mode
/// notice reports the whole chain.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct FollowedLinks {
    pub symlinks: usize,
    pub hardlinks: usize,
}

impl FollowedLinks {
    pub fn total(self) -> usize {
        self.symlinks + self.hardlinks
    }

    pub fn is_empty(self) -> bool {
        self.total() == 0
    }

    pub fn merged(self, other: Self) -> Self {
        Self {
            symlinks: self.symlinks + other.symlinks,
            hardlinks: self.hardlinks + other.hardlinks,
        }
    }

    /// Trust-mode hint shown on archive directory pages when links were
    /// materialized. It states the security cost of following symlinks so a
    /// trusted root never looks like an archive-only sandbox.
    pub fn notice(self) -> Option<String> {
        if self.is_empty() {
            return None;
        }
        let mut parts = Vec::new();
        let mut effects = Vec::new();
        if self.symlinks > 0 {
            parts.push(format!("软链接 {}", self.symlinks));
            effects.push("软链接按 Linux tar/unzip 语义跟随，可指向压缩包外的宿主路径");
        }
        if self.hardlinks > 0 {
            parts.push(format!("硬链接 {}", self.hardlinks));
            effects.push("硬链接仅指向包内已有条目");
        }
        Some(format!(
            "Trust 模式已解压 {} 个链接条目（{}）：{}。请只信任来源可靠的压缩包。",
            self.total(),
            parts.join("、"),
            effects.join("；")
        ))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SkipKind {
    Symlink,
    Hardlink,
    Special,
}

#[derive(Debug)]
pub struct Extracted {
    pub root: PathBuf,
    pub bytes: u64,
    pub entries: usize,
    pub kind: ArchiveKind,
    /// Link/device/FIFO entries that were safely skipped instead of extracted.
    pub skipped: SkippedEntries,
    /// Links materialized under [`LinkPolicy::Trusted`].
    pub followed: FollowedLinks,
    last_used: AtomicU64,
}

impl Extracted {
    fn touch(&self, tick: u64) {
        self.last_used.store(tick, Ordering::Relaxed);
    }

    fn last_used(&self) -> u64 {
        self.last_used.load(Ordering::Relaxed)
    }
}

/// Cookie-scoped, in-memory unlock grants for encrypted archives. Passwords
/// live only in this process memory (zeroized when a session is dropped),
/// keyed by the canonical archive path. Nothing here is written to the
/// profile, settings, URL or access log.
#[derive(Clone, Default)]
pub struct ArchiveUnlocks {
    sessions: Arc<Mutex<HashMap<String, Arc<UnlockSession>>>>,
}

pub struct UnlockSession {
    grants: Mutex<HashMap<PathBuf, Zeroizing<String>>>,
    entry_pass: AtomicBool,
    last_used: Mutex<Instant>,
}

impl Default for UnlockSession {
    fn default() -> Self {
        Self {
            grants: Mutex::new(HashMap::new()),
            entry_pass: AtomicBool::new(false),
            last_used: Mutex::new(Instant::now()),
        }
    }
}

impl ArchiveUnlocks {
    pub fn new() -> Self {
        Self::default()
    }

    /// Look up a live session; expired sessions are dropped on the way.
    pub fn open(&self, id: &str) -> Option<Arc<UnlockSession>> {
        let mut sessions = lock_recover(&self.sessions);
        prune_unlocks(&mut sessions);
        let session = sessions.get(id)?.clone();
        session.touch();
        Some(session)
    }

    /// Store `password` for `archive` under an existing session or a fresh
    /// one. Returns the (possibly new) session id for the cookie.
    pub fn grant(&self, id: Option<&str>, archive: &Path, password: &str) -> String {
        let mut sessions = lock_recover(&self.sessions);
        prune_unlocks(&mut sessions);
        let (session_id, session) = match id.and_then(|id| sessions.get(id).cloned()) {
            Some(session) => (id.unwrap_or_default().to_string(), session),
            None => {
                let new_id = crate::util::random_hex(32);
                let session = Arc::new(UnlockSession::default());
                sessions.insert(new_id.clone(), session.clone());
                (new_id, session)
            }
        };
        session.grant(archive, password);
        while sessions.len() > MAX_UNLOCK_SESSIONS {
            let victim = sessions
                .iter()
                .filter(|(candidate, _)| **candidate != session_id)
                .min_by_key(|(_, session)| session.last_used())
                .map(|(candidate, _)| candidate.clone());
            let Some(victim) = victim else { break };
            sessions.remove(&victim);
        }
        session_id
    }

    pub fn revoke(&self, id: &str) {
        lock_recover(&self.sessions).remove(id);
    }
}

impl UnlockSession {
    /// Password for one archive layer, if this session unlocked it.
    pub fn password_for(&self, archive: &Path) -> Option<Zeroizing<String>> {
        lock_recover(&self.grants).get(archive).cloned()
    }

    fn grant(&self, archive: &Path, password: &str) {
        lock_recover(&self.grants)
            .insert(archive.to_path_buf(), Zeroizing::new(password.to_string()));
        self.touch();
    }

    fn touch(&self) {
        *lock_recover(&self.last_used) = Instant::now();
    }

    fn last_used(&self) -> Instant {
        *lock_recover(&self.last_used)
    }

    /// One-shot allowance for the document request that follows a successful
    /// unlock. Reloads are detected by the browser's `Cache-Control: max-age=0`
    /// and direct entries by the missing in-archive Referer; the request right
    /// after an unlock (and its native form 303) must pass once regardless.
    pub fn take_entry_pass(&self) -> bool {
        self.entry_pass.swap(false, Ordering::SeqCst)
    }

    pub fn set_entry_pass(&self) {
        self.entry_pass.store(true, Ordering::SeqCst);
    }

    pub fn has_grants(&self) -> bool {
        !lock_recover(&self.grants).is_empty()
    }
}

fn prune_unlocks(sessions: &mut HashMap<String, Arc<UnlockSession>>) {
    let now = Instant::now();
    sessions.retain(|_, session| now.duration_since(session.last_used()) < UNLOCK_TTL);
}

#[derive(Clone, Debug, Hash, PartialEq, Eq)]
struct CacheKey {
    path: PathBuf,
    mtime_secs: u64,
    mtime_nanos: u32,
    size: u64,
    links: LinkPolicy,
    /// `None` for plain archives; a domain-separated SHA-256 fingerprint of the
    /// password otherwise. The plaintext password never enters a cache key,
    /// log line or Debug output.
    password: Option<String>,
}

impl CacheKey {
    fn new(request: &ArchiveRequest, links: LinkPolicy, password: Option<&str>) -> Self {
        let (mtime_secs, mtime_nanos) = request
            .mtime
            .duration_since(UNIX_EPOCH)
            .map(|duration| (duration.as_secs(), duration.subsec_nanos()))
            .unwrap_or((0, 0));
        Self {
            path: request.path.clone(),
            mtime_secs,
            mtime_nanos,
            size: request.size,
            links,
            password: password.map(password_fingerprint),
        }
    }
}

fn password_fingerprint(password: &str) -> String {
    sha256_hex(&format!("{PASSWORD_FINGERPRINT_DOMAIN}{password}"))
}

#[derive(Default)]
struct CacheState {
    entries: HashMap<CacheKey, Arc<Extracted>>,
    total_bytes: u64,
}

struct StoreInner {
    temp: Mutex<Option<TempRoot>>,
    cache: Mutex<CacheState>,
    extract_lock: Mutex<()>,
    tick: AtomicU64,
    limits: ArchiveLimits,
}

#[derive(Clone)]
pub struct ArchiveStore {
    inner: Arc<StoreInner>,
}

impl Default for ArchiveStore {
    fn default() -> Self {
        Self::new()
    }
}

impl CacheState {
    /// Return a cached tree only while its extraction directory still exists.
    /// A stale entry (temp cleaner, another process, interrupted cleanup) is
    /// dropped so the caller re-extracts instead of serving permanent 404s.
    fn lookup(&mut self, key: &CacheKey, tick: u64) -> Option<Arc<Extracted>> {
        let live = self
            .entries
            .get(key)
            .is_some_and(|entry| entry.root.is_dir());
        if live {
            let entry = self.entries.get(key).unwrap();
            entry.touch(tick);
            return Some(entry.clone());
        }
        if let Some(stale) = self.entries.remove(key) {
            self.total_bytes = self.total_bytes.saturating_sub(stale.bytes);
            fs::remove_dir_all(&stale.root).ok();
        }
        None
    }
}

fn lock_recover<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

struct TempRoot {
    dir: tempfile::TempDir,
    _lock: File,
}

impl ArchiveStore {
    pub fn new() -> Self {
        Self::with_limits(ArchiveLimits::default())
    }

    /// Build a store with explicit archive limits. Limits come from the
    /// effective CLI/profile configuration and are fixed for this process.
    pub fn with_limits(limits: ArchiveLimits) -> Self {
        Self {
            inner: Arc::new(StoreInner {
                temp: Mutex::new(None),
                cache: Mutex::new(CacheState::default()),
                extract_lock: Mutex::new(()),
                tick: AtomicU64::new(1),
                limits,
            }),
        }
    }

    /// Extract an archive once and return the cached tree. This is blocking;
    /// callers run it inside `spawn_blocking`. The default policy is the
    /// untrusted/safe one: link and special entries are skipped.
    pub fn get(&self, request: &ArchiveRequest) -> Result<Arc<Extracted>, ArchiveError> {
        self.get_with_access(request, LinkPolicy::Skip, None)
    }

    /// Extract an archive once under an explicit link policy and return the
    /// cached tree. The policy is part of the cache key, so an untrusted and a
    /// trusted request never share an extraction tree.
    pub fn get_with_policy(
        &self,
        request: &ArchiveRequest,
        links: LinkPolicy,
    ) -> Result<Arc<Extracted>, ArchiveError> {
        self.get_with_access(request, links, None)
    }

    /// Extract an encrypted archive (or reuse the cached tree) with `password`.
    /// The password is converted to a cache-key fingerprint here and never
    /// stored in the cache, logs or extracted paths. This convenience wrapper
    /// uses the default untrusted link policy; browse passes both explicitly.
    pub fn get_with_password(
        &self,
        request: &ArchiveRequest,
        password: &str,
    ) -> Result<Arc<Extracted>, ArchiveError> {
        self.get_with_access(request, LinkPolicy::Skip, Some(password))
    }

    /// Extract once under an explicit link policy and optional password. The
    /// cache key separates both so trusted/untrusted trees and password scopes
    /// never alias each other.
    pub fn get_with_access(
        &self,
        request: &ArchiveRequest,
        links: LinkPolicy,
        password: Option<&str>,
    ) -> Result<Arc<Extracted>, ArchiveError> {
        let limits = self.inner.limits;
        if request.size > limits.max_bytes {
            return Err(ArchiveError::too_large(format!(
                "压缩包超过 {} 上限",
                size_label(limits.max_bytes)
            )));
        }
        let key = CacheKey::new(request, links, password);
        let tick = self.inner.tick.fetch_add(1, Ordering::Relaxed);

        {
            let mut cache = lock_recover(&self.inner.cache);
            if let Some(entry) = cache.lookup(&key, tick) {
                return Ok(entry);
            }
        }

        // A single first-open extraction at a time keeps the cache simple and
        // avoids two requests racing on the same archive.
        let _extract_guard = lock_recover(&self.inner.extract_lock);
        {
            let mut cache = lock_recover(&self.inner.cache);
            if let Some(entry) = cache.lookup(&key, tick) {
                return Ok(entry);
            }
        }

        let temp_root = self.temp_root()?;
        let mut hasher = DefaultHasher::new();
        key.hash(&mut hasher);
        let dest = temp_root.join(format!("{:016x}", hasher.finish()));
        if dest.exists() {
            fs::remove_dir_all(&dest).ok();
        }
        create_private_dir(&dest)?;

        let extracted = match extract_archive(request, &dest, limits, links, password) {
            Ok(meta) => meta,
            Err(error) => {
                fs::remove_dir_all(&dest).ok();
                return Err(error);
            }
        };
        // Canonicalize once: on macOS the temp dir may be under `/var`,
        // while canonicalizing an entry returns `/private/var`.
        let root = fs::canonicalize(&dest).unwrap_or(dest);
        let entry = Arc::new(Extracted {
            root,
            bytes: extracted.bytes,
            entries: extracted.entries,
            kind: request.kind,
            skipped: extracted.skipped,
            followed: extracted.followed,
            last_used: AtomicU64::new(tick),
        });

        {
            let mut cache = lock_recover(&self.inner.cache);
            cache.total_bytes = cache.total_bytes.saturating_add(entry.bytes);
            cache.entries.insert(key, entry.clone());
            evict(&mut cache, limits.cache_bytes);
        }
        Ok(entry)
    }

    fn temp_root(&self) -> Result<PathBuf, ArchiveError> {
        let mut guard = lock_recover(&self.inner.temp);
        if let Some(root) = guard.as_ref() {
            return Ok(root.dir.path().to_path_buf());
        }
        cleanup_stale();
        let dir = tempfile::Builder::new()
            .prefix("mirador-archive-")
            .tempdir()
            .map_err(|error| ArchiveError::new(format!("无法创建解压临时目录: {error}")))?;
        let lock_path = dir.path().join(OWNER_LOCK_FILE);
        let lock = File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&lock_path)
            .map_err(|error| ArchiveError::new(format!("无法创建解压临时目录: {error}")))?;
        lock.try_lock()
            .map_err(|error| ArchiveError::new(format!("无法锁定解压临时目录: {error}")))?;
        let path = dir.path().to_path_buf();
        *guard = Some(TempRoot { dir, _lock: lock });
        Ok(path)
    }
}

fn evict(cache: &mut CacheState, max_cache_bytes: u64) {
    while cache.total_bytes > max_cache_bytes && cache.entries.len() > 1 {
        let victim = cache
            .entries
            .iter()
            .filter(|(_, entry)| Arc::strong_count(entry) == 1)
            .min_by_key(|(_, entry)| entry.last_used())
            .map(|(key, _)| key.clone());
        let Some(key) = victim else {
            break;
        };
        if let Some(entry) = cache.entries.remove(&key) {
            cache.total_bytes = cache.total_bytes.saturating_sub(entry.bytes);
            fs::remove_dir_all(&entry.root).ok();
        } else {
            break;
        }
    }
}

fn cleanup_stale() {
    cleanup_stale_in(&std::env::temp_dir());
}

fn cleanup_stale_in(base: &Path) {
    let Ok(entries) = fs::read_dir(base) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if !name.starts_with("mirador-archive-") {
            continue;
        }
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        // Age-check BEFORE opening/trying another store's owner-lock file.
        // Freshly created temp roots may not be locked by their owner yet;
        // grabbing that lock from cleanup would make the owner's try_lock fail
        // (observed as a Windows parallel-test race). Only stale directories
        // are candidates for ownership probing/removal.
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        let stale = metadata
            .modified()
            .ok()
            .and_then(|mtime| now.duration_since(mtime).ok())
            .is_some_and(|age| age > STALE_AGE);
        if !stale {
            continue;
        }
        let lock_path = path.join(OWNER_LOCK_FILE);
        if let Ok(lock) = File::open(&lock_path) {
            match lock.try_lock() {
                Ok(()) => {
                    // No live process owns this stale temp root.
                }
                Err(_) => continue,
            }
        }
        fs::remove_dir_all(&path).ok();
    }
}

#[cfg(unix)]
fn create_private_dir(path: &Path) -> Result<(), ArchiveError> {
    use std::os::unix::fs::DirBuilderExt;
    fs::DirBuilder::new()
        .mode(0o700)
        .create(path)
        .map_err(|error| ArchiveError::new(format!("无法创建解压目录: {error}")))
}

#[cfg(not(unix))]
fn create_private_dir(path: &Path) -> Result<(), ArchiveError> {
    fs::create_dir(path).map_err(|error| ArchiveError::new(format!("无法创建解压目录: {error}")))
}

struct ExtractedMeta {
    bytes: u64,
    entries: usize,
    skipped: SkippedEntries,
    followed: FollowedLinks,
}

#[derive(Default)]
struct Budget {
    bytes: u64,
    entries: usize,
    seen: HashSet<String>,
    skipped: SkippedEntries,
    followed: FollowedLinks,
    links: LinkPolicy,
    limits: ArchiveLimits,
}

impl Budget {
    fn with_limits(limits: ArchiveLimits, links: LinkPolicy) -> Self {
        Self {
            limits,
            links,
            ..Self::default()
        }
    }

    fn add_entry(&mut self, rel: &Path) -> Result<(), ArchiveError> {
        self.entries += 1;
        if self.entries > self.limits.max_entries {
            return Err(ArchiveError::too_large(format!(
                "压缩包条目超过 {} 个",
                self.limits.max_entries
            )));
        }
        let key = if cfg!(windows) {
            rel.to_string_lossy().to_lowercase()
        } else {
            rel.to_string_lossy().into_owned()
        };
        if !self.seen.insert(key) {
            return Err(ArchiveError::new("压缩包包含重复路径"));
        }
        Ok(())
    }

    fn skip(&mut self, kind: SkipKind) {
        match kind {
            SkipKind::Symlink => self.skipped.symlinks += 1,
            SkipKind::Hardlink => self.skipped.hardlinks += 1,
            SkipKind::Special => self.skipped.special += 1,
        }
    }

    fn follows_links(&self) -> bool {
        self.links == LinkPolicy::Trusted
    }

    fn follow(&mut self, kind: SkipKind) {
        match kind {
            SkipKind::Symlink => self.followed.symlinks += 1,
            SkipKind::Hardlink => self.followed.hardlinks += 1,
            SkipKind::Special => {}
        }
    }
}

fn extract_archive(
    request: &ArchiveRequest,
    dest: &Path,
    limits: ArchiveLimits,
    links: LinkPolicy,
    password: Option<&str>,
) -> Result<ExtractedMeta, ArchiveError> {
    let mut budget = Budget::with_limits(limits, links);
    match request.kind {
        ArchiveKind::Zip => extract_zip(&request.path, dest, &mut budget, password)?,
        ArchiveKind::Tar => extract_tar(&request.path, dest, &mut budget)?,
        ArchiveKind::TarGz => extract_tar_gz(&request.path, dest, &mut budget)?,
        ArchiveKind::TarBz2 => extract_tar_bz2(&request.path, dest, &mut budget)?,
        ArchiveKind::TarXz => extract_tar_xz(&request.path, dest, &mut budget)?,
        ArchiveKind::SevenZ => extract_7z(&request.path, dest, &mut budget, password)?,
    }
    Ok(ExtractedMeta {
        bytes: budget.bytes,
        entries: budget.entries,
        skipped: budget.skipped,
        followed: budget.followed,
    })
}

pub fn safe_entry_path(name: &str) -> Result<PathBuf, ArchiveError> {
    if name.is_empty() || name.contains('\0') || name.starts_with('/') || name.starts_with('\\') {
        return Err(ArchiveError::new("压缩包包含非法路径"));
    }
    let mut path = PathBuf::new();
    for part in name.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." || part.contains('\\') || part.contains(':') {
            return Err(ArchiveError::new("压缩包包含越界路径"));
        }
        path.push(part);
    }
    if path.as_os_str().is_empty() {
        return Err(ArchiveError::new("压缩包包含空路径"));
    }
    Ok(path)
}

/// Resolve an archive entry name for extraction. A root directory entry such
/// as `./` (emitted by `tar -czf dot.tgz .`) normalizes to an empty path; it is
/// skipped when it is a directory instead of failing the whole archive.
fn entry_relative_path(name: &str, is_dir: bool) -> Result<Option<PathBuf>, ArchiveError> {
    if name.is_empty() || name.contains('\0') || name.starts_with('/') || name.starts_with('\\') {
        return Err(ArchiveError::new("压缩包包含非法路径"));
    }
    let mut path = PathBuf::new();
    for part in name.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." || part.contains('\\') || part.contains(':') {
            return Err(ArchiveError::new("压缩包包含越界路径"));
        }
        path.push(part);
    }
    if path.as_os_str().is_empty() {
        if is_dir && name.split('/').all(|part| part.is_empty() || part == ".") {
            return Ok(None);
        }
        return Err(ArchiveError::new("压缩包包含空路径"));
    }
    Ok(Some(path))
}

/// Ensure every existing parent component of `rel` under `root` is a real
/// directory, creating missing ones. Returns `Ok(false)` when an existing
/// parent component is a symlink (or a non-directory), so no entry is ever
/// written through a link materialized by an earlier archive entry. Without
/// this guard a trusted archive could pair `dir -> /host` with `dir/file` and
/// turn extraction into a host write.
fn ensure_real_parent(root: &Path, rel: &Path) -> Result<bool, ArchiveError> {
    let Some(parent) = rel.parent() else {
        return Ok(true);
    };
    let mut current = root.to_path_buf();
    for component in parent.components() {
        current.push(component);
        match fs::symlink_metadata(&current) {
            Ok(meta) if meta.file_type().is_symlink() => return Ok(false),
            Ok(meta) if meta.is_dir() => {}
            Ok(_) => {
                return Err(ArchiveError::new("无法创建解压目录: 路径已被普通文件占用"));
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                fs::create_dir_all(&current)
                    .map_err(|error| ArchiveError::new(format!("无法创建解压目录: {error}")))?;
            }
            Err(error) => {
                return Err(ArchiveError::new(format!("无法读取解压路径: {error}")));
            }
        }
    }
    Ok(true)
}

/// Whether the entry itself already exists as a symlink. Case-insensitive
/// filesystems can alias a previously materialized link under a different
/// spelling, so file/directory writes must refuse it instead of truncating
/// through the link.
fn existing_symlink(root: &Path, rel: &Path) -> bool {
    fs::symlink_metadata(root.join(rel)).is_ok_and(|meta| meta.file_type().is_symlink())
}

fn write_file(
    root: &Path,
    rel: &Path,
    reader: &mut dyn Read,
    declared: u64,
    mtime: Option<SystemTime>,
    budget: &mut Budget,
) -> Result<(), ArchiveError> {
    if declared > budget.limits.max_entry_bytes {
        return Err(ArchiveError::too_large(format!(
            "压缩包单个条目超过 {} 上限",
            size_label(budget.limits.max_entry_bytes)
        )));
    }
    if budget.bytes.saturating_add(declared) > budget.limits.max_extracted_bytes {
        return Err(ArchiveError::too_large(format!(
            "压缩包解压后超过 {} 上限",
            size_label(budget.limits.max_extracted_bytes)
        )));
    }
    if !ensure_real_parent(root, rel)? {
        return Err(ArchiveError::new("压缩包包含经过软链接的路径"));
    }
    if existing_symlink(root, rel) {
        return Err(ArchiveError::new("压缩包包含经过软链接的路径"));
    }
    let target = root.join(rel);
    let mut file = fs::File::create(&target)
        .map_err(|error| ArchiveError::new(format!("无法写入解压文件: {error}")))?;
    let mut limited = reader.take(budget.limits.max_entry_bytes.saturating_add(1));
    let written = io::copy(&mut limited, &mut file)
        .map_err(|error| ArchiveError::new(format!("解压写入失败: {error}")))?;
    if written > budget.limits.max_entry_bytes {
        return Err(ArchiveError::too_large(format!(
            "压缩包单个条目超过 {} 上限",
            size_label(budget.limits.max_entry_bytes)
        )));
    }
    budget.bytes = budget.bytes.saturating_add(written);
    if budget.bytes > budget.limits.max_extracted_bytes {
        return Err(ArchiveError::too_large(format!(
            "压缩包解压后超过 {} 上限",
            size_label(budget.limits.max_extracted_bytes)
        )));
    }
    if let Some(mtime) = mtime {
        let _ = file.set_times(fs::FileTimes::new().set_modified(mtime));
    }
    Ok(())
}

fn create_dir_entry(root: &Path, rel: &Path) -> Result<(), ArchiveError> {
    if !ensure_real_parent(root, rel)? {
        return Err(ArchiveError::new("压缩包包含经过软链接的路径"));
    }
    if existing_symlink(root, rel) {
        return Err(ArchiveError::new("压缩包包含经过软链接的路径"));
    }
    fs::create_dir_all(root.join(rel))
        .map_err(|error| ArchiveError::new(format!("无法创建解压目录: {error}")))
}

/// Read a symlink target stream. ZIP and 7z store the target as the entry's
/// file content; bound the read so a crafted entry cannot allocate without
/// limit. Returns `None` when the target is too long to materialize.
fn read_link_target(reader: &mut dyn Read) -> io::Result<Option<Vec<u8>>> {
    let mut target = Vec::new();
    let mut limited = reader.take((MAX_SYMLINK_TARGET + 1) as u64);
    limited.read_to_end(&mut target)?;
    Ok((target.len() <= MAX_SYMLINK_TARGET).then_some(target))
}

/// Materialize a trusted symlink with the target bytes exactly as stored in
/// the archive (relative, absolute or host path). Returns `false` when the
/// target is invalid, too long, or the current platform cannot create the
/// link; the caller then counts the entry as skipped.
#[cfg(unix)]
fn write_symlink(root: &Path, rel: &Path, target: &[u8]) -> bool {
    use std::os::unix::ffi::OsStrExt;
    if target.is_empty() || target.contains(&0) || target.len() > MAX_SYMLINK_TARGET {
        return false;
    }
    if !matches!(ensure_real_parent(root, rel), Ok(true)) {
        return false;
    }
    let path = root.join(rel);
    std::os::unix::fs::symlink(OsStr::from_bytes(target), &path).is_ok()
}

#[cfg(not(unix))]
fn write_symlink(_root: &Path, _rel: &Path, _target: &[u8]) -> bool {
    false
}

/// Materialize a hard link to an already extracted regular file inside the
/// extraction root. Targets that are missing, not regular files, or resolve
/// outside the root (for example through an earlier symlink) are refused and
/// reported as skipped by the caller.
fn write_hardlink(root: &Path, rel: &Path, target: &Path) -> bool {
    let Ok(root_canon) = fs::canonicalize(root) else {
        return false;
    };
    // Canonicalize the target so an intermediate symlink can never escape the
    // extraction root, and link the real file (not the final symlink itself).
    let Ok(target_canon) = fs::canonicalize(root.join(target)) else {
        return false;
    };
    if !target_canon.starts_with(&root_canon) {
        return false;
    }
    let Ok(metadata) = fs::symlink_metadata(&target_canon) else {
        return false;
    };
    if !metadata.file_type().is_file() {
        return false;
    }
    if !matches!(ensure_real_parent(root, rel), Ok(true)) {
        return false;
    }
    let path = root.join(rel);
    fs::hard_link(&target_canon, &path).is_ok()
}

fn decode_text(raw: &[u8]) -> String {
    if let Ok(text) = std::str::from_utf8(raw) {
        return text.to_string();
    }
    let (decoded, _, had_errors) = encoding_rs::GBK.decode(raw);
    if !had_errors {
        return decoded.into_owned();
    }
    String::from_utf8_lossy(raw).into_owned()
}

fn zip_name(
    file: &zip::read::ZipFile<'_, fs::File>,
    utf8_flag: bool,
) -> Result<String, ArchiveError> {
    let raw = file.name_raw();
    if let Ok(text) = std::str::from_utf8(raw) {
        return Ok(text.to_string());
    }
    if !utf8_flag {
        let (decoded, _, had_errors) = encoding_rs::GBK.decode(raw);
        if !had_errors {
            return Ok(decoded.into_owned());
        }
    }
    file.name()
        .map(|name| name.into_owned())
        .map_err(|error| ArchiveError::new(format!("ZIP 文件名编码无法解析: {error}")))
}

fn zip_mtime(value: zip::DateTime) -> Option<SystemTime> {
    let month = time::Month::try_from(value.month()).ok()?;
    let date = time::Date::from_calendar_date(i32::from(value.year()), month, value.day()).ok()?;
    let hour = value.hour();
    let minute = value.minute();
    let second = value.second();
    let clock = time::Time::from_hms(hour, minute, second).ok()?;
    let stamp = time::PrimitiveDateTime::new(date, clock)
        .assume_utc()
        .unix_timestamp();
    (stamp >= 0).then(|| UNIX_EPOCH + Duration::from_secs(stamp as u64))
}

const UNIX_FILE_TYPE_MASK: u32 = 0o170000;

/// Classify a Unix `st_mode` that names an entry we must not materialize.
/// Type bits of 0 and regular/dir files are left to the normal extraction
/// path; a symlink is counted separately from devices, FIFOs, sockets and
/// unknown special types. Nothing is ever created from the returned kind.
fn unix_special_kind(mode: u32) -> Option<SkipKind> {
    match mode & UNIX_FILE_TYPE_MASK {
        0 | 0o100000 | 0o040000 => None,
        0o120000 => Some(SkipKind::Symlink),
        _ => Some(SkipKind::Special),
    }
}

/// 7-Zip on Unix stores `st_mode` in the high 16 bits of the Windows
/// attributes and flags it with 0x8000 in the low word. Without that flag the
/// entry carries ordinary DOS attributes and is treated as a regular file.
fn seven_z_special_kind(entry: &sevenz_rust2::ArchiveEntry) -> Option<SkipKind> {
    if !entry.has_windows_attributes || entry.windows_attributes & 0x8000 == 0 {
        return None;
    }
    unix_special_kind(entry.windows_attributes >> 16)
}

fn zip_entry_error(error: zip::result::ZipError) -> ArchiveError {
    match error {
        zip::result::ZipError::UnsupportedArchive(message)
            if message == zip::result::ZipError::PASSWORD_REQUIRED =>
        {
            ArchiveError::password_required()
        }
        zip::result::ZipError::InvalidPassword => ArchiveError::bad_password(),
        other => ArchiveError::new(format!("ZIP 条目读取失败: {other}")),
    }
}

fn extract_zip(
    path: &Path,
    dest: &Path,
    budget: &mut Budget,
    password: Option<&str>,
) -> Result<(), ArchiveError> {
    let file = fs::File::open(path)
        .map_err(|error| ArchiveError::new(format!("无法打开 ZIP: {error}")))?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|error| ArchiveError::new(format!("ZIP 格式错误: {error}")))?;
    // Inspect the encryption flags before writing anything: a mixed ZIP
    // (some plain entries, some encrypted) must not expose the plain entries
    // to a request that never supplied a password.
    let mut encrypted_entries = 0usize;
    for index in 0..archive.len() {
        let entry = archive.by_index_raw(index).map_err(zip_entry_error)?;
        if entry.encrypted() {
            encrypted_entries += 1;
        }
    }
    if encrypted_entries > 0 && password.is_none() {
        return Err(ArchiveError::password_required());
    }
    for index in 0..archive.len() {
        // `by_index_decrypt` ignores the password for plain entries, so one
        // password can open partially encrypted ZIPs (all encrypted entries
        // share the archive password).
        let opened = match password {
            Some(password) => archive.by_index_decrypt(index, password.as_bytes()),
            None => archive.by_index(index),
        };
        let mut file = opened.map_err(zip_entry_error)?;
        let encrypted = file.encrypted();
        let unix_mode = file.unix_mode();
        let skip = unix_mode.and_then(unix_special_kind);
        let utf8_flag = file.flags().as_u16() & 0x0800 != 0;
        let name = zip_name(&file, utf8_flag)?;
        let is_dir =
            file.is_dir() || unix_mode.is_some_and(|mode| mode & UNIX_FILE_TYPE_MASK == 0o040000);
        let Some(rel) = entry_relative_path(&name, is_dir)? else {
            continue;
        };
        budget.add_entry(&rel)?;
        if let Some(kind) = skip {
            if kind == SkipKind::Symlink
                && budget.follows_links()
                && file.size() <= MAX_SYMLINK_TARGET as u64
            {
                let target = read_link_target(&mut file).map_err(|error| {
                    ArchiveError::new(format!("ZIP 软链接目标读取失败: {error}"))
                })?;
                if let Some(target) = target
                    && write_symlink(dest, &rel, &target)
                {
                    budget.follow(kind);
                    continue;
                }
            }
            budget.skip(kind);
            continue;
        }
        if is_dir {
            create_dir_entry(dest, &rel)?;
            continue;
        }
        let mtime = file.last_modified().and_then(zip_mtime);
        let size = file.size();
        match write_file(dest, &rel, &mut file, size, mtime, budget) {
            Ok(()) => {}
            // ZipCrypto has no authentication and AES checks its HMAC at EOF;
            // either way a read failure on an encrypted entry is best reported
            // as a rejected password rather than a generic write error.
            Err(error) if encrypted && error.kind == ArchiveErrorKind::Other => {
                return Err(ArchiveError::bad_password());
            }
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

fn extract_tar(path: &Path, dest: &Path, budget: &mut Budget) -> Result<(), ArchiveError> {
    let file = fs::File::open(path)
        .map_err(|error| ArchiveError::new(format!("无法打开 tar: {error}")))?;
    extract_tar_reader(file, "tar", dest, budget)
}

fn extract_tar_gz(path: &Path, dest: &Path, budget: &mut Budget) -> Result<(), ArchiveError> {
    let file = fs::File::open(path)
        .map_err(|error| ArchiveError::new(format!("无法打开 tar.gz: {error}")))?;
    let decoder = flate2::read::GzDecoder::new(file);
    extract_tar_reader(decoder, "tar.gz", dest, budget)
}

fn extract_tar_bz2(path: &Path, dest: &Path, budget: &mut Budget) -> Result<(), ArchiveError> {
    let file = fs::File::open(path)
        .map_err(|error| ArchiveError::new(format!("无法打开 tar.bz2: {error}")))?;
    let decoder = bzip2::read::MultiBzDecoder::new(file);
    extract_tar_reader(decoder, "tar.bz2", dest, budget)
}

fn extract_tar_xz(path: &Path, dest: &Path, budget: &mut Budget) -> Result<(), ArchiveError> {
    let file = fs::File::open(path)
        .map_err(|error| ArchiveError::new(format!("无法打开 tar.xz: {error}")))?;
    let decoder = lzma_rust2::XzReader::new_mem_limit(file, true, XZ_MEM_LIMIT_KB);
    extract_tar_reader(decoder, "tar.xz", dest, budget)
}

/// Materialize a trusted tar symlink or hard link entry. Symlinks keep their
/// stored target verbatim; hard links only resolve against regular files that
/// are already inside the extraction root. Returns `false` when the entry
/// cannot be followed and must be counted as skipped.
fn follow_tar_link<R: Read>(
    entry: &mut tar::Entry<'_, R>,
    dest: &Path,
    rel: &Path,
    skip_kind: SkipKind,
) -> bool {
    match skip_kind {
        SkipKind::Symlink => {
            let target = entry.link_name_bytes().unwrap_or_default();
            write_symlink(dest, rel, &target)
        }
        SkipKind::Hardlink => {
            let target = entry
                .link_name_bytes()
                .map(|raw| decode_text(&raw))
                .unwrap_or_default();
            match entry_relative_path(&target, false) {
                Ok(Some(target_rel)) => write_hardlink(dest, rel, &target_rel),
                _ => false,
            }
        }
        SkipKind::Special => false,
    }
}

fn extract_tar_reader<R: Read>(
    reader: R,
    label: &str,
    dest: &Path,
    budget: &mut Budget,
) -> Result<(), ArchiveError> {
    let mut archive = tar::Archive::new(reader);
    let entries = archive
        .entries()
        .map_err(|error| ArchiveError::new(format!("{label} 格式错误: {error}")))?;
    for entry in entries {
        let mut entry =
            entry.map_err(|error| ArchiveError::new(format!("{label} 条目读取失败: {error}")))?;
        let kind = entry.header().entry_type();
        if kind.is_gnu_longname()
            || kind.is_gnu_longlink()
            || kind.is_pax_global_extensions()
            || kind.is_pax_local_extensions()
        {
            continue;
        }
        let name = decode_text(&entry.path_bytes());
        let is_dir = kind.is_dir();
        let skip = if kind.is_symlink() {
            Some(SkipKind::Symlink)
        } else if kind.is_hard_link() {
            Some(SkipKind::Hardlink)
        } else if kind.is_character_special() || kind.is_block_special() || kind.is_fifo() {
            Some(SkipKind::Special)
        } else {
            None
        };
        let Some(rel) = entry_relative_path(&name, is_dir)? else {
            continue;
        };
        budget.add_entry(&rel)?;
        if let Some(skip_kind) = skip {
            if budget.follows_links() && follow_tar_link(&mut entry, dest, &rel, skip_kind) {
                budget.follow(skip_kind);
                continue;
            }
            budget.skip(skip_kind);
            continue;
        }
        if is_dir {
            create_dir_entry(dest, &rel)?;
            continue;
        }
        if !kind.is_file() {
            continue;
        }
        let mtime = entry
            .header()
            .mtime()
            .ok()
            .and_then(|seconds| UNIX_EPOCH.checked_add(Duration::from_secs(seconds)));
        let size = entry.size();
        write_file(dest, &rel, &mut entry, size, mtime, budget)?;
    }
    Ok(())
}

fn seven_z_error(error: sevenz_rust2::Error, password_supplied: bool) -> ArchiveError {
    match error {
        sevenz_rust2::Error::PasswordRequired => ArchiveError::password_required(),
        sevenz_rust2::Error::MaybeBadPassword(_) => ArchiveError::bad_password(),
        // Wrong passwords for header-encrypted archives usually surface as a
        // CRC/next-header check failure before any entry is decoded. Without a
        // supplied password the same errors mean a corrupt archive.
        sevenz_rust2::Error::ChecksumVerificationFailed
        | sevenz_rust2::Error::NextHeaderCrcMismatch
            if password_supplied =>
        {
            ArchiveError::bad_password()
        }
        sevenz_rust2::Error::MaxMemLimited { .. } => ArchiveError::new("7z 解压内存超过上限"),
        other => ArchiveError::new(format!("7z 解压失败: {other}")),
    }
}

fn extract_7z(
    path: &Path,
    dest: &Path,
    budget: &mut Budget,
    password: Option<&str>,
) -> Result<(), ArchiveError> {
    let root = dest.to_path_buf();
    let file =
        fs::File::open(path).map_err(|error| ArchiveError::new(format!("无法打开 7z: {error}")))?;
    let limits = sevenz_rust2::ExtractLimits::new()
        .max_total_size(budget.limits.max_extracted_bytes)
        .max_entries(budget.limits.max_entries)
        .max_memory_kb(SEVEN_Z_MEM_LIMIT_KB);
    let seven_password = match password {
        Some(password) => sevenz_rust2::Password::from(password),
        None => sevenz_rust2::Password::empty(),
    };
    let result = sevenz_rust2::decompress_with_extract_fn_password_and_limits(
        file,
        dest,
        seven_password,
        limits,
        |entry, reader, _| {
            if entry.is_anti_item || entry.name.is_empty() {
                return Ok(true);
            }
            let Some(rel) = entry_relative_path(&entry.name, entry.is_directory)
                .map_err(|error| sevenz_rust2::Error::Other(error.message.into()))?
            else {
                return Ok(true);
            };
            budget
                .add_entry(&rel)
                .map_err(|error| sevenz_rust2::Error::Other(error.message.into()))?;
            if let Some(kind) = seven_z_special_kind(entry) {
                if kind == SkipKind::Symlink
                    && budget.follows_links()
                    && entry.size <= MAX_SYMLINK_TARGET as u64
                {
                    let target = read_link_target(reader).map_err(|error| {
                        sevenz_rust2::Error::Other(format!("7z 软链接目标读取失败: {error}").into())
                    })?;
                    if let Some(target) = target
                        && write_symlink(&root, &rel, &target)
                    {
                        budget.follow(kind);
                        return Ok(true);
                    }
                }
                budget.skip(kind);
                return Ok(true);
            }
            if entry.is_directory {
                create_dir_entry(&root, &rel)
                    .map_err(|error| sevenz_rust2::Error::Other(error.message.into()))?;
                return Ok(true);
            }
            let mtime = entry
                .has_last_modified_date
                .then(|| SystemTime::from(entry.last_modified_date));
            match write_file(&root, &rel, reader, entry.size, mtime, budget) {
                Ok(()) => {}
                // Data-only 7z encryption fails while decoding the stream; a
                // write error under a supplied password is a rejected password
                // (budget errors stay budget errors).
                Err(error) if password.is_some() && error.kind == ArchiveErrorKind::Other => {
                    return Err(sevenz_rust2::Error::MaybeBadPassword(io::Error::new(
                        io::ErrorKind::InvalidData,
                        error.message,
                    )));
                }
                Err(error) => {
                    return Err(sevenz_rust2::Error::Other(error.message.into()));
                }
            }
            Ok(true)
        },
    );
    result.map_err(|error| seven_z_error(error, password.is_some()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn cache_reuses_extraction() {
        let dir = tempfile::tempdir().unwrap();
        let zip_path = dir.path().join("a.zip");
        {
            let file = fs::File::create(&zip_path).unwrap();
            let mut writer = zip::ZipWriter::new(file);
            writer
                .start_file(
                    "a.txt",
                    zip::write::SimpleFileOptions::default()
                        .compression_method(zip::CompressionMethod::Stored),
                )
                .unwrap();
            writer.write_all(b"hello").unwrap();
            writer.finish().unwrap();
        }
        let metadata = fs::metadata(&zip_path).unwrap();
        let request = ArchiveRequest {
            path: zip_path,
            archive_rel: "a.zip".to_string(),
            entry_rel: String::new(),
            kind: ArchiveKind::Zip,
            size: metadata.len(),
            mtime: metadata.modified().unwrap(),
        };
        let store = ArchiveStore::new();
        let first = store.get(&request).unwrap();
        let second = store.get(&request).unwrap();
        assert!(Arc::ptr_eq(&first, &second));
        assert_eq!(first.entries, 1);
    }

    #[test]
    fn safe_paths_reject_escapes() {
        assert_eq!(
            safe_entry_path("docs/a.md").unwrap(),
            PathBuf::from("docs/a.md")
        );
        assert_eq!(safe_entry_path("./a.md").unwrap(), PathBuf::from("a.md"));
        for bad in ["", ".", "../x", "/etc/passwd", "a\\b", "C:/x", "a/../../b"] {
            assert!(safe_entry_path(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn gbk_fallback_decodes() {
        let (raw, _, _) = encoding_rs::GBK.encode("中文");
        assert_eq!(decode_text(&raw), "中文");
    }

    #[test]
    fn budget_rejects_duplicate_paths() {
        let mut budget = Budget::default();
        budget.add_entry(Path::new("a.txt")).unwrap();
        assert!(budget.add_entry(Path::new("a.txt")).is_err());
    }

    #[test]
    fn budget_rejects_entry_and_total_limits() {
        let dir = tempfile::tempdir().unwrap();
        let limits = ArchiveLimits::default();
        let mut budget = Budget::default();
        let over_entry = write_file(
            dir.path(),
            Path::new("big.bin"),
            &mut io::empty(),
            limits.max_entry_bytes + 1,
            None,
            &mut budget,
        );
        assert!(over_entry.is_err());
        budget.bytes = limits.max_extracted_bytes;
        let over_total = write_file(
            dir.path(),
            Path::new("one.bin"),
            &mut io::empty(),
            1,
            None,
            &mut budget,
        );
        assert!(over_total.is_err());
    }

    fn zip_request(path: &Path) -> ArchiveRequest {
        let metadata = fs::metadata(path).unwrap();
        ArchiveRequest {
            path: path.to_path_buf(),
            archive_rel: path.file_name().unwrap().to_string_lossy().into_owned(),
            entry_rel: String::new(),
            kind: ArchiveKind::Zip,
            size: metadata.len(),
            mtime: metadata.modified().unwrap(),
        }
    }

    fn write_two_entry_zip(path: &Path) {
        let file = fs::File::create(path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        for (name, data) in [("a.txt", &b"hello"[..]), ("b.txt", &b"world"[..])] {
            writer.start_file(name, options).unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap();
    }

    #[test]
    fn configured_archive_limits_are_enforced() {
        let dir = tempfile::tempdir().unwrap();
        let zip_a = dir.path().join("two-a.zip");
        let zip_b = dir.path().join("two-b.zip");
        write_two_entry_zip(&zip_a);
        write_two_entry_zip(&zip_b);
        let request_a = zip_request(&zip_a);
        let request_b = zip_request(&zip_b);

        let error = ArchiveStore::with_limits(ArchiveLimits {
            max_bytes: 1,
            ..Default::default()
        })
        .get(&request_a)
        .unwrap_err();
        assert!(
            error.is_too_large() && error.message.contains("压缩包超过 1 字节 上限"),
            "{error}"
        );

        let error = ArchiveStore::with_limits(ArchiveLimits {
            max_entries: 1,
            ..Default::default()
        })
        .get(&request_a)
        .unwrap_err();
        assert!(error.message.contains("超过 1 个"), "{error}");

        let error = ArchiveStore::with_limits(ArchiveLimits {
            max_entry_bytes: 3,
            ..Default::default()
        })
        .get(&request_a)
        .unwrap_err();
        assert!(
            error.message.contains("单个条目超过 3 字节 上限"),
            "{error}"
        );

        let error = ArchiveStore::with_limits(ArchiveLimits {
            max_extracted_bytes: 6,
            ..Default::default()
        })
        .get(&request_a)
        .unwrap_err();
        assert!(error.message.contains("解压后超过 6 字节 上限"), "{error}");

        let extracted = ArchiveStore::with_limits(ArchiveLimits {
            max_bytes: request_a.size,
            max_extracted_bytes: 10,
            max_entries: 2,
            max_entry_bytes: 5,
            ..Default::default()
        })
        .get(&request_a)
        .unwrap();
        assert_eq!(extracted.entries, 2);
        assert_eq!(extracted.bytes, 10);

        // Cache budget is honored: with a 12-byte budget, extracting a second
        // 10-byte archive evicts the first one's tree.
        let store = ArchiveStore::with_limits(ArchiveLimits {
            cache_bytes: 12,
            ..Default::default()
        });
        let first = store.get(&request_a).unwrap();
        drop(first);
        let second = store.get(&request_b).unwrap();
        assert_eq!(second.bytes, 10);
        let cache = store.inner.cache.lock().unwrap();
        assert_eq!(cache.entries.len(), 1);
        assert!(cache.total_bytes <= 12, "{}", cache.total_bytes);
    }

    #[test]
    fn evict_removes_least_recently_used_entry() {
        let dir = tempfile::tempdir().unwrap();
        let old_root = dir.path().join("old");
        let new_root = dir.path().join("new");
        fs::create_dir_all(&old_root).unwrap();
        fs::create_dir_all(&new_root).unwrap();
        let mut cache = CacheState::default();
        let key = |name: &str| CacheKey {
            path: PathBuf::from(name),
            mtime_secs: 0,
            mtime_nanos: 0,
            size: 1,
            links: LinkPolicy::Skip,
            password: None,
        };
        let max_cache_bytes = ArchiveLimits::default().cache_bytes;
        let bytes = max_cache_bytes / 2 + 1;
        cache.entries.insert(
            key("old.zip"),
            Arc::new(Extracted {
                root: old_root.clone(),
                bytes,
                entries: 0,
                kind: ArchiveKind::Zip,
                skipped: SkippedEntries::default(),
                followed: FollowedLinks::default(),
                last_used: AtomicU64::new(1),
            }),
        );
        cache.entries.insert(
            key("new.zip"),
            Arc::new(Extracted {
                root: new_root.clone(),
                bytes,
                entries: 0,
                kind: ArchiveKind::Zip,
                skipped: SkippedEntries::default(),
                followed: FollowedLinks::default(),
                last_used: AtomicU64::new(2),
            }),
        );
        cache.total_bytes = bytes * 2;
        evict(&mut cache, max_cache_bytes);
        assert_eq!(cache.entries.len(), 1);
        assert!(cache.total_bytes <= max_cache_bytes);
        assert!(!old_root.exists());
        assert!(new_root.exists());
    }

    #[test]
    fn poisoned_cache_lock_is_recoverable() {
        let mutex = Arc::new(Mutex::new(7));
        let clone = mutex.clone();
        let _ = std::thread::spawn(move || {
            let _guard = clone.lock().unwrap();
            panic!("poison the lock");
        })
        .join();
        assert_eq!(*lock_recover(&mutex), 7);
    }

    #[test]
    fn evict_skips_entry_with_live_reader() {
        let dir = tempfile::tempdir().unwrap();
        let old_root = dir.path().join("old");
        let new_root = dir.path().join("new");
        fs::create_dir_all(&old_root).unwrap();
        fs::create_dir_all(&new_root).unwrap();
        let key = |name: &str| CacheKey {
            path: PathBuf::from(name),
            mtime_secs: 0,
            mtime_nanos: 0,
            size: 1,
            links: LinkPolicy::Skip,
            password: None,
        };
        let max_cache_bytes = ArchiveLimits::default().cache_bytes;
        let bytes = max_cache_bytes / 2 + 1;
        let old = Arc::new(Extracted {
            root: old_root.clone(),
            bytes,
            entries: 0,
            kind: ArchiveKind::Zip,
            skipped: SkippedEntries::default(),
            followed: FollowedLinks::default(),
            last_used: AtomicU64::new(1),
        });
        let live = old.clone();
        let mut cache = CacheState::default();
        cache.entries.insert(key("old.zip"), old);
        cache.entries.insert(
            key("new.zip"),
            Arc::new(Extracted {
                root: new_root.clone(),
                bytes,
                entries: 0,
                kind: ArchiveKind::Zip,
                skipped: SkippedEntries::default(),
                followed: FollowedLinks::default(),
                last_used: AtomicU64::new(2),
            }),
        );
        cache.total_bytes = bytes * 2;
        evict(&mut cache, max_cache_bytes);
        assert!(cache.entries.contains_key(&key("old.zip")));
        assert!(!cache.entries.contains_key(&key("new.zip")));
        assert!(old_root.exists());
        assert!(!new_root.exists());
        drop(live);
    }

    #[test]
    fn cache_hit_drops_missing_root() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("gone");
        fs::create_dir_all(&root).unwrap();
        let key = CacheKey {
            path: PathBuf::from("a.zip"),
            mtime_secs: 0,
            mtime_nanos: 0,
            size: 1,
            links: LinkPolicy::Skip,
            password: None,
        };
        let entry = Arc::new(Extracted {
            root: root.clone(),
            bytes: 123,
            entries: 1,
            kind: ArchiveKind::Zip,
            skipped: SkippedEntries::default(),
            followed: FollowedLinks::default(),
            last_used: AtomicU64::new(1),
        });
        let mut cache = CacheState {
            total_bytes: entry.bytes,
            ..CacheState::default()
        };
        cache.entries.insert(key.clone(), entry);
        fs::remove_dir_all(&root).unwrap();
        assert!(cache.lookup(&key, 2).is_none());
        assert!(cache.entries.is_empty());
        assert_eq!(cache.total_bytes, 0);
    }

    #[test]
    fn detects_tar_family_and_zip_containers() {
        for name in ["a.tar", "a.TAR"] {
            assert_eq!(
                ArchiveKind::detect(Path::new(name)),
                Some(ArchiveKind::Tar),
                "{name}"
            );
        }
        for name in ["a.tar.bz2", "a.tbz2", "a.tbz"] {
            assert_eq!(
                ArchiveKind::detect(Path::new(name)),
                Some(ArchiveKind::TarBz2),
                "{name}"
            );
        }
        for name in ["a.tar.xz", "a.txz"] {
            assert_eq!(
                ArchiveKind::detect(Path::new(name)),
                Some(ArchiveKind::TarXz),
                "{name}"
            );
        }
        for name in ["a.tar.gz", "a.tgz"] {
            assert_eq!(
                ArchiveKind::detect(Path::new(name)),
                Some(ArchiveKind::TarGz),
                "{name}"
            );
        }
        for ext in ZIP_CONTAINER_EXT {
            let name = format!("a.{ext}");
            assert_eq!(
                ArchiveKind::detect(Path::new(&name)),
                Some(ArchiveKind::Zip),
                "{name}"
            );
        }
        for name in [
            "a.tar.zst",
            "a.tzst",
            "a.tar.zstd",
            "a.gz",
            "a.bz2",
            "a.xz",
            "a.zst",
            "a.rar",
            "a.cbr",
            "a.docx",
            "a.zipx",
            "a.txt",
        ] {
            assert_eq!(ArchiveKind::detect(Path::new(name)), None, "{name}");
        }
    }

    #[test]
    fn labels_normalize_tar_aliases_and_keep_zip_containers() {
        assert_eq!(ArchiveKind::TarGz.label_for(Path::new("a.tgz")), "tar.gz");
        assert_eq!(
            ArchiveKind::TarBz2.label_for(Path::new("a.tbz2")),
            "tar.bz2"
        );
        assert_eq!(ArchiveKind::TarXz.label_for(Path::new("a.txz")), "tar.xz");
        assert_eq!(ArchiveKind::Zip.label_for(Path::new("a.zip")), "ZIP");
        assert_eq!(ArchiveKind::Zip.label_for(Path::new("a.jar")), "JAR");
        assert_eq!(ArchiveKind::Zip.label_for(Path::new("a.epub")), "EPUB");
        assert_eq!(ArchiveKind::Zip.label_for(Path::new("a.cbz")), "CBZ");
    }

    #[test]
    fn root_directory_entries_are_skipped_but_root_files_rejected() {
        assert_eq!(entry_relative_path("./", true).unwrap(), None);
        assert_eq!(entry_relative_path(".", true).unwrap(), None);
        assert_eq!(
            entry_relative_path("./a.md", false).unwrap(),
            Some(PathBuf::from("a.md"))
        );
        assert!(entry_relative_path("./", false).is_err());
        assert!(entry_relative_path("", true).is_err());
    }

    #[test]
    fn tar_archive_with_dot_root_entry_extracts() {
        let dir = tempfile::tempdir().unwrap();
        let tar_path = dir.path().join("dot.tar.gz");
        {
            let file = fs::File::create(&tar_path).unwrap();
            let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
            let mut builder = tar::Builder::new(encoder);
            let mut dir_header = tar::Header::new_gnu();
            dir_header.set_entry_type(tar::EntryType::Directory);
            dir_header.set_size(0);
            dir_header.set_mode(0o755);
            dir_header.set_cksum();
            builder
                .append_data(&mut dir_header, "./", io::empty())
                .unwrap();
            let data = b"# dot\n";
            let mut header = tar::Header::new_gnu();
            header.set_size(data.len() as u64);
            header.set_mode(0o644);
            header.set_cksum();
            builder
                .append_data(&mut header, "./a.md", &data[..])
                .unwrap();
            builder.finish().unwrap();
            let encoder = builder.into_inner().unwrap();
            encoder.finish().unwrap();
        }
        let metadata = fs::metadata(&tar_path).unwrap();
        let request = ArchiveRequest {
            path: tar_path,
            archive_rel: "dot.tar.gz".to_string(),
            entry_rel: String::new(),
            kind: ArchiveKind::TarGz,
            size: metadata.len(),
            mtime: metadata.modified().unwrap(),
        };
        let store = ArchiveStore::new();
        let extracted = store.get(&request).unwrap();
        assert_eq!(extracted.entries, 1);
        assert!(extracted.root.join("a.md").is_file());
    }

    #[test]
    fn sevenz_high_dictionary_is_rejected_before_decode() {
        fn crc32(data: &[u8]) -> u32 {
            let mut crc = 0xFFFF_FFFFu32;
            for &byte in data {
                crc ^= u32::from(byte);
                for _ in 0..8 {
                    crc = if crc & 1 != 0 {
                        (crc >> 1) ^ 0xEDB8_8320
                    } else {
                        crc >> 1
                    };
                }
            }
            !crc
        }
        fn write_num(out: &mut Vec<u8>, value: u64) {
            let mut first = 0u8;
            let mut mask = 0x80u8;
            let mut low = Vec::new();
            for i in 0..8u32 {
                if value < (1u64 << (7 * (i + 1))) {
                    first |= (value >> (8 * i)) as u8;
                    break;
                }
                first |= mask;
                mask >>= 1;
                low.push((value >> (8 * i)) as u8);
            }
            out.push(first);
            out.extend_from_slice(&low);
        }
        let mut nh = vec![
            0x01, // header
            0x04, // main streams info
            0x06, 0x00, 0x01, 0x09, 0x01, 0x00, // pack info: 1 byte pack stream
            0x07, // unpack info
            0x0B, 0x01, 0x00, // folder: 1 block, external=0
            0x01, 0x21, 0x21, 0x01, 0x28, // 1 coder, flags, LZMA2 id, 1 prop, 4GiB dict
            0x0C, // coder unpack size
        ];
        write_num(&mut nh, 256 * 1024 * 1024);
        nh.extend_from_slice(&[
            0x00, // end unpack info
            0x08, 0x00, // sub streams info (default 1 stream)
            0x00, // end streams info
            0x05, // files info
            0x01, // one file
            0x11, 0x05, 0x00, 0x61, 0x00, 0x00, 0x00, // K_NAME: "a"
            0x00, // end files info properties
            0x00, // end header
        ]);
        let mut start = [0u8; 20];
        start[0..8].copy_from_slice(&1u64.to_le_bytes());
        start[8..16].copy_from_slice(&(nh.len() as u64).to_le_bytes());
        start[16..20].copy_from_slice(&crc32(&nh).to_le_bytes());
        let start_crc = crc32(&start);
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&[0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C, 0x00, 0x04]);
        bytes.extend_from_slice(&start_crc.to_le_bytes());
        bytes.extend_from_slice(&start);
        bytes.push(0);
        bytes.extend_from_slice(&nh);
        let path = tempfile::tempdir().unwrap();
        let archive_path = path.path().join("high.7z");
        fs::write(&archive_path, &bytes).unwrap();
        let dest = path.path().join("out");
        fs::create_dir_all(&dest).unwrap();
        let error = extract_7z(&archive_path, &dest, &mut Budget::default(), None).unwrap_err();
        assert!(
            error.message.contains("memory")
                || error.message.contains("内存")
                || error.message.contains("Mem"),
            "{error}"
        );
    }
    #[cfg(unix)]
    #[test]
    fn cleanup_stale_skips_active_owner_locks() {
        let dir = tempfile::tempdir().unwrap();
        let old = SystemTime::now()
            .checked_sub(Duration::from_secs(48 * 60 * 60))
            .unwrap();
        let active = dir.path().join("mirador-archive-active");
        fs::create_dir_all(&active).unwrap();
        let lock_file = File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(active.join(OWNER_LOCK_FILE))
            .unwrap();
        lock_file.try_lock().unwrap();
        File::open(&active).unwrap().set_modified(old).unwrap();

        let stale = dir.path().join("mirador-archive-stale");
        fs::create_dir_all(&stale).unwrap();
        File::open(&stale).unwrap().set_modified(old).unwrap();

        cleanup_stale_in(dir.path());
        assert!(active.exists(), "active archive temp root must stay");
        assert!(
            !stale.exists(),
            "unlocked stale archive temp root is removed"
        );
    }

    #[test]
    fn skipped_counters_merge_across_nested_layers() {
        let outer = SkippedEntries {
            symlinks: 1,
            hardlinks: 0,
            special: 0,
        };
        let inner = SkippedEntries {
            symlinks: 1,
            hardlinks: 2,
            special: 1,
        };
        let total = outer.merged(inner);
        assert_eq!(
            total,
            SkippedEntries {
                symlinks: 2,
                hardlinks: 2,
                special: 1,
            }
        );
        assert!(total.notice().unwrap().contains("已跳过 5 个"));
    }

    /// Extraction caches an inner layer just like a real archive path (the
    /// cache key is the extracted file's path/mtime/size), and a changed
    /// archive produces a new tree instead of serving stale content.
    #[test]
    fn extraction_cache_invalidates_when_inner_archive_changes() {
        let dir = tempfile::tempdir().unwrap();
        let zip_path = dir.path().join("inner.zip");
        let write = |entries: &[(&str, &[u8])]| {
            let file = fs::File::create(&zip_path).unwrap();
            let mut writer = zip::ZipWriter::new(file);
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            for (name, data) in entries {
                writer.start_file(*name, options).unwrap();
                writer.write_all(data).unwrap();
            }
            writer.finish().unwrap();
        };
        let request = |path: &Path| {
            let metadata = fs::metadata(path).unwrap();
            ArchiveRequest {
                path: path.to_path_buf(),
                archive_rel: "inner.zip".to_string(),
                entry_rel: String::new(),
                kind: ArchiveKind::Zip,
                size: metadata.len(),
                mtime: metadata.modified().unwrap(),
            }
        };
        write(&[("a.txt", b"one")]);
        let store = ArchiveStore::new();
        let first = store.get(&request(&zip_path)).unwrap();
        let second = store.get(&request(&zip_path)).unwrap();
        assert!(
            Arc::ptr_eq(&first, &second),
            "unchanged inner layer reuses cache"
        );
        assert_eq!(fs::read_to_string(first.root.join("a.txt")).unwrap(), "one");

        std::thread::sleep(Duration::from_millis(5));
        write(&[("a.txt", b"changed-content")]);
        let third = store.get(&request(&zip_path)).unwrap();
        assert!(!Arc::ptr_eq(&first, &third), "changed archive re-extracts");
        assert_eq!(
            fs::read_to_string(third.root.join("a.txt")).unwrap(),
            "changed-content"
        );
    }

    fn encrypted_fixture(name: &str) -> ArchiveRequest {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/archives/root")
            .join(name);
        let metadata = fs::metadata(&path).unwrap();
        ArchiveRequest {
            path,
            archive_rel: name.to_string(),
            entry_rel: String::new(),
            kind: ArchiveKind::detect(Path::new(name)).unwrap(),
            size: metadata.len(),
            mtime: metadata.modified().unwrap(),
        }
    }

    #[test]
    fn zipcrypto_password_required_wrong_then_right() {
        let request = encrypted_fixture("encrypted.zip");
        let store = ArchiveStore::new();
        let error = store.get(&request).unwrap_err();
        assert_eq!(error.kind, ArchiveErrorKind::PasswordRequired, "{error}");
        let error = store.get_with_password(&request, "nope").unwrap_err();
        assert_eq!(error.kind, ArchiveErrorKind::BadPassword, "{error}");
        assert!(error.message.contains("密码不正确"), "{error}");
        let extracted = store.get_with_password(&request, "secret").unwrap();
        assert_eq!(
            fs::read_to_string(extracted.root.join("secret.txt")).unwrap(),
            "secret payload\n"
        );
        // The same password reuses the cache; the wrong one never populated it.
        assert!(Arc::ptr_eq(
            &extracted,
            &store.get_with_password(&request, "secret").unwrap()
        ));
        assert_eq!(
            store.get(&request).unwrap_err().kind,
            ArchiveErrorKind::PasswordRequired
        );
    }

    #[test]
    fn aes_zip_and_partial_encryption_need_one_password() {
        let request = encrypted_fixture("encrypted-aes.zip");
        let store = ArchiveStore::new();
        assert_eq!(
            store.get(&request).unwrap_err().kind,
            ArchiveErrorKind::PasswordRequired
        );
        assert_eq!(
            store
                .get_with_password(&request, "wrong-pass")
                .unwrap_err()
                .kind,
            ArchiveErrorKind::BadPassword
        );
        let extracted = store.get_with_password(&request, "aes-pass").unwrap();
        assert!(extracted.root.join("secret.md").is_file());
        assert!(extracted.root.join("pic.png").is_file());
        assert!(extracted.root.join("docs/page.html").is_file());

        // Partially encrypted ZIP: plain entries are not exposed before the
        // password is supplied, then both plain and encrypted entries work.
        let partial = encrypted_fixture("partial-encrypted.zip");
        assert_eq!(
            store.get(&partial).unwrap_err().kind,
            ArchiveErrorKind::PasswordRequired
        );
        assert_eq!(
            store.get_with_password(&partial, "wrong").unwrap_err().kind,
            ArchiveErrorKind::BadPassword
        );
        let extracted = store.get_with_password(&partial, "partial-pass").unwrap();
        assert_eq!(
            fs::read_to_string(extracted.root.join("locked.txt")).unwrap(),
            "部分加密机密文本\n"
        );
        assert_eq!(
            fs::read_to_string(extracted.root.join("plain.txt")).unwrap(),
            "公开说明：此条目未加密\n"
        );
        assert!(extracted.root.join("docs/plain.md").is_file());
    }

    #[test]
    fn seven_z_header_and_data_encryption_by_password() {
        for (name, password, path, expected) in [
            ("encrypted.7z", "7z-pass", "secret.md", "# 7z 加密 Markdown"),
            (
                "encrypted-data.7z",
                "7z-data-pass",
                "secret.txt",
                "7z 数据加密机密文本",
            ),
        ] {
            let request = encrypted_fixture(name);
            let store = ArchiveStore::new();
            let error = store.get(&request).unwrap_err();
            assert_eq!(
                error.kind,
                ArchiveErrorKind::PasswordRequired,
                "{name}: {error}"
            );
            let error = store.get_with_password(&request, "wrong").unwrap_err();
            assert_eq!(error.kind, ArchiveErrorKind::BadPassword, "{name}: {error}");
            let extracted = store.get_with_password(&request, password).unwrap();
            let content = fs::read_to_string(extracted.root.join(path)).unwrap();
            assert!(content.contains(expected), "{name}: {content}");
        }
    }

    #[test]
    fn corrupt_encrypted_zip_is_not_reported_as_wrong_password() {
        let request = encrypted_fixture("encrypted-corrupt.zip");
        let store = ArchiveStore::new();
        let error = store.get(&request).unwrap_err();
        assert_ne!(error.kind, ArchiveErrorKind::PasswordRequired, "{error}");
        assert_ne!(error.kind, ArchiveErrorKind::BadPassword, "{error}");
        assert!(error.message.contains("ZIP"), "{error}");
    }

    #[test]
    fn password_cache_key_is_fingerprinted() {
        let request = encrypted_fixture("encrypted.zip");
        let right = CacheKey::new(&request, LinkPolicy::Skip, Some("secret"));
        let wrong = CacheKey::new(&request, LinkPolicy::Skip, Some("other"));
        assert_ne!(right, wrong);
        assert_eq!(
            right,
            CacheKey::new(&request, LinkPolicy::Skip, Some("secret"))
        );
        let debug = format!("{right:?}");
        assert!(!debug.contains("secret"), "{debug}");
        assert!(debug.contains("password: Some("), "{debug}");
    }

    #[test]
    fn unlock_sessions_hold_grants_and_one_shot_entry_pass() {
        let unlocks = ArchiveUnlocks::new();
        let archive = Path::new("/tmp/secret.zip");
        let id = unlocks.grant(None, archive, "pass");
        let session = unlocks.open(&id).unwrap();
        assert_eq!(
            session.password_for(archive).as_deref().map(String::as_str),
            Some("pass")
        );
        assert!(session.password_for(Path::new("/tmp/other.zip")).is_none());
        assert!(!session.take_entry_pass());
        session.set_entry_pass();
        assert!(session.take_entry_pass());
        assert!(!session.take_entry_pass());
        unlocks.revoke(&id);
        assert!(unlocks.open(&id).is_none());
    }

    #[test]
    fn encrypted_archives_keep_budget_limits() {
        let request = encrypted_fixture("encrypted-aes.zip");
        let store = ArchiveStore::with_limits(ArchiveLimits {
            max_entries: 1,
            ..Default::default()
        });
        let error = store.get_with_password(&request, "aes-pass").unwrap_err();
        assert_eq!(error.kind, ArchiveErrorKind::TooLarge, "{error}");
        assert!(error.message.contains("压缩包条目超过 1 个"), "{error}");
    }
}
