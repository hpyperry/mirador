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

/// User-facing copy for an archive failure: a short heading, an explanation,
/// and one actionable next step. Raw library stderr never appears here.
#[derive(Debug, Clone)]
pub struct ArchiveErrorCopy {
    pub title: &'static str,
    pub message: String,
    pub advice: &'static str,
}

impl ArchiveError {
    pub fn copy(&self) -> ArchiveErrorCopy {
        let message = self.message.as_str();
        let lower = message.to_ascii_lowercase();
        let memory_limit = lower.contains("mem_limit") || message.contains("内存超过");
        let is_limit = self.kind == ArchiveErrorKind::TooLarge
            || (message.contains("超过") && message.contains("上限"))
            || memory_limit;
        if is_limit {
            let detail = if memory_limit {
                "压缩包解压所需的内存超过了当前限制。".to_string()
            } else {
                self.message.clone()
            };
            return ArchiveErrorCopy {
                title: "压缩包超出资源限制",
                message: detail,
                advice: "可以增大对应的资源限制后重试，或换一个更小的压缩包。可在设置页的「资源限制」分组调整。",
            };
        }
        if self.kind == ArchiveErrorKind::BadPassword {
            return ArchiveErrorCopy {
                title: "密码不正确",
                message: "密码不正确，或加密数据已损坏。".to_string(),
                advice: "请重新输入密码；如果仍然失败，压缩包可能已经损坏。",
            };
        }
        if lower.contains("multi-disk") || message.contains("多卷") || message.contains("分卷")
        {
            return ArchiveErrorCopy {
                title: "暂不支持分卷压缩包",
                message: "这个压缩包由多个分卷组成，当前只能预览单个完整压缩包。".to_string(),
                advice: "请将全部分卷合并为一个完整压缩包后再打开。",
            };
        }
        if message.contains("越界路径")
            || message.contains("非法路径")
            || message.contains("空路径")
            || message.contains("重复路径")
            || message.contains("经过软链接的路径")
        {
            return ArchiveErrorCopy {
                title: "压缩包内路径不安全",
                message: self.message.clone(),
                advice: "请确认压缩包来源，或重新打包后再试。",
            };
        }
        if lower.contains("unsupported") || message.contains("不支持") {
            return ArchiveErrorCopy {
                title: "暂不支持这种压缩格式",
                message: "这个压缩包使用了当前不支持的格式或压缩方式。".to_string(),
                advice: "请改用 ZIP、tar 或 7z 格式后重试。",
            };
        }
        if lower.contains("invalid")
            || lower.contains("corrupt")
            || lower.contains("unexpected eof")
            || lower.contains("failed to fill")
            || lower.contains("truncated")
            || message.contains("格式错误")
            || message.contains("无法解析")
        {
            return ArchiveErrorCopy {
                title: "压缩包已损坏或不完整",
                message: "压缩包的目录或数据不完整，无法读取。".to_string(),
                advice: "请重新下载或重新打包后再试。",
            };
        }
        ArchiveErrorCopy {
            title: "无法预览压缩包",
            message: "解压或读取这个压缩包时遇到了问题。".to_string(),
            advice: "请确认压缩包可以正常打开；如果问题持续，请重新打包后再试。",
        }
    }
}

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

mod extract;
#[cfg(test)]
mod tests;
use extract::extract_archive;
pub use extract::safe_entry_path;
#[cfg(test)]
use extract::*;
