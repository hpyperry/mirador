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
mod tests;
